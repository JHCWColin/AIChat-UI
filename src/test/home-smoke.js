'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const electron = require('electron');
const { app, BrowserWindow } = electron;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-home-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');
let cancelFolderSelection = false;
let folder = path.join(profile, 'POV片头');
fs.mkdirSync(folder);
const legacy = { old: 'D:\\Code\\ai-fn', remote: 'd:/code/AI-FN/' };
for (let i = 0; i < 13; i++) legacy['later' + i] = 'D:\\later' + i;
fs.writeFileSync(path.join(profile, 'agent-workspaces.json'), JSON.stringify(legacy));
let counts = 0;
const handle = electron.ipcMain.handle.bind(electron.ipcMain);
electron.ipcMain.handle = (channel, handler) => handle(channel, channel !== 'context:count' ? handler :
    (...args) => { counts++; return handler(...args); });
const load = Module._load;
Module._load = function(id, ...args) {
    if (id !== 'electron') return load.call(this, id, ...args);
    return {
        ...electron,
        BrowserWindow: class extends BrowserWindow {
            constructor(options) {
                super({ ...options, show: false, webPreferences: { ...options.webPreferences, backgroundThrottling: false, offscreen: true } });
            }
            show() {}
            focus() {}
        },
        Tray: class extends EventEmitter { setToolTip() {} setContextMenu() {} isDestroyed() { return false; } },
        powerSaveBlocker: { start: () => 1, stop() {} },
        dialog: { showOpenDialog: async () => cancelFolderSelection ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [folder] } }
    };
};
require('../main/main');

async function until(callback, description) {
    for (let i = 0; i < 500; i++) {
        const result = await callback();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error(`Timed out waiting for ${description}`);
}

app.whenReady().then(async () => {
    const win = await until(() => BrowserWindow.getAllWindows().find(item => /index\.html$/.test(item.webContents.getURL())), 'main');
    const run = async source => {
        try { return await win.webContents.executeJavaScript(source, true); }
        catch (cause) { throw new Error(`Renderer evaluation failed: ${source}`, { cause }); }
    };
    win.webContents.on('console-message', ({level,message}) => { if (level === 'error') console.error(message); });
    const click = id => run("document.getElementById('" + id + "').click()");
    const wait = condition => until(() => run(condition), condition);
    const shot = async name => {
        if (!process.env.AIUI_SCREENSHOTS) return;
        await new Promise(resolve => setTimeout(resolve, 460));
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.join(process.env.AIUI_SCREENSHOTS, 'home-' + name + '.jpg'), image.resize({ width:win.getContentSize()[0] }).toJPEG(93));
    };
    await wait("!!document.getElementById('mode-agent') && !document.documentElement.hasAttribute('data-ui-pending')");
    await wait("document.getElementById('setup-guide-modal').classList.contains('modal-active')");
    win.setContentSize(1260, 804);
    await run("closeSetupGuide(); localStorage.setItem('first_setup_guide_shown','1'); I18N.setLocale('en'); setTheme('dark',false)");
    assert.ok(await run("getComputedStyle(document.body).backgroundImage.includes('assets/backgrounds/1.JPG') && getComputedStyle(document.querySelector('main.chat-container')).backgroundColor === 'rgba(0, 0, 0, 0)'"));
    const draft = await run("activeChatId");
    await shot('chat');
    assert.deepEqual(await run(`(() => {
        const heading = document.getElementById('welcome-prompt');
        const text = heading.textContent;
        AIUIHome.refresh();
        const gap = document.querySelector('.input-area').getBoundingClientRect().top - heading.getBoundingClientRect().bottom;
        return [Number(getComputedStyle(heading).fontWeight) >= 700, gap >= 29, heading.textContent === text];
    })()`), [true,true,true]);
    assert.deepEqual(await run(`deduplicateDrafts([
        {id:1,title:'新对话',messages:[]}, {id:2,messages:[]},
        {id:3,messages:[],cloudPlaceholder:'x'}, {id:4,messages:[],canvasCode:['saved']},
        {id:5,messages:[{role:'user',content:'sent'}]}
    ],2).map(chat=>chat.id)`),[2,3,4,5]);
    await click('profile-trigger');
    await shot('menu');
    const glass = async selector => run(`(() => {
        const style = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
        return [style.backgroundColor, style.backdropFilter];
    })()`);
    assert.deepEqual(await glass('#profile-menu'), await glass('.model-choice-popover'));
    await run("AIUIEnhancements.closeChoices(); setLiquidGlass('none')");
    await click('model-selector-trigger');
    await run("AIUIEnhancements.closeChoices()");
    await wait("getComputedStyle(document.querySelector('.model-choice-popover')).opacity === '0'");
    await click('language-btn');
    assert.equal(await run("document.querySelectorAll('#language-dialog[open] [aria-pressed=true]').length"), 1);
    const islandSurfaces = ['#voice-notification', '#voice-replay-island > div', '#cloud-sync-island'];
    for (const theme of ['dark', 'light']) {
        await run(`setTheme('${theme}')`);
        const tints = [];
        for (const [level, blur] of [['none','none'], ['clear','blur(6.4px)'], ['balanced','blur(11.2px)'], ['opaque','blur(16px)']]) {
            await run(`document.querySelector('[data-glass-level=${level}]').click()`);
            const style = await glass('#language-dialog');
            assert.deepEqual(style, await glass('.model-choice-popover'));
            assert.equal(style[1], blur);
            if (level === 'none') {
                assert.equal(style[0], theme === 'light' ? 'rgb(240, 240, 245)' : 'rgb(30, 30, 35)');
                assert.equal(await run("getComputedStyle(document.querySelector('.model-choice-popover')).opacity"), '0');
                for (const selector of islandSurfaces) {
                    assert.deepEqual(await glass(selector), [style[0], 'none'], `${selector} is opaque in ${theme} mode`);
                }
            } else {
                tints.push(Number(style[0].match(/, ([\d.]+)\)$/)?.[1]));
                for (const selector of islandSurfaces) {
                    const [background, filter] = await glass(selector);
                    assert.match(background, /^rgba\(/, `${selector} has a translucent background at ${level}`);
                    assert.match(filter, /^blur\(/, `${selector} has a blurred backdrop at ${level}`);
                }
            }
            assert.equal(await run("document.querySelector('[data-glass-level][aria-pressed=true]').dataset.glassLevel"), level);
        }
        assert.ok(tints[0] < tints[1] && tints[1] < tints[2]);
    }
    await run("localStorage.setItem('theme','light'); setTheme('light',false); const dialog=document.getElementById('language-dialog'); if(!dialog.open) dialog.showModal()");
    await wait("document.body.classList.contains('theme-light') && document.getElementById('language-dialog').open");
    await wait("getComputedStyle(document.getElementById('language-dialog'),'::backdrop').backgroundColor === 'rgba(0, 0, 0, 0.18)'", 'light language backdrop');
    assert.equal(await run("getComputedStyle(document.getElementById('language-dialog'),'::backdrop').backgroundColor"), 'rgba(0, 0, 0, 0.18)');
    await run("setTheme('dark',false)");
    await shot('language');
    const settleLanguageDialog = () => run(`(async () => {
        await new Promise(requestAnimationFrame);
        const dialog = document.getElementById('language-dialog');
        await Promise.all(dialog.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
    })()`);
    const input = win.webContents.debugger;
    input.attach();
    try {
        for (const [theme, accent, color, locale] of [
            ['dark', 'sky', '#38bdf8', 'ja'],
            ['light', 'sky', '#38bdf8', 'en'],
            ['dark', 'claude', '#d97757', 'ko'],
            ['light', 'claude', '#d97757', 'zh-CN']
        ]) {
            await run(`setTheme('${theme}', false); setAccentColor('${accent}', false)`);
            const selector = JSON.stringify(`#language-options [data-locale="${locale}"]`);
            const expected = await run(`(() => {
                const sample = document.createElement('span');
                sample.style.backgroundColor = 'color-mix(in srgb, ${color} 14%, transparent)';
                document.body.append(sample);
                const background = getComputedStyle(sample).backgroundColor;
                sample.remove();
                return background;
            })()`);
            const background = () => run(`getComputedStyle(document.querySelector(${selector})).backgroundColor`);
            await settleLanguageDialog();
            const target = await run(`(() => {
                const rect = document.querySelector(${selector}).getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()`);
            const mouse = (type, position, extra = {}) => input.sendCommand('Input.dispatchMouseEvent', { type, ...position, ...extra });
            await mouse('mouseMoved', target);
            await mouse('mousePressed', target, { button: 'left', clickCount: 1 });
            await mouse('mouseReleased', target, { button: 'left', clickCount: 1 });
            assert.equal(await run('I18N.getLocale()'), locale);
            assert.deepEqual(await run(`(() => ({
                open: document.getElementById('language-dialog').open,
                selected: [...document.querySelectorAll('#language-options [aria-pressed=true]')].map(button => button.dataset.locale),
                hovered: document.querySelector(${selector}).matches(':hover'),
                light: document.body.classList.contains('theme-light')
            }))()`), { open: true, selected: [locale], hovered: true, light: theme === 'light' });
            await settleLanguageDialog();
            assert.equal(await background(), expected, `${locale} has the ${accent} background while hovered in ${theme} mode`);
            await mouse('mouseMoved', { x: 1, y: 1 });
            await run("document.getElementById('language-dialog').close()");
            await click('language-btn');
            await settleLanguageDialog();
            assert.equal(await background(), expected, `${locale} keeps the ${accent} background when reopened`);
            assert.ok(await run(`Array.from(document.querySelectorAll('#language-options [aria-pressed=false]')).every(
                button => getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)'
            )`), 'unselected languages have no background');
        }
    } finally {
        input.detach();
    }
    await run("setTheme('dark', false); setAccentColor('green', false)");
    await click('history-new-chat');
    assert.equal(await run("document.getElementById('voice-notification').textContent"), '当前已经是新对话了');
    await run("hideVoiceNotification(); const t=document.getElementById('user-input'); t.value='测试草稿'; t.dispatchEvent(new Event('input'))");
    assert.ok(await run("!readChatsFromStorage().includes('测试草稿') && !AIUICloudRecords.isHistory(chats[0])"));
    await win.loadFile(path.resolve(__dirname, '../index.html'));
    await wait("!!document.getElementById('mode-agent') && !document.documentElement.hasAttribute('data-ui-pending')");
    assert.equal(await run("document.getElementById('user-input').value"),'测试草稿');
    const previousHeading = await run("document.getElementById('welcome-prompt').textContent");
    await click('mode-agent');
    assert.notEqual(await run("document.getElementById('welcome-prompt').textContent"), previousHeading);
    assert.deepEqual(await run("[activeChatId, chats.length, chats[0].agentEnabled,document.getElementById('user-input').value]"), [draft,1,true,'测试草稿']);
    const bind = async () => {
        const expected = await fs.promises.realpath(folder);
        await wait("chats[0].agentWorkspace === " + JSON.stringify(expected));
    };
    await click('project-trigger');
    await run("document.querySelector('#project-menu button').click()");
    await bind();
    await shot('agent');
    const old = folder;
    folder = path.join(profile, '新专案');
    fs.mkdirSync(folder);
    await run("void chooseAgentProject()");
    await bind();
    await click('project-trigger');
    await shot('projects');
    await click('command-mode-trigger');
    assert.deepEqual(await glass('#project-menu'), await glass('.mode-choice-popover'));
    await click('project-trigger');
    assert.ok(await run(`(() => {
        const project = document.querySelector('#project-menu .choice-options');
        const normal = document.querySelector('.mode-choice-popover .choice-options');
        return parseFloat(getComputedStyle(project).gap) < parseFloat(getComputedStyle(normal).gap) &&
            parseFloat(getComputedStyle(project.firstElementChild).paddingTop) < parseFloat(getComputedStyle(normal.firstElementChild).paddingTop);
    })()`));
    await run("document.querySelectorAll('#project-menu .choice-options button')[1].click()");
    folder = old;
    await bind();
    await run("AIUIHome.setUser({nickname:'Colin'}); setTheme('light',false)");
    await shot('light');
    assert.deepEqual(await glass('#profile-menu'), await glass('.model-choice-popover'));
    assert.ok(await run(`(() => {
        const a = getComputedStyle(document.getElementById('personal-greeting'));
        const b = getComputedStyle(document.getElementById('welcome-prompt'));
        return a.fontFamily === b.fontFamily && a.fontWeight === b.fontWeight && parseFloat(a.fontSize) > 15;
    })()`));
    assert.ok(await run("document.querySelector('.chat-welcome').textContent.includes('Colin')"));
    await run(`(() => {
        const add = (id, title, extra) => chats.push({ id, title, agentEnabled:true, messages:[{role:'user',content:title}], ...extra });
        add('old', '这是个什么项目');
        add('remote', '克隆旧项目', {messages:[], cloudPlaceholder:'hash'});
        add('other', '同名的另一个目录', {agentEnvironment:'OS: Windows\\nWorkspace: D:/other/ai-fn\\nNode: v22'});
        add('loose', '读取桌面上的两个文件');
        add('current', '同一个专案', {agentWorkspace:'D:/Code/ai-fn'});
        renderChatHistory();
    })()`);
    await shot('history');
    assert.deepEqual(await run(`(() => {
        const groups = [...document.querySelectorAll('.project-history')];
        const gap = group => group.nextElementSibling.getBoundingClientRect().top - group.getBoundingClientRect().bottom;
        return [groups.length, groups[0].querySelectorAll('.history-entry').length,
            groups[1].nextElementSibling.dataset.chatId, ...groups.map(group => gap(group) >= 16)];
    })()`), [2,3,'loose',true,true]);
    await run("switchChat('loose');");
    assert.equal(await run("document.getElementById('user-input').value"),'');
    await run("switchChat(chats[0].id); chats.splice(1); renderChatHistory()");
    assert.equal(await run("document.getElementById('user-input').value"),'测试草稿');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(counts, 0, 'no counting on startup, drafts, switching modes or binding workspaces');
    await run("resetInputState()");
    assert.equal(await run("localStorage.getItem(composerDraftKey)"),null);
    await run("chats[0].messages.push({role:'user',content:'task'}); chats[0].title='task'; switchChat(activeChatId)");
    await wait("document.getElementById('token-estimate').textContent.startsWith('Toks:')");
    assert.ok(counts > 0);
    await wait("!!document.querySelector('.project-history')");
    await run("document.querySelector('.project-history>button').click()");
    assert.equal(await run("document.querySelector('.project-history>div').inert"),true);
    assert.equal(await run("chooseAgentProject()"), false);
    assert.equal(await run("document.getElementById('project-trigger').hidden"),true);
    await click('mode-chat');
    assert.deepEqual(await run("[chats.length, chats[0].agentEnabled, chats[1].agentEnabled, document.querySelectorAll('.history-entry').length]"),[2,false,true,1]);
    const next = await run("activeChatId");
    await click('mode-agent');
    assert.deepEqual(await run("[activeChatId, chats.length, document.querySelectorAll('.history-entry').length]"),[next,2,2]);
    await run("switchChat(chats[1].id)");
    fs.rmdirSync(folder);
    await run("ensureAgentWorkspaceAvailable(chats[1])");
    assert.equal(await run("document.getElementById('project-trigger').hidden"),false);
    folder = path.join(profile, '新专案');
    assert.equal(await run("chooseAgentProject()"), true);
    await click('mode-chat');
    assert.equal(await run("activeChatId"), next);
    await run("switchToImageGeneration()");
    await click('mode-agent');
    assert.equal(await run("isImageMode"), false);
    win.setMinimumSize(340,480);
    win.setContentSize(420,700);
    await run("hideVoiceNotification(); toggleSidebar(false)");
    await shot('mobile');
    assert.equal(await run("document.querySelector('.input-selector-row').scrollWidth <= document.querySelector('.input-selector-row').clientWidth"),true);
    win.setContentSize(1260,804);
    cancelFolderSelection = true;
    await run("AIUIHome.suggestedProject = () => undefined; void 0");
    await run("setTheme('dark',false); const t=document.getElementById('user-input'); t.value='测试接口转接'; t.dispatchEvent(new Event('input')); window.firstSend=sendMessage(); void 0");
    await run('firstSend');
    cancelFolderSelection = false;
    assert.equal(await run("JSON.parse(localStorage.getItem(composerDraftKey)).text"), '测试接口转接');
    assert.deepEqual(await run("[chats[0].messages.length,document.getElementById('user-input').value]"), [0,'测试接口转接']);
    await run(`
        localStorage.setItem('request_endpoint','/responses');
        localStorage.setItem('agent_native_notifications','false');
        applyTextModelList(['fixture-model'],'fixture-model');
        window.requests=0;
        window.fetch=async () => {
            if (++requests === 1) return new Response('501 Not Implemented', {status:501});
            await new Promise(resolve => window.finishReply = resolve);
            return new Response(JSON.stringify({choices:[{message:{role:'assistant',content:'已完成。'},finish_reason:'stop'}]}),
                {headers:{'content-type':'application/json'}});
        };
        window.secondSend=sendMessage(); void 0;
    `);
    await wait("!!window.finishReply");
    assert.equal(await run("localStorage.getItem(composerDraftKey)"),null);
    assert.deepEqual(await run("[requests, chats[0].messages[0].role,document.getElementById('project-trigger').hidden]"),[2,'user',true]);
    assert.equal(await run(`(() => {
        const notice = document.querySelector('.agent-endpoint-fallback-row .agent-round-summary');
        const tool = appendAgentToolMessageToUI({toolName:'start_process',arguments:{command:'npm run build'},status:'done',result:{success:true}});
        const summary = tool.querySelector('.agent-tool-summary');
        return !!notice && !notice.querySelector('svg') && getComputedStyle(notice).color === getComputedStyle(summary).color &&
            getComputedStyle(tool.querySelector('.agent-tool-row')).borderLeftWidth === '0px';
    })()`),true);
    await run('hideVoiceNotification()');
    await shot('activity');
    await run('finishReply(); secondSend');
    console.log('Home, modes, projects, language, account and Agent activity passed');
    app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
setTimeout(() => app.exit(1), 45000).unref();
