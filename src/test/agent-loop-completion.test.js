const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { translate } = require("../renderer/i18n");
const AgentProtocol = require("../renderer/agent-protocol");
const AgentActivity = require("../renderer/agent-activity");
const ToolCallNormalizer = require("../renderer/tool-call-normalizer");
const AIUIMemoryTransport = require("../renderer/memory-transport");
const { createStore } = require("../renderer/user-memory");
const { loadAgentSkill } = require("../main/agent-skills");

const projectRoot = path.resolve(__dirname, "..");
const agentSource = fs.readFileSync(path.join(projectRoot, "renderer", "agent-ui.js"), "utf8");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const adapterNames = ["saveChatsToStorage", "extractResponsesTextContent", "extractResponsesOutputText", "extractResponsesReasoningText",
    "extractChatCompletionUpdate", "extractStreamingUpdate", "extractMessagesStreamUpdate", "extractMessagesOutputText",
    "extractMessagesReasoningText", "mergeStreamingText", "parseSSEEventBlock", "getStreamingErrorMessage", "extractNonStreamingResponseText",
    "buildRequestPayloadForEndpoint", "buildResponsesInputFromMessages", "buildMessagesPayloadFromBase",
    "buildMessagesContentBlocks", "toAnthropicImageBlock",
    "isGeminiEndpoint", "isOllamaEndpoint", "toGeminiParts", "buildGeminiPayloadFromBase", "buildOllamaPayloadFromBase",
    "extractGeminiStreamUpdate", "extractGeminiOutputText", "extractOllamaStreamUpdate", "extractOllamaOutputText"];
const adapterSource = adapterNames.map(name => {
    const match = html.match(new RegExp(`^        function ${name}\\b[\\s\\S]*?\\n        \\}`, "m"));
    if (!match) throw new Error(`Cannot extract shipped adapter ${name}`);
    return match[0];
}).join("\n");
const requestAdapterSource = html.match(/^        async function fetchEndpointWithFallback\b[\s\S]*?\n        \}/m)?.[0];

function element() {
    const children = new Map();
    return { value: "", textContent: "", innerHTML: "", dataset: {}, isConnected: true, style: { removeProperty() {} },
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        querySelector(selector) { if (!children.has(selector)) children.set(selector, element()); return children.get(selector); },
        querySelectorAll: () => [], setAttribute() {}, append() {}, appendChild() {}, insertBefore() {}, replaceChildren() {}, remove() {}, scrollTop: 0, scrollHeight: 0 };
}

const outputMessage = text => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const nativeCall = (name, args = {}) => ({ type: "function_call", id: `${name}-id`, call_id: `${name}-call`, name, arguments: JSON.stringify(args) });
const payloadResponse = payload => ({ ok: true, body: null, json: async () => payload });
const outputResponse = (text, calls = []) => payloadResponse({ status: "completed", output: [...(text ? [outputMessage(text)] : []), ...calls] });
const event = (type, data, id = "") => `${id ? `id: ${id}\n` : ""}event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
function streamResponse(events, beforeRead) {
    let index = 0;
    const encoded = events.map(value => new TextEncoder().encode(value));
    return { ok: true, body: { getReader: () => ({ async read() {
        if (beforeRead) await beforeRead();
        return index < encoded.length ? { done: false, value: encoded[index++] } : { done: true };
    } }) } };
}

function gatewayResponse(deltas, reasoningTokens = 0, beforeRead) {
    const text = deltas.join("");
    const item = { ...outputMessage(text), id: "relay-item", status: "completed" };
    const events = [
        ["response.created", { response: { status: "in_progress", output: [] } }],
        ["response.output_item.added", { item: { ...item, status: "in_progress", content: [] } }],
        ["response.content_part.added", { item_id: item.id, part: { type: "output_text" } }],
        ...deltas.map(delta => ["response.output_text.delta", { item_id: item.id, delta }]),
        ["response.output_text.done", { item_id: item.id, text }],
        ["response.content_part.done", { item_id: item.id, part: item.content[0] }],
        ["response.output_item.done", { item }],
        ["response.completed", { response: { status: "completed", output: [],
            usage: { input_tokens: 3200, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: reasoningTokens } } } }]
    ];
    return streamResponse(events.map(([type, data], sequence_number) => event(type, { type, ...data, sequence_number })), beforeRead);
}

const textCall = (name, args = {}) => JSON.stringify({ tool_call: { name, arguments: args } });
const claudeModel = "claude-haiku-5-5";
const executionRequirement = `CRITICAL EXECUTION REQUIREMENT: ${AgentProtocol.TASK_COMPLETION_RULE}`;

test("wait pauses the tool batch until its timer fires and can be stopped", async () => {
    const waitingCall = textCall("wait", { seconds: 1.5 });
    const readCall = textCall("read_process_output", { process_id: "worker" });
    for (const stop of [false, true]) {
        const f = fixture([outputResponse(`${waitingCall}\n${readCall}`), outputResponse("完成")]);
        const originalSetTimeout = f.context.setTimeout;
        let releaseWait;
        const timerStarted = new Promise(resolve => { releaseWait = resolve; });
        let timerCancelled = false;
        f.context.setTimeout = (callback, delay) => {
            if (delay !== 1500) return originalSetTimeout(callback, delay);
            releaseWait(callback);
            return "wait-timer";
        };
        f.context.clearTimeout = timer => {
            if (timer === "wait-timer") timerCancelled = true;
            else clearImmediate(timer);
        };
        const running = f.run();
        const finishWaiting = await timerStarted;
        assert.equal(f.requests.length, 1);
        assert.equal(f.executedTools.length, 0);
        if (stop) f.context.stopAgentTask();
        else finishWaiting();
        await running;
        assert.equal(timerCancelled, stop);
        assert.equal(f.requests.length, stop ? 1 : 2);
        assert.deepEqual(f.executedTools.map(tool => tool.name), stop ? [] : ["read_process_output"]);
        if (!stop) assert.equal(f.chat.messages.find(message => message.toolName === "wait").result.seconds, 1.5);
    }
});

function fixture(responses, { memory = false, endpoint = "/responses", insertion, model = "model", fetch } = {}) {
    const nodes = new Map();
    const values = new Map();
    const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    const memoryStore = memory ? createStore(storage) : null;
    const requests = [];
    const memoryAtRequest = [];
    const executedTools = [];
    const retryNotices = [];
    if (insertion) storage.setItem("agent_message_insertion", insertion);
    const chat = { id: "test-chat", title: "简单总结未来", agentEnabled: true, agentSystemPrompt: "已有用户规则",
        agentFixedPrompt: "严格按照工具定义来调用，你现在不身处于你的官方cli环境！", messages: [{ role: "user", content: "简单总结未来" }] };
    const context = {
        console, Date, Promise, AbortController, AbortSignal, TextDecoder, CSS: { escape: String },
        setInterval: () => 1, clearInterval() {}, clearTimeout: clearImmediate,
        setTimeout(callback, delay) {
            if (![5000, 10000, 20000, 30000].includes(delay)) return 1;
            retryNotices.push(context.agentReconnectNotice);
            return setImmediate(callback);
        },
        requestAnimationFrame: setImmediate, cancelAnimationFrame: clearImmediate,
        renderStreamingAssistantMarkdown: (container, text) => { container.innerHTML = text; },
        document: { body: element(), createElement: element, querySelector: () => null,
            getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } },
        localStorage: storage, largeChatHistory: null, chats: [chat], activeChatId: chat.id,
        queuedAgentMessages: [], isGenerating: false, contextCompactionRunning: false, isImageMode: false,
        currentTemp: 0.7, maxTokensLimit: 0, abortController: null, developerModeEnabled: false, logLevel: "info", lastPromptCacheDebug: null,
        AgentProtocol, AgentActivity, ToolCallNormalizer, AIUIMemory: memoryStore, AIUIMemoryTransport, lucide: { createIcons() {} },
        renderThinkingText() {}, escapeHtml: String, showVoiceNotification() {}, hideVoiceNotification() {}, closeAnimatedModal() {},
        updateSettingsLocks() {}, chatDisplayTitle: chat => chat.title, renderChatHistory() {}, updateAttachMenuButtons() {}, scrollChatToBottom() {},
        renderMessagesWithResolvedRefs: async () => {}, appendMessageToUI: element,
        buildCompactedChatMessages: value => value.messages,
        buildSingleApiMessage: async message => ({ role: message.role, content: message.content }),
        getRequestEndpoint: () => endpoint, getBaseURL: () => "https://model.test/v1", logPromptCacheDebug() {}, appendLog() {},
        getAgentDetailDefaultBehavior: () => "expanded",
        fetchEndpointWithFallback: async (body, endpoint = "/responses", _signal, options = {}) => {
            const requestBody = options.decorateRequest?.(body, endpoint) || body;
            requests.push(JSON.parse(JSON.stringify(requestBody)));
            memoryAtRequest.push(memoryStore?.list());
            if (requests.length > 8) throw new Error("Unexpected unbounded model loop");
            return { response: responses[Math.min(requests.length - 1, responses.length - 1)], endpoint, requestBody,
                requestDecorated: Boolean(options.decorateRequest) };
        },
        electronAPI: { getAgentWorkspace: async () => ({ exists: true }),
            executeAgentTool: async request => {
                executedTools.push(request);
                return request.name === "load_skill" ? loadAgentSkill(request.arguments.name) : { success: true };
            } }
    };
    const t = (key, ...args) => translate("zh-CN", key, ...args);
    context.I18N = { t, message: value => value, escape: String, label: t,
        bind: (element, property, key, ...args) => { element[property] = t(key, ...args); } };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(adapterSource, context, { filename: "shipped-index-adapters.js" });
    if (fetch) {
        assert.ok(requestAdapterSource, "Cannot extract shipped fetch adapter");
        Object.assign(context, {
            getAPIKey: () => "mock-key",
            fetch: async (url, options) => {
                const body = JSON.parse(options.body);
                requests.push(body);
                if (requests.length > 8) throw new Error("Unexpected unbounded model loop");
                return fetch(url, body);
            }
        });
        vm.runInContext(requestAdapterSource, context, { filename: "shipped-index-fetch-adapter.js" });
    }
    vm.runInContext(agentSource, context, { filename: "agent-ui.js" });
    return { context, chat, requests, executedTools, memoryStore, memoryAtRequest, retryNotices,
        run: async () => {
            await context.requestAgentLoop(model, chat);
            assert.ok(!chat.messages.some(message => /^Agent 执行失败：.*(?:not defined|is not a function)/.test(message.content)),
                "test fixture must supply the actual renderer environment");
        },
        visible: () => chat.messages.filter(message => message.role === "assistant" && !message.hidden),
        finalAnswers: () => chat.messages.filter(message => !message.hidden && message.agentFinal && !message.failed) };
}

test("each response runs either entirely in parallel or entirely in order", async () => {
    const read = ["web_search", "grep_files", "read_pdf"];
    for (const [names, parallel, native] of [
        [read, true, true], [["web_search", "web_search"], true, false],
        [[...read, "write_file", ...read], false, false],
        [[...read, "unknown_tool"], false, true],
        [[...read, "update_plan"], false, true],
        [[...read, "manage_memory"], false, true]
    ]) {
        const turn = native ? outputResponse("", names.map(name => nativeCall(name, { query: name })))
            : outputResponse(names.map((name, index) => textCall(name, { query: String(index) })).join("\n"));
        const f = fixture([turn, outputResponse("Done.")], { memory: names.includes("manage_memory") });
        const expected = names.filter(name => !["update_plan", "manage_memory"].includes(name));
        let peak = 0, active = 0;
        const starts = [];
        f.context.electronAPI.executeAgentTool = async ({ name }) => {
            starts.push(name);
            peak = Math.max(peak, ++active);
            await new Promise(resolve => setImmediate(resolve));
            active--;
            return { success: true };
        };
        await f.run();
        assert.deepEqual(starts, expected);
        assert.equal(peak, parallel ? expected.length : 1, names.join(", "));
        assert.equal(f.finalAnswers().length, 1);
    }
});

test("parallel results retain call order even if the first call fails last", async () => {
    const f = fixture([outputResponse("", [nativeCall("web_search"), nativeCall("list_dir")]), outputResponse("Done.")]);
    const finishes = [];
    f.context.electronAPI.executeAgentTool = async ({ name }) => {
        if (name === "web_search") await new Promise(resolve => setImmediate(resolve));
        finishes.push(name);
        if (name === "web_search") throw new Error("offline");
        return { success: true };
    };
    await f.run();
    assert.deepEqual(finishes, ["list_dir", "web_search"]);
    assert.deepEqual(f.chat.messages.filter(m => m.role === "tool").map(m => [m.name, m.status]),
        [["web_search", "error"], ["list_dir", "done"]]);
});

test("Agent sends a bundled skill body after load_skill and summarizes the load in later turns", async () => {
    const { content } = await loadAgentSkill("animated-video");
    const f = fixture([
        outputResponse("", [nativeCall("load_skill", { name: "animated-video" })]),
        outputResponse("动画设计完成。"),
        outputResponse("这是下一项任务的答复。")
    ]);
    await f.run();
    const requestText = request => request.messages.map(message => message.content).join("\n");
    assert.ok(requestText(f.requests[0]).includes("- animated-video:"));
    assert.ok(!requestText(f.requests[0]).includes(content));
    assert.ok(requestText(f.requests[1]).includes(`[Tool Result: load_skill]\nSkill: animated-video\n\n${content}`));
    assert.equal(f.executedTools.length, 1);
    f.chat.messages.push({ role: "user", content: "开始下一项任务。" });
    await f.run();
    assert.ok(!requestText(f.requests[2]).includes(content));
    assert.ok(requestText(f.requests[2]).includes("Previously loaded."));
});

test("a native desktop stop replaces the in-flight model request and the Agent completes the turn", async () => {
    const f = fixture([outputResponse("Stale desktop reply"), outputResponse("Continued without desktop access")]);
    const { context, chat } = f;
    let authorize, notifyStop;
    context.I18N.label = String;
    context.document.body.insertAdjacentHTML = () => {};
    context.document.getElementById("desktop-work-entry-btn").insertAdjacentHTML = () => {};
    context.document.getElementById("computer-use-entry-btn").addEventListener = (_name, fn) => { authorize = fn; };
    context.document.getElementById("attach-plus-btn").toggleAttribute = () => {};
    context.closeAttachMenu = () => {};
    context.openAnimatedModal = () => {};
    context.electronAPI.computerUse = {
        available: async () => true, authorize: async () => "grant", begin: async () => true,
        onStop: fn => { notifyStop = fn; }
    };
    context.electronAPI.executeAgentTool = async () => ({
        success: true, dataUrl: "data:image/png;base64,AA==", observation: { frame_id: "frame", width: 20, height: 20 }
    });
    vm.runInContext(fs.readFileSync(path.join(projectRoot, "renderer", "agent-computer-use.js"), "utf8"), context);
    context.AgentComputerUse.sync(chat);
    await Promise.resolve();
    const click = authorize({ isTrusted: true });
    context.resolveAgentComputerUseConfirm(true);
    await click;
    const fetch = context.fetchEndpointWithFallback;
    context.fetchEndpointWithFallback = async (...args) => {
        const response = await fetch(...args);
        if (f.requests.length === 1) notifyStop({ id: "grant", reason: "escape" });
        return response;
    };
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.match(JSON.stringify(f.requests[0]), /data:image\/png/);
    assert.doesNotMatch(JSON.stringify(f.requests[1]), /data:image\/png/);
    assert.match(f.requests[1].messages[0].content, /The user stopped Computer Use/);
    assert.deepEqual(f.finalAnswers().map(message => message.content), ["Continued without desktop access"]);
});

test("permanent HTTP errors stop without replaying the request", async () => {
    for (const status of [400, 401, 403, 404, 413, 422, 501]) {
        const f = fixture([{ ok: false, status }]);
        await f.run();
        assert.equal(f.requests.length, 1);
        assert.equal(f.retryNotices.length, 0);
        assert.match(f.visible().at(-1).content, new RegExp("HTTP " + status));
    }
});

test("transient HTTP errors retry and report each status in the transcript", async () => {
    const statuses = [408, 425, 502, 503, 429, 500];
    const f = fixture([...statuses.map(status => ({ ok: false, status })), outputResponse("后端恢复后的完整答复。")]);
    await f.run();
    assert.equal(f.requests.length, 7);
    assert.equal(f.retryNotices.length, 6);
    statuses.forEach((status, index) => assert.match(f.retryNotices[index], new RegExp(`^后端错误：HTTP ${status} .+ 正在重试 （${index + 1}/6）$`)));
    assert.equal(f.context.agentReconnectNotice, "");
    assert.equal(f.visible().at(-1).content, "后端恢复后的完整答复。");
});

test("interrupted streams retry independently of completed empty replies", async () => {
    const partial = streamResponse([event("response.output_text.delta", { delta: '{"tool_call":{"name":"list_dir","arguments":{"path":"."}}}' })]);
    const f = fixture([partial, payloadResponse({ status: "completed", output: [] })]);
    await f.run();
    assert.equal(f.requests.length, 4);
    assert.equal(f.retryNotices.length, 1);
    assert.match(f.retryNotices[0], /回复流提前中断/);
    assert.equal(f.executedTools.length, 0);
    assert.match(f.visible().at(-1).content, /未提供可显示的正文或可执行工具.*已尝试修复 2 次/);
});

test("network retries do not consume the six HTTP retries", async () => {
    const f = fixture([{ ok: false, status: 503 }]);
    const send = f.context.fetchEndpointWithFallback;
    let dropped = false;
    f.context.fetchEndpointWithFallback = (...args) => {
        if (f.requests.length === 3 && !dropped) {
            dropped = true;
            throw new TypeError("Failed to fetch");
        }
        return send(...args);
    };
    await f.run();
    assert.equal(f.requests.length, 7);
    assert.equal(f.retryNotices.length, 7);
    assert.match(f.retryNotices[3], /网络连接失败或中断 正在重试 （1\/6）/);
    assert.match(f.retryNotices[4], /HTTP 503 .*正在重试 （4\/6）/);
    assert.match(f.visible().at(-1).content, /HTTP 503.*已重试 6 次/);
});

test("backend stream errors and invalid payloads recover without saving the failed attempt", async () => {
    const broken = streamResponse([
        event("response.output_text.delta", { delta: "中断前的正文" }),
        event("response.failed", { response: { error: { message: "暂时无法继续" } } })
    ]);
    const f = fixture([broken, streamResponse(["data: {oops}\n\n"]), outputResponse("可用答复。")]);
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.match(f.retryNotices[0], /暂时无法继续/);
    assert.match(f.retryNotices[1], /无效的响应格式/);
    assert.doesNotMatch(JSON.stringify(f.chat.messages), /中断前的正文/);
});

test("network and backend idle timeouts use the retry budget and respect cancellation", async () => {
    const f = fixture([outputResponse("重试成功。")]);
    const setTimer = f.context.setTimeout;
    const send = f.context.fetchEndpointWithFallback;
    let attempts = 0;
    f.context.setTimeout = (callback, delay) => delay === 120000 ? setImmediate(callback) : setTimer(callback, delay);
    f.context.fetchEndpointWithFallback = async (body, endpoint, signal, options) => {
        attempts += 1;
        if (attempts === 1) throw new TypeError("Failed to fetch");
        if (attempts === 2) return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        return send(body, endpoint, signal, options);
    };
    await f.run();
    assert.equal(attempts, 3);
    assert.match(f.retryNotices[0], /网络连接失败或中断/);
    assert.match(f.retryNotices[1], /等待后端回复超时/);
    assert.equal(f.visible().at(-1).content, "重试成功。");

    const stopped = fixture([{ ok: false, status: 503 }]);
    const stoppedTimer = stopped.context.setTimeout;
    stopped.context.setTimeout = (callback, delay) => {
        if (delay === 5000) return setImmediate(() => stopped.context.stopAgentTask());
        return stoppedTimer(callback, delay);
    };
    await stopped.run();
    assert.equal(stopped.requests.length, 1);
    assert.equal(stopped.context.agentReconnectNotice, "");
    assert.equal(stopped.visible().at(-1).content, "Agent 已停止。");
});

test("interrupt sends new messages immediately and discards the aborted model turn", async () => {
    const f = fixture([outputResponse("未应用新消息。"), outputResponse("这是调整后的答复。")], { insertion: "interrupt" });
    const send = f.context.fetchEndpointWithFallback;
    f.context.fetchEndpointWithFallback = async (...args) => {
        const response = await send(...args);
        if (f.requests.length > 1) return response;
        const signal = args[2];
        const interrupted = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
        assert.equal(f.context.queueAgentUserMessage(f.chat, "改用简短的方案"), true);
        assert.equal(signal.aborted, true);
        assert.equal(f.context.queueAgentUserMessage(f.chat, "并给出验证步骤"), true);
        return interrupted;
    };
    await f.run();
    assert.deepEqual(f.requests[1].messages.slice(-3, -1), [
        { role: "user", content: "改用简短的方案" }, { role: "user", content: "并给出验证步骤" }
    ]);
    assert.equal(f.retryNotices.length, 0);
    assert.deepEqual(f.visible().map(message => message.content), ["这是调整后的答复。"]);
});

test("private native Agent memory keeps the final answer and the cached conversation prefix", async () => {
    const saved = "用户偏好四格缩进。";
    const f = fixture([outputResponse(`已了解你的代码风格。`, [nativeCall("manage_memory", { action: "add", text: saved })]),
        outputResponse("已了解你的代码风格。"),
        outputResponse("这是一条后续回复。")], { memory: true });
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[0].tools[0].name, "manage_memory");
    assert.equal(f.finalAnswers().length, 1);
    assert.equal(f.visible().at(-1).content, "已了解你的代码风格。");
    const activity = { created: 1 };
    assert.deepEqual(f.visible().at(-1).memoryActivity, activity);
    const savedChat = JSON.parse(f.context.localStorage.getItem("ai_chats"))[0];
    assert.deepEqual(savedChat.messages.find(message => message.agentFinal).memoryActivity, activity);
    assert.deepEqual(f.memoryStore.list().map(record => record.text), [saved]);
    assert.doesNotMatch(JSON.stringify(f.chat.messages), /manage_memory|四格缩进/);

    f.chat.messages.push({ role: "user", content: "继续之前的回复。" });
    await f.run();
    assert.equal(f.requests[2].messages[0].content, f.requests[0].messages[0].content);
    assert.match(f.memoryStore.getContext({ id: "another-chat" }), /四格缩进/);
});

test("an Agent memory-only response waits privately for a visible answer", async () => {
    const saved = "用户偏好短标题。";
    const f = fixture([outputResponse("", [nativeCall("manage_memory", { action: "add", text: saved })]),
        outputResponse("会采用简短标题。")], { memory: true });
    await f.run();
    assert.deepEqual(f.memoryAtRequest, [[], []]);
    assert.match(f.requests[1].messages.at(-1).content, /Continue the current task using the next required workspace tool calls/);
    assert.deepEqual(f.visible().map(message => message.content), ["会采用简短标题。"]);
    assert.deepEqual(f.visible().at(-1).memoryActivity, { created: 1 });
    assert.deepEqual(f.memoryStore.list().map(record => record.text), [saved]);
});

test("unmarked DeepSeek progress with memory continues into workspace tools", async () => {
    const progress = "我先在项目里定位所有与 Supabase 相关的代码。";
    const final = "已经检查 Supabase 的上传代码。";
    const saved = "用户关注 Supabase 上传范围。";
    const item = { ...outputMessage(progress), id: "progress" };
    const memory = nativeCall("manage_memory", { action: "add", text: saved });
    const duplicate = { ...memory, id: "duplicate", call_id: "duplicate-call" };
    const f = fixture([
        streamResponse([
            event("response.output_text.delta", { item_id: item.id, delta: progress, output_index: 0 }),
            event("response.output_item.done", { item, output_index: 0 }),
            event("response.output_item.done", { item: memory, output_index: 1 }),
            event("response.output_item.done", { item: duplicate, output_index: 2 }),
            event("response.completed", { response: { status: "completed", output: [memory, duplicate] } })
        ]),
        outputResponse("", [nativeCall("grep_files", { pattern: "supabase" })]),
        outputResponse(final)
    ], { memory: true, model: "deepseek-v4.1-flash-1017" });

    await f.run();
    assert.equal(f.requests.length, 3);
    assert.deepEqual(f.executedTools.map(tool => tool.name), ["grep_files"]);
    assert.ok(f.visible().some(message => message.content === progress && message.agentSegment && !message.agentFinal));
    assert.deepEqual(f.finalAnswers().map(message => message.content), [final]);
    assert.deepEqual(f.memoryAtRequest, [[], [], []]);
    assert.deepEqual(f.finalAnswers()[0].memoryActivity, { created: 1 });
});

test("repeated memory-only replies can continue into tools and a final answer", async () => {
    const call = nativeCall("manage_memory", { action: "add", text: "用户偏好短标题。" });
    const f = fixture([
        ...Array.from({ length: 5 }, () => outputResponse("", [call])),
        outputResponse("", [nativeCall("grep_files", { pattern: "supabase" })]),
        outputResponse("检查完成。")
    ], { memory: true });

    await f.run();
    assert.equal(f.requests.length, 7);
    assert.deepEqual(f.executedTools.map(tool => tool.name), ["grep_files"]);
    assert.deepEqual(f.finalAnswers().map(message => message.content), ["检查完成。"]);
    assert.deepEqual(f.finalAnswers()[0].memoryActivity, { created: 1 });
    assert.ok(!f.chat.messages.some(message => message.failed || message.toolName === "agent_protocol"));
});

test("remote Agent input receives a normal response without desktop memories or tool arguments", async () => {
    const saved = "用户偏好 PDF 报告。";
    const remote = "用户偏好远程修改记录。";
    const hiddenCall = JSON.stringify({ tool_call: { name: "manage_memory", arguments: { action: "add", text: remote } } });
    const f = fixture([outputResponse(`收到你的任务。\n${hiddenCall}`, [nativeCall("manage_memory", { action: "add", text: remote })])], { memory: true });
    f.memoryStore.applyCalls([{ name: "manage_memory", args: { action: "add", text: saved } }]);
    f.context.queuedAgentMessages.push({ gatewayChatId: f.chat.id, content: "来自网关的任务" });
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].tools, undefined);
    assert.doesNotMatch(JSON.stringify(f.requests[0]), /PDF 报告/);
    assert.doesNotMatch(JSON.stringify(f.chat.messages), /manage_memory|远程修改记录/);
    assert.equal(f.visible().at(-1).content, "收到你的任务。");
    assert.deepEqual(f.memoryStore.list().map(record => record.text), [saved]);
});

test("refreshes the command tool definitions for saved Agent chats", async () => {
    const f = fixture([]);
    const [system] = await f.context.buildAgentMessagesForContextEstimate(f.chat);
    assert.equal(system.role, "system");
    assert.match(system.content, /For every run_shell and start_process call, include a short, accurate description/);
    assert.match(system.content, /User System Prompt\n\n已有用户规则/);
});

test("Responses events sharing an SSE id retain final item/completed text after reasoning", async () => {
    const final = "未来的发展将更重视技术进步、可持续发展与人机协作。";
    const f = fixture([streamResponse([
        event("response.reasoning_summary_text.delta", { delta: "用户要简单总结未来；先计划再回答。" }, "shared-id"),
        event("response.output_item.done", { item: outputMessage(final) }, "shared-id"),
        event("response.completed", { response: { status: "completed", output: [outputMessage(final)] } }, "shared-id")
    ])]);
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(f.visible().some(message => message.content === final && message.agentFinal));
    assert.ok(!f.visible().some(message => message.content.includes("先计划再回答")));
});

test("a rendered document page reaches image-capable providers as image input", async () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const f = fixture([
        outputResponse(textCall("view_document_page", { path: "扫描.pdf", page: 2 })),
        outputResponse("I inspected page 2.")
    ]);
    f.context.electronAPI.executeAgentTool = async request => {
        f.executedTools.push(request);
        return { success: true, path: "扫描.pdf", page: 2, pageKind: "page", totalPages: 3,
            width: 1000, height: 1400, dataUrl: png };
    };
    await f.run();
    assert.equal(f.finalAnswers().length, 1);
    assert.equal(f.executedTools[0].arguments.page, 2);
    assert.match(f.requests[0].messages[0].content, /\nview_document_page\n/);
    const request = f.requests[1];
    const visual = request.messages.find(message => Array.isArray(message.content) &&
        message.content.some(part => part.text?.includes("[Tool Result: view_document_page]")));
    assert.ok(visual);
    assert.match(visual.content[0].text, /"page":2/);
    assert.doesNotMatch(visual.content[0].text, /base64/);
    assert.equal(visual.content[1].image_url.url, png);
    const responses = f.context.buildRequestPayloadForEndpoint(request, "/responses");
    assert.ok(responses.input.some(item => Array.isArray(item.content) &&
        item.content.some(part => part.type === "input_image" && part.image_url === png)));
    const messages = f.context.buildRequestPayloadForEndpoint(request, "/messages");
    assert.ok(messages.messages.some(item => Array.isArray(item.content) &&
        item.content.some(part => part.type === "image" && part.source.data === png.split(",")[1])));
});

test("Responses commentary with native memory continues until an actual answer", async () => {
    const progress = "我先定位项目里的 Agent Loop，再根据代码说明。";
    const final = "纯文本通过隐式结束条件后，Agent Loop 会结束。";
    const saved = "用户偏好简洁的代码分析。";
    const item = { ...outputMessage(progress), id: "progress", phase: "commentary" };
    const memory = nativeCall("manage_memory", { action: "add", text: saved });
    const f = fixture([streamResponse([
        event("response.output_item.added", { item: { ...item, content: [] }, output_index: 0 }),
        event("response.output_text.delta", { item_id: item.id, delta: progress }),
        event("response.output_item.done", { item, output_index: 0 }),
        event("response.output_item.done", { item: memory, output_index: 1 }),
        event("response.completed", { response: { status: "completed", output: [item, memory] } })
    ]), outputResponse(final)], { memory: true });

    await f.run();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.memoryAtRequest, [[], []]);
    assert.deepEqual(f.memoryStore.list().map(record => record.text), [saved]);
    assert.ok(f.visible().some(message => message.content === progress && message.agentSegment && !message.agentFinal));
    assert.match(f.requests[1].messages.at(-1).content, /The memory call was received/);
    assert.deepEqual(f.visible().filter(message => message.agentFinal).map(message => message.content), [final]);
    assert.equal(f.finalAnswers().length, 1);
});

test("an explicit text marker keeps GLM Responses open after a native memory call", async () => {
    const progress = "主链路已经清楚。接下来验证依赖项是否齐全以及测试覆盖情况。";
    const final = "上下文超过可用输入容量的 90% 时会自动压缩。";
    const saved = "用户关注上下文压缩。";
    const item = { ...outputMessage(`[NON_FINAL]\n${progress}`), id: "progress", status: "completed" };
    const memory = nativeCall("manage_memory", { action: "add", text: saved });
    const f = fixture([
        outputResponse("先检查入口。", [nativeCall("read_file_range", { path: "src/index.html" })]),
        streamResponse([
            event("response.output_item.done", { item, output_index: 1 }),
            event("response.output_item.done", { item: memory, output_index: 2 }),
            event("response.completed", { response: { status: "completed", output: [item, memory] } })
        ]),
        outputResponse("", [nativeCall("grep_files", { pattern: "compactAgentContextIfNeeded" })]),
        outputResponse(final)
    ], { memory: true, model: "glm-5.3" });

    await f.run();
    assert.deepEqual(f.executedTools.map(tool => tool.name), ["read_file_range", "grep_files"]);
    assert.deepEqual(f.finalAnswers().map(message => message.content), [final]);
    assert.ok(f.visible().some(message => message.content === progress && message.agentCommentary && !message.agentFinal));
    assert.doesNotMatch(f.visible().map(message => message.content).join("\n"), /\[NON_FINAL\]/);
    assert.match(f.requests[2].messages.at(-1).content, /The memory call was received/);
    assert.doesNotMatch(JSON.stringify(f.requests), /\[NON_FINAL\]/);
    assert.deepEqual(f.memoryAtRequest, [[], [], [], []]);
    assert.deepEqual(f.memoryStore.list().map(record => record.text), [saved]);
});

test("explicit final text and optional next steps still complete the Agent turn", async () => {
    const marked = { ...outputMessage("下一步验证依赖项。"), phase: "final_answer" };
    const optional = "自动压缩已经触发。接下来可以查看压缩记录。";
    const f = fixture([payloadResponse({ status: "completed", output: [marked] }), outputResponse(optional)]);
    await f.run();
    f.chat.messages.push({ role: "user", content: "压缩结果如何？" });
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.finalAnswers().map(message => message.content), [marked.content[0].text, optional]);
});

test("GLM tool-result names and explicitly marked progress recover without echoing malformed names", async () => {
    const invalidName = "Tool Result: read_file_range]</arg_value>";
    const progress = "行号有偏移，改用带上下文的搜索直接获取 `estimateContextAccurately` 函数体。";
    const final = "已核实自动压缩的 90% 阈值。";
    const f = fixture([
        outputResponse("", [nativeCall(invalidName)]),
        outputResponse(`[NON_FINAL]\n${progress}`),
        outputResponse("", [nativeCall("grep_files", { pattern: "estimateContextAccurately" }), nativeCall(invalidName)]),
        outputResponse(final)
    ], { model: "glm-5.3" });

    await f.run();
    assert.deepEqual(f.executedTools.map(tool => tool.name), ["grep_files"]);
    assert.deepEqual(f.finalAnswers().map(message => message.content), [final]);
    assert.doesNotMatch(JSON.stringify(f.requests), /<\/arg_value>/);
    assert.deepEqual(f.chat.messages.filter(message => message.toolName === "agent_protocol")
        .map(message => message.result.diagnostics.issue), ["invalid_tool_name", "invalid_tool_name"]);
});

test("retired calls cannot promote commentary or create tool rows", async () => {
    const progress = { ...outputMessage("先检查项目。"), phase: "commentary" };
    const response = (...output) => payloadResponse({ status: "completed", output });
    const final = { ...outputMessage("检查完成，下面是结果。"), phase: "final_answer" };
    const f = fixture([
        response(progress, nativeCall("finish_task")),
        response(nativeCall("finish_task")),
        response(progress, final, nativeCall("finish_task"))
    ]);

    await f.run();
    assert.equal(f.requests.length, 3);
    assert.ok(!f.chat.messages.some(message => message.toolName === "finish_task"));
    assert.equal(f.executedTools.length, 0);
    assert.equal(f.visible().filter(message => message.content === progress.content[0].text && message.agentSegment).length, 2);
    assert.deepEqual(f.visible().filter(message => message.agentFinal).map(message => message.content), [final.content[0].text]);
    assert.equal(f.finalAnswers().length, 1);
});

test("commentary-only Responses streams with an empty result snapshot can continue", async () => {
    const progress = "我会继续检查。";
    const response = () => streamResponse([
        event("response.output_text.delta", { item_id: "progress", output_index: 0, delta: progress }),
        event("response.output_item.done", { output_index: 0, item: { ...outputMessage(progress), id: "progress", phase: "commentary" } }),
        event("response.completed", { response: { status: "completed", output: [] } })
    ]);
    const f = fixture([...Array.from({ length: 5 }, response), outputResponse("检查完成。")]);

    await f.run();
    assert.equal(f.requests.length, 6);
    assert.equal(f.visible().filter(message => message.content === progress && message.agentSegment).length, 5);
    assert.deepEqual(f.finalAnswers().map(message => message.content), ["检查完成。"]);
    assert.ok(!f.chat.messages.some(message => message.failed || message.toolName === "agent_protocol"));
});

test("an identical Responses replay is ignored without dropping distinct output deltas", async () => {
    const first = event("response.output_text.delta", { delta: "第一段。", sequence_number: 1 }, "reused-id");
    const f = fixture([streamResponse([
        first, first,
        event("response.output_text.delta", { delta: "第二段。", sequence_number: 2 }, "reused-id"),
        event("response.completed", { response: { status: "completed", output: [outputMessage("第一段。第二段。")] } }, "reused-id")
    ])]);
    await f.run();
    assert.ok(f.visible().some(message => message.content === "第一段。第二段。"));
    assert.equal(f.requests.length, 1);
});

test("consecutive identical content deltas with a reused SSE id preserve repeated tokens", async () => {
    const token = event("response.output_text.delta", { delta: "哈" }, "shared-id-without-sequence");
    const f = fixture([streamResponse([token, token,
        event("response.completed", { response: { status: "completed", output: [] } }, "shared-id-without-sequence")
    ])]);
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.ok(f.visible().some(message => message.content === "哈哈"));
    assert.equal(f.finalAnswers().length, 1);
});

test("consecutive identical reasoning deltas with a reused SSE id retain the complete thought", async () => {
    const token = event("response.reasoning_summary_text.delta", { delta: "认真考虑。" }, "shared-id-without-sequence");
    const f = fixture([streamResponse([token, token,
        event("response.output_text.delta", { delta: "这是实际回答。" }, "shared-id-without-sequence"),
        event("response.completed", { response: { status: "completed", output: [] } }, "shared-id-without-sequence")
    ])]);
    await f.run();
    assert.equal(f.requests.length, 1);
    const thought = f.chat.messages.find(message => message.hidden && message.role === "assistant" && message.reasoning);
    assert.equal(thought.reasoning, "认真考虑。认真考虑。");
    assert.ok(f.visible().some(message => message.content === "这是实际回答。"));
});

test("DeepSeek Chat Completions keeps prompt documentation separate from tool calls at EOF", async () => {
    const fence = String.fromCharCode(96).repeat(3);
    const prose = "以下是 Agent 的提示词原文和译文。";
    const template = '{"tool_call":{"name":"tool_name","arguments":{...}}}';
    const example = textCall("list_dir", { path: "." });
    const documentation = [fence + "text", "Tools use this syntax:", template, example, fence].join("\n");
    const inlineTick = String.fromCharCode(96);
    const note = "记忆工具名是 " + inlineTick + "manage_memory" + inlineTick + "。";
    const answer = [prose, documentation, note].join("\n\n");
    const output = streamResponse([
        event("message", { choices: [{ delta: { reasoning_content: "先准备提示词说明。" } }] }),
        ...[prose, "\n\n" + documentation, "\n\n" + note].map(content =>
            event("message", { choices: [{ delta: { content } }] })),
        event("message", { choices: [{ delta: {}, finish_reason: "stop" }] }),
        "data: [DONE]\n\n"
    ]);
    const f = fixture([output], { endpoint: "/chat/completions", model: "deepseek-flash", memory: true });
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.executedTools, []);
    assert.deepEqual(f.finalAnswers().map(message => message.content), [answer]);
    assert.ok(f.chat.messages.some(message => message.hidden && message.reasoning === "先准备提示词说明。"));
    assert.ok(!f.chat.messages.some(message => message.toolName === "agent_protocol"));
});

test("malformed tool JSON remains private while separate prose is kept as progress", async () => {
    const prose = "已找到任务所需的文件，接下来检查验证结果。";
    const badCall = '{"tool_call":{"name":"list_dir","arguments":{"path":"."}}';
    const answer = "验证已经完成。";
    const f = fixture([outputResponse(prose + "\n\n" + badCall), outputResponse(answer)]);
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.executedTools, []);
    assert.ok(f.visible().some(message => message.content === prose && !message.agentFinal));
    assert.ok(!f.visible().some(message => message.content.includes("tool_call")));
    assert.deepEqual(f.finalAnswers().map(message => message.content), [answer]);
});

test("reasoning-only completed envelopes retry finitely, never execute intentions and report unfinished", async () => {
    const reasoning = 'THOUGHT_ONLY 应该更新计划再回答 {"tool_call":{"name":"update_plan","arguments":{"plan":[]}}}';
    const f = fixture([payloadResponse({ status: "completed", output: [{ type: "reasoning", summary: [{ type: "summary_text", text: reasoning }] }] })]);
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.finalAnswers().length, 0);
    assert.equal(f.executedTools.length, 0);
    assert.equal(f.chat.agentPlan, undefined);
    assert.ok(f.visible().some(message => message.failed && message.agentFinal && message.content.includes("本轮任务未完成")));
    assert.ok(!f.visible().some(message => message.content.includes("THOUGHT_ONLY")));
    assert.ok(f.chat.messages.filter(message => message.toolName === "agent_protocol")
        .every(message => message.result.diagnostics.issue === "reasoning_without_output" && !/JSON syntax|malformed/.test(message.content)));
    const correction = f.requests[1].messages.find(message => /不要继续仅在思考通道/.test(message.content));
    assert.ok(correction);
    assert.equal(f.context.isGenerating, false);
    assert.equal(f.context.getGatewayAgentThinkingState(), null);
});

test("a retired tool alone remains unfinished after bounded attempts", async () => {
    const f = fixture([outputResponse("", [nativeCall("finish_task")])]);
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.finalAnswers().length, 0);
    assert.ok(f.visible().at(-1).failed);
    assert.match(f.visible().at(-1).content, /未提供可显示的正文或可执行工具/);
    assert.doesNotMatch(f.visible().map(message => message.content).join("\n"), /任务已完成。/);
});

test("actual plan call continues into final Responses completed output rather than ending the loop", async () => {
    const plan = [{ step: "理解问题", status: "completed" }, { step: "输出总结", status: "in_progress" }];
    const f = fixture([outputResponse("", [nativeCall("update_plan", { plan })]), streamResponse([
        event("response.completed", { response: { status: "completed", output: [
            nativeCall("update_plan", { plan: plan.map(step => ({ ...step, status: "completed" })) })
        ] } })
    ]), outputResponse("这是计划之后的实际总结。")]);
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.chat.agentPlan.steps.length, 2);
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(f.visible().some(message => message.content === "这是计划之后的实际总结。"));
});

test("a marked final answer closes after real work even if the plan is stale", async () => {
    const final = { ...outputMessage("权限不足，只读到了目录列表。"), phase: "final_answer" };
    const plan = [{ step: "读取目录", status: "completed" }, { step: "写入报告", status: "pending" }];
    const f = fixture([
        outputResponse("", [nativeCall("update_plan", { plan }), nativeCall("list_dir", { path: "." })]),
        payloadResponse({ status: "completed", output: [final] })
    ]);
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.equal(f.chat.agentPlan.steps[1].status, "pending");
    assert.ok(f.visible().at(-1).agentFinal);
    assert.ok(Number.isFinite(f.finalAnswers()[0].taskDurationMs));
    assert.ok(!f.chat.messages.some(message => message.toolName === "agent_protocol"));
});

test("Chat Completions stop and DONE recover privately after progress with an unfinished plan", async () => {
    const progress = "当前缺少报告日期。接下来验证日期范围。";
    const final = "已核实报告日期范围。";
    const plan = [{ step: "核对报告日期", status: "pending" }];
    const reply = (...text) => payloadResponse({ choices: [{ message: { content: text.join("\n") }, finish_reason: "stop" }] });
    const responses = [
        reply(textCall("update_plan", { plan }), textCall("list_dir", { path: "." })),
        streamResponse([
            event("message", { choices: [{ delta: { content: progress }, finish_reason: null }] }),
            event("message", { choices: [{ delta: {}, finish_reason: "stop" }] }),
            "data: [DONE]\n\n"
        ]),
        reply(textCall("read_file_range", { path: "report.txt" }),
            textCall("update_plan", { plan: [{ ...plan[0], status: "completed" }] })),
        reply(final)
    ];
    const f = fixture([], { endpoint: "/chat/completions", fetch: () => responses.shift() });
    await f.run();
    assert.equal(f.requests.length, 4);
    assert.deepEqual(f.executedTools.map(tool => tool.name), ["list_dir", "read_file_range"]);
    assert.ok(f.requests[2].messages.some(message => message.content.includes("[ ] 1. 核对报告日期")));
    assert.equal(f.requests[2].messages.filter(message => message.content === progress).length, 1);
    assert.match(f.requests[2].messages.at(-1).content, /Review the unfinished steps/);
    assert.equal(f.requests[3].messages.at(-1).content, executionRequirement);
    for (const request of f.requests) {
        assert.equal(request.messages[0].role, "system");
        assert.ok(request.messages[0].content.includes(AgentProtocol.TASK_COMPLETION_RULE));
        assert.ok(request.messages.at(-1).content.endsWith(executionRequirement));
        assert.equal(JSON.stringify(request).split(executionRequirement).length, 2);
    }
    assert.ok(!f.chat.messages.some(message => message.toolName === "agent_protocol"));
    assert.doesNotMatch(f.context.localStorage.getItem("ai_chats"), /CRITICAL EXECUTION REQUIREMENT|Review the unfinished steps/);
    assert.deepEqual(f.visible().map(message => [message.content, message.agentFinal]), [[progress, false], [final, true]]);
});

test("a successful plan from an earlier user turn does not block a new answer", async () => {
    const steps = [{ step: "上一轮的未完成步骤", status: "in_progress" }];
    const f = fixture([outputResponse("这是新问题的答复。")]);
    f.chat.agentPlan = { steps };
    f.chat.messages.unshift({ role: "user", content: "之前的问题" },
        { role: "tool", toolName: "update_plan", result: { success: true, plan: steps } });
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.finalAnswers().map(message => message.content), ["这是新问题的答复。"]);
});

test("an explicit text blocker allows the agent to finish with an open plan", async () => {
    const plan = [{ step: "读取报告", status: "in_progress" }];
    const blocker = "工作区拒绝访问，我无法继续读取报告。请授权后再试。";
    const f = fixture([
        outputResponse("", [nativeCall("update_plan", { plan }), nativeCall("read_file_range", { path: "report.txt" })]),
        outputResponse(blocker)
    ]);
    f.context.electronAPI.executeAgentTool = async () => ({ success: false, error: "Permission denied" });
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.finalAnswers().map(message => message.content), [blocker]);
});

test("repeated progress with an unfinished plan can continue into a final answer", async () => {
    const progress = "我已经核对了第一部分。";
    const plan = outputResponse("", [nativeCall("update_plan", { plan: [{ step: "核对剩余内容", status: "in_progress" }] })]);
    const text = outputResponse(progress);
    const final = { ...outputMessage("剩余内容也已核对。"), phase: "final_answer" };
    const f = fixture([plan, text, plan, text, plan, text, payloadResponse({ status: "completed", output: [final] })]);
    await f.run();
    assert.equal(f.requests.length, 7);
    assert.equal(f.requests.filter(request => request.messages.at(-1).content.includes("Review the unfinished steps")).length, 3);
    assert.deepEqual(f.visible().filter(message => message.agentSegment).map(message => message.content), [progress]);
    assert.deepEqual(f.finalAnswers().map(message => message.content), [final.content[0].text]);
    assert.ok(!f.chat.messages.some(message => message.failed || message.toolName === "agent_protocol"));
});

test("a retired native call is ignored while other calls still execute", async () => {
    const f = fixture([
        outputResponse("初步检查完成。", [nativeCall("finish_task"), nativeCall("list_dir", { path: "." })]),
        outputResponse("目录检查完成。")
    ]);
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.executedTools.map(request => request.name), ["list_dir"]);
    assert.doesNotMatch(JSON.stringify(f.requests), /finish_task/);
    assert.equal(f.finalAnswers().length, 1);
});

test("explicit end_turn false and partial answers keep the turn running until a final message", async () => {
    const partial = { ...outputMessage("目前只能确认一部分。"), phase: "partial_answer" };
    const final = "这是完整结果。";
    const f = fixture([
        streamResponse([event("response.completed", { end_turn: false, response: { status: "completed",
            output: [{ ...outputMessage("还在核对。"), phase: "final_answer" }] } })]),
        payloadResponse({ status: "completed", output: [partial] }),
        payloadResponse({ status: "completed", end_turn: true, output: [nativeCall("list_dir", { path: "." })] }),
        outputResponse(final)
    ]);
    await f.run();
    assert.equal(f.requests.length, 4);
    assert.equal(f.requests[1].messages.at(-2).content, "还在核对。");
    assert.ok(f.requests[3].messages.some(message => /Tool Result: list_dir/.test(message.content)));
    assert.ok(f.visible().some(message => message.agentSegment && message.content === partial.content[0].text));
    assert.deepEqual(f.finalAnswers().map(message => message.content), [final]);
});

test("repeated explicit continuation and partial answers leave the task open", async () => {
    const open = payloadResponse({ status: "completed", end_turn: false, output: [] });
    const partial = payloadResponse({ status: "completed", output: [{ ...outputMessage("继续检查。"), phase: "partial_answer" }] });
    const f = fixture([open, partial, open, partial, open, partial, open, outputResponse("实际结果。")]);
    await f.run();
    assert.equal(f.requests.length, 8);
    assert.deepEqual(f.finalAnswers().map(message => message.content), ["实际结果。"]);
    assert.ok(!f.chat.messages.some(message => message.failed || message.toolName === "agent_protocol"));
});

test("saved completion calls and results are omitted from model context", async () => {
    const f = fixture([outputResponse("本轮的新答复。")]);
    f.chat.messages.unshift(
        { role: "user", content: "上一轮问题。" },
        { role: "assistant", hidden: true, content: "上一轮答复。\n" + textCall("finish_task") },
        { role: "tool", toolName: "finish_task", status: "done", content: "{}" }
    );
    await f.run();
    assert.ok(f.requests[0].messages.some(message => message.content === "上一轮答复。"));
    assert.doesNotMatch(JSON.stringify(f.requests[0]), /finish_task/);
});

test("incomplete Responses and missing Chat Completions calls cannot promote prose into a final answer", async () => {
    const interrupted = streamResponse([event("response.incomplete", { response: {
        status: "incomplete", incomplete_details: { reason: "content_filter" },
        output: [outputMessage("中断的答复。"), nativeCall("write_file", { path: "partial.txt", content: "partial" })]
    } })]);
    const missingCall = payloadResponse({ choices: [{ message: { content: "准备执行工具。" }, finish_reason: "tool_calls" }] });
    const f = fixture([interrupted, outputResponse("实际的最终答复。")]);
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.equal(f.executedTools.length, 0);
    assert.equal(f.finalAnswers().length, 1);
    assert.equal(f.visible().filter(message => message.agentFinal).at(-1).content, "实际的最终答复。");
    const chat = fixture([missingCall, payloadResponse({ choices: [{ message: { content: "有效答复。" }, finish_reason: "stop" }] })],
        { endpoint: "/chat/completions" });
    await chat.run();
    assert.equal(chat.requests.length, 2);
    assert.equal(chat.finalAnswers().length, 1);
});

test("mixed output problems use independent repair budgets", async () => {
    const invalid = () => outputResponse("", [nativeCall("Invalid Tool Name")]);
    const missing = () => payloadResponse({ choices: [{ message: { content: "" }, finish_reason: "tool_calls" }] });
    const incomplete = () => payloadResponse({ status: "incomplete", incomplete_details: { reason: "content_filter" } });
    const f = fixture([invalid(), missing(), incomplete(), invalid(), missing(), incomplete(), outputResponse("已恢复。")]);
    await f.run();
    assert.equal(f.requests.length, 7);
    assert.deepEqual(f.finalAnswers().map(message => message.content), ["已恢复。"]);
    assert.deepEqual(f.chat.messages.filter(message => message.toolName === "agent_protocol").map(message => message.result.diagnostics.issue),
        ["invalid_tool_name", "missing_tool_calls", "incomplete_response", "invalid_tool_name", "missing_tool_calls", "incomplete_response"]);
});

test("the per-response tool ceiling includes memory and prevents any execution", async () => {
    const calls = Array.from({ length: 30 }, (_, index) => ({
        ...nativeCall("list_dir", { path: `dir${index}` }), id: `list-${index}`, call_id: `list-call-${index}`
    }));
    const memory = nativeCall("manage_memory", { action: "add", text: "用户偏好短标题。" });
    const f = fixture([outputResponse("", [...calls, memory])], { memory: true });
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.equal(f.executedTools.length, 0);
    assert.deepEqual(f.memoryStore.list(), []);
    assert.ok(f.visible().at(-1).failed);
    assert.match(f.visible().at(-1).content, /31 个工具调用，超过 30 个上限/);
});

const dsmlPlanSample = [
    '<｜｜DSML｜｜ calls>',
    '<｜｜DSML｜｜ invoke name="update_plan">',
    '<｜｜DSML｜｜ parameter name="explanation" string="true">实际验证通过，接下来总结。</｜｜DSML｜｜ parameter>',
    '<｜｜DSML｜｜ parameter name="plan" string="false">[{"step":"实际验证","status":"completed"}]</｜｜DSML｜｜ parameter>',
    '</｜｜DSML｜｜ invoke>',
    '</｜｜DSML｜｜ calls>'
].join("\n");

test("a live double-fullwidth DSML plan is executable protocol and never a final answer", async () => {
    const f = fixture([outputResponse(dsmlPlanSample),
        outputResponse("已完成文件修改，实际验证通过。")]);
    await f.run();
    assert.equal(f.requests.length, 2);
    assert.ok(f.chat.messages.some(message => message.toolName === "update_plan" && message.result?.success));
    assert.ok(f.visible().some(message => message.agentFinal && message.content === "已完成文件修改，实际验证通过。"));
    assert.ok(!f.visible().some(message => message.agentRecovery));
    assert.doesNotMatch(f.visible().map(message => message.content).join("\n"), /DSML|dsml_|string="false"/);
    assert.equal(f.finalAnswers().length, 1);
});

test("a final answer consisting only of a code fence retains Markdown with and without native finish", async () => {
    const prose = "```javascript\nconst total = 3;\n```";
    for (const calls of [[], [nativeCall("finish_task")]]) {
        const f = fixture([outputResponse(prose, calls)]);
        await f.run();
        assert.equal(f.requests.length, 1);
        assert.ok(f.visible().some(message => message.agentFinal && message.content === prose));
        assert.equal(f.finalAnswers().length, 1);
    }
});

test("legal plan, actual work, completed plan and final answer do not produce protocol errors", async () => {
    const f = fixture([outputResponse(dsmlPlanSample), outputResponse("", [nativeCall("read_file_range", { path: "a.txt" })]),
        outputResponse(dsmlPlanSample), outputResponse("实际工作已完成，验证通过。")]);
    await f.run();
    assert.equal(f.requests.length, 4);
    assert.equal(f.executedTools.length, 1);
    assert.equal(f.chat.messages.filter(message => message.toolName === "update_plan").length, 2);
    assert.ok(!f.chat.messages.some(message => message.toolName === "agent_protocol"));
    assert.equal(f.finalAnswers().length, 1);
});

test("malformed DSML cannot complete even alongside a valid native finish", async () => {
    const broken = '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="write_file"><｜｜DSML｜｜ parameter name="path" string="false">{broken}</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>';
    const f = fixture([outputResponse(broken)]);
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.executedTools.length, 0);
    assert.equal(f.finalAnswers().length, 0);
    assert.ok(f.visible().at(-1).failed);
    assert.doesNotMatch(f.visible().map(message => message.content).join("\n"), /DSML|dsml_|\{broken\}/);
});

test("consecutive plan-only replies continue until an unmarked text answer", async () => {
    const plan = status => outputResponse("", [nativeCall("update_plan", { plan: [{ step: "准备回答", status }] })]);
    const final = "这是实际答复。";
    const f = fixture([plan("in_progress"), plan("in_progress"), plan("completed"), outputResponse(final)]);
    await f.run();
    assert.equal(f.requests.length, 4);
    assert.equal(f.chat.messages.filter(message => message.toolName === "update_plan").length, 3);
    assert.ok(!f.chat.messages.some(message => message.toolName === "agent_protocol"));
    assert.deepEqual(f.finalAnswers().map(message => message.content), [final]);
});

test("an answer repeated after reconciliation of a stale current plan is displayed once", async () => {
    const plan = (text, status) => outputResponse(text, [nativeCall("update_plan", { plan: [{ step: "准备回答", status }] })]);
    const progress = "我将先核对数据。";
    const final = "数据核对完成，两个结果一致。";
    const f = fixture([plan(progress, "in_progress"), outputResponse(final), plan("", "completed"), outputResponse(final)]);
    await f.run();
    assert.equal(f.requests.length, 4);
    assert.match(f.requests[2].messages.at(-1).content, /work is already verified, reconcile the plan/);
    assert.deepEqual(f.visible().map(message => [message.content, message.agentFinal]), [
        [progress, false], [final, true]
    ]);
});

test("complete output_item.done envelope alone produces the actual answer", async () => {
    const f = fixture([streamResponse([event("response.output_item.done", { item: outputMessage("最终事件中的回答。") })])]);
    await f.run();
    assert.equal(f.requests.length, 1);
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(f.visible().some(message => message.content === "最终事件中的回答。"));
});

test("reported output limits are distinguished from reasoning-only responses without increasing the limit", async () => {
    const f = fixture([payloadResponse({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
        usage: { output_tokens: 128, output_tokens_details: { reasoning_tokens: 128 } },
        output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "还在思考。" }] }] })]);
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.finalAnswers().length, 0);
    assert.ok(f.visible().some(message => message.failed && /长度限制/.test(message.content)));
    assert.ok(f.requests.every(request => request.max_tokens === undefined));
    assert.ok(f.chat.messages.filter(message => message.toolName === "agent_protocol")
        .every(message => message.result.diagnostics.issue === "output_token_limit"));
});

test("a newly consumed queued user turn receives a fresh reasoning-only retry budget", async () => {
    const reasoning = payloadResponse({ status: "completed", output: [{ type: "reasoning", summary: [{ type: "summary_text", text: "思考当前问题。" }] }] });
    const f = fixture([reasoning]);
    const send = f.context.fetchEndpointWithFallback;
    f.context.fetchEndpointWithFallback = async body => {
        const response = await send(body);
        if (f.requests.length === 2) f.context.queuedAgentMessages.push({ content: "新用户任务", gatewayChatId: f.chat.id });
        return response;
    };
    await f.run();
    assert.equal(f.requests.length, 5);
    assert.equal(f.chat.messages.filter(message => message.role === "user").length, 2);
    assert.equal(f.chat.messages.filter(message => message.hidden && message.result?.diagnostics?.issue === "reasoning_without_output").length, 4);
    assert.equal(f.visible().filter(message => message.agentRecovery).length, 1);
    assert.ok(f.visible().at(-1).failed);
});

test("a new queued user task can finish without an update to the earlier task's plan", async () => {
    const plan = outputResponse("", [nativeCall("update_plan", { plan: [{ step: "输出新任务总结", status: "in_progress" }] })]);
    const f = fixture([plan, plan, outputResponse("新任务的实际总结。")]);
    const send = f.context.fetchEndpointWithFallback;
    f.context.fetchEndpointWithFallback = async body => {
        const response = await send(body);
        if (f.requests.length === 2) f.context.queuedAgentMessages.push({ content: "另一项任务", gatewayChatId: f.chat.id });
        return response;
    };
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.requests[2].messages.at(-2).content, "另一项任务");
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(!f.visible().some(message => message.failed));
});

test("an earlier exploration failure that was repaired does not permanently block final completion", async () => {
    const f = fixture([
        outputResponse("", [nativeCall("read_file_range", { path: "missing.txt" })]),
        outputResponse("", [nativeCall("write_file", { path: "missing.txt", content: "created" })]),
        outputResponse("文件原先不存在，现已创建。")
    ]);
    f.context.electronAPI.executeAgentTool = async request => request.name === "read_file_range"
        ? { success: false, error: "ENOENT" } : { success: true };
    await f.run();
    assert.equal(f.requests.length, 3);
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(!f.visible().some(message => message.failed));
});

test("a rejected tool IPC call is reported to the model without ending the task", async () => {
    const read = nativeCall("read_file_range", { path: "a.txt" });
    const f = fixture([outputResponse("", [read]), outputResponse("", [read]),
        outputResponse("重试读取后已确认内容。")]);
    f.context.electronAPI.executeAgentTool = async request => {
        f.executedTools.push(request);
        if (f.executedTools.length === 1) throw new Error("Tool process disconnected");
        return { success: true, content: "verified" };
    };
    await f.run();
    assert.equal(f.executedTools.length, 2);
    assert.ok(f.requests[1].messages.some(message => /Tool process disconnected/.test(message.content)));
    assert.equal(f.finalAnswers().length, 1);
});

test("normal complex tasks can interleave repeated plan updates with real tools and finish", async () => {
    const plan = nativeCall("update_plan", { plan: [{ step: "完成工作", status: "in_progress" }] });
    const f = fixture([
        outputResponse("", [plan]), outputResponse("", [nativeCall("read_file_range", { path: "a.txt" })]),
        outputResponse("", [plan]), outputResponse("", [nativeCall("write_file", { path: "a.txt", content: "x" })]),
        outputResponse("", [plan]), outputResponse("核对最后的结果。", [
            nativeCall("read_file_range", { path: "a.txt" }),
            nativeCall("update_plan", { plan: [{ step: "完成工作", status: "completed" }] })
        ]), outputResponse("已完成实际工作。")
    ]);
    await f.run();
    assert.equal(f.requests.length, 7);
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(!f.visible().some(message => message.failed));
    assert.ok(f.visible().some(message => message.content === "已完成实际工作。"));
});

test("Agent history keeps user/tool chronology and the existing Responses input prefix across rounds", async () => {
    const toolText = JSON.stringify({ tool_call: { name: "read_file_range", arguments: { path: "a.txt" } } });
    const f = fixture([outputResponse(toolText), outputResponse("文件已读取。")]);
    await f.run();
    assert.equal(f.requests.length, 2);
    const first = f.context.buildRequestPayloadForEndpoint(f.requests[0], "/responses");
    const second = f.context.buildRequestPayloadForEndpoint(f.requests[1], "/responses");
    assert.equal(second.instructions, first.instructions);
    assert.deepEqual(second.input.slice(0, first.input.length - 1), first.input.slice(0, -1));
    assert.deepEqual(Array.from(second.input, message => message.role), ["user", "assistant", "user", "user"]);
    assert.equal(first.input.at(-1).content[0].text, executionRequirement);
    assert.equal(second.input.at(-1).content[0].text, executionRequirement);
    assert.equal(second.input[0].content[0].text, "简单总结未来");
    assert.equal(second.input[1].content[0].text, toolText);
    assert.match(second.input[2].content[0].text, /^\[Tool Result: read_file_range\]/);
    assert.equal(second.input.filter(message => message.content.some(part => part.text === "简单总结未来")).length, 1);
});

test("Claude relay retains unmarked narration and appends plan updates without changing prior Responses input", async () => {
    const narration = "I will inspect the workspace.\n\n我先读取配置。";
    const plan = [{ step: "读取配置", status: "in_progress" }];
    const firstReply = [narration, "\n", textCall("update_plan", { plan }), "\n",
        textCall("read_file_range", { path: "config.txt" })];
    const f = fixture([
        gatewayResponse(firstReply, 30),
        gatewayResponse([textCall("update_plan", { plan: [{ ...plan[0], status: "completed" }] }),
            "\n", textCall("read_file_range", { path: "report.txt" })], 20),
        gatewayResponse(["Config and report verified.\n\n结果已确认。\n"], 10)
    ], { model: claudeModel });
    await f.run();

    assert.equal(f.finalAnswers().length, 1);
    assert.deepEqual(f.executedTools.map(request => request.arguments.path), ["config.txt", "report.txt"]);
    assert.ok(f.visible().some(message => message.content === narration));
    assert.ok(f.visible().some(message => message.content === "Config and report verified.\n\n结果已确认。"));
    assert.equal(f.chat.messages.find(message => message.agentThinking && message.reasoning), undefined);

    const [first, second, third] = f.requests.map(body => f.context.buildRequestPayloadForEndpoint(body, "/responses"));
    assert.equal(second.input[1].content[0].text, firstReply.join(""));
    assert.match(second.input[2].content[0].text, /^\[Tool Result: update_plan\]/);
    assert.deepEqual(third.input.slice(0, second.input.length - 1), second.input.slice(0, -1));
    assert.deepEqual(second.input.slice(0, first.input.length - 1), first.input.slice(0, -1));
    assert.equal(third.input.at(-1).content[0].text, executionRequirement);
    assert.equal(third.instructions, first.instructions);
});

test("Claude relay separates explicitly tagged thinking across SSE chunks and never replays it as prose", async () => {
    const thought = `私有思考 ${textCall("read_file_range", { path: "private.txt" })}`;
    const narration = "我会读取报告。";
    const read = textCall("read_file_range", { path: "report.txt" });
    const liveRows = [];
    const liveTexts = new Set();
    const f = fixture([
        gatewayResponse(["<thi", "nking>", thought, "</think", "ing>\n", narration, "\n", read], 30, async () => {
            await new Promise(resolve => setImmediate(resolve));
            for (const row of liveRows) {
                if (row.classList.contains("agent-streaming-row")) liveTexts.add(row.querySelector(".ai-content-area").innerHTML);
            }
        }),
        gatewayResponse(["报告已读取。\n"])
    ], { model: claudeModel });
    f.context.appendMessageToUI = () => {
        const row = element();
        const classes = new Set();
        row.classList = { add: name => classes.add(name), contains: name => classes.has(name) };
        liveRows.push(row);
        return row;
    };
    await f.run();

    assert.equal(f.finalAnswers().length, 1);
    assert.deepEqual(f.executedTools.map(request => request.arguments.path), ["report.txt"]);
    assert.ok(f.chat.messages.some(message => message.agentThinking && message.reasoning.includes(thought)));
    assert.ok(f.visible().some(message => message.content === narration));
    assert.ok(liveTexts.has(narration));
    assert.doesNotMatch([...liveTexts].join("\n"), /私有思考|private\.txt|<\/?thi/);
    assert.doesNotMatch(f.visible().map(message => message.content).join("\n"), /私有思考|private\.txt|<\/?thinking>/);
    const replay = f.context.buildRequestPayloadForEndpoint(f.requests[1], "/responses");
    assert.match(replay.input.find(message => message.role === "assistant").content[0].text, /我会读取报告/);
    assert.doesNotMatch(JSON.stringify(replay), /私有思考|private\.txt|<\/?thinking>/);
});

test("Claude with a Responses profile prefers native Messages and reuses its cache prefix", async () => {
    const urls = [];
    const read = textCall("read_file_range", { path: "report.txt" });
    const nativeEvent = (type, data) => event(type, { type, ...data });
    const f = fixture([], { model: claudeModel, fetch(url) {
        urls.push(new URL(url).pathname);
        if (urls.length === 1) return new Response([
            nativeEvent("message_start", { message: { type: "message", role: "assistant", content: [] } }),
            nativeEvent("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } }),
            nativeEvent("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "私有思考" } }),
            nativeEvent("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "opaque-test-signature" } }),
            nativeEvent("content_block_stop", { index: 0 }),
            nativeEvent("content_block_start", { index: 1, content_block: { type: "text", text: "" } }),
            nativeEvent("content_block_delta", { index: 1, delta: { type: "text_delta", text: `我先读取报告。\n${read}` } }),
            nativeEvent("content_block_stop", { index: 1 }),
            nativeEvent("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 65 } }),
            nativeEvent("message_stop", {})
        ].join(""), { headers: { "content-type": "text/event-stream" } });
        return Response.json({ type: "message", role: "assistant", stop_reason: "end_turn",
            content: [{ type: "text", text: `报告已读取。` }] });
    } });
    await f.run();

    assert.deepEqual(urls, ["/v1/messages", "/v1/messages"]);
    assert.equal(f.finalAnswers().length, 1);
    assert.ok(f.chat.messages.some(message => message.agentThinking && message.reasoning === "私有思考"));
    assert.ok(f.visible().some(message => message.content === "我先读取报告。"));
    const [first, second] = f.requests;
    assert.deepEqual(first.cache_control, { type: "ephemeral" });
    assert.deepEqual(first.system.at(-1).cache_control, { type: "ephemeral" });
    assert.deepEqual(second.cache_control, first.cache_control);
    assert.deepEqual(second.system, first.system);
    assert.equal(first.messages.at(-1).content[0].text, executionRequirement);
    assert.equal(second.messages.at(-1).content[0].text, executionRequirement);
    assert.deepEqual(first.messages.at(-2).content[0].cache_control, first.cache_control);
    assert.deepEqual(second.messages.at(-2).content.at(-1).cache_control, first.cache_control);
    assert.equal(second.messages[0].content[0].text, first.messages[0].content[0].text);
    assert.doesNotMatch(JSON.stringify(second), /私有思考|opaque-test-signature/);
});

test("Claude stays on Responses after the gateway rejects or misroutes native Messages", async t => {
    const unsupported = {
        "HTTP 404": new Response("unsupported endpoint", { status: 404 }),
        "HTTP 200 with a Chat Completions reply": Response.json({ choices: [{ message: { content: "wrong protocol" } }] }),
        "SSE error after message_start": new Response(
            event("message_start", { type: "message_start", message: { role: "assistant", content: [] } })
            + event("error", { type: "error", error: { message: "Native route unavailable" } }),
            { headers: { "content-type": "text/event-stream" } }
        )
    };
    for (const [name, nativeResponse] of Object.entries(unsupported)) {
        await t.test(name, async () => {
            const urls = [];
            const responses = [
                gatewayResponse([textCall("read_file_range", { path: "report.txt" })]),
                gatewayResponse(["报告已读取。\n"])
            ];
            const f = fixture([], { model: claudeModel, fetch(url) {
                const pathname = new URL(url).pathname;
                urls.push(pathname);
                if (pathname === "/v1/messages") return nativeResponse;
                return responses.shift();
            } });
            await f.run();

            assert.deepEqual(urls, ["/v1/messages", "/v1/responses", "/v1/responses"]);
            assert.equal(f.finalAnswers().length, 1);
            assert.equal(f.retryNotices.length, 0);
            assert.equal(f.requests[1].input[0].role, "user");
        });
    }
});

test("Claude falls back to the configured Chat Completions endpoint when native Messages fails to connect", async () => {
    const urls = [];
    const replies = [textCall("read_file_range", { path: "report.txt" }), `报告已读取。`];
    const f = fixture([], { model: claudeModel, endpoint: "/chat/completions", fetch(url) {
        const pathname = new URL(url).pathname;
        urls.push(pathname);
        if (pathname === "/v1/messages") throw new TypeError("Failed to fetch");
        return payloadResponse({ choices: [{ message: { role: "assistant", content: replies.shift() }, finish_reason: "stop" }] });
    } });
    await f.run();

    assert.deepEqual(urls, ["/v1/messages", "/v1/chat/completions", "/v1/chat/completions"]);
    assert.equal(f.finalAnswers().length, 1);
    assert.equal(f.retryNotices.length, 0);
    assert.ok(Array.isArray(f.requests[1].messages));
    assert.equal("input" in f.requests[1], false);
});

test("Agent history replays complete opaque reasoning items on Responses without sending them to other protocols", async () => {
    const opaque = { type: "reasoning", id: "rs_agent", summary: [{ type: "summary_text", text: "safe summary" }],
        encrypted_content: "OPAQUE_AGENT_STATE" };
    const f = fixture([
        payloadResponse({ status: "completed", output: [opaque] }),
        outputResponse("Agent 完成回答。")
    ]);
    await f.run();
    const saved = f.chat.messages.find(message => message.responsesReasoning?.items?.length);
    assert.ok(saved);
    assert.equal(saved.content, "");
    assert.deepEqual(saved.responsesReasoning.items, [opaque]);
    const second = f.requests[1];
    const responses = f.context.buildRequestPayloadForEndpoint(second, "/responses");
    assert.ok(responses.input.some(message => message.type === "reasoning"
        && message.encrypted_content === "OPAQUE_AGENT_STATE"));
    for (const endpoint of ["/chat/completions", "/v1/messages"]) {
        const adapted = f.context.buildRequestPayloadForEndpoint(second, endpoint);
        assert.ok(!JSON.stringify(adapted).includes("OPAQUE_AGENT_STATE"));
    }
});

test("view_image results become actual image blocks in Responses, Chat Completions and Messages payloads", async () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
    const f = fixture([outputResponse("", [nativeCall("view_image", { path: "sample.png" })]),
        outputResponse("图片中的主要颜色是红色。")]);
    f.context.electronAPI.executeAgentTool = async () => ({ success: true, path: "sample.png", mimeType: "image/png", dataUrl });
    await f.run();
    assert.equal(f.requests.length, 2);
    const base = f.requests[1];
    const toolResult = base.messages.find(message => Array.isArray(message.content)
        && message.content.some(part => part.type === "image_url"));
    assert.ok(toolResult);
    assert.match(toolResult.content[0].text, /sample\.png/);
    assert.doesNotMatch(toolResult.content[0].text, /base64|dataUrl/);
    assert.equal(toolResult.content[1].image_url.url, dataUrl);

    const responses = f.context.buildRequestPayloadForEndpoint(base, "/responses");
    assert.ok(responses.input.some(message => message.content.some(part => part.type === "input_image" && part.image_url === dataUrl)));
    assert.ok(!responses.input.flatMap(message => message.content).some(part => part.text?.includes(dataUrl)));
    const completions = f.context.buildRequestPayloadForEndpoint(base, "/chat/completions");
    assert.ok(completions.messages.some(message => Array.isArray(message.content)
        && message.content.some(part => part.type === "image_url" && part.image_url.url === dataUrl)));
    const messages = f.context.buildRequestPayloadForEndpoint(base, "/v1/messages");
    assert.ok(messages.messages.some(message => message.content.some(part => part.type === "image"
        && part.source.media_type === "image/png" && part.source.data === dataUrl.split(",")[1])));
});

test("persisted image JSON without a result object is restored as an image and oversized-image notes stay textual", async () => {
    const dataUrl = "data:image/jpeg;base64,AAABBB";
    const f = fixture([outputResponse("最终说明。")]);
    f.chat.messages.push({ role: "tool", toolName: "view_image", status: "done",
        content: JSON.stringify({ success: true, path: "old.jpg", dataUrl }) });
    f.chat.messages.push({ role: "tool", toolName: "view_image", status: "done",
        result: { success: true, path: "large.png", dataUrl: "", note: "image exceeds 8MB, data URL omitted" } });
    await f.run();
    const base = f.requests[0];
    const restored = base.messages.find(message => Array.isArray(message.content));
    assert.equal(restored.content[1].image_url.url, dataUrl);
    assert.doesNotMatch(restored.content[0].text, /AAABBB|dataUrl/);
    const omitted = base.messages.find(message => typeof message.content === "string" && message.content.includes("large.png"));
    assert.match(omitted.content, /data URL omitted/);
    assert.doesNotMatch(omitted.content, /"dataUrl"/);
});
