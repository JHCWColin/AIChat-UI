'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const electron = require('electron');
const { app, BrowserWindow } = electron;
const { canonical } = require('../shared/cloud-records');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-beta4-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');

// Exercise the real windows and IPC while keeping windows, the tray and sleep state off the host desktop.
function HiddenWindow(options) {
    const win = new BrowserWindow({ ...options, show: false, webPreferences: { ...options.webPreferences, backgroundThrottling: false } });
    win.show = () => {};
    win.focus = () => {};
    return win;
}
Object.setPrototypeOf(HiddenWindow, BrowserWindow);
class HiddenTray extends EventEmitter {
    setToolTip() {}
    setContextMenu() {}
    isDestroyed() { return false; }
}
let awake = false;
const originalLoad = Module._load;
Module._load = function (id, ...args) {
    if (id !== 'electron') return originalLoad.call(this, id, ...args);
    return {
        ...electron, BrowserWindow: HiddenWindow, Tray: HiddenTray,
        dialog: { showMessageBox: async () => ({ response: 1 }) },
        powerSaveBlocker: {
            start: type => { assert.equal(type, 'prevent-app-suspension'); awake = true; return 1; },
            stop: () => { awake = false; }
        }
    };
};

let user = null;
require('../main/cloud-auth').createCloudAuth = ({ update }) => ({
    state: () => ({ user, persistent: false }),
    async startOAuth(id) { user = { id, nickname: id, providers: [] }; update(); },
    async signOut() { user = null; update(); },
    async session(owner) { assert.equal(user?.id, owner); return { user }; },
    dispose() {}
});
const records = { first: new Map(), second: new Map() };
const staged = new Map();
function store(owner, key, value) {
    const json = value && canonical(value);
    const hash = json && createHash('sha256').update(json).digest('hex');
    if (hash) staged.set(hash, json);
    const row = { record_key: key, revision: Math.max(0, ...Array.from(records[owner].values(), item => item.revision)) + 1,
        hash, parts: hash ? 1 : 0 };
    records[owner].set(key, row);
    return row;
}
require('../main/cloud-supabase').createCloudTransport = (_fetch, session) => {
    const owner = session.user.id;
    return {
        changes: async after => Array.from(records[owner].values()).filter(row => row.revision > after).sort((a, b) => a.revision - b.revision),
        download: async hash => staged.get(hash),
        stage: async (hash, json) => { staged.set(hash, json); return 1; },
        apply: async (_after, changes) => changes.map(change => store(owner, change.record_key,
            change.hash && JSON.parse(staged.get(change.hash))))
    };
};
require('../main/main');

const run = async (win, script) => {
    try { return await win.webContents.executeJavaScript(script); }
    catch (error) { throw new Error(`${error.message}\n${script}`, { cause: error }); }
};
async function until(check, name) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(`Timed out: ${name}`);
}
const getWindow = pattern => until(() => BrowserWindow.getAllWindows().find(win => pattern.test(win.webContents.getURL())), String(pattern));
const signedIn = (win, id) => run(win, `accountAPI.profile('oauth', ${JSON.stringify(id)})`);
const sync = win => run(win, "accountAPI.profile('sync')");
const body = (owner, key) => JSON.parse(staged.get(records[owner].get(key).hash));

app.whenReady().then(async () => {
    const main = await getWindow(/index\.html$/);
    await until(() => run(main, "Boolean(window.AIUICloudSync && !document.getElementById('account-btn').hidden)"), 'main ready');
    await run(main, "localStorage.setItem('first_setup_guide_shown', 'true'); electronAPI.openAccount()");
    const account = await getWindow(/account\.html$/);

    store('second', 'chat:shared', { id: 'shared', title: 'Second account', messages: [{ role: 'user', content: 'second only' }] });
    await signedIn(account, 'first');
    await run(main, `(async () => {
        chats.push({ id: 'shared', title: 'First account', messages: [{ role: 'user', content: 'first only' }] });
        saveChatsToStorage();
        window.AIUIMemory.applyCalls([{ name: 'manage_memory', args: { action: 'add', text: 'first private memory' } }]);
        renderChatHistory();
    })()`);
    await sync(account);
    await until(() => records.first.get('chat:shared')?.hash && records.first.get('memory:user')?.hash, 'first upload');
    await run(account, "accountAPI.profile('logout')");
    await signedIn(account, 'second');
    await sync(account);
    await until(() => run(main, "chats.some(chat => chat.title === 'Second account')"), 'second download');
    assert.equal(await run(main, "document.querySelector('[data-chat-id=shared] .chat-cloud-status svg').classList.contains('lucide-cloud-off')"), true);
    assert.deepEqual(await run(main, "window.AIUIMemory.list()"), []);
    assert.equal(body('second', 'chat:shared').title, 'Second account');
    assert.equal(records.second.has('memory:user'), false);
    assert.equal(await run(main, "chats.find(chat => chat.title === 'Second account').id !== 'shared'"), true);

    await run(main, "chats.find(chat => chat.id === 'shared').title = 'First edited locally'; saveChatsToStorage()");
    await run(account, "accountAPI.profile('logout')");
    await signedIn(account, 'first');
    await sync(account);
    await until(() => body('first', 'chat:shared').title === 'First edited locally', 'first resumes');
    assert.equal(body('second', 'chat:shared').title, 'Second account');
    assert.equal((await run(main, 'window.AIUIMemory.list()'))[0].text, 'first private memory');

    await run(account, "accountAPI.profile('logout')");
    await signedIn(account, 'second');
    await run(main, "electronAPI.openPreferences()");
    const preferences = await getWindow(/preferences=1$/);
    assert.equal(await run(preferences, "document.querySelector('#section-ai-chat').lastElementChild.id"), 'clear-chat-history-card');
    assert.equal(await run(preferences, "document.querySelector('#agent-keep-awake').checked"), true);
    assert.equal(awake, true);
    await run(preferences, "document.querySelector('[data-section=agent]').click(); document.querySelector('#agent-keep-awake').click()");
    await until(() => !awake, 'wake preference reaches main process');
    await run(preferences, "document.querySelector('#agent-tool-prompt-default').value = 'expanded'; document.querySelector('#agent-tool-prompt-default').dispatchEvent(new Event('change', { bubbles: true }))");
    assert.deepEqual(await run(main, String.raw`(() => {
        const row = appendAgentRoundSummaryUI({ live: true, messages: [{ toolName: 'read_file_range', arguments: { path: 'file' }, status: 'done',
            result: { success: true, content: Array.from({ length: 14 }, (_, index) => 'line ' + index).join('\n') } }] });
        const result = [row.querySelector('.agent-round-summary').getAttribute('aria-expanded'),
            row.querySelector('.agent-tool-summary').getAttribute('aria-expanded'), row.querySelectorAll('.agent-tool-preview-line').length];
        row.remove();
        return result;
    })()`), ['true', 'false', 14]);
    assert.equal((await run(main, "electronAPI.checkAgentCommand('git status')")).allowed, false);
    await run(main, "electronAPI.addAgentAllowedCommand('git status')");
    assert.equal((await run(main, "electronAPI.checkAgentCommand('git status')")).allowed, true);

    await run(main, "electronAPI.addUsageStatistics('agent', { input: 1700000, output: 25 })");
    await run(preferences, "document.querySelector('[data-section=usage]').click()");
    await until(() => run(preferences, "document.querySelectorAll('.usage-bar').length === 30"), 'usage chart');
    await run(preferences, "document.querySelector('[data-view=table]').click()");
    assert.equal(await run(preferences, "document.querySelectorAll('.usage-table-scroll tbody tr').length"), 30);
    assert.equal(await run(preferences, "document.querySelector('.usage-table-scroll tbody tr:last-child td:last-child').textContent"), '1.7M');

    await run(preferences, "document.querySelector('[data-section=ai-chat]').click(); document.querySelector('#clear-chat-history').click(); resolveDangerConfirm(true)");
    await until(() => records.second.get('chat:shared')?.hash === null, 'clear reaches second account');
    assert.equal(await run(main, 'chats.filter(AIUICloudRecords.isHistory).length'), 0);
    assert.equal(body('first', 'chat:shared').title, 'First edited locally');
    assert.ok(BrowserWindow.getAllWindows().every(win => !win.isVisible()));
    console.log('Headless cloud account, preferences, Agent and usage checks passed');
    app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });

setTimeout(() => { console.error('Headless smoke test timed out'); app.exit(1); }, 65000).unref();
