(function (root) {
    'use strict';

    const chatFields = [
        'id', 'title', 'messages', 'updatedAt', 'canvasEnabled', 'canvasCode', 'agentEnabled',
        'agentActivity', 'agentCompletedRounds', 'agentModel', 'agentPlan', 'agentSessionStartedAt',
        'agentTaskMetrics', 'contextCompaction', 'lastRequestFailed', 'lastRequestMetrics', 'modelRequestSteps'
    ];
    const localFields = [
        'agentEnvironment', 'agentFixedPrompt', 'agentSystemPrompt', 'agentWorkspace', 'agentWorkspaceAvailable',
        'agentWorkspaceConfirmed', 'agentAutoCompactionPromptShown', 'promptCacheKey', 'promptPrefix', 'cloudOwner', 'cloudId'
    ];
    const privateFields = new Set([
        'apikey', 'baseurl', 'apibase', 'apibaseurl', 'apisecret', 'authorization', 'accesstoken', 'refreshtoken',
        'clientsecret', 'fishapikey', 'fishapibase', 'xfapikey', 'xfapisecret', 'executionid', 'promptcachekey',
        'responsesreasoning', 'aiuiresponsesreasoning', 'tempattachments'
    ]);

    async function digest(value) {
        const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
        return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
    }

    function canonical(value) {
        function sorted(item) {
            if (Array.isArray(item)) return item.map(sorted);
            if (item && typeof item === 'object') {
                return Object.fromEntries(Object.keys(item).sort().map(key => [key, sorted(item[key])]));
            }
            return item;
        }
        return JSON.stringify(sorted(value));
    }
    const same = (a, b) => canonical(a) === canonical(b);

    function stripPrivate(key, value) {
        if (privateFields.has(key.toLowerCase().replace(/[^a-z]/g, ''))) return undefined;
        return value;
    }
    function projectChat(chat) {
        if (!chat || !['string', 'number'].includes(typeof chat.id) || !Array.isArray(chat.messages)) {
            throw new Error('会话记录格式无效');
        }
        const portable = {};
        for (const key of chatFields) {
            if (Object.hasOwn(chat, key)) portable[key] = chat[key];
        }
        portable.id = String(chat.id);
        return JSON.parse(JSON.stringify(portable, stripPrivate));
    }
    function isHistory(chat) {
        return !chat.ephemeralCollaboration && (chat.cloudPlaceholder || Boolean(chat.messages?.length) || (chat.title && chat.title !== '新对话')
            || (Array.isArray(chat.canvasCode) && chat.canvasCode.some(line => String(line).trim()))
            || Boolean(chat.agentPlan?.steps?.length));
    }
    // Older clients ignore memory records other than memory:user.
    const directoryPrefix = 'memory:chat-directory:';
    const directoryKey = async chatKey => directoryPrefix + await digest(chatKey);
    function chatSummary(chat) {
        return {
            title: typeof chat.title === 'string' ? [...chat.title.replace(/\0/g, '')].slice(0, 256).join('') : '',
            updatedAt: Number.isFinite(chat.updatedAt) ? chat.updatedAt : 0,
            agentEnabled: chat.agentEnabled === true,
            canvasEnabled: chat.canvasEnabled === true
        };
    }
    const chatSyncId = chat => String(chat.cloudId ?? chat.id);
    const isChatInScope = (chat, owner) => !chat.cloudOwner || chat.cloudOwner === owner;
    function claimChats(chats, owner) {
        let changed = false;
        for (const chat of chats) {
            if (owner && !chat.cloudOwner && isHistory(chat)) {
                chat.cloudOwner = owner;
                changed = true;
            }
        }
        return changed;
    }
    function withLocalFields(incoming, current) {
        const chat = projectChat(incoming);
        if (!current) return chat;
        chat.id = current.id;
        for (const key of localFields) if (Object.hasOwn(current, key)) chat[key] = current[key];
        const localMessages = new Map();
        for (const message of current.messages || []) {
            const key = canonical(JSON.parse(JSON.stringify(message, stripPrivate)));
            if (!localMessages.has(key)) localMessages.set(key, []);
            localMessages.get(key).push(message);
        }
        chat.messages = chat.messages.map(message => localMessages.get(canonical(message))?.shift() ?? message);
        return chat;
    }

    function mergeAppends(base, remote, local) {
        if (!base || !base.every((message, index) => same(message, remote[index]) && same(message, local[index]))) return null;
        const remoteCounts = new Map();
        for (const message of remote.slice(base.length)) {
            const key = canonical(message);
            remoteCounts.set(key, (remoteCounts.get(key) || 0) + 1);
        }
        const extra = local.slice(base.length).filter(message => {
            const key = canonical(message);
            const count = remoteCounts.get(key) || 0;
            remoteCounts.set(key, count - 1);
            return count <= 0;
        });
        return [...remote, ...extra];
    }
    function mergeChat(base, remote, local) {
        const result = { ...remote };
        const keys = new Set([...Object.keys(base || {}), ...Object.keys(local), ...Object.keys(remote)]);
        for (const key of keys) {
            if (same(local[key], remote[key]) || same(local[key], base?.[key])) continue;
            if (same(remote[key], base?.[key])) {
                if (Object.hasOwn(local, key)) result[key] = local[key];
                else delete result[key];
                continue;
            }
            if (key === 'messages') {
                const merged = mergeAppends(base?.messages, remote.messages, local.messages);
                if (!merged) return null;
                result.messages = merged;
            } else if (key === 'canvasCode') {
                return null;
            } else if (key === 'updatedAt') {
                result.updatedAt = Math.max(remote.updatedAt || 0, local.updatedAt || 0);
            }
        }
        return result;
    }

    function mergeMemory(base, remote, local) {
        const previous = new Map((base?.records || []).map(record => [record.id, record]));
        const left = new Map(remote.records.map(record => [record.id, record]));
        const right = new Map(local.records.map(record => [record.id, record]));
        const keys = new Set([...left.keys(), ...right.keys()]);
        const records = [];
        const texts = new Set();
        let lastId = Math.max(remote.lastId, local.lastId);
        function add(record) {
            if (texts.has(record.text)) return;
            records.push(record);
            texts.add(record.text);
        }
        for (const id of keys) {
            const r = left.get(id), l = right.get(id), before = previous.get(id);
            if (before && (!r || !l)) continue;
            if (!r || !l || r.text === l.text) { add(r || l); continue; }
            if (before?.text === r.text) { add(l); continue; }
            add(r);
            if (before?.text !== l.text && !texts.has(l.text)) {
                const number = ++lastId;
                add({ ...l, number, id: 'm' + number });
            }
        }
        records.sort((a, b) => a.number - b.number);
        return { lastId, records };
    }

    const api = { canonical, digest, isHistory, projectChat, stripPrivate, withLocalFields, mergeChat, mergeMemory,
        chatSyncId, isChatInScope, claimChats, directoryKey, chatSummary };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AIUICloudRecords = api;
})(typeof window === 'object' ? window : null);
