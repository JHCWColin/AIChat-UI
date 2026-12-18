'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const electron = require('electron');
const { app, BrowserWindow } = electron;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aiui-beta8-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-gpu');
const load = Module._load;
Module._load = function(id, ...args) {
    if (id !== 'electron') return load.call(this, id, ...args);
    return {
        ...electron,
        BrowserWindow: class extends BrowserWindow {
            constructor(options) {
                super({ ...options, show: false, webPreferences: { ...options.webPreferences, backgroundThrottling: false } });
            }
            show() {}
            focus() {}
        },
        Tray: class extends EventEmitter { setToolTip() {} setContextMenu() {} isDestroyed() { return false; } },
        powerSaveBlocker: { start: () => 1, stop() {} },
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [profile] }) }
    };
};
require('../main/main');

function deferred() {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    return { promise, release };
}

async function until(callback, description) {
    for (let i = 0; i < 500; i++) {
        const result = await callback();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error(`Timed out waiting for ${description}`);
}

const auto = deferred();
const manual = deferred();
const secondRound = deferred();
const agentRequests = [];
const summaryRequests = [];
const reply = text => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }];
const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') return res.end();
    if (!req.url.endsWith('/responses')) { res.statusCode = 404; return res.end(); }
    let source = '';
    for await (const chunk of req) source += chunk;
    const payload = JSON.parse(source);
    if (!payload.stream) {
        summaryRequests.push(payload);
        const first = summaryRequests.length === 1;
        await (first ? auto.promise : manual.promise);
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ output: reply(first ? '早期任务已完成。' : '用户已选择方案 B。') }));
    }
    agentRequests.push(payload);
    let output;
    if (agentRequests.length === 1) {
        output = [{ type: 'function_call', call_id: 'question-1', name: 'functions.request_user_input_async',
            arguments: JSON.stringify({ questions: JSON.stringify([
                { id: 'choice', title: '请选择“下一步”', options: ['方案 A', '方案 B'] },
                { id: 'detail', title: '补充说明' }
            ]) }) }];
    } else if (agentRequests.length === 2) {
        await secondRound.promise;
        output = reply(JSON.stringify({ tool_call: { name: 'update_plan',
            arguments: { plan: [{ step: '核对方案', status: 'completed' }] } } }));
    } else if (agentRequests.length === 4) {
        output = [{ type: 'function_call', call_id: 'command-1', name: 'run_shell',
            arguments: JSON.stringify({ command: 'echo test-only', description: '测试命令确认面板' }) }];
    } else if (agentRequests.length === 6) {
        output = [{ type: 'function_call', call_id: 'question-2', name: 'ask_user_question',
            arguments: JSON.stringify({ questions: [{ id: 'detail', question: '继续测试吗？' }] }) }];
    } else {
        output = reply('任务已继续并完成。');
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.end(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output } })}\n\n`);
});

app.whenReady().then(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const win = await until(() => BrowserWindow.getAllWindows().find(item => item.webContents.getURL().endsWith('/index.html')), 'main window');
    const run = source => win.webContents.executeJavaScript(source);
    await until(() => run('Boolean(window.AIUIEnhancements && window.requestAgentLoop)'), 'renderer scripts');
    const version = await run('electronAPI.getAppVersion()');
    assert.match(version, /^V\d+\.\d+\.\d+/);
    await until(() => run(`document.getElementById('app-version').textContent === ${JSON.stringify(version)}`), 'main window version');
    assert.equal(win.isVisible(), false);
    await run(`(async () => {
        localStorage.setItem('first_setup_guide_shown', 'true');
        settingStorage.setItem('base_url', 'http://127.0.0.1:${server.address().port}/v1');
        settingStorage.setItem('api_key', 'test-only');
        localStorage.setItem('request_endpoint', '/responses');
        localStorage.setItem('agent_native_notifications', 'false');
        window.cardFades = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
            if (this.matches('.agent-question-row, .agent-command-approval-row')) {
                window.cardFades.push({ type: this.className.split(' ').at(-1), to: frames.at(-1).opacity, inert: this.inert });
            }
            return animate.call(this, frames, options);
        };
        document.body.inert = false;
        const model = 'gpt-6.1-sol';
        const chat = chats.find(item => item.id === activeChatId);
        const selected = await electronAPI.selectAgentWorkspace(chat.id);
        await electronAPI.confirmAgentWorkspace(chat.id, selected.path, selected.selectionId);
        Object.assign(chat, { agentEnabled: true, agentWorkspace: selected.path, agentWorkspaceAvailable: true,
            messages: [{ role: 'user', content: '旧任务请求' },
                { role: 'tool', toolName: 'old_tool', content: '历史工具结果', status: 'done' },
                { role: 'assistant', content: '旧任务已完成', agentFinal: true },
                { role: 'user', content: '当前任务要求' }] });
        document.getElementById('model-select').value = model;
        tokenizerConfigCache = { contextRules: [{ id: 'test-capacity', pattern: model, value: 10000, enabled: true }], contextDefault: { value: 128000 } };
        const realEstimate = window.estimateContextAccurately;
        window.estimateContextAccurately = (messages, options) => {
            if (!options.officialCountThreshold) return realEstimate(messages, options);
            const wire = JSON.stringify(messages);
            return { usedTokens: wire.includes('旧任务请求') ? (wire.includes('方案 B') ? 9001 : 9000) : 90 };
        };
        renderMessages(chat.messages, true);
        window.testAgent = requestAgentLoop(model, chat);
    })()`);
    await until(() => run("document.querySelector('.agent-question')?.textContent.includes('请选择“下一步”')"), 'question form');
    assert.equal(summaryRequests.length, 0, 'exactly 90% must not compact');
    assert.equal(agentRequests.length, 1);
    await run(`(() => {
        renderMessages(chats.find(chat => chat.id === activeChatId).messages, true);
        document.querySelector('.agent-question input[value="方案 B"]').click();
        document.querySelector('.agent-question input[type="text"]:not([hidden])').value = '保留引号和备注';
        const form = document.querySelector('.agent-question');
        form.requestSubmit();
        if (!form.closest('.chat-row').inert) throw new Error('The submitted form is still interactive');
    })()`);
    const status = "Array.from(document.querySelectorAll('.context-compaction-status'), row => row.textContent)";
    await until(() => summaryRequests.length === 1, 'automatic compaction API request');
    assert.deepEqual(await run(status), ['Compacting Conversation...']);
    assert.equal(agentRequests.length, 1, 'waits for compaction before continuing');
    assert.match(JSON.stringify(summaryRequests[0]), /历史工具结果/);
    auto.release();
    await until(() => agentRequests.length === 2, 'Agent request after automatic compaction');
    assert.deepEqual(await run(status), ['Conversation Compacted']);
    assert.match(JSON.stringify(agentRequests[1]), /早期任务已完成.*当前任务要求.*方案 B.*保留引号和备注/);
    assert.doesNotMatch(JSON.stringify(agentRequests[1]), /历史工具结果|旧任务请求/);

    await run(`document.getElementById('user-input').value = '/compact 保留用户选择'; void sendMessage();`);
    await until(() => run("document.getElementById('compact-confirm-modal').classList.contains('visible')"), 'manual confirmation');
    await run('resolveCompactionConfirm(true)');
    assert.equal(summaryRequests.length, 1, 'waits for the active model call');
    secondRound.release();
    await until(() => summaryRequests.length === 2, 'manual compaction API request');
    assert.deepEqual(await run(status), ['Conversation Compacted','Compacting Conversation...']);
    assert.match(summaryRequests[1].instructions, /保留用户选择/);
    assert.match(JSON.stringify(summaryRequests[1].input), /方案 B/);
    manual.release();
    await run('window.testAgent.then(() => true)');
    assert.equal(agentRequests.length, 3);
    assert.deepEqual(await run(status), ['Conversation Compacted','Conversation Compacted']);
    assert.match(JSON.stringify(agentRequests[2]), /当前任务要求.*用户已选择方案 B/);
    assert.equal(await run("document.getElementById('messages-wrapper').textContent.includes('任务已继续并完成。')"), true);
    await run(`(async () => {
        await onAgentCommandModeChange('ask');
        const chat = chats.find(item => item.id === activeChatId);
        chat.messages.push({ role: 'user', content: '测试命令确认面板' });
        window.testAgent = requestAgentLoop(chat.agentModel, chat);
    })()`);
    await until(() => run("Boolean(document.querySelector('.agent-command-approval-row'))"), 'command confirmation');
    assert.equal(await run(`(() => {
        const row = document.querySelector('.agent-command-approval-row');
        renderMessages(chats.find(chat => chat.id === activeChatId).messages, true);
        row.querySelector('[data-decision=reject]').click();
        return row.isConnected && row.inert;
    })()`), true);
    await run('window.testAgent.then(() => true)');
    assert.match(JSON.stringify(agentRequests[4]), /被用户拒绝/);
    assert.deepEqual((await run('window.cardFades')).filter(fade => fade.type === 'agent-command-approval-row').map(({ to, inert }) => [to, inert]),
        [[1, false], [0, true]]);
    assert.deepEqual((await run('window.cardFades')).filter(fade => fade.type === 'agent-question-row').map(({ to, inert }) => [to, inert]),
        [[1, false], [0, true], [1, false]]);

    await run(`(() => {
        const matchMedia = window.matchMedia;
        window.matchMedia = query => query === '(prefers-reduced-motion: reduce)' ? { matches: true } : matchMedia(query);
        const chat = chats.find(item => item.id === activeChatId);
        chat.messages.push({ role: 'user', content: '测试停止提问' });
        window.testAgent = requestAgentLoop(chat.agentModel, chat);
    })()`);
    await until(() => run("Boolean(document.querySelector('.agent-question'))"), 'question with reduced motion');
    assert.equal(await run("stopAgentTask(); !document.querySelector('.agent-question')"), true);
    await run('window.testAgent.then(() => true)');
    assert.equal(agentRequests.length, 6, 'stopping a question does not request another model turn');
    assert.equal(await run('window.cardFades.length'), 5);

    await run('electronAPI.openPreferences()');
    const preferences = await until(() => BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('?preferences=1')), 'preferences window');
    await until(() => preferences.webContents.executeJavaScript(`document.getElementById('app-version')?.textContent === ${JSON.stringify(version)}`), 'About version');
    console.log('Headless question and command fades, 90% compaction, Agent continuation and About version passed');
    app.exit(0);
}).catch(error => {
    console.error(error);
    app.exit(1);
});

setTimeout(() => { console.error('Headless smoke test timed out'); app.exit(1); }, 65000).unref();
