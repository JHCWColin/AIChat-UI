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
    const store = createStore({
        getItem: key => read().get(key) ?? null,
        setItem(key, value) {
            const current = read();
            if (current.get(key) !== value) write(new Map(current).set(key, value));
        },
        removeItem(key) {
            const next = new Map(read());
            if (next.delete(key)) write(next);
        }
    });
    function readCloudRecords() {
        const value = read().get(store.RECORDS_KEY);
        return value == null ? null : JSON.parse(value);
    }
    return Object.assign(store, {
        readCloudRecords,
        writeCloudRecords(expected, value) {
            if (canonical(readCloudRecords()) !== canonical(expected)) return false;
            const next = new Map(read());
            if (value == null) next.delete(store.RECORDS_KEY);
            else {
                if (!Number.isSafeInteger(value.lastId) || !Array.isArray(value.records)
                    || value.records.some(record => !record || !Number.isSafeInteger(record.number)
                        || record.number < 1 || record.number > value.lastId || record.id !== 'm' + record.number
                        || typeof record.text !== 'string' || !record.text.trim() || record.text.length > 300)) {
                    throw new Error('云端记忆记录格式无效');
                }
                next.set(store.RECORDS_KEY, JSON.stringify(value));
            }
            write(next);
            return true;
        },
        clearCloudRecords() {
            const next = new Map(read());
            for (const key of next.keys()) {
                if (key === store.RECORDS_KEY || key.startsWith('aiui_memory_snapshot:')) {
                    next.delete(key);
                    if (key !== store.RECORDS_KEY) store.removeSnapshot(key.slice('aiui_memory_snapshot:'.length));
                }
            }
            write(next);
        }
    });
}

module.exports = { createDiskMemoryStore };
