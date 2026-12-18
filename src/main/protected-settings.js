'use strict';

const fs = require('node:fs');
const path = require('node:path');

const keys = new Set([
    'api_key', 'base_url', 'api_profiles', 'default_api_profile', 'voice_fish_profiles',
    'voice_fish_key', 'voice_fish_international_key', 'voice_fish_base',
    'voice_xf_appid', 'voice_xf_key', 'voice_xf_secret'
]);

// One store per app, shared by the main and preferences windows. Never replace
// unreadable ciphertext with a new (possibly empty) store.
function createProtectedSettings(directory, safeStorage) {
    const file = path.join(directory, 'protected-settings.bin');
    let persistent = false;
    let values = Object.create(null);
    function decode(bytes) {
        const result = JSON.parse(safeStorage.decryptString(bytes));
        if (!result || Array.isArray(result) || typeof result !== 'object' ||
            Object.entries(result).some(([key, value]) => !keys.has(key) || typeof value !== 'string')) {
            throw new Error('Invalid settings');
        }
        return result;
    }
    try {
        if (safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text') {
            if (fs.existsSync(file)) Object.assign(values, decode(fs.readFileSync(file)));
            persistent = true;
        }
    } catch { /* Keep the original file for the next startup. */ }

    return (operation, data) => {
        if (operation === 'keys') return Array.from(keys);
        if (operation === 'read' && keys.has(data)) return values[data] ?? null;
        if (!['migrate', 'write'].includes(operation) || !data || typeof data !== 'object') throw new Error('Invalid operation');
        const next = Object.assign(Object.create(null), values);
        for (const [key, value] of Object.entries(data)) {
            if (!keys.has(key) || (value !== null && typeof value !== 'string')) throw new Error('Invalid setting');
            if (operation === 'migrate' && key in next) continue;
            if (value === null) delete next[key];
            else next[key] = value;
        }
        const json = JSON.stringify(next);
        if (persistent && JSON.stringify(values) !== json) {
            try {
                const temporary = file + '.tmp';
                fs.writeFileSync(temporary, safeStorage.encryptString(json), { mode: 0o600 });
                if (JSON.stringify(decode(fs.readFileSync(temporary))) !== json) throw new Error('Verification failed');
                fs.renameSync(temporary, file);
            } catch { persistent = false; }
        }
        values = next;
        return { persistent };
    };
}
module.exports = { createProtectedSettings };
