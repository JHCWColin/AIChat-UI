'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const { registerCloudAccount } = require('../main/cloud-account');
const { createProtectedSettings } = require('../main/protected-settings');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-context-'));
app.setPath('userData', directory);
app.commandLine.appendSwitch('disable-gpu');
app.disableHardwareAcceleration();
const preload = path.join(directory, 'preload.js');
// Keep the real storage IPC and replace external services and native dialogs.
fs.writeFileSync(preload, `
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electronAPI', {
    isElectron: true,
    protectedSettings(operation, data) {
        const reply = ipcRenderer.sendSync('settings:protected', operation, data);
        if (reply.denied) throw new Error('denied');
        return reply.result;
    },
    readLargeChatHistory: () => ipcRenderer.sendSync('cloud:large-history', 'read').value,
    backupDamagedHistory: raw => ipcRenderer.sendSync('cloud:large-history', 'backup', raw),
    saveLargeChatHistory: raw => ipcRenderer.sendSync('cloud:large-history', 'write', raw),
    onAudioChatCompleted() {}, onTrayAction() {}, onPreferencesChanged() {}, onPreferencesClose() {},
    getPreferencesState: async () => ({}), preferencesChanged() {}, setAgentKeepAwake() {},
    getAgentWorkspace: async () => ({ path: 'fixture', exists: true, environment: 'Workspace marker' }),
    selectAgentWorkspace: () => ipcRenderer.invoke('test:select'),
    openAudioChat: data => ipcRenderer.invoke('test:voice', data),
    openDesktopWork: data => ipcRenderer.invoke('test:voice', data),
    notifyAgent() {}, updateAppearance() {}, onUsageStatisticsChanged() {}, getUsageStatistics: async () => ({}),
    countContextTokens: async () => 1, countContextBatch: async texts => ({ counts: texts.map(() => 1) })
});
`);
let main, prefs, release;
const sessions = [];
ipcMain.handle('test:select', () => new Promise(resolve => { release = resolve; }));
ipcMain.handle('test:voice', (_, payload) => { sessions.push(payload.targetChatId); });
registerCloudAccount({
    getMainWindow: () => main,
    isPreferences: event => prefs && prefs.webContents === event.sender && event.senderFrame === event.sender.mainFrame
});
function offscreen() {
    const win = new BrowserWindow({ show: false, webPreferences: { preload, offscreen: true, backgroundThrottling: false } });
    win.on('show', () => { throw new Error('Unexpected visible window'); });
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] },
        (_, done) => done({ cancel: true }));
    win.webContents.on('console-message', details => {
        if (details.level === 'error') console.error(details.message.slice(0, 300), details.lineNumber);
    });
    return win;
}
const evaluate = (win, source) => win.webContents.executeJavaScript(source);
const run = source => evaluate(main, source);
const page = path.resolve(__dirname, '../index.html');
async function ready(win) {
    for (let attempt = 0; attempt < 150; attempt++) {
        if (await evaluate(win, "Boolean(document.getElementById('input-max-lines'))")) return;
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error('UI did not initialize');
}
app.whenReady().then(async () => {
    main = offscreen();
    await main.loadFile(page);
    await ready(main);
    const legacy = {
        api_key: 'fixture-secret-123', base_url: 'https://fixture.invalid/v1',
        default_api_profile: JSON.stringify({ api_key: 'fixture-default' }),
        api_profiles: JSON.stringify({ demo: { api_key: 'fixture-named' } }),
        voice_xf_key: 'fixture-voice', voice_xf_secret: 'fixture-speech',
        voice_fish_key: 'fixture-fish', voice_fish_international_key: 'fixture-international'
    };
    await run(`Object.entries(${JSON.stringify(legacy)}).forEach(([key,value]) => localStorage.setItem(key,value));
        localStorage.setItem('first_setup_guide_shown','1');
        localStorage.setItem('chat_temp','1.2');
        localStorage.setItem('ai_chats','[null,{"id":"saved","messages":[null,{"role":"user","content":"kept"}]}]');`);
    await main.loadFile(page);
    await ready(main);
    assert.equal(await run("chats.find(chat => chat.id === 'saved').messages[0].content"), 'kept');
    assert.equal(await run("localStorage.getItem('chat_temp')"), null);
    const keys = Object.keys(legacy);
    assert.equal(await run(`${JSON.stringify(keys)}.every(key => localStorage.getItem(key) === null)`), true);
    const disk = createProtectedSettings(directory, safeStorage);
    for (const key of keys) assert.equal(disk('read', key), legacy[key]);
    assert.equal(fs.readFileSync(path.join(directory, 'protected-settings.bin')).includes('fixture-'), false);
    assert.equal(await run("readApiProfiles().demo.settings.api_key"), 'fixture-named');
    prefs = offscreen();
    await prefs.loadFile(page, { query: { preferences: '1' } });
    await ready(prefs);
    assert.equal(await evaluate(prefs, "getAPIKey()"), legacy.api_key);
    await evaluate(prefs, "settingStorage.setItem('api_key','fixture-updated')");
    assert.equal(await run("getAPIKey()"), 'fixture-updated');
    prefs.destroy();
    prefs = null;
    console.log('System encryption, migration, preferences and partial history recovery passed');
    await run(`closeSetupGuide(); document.body.inert = false;
        window.calls = [];
        window.fetch = async (url, options) => {
            const body = JSON.parse(options.body);
            calls.push(body);
            return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason:'stop' }] }),
                { headers: { 'content-type': 'application/json' } });
        };
        localStorage.setItem('request_endpoint','/chat/completions');
        applyTextModelList(['fixture-model'], 'fixture-model');
        window.inputEl = document.getElementById('user-input');
        inputEl.value = 'workspace task';
        document.getElementById('mode-agent').click();
        window.bindingTest = chooseAgentProject();
        window.sendTest = Promise.all([sendMessage(),sendMessage()]);
        void 0;`);
    assert.equal(await run("Boolean(document.querySelector('.context-preparing .running .agent-tool-summary-text'))"), true);
    assert.equal(await run('calls.length'), 0);
    assert.equal(typeof release, 'function');
    release({ exists: true, path: 'fixture', environment: 'Workspace marker' });
    await run('sendTest.then(() => true)');
    assert.equal(await run('calls.length'), 1);
    assert.equal(await run("JSON.stringify(calls[0]).includes('Tool Definitions') && JSON.stringify(calls[0]).includes('Workspace marker')"), true);
    assert.equal(await run("'temperature' in calls[0] || !!document.querySelector('.context-preparing')"), false);
    console.log('Delayed Agent binding and duplicate send passed');
    const next = await run("createNewChat()");
    release = null;
    await run("inputEl.value='keep draft'; window.cancelTest = Promise.all([chooseAgentProject(), sendMessage()]); void 0");
    await run("document.body.offsetHeight");
    release({ canceled: true });
    await run("cancelTest.then(() => true)");
    assert.equal(await run('inputEl.value'), 'keep draft');
    assert.equal(await run('calls.length'), 1);
    await run("document.getElementById('mode-chat').click(); window.pendingDone = null; pendingCompaction = new Promise(resolve => pendingDone=resolve); window.normalTest=sendMessage(); void 0");
    assert.equal(await run("calls.length"), 1);
    await run("pendingDone(); pendingCompaction=null; normalTest.then(() => true)");
    assert.equal(await run("calls.length"), 2);
    assert.equal(await run("JSON.stringify(calls[1]).includes('Tool Definitions') || 'temperature' in calls[1]"), false);
    await run("window.voiceReady = null; pendingRender = new Promise(resolve => voiceReady = resolve); window.voiceStart = startAudioChat(); void 0");
    assert.deepEqual(sessions, []);
    await run("voiceReady(); voiceStart.then(() => startDesktopWork())");
    assert.deepEqual(sessions, [next, next]);
    await run(`window.retryButton = document.querySelector('.message-footer button');
        window.retryTask = retryLastResponse({ currentTarget: retryButton }); void 0;`);
    await run('retryTask.then(() => true)');
    assert.equal(await run("calls.length === 3 && !JSON.stringify(calls[2]).includes('Tool Definitions')"), true);
    await run("document.getElementById('mode-agent').click()");
    assert.equal(await run("activeChatId !== " + JSON.stringify(next) + " && chats[0].agentEnabled && !chats[1].agentEnabled"), true);
    await run(`window.hydrate = null;
        window.AIUICloudSync = { openChat: chat => new Promise(resolve => {
            window.hydrate = () => { delete chat.cloudPlaceholder; resolve(true); };
        }), claimChats() {}, changed() {}, cloudButton() {} };
        chats.push({ id:'remote', title:'Remote', messages:[], cloudPlaceholder:'hash' });
        switchChat('remote', { fromHistory:true });
        inputEl.value='pending cloud';
        window.cloudSend=sendMessage(); void 0;`);
    assert.equal(await run('calls.length'), 3);
    await run('hydrate(); cloudSend.then(() => true)');
    assert.equal(await run("activeChatId === 'remote' && chats.find(c=>c.id==='remote').messages[0].content === 'pending cloud'"), true);
    fs.writeFileSync(path.join(directory, 'large-chat-history.json'), '[broken');
    await main.loadFile(page);
    await ready(main);
    assert.equal(await run("Boolean(activeChatId) && !window.historyReadOnly"), true);
    assert.ok(fs.readdirSync(directory).filter(name => name.startsWith('damaged-history-'))
        .some(name => fs.readFileSync(path.join(directory,name),'utf8') === '[broken'));
    assert.equal(main.isVisible(), false);
    console.log('Retry, cancellation, normal/voice/desktop context, cloud selection and corrupt large history passed');
    app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
setTimeout(() => { console.error('Timeout'); app.exit(1); }, 30000).unref();
