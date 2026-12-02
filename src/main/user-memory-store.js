const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../renderer/user-memory');
const { canonical } = require('../shared/cloud-records');

function createDiskMemoryStore(directory) {
    const file = path.join(directory, 'user-memory.json');
    let data;
    function read() {
        if (data) return data;
        try {
            data = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8'))));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            data = new Map();
        }
        return data;
    }
    function write(next) {
        fs.mkdirSync(directory, { recursive: true });
        const temporary = file + '.tmp';
        fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(next)), { mode: 0o600 });
        fs.renameSync(temporary, file);
        data = next;
    }
    const legacyOwnerKey = 'cloud_memory_owner';
    const stores = new Map();
    function setLegacyOwner(owner) {
        if (owner && !read().has(legacyOwnerKey)) write(new Map(read()).set(legacyOwnerKey, owner));
    }
    function forAccount(owner) {
        const legacyOwner = read().get(legacyOwnerKey);
        const prefix = (!legacyOwner && !owner) || (legacyOwner && legacyOwner === owner)
            ? '' : `account:${owner || 'local'}:`;
        if (stores.has(prefix)) return stores.get(prefix);
        const scoped = makeStore(prefix);
        stores.set(prefix, scoped);
        return scoped;
    }
    function makeStore(prefix) {
        const storageKey = key => key === 'aiui_memory_enabled' ? key : prefix + key;
        const store = createStore({
            getItem: key => read().get(storageKey(key)) ?? null,
            setItem(key, value) {
                key = storageKey(key);
                const current = read();
                if (current.get(key) !== value) write(new Map(current).set(key, value));
            },
            removeItem(key) {
                key = storageKey(key);
                const next = new Map(read());
                if (next.delete(key)) write(next);
            }
        });
        function readCloudRecords() {
            const value = read().get(storageKey(store.RECORDS_KEY));
            return value == null ? null : JSON.parse(value);
        }
        return Object.assign(store, {
            readCloudRecords,
            writeCloudRecords(expected, value) {
                if (canonical(readCloudRecords()) !== canonical(expected)) return false;
                const next = new Map(read());
                if (value == null) next.delete(storageKey(store.RECORDS_KEY));
                else {
                    if (!Number.isSafeInteger(value.lastId) || !Array.isArray(value.records)
                        || value.records.some(record => !record || !Number.isSafeInteger(record.number)
                            || record.number < 1 || record.number > value.lastId || record.id !== 'm' + record.number
                            || typeof record.text !== 'string' || !record.text.trim() || record.text.length > 300)) {
                        throw new Error('云端记忆记录格式无效');
                    }
                    next.set(storageKey(store.RECORDS_KEY), JSON.stringify(value));
                }
                write(next);
                return true;
            }
        });
    }
    function clearCloudRecords() {
        const next = new Map(read());
        for (const key of next.keys()) {
            if (key === legacyOwnerKey || /^(?:account:[^:]+:)?(?:aiui_user_memory$|aiui_memory_snapshot:)/.test(key)) next.delete(key);
        }
        write(next);
        stores.clear();
    }
    return Object.assign(forAccount(undefined), { forAccount, setLegacyOwner, clearCloudRecords });
}

module.exports = { createDiskMemoryStore };
