"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, dialog } = require("electron");
const { TASK_COMPLETION_RULE } = require("../renderer/agent-protocol");

const profile = path.join(os.tmpdir(), `aiui-agent-streaming-${process.pid}`);
const screenshots = process.env.AIUI_STREAMING_SCREENSHOTS || path.join(profile, "screenshots");
app.setPath("userData", profile);
app.commandLine.appendSwitch("disable-gpu");
require("../main/main");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const evaluate = (win, script) => win.webContents.executeJavaScript(script, true);
async function until(check, label) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        const value = await check();
        if (value) return value;
        await sleep(40);
    }
    throw new Error(`Timed out: ${label}`);
}

const requestLog = [];
const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
    if (req.url !== "/v1/responses") { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const entry = { body, res, cancelled: false };
    res.on("close", () => { entry.cancelled = !res.writableEnded; });
    requestLog.push(entry);
    if (requestLog.length === 2) {
        res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Service unavailable" } }));
    } else {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
        res.flushHeaders();
    }
});

const request = count => until(() => requestLog[count - 1], `model request ${count}`);
const event = (entry, data) => entry.res.write(`data: ${JSON.stringify(data)}\n\n`);
const delta = (entry, text) => event(entry, { type: "response.output_text.delta", delta: text });
const message = text => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const tool = (name, args = {}) => JSON.stringify({ tool_call: { name, arguments: args } });
function finish(entry, output = [], usage) {
    event(entry, { type: "response.completed", response: { status: "completed", output, usage } });
    entry.res.end("data: [DONE]\n\n");
}

async function send(win, content) {
    await evaluate(win, `(() => {
        const input = document.getElementById('user-input');
        input.value = ${JSON.stringify(content)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('send-btn').click();
    })()`);
}

const streamText = win => evaluate(win, "document.querySelector('.agent-streaming-row .ai-content-area')?.textContent.trim() || ''");
const inputText = entry => entry.body.input.flatMap(item => (item.content || []).map(part => part.text || ""));
async function capture(win, name) {
    // Wait for the compositor and the transcript's smooth scroll to settle.
    await sleep(420);
    const image = await win.webContents.capturePage();
    assert.ok(!image.isEmpty(), name);
    await fs.writeFile(path.join(screenshots, name), image.toPNG());
}

setTimeout(() => { console.error("Agent streaming UI smoke test timed out"); app.exit(1); }, 90000).unref();

app.whenReady().then(async () => {
    let exitCode = 0;
    try {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        await fs.mkdir(screenshots, { recursive: true });
        const workspace = path.join(profile, "workspace");
        await fs.mkdir(workspace, { recursive: true });
        await fs.writeFile(path.join(workspace, "README.md"), "# 示例项目\n入口文件位于 src/index.js。\n");
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace] });
        const main = await until(() => BrowserWindow.getAllWindows().find(win => /index\.html$/.test(win.webContents.getURL())), "main window");
        await until(() => evaluate(main, "document.getElementById('setup-guide-modal')?.classList.contains('modal-active')"), "setup guide");
        main.webContents.debugger.attach();
        await main.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
        await evaluate(main, `(() => {
            I18N.setLocale('zh-CN');
            setTheme('dark');
            localStorage.setItem('first_setup_guide_shown','1');
            settingStorage.setItem('base_url', 'http://127.0.0.1:${server.address().port}/v1');
            settingStorage.setItem('api_key', 'local-test');
            localStorage.setItem('request_endpoint', '/responses');
            localStorage.setItem('agent_native_notifications', 'false');
            closeSetupGuide();
            document.getElementById('mode-agent').click();
            window.smokeEnterAgent = chooseAgentProject();
        })()`);
        await evaluate(main, "window.smokeEnterAgent");
        await evaluate(main, "onAgentCommandModeChange('yolo')");
        await evaluate(main, "hideVoiceNotification()");
        await send(main, "请先查看项目结构，告诉我从哪里开始阅读。");
        const initial = await request(1);
        const actions = () => evaluate(main, `(() => {
            const rect = id => document.getElementById(id).getBoundingClientRect();
            const send = rect('send-btn'), stop = rect('stop-btn'), plus = rect('attach-plus-btn');
            return [!!send.width, !!stop.width, [send,stop].every(r => !r.width || r.top === plus.top),
                !send.width || !stop.width || send.right <= stop.left];
        })()`);
        assert.deepEqual(await actions(), [false,true,true,true]);
        await evaluate(main, "document.getElementById('user-input').value='follow-up'");
        assert.deepEqual(await actions(), [true,true,true,true]);
        await evaluate(main, "document.getElementById('user-input').value=''");

        assert.match(initial.body.instructions, /NEVER send a text-only response unless the Agent Loop should stop on this turn/);
        assert.match(initial.body.instructions, /You live inside AIUI\..*JHCWColin/);
        assert.match(inputText(initial).at(-1), /^CRITICAL EXECUTION REQUIREMENT:/);
        event(initial, { type: "response.reasoning_summary_text.delta", delta: "先阅读项目说明，再根据结果回答。" });
        delta(initial, "我先看一下");
        await until(async () => await streamText(main) === "我先看一下", "first text delta before response completes");
        assert.deepEqual(await evaluate(main, "(() => {" +
            "const span = document.querySelector('.agent-streaming-row .stream-text-fade');" +
            "return [document.getElementById('stream-text-fade').checked, span?.textContent, span && getComputedStyle(span).animationName];" +
            "})()"), [true, "我先看一下", "stream-text-fade-in"]);
        const read = tool("read_file_range", { path: "README.md", start_line: 1, end_line: 2 });
        delta(initial, "项目说明。\n" + read.slice(0, 5));
        await until(async () => await streamText(main) === "我先看一下项目说明。", "second delta without partial JSON");
        delta(initial, read.slice(5));
        await sleep(100);
        assert.equal(await streamText(main), "我先看一下项目说明。");
        assert.equal(await evaluate(main, "chats.find(c => c.id === activeChatId).messages.some(m => m.toolName === 'read_file_range')"), false);
        finish(initial);

        await request(2);
        await until(() => evaluate(main, "document.querySelector('.agent-backend-retry-row')?.textContent.includes('HTTP 503')"), "transcript retry indication");
        const retryStyle = () => evaluate(main, `(() => {
            const row = document.querySelector('.agent-backend-retry-row');
            const tools = row.previousElementSibling?.querySelector('.agent-round-summary');
            const summary = row.querySelector('.agent-retry-summary');
            const label = summary.querySelector('.agent-tool-summary-text');
            const bounds = el => el.getBoundingClientRect();
            return { tools: tools?.textContent, retry: label.textContent, below: bounds(summary).top >= bounds(tools).bottom,
                aligned: bounds(summary).left === bounds(tools).left, font: getComputedStyle(summary).fontSize === getComputedStyle(tools).fontSize,
                lineHeight: getComputedStyle(summary).lineHeight === getComputedStyle(tools).lineHeight,
                color: getComputedStyle(summary).color, animation: getComputedStyle(label).animationName,
                composerNotice: Boolean(document.getElementById('queued-agent-messages')) };
        })()`);
        assert.deepEqual(await retryStyle(), { tools: "读取了 1 个文件", retry: "后端错误：HTTP 503 服务暂不可用 正在重试 （1/6）",
            below: true, aligned: true, font: true, lineHeight: true, color: "rgb(255, 104, 122)", animation: "agent-activity-shine", composerNotice: false });
        await evaluate(main, "I18N.useLocale('en')");
        assert.equal((await retryStyle()).retry, "Backend error: HTTP 503 The service is temporarily unavailable retrying (1/6)");
        await evaluate(main, "I18N.useLocale('zh-CN')");
        await capture(main, "AIUI-V10.3.0-Agent-retry-dark.png");
        await evaluate(main, "setTheme('light', false)");
        await until(() => evaluate(main, "document.body.classList.contains('theme-light')"), "light theme");
        assert.equal((await retryStyle()).color, "rgb(188, 48, 70)");
        await capture(main, "AIUI-V10.3.0-Agent-retry-light.png");
        await evaluate(main, "setTheme('dark', false)");

        const retry = await request(3);
        assert.deepEqual(retry.body.input, requestLog[1].body.input);
        delta(retry, "已经找到入口文件");
        await until(async () => await streamText(main) === "已经找到入口文件", "streaming after retry");
        const queued = "也请附上一条最简单的验证建议。";
        await send(main, queued);
        assert.equal(requestLog.length, 3);
        assert.equal(retry.cancelled, false);
        assert.equal(await evaluate(main, `document.querySelector('.user-bubble:last-child') !== null &&
            [...document.querySelectorAll('.user-bubble')].at(-1).textContent.includes(${JSON.stringify(queued)}) &&
            !chats.find(c => c.id === activeChatId).messages.some(m => m.content === ${JSON.stringify(queued)})`), true);
        await capture(main, "AIUI-V10.3.0-Agent-stream-and-queue.png");
        delta(retry, "，我会核对项目说明中的路径。\n" + read);
        finish(retry);

        const final = await request(4);
        assert.equal(inputText(final).at(-2), queued);
        assert.match(inputText(final).at(-3), /Tool Result: read_file_range/);
        assert.match(inputText(final).at(-1), /^CRITICAL EXECUTION REQUIREMENT:/);
        const paragraphs = Array.from({ length: 24 }, (_, index) => `### ${index + 1}. 检查结果\n\n已核对项目路径，测试确认入口能正常加载。`);
        const prose = ["建议从 `src/index.js` 读起。", ...paragraphs].join("\n\n");
        const openFence = "\n\n```text\n  entry point";
        const answer = `${prose}${openFence}\n\`\`\``;
        await evaluate(main, "setTheme('light', false)");
        delta(final, prose + openFence);
        const liveCode = await until(() => evaluate(main, `(() => {
            const code = document.querySelector('.agent-streaming-row pre > code');
            return code && { text: code.textContent, color: getComputedStyle(code).color };
        })()`), "readable unclosed streamed code fence");
        assert.deepEqual(liveCode, { text: "  entry point\n", color: "rgb(201, 209, 217)" });
        await evaluate(main, "setTheme('dark', false)");
        delta(final, "\n```");
        await until(() => evaluate(main, "document.querySelectorAll('.agent-streaming-row h3').length === 24"), "long streamed answer");
        const liveAnswer = await streamText(main);
        await evaluate(main, `(() => {
            const wrapper = document.getElementById('messages-wrapper');
            const expected = ${JSON.stringify(liveAnswer)};
            window.answerGaps = [];
            window.observeAnswer = new MutationObserver(() => {
                const rows = wrapper.querySelectorAll('.ai-content-area');
                if (![...rows].some(row => row.textContent.trim() === expected)) window.answerGaps.push(wrapper.textContent.slice(-120));
            });
            window.observeAnswer.observe(wrapper, { childList: true, subtree: true });
        })()`);
        const plan = tool("update_plan", { plan: [{ step: "验证入口文件", status: "completed" }] });
        delta(final, "\n" + plan.slice(0, 45));
        await sleep(100);
        assert.equal(await streamText(main), liveAnswer);
        delta(final, plan.slice(45));
        await sleep(100);
        assert.equal(await streamText(main), liveAnswer);
        finish(final, [message(`${answer}\n${plan}`)]);
        const finalAfterPlan = await request(5);
        assert.ok(inputText(finalAfterPlan).some(text => /^\[Tool Result: update_plan\]/.test(text)));
        finish(finalAfterPlan, [message(answer)]);
        const completionAfterTools = `(() => {
            const wrapper = document.getElementById('messages-wrapper');
            const answer = [...wrapper.querySelectorAll('.agent-final-row')].at(-1);
            const elapsed = answer?.querySelector('.response-worked-duration');
            const time = answer?.querySelector('time.message-time');
            return !isGenerating && answer === wrapper.lastElementChild &&
                elapsed?.textContent.startsWith('用时 ') && Boolean(time?.textContent && time.dateTime);
        })()`;
        await until(() => evaluate(main, completionAfterTools), "completion footer after trailing plan update");
        assert.deepEqual(await evaluate(main, "window.observeAnswer.disconnect(); window.answerGaps"), []);
        assert.equal(await evaluate(main, "chats.find(c => c.id === activeChatId).agentPlan.steps[0].status"), "completed");
        assert.equal(await evaluate(main, "document.querySelector('.agent-final-row pre > code.hljs')?.textContent"), "  entry point\n");
        await until(() => evaluate(main, `(() => {
            const progress = [...document.querySelectorAll('.agent-segment-row')];
            const final = document.querySelector('.agent-final-row');
            return progress.length === 3 && progress.every(row => !row.querySelector('.message-footer')) &&
                final?.querySelector('[title="复制回复"]') && final?.querySelector('[data-voice-source]') &&
                !document.querySelector('.agent-backend-retry-row,.agent-streaming-row') &&
                !document.getElementById('messages-wrapper').textContent.includes('"tool_call"');
        })()`), "progress and final toolbar layout");
        const cdp = main.webContents.debugger;
        await cdp.sendCommand("DOM.enable");
        await cdp.sendCommand("CSS.enable");
        const { root } = await cdp.sendCommand("DOM.getDocument");
        const { nodeId } = await cdp.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: ".agent-final-row .message-footer" });
        const continueSelector = ".agent-final-row .message-footer .agent-continue-btn";
        const continueStyle = property => evaluate(main, `getComputedStyle(document.querySelector(${JSON.stringify(continueSelector)}))[${JSON.stringify(property)}]`);
        assert.equal(await continueStyle("opacity"), "0");
        await cdp.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
        await until(() => evaluate(main, "getComputedStyle(document.querySelector('.agent-final-row .message-footer .copy-icon-btn')).opacity === '1'"), "visible final copy and playback buttons");
        assert.equal(await continueStyle("opacity"), "1");
        assert.equal(await evaluate(main, `(() => {
            const button = document.querySelector(${JSON.stringify(continueSelector)});
            return button === button.parentElement.lastElementChild && button.textContent === '不是最终回复？';
        })()`), true);
        const { nodeId: continueNode } = await cdp.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: continueSelector });
        await cdp.sendCommand("CSS.forcePseudoState", { nodeId: continueNode, forcedPseudoClasses: ["hover"] });
        assert.equal(await continueStyle("textDecorationThickness"), "2px");
        await capture(main, "AIUI-V10.3.0-Agent-final.png");
        await cdp.sendCommand("CSS.forcePseudoState", { nodeId: continueNode, forcedPseudoClasses: [] });
        await cdp.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
        await until(async () => await continueStyle("opacity") === "0", "follow-up action hides with the toolbar");

        await evaluate(main, "window.electronAPI.openPreferences(); true");
        const prefs = await until(() => BrowserWindow.getAllWindows().find(win => /preferences=1/.test(win.webContents.getURL())), "preferences window");
        await until(() => evaluate(prefs, "Boolean(document.querySelector('[data-section=agent] svg'))"), "settings ready");
        assert.deepEqual(await evaluate(prefs, `(() => {
            document.querySelector('[data-section=agent]').click();
            const input = document.getElementById('agent-message-insertion');
            return [input.value, ...Array.from(input.options, item => item.textContent)];
        })()`), ["queue", "排队发送", "打断发送"]);
        assert.equal(await evaluate(prefs, "document.getElementById('stream-text-fade').checked"), true);
        await evaluate(prefs, "document.getElementById('stream-text-fade').click()");
        await until(() => evaluate(main, "document.body.classList.contains('stream-text-fade-disabled')"), "stream fade setting reaches the chat window");
        assert.equal(await evaluate(main, "localStorage.getItem('stream_text_fade')"), "false");
        await sleep(200);
        await capture(prefs, "AIUI-V10.3.0-Agent-settings.png");
        await evaluate(prefs, `(() => {
            const input = document.getElementById('agent-message-insertion');
            input.value = 'interrupt';
            input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        assert.equal(await evaluate(main, "localStorage.getItem('agent_message_insertion')"), "interrupt");
        void evaluate(prefs, "window.electronAPI.closePreferences(); true").catch(() => {});
        await until(() => prefs.isDestroyed(), "preferences closed");

        await send(main, "先列出一份完整的阅读计划。");
        const interrupted = await request(6);
        assert.equal(await evaluate(main, "document.querySelectorAll('.agent-continue-btn').length"), 0);
        delta(interrupted, "正在整理详细计划。\n");
        const writeCall = { type: "function_call", id: "write-item", call_id: "write-call", name: "write_file" };
        event(interrupted, { type: "response.output_item.added", item: writeCall });
        const writeDelta = text => event(interrupted, {
            type: "response.function_call_arguments.delta", item_id: writeCall.id, call_id: writeCall.call_id, delta: text
        });
        writeDelta('{"path":"README.md","content":"replacement\\nsecond');
        await until(async () => await streamText(main) === "正在整理详细计划。", "interruptible preview");
        assert.equal(await evaluate(main, "document.querySelector('.agent-streaming-row .stream-text-fade')"), null);
        await until(() => evaluate(main, "document.querySelector('.agent-streaming-tools .agent-tool-summary-text')?.textContent === '正在编辑文件 README.md'"), "live file activity");
        const liveCounts = () => evaluate(main, "Array.from(document.querySelectorAll('.agent-streaming-tools .agent-round-summary .metric-roll-cell:first-child'), el => el.textContent)");
        await until(async () => (await liveCounts()).join(',') === '+2,−2', "live additions and removals");
        writeDelta('\\nthird');
        await until(async () => (await liveCounts()).join(',') === '+3,−2', "rolling additions update while arguments are incomplete");
        assert.match(await fs.readFile(path.join(workspace, "README.md"), "utf8"), /^# 示例项目/);
        await send(main, "改成两句话，先给我入口文件和验证方法。");
        const replacement = await request(7);
        await until(() => interrupted.cancelled, "backend stream cancelled by inserted user message");
        assert.equal(inputText(replacement).at(-2), "改成两句话，先给我入口文件和验证方法。");
        assert.ok(!inputText(replacement).some(text => text.includes("正在整理详细计划")));
        assert.equal(await evaluate(main, "document.querySelector('.agent-streaming-tools')"), null);
        finish(replacement, [message("入口是 src/index.js。运行项目自带的测试即可验证加载。")]);
        await until(() => evaluate(main, "!isGenerating && document.querySelectorAll('.agent-final-row').length === 2"), "interrupted task resumed");
        await until(() => evaluate(main, "document.querySelectorAll('.agent-continue-btn').length === 1 && Boolean([...document.querySelectorAll('.agent-final-row')].at(-1).querySelector('.agent-continue-btn'))"), "only the latest final reply has the follow-up action");
        assert.equal(await evaluate(main, "document.getElementById('agent-command-mode-select').value"), "yolo");

        await send(main, "请给出详细的验证报告并更新计划。");
        const report = await request(8);
        const reportMarker = "这份验证报告已经完成。";
        const reportText = [reportMarker, ...paragraphs].join("\n\n");
        delta(report, reportText);
        const reportPreview = await until(async () => {
            const text = await streamText(main);
            return text.startsWith(reportMarker) && text.includes("24. 检查结果") && text;
        }, "long report before final plan update");
        delta(report, "\n" + plan.slice(0, 45));
        await sleep(100);
        assert.equal(await streamText(main), reportPreview);
        delta(report, plan.slice(45));
        finish(report, [message(`${reportText}\n${plan}`)]);
        const reportFinal = await request(9);
        assert.ok(inputText(reportFinal).some(text => /^\[Tool Result: update_plan\]/.test(text)));
        assert.equal(await evaluate(main, `document.querySelectorAll('.agent-segment-row h3').length >= 24 &&
            [...document.querySelectorAll('.agent-segment-row .ai-content-area')].some(area =>
                area.textContent.trim() === ${JSON.stringify(reportPreview)})`), true);
        finish(reportFinal, [message(reportText)]);
        await until(() => evaluate(main, `!isGenerating &&
            [...document.querySelectorAll('.agent-final-row .ai-content-area')].at(-1)?.textContent.trim() === ${JSON.stringify(reportPreview)}`),
            "separate final answer after plan update");
        await until(() => evaluate(main, completionAfterTools), "completion footer on the final response");
        await evaluate(main, "renderMessagesWithResolvedRefs(chats.find(c => c.id === activeChatId).messages, true)");
        assert.equal(await evaluate(main, completionAfterTools), true, "rendered history keeps the final response footer");

        const completedRounds = await evaluate(main, "chats.find(c => c.id === activeChatId).agentCompletedRounds");
        await send(main, "核对报告的截止日期，缺少范围时先问我。");
        const review = await request(10);
        const openPlan = tool("update_plan", { plan: [{ step: "核对截止日期", status: "in_progress" }] });
        finish(review, [message(openPlan)]);
        const marked = await request(11);
        const progress = "正在核对截止日期。";
        delta(marked, "[NON_");
        await sleep(100);
        assert.equal(await streamText(main), "");
        delta(marked, `FINAL]\n${progress}`);
        await until(async () => await streamText(main) === progress, "explicit progress marker stays out of the streaming preview");
        finish(marked, [message(`[NON_FINAL]\n${progress}`)]);
        const unmarked = await request(12);
        assert.equal(await evaluate(main, "[...document.querySelectorAll('.agent-segment-row .ai-content-area')].at(-1)?.textContent.trim()"), progress);
        assert.doesNotMatch(JSON.stringify(unmarked.body), /\[NON_FINAL\]/);
        const stageSummary = "已找到报告，下一步核对日期范围。";
        delta(unmarked, stageSummary);
        await until(async () => await streamText(main) === stageSummary, "unmarked streaming progress");
        finish(unmarked, [message(stageSummary)]);
        const recovery = await request(13);
        assert.match(inputText(recovery).at(-1), /Review the unfinished steps/);
        assert.ok(inputText(recovery).some(text => text.includes("[>] 1. 核对截止日期")));
        assert.equal(await evaluate(main, `[...document.querySelectorAll('.agent-segment-row .ai-content-area')].filter(area =>
            area.textContent.trim() === ${JSON.stringify(stageSummary)}).length`), 1);
        const clarification = "缺少日期范围，我无法继续核对。你希望采用哪个日期范围？";
        finish(recovery, [message(clarification)]);
        assert.doesNotMatch(await evaluate(main, "document.getElementById('messages-wrapper').textContent"), /正在请求继续|任务计划仍有未完成步骤|模型尚未确认任务完成/);
        await until(() => evaluate(main, `!isGenerating &&
            [...document.querySelectorAll('.agent-final-row .ai-content-area')].at(-1)?.textContent.trim() === ${JSON.stringify(clarification)}`),
            "pure-text answer in the final row");
        assert.equal(requestLog.length, 13);
        assert.equal(await evaluate(main, "chats.find(c => c.id === activeChatId).agentCompletedRounds"), completedRounds + 1);
        assert.equal(await evaluate(main, `[...document.querySelectorAll('.ai-content-area')].filter(area =>
            area.textContent.trim() === ${JSON.stringify(clarification)}).length`), 1);

        const followupText = "Please continue any unfinished work, including required tests and verification. " + TASK_COMPLETION_RULE;
        await evaluate(main, `(() => {
            const input = document.getElementById('user-input');
            input.value = '保留当前草稿';
            currentAttachments.push({name:'draft.txt', type:'text/plain', data:'draft', isText:true});
            [...document.querySelectorAll(${JSON.stringify(continueSelector)})].at(-1).click();
        })()`);
        const followup = await request(14);
        assert.deepEqual(followup.body.input.filter(item => item.content?.some(part => part.text === followupText)),
            [{ role: "user", content: [{ type: "input_text", text: followupText }] }]);
        assert.deepEqual(await evaluate(main, `(() => {
            const last = chats.find(c => c.id === activeChatId).messages.at(-1);
            return [last.role, last.content, last.attachments ?? null, document.getElementById('user-input').value, currentAttachments[0]?.name];
        })()`), ["user", followupText, null, "保留当前草稿", "draft.txt"]);
        finish(followup, [message("已完成剩余的验证。")]);
        await until(() => evaluate(main, "!isGenerating && [...document.querySelectorAll('.agent-final-row .ai-content-area')].at(-1)?.textContent.includes('已完成剩余的验证。')"), "Agent continues after clicking the final response action");

        await evaluate(main, "createNewChat({ agent: false }); clearAttachments(); AIUIMemory.setEnabled(true)");
        await send(main, "请帮我记住我喜欢四格缩进。");
        const ordinary = await request(15);
        assert.match(ordinary.body.instructions, /explicit consent for that specific change/);
        assert.match(ordinary.body.instructions, /several meaningful sentences/);
        await evaluate(main, "document.getElementById('stream-text-fade').click()");
        const ordinaryAnswer = "我会保留你偏好四格缩进这条设置。下次提供代码示例时，我会按这个格式排版。遇到已有代码风格的项目时，我也会参考项目内的约定。";
        delta(ordinary, ordinaryAnswer);
        await until(() => evaluate(main, "document.querySelector('.ai-content-area .stream-text-fade')?.textContent.includes('四格缩进')"), "normal chat uses the same stream fade");
        const backticks = String.fromCharCode(96).repeat(3);
        const longCode = "const code = '" + "a".repeat(600) + "';";
        finish(ordinary, [message(ordinaryAnswer + "\n\n" + backticks + "javascript\n" + longCode + "\n" + backticks)],
            { input_tokens: 123, output_tokens: 30, input_tokens_details: { cached_tokens: 100 } });
        await until(() => evaluate(main, "!isGenerating && document.querySelector('.ai-content-area')?.textContent.includes('四格缩进')"), "ordinary reply");
        assert.equal(await evaluate(main, "document.querySelector('.agent-continue-btn')"), null);
        assert.deepEqual(await evaluate(main, "(() => {" +
            "const pre = document.querySelector('.ai-content-area pre'); const code = pre.querySelector('code');" +
            "const scroller = [code, pre].find(el => el.scrollWidth > el.clientWidth);" +
            "if (scroller) scroller.scrollLeft = 50;" +
            "return [getComputedStyle(pre).scrollbarWidth, getComputedStyle(code).scrollbarWidth, scroller?.scrollLeft > 0," +
            "Boolean(code.classList.contains('hljs') && pre.querySelector('.code-copy-btn'))];" +
            "})()"), ["none", "none", true, true]);
        assert.deepEqual(await actions(), [true,false,true,true]);
        const usage = await evaluate(main, "electronAPI.getUsageStatistics(0)");
        assert.equal(usage.chat.input, 23);
        assert.equal(usage.chat.output, 30);
        assert.equal(usage.chat.cacheRead, 100);
        await evaluate(main, "(async () => { const original = window.confirm; window.confirm = () => true; try { await deleteChat(activeChatId); } finally { window.confirm = original; } })()");
        assert.deepEqual(await evaluate(main, "electronAPI.getUsageStatistics(0)"), usage);
        const historyScroll = await evaluate(main, `(async () => {
            const list = document.getElementById('chat-history');
            const entries = Array.from({ length: 70 }, (_, index) => ({ id: 'scroll-test-' + index,
                title: '历史对话 ' + index, messages: [], updatedAt: Date.now() }));
            chats.push(...entries);
            renderChatHistory();
            const title = list.querySelector('[data-chat-id=scroll-test-35] .history-title');
            list.scrollTop = title.getBoundingClientRect().top - list.getBoundingClientRect().top - 20;
            const before = list.scrollTop;
            title.click();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return { before, after: list.scrollTop, selected: list.querySelector('.history-entry.current')?.dataset.chatId };
        })()`);
        assert.ok(historyScroll.before > 0, JSON.stringify(historyScroll));
        assert.equal(historyScroll.selected, 'scroll-test-35');
        assert.equal(historyScroll.after, historyScroll.before);

        await evaluate(main, "AIUIMemory.setEnabled(false); createNewChat({ agent: true }); chooseAgentProject()");
        await send(main, "请检查项目说明。");
        const toolOnly = await request(16);
        const item = { type: 'function_call', id: 'live-shell', call_id: 'shell-call', name: 'run_shell' };
        const toolDelta = text => event(toolOnly, { type: 'response.function_call_arguments.delta', item_id: item.id, delta: text });
        const activity = () => evaluate(main, `(() => {
            const rows = [...document.querySelectorAll('#messages-wrapper > .chat-row')].filter(row => row.getBoundingClientRect().height && !row.classList.contains('user-row'));
            const label = document.querySelector('.agent-streaming-tools .agent-tool-summary-text');
            return { activity: rows.filter(row => row.matches('.agent-round-summary-wrapper, .agent-streaming-row')).length,
                timer: rows.find(row => row.matches('.agent-task-duration-row'))?.textContent.trim(), text: label?.textContent,
                lineHeight: label?.getBoundingClientRect().height, speed: document.getElementById('task-metrics').textContent };
        })()`);
        event(toolOnly, { type: 'response.output_item.added', item });
        await until(async () => (await activity()).text === '正在运行命令', 'one tool hint while native arguments arrive');
        const short = await activity();
        assert.equal(short.activity, 1);
        assert.match(short.timer, /^用时 \d+ 秒$/);
        const description = '检查项目说明 ' + '并读取已存在的验证结果 '.repeat(24).trim();
        const encoded = JSON.stringify({ description, command: 'Get-Content README.md' });
        toolDelta(encoded.slice(0, 44));
        await until(async () => /[1-9]\d*(?:\.\d+)? tok\/s/.test((await activity()).speed), 'nonzero speed before a native tool description or any prose is complete');
        assert.equal((await activity()).text, '正在运行命令');
        toolDelta(encoded.slice(44));
        await until(async () => (await activity()).text === description, 'only the complete description replaces the generic hint');
        const long = await activity();
        assert.equal(long.activity, 1);
        assert.equal(long.lineHeight, short.lineHeight);
        assert.equal(await streamText(main), '');
        await evaluate(main, "document.getElementById('stop-btn').click()");
        await until(() => toolOnly.cancelled, 'tool-only preview aborted without executing');
        console.log(`Agent streaming UI smoke test passed. Screenshots: ${screenshots}`);
    } catch (error) {
        exitCode = 1;
        console.error(error);
    } finally {
        server.closeAllConnections();
        server.close();
        app.exit(exitCode);
    }
});
