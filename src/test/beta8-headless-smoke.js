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
    assert.equal(win.isVisible(), false);
    await run(`(async () => {
        localStorage.setItem('first_setup_guide_shown', 'true');
        localStorage.setItem('base_url', 'http://127.0.0.1:${server.address().port}/v1');
        localStorage.setItem('api_key', 'test-only');
        localStorage.setItem('request_endpoint', '/responses');
        localStorage.setItem('agent_native_notifications', 'false');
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
        document.querySelector('.agent-question').requestSubmit();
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
    console.log('Headless question, 90% threshold, manual compaction and Agent continuation passed');
    app.exit(0);
}).catch(error => {
    console.error(error);
    app.exit(1);
});

setTimeout(() => { console.error('Headless smoke test timed out'); app.exit(1); }, 65000).unref();
