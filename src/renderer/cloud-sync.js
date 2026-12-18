(() => {
    'use strict';
    const api = window.electronAPI;
    if (!api?.cloudRequest || new URLSearchParams(location.search).has('preferences')) return;
    const local = window.AIUICloudLocal;
    const { canonical, digest, projectChat, withLocalFields, isHistory, mergeChat, mergeMemory, stripPrivate,
        chatSyncId, isChatInScope, claimChats, directoryKey, chatSummary } = window.AIUICloudRecords;
    const memoryKey = 'memory:user';
    const stateKey = 'account';
    const historyKey = 'sync-history';
    const pollMs = 30000;
    const interrupted = Symbol('interrupted');
    const retry = Symbol('retry');
    const island = document.getElementById('cloud-sync-island');
    const islandStage = document.getElementById('cloud-sync-stage');
    const islandProgress = document.getElementById('cloud-sync-progress');
    const thumbnail = document.getElementById('account-thumbnail');
    let owner;
    let accountChanging = false;
    let paused = false;
    let timer;
    let running;
    let opening;
    let openingChatId;
    let pending = false;
    let initialized = false;
    let attempt = 0;
    let state;
    let legacyOwner;
    let loadingState;
    let syncHistory = [];
    let phase = 'idle';
    let failure = '';
    let affected = new Set();
    let linked = new Set();
    let islandDismissed = false;
    let thumbnailSource;

    const call = (operation, argument, account = owner) => api.cloudRequest(operation, account, argument);
    const isBusy = () => Boolean(isGenerating || contextCompactionRunning || window.isAgentTaskRunning?.()
        || (window.preparingContext?.() && !window.loadingCloudConversation?.())
        || window.AIUIChatArchive?.isBusy() || window._audioChatRunning || window._desktopWorkRunning);
    const kindOf = key => key.split(':', 1)[0];
    async function pack(value) {
        const json = canonical(value);
        return { value, json, hash: await digest(json) };
    }
    function report(next, detail = '', force = false) {
        if (next !== 'running') island.hidden = true;
        if (!force && phase === next && failure === detail && next !== 'ok') return;
        phase = next;
        failure = detail;
        api.publishCloudStatus({
            phase, error: failure, retained: chats.some(chat => chat.cloudOwner), owner,
            history: syncHistory
        });
        refreshIcons();
    }
    function showProgress(text, value) {
        if (islandDismissed) return;
        I18N.bind(islandStage, 'textContent', text);
        if (value == null) islandProgress.removeAttribute('value');
        else islandProgress.value = Math.max(islandProgress.value, Math.floor(value));
        island.hidden = false;
    }
    function notify(text, error = false) {
        if (window.AIUIChatArchive?.isBusy()) {
            setTimeout(() => notify(text, error), 1500);
            return;
        }
        showVoiceNotification(text, error, error ? 5800 : 3200);
    }
    async function snapshot(account) {
        const raw = readChatsFromStorage();
        const existing = JSON.parse(raw || '[]');
        if (!Array.isArray(existing)) throw new Error('本机会话记录格式无效');
        const records = new Map();
        for (const chat of existing.filter(chat => isHistory(chat) && isChatInScope(chat, account))) {
            const id = chatSyncId(chat);
            const key = 'chat:' + id;
            if (records.has(key)) throw new Error('本机有重复的会话 ID，请检查导入记录');
            const data = chat.cloudPlaceholder
                ? { hash: chat.cloudPlaceholder, preview: { id, ...chatSummary(chat) } }
                : await pack(projectChat({ ...chat, id }));
            records.set(key, data);
        }
        const memory = await call('memory-read', undefined, account);
        if (memory) records.set(memoryKey, await pack(memory));
        return { raw, existing, records, memory };
    }
    async function collect(account, cursor) {
        const changes = new Map();
        for (;;) {
            const rows = await call('changes', cursor, account);
            checkScope(account);
            if (rows.length && island.hidden && !islandDismissed) showProgress('正在读取云端更新…');
            for (const row of rows) {
                if (!Number.isSafeInteger(row.revision) || row.revision <= cursor) throw new Error('云端版本记录无效');
                cursor = row.revision;
                changes.set(row.record_key, row);
            }
            if (rows.length < 200) return { changes, cursor };
            checkScope(account);
        }
    }
    async function unpack(row, account) {
        if (!row.hash) return null;
        const json = await call('download', row, account);
        return { hash: row.hash, json, value: JSON.parse(json) };
    }
    async function unpackChat(key, row, account) {
        const record = await unpack(row, account);
        if (record) {
            const portable = projectChat(record.value);
            if ('chat:' + portable.id !== key || canonical(portable) !== record.json) throw new Error('云端会话格式无效');
        }
        return record;
    }
    function checkScope(account) {
        if (account !== owner || paused) throw interrupted;
    }
    function assertSnapshot(before, account) {
        checkScope(account);
        if (isBusy() || readChatsFromStorage() !== before.raw) throw retry;
    }
    function acknowledge(row, data) {
        return { revision: row.revision, hash: row.hash, parts: row.parts, ...(data ? { json: data.json } : {}) };
    }
    async function addConflict(target, data) {
        if (!data) return;
        const chat = { ...data.value };
        chat.id = (await digest(chat.id + ':' + data.hash)).slice(0, 32);
        if (target.has('chat:' + chat.id)) return;
        chat.title = (chat.title || '新对话') + '（冲突副本）';
        target.set('chat:' + chat.id, await pack(chat));
    }
    async function reconcile(account, before, saved, changes) {
        const records = new Map(before.records);
        const manifest = { ...saved };
        const chatKeys = new Set([...records.keys()].filter(key => kindOf(key) === 'chat'));
        let received = 0;
        for (const [key, row] of changes) {
            checkScope(account);
            showProgress('正在同步会话目录…', 10 + 32 * received++ / changes.size);
            if (kindOf(key) !== 'chat' && key !== memoryKey) {
                manifest[key] = acknowledge(row);
                continue;
            }
            const here = records.get(key) || null;
            const base = saved[key];
            if (kindOf(key) === 'chat' && state.clearChats && !here) {
                // Keep the remote revision so this clear can commit even after a concurrent edit.
                manifest[key] = acknowledge(row);
                continue;
            }
            if (kindOf(key) === 'chat' && (here?.preview || (!here && !base?.json))) {
                const id = key.slice(5);
                manifest[key] = acknowledge(row);
                if (row.hash) records.set(key, { hash: row.hash, preview: here?.preview || {
                    id, title: '云端会话 · ' + id.slice(-8), updatedAt: 0, canvasEnabled: false, agentEnabled: false
                } });
                else records.delete(key);
                continue;
            }
            const remote = row.hash && here?.hash === row.hash ? here : await (
                key === memoryKey ? unpack(row, account) : unpackChat(key, row, account)
            );
            const locallyChanged = (here?.hash || null) !== (base?.hash || null);
            manifest[key] = acknowledge(row, remote);
            if (!locallyChanged || row.hash === (here?.hash || null)) {
                if (remote) records.set(key, remote);
                else records.delete(key);
            } else if (key === memoryKey) {
                if (remote && here) records.set(key, await pack(mergeMemory(base?.json && JSON.parse(base.json), remote.value, here.value)));
                else if (!here) records.delete(key);
            } else if (remote && here) {
                const merged = mergeChat(base?.json && JSON.parse(base.json), remote.value, here.value);
                records.set(key, merged ? await pack(merged) : remote);
                if (!merged) await addConflict(records, here);
            } else {
                records.delete(key);
                if (base?.hash || remote) await addConflict(records, remote || here);
            }
        }

        // Archives with different IDs may nevertheless contain exactly the same conversation.
        if (changes.size) {
            const cloud = new Set();
            const fingerprint = ({ value }) => {
                const { id, updatedAt, ...content } = value;
                return canonical(content);
            };
            for (const [key, data] of records) {
                if (kindOf(key) === 'chat' && !data.preview && manifest[key]?.hash === data.hash) cloud.add(fingerprint(data));
            }
            for (const key of chatKeys) {
                if (!manifest[key] && records.has(key) && cloud.has(fingerprint(records.get(key)))) records.delete(key);
            }
        }
        return { records, manifest };
    }
    async function updateDirectory(account, records, manifest, changes) {
        if (!changes.size) return;
        const entries = [];
        for (const [key, data] of records) {
            if (!data.preview) continue;
            const summaryKey = await directoryKey(key);
            const row = manifest[summaryKey];
            if (row?.hash && row.parts === 1 && (changes.has(key) || changes.has(summaryKey))) {
                entries.push({ key, data, row });
            }
        }
        const hashes = [...new Set(entries.map(({ row }) => row.hash))];
        const summaries = new Map();
        for (let index = 0; index < hashes.length; index += 50) {
            const values = await call('download-directory', hashes.slice(index, index + 50), account);
            checkScope(account);
            for (const [hash, json] of values) summaries.set(hash, JSON.parse(json));
        }
        for (const { key, data, row } of entries) {
            const summary = summaries.get(row.hash);
            if (!summary) throw new Error('云端会话目录缺少数据分块');
            if (summary.chatHash === data.hash) {
                const preview = chatSummary(summary);
                records.set(key, { ...data, preview: { ...preview, id: data.preview.id, title: preview.title || '新对话' } });
            }
        }
    }
    async function planWrites(records, manifest) {
        const groups = [];
        for (const key of new Set([...Object.keys(manifest), ...records.keys()])) {
            const kind = kindOf(key);
            if (kind !== 'chat' && key !== memoryKey) continue;
            const data = records.get(key) || null;
            if (data?.preview) continue;
            const group = [];
            if ((data?.hash || null) !== (manifest[key]?.hash || null)) group.push([key, data]);
            if (kind === 'chat') {
                const summaryKey = await directoryKey(key);
                const summary = data && await pack({ chatHash: data.hash, ...chatSummary(data.value) });
                if ((summary?.hash || null) !== (manifest[summaryKey]?.hash || null)) group.push([summaryKey, summary]);
            }
            if (group.length) groups.push(group);
        }
        return groups;
    }
    async function prepareAttachments(account, records, manifest, saved, remoteChanges, downloaded) {
        const refs = new Set();
        for (const [key, record] of records) {
            if (kindOf(key) === 'chat' && !record.preview) for (const ref of local.attachments(record.value)) refs.add(ref);
        }
        const unused = new Set();
        if (state.clearChats) {
            for (const [key, row] of Object.entries(manifest)) {
                if (row.hash && ['image', 'voice', 'tool'].includes(kindOf(key)) && !refs.has(key)) unused.add(key);
            }
        } else if (![...records.values()].some(record => record.preview)) {
            for (const [key, old] of Object.entries(saved)) {
                if (kindOf(key) !== 'chat' || !old.json || old.hash === records.get(key)?.hash) continue;
                for (const ref of local.attachments(JSON.parse(old.json))) {
                    if (!refs.has(ref) && manifest[ref]?.hash) unused.add(ref);
                }
            }
        }
        const available = new Set();
        for (const kind of ['image', 'voice', 'tool']) {
            for (const id of await local.allKeys(kind)) available.add(kind + ':' + id);
        }
        const uploads = [];
        let scanned = 0;
        for (const key of refs) {
            checkScope(account);
            showProgress('正在同步附件…', 44 + 24 * scanned++ / refs.size);
            const row = manifest[key];
            if (row?.hash) {
                if (!available.has(key) || remoteChanges.has(key)) {
                    const remote = await unpack(row, account);
                    await local.storeAsset(key, remote.value);
                    downloaded.set(key, true);
                }
                continue;
            }
            const value = await local.readAsset(key);
            if (!value) throw new Error('找不到某条会话的' + ({ image: '图片', voice: '语音', tool: '工具结果' })[kindOf(key)] + '附件。');
            const portable = JSON.parse(JSON.stringify(value, stripPrivate));
            const data = await pack(portable);
            uploads.push([key, data]);
        }
        return { uploads, unused };
    }
    function localChat(record, current) {
        if (!record.preview) return withLocalFields(record.value, current);
        return { ...record.preview, id: current?.id ?? record.preview.id, messages: [],
            cloudId: current?.cloudId ?? record.preview.id, cloudPlaceholder: record.hash };
    }
    function chatChanged(before, after) {
        return before?.hash !== after?.hash || canonical(before?.preview) !== canonical(after?.preview);
    }
    async function applyLocal(account, before, records) {
        assertSnapshot(before, account);
        const plannedMemory = records.get(memoryKey);
        if ((before.records.get(memoryKey)?.hash || null) !== (plannedMemory?.hash || null)) {
            if (!await call('memory-write', { expected: before.memory, value: plannedMemory?.value || null }, account)) throw retry;
            assertSnapshot(before, account);
        }
        const localChats = new Map(chats.map(chat => [String(chat.id), chat]));
        const usedIds = new Set(localChats.keys());
        const localByCloudId = new Map();
        const result = [];
        let chatChanges = false;
        for (const original of before.existing) {
            const current = localChats.get(String(original.id)) || original;
            if (!isChatInScope(original, account)) {
                result.push(current);
                continue;
            }
            const key = 'chat:' + chatSyncId(original);
            localByCloudId.set(key, current);
            if (!isHistory(original)) {
                if (!records.has(key)) result.push(current);
                continue;
            }
            const next = records.get(key);
            if (!chatChanged(before.records.get(key), next)) result.push(current);
            else {
                if (next) result.push({ ...localChat(next, current), cloudOwner: account });
                chatChanges = true;
            }
        }
        for (const [key, next] of records) {
            if (kindOf(key) !== 'chat' || before.records.has(key)) continue;
            const current = localByCloudId.get(key);
            const chat = localChat(next, current);
            if (!current && usedIds.has(String(chat.id))) {
                chat.cloudId = chat.id;
                chat.id = crypto.randomUUID();
            }
            usedIds.add(String(chat.id));
            chat.cloudOwner = account;
            result.push(chat);
            chatChanges = true;
        }
        if (!chatChanges) return;
        result.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const previousActive = chats.find(chat => chat.id === activeChatId);
        saveChatsToStorage(result, false);
        chats = result;
        const active = chats.find(chat => chat.id === activeChatId);
        if (active !== previousActive) {
            if (isImageMode && (!active || active.agentEnabled)) exitImageMode();
            if (active) switchChat(active.id, { preserveDraft: true });
            else switchToLocalChat();
        }
        renderChatHistory();
        await window.restoreCloudAgentHistory?.();
    }

    async function syncPass(account, manual, { downloaded, uploaded }) {
        const before = await snapshot(account);
        checkScope(account);
        let { cursor, records: saved } = state;
        const remote = await collect(account, cursor);
        cursor = remote.cursor;
        checkScope(account);
        if (remote.changes.size) report('running');
        const { records, manifest } = await reconcile(account, before, saved, remote.changes);
        await updateDirectory(account, records, manifest, remote.changes);
        const changed = await planWrites(records, manifest);
        const hasWork = Boolean(remote.changes.size || changed.length || state.clearChats);
        if (!hasWork && state.lastSync && !manual) return false;
        affected = new Set([...before.records.keys(), ...records.keys(), ...remote.changes.keys()]);
        report('running', '', true);
        showProgress('正在检查附件…', 43);
        const { uploads, unused } = await prepareAttachments(account, records, manifest, state.clearChats ? manifest : saved, remote.changes, downloaded);
        showProgress('正在保存本机更新…', 69);
        // Write downloaded attachments and records locally before advancing the pull cursor.
        await applyLocal(account, before, records);
        for (const key of new Set([...before.records.keys(), ...records.keys()])) {
            if (!records.get(key)?.preview && before.records.get(key)?.hash !== records.get(key)?.hash) {
                downloaded.set(key, records.has(key));
            }
        }
        checkScope(account);
        await saveState({ ...state, records: manifest, cursor });
        const queue = [...uploads.map(item => [item]), ...changed, ...Array.from(unused, key => [[key, null]])];
        for (let i = 0; i < queue.length; i += 200) {
            const slice = queue.slice(i, i + 200).flat();
            const batch = [];
            const staged = new Map();
            for (const [key, data] of slice) {
                checkScope(account);
                showProgress('正在上传云端记录…', 72 + 23 * i / queue.length);
                let parts = data && staged.get(data.hash);
                if (data && !parts) {
                    parts = await call('stage', { hash: data.hash, json: data.json }, account);
                    staged.set(data.hash, parts);
                }
                batch.push({ record_key: key, hash: data?.hash || null, parts: parts || 0, expected: manifest[key]?.revision || 0 });
            }
            checkScope(account);
            const processed = Math.min(queue.length, i + 200);
            showProgress('正在提交云端更新…', 72 + 25 * processed / queue.length);
            const written = await call('apply', { after: cursor, changes: batch }, account);
            if (written == null) throw retry;
            checkScope(account);
            const payloads = new Map(slice);
            for (const row of written) {
                uploaded.set(row.record_key, Boolean(row.hash));
                const data = kindOf(row.record_key) === 'chat' || row.record_key === memoryKey ? payloads.get(row.record_key) : undefined;
                manifest[row.record_key] = acknowledge(row, data);
                cursor = Math.max(cursor, row.revision);
            }
            await saveState({ ...state, cursor, records: manifest });
        }
        if (state.clearChats) await saveState({ ...state, clearChats: false });
        return hasWork || uploads.length > 0 || !state.lastSync;
    }
    async function saveState(next) {
        await local.write(stateKey + ':' + next.owner, next);
        useState(next);
    }
    function useState(next) {
        if (next.owner !== owner) return;
        state = next;
        linked = new Set(Object.entries(next.records).filter(([key, row]) => kindOf(key) === 'chat' && row.hash).map(([key]) => key));
    }
    async function loadAccount(account) {
        const saved = await local.read(stateKey + ':' + account);
        const recovery = localStorage.getItem('history_recovery');
        if (saved && recovery && saved.recovery !== recovery) {
            const records = Object.fromEntries(Object.entries(saved.records).filter(([key]) => key === memoryKey));
            return { ...saved, recovery, cursor: 0, records, clearChats: false };
        }
        return saved || { owner: account, cursor: 0, records: {}, lastSync: null, recovery };
    }
    async function migrateLegacyState() {
        const legacy = await local.read(stateKey);
        legacyOwner = legacy?.owner;
        if (!legacyOwner) return;
        if (claimChats(chats, legacyOwner)) saveChatsToStorage(chats, false);
        await call('memory-scope', legacyOwner);
        if (!await local.read(stateKey + ':' + legacyOwner)) await local.write(stateKey + ':' + legacyOwner, legacy);
        await local.write(stateKey, null);
        legacyOwner = undefined;
    }
    function summarizeSyncChanges(downloaded, uploaded) {
        const labels = { chat: '会话', memory: '用户记忆', image: '图片', voice: '语音', tool: '工具结果' };
        const describe = (changes, action, deletion) => {
            const counts = {};
            for (const [key, exists] of changes) {
                const label = labels[kindOf(key)];
                if (!label) continue;
                const item = (exists ? action : deletion) + label;
                counts[item] = (counts[item] || 0) + 1;
            }
            return Object.entries(counts).map(([label, count]) => label + ' ' + count + ' 条');
        };
        return [...describe(uploaded, '上传', '云端删除'), ...describe(downloaded, '下载', '本机删除')].join(' · ');
    }
    const forAccount = (entries, account) => (entries || []).filter(entry => entry.account === account);
    async function saveHistory(account, entry) {
        const previous = await local.read(historyKey);
        const next = [{ ...entry, account }, ...(previous || [])].slice(0, 6);
        await local.write(historyKey, next);
        if (account === owner) syncHistory = forAccount(next, account);
    }
    async function sync(account, manual) {
        const changes = { downloaded: new Map(), uploaded: new Map() };
        const entry = { time: Date.now(), manual, result: 'ok', detail: '' };
        try {
            const saved = await loadAccount(account);
            checkScope(account);
            useState(saved);
            syncHistory = forAccount(await local.read(historyKey), account);
            checkScope(account);
            if (claimChats(chats, account)) saveChatsToStorage(chats, false);
            let worked;
            for (let index = 0; ; index++) {
                try { worked = await syncPass(account, manual, changes); break; }
                catch (error) {
                    if (error !== retry || isBusy()) throw error;
                    if (index >= 3) throw new Error('同步时本机或云端记录仍在更新，请稍后重试。');
                }
            }
            checkScope(account);
            entry.detail = summarizeSyncChanges(changes.downloaded, changes.uploaded) || '没有记录变更';
            if (worked || manual) await saveState({ ...state, lastSync: Date.now() });
            await saveHistory(account, entry);
            checkScope(account);
            if (worked || manual) {
                if (!islandDismissed) notify(I18N.t("云端同步成功"));
            }
            attempt = 0;
            affected.clear();
            report('ok');
        } catch (error) {
            if (error === interrupted || account !== owner || paused) return;
            if (error === retry) {
                pending = true;
                report('waiting');
                return;
            }
            attempt++;
            if (!affected.size && state?.owner === account) {
                affected = new Set(chats.filter(chat => isHistory(chat) && isChatInScope(chat, account)).map(chat => 'chat:' + chatSyncId(chat)));
            }
            const message = String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '').slice(0, 800);
            const completed = summarizeSyncChanges(changes.downloaded, changes.uploaded);
            const failed = { ...entry, result: 'failed', detail: [completed, message].filter(Boolean).join(' · ') };
            try { await saveHistory(account, failed); }
            catch (storageError) { console.warn('无法保存同步历史', storageError); }
            if (account !== owner || paused) return;
            report('failed', message, true);
            if (!islandDismissed) notify(I18N.t("云端同步失败，点击会话云图标或打开账号查看详情"), true);
        }
    }

    function schedule(delay = pollMs) {
        clearTimeout(timer);
        if (!initialized || !owner || paused || accountChanging) return;
        timer = setTimeout(() => void run(), delay);
    }
    async function run(manual = false) {
        if (!owner || paused) return;
        if (opening) {
            if (manual) { await opening; await run(true); }
            return;
        }
        if (running) { if (manual) await running; return; }
        if (isBusy()) {
            report('waiting');
            schedule(1500);
            return;
        }
        pending = false;
        islandDismissed = false;
        islandProgress.removeAttribute('value');
        if (manual) {
            report('running');
            showProgress('正在检查同步记录…');
        }
        running = sync(owner, manual);
        try { await running; }
        finally {
            island.hidden = true;
            running = null;
            schedule(pending ? 1500 : Math.min(180000, pollMs * 2 ** Math.min(attempt, 3)));
        }
    }
    async function hydrateChat(id, account) {
        checkScope(account);
        const chat = chats.find(item => item.id === id);
        if (!chat || !chat.cloudPlaceholder) return Boolean(chat);
        if (isBusy()) throw new Error('请在当前任务结束后打开云端会话');
        const key = 'chat:' + chatSyncId(chat);
        const saved = await loadAccount(account);
        const row = saved.records[key];
        checkScope(account);
        if (!row?.hash || row.hash !== chat.cloudPlaceholder) throw new Error('会话目录正在更新，请稍后重试');
        islandDismissed = false;
        islandProgress.value = 0;
        showProgress('正在加载云端会话…', 10);
        const remote = await unpackChat(key, row, account);
        checkScope(account);
        const refs = [...local.attachments(remote.value)];
        for (const [index, ref] of refs.entries()) {
            showProgress('正在加载会话附件…', 50 + 40 * index / refs.length);
            const asset = saved.records[ref];
            const cached = await local.readAsset(ref);
            if (asset?.hash && (!cached || (await pack(JSON.parse(JSON.stringify(cached, stripPrivate)))).hash !== asset.hash)) {
                const content = await unpack(asset, account);
                checkScope(account);
                await local.storeAsset(ref, content.value);
            } else if (!cached) {
                throw new Error('云端会话缺少附件');
            }
            checkScope(account);
        }
        if (isBusy() || chats.find(item => item.id === id) !== chat) throw interrupted;
        showProgress('正在保存会话…', 95);
        await saveState({ ...saved, records: { ...saved.records, [key]: acknowledge(row, remote) } });
        checkScope(account);
        if (isBusy() || chats.find(item => item.id === id) !== chat) throw interrupted;
        const hydrated = withLocalFields(remote.value, chat);
        const next = chats.map(item => item === chat ? hydrated : item);
        next.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        saveChatsToStorage(next, false);
        chats = next;
        renderChatHistory();
        await window.restoreCloudAgentHistory?.();
        return true;
    }
    function openChat(chat) {
        if (opening && openingChatId === chat.id) return opening;
        if (!owner || chat.cloudOwner !== owner || paused || accountChanging) {
            notify(I18N.t("请登录此会话所属的溶液云账号后再打开"), true);
            return Promise.resolve(false);
        }
        const account = owner;
        const previous = opening || running;
        openingChatId = chat.id;
        const task = (async () => {
            try {
                await previous;
                return await hydrateChat(chat.id, account);
            } catch (error) {
                if (error !== interrupted) notify('无法加载云端会话：' + error.message, true);
                return false;
            } finally {
                island.hidden = true;
                if (opening === task) {
                    opening = null;
                    openingChatId = null;
                    schedule(1800);
                }
            }
        })();
        opening = task;
        return task;
    }
    async function wipe() {
        if (isBusy()) throw new Error('请在当前会话任务和存档操作结束后删除本机记录');
        document.body.inert = true;
        await Promise.all([local.clear(), call('memory-clear')]);
        localStorage.removeItem('applied_audio_sessions');
        localStorage.removeItem('log_records');
        clearChatsFromStorage();
        logRecords = [];
        chats = [];
        activeChatId = null;
        resetInputState();
        clearAttachments();
        voiceReplayController?.stop();
        linked.clear();
        affected.clear();
        state = null;
        syncHistory = [];
        if (isImageMode) exitImageMode();
        window.clearCloudAgentHistory?.();
        createNewChat();
    }
    async function clearChatHistory() {
        const account = owner;
        await local.resetOtherAccounts(account);
        await clearLocalChatHistory();
        if (account) await saveState({ ...await loadAccount(account), clearChats: true });
    }
    async function control({ id, action }) {
        if (action === 'resume') {
            document.body.inert = false;
            paused = false;
            schedule(1500);
            return;
        }
        try {
            await loadingState;
            if (action === 'sync') {
                if (isBusy()) throw new Error('请在当前会话任务结束后同步');
                void run(true);
            } else if (action === 'clear-voice' || action === 'clear-chats') {
                if (paused || isBusy()) throw new Error('请在当前会话任务结束后清除记录');
                paused = true;
                try {
                    await (opening || running);
                    if (isBusy()) throw new Error('请在当前会话任务结束后清除记录');
                    if (action === 'clear-voice') await clearVoiceRecordHistory();
                    else {
                        document.body.inert = true;
                        await clearChatHistory();
                    }
                } finally {
                    if (action === 'clear-chats') document.body.inert = false;
                    paused = false;
                    schedule(1500);
                }
            } else {
                paused = true;
                clearTimeout(timer);
                await (opening || running);
                if (action === 'wipe') await wipe();
                else if (owner) {
                    if (claimChats(chats, owner)) saveChatsToStorage(chats, false);
                    await call('memory-scope', owner);
                }
                report('idle', '', true);
            }
            api.completeCloudControl(id, {});
        } catch (error) {
            api.completeCloudControl(id, { error: error.message });
        }
    }
    function onStatus(status) {
        accountChanging = status.changingAccount;
        const label = document.getElementById('account-label');
        label.textContent = status.user?.nickname || I18N.t("未登录");
        label.title = label.textContent;
        if (thumbnailSource !== status.user?.avatar) {
            thumbnailSource = status.user?.avatar;
            thumbnail.hidden = true;
            if (thumbnailSource) thumbnail.src = thumbnailSource;
            else thumbnail.removeAttribute('src');
        }
        if (owner === status.user?.id) return;
        owner = status.user?.id;
        syncHistory = [];
        const account = owner;
        if (account) void local.read(historyKey).then(history => {
            if (owner !== account || running) return;
            syncHistory = forAccount(history, account);
            report(phase, failure, true);
        }).catch(error => console.warn('无法读取同步历史', error));
        state = null;
        linked.clear();
        affected.clear();
        attempt = 0;
        report('idle', '', true);
        schedule(100);
        refreshIcons();
    }
    function cloudButton(chat) {
        const key = 'chat:' + chatSyncId(chat);
        const status = !isChatInScope(chat, owner) ? 'excluded' : owner && (affected.has(key) && phase === 'failed' ? 'failed'
            : affected.has(key) && phase === 'running' ? 'running' : chat.cloudPlaceholder ? 'remote' : linked.has(key) ? 'ok' : '');
        if (!status) return null;
        const button = document.createElement('button');
        const name = { ok: '已同步到云端', remote: '仅在云端，点击加载会话', running: '正在同步', failed: '同步失败，查看原因',
            excluded: '属于其他账号，不在当前同步范围内' }[status];
        button.type = 'button';
        button.className = 'chat-cloud-status';
        button.dataset.phase = status;
        button.title = status === 'failed' ? I18N.t(name) + ' · ' + I18N.message(failure) : I18N.t(name);
        button.setAttribute('aria-label', button.title);
        button.innerHTML = '<i data-lucide="' + { ok: 'cloud', remote: 'cloud-download', running: 'cloud-upload', failed: 'cloud-alert', excluded: 'cloud-off' }[status] + '"></i>';
        button.onclick = () => status === 'remote' ? switchChat(chat.id, { fromHistory: true }) : void api.openAccount();
        return button;
    }
    function refreshIcons() {
        const byId = new Map(chats.map(chat => [String(chat.id), chat]));
        for (const entry of document.querySelectorAll('.history-entry[data-chat-id]')) {
            const existing = entry.querySelector('.chat-cloud-status');
            const chat = byId.get(entry.dataset.chatId);
            const button = chat && cloudButton(chat);
            if (existing && button && existing.title === button.title) continue;
            if (existing) existing.remove();
            if (button) entry.append(button);
        }
        lucide.createIcons();
    }

    window.AIUICloudSync = {
        cloudButton,
        openChat,
        claimChats: value => claimChats(value, legacyOwner || owner),
        changed() {
            pending = true;
            if (!running) schedule(1800);
        },
        async start() {
            if (initialized || window.historyReadOnly) return;
            const button = document.getElementById('account-btn');
            thumbnail.onload = () => { if (thumbnailSource) thumbnail.hidden = false; };
            thumbnail.onerror = () => { thumbnail.hidden = true; };
            document.getElementById('cloud-sync-hide').onclick = () => {
                islandDismissed = true;
                island.hidden = true;
            };
            button.hidden = false;
            button.onclick = () => api.openAccount().catch(error => showVoiceNotification(error.message, true, 4000));
            api.onCloudControl(value => void control(value));
            api.onCloudStatus(onStatus);
            api.onMemoryChanged(() => window.AIUICloudSync.changed());
            window.addEventListener('online', () => schedule(100));
            initialized = true;
            try {
                loadingState = migrateLegacyState();
                await loadingState;
                onStatus(await api.getCloudStatus());
                report(phase, failure, true);
            } catch (error) {
                showVoiceNotification('无法初始化账号与同步：' + error.message, true, 5000);
            }
        }
    };
})();
