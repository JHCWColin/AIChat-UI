'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const { createProtectedSettings } = require('../main/protected-settings');
const source = fs.readFileSync(path.join(__dirname, '../renderer/protected-settings.js'), 'utf8');

function fixture(t, backend, initial = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-protected-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const storage = new Map(Object.entries(initial));
    const localStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
    };
    const start = () => {
        const context = {
            localStorage, document: { readyState: 'loading' }, addEventListener() {},
            electronAPI: backend ? { isElectron:true, protectedSettings:createProtectedSettings(directory, backend) } : undefined
        };
        context.window = context;
        vm.runInNewContext(source, context);
        return context.settingStorage;
    };
    return { directory, storage, start };
}

test('unavailable and insecure key stores never receive new plaintext credentials', t => {
    for (const backend of [
        { isEncryptionAvailable: () => false },
        { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text' },
        { isEncryptionAvailable: () => true, encryptString: () => { throw new Error('locked'); } }
    ]) {
        const f = fixture(t, backend, { api_key:'old' });
        const settings = f.start();
        assert.equal(settings.getItem('api_key'), 'old');
        settings.writeConnection({ api_key:'new', base_url:'https://example.invalid' });
        assert.equal(settings.getItem('api_key'), 'new');
        assert.deepEqual([...f.storage], [['api_key','old']]);
        assert.deepEqual(fs.readdirSync(f.directory), []);
    }
});

test('unreadable ciphertext stays intact and never gets overwritten by temporary settings', t => {
    const f = fixture(t, { isEncryptionAvailable: () => true, decryptString: () => { throw new Error('locked'); } });
    const file = path.join(f.directory, 'protected-settings.bin');
    fs.writeFileSync(file, 'unreadable');
    const settings = f.start();
    settings.setItem('voice_fish_profiles', 'temporary');
    assert.equal(settings.getItem('voice_fish_profiles'), 'temporary');
    assert.equal(fs.readFileSync(file,'utf8'), 'unreadable');
    assert.equal(f.storage.size, 0);
});

test('non-desktop storage continues to use the existing settings', t => {
    const f = fixture(t, null, { api_key:'original' });
    const settings = f.start();
    assert.equal(settings.getItem('api_key'), 'original');
    settings.setItem('api_key', 'changed');
    assert.equal(f.start().getItem('api_key'), 'changed');
});
