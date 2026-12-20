(() => {
    'use strict';

    const stores = {
        image: ['AIChatImages', 'images', { keyPath: 'id' }],
        voice: ['AIChatVoiceRecords', 'records', { keyPath: 'id' }],
        tool: ['AIChatAgentTools', 'results', { keyPath: 'id' }],
        logs: ['AIChatRequestLogs', 'bodies', { autoIncrement: true }],
        state: ['AIUICloudSync', 'state']
    };
    const connections = new Map();

    function open(kind) {
        if (!connections.has(kind)) {
            const promise = new Promise((resolve, reject) => {
                const [name, store, options] = stores[kind];
                // Follow the owning feature's schema (e.g. Agent adds a documents store in v2).
                // Omitting the version only triggers onupgradeneeded for a new database.
                const request = indexedDB.open(name);
                request.onupgradeneeded = () => request.result.createObjectStore(store, options);
                request.onsuccess = () => {
                    const db = request.result;
                    db.onversionchange = () => { db.close(); connections.delete(kind); };
                    resolve(db);
                };
                request.onerror = () => reject(request.error);
                request.onblocked = () => reject(new Error('本机记录库正在被其他窗口使用'));
            });
            connections.set(kind, promise);
            promise.catch(() => connections.delete(kind));
        }
        return connections.get(kind);
    }
    async function transaction(kind, mode, run) {
        const db = await open(kind);
        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores[kind][1], mode);
            const request = run(tx.objectStore(stores[kind][1]));
            tx.oncomplete = () => resolve(request?.result);
            tx.onabort = () => reject(tx.error || new Error('本机记录保存中断'));
        });
    }
    function split(key) {
        const index = key.indexOf(':');
        return [key.slice(0, index), key.slice(index + 1)];
    }
    function attachments(chat) {
        const keys = new Set();
        for (const message of chat.messages) {
            if (message.voiceRecordId) keys.add('voice:' + message.voiceRecordId);
            if (message.contentRef) keys.add('tool:' + message.contentRef);
            for (const image of message.generatedImages || []) {
                if (isImageRef(image)) keys.add('image:' + image.slice(4));
            }
            for (const attachment of message.attachments || []) {
                for (const key of ['data', 'fullDataUrl']) {
                    if (isImageRef(attachment[key])) keys.add('image:' + attachment[key].slice(4));
                }
            }
        }
        return keys;
    }
    async function allKeys(kind) {
        return transaction(kind, 'readonly', store => store.getAllKeys());
    }
    async function readAsset(key) {
        const [kind, id] = split(key);
        return (await transaction(kind, 'readonly', store => store.get(id))) ?? null;
    }
    async function storeAsset(key, value) {
        const [kind, id] = split(key);
        if (!value || value.id !== id || (kind === 'image' && !/^data:image\//i.test(value.dataUrl))
            || (kind === 'tool' && typeof value.content !== 'string')
            || (kind === 'voice' && !Array.isArray(value.segments))) throw new Error('云端附件格式无效');
        await transaction(kind, 'readwrite', store => store.put(value));
    }

    window.AIUICloudLocal = {
        attachments, allKeys, readAsset, storeAsset,
        read: key => transaction('state', 'readonly', store => store.get(key)),
        write: (key, value) => transaction('state', 'readwrite', store => store.put(value, key)),
        resetOtherAccounts: owner => transaction('state', 'readwrite', store => {
            const request = store.openKeyCursor();
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if (typeof cursor.key === 'string' && cursor.key.startsWith('account:') && cursor.key !== 'account:' + owner) {
                    store.delete(cursor.key);
                }
                cursor.continue();
            };
        }),
        clearChatAssets: () => Promise.all(['image', 'voice', 'tool'].map(kind => transaction(kind, 'readwrite', store => store.clear()))),
        async clear() {
            await Promise.all(Object.keys(stores).map(kind => transaction(kind, 'readwrite', store => store.clear())));
        }
    };
})();
