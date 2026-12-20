(function () {
    const MAX_TOOL_CALLS_PER_RESPONSE = 30;
    const MAX_BACKEND_RETRIES = 6;
    const BACKEND_RETRY_DELAY_MS = 5000;
    const BACKEND_IDLE_TIMEOUT_MS = 120000;
    const OUTPUT_RECOVERY_POLICIES = {
        invalid_tool_name: { limit: 2, reason: "工具名格式无效" },
        missing_tool_calls: { limit: 2, reason: "接口标记了工具调用，但未返回可执行调用" },
        incomplete_response: { limit: 2, reason: "接口标记模型回复不完整" },
        malformed_protocol: { limit: 2, reason: "模型返回的工具调用协议无法解析" },
        output_token_limit: { limit: 2, reason: "模型输出被长度限制截断" },
        reasoning_without_output: { limit: 2, reason: "模型只返回思考，未提供实际答复或可执行工具" },
        filtered_response: { limit: 2, reason: "已收到模型正文，但工具协议清理后没有可显示的答复" },
        empty_response: { limit: 2, reason: "模型未提供可显示的正文或可执行工具" }
    };
    class AgentBackendError extends Error {
        constructor(kind, message) {
            super(message);
            this.kind = kind;
        }
    }
    const AGENT_EXECUTION_REQUIREMENT = `CRITICAL EXECUTION REQUIREMENT: ${AgentProtocol.TASK_COMPLETION_RULE}`;
    const DEFAULT_AGENT_SHELL_TIMEOUT_SECONDS = 120;
    const SHELL_OUTPUT_PAGE_SIZE = 8192;
    const SHELL_OUTPUT_TOOLS = new Set(["run_shell", "start_process", "read_process_output", "stop_process"]);
    const TOOL_ICONS = {
        ask_user_question: 'message-circle-question',
        load_skill: "book-open",
        read_pdf: "file-text",
        view_document_page: "image",
        read_file_range: "file-search",
        write_file: "file-plus-2",
        edit_file: "file-pen-line",
        multi_edit_file: "file-pen-line",
        run_shell: "terminal",
        start_process: "play",
        wait: "timer",
        read_process_output: "activity",
        stop_process: "square",
        list_processes: "list",
        agent_protocol: "shield-alert",
        list_dir: "folder-tree",
        glob_files: "file-stack",
        grep_files: "search",
        delete_path: "trash-2",
        move_path: "folder-symlink",
        copy_path: "copy",
        view_image: "image",
        computer_use: "mouse-pointer-2",
        deliver_file: "file-check",
        update_plan: "list-checks",
        _claude_insert_text: "file-pen-line",
        _claude_undo_edit: "undo-2",
        _codex_apply_patch: "file-pen-line",
        web_search: "search",
        browse_web: "globe"
    };
    let agentTaskChatId = null;
    let agentTaskPreparing = false;
    let agentModelController = null;
    let agentLiveThinkingRow = null;
    let agentThinkingSequence = 0;
    let agentStopRequested = false;
    let cancelAgentWait = null;
    let agentApprovalResolver = null;
    let agentQuestionResolver = null;
    let pendingAgentQuestion = null;
    let agentApprovalRow = null;
    let agentWorkspaceTrustResolver = null;
    let agentYoloResolver = null;
    const savedAgentCommandMode = localStorage.getItem("agent_command_mode");
    let agentCommandMode = ["safe", "ask", "yolo"].includes(savedAgentCommandMode) ? savedAgentCommandMode : "safe";
    let agentToolSequence = 0;
    let agentShellProgressUnsubscribe = null;
    let agentTaskStartedAt = 0;
    let agentTaskTimer = null;
    let agentTaskFooter = null;
    let liveActivityBlock = null;
    const queuedMessageRows = new Map();
    const liveToolBlocks = new Map();
    const activeToolMessages = new WeakSet();
    const agentShellProgressByExecution = new Map();
    const agentPlansByChat = new Map();
    const agentEditHistoryByFile = new Map();

    function currentAgentChat() {
        return activeChatId ? chats.find(chat => chat.id === activeChatId) : null;
    }

    function isAgentTaskRunning(chatId) {
        if (!agentTaskChatId) return false;
        return chatId === undefined ? true : String(chatId) === String(agentTaskChatId);
    }

    function getQueuedAgentMessages(chatId) {
        return window.queuedAgentMessages.filter(entry =>
            typeof entry === "string" || (entry && String(entry.chatId ?? entry.gatewayChatId) === String(chatId)));
    }

    function queueAgentMessage(chat, content, attachments = [], gateway = false) {
        window.queuedAgentMessages.push({ chatId: String(chat.id), content, attachments,
            ...(gateway ? { gatewayChatId: String(chat.id) } : {}) });
        placeAgentTaskFooter();
        if (!gateway && window.chatScroll) window.chatScroll.sent(queuedMessageRows.get(window.queuedAgentMessages.at(-1)));
        else scrollChatToBottom();
        if (getAgentMessageInsertion() === "interrupt") agentModelController?.abort();
    }

    function consumeAgentMessages(chat) {
        if (!window.queuedAgentMessages.length) return { count: 0, gatewayInput: false };
        const queued = getQueuedAgentMessages(chat.id);
        window.queuedAgentMessages.length = 0;
        placeAgentTaskFooter();
        let gatewayInput = false;
        for (const entry of queued) {
            const gateway = Boolean(entry.gatewayChatId);
            const message = { role: "user", content: entry.content ?? entry, agentQueued: true,
                ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
                ...(gateway ? { agentGatewaySource: true } : {}) };
            chat.messages.push(message);
            gatewayInput ||= gateway;
            appendMessageToUI("user", message.content, null, false, "", message.attachments || [], [], "", {
                voiceMessage: message,
                voiceMessageKey: window.getTextVoiceMessageKey?.(chat.id, chat.messages.length - 1)
            });
        }
        if (queued.length) {
            chat.updatedAt = Date.now();
            persistAgentChats();
        }
        return { count: queued.length, gatewayInput };
    }

    function persistAgentChats() {
        const serializable = chats.map(chat => {
            if (!chat?.agentEnabled || !Array.isArray(chat.messages)) return chat;
            return {
                ...chat,
                messages: chat.messages.map(message => {
                    if (message?.role !== "tool" || !message.contentRef || typeof message.content !== "string") return message;
                    if (!Object.prototype.propertyIsEnumerable.call(message, "content")) return message;
                    return { ...message, content: "" };
                })
            };
        });
        try {
            saveChatsToStorage(serializable);
        } catch (error) {
            appendLog("error", I18N.t("Agent 会话持久化失败：{}", (error.message)));
        }
    }

    const agentResultStore = {
        dbPromise: null,
        open() {
            if (this.dbPromise) return this.dbPromise;
            if (!window.indexedDB) return Promise.resolve(null);
            this.dbPromise = new Promise(resolve => {
                const request = indexedDB.open("AIChatAgentTools", 2);
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains("results")) db.createObjectStore("results", { keyPath: "id" });
                    if (!db.objectStoreNames.contains("documents")) db.createObjectStore("documents");
                };
                request.onsuccess = () => {
                    const db = request.result;
                    db.onversionchange = () => {
                        db.close();
                        this.dbPromise = null;
                    };
                    resolve(db);
                };
                request.onerror = () => resolve(null);
            });
            return this.dbPromise;
        },
        async put(id, content, store = "results") {
            const db = await this.open();
            if (!db) return false;
            return new Promise(resolve => {
                const tx = db.transaction(store, "readwrite");
                if (store === "results") tx.objectStore(store).put({ id, content });
                else tx.objectStore(store).put(content, id);
                tx.oncomplete = () => resolve(true);
                tx.onabort = tx.onerror = () => resolve(false);
            });
        },
        async get(id, store = "results") {
            const db = await this.open();
            if (!db) return "";
            return new Promise(resolve => {
                const request = db.transaction(store, "readonly").objectStore(store).get(id);
                request.onsuccess = () => resolve(store === "results" ? String(request.result?.content || "") : request.result);
                request.onerror = () => resolve("");
            });
        }
    };

    async function hydrateAgentToolResults() {
        for (const chat of chats) {
            if (!chat?.agentEnabled) continue;
            // Plans are per-chat state, not message state; restore them along with the
            // persisted tool results so a reopened session keeps its task list.
            if (chat.agentPlan && Array.isArray(chat.agentPlan.steps)) {
                agentPlansByChat.set(chat.id, chat.agentPlan);
            }
            if (!Array.isArray(chat.messages)) continue;
            for (const message of chat.messages) {
                if (message?.role !== "tool" || !message.contentRef || message.content) continue;
                const content = await agentResultStore.get(message.contentRef);
                Object.defineProperty(message, "content", { value: content, writable: true, configurable: true, enumerable: false });
            }
        }
    }

    async function persistAgentToolMessage(chat, message) {
        if (!message || message.role !== "tool") return;
        if (!message.toolId) message.toolId = `${chat.id}-${Date.now()}-${agentToolSequence += 1}`;
        if (typeof message.content === "string") {
            message.contentRef = message.contentRef || `agent-result-${chat.id}-${message.toolId}`;
            const content = message.content;
            if (await agentResultStore.put(message.contentRef, content)) {
                Object.defineProperty(message, "content", { value: content, writable: true, configurable: true, enumerable: false });
                if (message.toolName === "view_document_page" && message.result?.dataUrl) {
                    Object.defineProperty(message.result, "dataUrl", { enumerable: false });
                }
            }
        }
        chat.updatedAt = Date.now();
        persistAgentChats();
    }

    function setActiveChatTitle(chat) {
        const title = document.getElementById("active-chat-title");
        const workspace = document.getElementById("active-chat-workspace");
        if (title) title.textContent = chat ? chatDisplayTitle(chat) : I18N.t("新对话");
        if (workspace) {
            const value = chat?.agentEnabled ? String(chat.agentWorkspace || "工作区不可用") : "";
            workspace.textContent = value;
            workspace.title = value;
            workspace.classList.toggle("visible", Boolean(chat?.agentEnabled));
        }
    }

    function updateAgentUIForChat(chat) {
        setActiveChatTitle(chat);
        const modeBar = document.getElementById("agent-command-mode-bar");
        const modeSelect = document.getElementById("agent-command-mode-select");
        if (modeSelect) modeSelect.value = agentCommandMode;
        if (modeBar) modeBar.classList.toggle("visible", Boolean(chat?.agentEnabled));
        document.body.classList.toggle("agent-mode", Boolean(chat?.agentEnabled));
        const title = document.getElementById("active-chat-title");
        if (title) title.classList.toggle("text-emerald-400", Boolean(chat?.agentEnabled));
        const canvasToggle = document.getElementById("canvas-toggle-btn");
        if (canvasToggle) {
            canvasToggle.style.removeProperty("display");
            canvasToggle.classList.toggle("visible", Boolean(chat?.canvasEnabled && !chat?.agentEnabled));
        }
        const input = document.getElementById("user-input");
        if (input) I18N.bind(input, "placeholder", chat?.agentEnabled ? "描述任务，或输入 / 使用命令" : "发送消息，或输入 / 使用命令");
        updateAttachMenuButtons();
        if (typeof updateTokenEstimate === 'function') updateTokenEstimate();
        if (chat?.agentEnabled) refreshAgentWorkspace(chat).then(() => {
            if (currentAgentChat() === chat && typeof updateTokenEstimate === 'function') updateTokenEstimate();
        }).catch(() => {});
        window.AIUIEnhancements?.changed();
    }

    const bindings = new WeakMap();
    window.pendingAgentBinding = chat => bindings.get(chat);
    function enterAgentMode() {
        const chat = currentAgentChat();
        if (!chat || window.preparingContext?.() || window.loadingCloudConversation?.()) return;
        if (bindings.has(chat)) return bindings.get(chat);
        const task = bindAgentMode(chat).finally(() => bindings.delete(chat));
        bindings.set(chat, task);
        return task;
    }

    async function bindAgentMode(chat) {
        if (!window.electronAPI?.isElectron) {
            showVoiceNotification(I18N.t("Agent 模式只支持 Electron 桌面端"), true, 3000);
            return;
        }
        if (isGenerating || isAgentTaskRunning()) {
            showVoiceNotification(I18N.t("请先停止当前回复，再进入 Agent 模式"), true, 3000);
            return;
        }
        if (chat.agentEnabled) {
            showVoiceNotification(I18N.t("当前会话已经是 Agent，会话模式不可退出"), true, 3000);
            return true;
        }
        if (chat.canvasEnabled) {
            showVoiceNotification(I18N.t("已启用 Canvas 的会话不能进入 Agent 模式"), true, 3500);
            return;
        }
        if (isImageMode) {
            showVoiceNotification(I18N.t("当前处于图像生成或编辑状态，不能进入 Agent 模式"), true, 3500);
            return;
        }
        try {
            const selection = await window.electronAPI.selectAgentWorkspace(chat.id);
            if (!selection || selection.canceled) return;
            if (!selection.path || selection.exists === false) throw new Error("工作区不可用");
            let binding = selection;
            if (selection.requiresConfirmation) {
                const trusted = await requestAgentWorkspaceTrust(selection);
                if (!trusted) return;
                if (!window.electronAPI?.confirmAgentWorkspace) throw new Error("当前版本不支持确认 Agent 工作区");
                binding = await window.electronAPI.confirmAgentWorkspace(chat.id, selection.path, selection.selectionId);
            }
            if (!binding.path || binding.exists === false) throw new Error("工作区不可用");
            if (currentAgentChat() !== chat || isGenerating || isImageMode || chat.canvasEnabled || window.loadingCloudConversation?.()) return false;
            chat.agentEnabled = true;
            chat.agentWorkspace = binding.path;
            chat.agentEnvironment = binding.environment || "";
            chat.agentSystemPrompt = systemPrompt || "";
            chat.agentSessionStartedAt = Date.now();
            chat.agentAutoCompactionPromptShown = false;
            chat.agentFixedPrompt = AgentProtocol.buildFixedAgentPrompt({
                systemPrompt: chat.agentSystemPrompt,
                environment: [
                    chat.agentEnvironment,
                    `Session started: ${AgentProtocol.formatCurrentTime(new Date(chat.agentSessionStartedAt))}`
                ].filter(Boolean).join("\n")
            });
            chat.agentWorkspaceAvailable = true;
            chat.updatedAt = Date.now();
            persistAgentChats();
            renderChatHistory();
            updateAgentUIForChat(chat);
            showVoiceNotification(I18N.t("已进入 Agent 模式，当前会话不可退出"), false, 3000);
            return true;
        } catch (error) {
            showVoiceNotification(I18N.t("Agent 工作区绑定失败：{}", (error.message)), true, 5000);
        }
    }

    const pendingWorkspaces = new WeakMap();
    function refreshAgentWorkspace(chat) {
        if (!chat) return Promise.resolve(false);
        if (!pendingWorkspaces.has(chat)) {
            const check = readAgentWorkspace(chat).finally(() => pendingWorkspaces.delete(chat));
            pendingWorkspaces.set(chat, check);
        }
        return pendingWorkspaces.get(chat);
    }

    async function readAgentWorkspace(chat) {
        if (!chat?.agentEnabled || !window.electronAPI?.getAgentWorkspace) return true;
        try {
            const binding = await window.electronAPI.getAgentWorkspace(chat.id);
            if (currentAgentChat() !== chat) return false;
            chat.agentWorkspaceAvailable = Boolean(binding?.exists);
            if (binding?.path) chat.agentWorkspace = binding.path;
            if (binding?.environment && chat.agentEnvironment !== binding.environment) {
                chat.agentEnvironment = binding.environment;
                delete chat.agentFixedPrompt;
            }
            setActiveChatTitle(chat);
            if (!binding?.exists) showVoiceNotification(I18N.t("Agent 工作区不可用，已禁止继续执行工具"), true, 5000);
            return Boolean(binding?.exists);
        } catch (error) {
            chat.agentWorkspaceAvailable = false;
            showVoiceNotification(I18N.t("Agent 工作区检查失败：{}", (error.message)), true, 5000);
            return false;
        }
    }

    function resolveAgentWorkspaceTrust(confirmed) {
        const modal = document.getElementById("agent-workspace-trust-modal");
        if (modal) closeAnimatedModal(modal, "visible");
        const resolver = agentWorkspaceTrustResolver;
        agentWorkspaceTrustResolver = null;
        if (resolver) resolver(Boolean(confirmed));
    }

    function requestAgentWorkspaceTrust(selection) {
        const modal = document.getElementById("agent-workspace-trust-modal");
        if (!modal) return Promise.resolve(false);
        if (agentWorkspaceTrustResolver) resolveAgentWorkspaceTrust(false);

        const workspacePath = String(selection?.path || "");
        const pathElement = document.getElementById("agent-workspace-trust-path");
        if (pathElement) {
            I18N.bind(pathElement, "textContent", "工作区：{}", (workspacePath));
            pathElement.title = workspacePath;
        }

        const fileList = document.getElementById("agent-workspace-trust-files");
        if (fileList) {
            fileList.replaceChildren();
            const item = document.createElement("li");
            I18N.bind(item, "textContent", "工作区中的文档可能包含影响 Agent 行为的指令，请仅信任你了解的目录。");
            fileList.appendChild(item);
        }

        openAnimatedModal(modal, "visible");
        return new Promise(resolve => {
            agentWorkspaceTrustResolver = resolve;
        });
    }

    function resolveAgentYoloWarning(confirmed) {
        const modal = document.getElementById("agent-yolo-warning-modal");
        if (modal) closeAnimatedModal(modal, "visible");
        const resolver = agentYoloResolver;
        agentYoloResolver = null;
        if (resolver) resolver(Boolean(confirmed));
    }

    function requestAgentYoloWarning() {
        const modal = document.getElementById("agent-yolo-warning-modal");
        if (!modal) return Promise.resolve(false);
        openAnimatedModal(modal, "visible");
        return new Promise(resolve => {
            agentYoloResolver = resolve;
        });
    }

    async function onAgentCommandModeChange(value) {
        const select = document.getElementById("agent-command-mode-select");
        if (value === "yolo") {
            if (agentCommandMode !== "yolo" && await requestAgentYoloWarning()) agentCommandMode = "yolo";
        } else {
            agentCommandMode = value === "ask" ? "ask" : "safe";
        }
        localStorage.setItem("agent_command_mode", agentCommandMode);
        if (select) select.value = agentCommandMode;
        window.AIUIEnhancements?.changed();
    }

    function resolveAgentCommandApproval(decision) {
        const resolver = agentApprovalResolver;
        const row = agentApprovalRow;
        if (!resolver) return;
        agentApprovalResolver = null;
        void dismissAgentCard(row).then(() => {
            agentApprovalRow = null;
            resolver(decision);
        });
    }

    function requestAgentCommandApproval(command, message, alwaysAsk) {
        const title = "允许 Agent 运行这条命令吗？";
        const reason = alwaysAsk ? "当前模式要求逐条审批命令。" : "此命令不在允许列表中。";
        window.AIUIEnhancements?.notifyQuestion(title);
        const wrapper = document.getElementById("messages-wrapper");
        if (!wrapper) return Promise.resolve("reject");
        const row = document.createElement("div");
        row.className = "chat-row agent-command-approval-row";
        row.dataset.agentToolId = String(message.toolId);
        const allowAlways = alwaysAsk ? "" : `<button type="button" data-decision="always" data-i18n="始终允许">${I18N.escape(I18N.t("始终允许"))}</button>`;
        row.innerHTML = `
            <section class="detail-surface agent-interaction-card agent-command-approval-tool" tabindex="-1">
                <h4 class="agent-card-heading"></h4>
                <div class="agent-command-body">
                    <p class="agent-command-description"></p>
                    <p class="agent-command-reason"></p>
                    <pre class="agent-command-code"><code></code></pre>
                </div>
                <div class="agent-card-actions agent-command-actions">
                    <button type="button" data-decision="reject" data-i18n="拒绝">${I18N.escape(I18N.t("拒绝"))}</button>
                    ${allowAlways}
                    <button type="button" class="agent-card-primary" data-decision="allow" data-i18n="允许一次">${I18N.escape(I18N.t("允许一次"))}</button>
                </div>
            </section>`;
        const card = row.firstElementChild;
        const heading = card.querySelector(".agent-card-heading");
        heading.id = `agent-approval-${message.toolId}`;
        heading.textContent = title;
        card.setAttribute("aria-labelledby", heading.id);
        const description = toolArguments(message).description;
        card.querySelector(".agent-command-description").textContent = typeof description === "string" ? description.trim() : "";
        card.querySelector(".agent-command-reason").textContent = reason;
        const commandEl = card.querySelector("code");
        commandEl.textContent = command;
        const highlight = window.hljs;
        if (highlight) {
            const languages = ["powershell", "bash"].filter(language => highlight.getLanguage(language));
            commandEl.innerHTML = highlight.highlightAuto(command, languages).value;
        }
        for (const button of card.querySelectorAll("[data-decision]")) {
            button.onclick = () => {
                if (agentApprovalRow === row) resolveAgentCommandApproval(button.dataset.decision);
            };
        }
        bindAgentCardSubmitShortcut(card, card.querySelector('[data-decision="allow"]'));
        agentApprovalRow = row;
        const block = liveToolBlocks.get(message);
        if (block?.isConnected) block.after(row);
        else wrapper.appendChild(row);
        placeAgentTaskFooter();
        fadeInAgentCard(row);
        revealAgentCard(card, card);
        return new Promise(resolve => {
            agentApprovalResolver = resolve;
        });
    }

    function bindAgentCardSubmitShortcut(card, button) {
        const modifier = /Mac/i.test(navigator.platform) ? "Meta" : "Control";
        button.setAttribute("aria-keyshortcuts", `${modifier}+Enter`);
        const hint = document.createElement("kbd");
        hint.setAttribute("aria-hidden", "true");
        hint.textContent = modifier === "Meta" ? "⌘ ↵" : "Ctrl ↵";
        button.append(hint);
        card.addEventListener("keydown", event => {
            if (event.defaultPrevented || event.isComposing || event.repeat || event.key !== "Enter" ||
                (modifier === "Meta" ? !event.metaKey : !event.ctrlKey) || event.altKey || event.shiftKey) return;
            event.preventDefault();
            button.click();
        });
    }

    function revealAgentCard(card, focusTarget) {
        if (window.chatScroll?.following === false) return;
        focusTarget?.focus({ preventScroll: true });
        const wrapper = document.getElementById("messages-wrapper");
        card.scrollIntoView({ block: card.offsetHeight > wrapper.clientHeight ? "start" : "nearest", behavior: "instant" });
    }

    function agentCardMotionEnabled(row) {
        return typeof row.animate === "function" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    }

    function fadeInAgentCard(row) {
        if (agentCardMotionEnabled(row)) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    }

    async function dismissAgentCard(row, replacement) {
        row.inert = true;
        if (row.isConnected && agentCardMotionEnabled(row)) {
            await row.animate([{ opacity: getComputedStyle(row).opacity }, { opacity: 0 }], {
                duration: 160, easing: "ease-in", fill: "forwards"
            }).finished.catch(() => {});
        }
        if (replacement && row.isConnected) {
            row.replaceWith(replacement);
            fadeInAgentCard(replacement);
        } else row.remove();
    }

    function bindAgentWorkingTime(element, milliseconds) {
        const seconds = Math.max(0, Math.floor(Number(milliseconds || 0) / 1000));
        if (seconds >= 60) I18N.bind(element, "textContent", "用时 {} 分 {} 秒", Math.floor(seconds / 60), seconds % 60);
        else I18N.bind(element, "textContent", "用时 {} 秒", seconds);
    }

    function currentAgentTaskDuration() {
        return agentTaskStartedAt ? Date.now() - agentTaskStartedAt : 0;
    }

    function updateAgentTaskTimer() {
        const elapsed = agentTaskFooter?.querySelector(".response-worked-duration");
        if (!elapsed) return;
        bindAgentWorkingTime(elapsed, currentAgentTaskDuration());
    }

    function placeAgentTaskFooter() {
        const wrapper = document.getElementById("messages-wrapper");
        if (!wrapper) return;
        const pending = getQueuedAgentMessages(activeChatId);
        for (const [entry, row] of queuedMessageRows) {
            if (pending.includes(entry)) continue;
            row.remove();
            queuedMessageRows.delete(entry);
        }
        const footer = String(agentTaskChatId) === String(activeChatId) ? agentTaskFooter : null;
        if (footer && wrapper.lastElementChild !== footer) wrapper.append(footer);
        let next = footer;
        for (const entry of pending.slice().reverse()) {
            let row = queuedMessageRows.get(entry);
            if (!row?.isConnected) {
                row = appendMessageToUI("user", entry.content ?? entry, null, false, "", entry.attachments || [], [], "", { container: wrapper });
                queuedMessageRows.set(entry, row);
            }
            if (row.nextElementSibling !== next) wrapper.insertBefore(row, next);
            next = row;
        }
    }

    function createAgentTaskFooter() {
        const row = document.createElement("div");
        row.className = "chat-row agent-task-duration-row";
        row.innerHTML = '<div class="message-footer flex items-center gap-2"><span class="response-worked-duration"></span></div>';
        return row;
    }

    function appendAgentTaskDuration(container, durationMs, time = null) {
        const row = createAgentTaskFooter();
        bindAgentWorkingTime(row.querySelector(".response-worked-duration"), durationMs);
        if (time) row.querySelector(".message-footer").append(time);
        container.append(row);
    }

    function startAgentTaskTimer() {
        if (agentTaskTimer) clearInterval(agentTaskTimer);
        agentTaskStartedAt = Date.now();
        agentTaskFooter = createAgentTaskFooter();
        updateAgentTaskTimer();
        placeAgentTaskFooter();
        agentTaskTimer = setInterval(updateAgentTaskTimer, 1000);
    }

    function finishAgentTaskTimer(chat, targetMessage = null) {
        const durationMs = currentAgentTaskDuration();
        if (agentTaskTimer) clearInterval(agentTaskTimer);
        updateAgentTaskTimer();
        agentTaskTimer = null;
        agentTaskStartedAt = 0;
        const persistedTarget = targetMessage || chat?.messages.findLast(message => !message.hidden);
        if (persistedTarget && persistedTarget.role !== "user") persistedTarget.taskDurationMs = durationMs;
        agentTaskFooter = null;
        return durationMs;
    }

    function appendAgentThinkingRow(options = {}) {
        const wrapper = options.container || document.getElementById("messages-wrapper");
        const row = document.createElement("div");
        row.className = "chat-row agent-tool-row-wrapper agent-thinking-row";
        const running = options.running !== false;
        const grouped = options.grouped || running && options.activate !== false || Boolean(options.container?.closest?.(".agent-round-detail"));
        row.innerHTML = `<div class="agent-tool-row${running ? " running" : ""}"><div class="agent-tool-summary"><i data-lucide="bot"></i><span class="agent-tool-summary-text"></span><i class="agent-tool-toggle" data-lucide="chevron-down"></i></div><div class="agent-tool-preview"><div class="agent-tool-preview-content"><div class="thinking-text"></div></div></div></div>`;
        const toolRow = row.querySelector(".agent-tool-row");
        const summary = row.querySelector(".agent-tool-summary");
        const label = row.querySelector(".agent-tool-summary-text");
        I18N.bind(label, "textContent", "正在思考");
        const thinkingText = row.querySelector(".thinking-text");
        row.thinkingStartedAt = Number(options.startedAt || Date.now());
        row.gatewayThinkingId = options.gatewayThinkingId || `${agentTaskChatId || activeChatId}:thinking:${row.thinkingStartedAt}:${agentThinkingSequence += 1}`;
        row.reasoningText = "";
        if (running && options.activate !== false) agentLiveThinkingRow = row;
        row.updateReasoning = reasoning => {
            const hasReasoning = Boolean(String(reasoning || ""));
            row.reasoningText = String(reasoning || "");
            renderThinkingText(thinkingText, reasoning);
            toolRow.classList.toggle("has-preview", hasReasoning);
            summary.classList.toggle("clickable", hasReasoning);
            summary.tabIndex = hasReasoning ? 0 : -1;
            summary.setAttribute("role", hasReasoning ? "button" : "presentation");
            const toggle = summary.querySelector(".agent-tool-toggle");
            if (toggle) toggle.style.display = hasReasoning ? "block" : "none";
            if (hasReasoning && !row.dataset.detailInitialized) {
                toolRow.classList.toggle("collapsed", grouped || getAgentDetailDefaultBehavior() === "collapsed");
                row.dataset.detailInitialized = "true";
            }
            summary.setAttribute("aria-expanded", String(hasReasoning && !toolRow.classList.contains("collapsed")));
            const detail = row.parentElement?.closest(".agent-round-detail");
            if (running && row.isConnected && detail && !detail.inert && !toolRow.classList.contains("collapsed")) {
                scrollChatToBottom();
            }
        };
        row.finishThinking = durationMs => {
            if (agentLiveThinkingRow === row) agentLiveThinkingRow = null;
            if (!row.reasoningText) {
                row.remove();
                return false;
            }
            const seconds = Math.max(0, Math.round(Number(durationMs || 0) / 1000));
            toolRow.classList.remove("running");
            if (durationMs > 0) I18N.bind(label, "textContent", "已思考 {} 秒", seconds);
            else I18N.bind(label, "textContent", "已思考");
            return true;
        };
        const toggleReasoning = () => {
            if (!toolRow.classList.contains("has-preview")) return;
            const collapsed = toolRow.classList.toggle("collapsed");
            summary.setAttribute("aria-expanded", String(!collapsed));
            lucide.createIcons();
        };
        summary.onclick = toggleReasoning;
        summary.onkeydown = event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleReasoning();
            }
        };
        if (running && options.activate !== false) {
            const message = { agentThinking: true, status: "running", gatewayThinkingId: row.gatewayThinkingId };
            const block = appendLiveAgentActivity(message, row);
            const finishThinking = row.finishThinking;
            row.finishThinking = durationMs => {
                const hasReasoning = finishThinking(durationMs);
                message.status = "done";
                message.reasoning = row.reasoningText;
                if (!hasReasoning) {
                    block._agentRoundMessages.splice(block._agentRoundMessages.indexOf(message), 1);
                }
                refreshAgentRoundSummary(block);
                return hasReasoning;
            };
        } else {
            wrapper.appendChild(row);
        }
        if (options.reasoning) row.updateReasoning(options.reasoning);
        if (!running) row.finishThinking(options.durationMs);
        lucide.createIcons();
        return row;
    }

    function appendAgentThinkingMessageToUI(message, options = {}) {
        if (!message?.reasoning) return null;
        return appendAgentThinkingRow({ running: false, activate: false, reasoning: message.reasoning, durationMs: message.thinkingDurationMs, gatewayThinkingId: message.gatewayThinkingId, container: options.container });
    }

    function appendAgentEndpointFallbackRow(info) {
        const wrapper = document.getElementById("messages-wrapper");
        if (!wrapper) return null;
        const row = document.createElement("div");
        row.className = "chat-row agent-tool-row-wrapper agent-endpoint-fallback-row";
        row.innerHTML = `<div class="agent-tool-row warning running"><div class="agent-tool-summary"><i data-lucide="route"></i><span class="agent-tool-summary-text"></span></div></div>`;
        I18N.bind(row.querySelector(".agent-tool-summary-text"), "textContent", "{}，正在转接至 {}", (info.reason || `接口返回 ${info.status}`), (info.to));
        wrapper.appendChild(row);
        lucide.createIcons();
        placeAgentTaskFooter();
        scrollChatToBottom();
        return row;
    }

    function completeAgentEndpointFallbackRow(row, endpoint) {
        if (!row) return;
        row.querySelector(".agent-tool-row")?.classList.remove("running");
        const summary = row.querySelector(".agent-tool-summary-text");
        if (summary) I18N.bind(summary, "textContent", "已转接至 {}", (endpoint));
    }

    function toolArguments(message) {
        return message?.arguments && typeof message.arguments === "object" ? message.arguments : {};
    }

    function getAgentShellTimeoutMs() {
        const value = Number(localStorage.getItem("agent_shell_timeout_seconds"));
        const seconds = Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 5), 3600) : DEFAULT_AGENT_SHELL_TIMEOUT_SECONDS;
        return seconds * 1000;
    }

    function getAgentSearchEngine() {
        return localStorage.getItem("agent_search_engine") === "duckduckgo" ? "duckduckgo" : "bing";
    }

    function getAgentMessageInsertion() {
        return localStorage.getItem("agent_message_insertion") === "interrupt" ? "interrupt" : "queue";
    }

    async function compactAgentContextIfNeeded(chat, model, messages, signal, latestExchangeStart) {
        if (!window.estimateContextAccurately) return false;
        const contextWindow = getContextInputLimit(model);
        const tokenLimit = contextWindow * AGENT_COMPACTION_THRESHOLD;
        try {
            const { usedTokens } = await window.estimateContextAccurately(
                buildContextRequestMessages(messages, model), { model, contextWindow, agent: true, officialCountThreshold: tokenLimit * 0.8 });
            if (signal.aborted || usedTokens <= tokenLimit) return false;
            const turns = getCompleteConversationTurns(chat);
            let indexes = getSettledAgentSteps(chat, latestExchangeStart);
            if (!indexes.length && !turns.length) indexes = getSettledAgentSteps(chat);
            if (indexes.length) turns.push({ indexes });
            return await compactConversationTurns(chat, turns, { includeSummaries: true, signal });
        } catch (error) {
            if (!signal.aborted) appendLog("warn", I18N.t("Agent 上下文检查失败：{}", (error.message)));
            return false;
        }
    }

    function splitAgentDisplayLines(content) {
        const text = String(content || "");
        if (!text) return [];
        const lines = text.split(/\r\n|\n|\r/);
        if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
        return lines;
    }

    function getAgentPreviewLines(message) {
        if (!message?.result || message.status === "running") return [];
        if (window.AgentActivity.WRITE_TOOLS.has(message.toolName)) {
            const diff = message.displayDiff || message.result.displayDiff;
            return Array.isArray(diff?.lines) ? diff.lines : [];
        }
        if (message.toolName === "read_file_range" && message.result.success) {
            return splitAgentDisplayLines(message.result.content).map(text => ({ type: "output", text }));
        }
        if (message.toolName === "load_skill" && message.result.success) {
            return splitAgentDisplayLines(message.content).map(text => ({ type: "output", text }));
        }
        if (message.toolName === "read_pdf" && Array.isArray(message.result.pages)) {
            return message.result.pages.flatMap(({ page, text, truncated }) => [
                { type: "output", text: `Page ${page} of ${message.result.totalPages}` },
                { type: "output", text: text || "(No extractable text)" },
                ...(truncated ? [{ type: "omitted", text: "(Text truncated)" }] : [])
            ]);
        }
        if (message.toolName === "view_document_page" && message.result.success) {
            const { page, pageKind, totalPages, width, height } = message.result;
            return [
                { type: "output", text: `${I18N.t({ slide: "幻灯片", sheet: "打印页", frame: "图像帧" }[pageKind] || "页面")} ${page} / ${totalPages}` },
                { type: "output", text: `${width} × ${height} px` }
            ];
        }
        if (message.toolName === "list_dir" && message.result?.success) {
            const entries = Array.isArray(message.result.entries) ? message.result.entries : [];
            const lines = entries.map(entry => ({
                type: entry.type === "directory" ? "error" : "output",
                text: `${entry.type === "directory" ? "[DIR] " : "[FILE]"}${entry.path || entry.name}${entry.type === "file" && entry.size ? ` (${entry.size} bytes)` : ""}`
            }));
            if (message.result.hasMore) lines.push({ type: "output", text: I18N.t("……还有 {} 项", (message.result.totalCount - (message.result.offset + entries.length))) });
            return lines;
        }
        if (message.toolName === "grep_files" && message.result?.success) {
            const matches = Array.isArray(message.result.matches) ? message.result.matches : [];
            const lines = matches.map(match => ({
                type: "output",
                text: `${match.path}:${match.line}: ${String(match.content || "").slice(0, 200)}`
            }));
            if (message.result.truncated) lines.push({ type: "output", text: I18N.t("……结果已截断") });
            return lines;
        }
        if (message.toolName === "view_image" && message.result?.success) {
            const r = message.result;
            return [
                { type: "output", text: I18N.t("路径: {}", (r.path || "")) },
                { type: "output", text: I18N.t("类型: {}", (r.mimeType || "")) },
                { type: "output", text: I18N.t("大小: {}", (r.fileSize ? `${(r.fileSize / 1024).toFixed(1)} KB` : "unknown")) },
                ...(r.note ? [{ type: "error", text: r.note }] : [])
            ];
        }
        if (message.toolName === "update_plan" && message.result?.success) {
            const steps = Array.isArray(message.result.plan) ? message.result.plan : [];
            const lines = [];
            if (message.result.explanation) lines.push({ type: "output", text: message.result.explanation });
            steps.forEach((step, index) => {
                const marker = step.status === "completed" ? "[x]" : step.status === "in_progress" ? "[>]" : "[ ]";
                lines.push({ type: step.status === "in_progress" ? "error" : "output", text: `${marker} ${index + 1}. ${step.step}` });
            });
            return lines;
        }
        if (message.toolName === "glob_files" && message.result?.success) {
            const items = Array.isArray(message.result.matches) ? message.result.matches : [];
            const lines = items.map(item => ({
                type: "output",
                text: `${item.path}${item.size ? ` (${item.size} bytes)` : ""}`
            }));
            if (message.result.truncated) lines.push({ type: "output", text: I18N.t("……结果已截断") });
            return lines;
        }
        if (message.toolName === "web_search" && message.result?.success) {
            const items = Array.isArray(message.result.results) ? message.result.results : [];
            return items.map(item => ({
                type: "output",
                text: `${item.title}\n${item.url}${item.snippet ? `\n${item.snippet}` : ""}`
            }));
        }
        if (message.toolName === "browse_web" && message.result?.success) {
            return splitAgentDisplayLines(message.result.text).map(text => ({ type: "output", text }));
        }
        if (message.toolName === "list_processes" && message.result?.success) {
            const items = Array.isArray(message.result.processes) ? message.result.processes : [];
            return items.map(item => ({
                type: item.running ? "error" : "output",
                text: `${item.processId} ${item.running ? "[running]" : `[exit ${item.exitCode ?? "?"}]`} ${item.command}`
            }));
        }
        if ((message.toolName === "delete_path" || message.toolName === "move_path" || message.toolName === "copy_path") && message.result && !message.result.success) {
            return message.result.hint ? [{ type: "error", text: message.result.hint }] : [];
        }
        return [];
    }

    function toggleAgentToolPreview(row) {
        const toolRow = row?.querySelector(".agent-tool-row");
        const summary = row?.querySelector(".agent-tool-summary");
        if (!toolRow?.classList.contains("has-preview")) return;
        const collapsed = toolRow.classList.toggle("collapsed");
        summary?.setAttribute("aria-expanded", String(!collapsed));
        lucide.createIcons();
    }

    function appendAgentFullOutput(toolRow, container, fullWasOpen, title, buildOutput) {
        const full = document.createElement("details");
        full.className = "agent-full-output";
        const label = document.createElement("summary");
        full.append(label);
        function updateFullOutput() {
            toolRow.classList.toggle("show-full-output", full.open);
            label.textContent = full.open ? "Show preview" : title;
            if (full.open && full.children.length === 1) full.append(buildOutput());
        }
        full.addEventListener("toggle", updateFullOutput);
        full.open = Boolean(fullWasOpen);
        container.append(full);
        updateFullOutput();
    }

    function renderAgentShellOutput(toolRow, container, result, fullWasOpen) {
        const stdout = String(result.stdout || "");
        const stderr = String(result.stderr || "");
        if (!stdout && !stderr) return false;

        // Keep CRLF and surrogate pairs together when a page ends through one.
        const boundary = (text, index) => {
            if (index <= 0 || index >= text.length) return Math.max(index, 0);
            const code = text.charCodeAt(index);
            return (code >= 0xDC00 && code <= 0xDFFF) || (code === 10 && text.charCodeAt(index - 1) === 13)
                ? index + 1 : index;
        };
        const pageItems = page => {
            const start = page * SHELL_OUTPUT_PAGE_SIZE;
            const end = start + SHELL_OUTPUT_PAGE_SIZE;
            return [
                { type: "output", text: stdout.slice(boundary(stdout, start), boundary(stdout, end)) },
                { type: "error", text: stderr.slice(boundary(stderr, start - stdout.length), boundary(stderr, end - stdout.length)) }
            ].filter(item => item.text);
        };
        const makeOutput = items => {
            const output = document.createElement("div");
            output.className = "agent-preview-output agent-shell-output";
            output.translate = false;
            let previous;
            for (const { type, text } of items) {
                if (previous && previous.classList.contains(type)) {
                    previous.textContent += "\n" + text;
                } else {
                    previous = document.createElement("div");
                    previous.className = `agent-tool-preview-line ${type}`;
                    previous.textContent = text;
                    output.append(previous);
                }
            }
            return output;
        };
        const firstPage = pageItems(0);
        let pageCount = Math.ceil((stdout.length + stderr.length) / SHELL_OUTPUT_PAGE_SIZE);
        if (pageCount > 1 && !pageItems(pageCount - 1).length) pageCount--;
        container.append(makeOutput(firstPage));
        if (pageCount === 1) return true;

        appendAgentFullOutput(toolRow, container, fullWasOpen, "Show all output", () => {
            const body = document.createElement("div");
            const navigation = document.createElement("div");
            navigation.className = "agent-shell-output-pages";
            const previous = document.createElement("button");
            const next = document.createElement("button");
            for (const button of [previous, next]) button.type = "button";
            I18N.bind(previous, "textContent", "上一页");
            I18N.bind(next, "textContent", "下一页");
            const label = document.createElement("span");
            label.setAttribute("aria-live", "polite");
            navigation.append(previous, label, next);
            let output = document.createElement("div");
            body.append(output, navigation);
            let page = 0;
            function showPage() {
                const updated = makeOutput(pageItems(page));
                output.replaceWith(updated);
                output = updated;
                label.textContent = `${page + 1} / ${pageCount}`;
                previous.disabled = page === 0;
                next.disabled = page === pageCount - 1;
            }
            previous.addEventListener("click", () => { page--; showPage(); });
            next.addEventListener("click", () => { page++; showPage(); });
            showPage();
            return body;
        });
        return true;
    }

    function renderAgentArtifact(preview, message) {
        const artifact = message.result;
        const chat = currentAgentChat();
        if (message.toolName !== "deliver_file" || message.status !== "done" ||
            !artifact?.success || !artifact.path || !artifact.reference ||
            !chat?.agentEnabled || typeof window.electronAPI?.revealAgentArtifact !== "function") return false;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "agent-artifact-reveal";
        I18N.bind(button, "textContent", "在文件夹中显示");
        button.title = artifact.path;
        button.addEventListener("click", async event => {
            if (!event.isTrusted) return;
            try {
                const result = await window.electronAPI.revealAgentArtifact(chat.id, {
                    path: artifact.path,
                    reference: artifact.reference
                });
                if (!result?.success) showVoiceNotification(I18N.t("无法显示文件，请检查该文件是否仍在此工作区。"), true);
            } catch (_) {
                showVoiceNotification(I18N.t("无法在文件夹中显示文件。"), true);
            }
        });
        preview.append(button);
        return true;
    }

    function renderAgentToolPreview(row, message) {
        const toolRow = row?.querySelector(".agent-tool-row");
        const summary = row?.querySelector(".agent-tool-summary");
        const previewContent = row?.querySelector(".agent-tool-preview-content");
        if (!toolRow || !summary || !previewContent) return;
        const lines = getAgentPreviewLines(message);
        const hadPreview = toolRow.classList.contains("has-preview");
        const wasCollapsed = toolRow.classList.contains("collapsed");
        const fullWasOpen = previewContent.querySelector(".agent-full-output")?.open;
        previewContent.replaceChildren();
        toolRow.classList.remove("show-full-output");
        const command = ["run_shell", "start_process"].includes(message.toolName) && toolArguments(message).command;
        if (command) {
            const commandText = document.createElement("div");
            commandText.className = "agent-command-preview";
            commandText.translate = false;
            commandText.textContent = "$ " + command;
            previewContent.append(commandText);
        }
        const imageResult = AgentProtocol.IMAGE_RESULT_TOOLS.has(message.toolName) && getImageToolResult(message);
        const image = imageResult?.success && imageResult.dataUrl;
        if (image) {
            const img = document.createElement("img");
            img.className = "agent-tool-preview-image";
            img.src = image;
            img.alt = imageResult.path || "image";
            previewContent.append(img);
        }
        function makeOutput(items) {
            const output = document.createElement("div");
            output.className = "agent-preview-output";
            output.translate = false;
            for (const line of items) {
                const element = document.createElement("div");
                element.className = `agent-tool-preview-line ${line.type || "output"}`;
                element.textContent = line.text ?? "";
                output.append(element);
            }
            return output;
        }
        if (lines.length) previewContent.append(makeOutput(lines));
        const shellOutput = SHELL_OUTPUT_TOOLS.has(message.toolName) && message.result && message.status !== "running" &&
            renderAgentShellOutput(toolRow, previewContent, message.result, fullWasOpen);
        const artifact = renderAgentArtifact(previewContent, message);
        const detail = formatAgentToolDetail(message);
        if (detail || (message.toolName === "run_shell" && message.status === "running")) {
            const info = document.createElement("div");
            info.className = "agent-preview-meta";
            if (message.toolName === "run_shell") info._agentShellMessage = message;
            info.textContent = detail;
            info.hidden = !detail;
            previewContent.append(info);
        }
        const canToggle = Boolean(command || image || detail || lines.length || shellOutput || artifact);
        toolRow.classList.toggle("has-preview", canToggle);
        const shouldCollapse = canToggle && (hadPreview ? wasCollapsed :
            Boolean(row.closest(".agent-round-detail")) || getAgentDetailDefaultBehavior() === "collapsed");
        toolRow.classList.toggle("collapsed", shouldCollapse);
        summary.classList.toggle("clickable", canToggle);
        summary.tabIndex = canToggle ? 0 : -1;
        summary.setAttribute("role", canToggle ? "button" : "presentation");
        summary.setAttribute("aria-expanded", String(canToggle && !shouldCollapse));
        I18N.bind(summary, "title", canToggle ? "显示或隐藏工具详情" : "");
        const toggle = summary.querySelector(".agent-tool-toggle");
        if (toggle) toggle.style.display = canToggle ? "block" : "none";
        summary.onclick = canToggle ? () => toggleAgentToolPreview(row) : null;
        summary.onkeydown = canToggle ? event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleAgentToolPreview(row);
            }
        } : null;
    }

    function agentToolFailed(message) {
        return message.status === "error" || message.result?.success === false || message.result?.timedOut ||
            (message.toolName === "run_shell" && Number.isInteger(message.result?.exitCode) && message.result.exitCode !== 0);
    }

    function agentToolStopped(message) {
        return message.status === "interrupted" || message.importedInterrupted || message.result?.cancelled;
    }

    function describeAgentTool(message) {
        const args = toolArguments(message);
        const result = message.result || {};
        const path = result.path || args.path;
        const command = String(args.command || "").trim().split(/\r?\n/)[0];
        const description = typeof args.description === "string" ? args.description.trim() : "";
        const start = result.actualStartLine ?? args.start_line;
        const end = result.actualEndLine ?? args.end_line;
        const range = start && end ? ` (${start}–${end})` : "";
        switch (message.toolName || message.name) {
            case "run_shell": return description ? ["", "", description] : ["正在运行命令", command ? "运行了命令" : "运行了一条命令", command];
            case "start_process": return description ? ["", "", description] : ["正在启动进程", "已启动进程", command];
            case "read_file_range": return ["正在读取文件", "读取了", path, range];
            case "read_pdf": return ["正在读取 PDF", "读取了 PDF", path];
            case "view_document_page": return ["正在查看文档页面", "查看了文档页面", path];
            case "load_skill": return ["正在加载技能", "已加载技能", args.name];
            case "write_file": return [result.created === true ? "正在创建文件" : result.created === false ? "正在编辑文件" : "正在写入文件", result.created ? "创建了" : "写入了", path];
            case "edit_file":
            case "multi_edit_file":
            case "_claude_insert_text": return ["正在编辑文件", "编辑了", path];
            case "_codex_apply_patch": return ["正在应用补丁", "应用了补丁",
                Array.isArray(result.operations) ? result.operations.map(item => item?.path).filter(Boolean).join(", ") :
                    String(args.input || args.patch || args.diff || "").match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/m)?.[1]];
            case "_claude_undo_edit": return ["正在撤销编辑", "撤销了编辑", path];
            case "list_dir": return ["正在列出目录", "列出了", path || args.dir_path || "."];
            case "glob_files": return ["正在查找文件", "匹配了", args.pattern];
            case "grep_files": return ["正在搜索文件", "搜索了", args.pattern];
            case "view_image": return ["正在查看图片", "查看了", path];
            case "computer_use": return ["操控电脑", "操控电脑", args.action];
            case "deliver_file": return ["正在准备交付文件", "已准备交付文件", path];
            case "delete_path": return ["正在删除路径", "删除了", path];
            case "move_path": return ["正在移动路径", "移动了", args.from && `${args.from} → ${args.to || "?"}`];
            case "copy_path": return ["正在复制路径", "复制了", args.from && `${args.from} → ${args.to || "?"}`];
            case "web_search": return ["正在搜索网页", "搜索了网页", args.query];
            case "browse_web": return ["正在浏览网页", "打开了", result.url || args.url];
            case "read_process_output": return ["正在读取进程输出", "读取了进程输出", args.process_id];
            case "wait": return ["正在等待", "等待了", typeof args.seconds === "number" ? I18N.t("{} 秒", args.seconds) : ""];
            case "stop_process": return ["正在停止进程", "已停止进程", args.process_id];
            case "list_processes": return ["正在列出进程", "列出了进程"];
            case "update_plan": return ["正在更新计划", "更新了计划", args.plan?.find?.(item => item?.status === "in_progress")?.step];
            case "ask_user_question": return ["正在等待你的回答", "提出了问题", args.questions?.[0]?.question];
            default: return ["正在运行工具", "调用了", message.toolName || message.name];
        }
    }

    function formatAgentToolDetail(message) {
        const result = message.result || {};
        if (result.error) return String(result.error).slice(0, 500);
        if (message.toolName === "run_shell") {
            const progress = agentShellProgressByExecution.get(message.executionId) || {};
            const ms = progress.elapsedMs ?? result.durationMs;
            const bytes = Number(progress.stdoutBytes ?? result.stdoutBytes ?? 0) + Number(progress.stderrBytes ?? result.stderrBytes ?? 0);
            return [Number.isFinite(ms) ? `${Math.round(ms)} ms` : "", bytes ? I18N.t("{} 字节", bytes) : "",
                Number.isInteger(result.exitCode) ? I18N.t("退出码 {}", result.exitCode) : "",
                result.timedOut ? I18N.t("已超时") : ""].filter(Boolean).join(" · ");
        }
        if (message.toolName === "ask_user_question" && result.answers) return Object.values(result.answers).join("\n");
        if (message.toolName === "start_process" && result.processId) return result.processId;
        return result.note || "";
    }

    function writeDiffCounts(node, { added, removed }, rolling = false) {
        for (const [kind, value, sign] of [["add", added, "+"], ["remove", removed, "−"]]) {
            const metric = node.querySelector(".agent-diff-" + kind);
            const text = value ? sign + value : "";
            if (rolling && window.AIUIEnhancements?.updateRollingMetric) {
                window.AIUIEnhancements.updateRollingMetric(metric, text);
                metric.hidden = !value;
            } else {
                delete metric.dataset.value;
                metric.hidden = false;
                metric.textContent = text;
            }
        }
    }

    function agentDiffCounts(message) {
        const diff = message.displayDiff || message.result?.displayDiff;
        const lines = Array.isArray(diff?.lines) ? diff.lines : [];
        return window.AgentActivity.normalize({
            added: diff?.addedLines ?? lines.filter(line => line?.type === "add").length,
            removed: diff?.removedLines ?? lines.filter(line => line?.type === "delete").length
        });
    }

    function setAgentToolRow(row, message) {
        const [action, done, subject, suffix] = describeAgentTool(message);
        const running = message.status === "running";
        const queued = running && liveToolBlocks.has(message) && !activeToolMessages.has(message);
        const stopped = agentToolStopped(message);
        const failed = !stopped && agentToolFailed(message);
        const toolRow = row.querySelector(".agent-tool-row");
        toolRow.classList.toggle("running", running && !queued);
        toolRow.classList.toggle("failed", Boolean(failed));
        const title = row.querySelector(".agent-tool-summary-text");
        I18N.bind(title.querySelector(".agent-step-action"), "textContent", running ? action : done);
        const subjectLabel = title.querySelector(".agent-step-subject");
        if ((message.toolName || message.name) === "wait" && subject) {
            const seconds = toolArguments(message).seconds;
            I18N.bind(subjectLabel, "textContent", "{} 秒", seconds);
            I18N.bind(title, "title", "{} 秒", seconds);
        } else {
            subjectLabel.textContent = subject || "";
            title.title = [subject, suffix].filter(Boolean).join("");
        }
        title.querySelector(".agent-step-extra").textContent = suffix || "";
        I18N.bind(row.querySelector(".agent-step-status"), "textContent", queued ? "排队中" : stopped ? "已停止" : failed ? "失败" : "");
        writeDiffCounts(row, agentDiffCounts(message), message.streaming);
        renderAgentToolPreview(row, message);
        lucide.createIcons();
    }

    function appendAgentToolMessageToUI(message, options = {}) {
        const wrapper = options.container || document.getElementById("messages-wrapper");
        if (!wrapper || !message) return null;
        const row = document.createElement("div");
        row.className = options.inline ? "agent-tool-row-wrapper agent-tool-inline" : "chat-row agent-tool-row-wrapper";
        row.dataset.agentToolId = message.toolId || "";
        row.innerHTML = `<div class="agent-tool-row"><div class="agent-tool-summary"><i data-lucide="${TOOL_ICONS[message.toolName] || "wrench"}"></i><span class="agent-tool-summary-text"><span class="agent-step-action"></span> <span class="agent-step-subject"></span><span class="agent-step-extra"></span></span><span class="agent-step-status"></span><span class="agent-diff-add"></span><span class="agent-diff-remove"></span><i class="agent-tool-toggle" data-lucide="chevron-down"></i></div><div class="agent-tool-preview"><div class="agent-tool-preview-content"></div></div></div>`;
        wrapper.insertBefore(row, options.before?.parentNode === wrapper ? options.before : null);
        setAgentToolRow(row, message);
        return row;
    }

    function summarizeAgentRound(messages) {
        let commands = 0, files = 0, created = 0, edits = 0, web = 0, searches = 0, thinking = 0, tools = 0;
        let failed = 0, stopped = 0, added = 0, removed = 0;
        for (const message of messages) {
            if (message.agentThinking) { thinking += 1; continue; }
            if (message.status === "running" || agentToolStopped(message)) {
                stopped += 1;
                continue;
            }
            if (agentToolFailed(message)) { failed += 1; continue; }
            const name = message.toolName || message.name;
            if (window.AgentActivity.COMMAND_TOOLS.has(name)) commands += 1;
            else if (name === "read_file_range") files += 1;
            else if (window.AgentActivity.READ_TOOLS.has(name)) searches += 1;
            else if (window.AgentActivity.WEB_TOOLS.has(name)) web += 1;
            else if (name === "write_file" && message.result?.created) created += 1;
            else if (window.AgentActivity.WRITE_TOOLS.has(name)) edits += 1;
            else tools += 1;
            const diff = agentDiffCounts(message);
            added += diff.added;
            removed += diff.removed;
        }
        const parts = [];
        if (commands) parts.push(I18N.t("运行了 {} 条命令", commands));
        if (files) parts.push(I18N.t("读取了 {} 个文件", files));
        if (searches) parts.push(I18N.t("查看了 {} 组结果", searches));
        if (created) parts.push(I18N.t("创建了 {} 个文件", created));
        if (edits) parts.push(I18N.t("编辑了 {} 个文件", edits));
        if (web) parts.push(I18N.t("发出了 {} 次网络请求", web));
        if (tools) parts.push(I18N.t("调用了 {} 次工具", tools));
        if (failed) parts.push(I18N.t("{} 项失败", failed));
        if (stopped) parts.push(I18N.t("{} 项已停止", stopped));
        if (!parts.length && thinking) parts.push(I18N.t("已思考"));
        const locale = I18N.getLocale?.() || "zh-CN";
        const separator = locale.startsWith("zh") ? "，" : locale === "ja" ? "、" : ", ";
        return { label: parts.map((part, i) => i ? part[0].toLowerCase() + part.slice(1) : part).join(separator), added, removed };
    }

    function activityKey(message) {
        return message.agentThinking ? message.gatewayThinkingId : message.toolId;
    }

    function expandToolPromptsByDefault() {
        return localStorage.getItem("agent_tool_prompt_default") === "expanded";
    }

    function captureAgentActivityView(wrapper) {
        const groups = new Map();
        const details = new Map();
        for (const block of wrapper.querySelectorAll(":scope > .agent-round-summary-wrapper")) {
            const expanded = block.querySelector(".agent-round-summary")?.classList.contains("expanded");
            for (const message of block._agentRoundMessages || []) {
                const key = activityKey(message);
                if (key) groups.set(key, expanded);
            }
            if (!expanded) continue;
            for (const row of block.querySelectorAll("[data-agent-detail-key]")) {
                if (row.querySelector(".agent-tool-summary")?.getAttribute("aria-expanded") !== "true") continue;
                details.set(row.dataset.agentDetailKey, Boolean(row.querySelector(".agent-full-output")?.open));
            }
        }
        return { groups, details };
    }

    function appendAgentRoundItem(block, message, thinkingRow) {
        const container = block.querySelector(".agent-round-detail-inner");
        const display = !block._agentLive && message.status === "running" ? { ...message, status: "interrupted" } : message;
        const row = message.agentThinking
            ? thinkingRow || appendAgentThinkingMessageToUI(message, { container })
            : appendAgentToolMessageToUI(display, { container });
        if (!row) return;
        if (thinkingRow) container.append(row);
        const key = activityKey(message);
        if (key) row.dataset.agentDetailKey = key;
        if (block._agentView?.details.has(key)) {
            const header = row.querySelector(".agent-tool-summary");
            if (header?.getAttribute("aria-expanded") === "false") header.click();
            if (block._agentView.details.get(key)) {
                const full = row.querySelector(".agent-full-output");
                if (full) full.open = true;
            }
        }
        lucide.createIcons();
    }

    function expandAgentRoundSummary(row) {
        const bar = row.querySelector(".agent-round-summary");
        const detail = row.querySelector(".agent-round-detail");
        const open = bar.classList.toggle("expanded");
        if (open && !row._agentRoundRendered) {
            row._agentRoundRendered = true;
            for (const message of row._agentRoundMessages) appendAgentRoundItem(row, message, row._agentThinkingRows?.get(message));
        }
        if (!open) {
            for (const step of detail.querySelectorAll('.agent-tool-summary[aria-expanded="true"]')) step.click();
            for (const output of detail.querySelectorAll(".agent-full-output[open]")) output.open = false;
        }
        detail.inert = !open;
        detail.classList.toggle("is-open", open);
        bar.setAttribute("aria-expanded", String(open));
    }

    function refreshAgentRoundSummary(row) {
        const messages = row._agentRoundMessages;
        const unfinished = row._agentLive && messages.some(message => message.status === "running");
        const active = unfinished ? messages.findLast(message => message.streaming) || messages.find(message =>
            message.status === "running" && (message.agentThinking || activeToolMessages.has(message))) : null;
        const summary = unfinished ? { label: I18N.t("正在等待工具"), added: 0, removed: 0 } : summarizeAgentRound(messages);
        const bar = row.querySelector(".agent-round-summary");
        let label = summary.label;
        if (active?.agentThinking) {
            label = I18N.t(active.activityLabel || "正在思考");
        } else if (active) {
            const [action, , subject, suffix] = describeAgentTool(active);
            label = [I18N.t(action), subject].filter(Boolean).join(" ") + (suffix || "");
        }
        const text = bar.querySelector(".agent-tool-summary-text");
        if (text.textContent !== label) {
            text.textContent = label;
            bar.title = active ? label : "";
        }
        bar.classList.toggle("running", Boolean(active));
        const streaming = messages.some(message => message.streaming);
        const counts = streaming ? messages.reduce((total, message) => {
            const diff = agentDiffCounts(message);
            return { added: total.added + diff.added, removed: total.removed + diff.removed };
        }, { added: 0, removed: 0 }) : summary;
        writeDiffCounts(bar, counts, streaming);
        row.hidden = !messages.length;
    }

    document.addEventListener?.("aiui:localechange", () => {
        for (const row of document.querySelectorAll("#messages-wrapper .agent-round-summary-wrapper")) {
            if (row._agentRoundMessages) refreshAgentRoundSummary(row);
            else if (row._agentRetry) refreshAgentRetry(row);
        }
        for (const info of document.querySelectorAll("#messages-wrapper .agent-preview-meta")) {
            if (info._agentShellMessage) info.textContent = formatAgentToolDetail(info._agentShellMessage);
        }
    });

    function appendAgentRoundSummaryUI(options = {}) {
        const wrapper = options.container || document.getElementById("messages-wrapper");
        if (!wrapper) return null;
        const row = document.createElement("div");
        row.className = "chat-row agent-round-summary-wrapper";
        row._agentRoundMessages = options.messages || [];
        const waitingQuestion = pendingAgentQuestion?.message;
        const hasWaitingQuestion = waitingQuestion && row._agentRoundMessages.some(message => message.toolId === waitingQuestion.toolId);
        const waitingCommand = agentApprovalRow && row._agentRoundMessages.find(message => String(message.toolId) === agentApprovalRow.dataset.agentToolId);
        row._agentLive = options.live === true || Boolean(hasWaitingQuestion || waitingCommand);
        if (hasWaitingQuestion) liveToolBlocks.set(waitingQuestion, row);
        if (waitingCommand) liveToolBlocks.set(waitingCommand, row);
        row._agentView = options.view;
        row.innerHTML = `<button type="button" class="agent-round-summary" aria-expanded="false"><span class="agent-tool-summary-text" aria-live="polite"></span><span class="agent-diff-add"></span><span class="agent-diff-remove"></span><i class="agent-tool-toggle" data-lucide="chevron-right"></i></button><div class="agent-round-detail" inert><div class="agent-round-detail-inner"></div></div>`;
        const bar = row.querySelector(".agent-round-summary");
        bar.onclick = () => expandAgentRoundSummary(row);
        wrapper.append(row);
        if (waitingCommand) wrapper.append(agentApprovalRow);
        if (!options.container) placeAgentTaskFooter();
        refreshAgentRoundSummary(row);
        const previous = row._agentRoundMessages.find(message => options.view?.groups.has(activityKey(message)));
        const expanded = previous ? options.view.groups.get(activityKey(previous))
            : expandToolPromptsByDefault() && row._agentRoundMessages.some(message => message.toolName);
        if (expanded) expandAgentRoundSummary(row);
        lucide.createIcons();
        return row;
    }

    function endAgentActivityBlock() {
        if (liveActivityBlock?.hidden) liveActivityBlock.remove();
        liveActivityBlock = null;
    }

    function appendLiveAgentActivity(message, thinkingRow) {
        if (!liveActivityBlock?.isConnected) {
            liveActivityBlock = appendAgentRoundSummaryUI({ live: true });
            liveActivityBlock._agentThinkingRows = new WeakMap();
        }
        const block = liveActivityBlock;
        if (thinkingRow) block._agentThinkingRows.set(message, thinkingRow);
        else liveToolBlocks.set(message, block);
        const firstTool = message.toolName && !block._agentRoundMessages.some(item => item.toolName);
        block._agentRoundMessages.push(message);
        refreshAgentRoundSummary(block);
        if (block._agentRoundRendered) appendAgentRoundItem(block, message, thinkingRow);
        if (firstTool && expandToolPromptsByDefault() && block.querySelector(".agent-round-detail").inert) expandAgentRoundSummary(block);
        scrollChatToBottom();
        return block;
    }

    function appendResponseDuration(finalRow, durationMs) {
        const footer = finalRow?.querySelector(".message-footer");
        if (!footer || !Number.isFinite(durationMs)) return;
        const duration = footer.querySelector(".response-worked-duration") || document.createElement("span");
        duration.className = "response-worked-duration";
        bindAgentWorkingTime(duration, durationMs);
        footer.prepend(duration);
    }

    function appendResponseActivity(container, reasoning, running, durationMs) {
        if (!running && !reasoning) return null;
        const message = { agentThinking: true, reasoning, thinkingDurationMs: durationMs, status: running ? "running" : "done" };
        const block = appendAgentRoundSummaryUI({ messages: [message], container, live: running });
        block.classList.add("response-activity");
        if (!running) return null;
        const step = appendAgentThinkingRow({
            activate: false, grouped: true, container: document.createDocumentFragment()
        });
        block._agentThinkingRows = new WeakMap([[message, step]]);
        let elapsed;
        let replyStartedAt;
        return {
            update: text => step.updateReasoning(text),
            replying: () => {
                if (message.activityLabel) return;
                replyStartedAt = Date.now();
                message.activityLabel = "正在回复";
                refreshAgentRoundSummary(block);
            },
            finish: () => {
                if (elapsed !== undefined) return elapsed;
                elapsed = (replyStartedAt ?? Date.now()) - step.thinkingStartedAt;
                message.status = "done";
                message.reasoning = step.reasoningText;
                message.thinkingDurationMs = elapsed;
                if (!step.finishThinking(elapsed)) block.remove();
                else refreshAgentRoundSummary(block);
                return elapsed;
            }
        };
    }

    function updateAgentToolMessageUI(message) {
        const block = liveToolBlocks.get(message);
        if (!block?.isConnected) return;
        refreshAgentRoundSummary(block);
        if (!block._agentRoundRendered) return;
        const row = block.querySelector(`[data-agent-tool-id="${CSS.escape(String(message.toolId))}"]`);
        if (row) {
            setAgentToolRow(row, message);
            if (!block.querySelector(".agent-round-detail").inert) scrollChatToBottom();
        }
    }

    function updateAgentShellProgressUI(message) {
        const block = liveToolBlocks.get(message);
        if (!block?.isConnected || !block._agentRoundRendered || block.querySelector(".agent-round-detail").inert) return;
        const info = block.querySelector(`[data-agent-tool-id="${CSS.escape(String(message.toolId))}"] .agent-preview-meta`);
        if (!info) return;
        info.textContent = formatAgentToolDetail(message);
        info.hidden = false;
    }

    function getImageToolResult(message, content = message.content) {
        if (message.result?.dataUrl || !content) return message.result;
        try { return JSON.parse(content); } catch (_) { return message.result; }
    }

    async function buildAgentMessages(chat, options = {}) {
        const isClaude = AgentProtocol.isClaudeModel(options.model || chat.agentModel);
        const latestUser = [...(chat.messages || [])].reverse().find(message => message?.role === "user" && message.hidden !== true);
        const compacted = buildCompactedChatMessages(chat);
        if (!chat.agentFixedPrompt?.includes("\nview_document_page\n") || !chat.agentFixedPrompt.includes(AgentProtocol.CORE_AGENT_RULES) ||
            !chat.agentFixedPrompt.includes(AgentProtocol.SKILL_PROMPT)) {
            chat.agentSessionStartedAt = chat.agentSessionStartedAt || Date.now();
            chat.agentFixedPrompt = AgentProtocol.buildFixedAgentPrompt({
                systemPrompt: chat.agentSystemPrompt ?? systemPrompt,
                environment: [
                    chat.agentEnvironment || chat.agentWorkspace || "",
                    `Session started: ${AgentProtocol.formatCurrentTime(new Date(chat.agentSessionStartedAt))}`
                ].filter(Boolean).join("\n")
            });
            if (options.estimateOnly !== true) persistAgentChats();
        }
        const memoryContext = options.memoryAllowed === false ? "" : window.AIUIMemory?.getContext(chat, options);
        const fixedPrompt = isClaude
            ? `${chat.agentFixedPrompt}\n\nUse the most recent plan from a successful update_plan result or a Current Task Plan notice. Mark a step in_progress before starting it and completed once it is verified.`
            : chat.agentFixedPrompt;
        const result = [{
            role: "system",
            content: memoryContext ? [fixedPrompt, memoryContext,
                "You have the workspace tools listed in Tool Definitions. They are executed by AIUI from standalone JSON tool_call objects in your response, even when manage_memory is the only native function listed. Use the Agent JSON protocol for workspace tasks. When the optional native manage_memory tool is available, use it only after the complete user-facing answer and keep its call out of prose and the Agent JSON protocol."
            ].join("\n\n") : fixedPrompt
        }];
        let lastPlanResult;
        let afterLastPlan = result.length;
        // Keep loaded guides available while the Agent executes the current turn.
        const lastFinalIndex = compacted.findLastIndex(message => message?.role === "assistant" && message.agentFinal);
        let currentTurn = lastFinalIndex < 0;
        for (const message of compacted) {
            if (!currentTurn && message === compacted[lastFinalIndex]) currentTurn = true;
            if (message?.agentDisplayOnly === true || AgentProtocol.isRetiredToolMessage(message)) continue;
            if (message?.role === "tool") {
                if (message.toolName === "load_skill" && message.result?.success) {
                    const name = message.result.name;
                    const body = currentTurn && (message.content || (message.contentRef ? await agentResultStore.get(message.contentRef) : ""));
                    result.push({
                        role: "user",
                        content: `[Tool Result: load_skill]\nSkill: ${name}\n\n${body || "Previously loaded. Call load_skill again if this skill is needed for the current request."}`
                    });
                    continue;
                }
                let content = message.content || (message.contentRef ? await agentResultStore.get(message.contentRef) : "");
                const isPlan = isClaude && (message.toolName || message.name) === "update_plan";
                if (isPlan && !content && message.result?.success === true) content = JSON.stringify(message.result);
                const imageResult = AgentProtocol.IMAGE_RESULT_TOOLS.has(message.toolName) && getImageToolResult(message, content);
                if (imageResult && typeof imageResult === "object") {
                    const { dataUrl, ...metadata } = imageResult;
                    const summary = `[Tool Result: ${message.toolName}]\n${JSON.stringify(metadata)}`;
                    const imageUrl = imageResult.success !== false && typeof dataUrl === "string"
                        && /^data:image\/[^;,]+;base64,/i.test(dataUrl) ? dataUrl : "";
                    result.push({ role: "user", content: imageUrl ? [
                        { type: "text", text: summary },
                        { type: "image_url", image_url: { url: imageUrl } }
                    ] : summary });
                    continue;
                }
                result.push({
                    role: "user",
                    content: `[Tool Result: ${isPlan ? "update_plan" : String(message.toolName || "unknown")}]\n${String(content || "")}`
                });
                if (isPlan) {
                    const planResult = readAgentPlanResult(content);
                    if (planResult) {
                        lastPlanResult = planResult;
                        afterLastPlan = result.length;
                    }
                }
            } else if (message?.role === "user" || message?.role === "assistant" || message?.role === "system") {
                const built = await buildSingleApiMessage(message, chat, message === latestUser);
                if (message.role === "assistant") {
                    const content = AgentProtocol.stripAssistantReasoningContent(built.content);
                    built.content = AgentProtocol.stripNonFinalReplyMarker(stripRetiredToolCalls(content));
                    if (/deepseek/i.test(chat.agentModel || '') && message.reasoning) built.reasoning_content = message.reasoning;
                    if (message.responsesReasoning) built.__aiuiResponsesReasoning = message.responsesReasoning;
                }
                if (built.content || built.reasoning_content || built.__aiuiResponsesReasoning || message.role !== "assistant") result.push(built);
            }
        }
        const plan = agentPlansByChat.get(chat.id) || chat.agentPlan;
        if (!isClaude || !agentPlanMatchesResult(plan, lastPlanResult)) {
            const planContext = formatAgentPlanForContext(plan);
            // Keep a saved Claude plan with no matching tool result at a fixed location.
            const planIndex = isClaude ? afterLastPlan : result.length - (options.queuedCount || 0);
            if (planContext) result.splice(planIndex, 0, { role: "user", content: planContext });
        }
        // Keep request-only instructions after the conversation's reusable prefix.
        result.push({ role: "user", content: [
            options.memoryFollowup ? "The memory call was received and will be processed after the final answer. Continue the current task using the next required workspace tool calls. Do not repeat the memory call." : "",
            options.planFollowup ? "Review the unfinished steps in the current task plan against the tool results. If work remains, issue the next required tool call. If the work is already verified, reconcile the plan with those results before giving the final answer. If execution is blocked, state what prevents you from continuing and what is needed." : "",
            AGENT_EXECUTION_REQUIREMENT
        ].filter(Boolean).join("\n\n") });
        return result;
    }

    async function requestAgentModel(chat, model, signal, options) {
        const requestMetrics = window.AIUIRequestMetrics?.create();
        const { memoryAllowed, onText, onReasoning, onBackendProgress, onToolStream, claudeRoute } = options;
        const desktopRequest = window.AgentComputerUse?.prepareRequest(options.messages, chat.id);
        const computerUse = desktopRequest?.computerUse;
        const transport = window.AIUIMemoryTransport;
        const memoryEnabled = memoryAllowed && window.AIUIMemory?.isEnabled();
        const memoryTool = memoryEnabled && transport && window.AIUIMemory.getTool();
        const isClaude = AgentProtocol.isClaudeModel(model);
        const promptCacheKey = typeof getPromptCacheKeyForChat === "function"
            ? getPromptCacheKeyForChat(chat)
            : String(localStorage.getItem("prompt_cache_key") || "").trim();
        const cacheControl = String(localStorage.getItem("cache_control") || "").trim();
        const basePayload = {
            model,
            messages: desktopRequest?.messages ?? options.messages,
            stream: true,
            __aiuiStructuredResponsesInput: true,
            __aiuiAgentPromptSuffix: true,
            ...(maxTokensLimit > 0 ? { max_tokens: maxTokensLimit } : {}),
            ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
            ...(cacheControl ? { cache_control: cacheControl } : {})
        };
        const preferredEndpoint = getRequestEndpoint();
        signal.throwIfAborted();
        onBackendProgress();
        appendLog("debug", I18N.t("开始请求 Agent AI 接口"));
        appendLog("trace", I18N.t("Agent AI 请求 URL: {}{}", (getBaseURL()), (preferredEndpoint)));
        let fallbackRow;
        const { response, endpoint, requestBody, requestDecorated } = await fetchEndpointWithFallback(basePayload, preferredEndpoint, signal, {
            redactDiagnostics: Boolean(memoryEnabled || computerUse),
            suppressBodyLog: computerUse,
            skipClaudeNative: claudeRoute?.nativeUnavailable === true,
            onClaudeNativeUnavailable: () => { if (claudeRoute) claudeRoute.nativeUnavailable = true; },
            ...(memoryTool ? {
                decorateRequest: (body, targetEndpoint) => transport.declareTool(body, targetEndpoint, memoryTool),
                retryWithoutDecoration: transport.isUnsupportedToolError
            } : {}),
            onFallback: info => {
                signal.throwIfAborted();
                fallbackRow?.remove();
                fallbackRow = appendAgentEndpointFallbackRow(info);
            }
        }).catch(error => {
            fallbackRow?.remove();
            throw error;
        });
        signal.throwIfAborted();
        if (response.ok) completeAgentEndpointFallbackRow(fallbackRow, endpoint);
        else fallbackRow?.remove();
        lastPromptCacheDebug = logPromptCacheDebug(requestBody, lastPromptCacheDebug);
        if (!memoryEnabled && !computerUse) appendLog("trace", I18N.t("Agent 请求体: {}", (JSON.stringify(requestBody))));
        if (!response.ok) {
            void response.body?.cancel?.().catch(() => {});
            const status = response.status;
            const reason = getAgentHttpErrorReason(status, response.statusText);
            if (![408, 425, 429, 500, 502, 503, 504].includes(status)) throw new Error(localizedAgentReason(reason));
            const failure = new AgentBackendError("http", reason);
            const retryAfter = response.headers?.get?.("Retry-After");
            if (retryAfter) {
                const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
                if (delay > 120000) throw new Error(reason);
                if (delay >= 0) failure.retryAfter = delay;
            }
            throw failure;
        }
        appendLog("trace", I18N.t("Agent AI 接口响应状态: {} {}", (response.status), (response.statusText || "")));
        const memoryCollector = memoryTool && requestDecorated ? transport.createCollector(endpoint) : null;
        const debugStream = developerModeEnabled && (logLevel === "debug" || logLevel === "trace");
        const traceStream = developerModeEnabled && logLevel === "trace" && !memoryEnabled && !computerUse;
        const ndjsonStream = typeof isOllamaEndpoint === "function" && isOllamaEndpoint(endpoint);
        const splitTaggedThinking = isClaude && (endpoint === "/responses" || endpoint === "/chat/completions");
        let wireText = "";
        let structuredReasoning = "";
        let fullText = "";
        let reasoningText = "";
        const responsePayloads = [];
        const messageBlockTypes = new Map();
        const seenStreamEvents = new Set();
        let completion = {};
        let sawCompletion = false;
        let sawStreamEvent = false;
        let sawDoneMarker = false;
        let lastOutputComplete = false;
        const publishText = (streaming = false) => {
            const extracted = splitTaggedThinking ? AgentProtocol.splitLeadingTaggedReasoning(wireText, streaming) : { text: wireText };
            const nextReasoning = [structuredReasoning, extracted.reasoning].filter(Boolean).join("\n\n");
            if (nextReasoning !== reasoningText) {
                reasoningText = nextReasoning;
                onReasoning(reasoningText);
            }
            if (extracted.text !== fullText) {
                fullText = extracted.text;
                if (streaming) onText(fullText);
            }
        };
        const applyPayload = (payload, streaming, eventType = "") => {
            if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
                throw new AgentBackendError("response_format", "模型返回了无效的响应格式");
            }
            if (!payload.type && eventType) payload = { ...payload, type: eventType };
            const streamError = getStreamingErrorMessage(payload);
            if (streamError || payload.status === "failed") {
                throw new AgentBackendError("provider_error", memoryEnabled || computerUse
                    ? "模型接口返回错误" : streamError || "模型接口返回失败状态");
            }
            const sequence = payload.sequence_number;
            // Relays can reuse one SSE id for a response, including identical
            // consecutive token deltas. Only a protocol sequence number can
            // distinguish a replay from an intentional repeated token.
            const eventKey = Number.isSafeInteger(sequence) && sequence >= 0
                ? `${payload.type || endpoint}:${sequence}:${JSON.stringify(payload)}` : "";
            if (eventKey && seenStreamEvents.has(eventKey)) return;
            if (eventKey) seenStreamEvents.add(eventKey);
            responsePayloads.push(payload);
            onBackendProgress();
            memoryCollector?.ingest(payload);
            completion = collectAgentCompletionInfo(payload, completion);
            sawCompletion ||= !streaming || isAgentStreamEnd(payload, completion);
            lastOutputComplete = ["response.output_item.done", "response.output_text.done", "response.content_part.done"].includes(payload.type)
                || Boolean(payload.choices?.[0]?.message);
            const update = extractStreamingUpdate(payload, endpoint, messageBlockTypes);
            wireText = streaming ? mergeStreamingText(wireText, update.contentDelta, update.contentSnapshot)
                : extractNonStreamingResponseText(payload, endpoint);
            structuredReasoning = mergeStreamingText(structuredReasoning, update.reasoningDelta, update.reasoningSnapshot);
            publishText(streaming);
            if (streaming) onToolStream(responsePayloads, fullText);
            if (requestMetrics) {
                window.AIUIRequestMetrics.ingest(requestMetrics, payload, splitTaggedThinking
                    ? { contentSnapshot: fullText, reasoningSnapshot: reasoningText } : update);
                window.AIUIEnhancements?.requestMetrics(chat, requestMetrics);
            }
        };
        const consume = block => {
            const event = ndjsonStream ? { data: block.trim() } : parseSSEEventBlock(block);
            if (!event.data) return;
            sawStreamEvent = true;
            if (event.data === "[DONE]") { sawDoneMarker = true; return; }
            applyPayload(JSON.parse(event.data), true, event.eventType);
        };
        try {
            if (!response.body?.getReader || /\bapplication\/(?:json|[\w.+-]+\+json)\b/i.test(response.headers?.get("content-type") || "")) {
                applyPayload(await response.json(), false);
            } else {
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                let bytes = 0;
                let reachedEOF = false;
                try {
                    while (!sawDoneMarker) {
                        const { done, value } = await reader.read().catch(() => {
                            signal.throwIfAborted();
                            throw new AgentBackendError("stream_interrupted", "读取回复流时连接中断");
                        });
                        signal.throwIfAborted();
                        reachedEOF = done;
                        if (done) break;
                        bytes += value.byteLength;
                        buffer += decoder.decode(value, { stream: true });
                        if (debugStream) appendLog("debug", I18N.t("收到 Agent 流数据块，累计 {} 字节", (bytes)));
                        if (traceStream) appendLog("trace", I18N.t("Agent 原始流内容: {}", (buffer.replace(/\n/g, "\\n"))));
                        const parts = buffer.split(ndjsonStream ? /\r?\n/ : /\r?\n\r?\n/);
                        buffer = parts.pop() || "";
                        for (const part of parts) {
                            consume(part);
                            if (sawDoneMarker) break;
                        }
                    }
                    buffer += decoder.decode();
                    if (!sawDoneMarker && buffer.trim()) {
                        if (ndjsonStream || /^(?:event:|data:|id:)/m.test(buffer)) consume(buffer);
                        else if (!sawStreamEvent) applyPayload(JSON.parse(buffer), false);
                    }
                } finally {
                    if (!reachedEOF) void reader.cancel?.().catch(() => {});
                    reader.releaseLock?.();
                }
                appendLog("debug", I18N.t("Agent 流式输出接收完毕，累计 {} 字节", (bytes)));
            }
        } finally {
            void window.AIUIRequestMetrics?.recordUsage("agent", requestMetrics, model, fullText);
        }
        signal.throwIfAborted();
        publishText();
        const memoryCalls = memoryCollector?.finish() || [];
        const nativeCalls = ToolCallNormalizer.normalizeToolCalls(responsePayloads);
        const toolCalls = ToolCallNormalizer.canonicalizeToolCalls(computerUse
            ? nativeCalls.map(call => window.AgentComputerUse.normalizeNativeCall(call)) : nativeCalls);
        if (!sawCompletion && !sawDoneMarker && (!lastOutputComplete || ["in_progress", "queued"].includes(completion.status))) {
            throw new AgentBackendError("stream_interrupted", "回复流提前中断");
        }
        onBackendProgress(false);
        if (requestMetrics) {
            let count = 0;
            if ((!requestMetrics.hasOutputUsage || (requestMetrics.reasoningText && !requestMetrics.hasReasoningUsage)) && fullText) try { count = await window.electronAPI.countContextTokens(fullText, model); } catch (_) {}
            window.AIUIEnhancements?.requestMetrics(chat, requestMetrics, true, count);
        }
        signal.throwIfAborted();
        if (typeof updateTokenEstimate === 'function') updateTokenEstimate();
        return {
            text: fullText,
            textParts: endpoint === "/responses" ? collectResponsesMessageParts(responsePayloads) : null,
            reasoning: reasoningText,
            responsesReasoning: AgentProtocol.createResponsesReasoningState(responsePayloads, { endpoint, model, baseURL: getBaseURL() }),
            completion,
            memoryCalls,
            toolCalls,
            desktopFrameId: desktopRequest?.frameId
        };
    }

    function collectResponsesMessageParts(payloads) {
        const outputItems = payload => {
            const items = (payload.response || payload).output;
            return Array.isArray(items) ? items : [];
        };
        const hasPhase = item => item?.type === "message" && ["commentary", "partial_answer", "final_answer"].includes(item.phase);
        if (!payloads.some(payload => hasPhase(payload.item) || outputItems(payload).some(hasPhase))) return null;

        const parts = new Map();
        const idsByIndex = new Map();
        // Text events carry item IDs, while a final snapshot can also identify items by position.
        for (const payload of payloads) {
            if (payload.item?.id && Number.isInteger(payload.output_index)) {
                idsByIndex.set(payload.output_index, payload.item.id);
            }
            outputItems(payload).forEach((item, index) => { if (item?.id) idsByIndex.set(index, item.id); });
        }
        let currentKey;
        const updatePart = (key, update, phase) => {
            const part = parts.get(key) || { text: "" };
            part.text = mergeStreamingText(part.text, update.contentDelta, update.contentSnapshot);
            if (phase) part.phase = phase;
            parts.set(key, part);
        };
        const updateItem = (item, index) => {
            if (item?.type !== "message") return;
            currentKey = item.id ?? idsByIndex.get(index) ?? index;
            updatePart(currentKey, { contentSnapshot: extractResponsesOutputText({ output: [item] }) }, item.phase);
        };
        for (const payload of payloads) {
            outputItems(payload).forEach(updateItem);
            if (payload.item) updateItem(payload.item, payload.output_index);
            if (["response.output_text.delta", "response.output_text.done", "response.content_part.done"].includes(payload.type)) {
                const key = payload.item_id ?? idsByIndex.get(payload.output_index) ?? payload.output_index ?? currentKey;
                updatePart(key, extractStreamingUpdate(payload, "/responses"));
            }
        }
        return Array.from(parts.values()).filter(part => part.text.trim() || part.phase === "commentary" || part.phase === "partial_answer");
    }

    function isAgentStreamEnd(payload, completion) {
        return Boolean(completion.finishReason || typeof completion.endTurn === "boolean" || ["completed", "incomplete"].includes(completion.status)
            || payload.done === true || payload.candidates?.[0]?.finishReason
            || ["message_stop", "response.completed", "response.done", "response.incomplete"].includes(payload.type));
    }

    function getAgentHttpErrorReason(status, statusText) {
        const descriptions = {
            400: "请求无效", 401: "身份验证失败", 403: "访问被拒绝", 404: "未找到接口或模型", 408: "请求超时",
            425: "请求过早", 429: "请求过于频繁", 500: "服务器内部错误", 501: "接口不受支持", 502: "网关错误", 503: "服务暂不可用", 504: "网关超时"
        };
        return [`HTTP ${status}`, descriptions[status] || statusText].filter(Boolean).join(" ");
    }

    function classifyAgentBackendError(error) {
        if (error instanceof AgentBackendError) return error;
        if (error?.name === "SyntaxError") return new AgentBackendError("response_format", "模型返回了无效的响应格式");
        const message = String(error?.message || "未知错误").replace(/\s+/g, " ").trim();
        if (/failed to fetch|fetch failed|network(?:error| error)|load failed/i.test(message)) {
            return new AgentBackendError("network", "网络连接失败或中断");
        }
        return null;
    }

    function localizedAgentReason(reason) {
        const http = /^(HTTP \d{3} )(.+)$/.exec(reason);
        return http ? http[1] + I18N.t(http[2]) : I18N.t(reason);
    }

    function refreshAgentRetry(row) {
        const { reason, attempt } = row._agentRetry;
        window.agentReconnectNotice = I18N.t("后端错误：{} 正在重试 （{}/{}）", localizedAgentReason(reason), attempt, MAX_BACKEND_RETRIES);
        row.querySelector(".agent-tool-summary-text").textContent = window.agentReconnectNotice;
    }

    function showAgentBackendRetry(row, reason, attempt) {
        const wrapper = document.getElementById("messages-wrapper");
        if (!row) {
            row = document.createElement("div");
            row.className = "chat-row agent-round-summary-wrapper agent-backend-retry-row";
            row.innerHTML = '<div class="agent-retry-summary running" role="status"><span class="agent-tool-summary-text"></span></div>';
            wrapper.append(row);
        }
        row._agentRetry = { reason, attempt };
        refreshAgentRetry(row);
        placeAgentTaskFooter();
        scrollChatToBottom();
        return row;
    }

    function waitForAgentRetry(signal, delay) {
        return new Promise(resolve => {
            const finish = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", finish);
                resolve();
            };
            const timer = setTimeout(finish, delay);
            signal.addEventListener("abort", finish, { once: true });
        });
    }

    function createAgentTextPreview(model, retainedPlanProgress) {
        let row;
        let frame;
        let pending = "";
        let displayed = "";
        return {
            update(text) {
                pending = text;
                if (frame !== undefined) return;
                frame = requestAnimationFrame(() => {
                    frame = undefined;
                    const { text } = splitAgentReplyMarker(pending, true);
                    const candidate = ToolCallNormalizer.getAgentStreamingText(text);
                    const trimmed = candidate.trim();
                    const repeated = [...retainedPlanProgress.keys()].some(progress => progress.startsWith(trimmed));
                    const prose = repeated ? "" : candidate;
                    if (prose === displayed) return;
                    displayed = prose;
                    if (!prose) { row?.remove(); row = null; return; }
                    if (!row) {
                        row = appendMessageToUI("assistant", "", model, false, "", [], [], "", {
                            agentSegment: true, agentMessage: true, container: document.getElementById("messages-wrapper")
                        });
                        row.classList.add("agent-streaming-row");
                        placeAgentTaskFooter();
                    }
                    renderStreamingAssistantMarkdown(row.querySelector(".ai-content-area"), prose);
                    scrollChatToBottom();
                });
            },
            clear() {
                if (frame !== undefined) cancelAnimationFrame(frame);
                frame = undefined;
                row?.remove();
                row = null;
                displayed = "";
            }
        };
    }

    function estimateStreamEdit(call) {
        const args = call.arguments;
        const split = text => text ? text.split(/\r\n|\n|\r/).slice(0, /[\r\n]$/.test(text) ? -1 : undefined) : [];
        if (call.name === "_codex_apply_patch") {
            const patch = args.input || "";
            return { addedLines: (patch.match(/^\+/gm) || []).length, removedLines: (patch.match(/^-/gm) || []).length };
        }
        if (call.name === "_claude_insert_text") return { addedLines: split(args.insert_text).length, removedLines: 0 };
        const edits = call.name === "multi_edit_file" ? args.edits : [args];
        let addedLines = 0;
        let removedLines = 0;
        for (const { old_text, new_text } of edits || []) {
            if (typeof new_text !== "string") continue;
            const before = split(old_text);
            const after = split(new_text);
            let start = 0;
            while (start < before.length && start < after.length && before[start] === after[start]) start++;
            let end = 0;
            while (end < before.length - start && end < after.length - start &&
                before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
            addedLines += after.length - start - end;
            removedLines += before.length - start - end;
        }
        return { addedLines, removedLines };
    }

    function createAgentToolPreview(chat) {
        let block, refreshTimer, payloads, text;
        let messages = [];
        let closed = false;
        const render = () => {
            refreshAgentRoundSummary(block);
            if (!block._agentRoundRendered) return;
            Array.from(block.querySelector(".agent-round-detail-inner").children).forEach((row, index) => {
                if (messages[index]) setAgentToolRow(row, messages[index]);
            });
        };
        const previewWrite = async (message, content, path = message.arguments.path) => {
            if (!path || !window.electronAPI?.previewAgentWrite) return;
            const diff = await window.electronAPI.previewAgentWrite(chat.id, path, content).catch(() => null);
            if (!diff || closed || message.arguments.path !== path || !messages.includes(message)) return;
            message.result = { created: diff.created };
            if (diff.addedLines !== undefined) message.displayDiff = diff;
            render();
        };
        const refresh = () => {
            refreshTimer = undefined;
            const calls = ToolCallNormalizer.previewToolCalls(payloads, text, call =>
                Object.hasOwn(TOOL_ICONS, call.name) && call.name !== "update_plan"
            ).slice(0, MAX_TOOL_CALLS_PER_RESPONSE);
            if (!calls.length) return;
            const detail = block?.querySelector(".agent-round-detail-inner");
            const previous = messages;
            let changed = calls.length !== previous.length;
            messages = calls.map((call, index) => {
                const old = previous[index];
                const stable = old?.toolName === call.name && (old.callId === call.id || !old.callId);
                const message = stable ? old : { toolName: call.name, status: "running", streaming: true };
                message.callId = call.id;
                const oldPath = message.arguments?.path;
                message.arguments = call.arguments;
                if (call.name === "write_file" && oldPath !== call.arguments.path) {
                    message.result = undefined;
                    message.displayDiff = undefined;
                    message.countedCall = undefined;
                    if (call.arguments.path) void previewWrite(message, undefined);
                }
                const title = JSON.stringify(describeAgentTool(message));
                changed ||= !stable || title !== message.streamTitle;
                message.streamTitle = title;
                message.streamCall = call;
                return message;
            });
            if (!block) {
                block = appendAgentRoundSummaryUI({ live: true, messages });
                block.classList.add("agent-streaming-tools");
                scrollChatToBottom();
            } else {
                block._agentRoundMessages = messages;
                if (block._agentRoundRendered && (previous.length !== messages.length || messages.some((message, i) => message !== previous[i]))) {
                    detail.replaceChildren();
                    for (const message of messages) appendAgentRoundItem(block, message);
                }
                if (changed) render();
            }
        };
        const diffTimer = setInterval(() => {
            let changed = false;
            for (const message of messages) {
                const call = message.streamCall;
                if (!window.AgentActivity.WRITE_TOOLS.has(call.name)) continue;
                const args = JSON.stringify(call.arguments);
                if (args === message.countedCall) continue;
                message.countedCall = args;
                if (call.name === "write_file") {
                    if (typeof call.arguments.content === "string") void previewWrite(message, call.arguments.content);
                } else {
                    message.displayDiff = estimateStreamEdit(call);
                    changed = true;
                }
            }
            if (changed) render();
        }, 1000);
        return {
            update(values, content) {
                payloads = values;
                text = content;
                if (refreshTimer === undefined) refreshTimer = setTimeout(refresh, block ? 90 : 35);
            },
            clear() {
                closed = true;
                clearTimeout(refreshTimer);
                clearInterval(diffTimer);
                block?.remove();
            }
        };
    }

    async function requestAgentModelWithRetry(chat, model, preview, options) {
        agentModelController = new AbortController();
        const { signal } = agentModelController;
        let retryRow;
        let thinkingRow;
        try {
            if (typeof runPendingManualCompaction === "function") await runPendingManualCompaction(chat, signal);
            if (signal.aborted) return null;
            const buildMessages = () => buildAgentMessages(chat, { ...options, model });
            let messages = await buildMessages();
            for (let pass = 0; pass < 2 && !signal.aborted; pass += 1) {
                if (!(await compactAgentContextIfNeeded(chat, model, messages, signal, options.latestExchangeStart))) break;
                messages = await buildMessages();
            }
            if (signal.aborted) return null;
            window.contextPrepared?.();
            thinkingRow = appendAgentThinkingRow();
            const retriesByKind = new Map();
            while (!signal.aborted) {
                const attempt = new AbortController();
                const attemptSignal = AbortSignal.any([signal, attempt.signal]);
                const toolPreview = createAgentToolPreview(chat);
                let idleTimer;
                const onBackendProgress = (waiting = true) => {
                    clearTimeout(idleTimer);
                    if (waiting) idleTimer = setTimeout(() => attempt.abort(new AgentBackendError("idle_timeout", "等待后端回复超时")), BACKEND_IDLE_TIMEOUT_MS);
                };
                try {
                    const result = await requestAgentModel(chat, model, attemptSignal, { ...options, messages, onBackendProgress,
                        onText: preview.update,
                        onToolStream: toolPreview.update,
                        onReasoning: text => {
                            thinkingRow ||= appendAgentThinkingRow();
                            thinkingRow.updateReasoning(ToolCallNormalizer.stripReasoningSections(text));
                        }
                    }).finally(toolPreview.clear);
                    if (signal.aborted) return null;
                    thinkingRow ||= appendAgentThinkingRow();
                    return { result, thinkingRow };
                } catch (error) {
                    onBackendProgress(false);
                    preview.clear();
                    if (thinkingRow) {
                        thinkingRow.updateReasoning("");
                        thinkingRow.finishThinking();
                        thinkingRow = null;
                    }
                    endAgentActivityBlock();
                    if (signal.aborted) return null;
                    const failure = classifyAgentBackendError(attemptSignal.reason || error);
                    if (!failure) throw error;
                    const reason = failure.message.replace(/\s+/g, " ").trim().slice(0, 120);
                    const retries = retriesByKind.get(failure.kind) ?? 0;
                    appendLog("warn", I18N.t("Agent 后端请求失败：{}", (reason)));
                    if (retries === MAX_BACKEND_RETRIES) throw new Error(I18N.t("后端错误：{}，已重试 {} 次", localizedAgentReason(reason), MAX_BACKEND_RETRIES));
                    retriesByKind.set(failure.kind, retries + 1);
                    retryRow = showAgentBackendRetry(retryRow, reason, retries + 1);
                    await waitForAgentRetry(signal, failure.retryAfter ?? Math.min(30000, BACKEND_RETRY_DELAY_MS * 2 ** retries));
                    if (signal.aborted) return null;
                }
            }
            return null;
        } finally {
            agentModelController = null;
            retryRow?.remove();
            window.agentReconnectNotice = "";
        }
    }

    function collectAgentCompletionInfo(payload, previous = {}) {
        const response = payload?.response && typeof payload.response === "object" ? payload.response : payload;
        const usage = response?.usage || payload?.message?.usage || {};
        const finishReason = payload?.choices?.[0]?.finish_reason || payload?.candidates?.[0]?.finishReason || payload?.delta?.stop_reason
            || payload?.stop_reason || payload?.message?.stop_reason || previous.finishReason || "";
        const incompleteReason = response?.incomplete_details?.reason || previous.incompleteReason || "";
        const outputTokens = usage.output_tokens ?? usage.completion_tokens ?? previous.outputTokens;
        const reasoningTokens = usage.output_tokens_details?.reasoning_tokens
            ?? usage.completion_tokens_details?.reasoning_tokens ?? previous.reasoningTokens;
        const status = payload?.type === "response.incomplete" ? "incomplete" : response?.status || previous.status || "";
        const tokenLimited = ["length", "max_tokens", "max_output_tokens", "MAX_TOKENS"].includes(finishReason)
            || ["max_tokens", "max_output_tokens"].includes(incompleteReason);
        const endTurn = response?.end_turn ?? payload?.end_turn;
        return { ...previous, finishReason, incompleteReason, status, tokenLimited,
            ...(typeof endTurn === "boolean" ? { endTurn } : {}),
            ...(Number.isFinite(outputTokens) ? { outputTokens } : {}),
            ...(Number.isFinite(reasoningTokens) ? { reasoningTokens } : {}),
            incomplete: tokenLimited || status === "incomplete" || Boolean(incompleteReason)
                || ["content_filter", "pause_turn", "refusal", "SAFETY", "RECITATION", "MALFORMED_FUNCTION_CALL"].includes(finishReason),
            expectsToolCalls: ["tool_calls", "function_call", "tool_use"].includes(finishReason) };
    }

    function appendAgentHiddenAssistant(chat, rawText, model, reasoning, options = {}) {
        if (!rawText && !reasoning && !options.responsesReasoning) return;
        const message = {
            role: "assistant",
            content: String(rawText || ""),
            model,
            reasoning: ToolCallNormalizer.stripReasoningSections(String(reasoning || "")),
            ...(options.responsesReasoning ? { responsesReasoning: options.responsesReasoning } : {}),
            hidden: true,
            agentToolResponse: true,
            agentThinking: options.agentThinking === true,
            ...(options.gatewayThinkingId ? { gatewayThinkingId: options.gatewayThinkingId } : {}),
            thinkingDurationMs: Math.max(0, Number(options.thinkingDurationMs || 0))
        };
        chat.messages.push(message);
        chat.updatedAt = Date.now();
        persistAgentChats();
        return message;
    }

    function isAgentMemoryCall(call) {
        return /(?:^|\.)manage_memory$/i.test(String(call?.name || ""));
    }

    function hasAgentToolName(call) {
        return /^[\w-]+(?:\.[\w-]+)*$/.test(call?.name || "");
    }

    function stripAgentMemoryProtocol(text, options) {
        if (!/\bmanage_memory\b/i.test(String(text || ""))) return text;
        const parsed = ToolCallNormalizer.parseAgentResponse(text, [], options);
        if (parsed.hasMalformedToolCall) return text;
        if (!parsed.calls.some(isAgentMemoryCall)) return text;
        return parsed.segments.filter(segment => !isAgentMemoryCall(segment.call)).map(segment => {
            if (segment.type === "text") return segment.text;
            return JSON.stringify({ tool_call: { name: segment.call.name, arguments: segment.call.arguments } });
        }).join("\n\n");
    }

    function stripRetiredToolCalls(text) {
        if (typeof text !== "string" || !text.includes("finish_task")) return text;
        const parsed = ToolCallNormalizer.parseAgentResponse(text);
        if (!parsed.calls.some(call => AgentProtocol.isRetiredTool(call.name))) return text;
        return parsed.segments.filter(segment => !AgentProtocol.isRetiredTool(segment.call?.name)).map(segment => {
            if (segment.type === "text") return segment.text;
            return JSON.stringify({ tool_call: { name: segment.call.name, arguments: segment.call.arguments } });
        }).join("\n\n");
    }

    function splitAgentReplyMarker(text, streaming = false) {
        const examples = ToolCallNormalizer.protectAgentCodeExamples(text);
        const marker = AgentProtocol.splitNonFinalReply(ToolCallNormalizer.stripReasoningSections(examples.text), streaming);
        return { ...marker, text: examples.restore(marker.text) };
    }

    function parseAgentModelReply(result, options) {
        const nativeCalls = result.toolCalls.filter(call => !isAgentMemoryCall(call) && hasAgentToolName(call));
        const parts = result.textParts?.length ? result.textParts : [{ text: result.text }];
        const parsed = { calls: [...nativeCalls], segments: [], text: "", nonFinal: false, hasMalformedToolCall: false };
        const answerText = [];
        for (const part of parts) {
            const marker = splitAgentReplyMarker(part.text);
            const reply = ToolCallNormalizer.parseAgentResponse(marker.text, nativeCalls, options);
            parsed.hasMalformedToolCall ||= reply.hasMalformedToolCall;
            const commentary = marker.nonFinal || part.phase === "commentary" || part.phase === "partial_answer";
            parsed.nonFinal ||= commentary;
            if (!commentary && reply.text) answerText.push(reply.text);
            if (!nativeCalls.length) parsed.calls.push(...reply.calls.filter(call => !isAgentMemoryCall(call)));
            for (const segment of reply.segments) {
                if (segment.type === "text") parsed.segments.push({ ...segment, commentary });
                else if (!nativeCalls.length && !isAgentMemoryCall(segment.call)) parsed.segments.push(segment);
            }
        }
        parsed.segments.push(...nativeCalls.map(call => ({ type: "tool_call", call })));
        parsed.text = answerText.join("\n\n");
        return parsed;
    }

    function completeAgentThinking(chat, model, row, result = {}) {
        if (!row) return null;
        const reasoning = ToolCallNormalizer.stripReasoningSections(String(result.reasoning || row.reasoningText || ""));
        if (reasoning && reasoning !== row.reasoningText) row.updateReasoning(reasoning);
        const durationMs = Math.max(0, Date.now() - Number(row.thinkingStartedAt || Date.now()));
        const agentThinking = row.finishThinking(durationMs);
        return appendAgentHiddenAssistant(chat, AgentProtocol.stripNonFinalReplyMarker(result.text || ""), model, reasoning, {
            responsesReasoning: result.responsesReasoning,
            agentThinking,
            gatewayThinkingId: row.gatewayThinkingId,
            thinkingDurationMs: durationMs
        });
    }

    function getAgentVisibleContent(text) {
        const examples = ToolCallNormalizer.protectAgentCodeExamples(text);
        if (ToolCallNormalizer.hasMalformedToolCall(examples.text)) return "";
        return text.trim();
    }

    function appendAgentVisibleText(chat, content, model, { final, commentary, replaces }) {
        if (!content) return null;
        const message = {
            role: "assistant",
            content,
            completedAt: Date.now(),
            model,
            reasoning: "",
            agentDisplayOnly: true,
            agentSegment: !final,
            agentFinal: final,
            ...(commentary ? { agentCommentary: true } : {})
        };
        chat.messages.push(message);
        if (replaces) {
            // The final render moves the visible copy after any intervening tools.
            replaces.hidden = true;
        } else {
            appendMessageToUI("assistant", content, model, final, message.reasoning, [], [], "", {
                completedAt: message.completedAt,
                agentFinal: final,
                agentSegment: !final,
                agentMessage: true,
                voiceMessage: message,
                voiceMessageKey: window.getTextVoiceMessageKey?.(chat.id, chat.messages.length - 1)
            });
        }
        chat.updatedAt = Date.now();
        persistAgentChats();
        return message;
    }

    function appendAgentFailure(chat, text, model) {
        const message = { role: "assistant", content: text, model, agentDisplayOnly: true,
            agentRecovery: true, agentFinal: true, failed: true };
        chat.messages.push(message);
        appendMessageToUI("assistant", text, model, true, "", [], [], "", {
            agentFinal: true, agentMessage: true, failed: true
        });
        chat.updatedAt = Date.now();
        persistAgentChats();
        return message;
    }

    // Returned by the resolver when the user stopped the task mid-tool; the caller
    // must abort the loop without recording a result.
    const STOP_SENTINEL = Symbol("agent-stop");

    function prepareAgentToolMessage(chat, call) {
        const message = {
            role: "tool",
            name: call.name,
            toolName: call.name,
            arguments: call.name === "computer_use" ? { action: String(call.arguments?.action || "").slice(0, 40) } : (call.arguments || {}),
            status: "running",
            content: "",
            toolId: `${chat.id}-${Date.now()}-${agentToolSequence += 1}`
        };
        if (call.name === "run_shell") message.executionId = `${chat.id}-${Date.now()}-${agentToolSequence += 1}`;
        chat.messages.push(message);
        appendLiveAgentActivity(message);
        if (call.name === "ask_user_question") endAgentActivityBlock();
        persistAgentChats();
        return message;
    }

    async function resolveAgentToolResult(chat, call, message, desktopFrameId) {
        if (call.name === "ask_user_question") {
            const questions = getAgentQuestions(message.arguments);
            if (!questions.length) return { success: false, error: "Each question must contain question text in the question field." };
            activeToolMessages.add(message);
            updateAgentToolMessageUI(message);
            const result = await requestAgentUserQuestion(questions, message);
            return agentStopRequested ? STOP_SENTINEL : result;
        }
        activeToolMessages.add(message);
        updateAgentToolMessageUI(message);
        if (call.name === "computer_use") {
            return window.AgentComputerUse?.execute(chat.id, call.arguments, desktopFrameId) ??
                { success: false, error: "Computer Use is disabled for this session." };
        }
        if (call.name === "update_plan") {
            return handleUpdatePlan(chat, call.arguments || {});
        }
        if (call.name === "wait") {
            const seconds = call.arguments?.seconds;
            if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30) {
                return { success: false, error: "seconds must be a number from 1 to 30." };
            }
            try {
                return await new Promise(resolve => {
                    const timer = setTimeout(() => resolve({ success: true, seconds }), seconds * 1000);
                    cancelAgentWait = () => {
                        clearTimeout(timer);
                        resolve(STOP_SENTINEL);
                    };
                });
            } finally {
                cancelAgentWait = null;
            }
        }
        if (call.name === "run_shell" || call.name === 'start_process') {
            const command = String(call.arguments?.command || "");
            if (!command.trim()) return { success: false, error: "command is required" };
            if (agentCommandMode !== "yolo") {
                const alwaysAsk = agentCommandMode === "ask";
                const policy = alwaysAsk ? { allowed: false } : await window.electronAPI.checkAgentCommand(command);
                if (agentStopRequested) return STOP_SENTINEL;
                if (!policy.allowed) {
                    const decision = await requestAgentCommandApproval(command, message, alwaysAsk);
                    if (agentStopRequested) return STOP_SENTINEL;
                    if (decision === "reject") {
                        return { success: false, rejected: true, error: `[${command}]被用户拒绝，尝试更换方法。` };
                    }
                    if (!alwaysAsk && decision === "always" && policy.suggestedPrefix) {
                        await window.electronAPI.addAgentAllowedCommand(policy.suggestedPrefix);
                        if (agentStopRequested) return STOP_SENTINEL;
                    }
                }
            }
            if (call.name === 'start_process') return window.electronAPI.executeAgentTool({ chatId:chat.id,name:call.name,arguments:call.arguments || {} });
            const startedAt = Date.now();
            const progress = { stdoutBytes: 0, stderrBytes: 0, elapsedMs: 0 };
            agentShellProgressByExecution.set(message.executionId, progress);
            const progressTimer = setInterval(() => {
                progress.elapsedMs = Date.now() - startedAt;
                updateAgentShellProgressUI(message);
            }, 250);
            try {
                return await window.electronAPI.executeAgentTool({
                    chatId: chat.id,
                    name: call.name,
                    arguments: call.arguments || {},
                    executionId: message.executionId,
                    timeoutMs: getAgentShellTimeoutMs()
                });
            } finally {
                clearInterval(progressTimer);
                agentShellProgressByExecution.delete(message.executionId);
            }
        }
        if (call.name === "_claude_insert_text") return handleClaudeInsertText(chat, call.arguments || {});
        if (call.name === "_claude_undo_edit") {
            return { success: false, error: "undo_edit is not supported in this environment. Use edit_file to manually revert the previous change by swapping old_text and new_text." };
        }
        if (call.name === "_codex_apply_patch") {
            const patch = String(call.arguments?.input || call.arguments?.patch || call.arguments?.diff || "");
            if (!patch.trim()) {
                return { success: false, error: "apply_patch input is empty. Provide a patch containing *** Begin Patch sections, or use edit_file / multi_edit_file instead." };
            }
            return window.electronAPI.executeAgentTool({
                chatId: chat.id,
                name: "apply_patch",
                arguments: { input: patch }
            });
        }
        let documentAttachment;
        if (call.name === "view_document_page" && call.arguments?.attachment_id && !call.arguments.path) {
            const id = call.arguments.attachment_id;
            const attachment = chat.messages.filter(item => item.role === "user")
                .flatMap(item => item.attachments || []).find(item => item.documentAttachmentId === id);
            const file = attachment && await agentResultStore.get(id, "documents");
            if (!file) {
                return { success: false, error: "The original attachment is unavailable. Attach it again or provide a workspace path." };
            }
            documentAttachment = { name: attachment.name, bytes: new Uint8Array(await file.arrayBuffer()) };
            if (agentStopRequested) return STOP_SENTINEL;
        }
        const toolArguments = call.name === "view_image"
            ? { ...(call.arguments || {}), detail: call.arguments?.detail || localStorage.getItem("agent_view_image_detail") || "medium" }
            : (call.name === "web_search"
                ? { ...(call.arguments || {}), engine: call.arguments?.engine || localStorage.getItem("agent_search_engine") || "" }
                : (call.arguments || {}));
        return window.electronAPI.executeAgentTool({
            chatId: chat.id,
            name: call.name,
            arguments: toolArguments,
            ...(documentAttachment ? { documentAttachment } : {})
        });
    }

    function getAgentQuestions(args) {
        return ToolCallNormalizer.normalizeUserQuestions(args);
    }

    function addAgentQuestionOption(field, name, { label, description }) {
        const choice = document.createElement("div");
        choice.className = "agent-question-choice";
        const option = document.createElement("label");
        option.className = "agent-question-option";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = name;
        radio.value = label;
        const text = document.createElement("span");
        text.textContent = label;
        if (description) {
            const detail = document.createElement("small");
            detail.textContent = description;
            text.append(detail);
        }
        option.append(radio, text);
        choice.append(option);
        field.append(choice);
        return { choice, radio };
    }

    function addAgentQuestionField(form, question, headingId) {
        const field = document.createElement("fieldset");
        const heading = document.createElement("h4");
        heading.className = "agent-card-heading";
        heading.id = headingId;
        heading.textContent = question.question;
        field.setAttribute("aria-labelledby", headingId);
        field.append(heading);
        form.append(field);

        const custom = document.createElement("input");
        custom.className = "agent-question-input";
        custom.type = "text";
        I18N.bind(custom, "placeholder", "输入你的回答…");
        custom.setAttribute("aria-labelledby", headingId);
        if (!question.options.length) {
            field.append(custom);
            return { field, custom, manual: null };
        }

        const radios = question.options.map(option => addAgentQuestionOption(field, headingId, option).radio);
        radios[0].checked = true;
        const { choice, radio: manual } = addAgentQuestionOption(field, headingId, { label: I18N.t("手动输入") });
        custom.hidden = true;
        choice.append(custom);
        field.addEventListener("change", event => {
            if (event.target.type === "radio") custom.hidden = !manual.checked;
        });
        manual.addEventListener("click", event => {
            if (event.detail > 0 && manual.checked) {
                custom.hidden = false;
                custom.focus();
            }
        });
        return { field, custom, manual };
    }

    function createAgentQuestionAnswerRow(questions, result) {
        if (result?.success === false || (!result?.cancelled && !result?.answers)) return null;
        const row = document.createElement("div");
        row.className = "chat-row agent-question-row";
        const card = document.createElement("div");
        card.className = "detail-surface agent-interaction-card agent-question-answer";
        for (const question of questions) {
            const entry = document.createElement("div");
            const heading = document.createElement("h4");
            heading.textContent = question.question;
            const answer = document.createElement("p");
            answer.textContent = result.cancelled ? I18N.t("已取消") : (result.answers[question.id] ?? "");
            entry.append(heading, answer);
            card.append(entry);
        }
        row.append(card);
        return row;
    }

    function appendAgentQuestionAnswerToUI(message, wrapper) {
        if (pendingAgentQuestion?.message.toolId === message.toolId) {
            wrapper.append(pendingAgentQuestion.row);
            return;
        }
        const questions = getAgentQuestions(toolArguments(message));
        const row = questions.length ? createAgentQuestionAnswerRow(questions, message.result) : null;
        if (row) wrapper.append(row);
    }

    function requestAgentUserQuestion(questions, message) {
        const form = document.createElement("form");
        form.className = "detail-surface agent-interaction-card agent-question";
        const controls = questions.map((question, index) => addAgentQuestionField(form, question, `agent-question-${message.toolId}-${index}`));
        const error = document.createElement("p");
        error.className = "agent-question-error";
        error.setAttribute("role", "alert");
        const actions = document.createElement("div");
        actions.className = "agent-card-actions agent-question-actions";
        actions.innerHTML = `<button type="button" data-i18n="取消">${I18N.escape(I18N.t("取消"))}</button><button type="submit" class="agent-card-primary" data-i18n="提交答案">${I18N.escape(I18N.t("提交答案"))}</button>`;
        const [cancel, submit] = actions.children;
        form.append(error, actions);
        bindAgentCardSubmitShortcut(form, submit);
        const questionRow = document.createElement("div");
        questionRow.className = "chat-row agent-question-row";
        questionRow.append(form);
        const block = liveToolBlocks.get(message);
        if (block?.isConnected) block.after(questionRow);
        else document.getElementById("messages-wrapper").append(questionRow);
        pendingAgentQuestion = { message, row: questionRow };
        placeAgentTaskFooter();
        fadeInAgentCard(questionRow);
        return new Promise(resolve => {
            agentQuestionResolver = result => {
                agentQuestionResolver = null;
                const answer = !agentStopRequested && createAgentQuestionAnswerRow(questions, result);
                void dismissAgentCard(questionRow, answer).then(() => {
                    pendingAgentQuestion = null;
                    resolve(result);
                });
            };
            cancel.onclick = () => agentQuestionResolver?.({ success: true, cancelled: true, answers: {} });
            form.oninput = () => { error.textContent = ""; };
            form.onsubmit = event => {
                event.preventDefault();
                const answers = [];
                for (const [index, { field, custom, manual }] of controls.entries()) {
                    const checked = field.querySelector("input:checked");
                    const value = !manual || checked === manual ? custom.value.trim() : checked?.value;
                    if (!value) {
                        I18N.bind(error, "textContent", "请回答每个问题，或取消本次询问。");
                        (custom.hidden ? field.querySelector("input") : custom).focus();
                        return;
                    }
                    answers.push([questions[index].id, value]);
                }
                agentQuestionResolver?.({ success: true, answers: Object.fromEntries(answers) });
            };
            window.AIUIEnhancements?.notifyQuestion(questions[0].question);
            revealAgentCard(form, form.querySelector("input:checked, input[type=text]:not([hidden])"));
        });
    }

    function recordAgentActivity(chat, toolName, message) {
        if (!chat?.agentEnabled) return;
        const stats = window.AgentActivity?.applyToolActivity(chat, toolName, message);
        if (!stats) return;
        chat.updatedAt = Date.now();
        window.AIUIEnhancements?.refreshAgentSidebar?.();
    }

    async function finalizeAgentToolResult(chat, call, message, result) {
        const skillBody = call.name === "load_skill" && result?.success && result.content;
        if (skillBody) {
            const { content, ...metadata } = result;
            result = metadata;
        }
        message.result = result || { success: false, error: "tool did not return a result" };
        if (message.result.displayDiff) {
            message.displayDiff = message.result.displayDiff;
            delete message.result.displayDiff;
        }
        message.status = message.result.success === false || (call.name === "run_shell" && message.result.exitCode !== 0) ? "error" : "done";
        recordAgentActivity(chat, call.name, message);
        message.content = skillBody || (message.result.rejected
            ? String(message.result.error || "")
            : JSON.stringify(message.result));
        await persistAgentToolMessage(chat, message);
        updateAgentToolMessageUI(message);
    }

    async function executeAgentToolBatch(chat, items, desktopFrameId, hasOtherCalls) {
        if (window.AgentComputerUse?.active(chat.id) &&
            items.length > 1 && items.some(item => item.call.name === "computer_use")) {
            for (const { call, message } of items) {
                await finalizeAgentToolResult(chat, call, message, { success: false, input_status: "not_sent",
                    error: "A reply with computer_use must contain exactly one tool call. Inspect the screenshot and send one next action." });
            }
            return !agentStopRequested;
        }
        const execute = async item => {
            if (agentStopRequested) return false;
            let result;
            try {
                result = await resolveAgentToolResult(chat, item.call, item.message, desktopFrameId);
            } catch (error) {
                if (agentStopRequested) return false;
                result = { success: false, error: String(error?.message || error),
                    hint: "The tool did not return a result. Check the current state before retrying any operation with side effects." };
            }
            if (result === STOP_SENTINEL) return false;
            await finalizeAgentToolResult(chat, item.call, item.message, result);
            return !agentStopRequested;
        };
        return AgentProtocol.runToolBatch(items, execute, hasOtherCalls);
    }

    function handleUpdatePlan(chat, args) {
        const plan = Array.isArray(args.plan) ? args.plan : [];
        const explanation = String(args.explanation || "");
        const sanitized = plan.map(item => ({
            step: String(item?.step || ""),
            status: ["pending", "in_progress", "completed"].includes(item?.status) ? item.status : "pending"
        })).filter(item => item.step);
        const inProgressCount = sanitized.filter(item => item.status === "in_progress").length;
        if (inProgressCount > 1) {
            return { success: false, error: `at most one plan step may be in_progress, got ${inProgressCount}` };
        }
        agentPlansByChat.set(chat.id, { explanation, steps: sanitized, updatedAt: Date.now() });
        // Mirror onto the chat so the plan survives a reload instead of living only
        // in this tab's memory.
        chat.agentPlan = { explanation, steps: sanitized, updatedAt: Date.now() };
        persistAgentChats();
        return { success: true, explanation, plan: sanitized, stepCount: sanitized.length };
    }

    async function handleClaudeInsertText(chat, args) {
        const filePath = String(args.path || "");
        const insertLine = Number(args.insert_line) || 0;
        const insertText = String(args.insert_text || "");
        if (!filePath) return { success: false, error: "path is required" };
        try {
            const readResult = await window.electronAPI.executeAgentTool({
                chatId: chat.id,
                name: "read_file_range",
                arguments: { path: filePath, start_line: 1, end_line: 1000000 }
            });
            if (!readResult?.success) return readResult;
            const content = String(readResult.content || "");
            const lines = content.split(/\r?\n/);
            const insertIndex = Math.max(0, Math.min(insertLine, lines.length));
            const before = lines.slice(0, insertIndex).join("\n");
            const after = lines.slice(insertIndex).join("\n");
            const newContent = before + (before ? "\n" : "") + insertText + (after ? "\n" : "") + after;
            return await window.electronAPI.executeAgentTool({
                chatId: chat.id,
                name: "write_file",
                arguments: { path: filePath, content: newContent }
            });
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    function getAgentPlanLines(chat) {
        const plan = agentPlansByChat.get(chat.id);
        if (!plan || !Array.isArray(plan.steps)) return [];
        const lines = [];
        if (plan.explanation) lines.push({ type: "output", text: plan.explanation });
        plan.steps.forEach((step, index) => {
            const marker = step.status === "completed" ? "[x]" : step.status === "in_progress" ? "[>]" : "[ ]";
            lines.push({ type: step.status === "completed" ? "output" : step.status === "in_progress" ? "error" : "output", text: `${marker} ${index + 1}. ${step.step}` });
        });
        return lines;
    }

    function readAgentPlanResult(content) {
        try {
            const result = JSON.parse(content);
            if (result?.success === true && Array.isArray(result.plan)) return result;
        } catch (_) { /* legacy tool output can be plain text */ }
        return null;
    }

    function hasUnfinishedAgentPlan(messages) {
        // A saved plan can outlive its task. Only trust a successful plan update in this turn.
        for (let index = messages.length - 1; index >= 0; index -= 1) {
            const message = messages[index];
            if ((message?.role === "user" && !message.hidden) || message?.agentFinal) break;
            if (message?.role !== "tool" || (message.toolName || message.name) !== "update_plan") continue;
            const result = message.result || readAgentPlanResult(message.content);
            if (result?.success === true && Array.isArray(result.plan)) {
                return result.plan.some(step => step?.status === "pending" || step?.status === "in_progress");
            }
        }
        return false;
    }

    function reportsAgentBlocker(text) {
        return text.split(/[。！？!?\n，,]+|\.\s+/).some(sentence => {
            const statement = sentence.trim().replace(/^(?:[-*]\s+)?(?:\*\*)?/, "");
            return /^(?:(?:我(?:们)?\s*)?(?:(?:目前|暂时|现在)\s*)?(?:无法|不能|没法)\s*(?:继续|完成(?:该|这项|此)?任务)|(?:任务|执行)(?:已|目前)?(?:受阻|被阻塞))/.test(statement)
                || /^(?:(?:I|we)\s+(?:(?:cannot|can['’]t|(?:am|are) unable to)\s+(?:continue|proceed|complete (?:this|the) task)|(?:am|are) blocked)|(?:I['’]m|we['’]re) (?:blocked|unable to (?:continue|proceed))|(?:the task|execution) is blocked)\b/i.test(statement);
        });
    }

    function agentPlanMatchesResult(plan, result) {
        return result && Array.isArray(plan?.steps) && (plan.explanation || "") === (result.explanation || "")
            && plan.steps.length === result.plan.length
            && plan.steps.every((step, index) =>
                step.step === result.plan[index]?.step && step.status === result.plan[index]?.status);
    }

    function formatAgentPlanForContext(plan) {
        const steps = Array.isArray(plan?.steps) ? plan.steps : [];
        if (!steps.length) return "";
        const lines = steps.map((step, index) => {
            const marker = step.status === "completed" ? "[x]" : step.status === "in_progress" ? "[>]" : "[ ]";
            return `${marker} ${index + 1}. ${String(step.step || "")}`;
        });
        const explanation = String(plan?.explanation || "").trim();
        return [
            "Current Task Plan",
            "",
            explanation,
            lines.join("\n"),
            "",
            "Keep this plan accurate: mark a step in_progress before starting it and completed only once it is verified. Use update_plan to revise it whenever the plan changes."
        ].filter(part => part !== "").join("\n");
    }

    function getAgentOutputIssue(result, parsed, { badToolName, missingToolCalls, responseText, receivedTextLength }) {
        if (result.completion.tokenLimited) return "output_token_limit";
        if (result.completion.incomplete) return "incomplete_response";
        if (badToolName) return "invalid_tool_name";
        if (parsed.hasMalformedToolCall) return "malformed_protocol";
        if (missingToolCalls) return "missing_tool_calls";
        if (responseText || result.completion.endTurn === false || parsed.nonFinal) return null;
        if (receivedTextLength) return "filtered_response";
        return result.reasoning ? "reasoning_without_output" : "empty_response";
    }

    async function requestAgentProtocolCorrection(chat, rawText, issue) {
        rawText = AgentProtocol.stripNonFinalReplyMarker(rawText);
        const malformedProtocol = issue === "malformed_protocol";
        const evidence = malformedProtocol && typeof ToolCallNormalizer.extractToolCallEvidence === "function"
            ? ToolCallNormalizer.extractToolCallEvidence(rawText)
            : "";
        const knownRecovery = !malformedProtocol && {
            issue,
            location: ["invalid_tool_name", "missing_tool_calls", "incomplete_response"].includes(issue) ? "agent task" : "assistant output",
            suggestion: {
                incomplete_response: "接口返回的上一轮回复不完整。请重新发出完整的工具调用，或补全尚未输出的实际结果。",
                invalid_tool_name: "工具名必须是工具定义中的标识符，例如 grep_files。请勿把工具结果复制到工具名。若已有足够信息，请直接输出最终答复。",
                missing_tool_calls: "接口标记上一轮需要调用工具，但未收到可执行调用。请重新输出完整的工具调用。",
                output_token_limit: "输出受到服务长度限制；减少重复思考并继续提供尚未输出的实际结果。",
                reasoning_without_output: "思考已接收，但正文和可执行工具均为空；请在实际输出通道提供答案或调用工具。",
                filtered_response: "上一轮正文清理后为空。请提供完整的用户可见答复，或发出有效的下一次工具调用。",
                empty_response: "尚未收到可显示的正文或可执行工具；请提供实际输出。"
            }[issue]
        };
        const diagnostics = knownRecovery || (typeof ToolCallNormalizer.diagnoseToolCallResponse === "function"
            ? ToolCallNormalizer.diagnoseToolCallResponse(rawText)
            : {
                issue: evidence ? "malformed_or_unsupported_tool_call" : "no_tool_call",
                location: evidence ? "tool-call fragment" : "response",
                suggestion: "Return a complete standalone JSON tool call using the exact local tool name and argument schema."
            });
        const errorText = [
            malformedProtocol ? "Agent 协议诊断：模型返回内容未能执行。请根据以下诊断修复后重试。" : "Agent 执行状态提示：请根据当前实际结果继续完成任务。",
            issue === "reasoning_without_output" ? "上一轮只返回了思考，没有实际正文或工具调用。不要继续仅在思考通道讨论计划；请在实际正文通道输出用户所需的答案，必要时发出真实工具调用。" : "",
            issue === "output_token_limit" ? "服务返回了输出长度限制标记。请减少重复思考，继续输出尚未提供的实际答案；不要把被截断的输出当成已完成。" : "",
            "下一轮必须产生实际用户可见的结果或可执行工具输出。思考中的工具意图不会被执行，思考本身也不会替代最终答案。",
            `错误类型：${diagnostics.issue}`,
            `错误位置：${diagnostics.location}`,
            `修复建议：${diagnostics.suggestion}`,
            malformedProtocol ? (evidence ? `本次错误的工具调用具体内容：\n${evidence}` : `本次模型原始响应：\n${String(rawText || "").trim().slice(0, 4000) || "（空响应）"}`) : ""
        ].filter(Boolean).join("\n\n");
        chat.messages.push({
            role: "tool",
            name: "agent_protocol",
            toolName: "agent_protocol",
            arguments: {},
            hidden: true,
            status: "done",
            result: { success: true, protocolCorrection: true, error: errorText, diagnostics, evidence },
            content: errorText,
            toolId: `${chat.id}-${Date.now()}-${agentToolSequence += 1}`
        });
        const message = chat.messages[chat.messages.length - 1];
        await persistAgentToolMessage(chat, message);
    }

    async function requestAgentLoop(model, chat, options = {}) {
        if (!chat?.agentEnabled) return options.onReady?.(false);
        if (!options.computerUseId) options.computerUseId = window.AgentComputerUse?.selection(chat.id);
        if (isAgentTaskRunning()) {
            options.onReady?.(false);
            return;
        }
        // Reserve the active chat before awaiting IPC so a second send or chat
        // switch cannot start a competing task during workspace validation.
        agentTaskChatId = chat.id;
        agentTaskPreparing = true;
        agentStopRequested = false;
        isGenerating = true;
        if (typeof updateSettingsLocks === "function") updateSettingsLocks();
        let workspaceReady = false;
        try { workspaceReady = await refreshAgentWorkspace(chat); }
        catch (error) { appendLog("error", I18N.t("Agent 工作区检查失败：{}", (error.message))); }
        if (!workspaceReady || agentStopRequested || currentAgentChat() !== chat) {
            if (currentAgentChat() === chat) consumeAgentMessages(chat);
            agentTaskChatId = null;
            agentTaskPreparing = false;
            isGenerating = false;
            if (typeof updateSettingsLocks === "function") updateSettingsLocks();
            options.onReady?.(false);
            return;
        }
        agentTaskPreparing = false;
        if (options.onReady?.(true) === false) {
            agentTaskChatId = null;
            isGenerating = false;
            if (typeof updateSettingsLocks === "function") updateSettingsLocks();
            return;
        }
        startAgentTaskTimer();
        chat.agentModel = model;
        window.AIUIEnhancements?.taskStart(chat);
        document.getElementById("stop-btn")?.classList.remove("hidden");
        const outputRetries = new Map();
        let completed = false;
        let memoryAllowed = !chat.messages.findLast(message => message?.role === "user")?.agentGatewaySource;
        let pendingMemoryCalls = [];
        let memoryFollowup = false;
        let planFollowup = false;
        const retainedPlanProgress = new Map();
        let autoRead;
        const resetUserTurn = gatewayInput => {
            if (gatewayInput) memoryAllowed = false;
            autoRead?.finish(true);
            autoRead = window.beginAutoReadTurn?.(chat);
            pendingMemoryCalls = [];
            memoryFollowup = false;
            planFollowup = false;
            retainedPlanProgress.clear();
            outputRetries.clear();
        };
        const recoverOutput = async (issue, result) => {
            const { limit, reason } = OUTPUT_RECOVERY_POLICIES[issue];
            const retries = outputRetries.get(issue) ?? 0;
            if (retries >= limit) {
                const code = result.completion.incompleteReason || result.completion.finishReason;
                const detail = issue === "incomplete_response" && /^[\w-]{1,60}$/.test(code || "") ? `（${code}）` : "";
                appendAgentFailure(chat, `${reason}${detail}，已尝试修复 ${limit} 次仍未恢复，本轮任务未完成。`, model);
                return false;
            }
            outputRetries.set(issue, retries + 1);
            await requestAgentProtocolCorrection(chat, result.text, issue);
            return true;
        };
        const commitMemory = answer => {
            if (!memoryAllowed || agentStopRequested || !pendingMemoryCalls.length || !window.AIUIMemory?.isEnabled()) return;
            try {
                const results = window.AIUIMemory.applyCalls(pendingMemoryCalls);
                const activity = window.AIUIMemory.summarizeResults(results);
                if (activity) answer.memoryActivity = activity;
            } catch (_) { appendLog("warn", I18N.t("无法保存本轮 Agent 记忆")); }
        };
        const appendSpokenAgentText = (content, final, commentary = false, replaces = null) => {
            const message = appendAgentVisibleText(chat, content, model, { final, commentary, replaces });
            if (message && autoRead && !replaces) {
                autoRead.update(message, window.getTextVoiceMessageKey(chat.id, chat.messages.length - 1));
            }
            return message;
        };
        resetUserTurn();
        let queuedCount = 0;
        let latestExchangeStart;
        const claudeRoute = { nativeUnavailable: false };
        const preview = createAgentTextPreview(model, retainedPlanProgress);
        try {
            await window.agentHistoryReady;
            if (agentStopRequested) return;
            if (options.computerUseId && !await window.AgentComputerUse?.begin(chat.id, options.computerUseId)) {
                if (!agentStopRequested) appendAgentFailure(chat, I18N.t("无法开启电脑操控"), model);
                return;
            }
            while (!agentStopRequested) {
                preview.clear();
                const queued = consumeAgentMessages(chat);
                if (queued.count) resetUserTurn(queued.gatewayInput);
                queuedCount += queued.count;
                const reply = await requestAgentModelWithRetry(chat, model, preview, { memoryAllowed, memoryFollowup, planFollowup, queuedCount, claudeRoute, latestExchangeStart });
                if (!reply || agentStopRequested) continue;
                memoryFollowup = false;
                planFollowup = false;
                queuedCount = 0;
                latestExchangeStart = chat.messages.length;
                const { result, thinkingRow } = reply;
                const receivedTextLength = result.text.trim().length;
                const parseOptions = {
                    enhanced: localStorage.getItem('developer_mode') === 'true' && localStorage.getItem('enhanced_tool_parser') === 'true'
                };
                const originalText = result.text;
                result.text = stripRetiredToolCalls(stripAgentMemoryProtocol(originalText, parseOptions));
                completeAgentThinking(chat, model, thinkingRow, result);
                const nativeMemoryCalls = result.memoryCalls.filter(isAgentMemoryCall);
                const rawParsed = parseAgentModelReply(result, parseOptions);
                const badToolName = result.toolCalls.some(call => !hasAgentToolName(call))
                    || rawParsed.calls.some(call => !hasAgentToolName(call));
                const isExecutableCall = call => hasAgentToolName(call) && !AgentProtocol.isRetiredTool(call.name);
                const parsed = {
                    ...rawParsed,
                    calls: ToolCallNormalizer.canonicalizeToolCalls(rawParsed.calls).filter(isExecutableCall),
                    segments: rawParsed.segments.map(segment => segment.type === "tool_call"
                        ? { ...segment, call: ToolCallNormalizer.canonicalizeToolCall(segment.call) } : segment)
                        .filter(segment => segment.type !== "tool_call" || isExecutableCall(segment.call))
                };
                const commentarySegments = parsed.segments.filter(segment => segment.type === "text" && segment.commentary);
                const toolCount = parsed.calls.length + nativeMemoryCalls.length;
                if (toolCount > MAX_TOOL_CALLS_PER_RESPONSE) {
                    appendAgentFailure(chat, `单次模型回复包含 ${toolCount} 个工具调用，超过 ${MAX_TOOL_CALLS_PER_RESPONSE} 个上限。本批工具未执行，Agent 已停止。`, model);
                    break;
                }
                if (nativeMemoryCalls.length && !parsed.hasMalformedToolCall && !result.completion.incomplete) {
                    pendingMemoryCalls.push(...nativeMemoryCalls.slice(0, MAX_TOOL_CALLS_PER_RESPONSE - pendingMemoryCalls.length));
                    memoryFollowup = true;
                    if (!parsed.calls.length && !badToolName) {
                        preview.clear();
                        for (const segment of parsed.segments) {
                            if (segment.type === "text") appendSpokenAgentText(getAgentVisibleContent(segment.text), false, true);
                        }
                        outputRetries.clear();
                        continue;
                    }
                }
                const missingToolCalls = result.completion.expectsToolCalls && !parsed.calls.length && !nativeMemoryCalls.length;
                if (!parsed.calls.length || parsed.hasMalformedToolCall || result.completion.incomplete) {
                    preview.clear();
                    if (!parsed.hasMalformedToolCall) {
                        for (const segment of commentarySegments) appendSpokenAgentText(getAgentVisibleContent(segment.text), false, true);
                    }
                    const responseText = getAgentVisibleContent(parsed.text);
                    const outputIssue = getAgentOutputIssue(result, parsed, { badToolName, missingToolCalls, responseText, receivedTextLength });
                    const turnStillOpen = result.completion.endTurn === false;
                    if (outputIssue) {
                        if (receivedTextLength && !responseText) {
                            appendLog("debug", I18N.t("Agent 收到 {} 个正文字符，工具协议清理后无可显示正文（{}）", (receivedTextLength), (outputIssue)));
                        }
                        if (responseText) appendSpokenAgentText(responseText, false, turnStillOpen);
                        if (!(await recoverOutput(outputIssue, result))) break;
                        continue;
                    }
                    outputRetries.clear();
                    if (turnStillOpen || !responseText) {
                        if (responseText) appendSpokenAgentText(responseText, false, true);
                        continue;
                    }
                    const previousProgress = retainedPlanProgress.get(responseText);
                    if (!result.textParts?.some(part => part.phase === "final_answer")
                        && hasUnfinishedAgentPlan(chat.messages) && !reportsAgentBlocker(responseText)) {
                        if (!previousProgress) retainedPlanProgress.set(responseText, appendSpokenAgentText(responseText, false, true));
                        planFollowup = true;
                        continue;
                    }
                    const answer = appendSpokenAgentText(responseText, true, false, previousProgress);
                    finishAgentTaskTimer(chat, answer);
                    commitMemory(answer);
                    completed = true;
                    return;
                }
                outputRetries.clear();
                // Every tool turn feeds its results back to the model before completion.
                // Keep the preview visible while a plan-only reply is committed.
                if (parsed.calls.some(call => call.name !== "update_plan")) preview.clear();
                const pendingToolItems = [];
                for (const segment of parsed.segments) {
                    if (segment.type === "text") appendSpokenAgentText(getAgentVisibleContent(segment.text), false, segment.commentary);
                    else pendingToolItems.push({ call: segment.call, message: prepareAgentToolMessage(chat, segment.call) });
                }
                // Memory writes are deferred until the final answer, but still make this a mixed turn.
                const hasOtherCalls = nativeMemoryCalls.length > 0 || badToolName || result.text !== originalText
                    || result.toolCalls.some(isAgentMemoryCall) || rawParsed.calls.length !== pendingToolItems.length;
                if (!(await executeAgentToolBatch(chat, pendingToolItems, result.desktopFrameId, hasOtherCalls)) || agentStopRequested) {
                    for (const { message } of pendingToolItems) {
                        if (message.status !== "running") continue;
                        message.status = "interrupted";
                        updateAgentToolMessageUI(message);
                    }
                    return;
                }
                if (badToolName) await requestAgentProtocolCorrection(chat, "", "invalid_tool_name");
            }
        } catch (error) {
            preview.clear();
            autoRead?.finish(true);
            if (error?.name !== "AbortError" && !agentStopRequested) {
                window.AIUIEnhancements?.failed(chat);
                appendLog("error", I18N.t("Agent Loop 出错：{}", (error.message)));
                chat.messages.push({ role: "assistant", content: `Agent 执行失败：${error.message}`, model, agentFinal: true, failed: true });
                persistAgentChats();
            }
        } finally {
            await window.AgentComputerUse?.finish(chat.id, options.computerUseId);
            if (agentStopRequested) preview.clear();
            autoRead?.finish(agentStopRequested);
            hideVoiceNotification();
            if (agentStopRequested && !chat.messages.at(-1)?.agentFinal) {
                chat.messages.push({ role: "assistant", content: "Agent 已停止。", model, agentDisplayOnly: true, agentRecovery: true, agentSegment: true });
                persistAgentChats();
            }
            if (agentTaskStartedAt) finishAgentTaskTimer(chat);
            if (agentStopRequested) consumeAgentMessages(chat);
            if (typeof runPendingManualCompaction === "function") {
                agentModelController = new AbortController();
                if (agentStopRequested) agentModelController.abort();
                await runPendingManualCompaction(chat, agentModelController.signal);
                agentModelController = null;
            }
            abortController = null;
            isGenerating = false;
            agentTaskChatId = null;
            agentTaskPreparing = false;
            liveToolBlocks.clear();
            window.AIUIEnhancements?.taskEnd(chat, completed);
            persistAgentChats();
            if (typeof updateSettingsLocks === "function") updateSettingsLocks();
            document.getElementById("send-btn")?.classList.remove("hidden");
            document.getElementById("stop-btn")?.classList.add("hidden");
            renderChatHistory();
            await renderMessagesWithResolvedRefs(chat.messages).finally(preview.clear);
            updateAgentUIForChat(chat);
            if (!agentStopRequested && getQueuedAgentMessages(chat.id).length) {
                setTimeout(() => {
                    if (currentAgentChat() === chat && !isGenerating) void requestAgentLoop(model, chat);
                }, 0);
            }
        }
    }

    function submitGatewayAgentMessage(request = {}) {
        const chat = currentAgentChat();
        const text = typeof request.text === "string" ? request.text.trim() : "";
        const reject = error => Promise.resolve({ accepted: false, error });
        const expired = () => Number.isFinite(request.expiresAt) && Date.now() > request.expiresAt;
        if (expired()) return reject("消息投递已超时，请刷新后重试");
        if (request.device?.role !== "write") return reject("该设备没有追加消息权限");
        if (!chat?.agentEnabled || String(request.chatId || "") !== String(chat.id)) {
            return reject("电脑端当前会话已改变，请刷新后重试");
        }
        if (!text || text.length > 8000) return reject("消息须为 1 至 8000 个字符");
        if (contextCompactionRunning || isImageMode || window._audioChatRunning || window._desktopWorkRunning) {
            return reject("电脑端正在执行其他操作，请稍后重试");
        }
        if (window.preparingContext?.() || agentTaskPreparing || (isGenerating && !isAgentTaskRunning(chat.id))) {
            return reject("电脑端正在准备任务，请稍后重试");
        }
        if (agentStopRequested && isAgentTaskRunning(chat.id)) return reject("Agent 正在停止，请稍后重试");
        if (window.queuedAgentMessages.length >= 20) {
            return reject("待处理消息已达上限，请等待 Agent 处理");
        }
        const queueText = () => {
            if (window.AgentComputerUse?.active(chat.id)) window.interruptAgentComputerRequest();
            queueAgentMessage(chat, text, [], true);
            if (!chat.messages.length) {
                chat.title = text.slice(0, 20);
                setActiveChatTitle(chat);
            }
        };
        if (isAgentTaskRunning(chat.id)) {
            if (expired()) return reject("消息投递已超时，请刷新后重试");
            queueText();
            return Promise.resolve({ accepted: true, queued: true });
        }
        const model = document.getElementById("model-select")?.value;
        if (!model) return reject("请先在电脑端选择模型");
        // The original Agent queue consumes plain task text. It never touches the
        // local composer or interprets /compact, /canvas and other UI commands.
        return new Promise(resolve => {
            requestAgentLoop(model, chat, {
                onReady: ready => {
                    if (!ready) { resolve({ accepted: false, error: "电脑端工作区不可用或任务已取消" }); return; }
                    if (expired()) { resolve({ accepted: false, error: "消息投递已超时，请刷新后重试" }); return false; }
                    queueText();
                    resolve({ accepted: true, queued: false });
                    return true;
                }
            }).catch(() => resolve({ accepted: false, error: "电脑端未能启动 Agent 任务" }));
        });
    }

    function stopAgentTask() {
        agentStopRequested = true;
        if (agentTaskChatId && window.AgentComputerUse?.active(agentTaskChatId)) {
            void window.AgentComputerUse.release(agentTaskChatId);
        }
        cancelAgentWait?.();
        agentQuestionResolver?.({ success:true,cancelled:true,answers:{} });
        if (Array.isArray(window.queuedAgentMessages)) {
            let cancelled = 0;
            for (let index = window.queuedAgentMessages.length - 1; index >= 0; index -= 1) {
                const entry = window.queuedAgentMessages[index];
                if (entry && typeof entry === "object" && entry.gatewayChatId) {
                    window.queuedAgentMessages.splice(index, 1);
                    cancelled += 1;
                }
            }
            if (cancelled) {
                placeAgentTaskFooter();
                showVoiceNotification(I18N.t("已取消 {} 条待处理远程消息", (cancelled)), false, 3000);
            }
        }
        agentModelController?.abort();
        if (abortController) abortController.abort();
        for (const executionId of agentShellProgressByExecution.keys()) {
            window.electronAPI?.cancelAgentExecution?.(executionId).catch(() => {});
        }
        // Servers and watchers belong to the task that started them; stopping the
        // task must not leave them holding ports in the background.
        window.electronAPI?.stopAllAgentProcesses?.().catch(() => {});
        resolveAgentCommandApproval("reject");
        resolveAgentYoloWarning(false);
    }

    async function populateAgentSettings() {
        const toolPrompts = document.getElementById("agent-tool-prompt-default");
        const detailBehavior = document.getElementById("agent-detail-default-behavior");
        const shellTimeout = document.getElementById("agent-shell-timeout-seconds");
        const imageDetail = document.getElementById("agent-view-image-detail");
        const searchEngine = document.getElementById("agent-search-engine");
        const messageInsertion = document.getElementById("agent-message-insertion");
        if (toolPrompts) toolPrompts.value = expandToolPromptsByDefault() ? "expanded" : "collapsed";
        if (detailBehavior) detailBehavior.value = getAgentDetailDefaultBehavior();
        if (shellTimeout) shellTimeout.value = String(Math.round(getAgentShellTimeoutMs() / 1000));
        if (imageDetail) imageDetail.value = localStorage.getItem("agent_view_image_detail") || "medium";
        if (searchEngine) searchEngine.value = getAgentSearchEngine();
        if (messageInsertion) messageInsertion.value = getAgentMessageInsertion();
        if (!window.electronAPI?.getAgentCommandSettings) return;
        try {
            const settings = await window.electronAPI.getAgentCommandSettings();
            const additions = document.getElementById("agent-command-additions");
            if (additions) additions.value = (settings.additions || []).join("\n");
        } catch (error) {
            showVoiceNotification(I18N.t("Agent 命令设置读取失败：{}", (error.message)), true, 4000);
        }
    }

    async function saveAgentCommandSettings() {
        const detailBehavior = document.getElementById("agent-detail-default-behavior");
        const shellTimeout = document.getElementById("agent-shell-timeout-seconds");
        const imageDetail = document.getElementById("agent-view-image-detail");
        const searchEngine = document.getElementById("agent-search-engine");
        const messageInsertion = document.getElementById("agent-message-insertion");
        localStorage.setItem("agent_detail_default_behavior", detailBehavior?.value === "collapsed" ? "collapsed" : "expanded");
        const requestedSeconds = Number(shellTimeout?.value);
        const timeoutSeconds = Number.isFinite(requestedSeconds)
            ? Math.min(Math.max(Math.round(requestedSeconds), 5), 3600)
            : DEFAULT_AGENT_SHELL_TIMEOUT_SECONDS;
        localStorage.setItem("agent_shell_timeout_seconds", String(timeoutSeconds));
        localStorage.setItem("agent_view_image_detail", ["low", "medium", "high", "original"].includes(imageDetail?.value) ? imageDetail.value : "medium");
        localStorage.setItem("agent_search_engine", searchEngine?.value === "duckduckgo" ? "duckduckgo" : "bing");
        if (messageInsertion) localStorage.setItem("agent_message_insertion", messageInsertion.value === "interrupt" ? "interrupt" : "queue");
        if (!window.electronAPI?.saveAgentCommandAdditions) return;
        const additions = document.getElementById("agent-command-additions")?.value || "";
        try {
            await window.electronAPI.saveAgentCommandAdditions(additions);
        } catch (error) {
            showVoiceNotification(I18N.t("Agent 命令设置保存失败：{}", (error.message)), true, 4000);
        }
    }

    function initializeAgentUI() {
        if (window.electronAPI?.onAgentShellProgress) {
            agentShellProgressUnsubscribe = window.electronAPI.onAgentShellProgress(progress => {
                const current = agentShellProgressByExecution.get(progress?.executionId);
                if (!current) return;
                current.stdoutBytes = progress.stdoutBytes;
                current.stderrBytes = progress.stderrBytes;
            });
        }
        window.agentHistoryReady = hydrateAgentToolResults().then(() => {
            if (activeChatId) {
                const chat = chats.find(item => item.id === activeChatId);
                if (chat?.agentEnabled) return renderMessagesWithResolvedRefs(chat.messages);
            }
        });
        const chat = currentAgentChat();
        if (chat) updateAgentUIForChat(chat);
    }

    const originalOnload = window.onload;
    window.onload = async function (event) {
        if (typeof originalOnload === "function") await originalOnload(event);
        if (!new URLSearchParams(location.search).has('preferences')) {
            initializeAgentUI();
            window.finishContextStartup?.();
        }
    };

    window.isAgentTaskRunning = isAgentTaskRunning;
    window.persistAgentChats = persistAgentChats;
    window.stopAgentTask = stopAgentTask;
    window.interruptAgentComputerRequest = () => agentModelController?.abort();
    window.enterAgentMode = enterAgentMode;
    window.updateAgentUIForChat = updateAgentUIForChat;
    window.ensureAgentWorkspaceAvailable = refreshAgentWorkspace;
    window.resolveAgentCommandApproval = resolveAgentCommandApproval;
    window.onAgentCommandModeChange = onAgentCommandModeChange;
    window.resolveAgentWorkspaceTrust = resolveAgentWorkspaceTrust;
    window.resolveAgentYoloWarning = resolveAgentYoloWarning;
    window.appendAgentToolMessageToUI = appendAgentToolMessageToUI;
    window.appendAgentQuestionAnswerToUI = appendAgentQuestionAnswerToUI;
    window.captureAgentActivityView = captureAgentActivityView;
    window.endAgentActivityBlock = endAgentActivityBlock;
    window.appendResponseActivity = appendResponseActivity;
    window.appendResponseDuration = appendResponseDuration;
    window.appendAgentTaskDuration = appendAgentTaskDuration;
    window.placeAgentTaskFooter = placeAgentTaskFooter;
    window.appendAgentRoundSummaryUI = appendAgentRoundSummaryUI;
    window.appendAgentThinkingMessageToUI = appendAgentThinkingMessageToUI;
    window.populateAgentSettings = populateAgentSettings;
    window.saveAgentCommandSettings = saveAgentCommandSettings;
    window.requestAgentLoop = requestAgentLoop;
    window.getQueuedAgentMessageCount = chatId => getQueuedAgentMessages(chatId).length;
    window.queueAgentUserMessage = (chat, content, attachments) => {
        if (!chat || !isAgentTaskRunning(chat.id) || agentStopRequested) return false;
        queueAgentMessage(chat, content, attachments);
        return true;
    };
    window.buildAgentMessagesForContextEstimate = async (chat, model) => {
        const messages = await buildAgentMessages(chat, { model, estimateOnly: true });
        return window.AgentComputerUse?.prepareRequest(messages, chat.id, { includeImage: false }).messages ?? messages;
    };
    window.submitGatewayAgentMessage = submitGatewayAgentMessage;
    window.getAgentStoredResult = key => agentResultStore.get(key);
    window.storeAgentDocument = async file => {
        const id = crypto.randomUUID();
        return await agentResultStore.put(id, file, "documents") ? id : null;
    };
    window.clearCloudAgentHistory = () => agentPlansByChat.clear();
    window.restoreCloudAgentHistory = async () => {
        window.clearCloudAgentHistory();
        window.agentHistoryReady = hydrateAgentToolResults();
        await window.agentHistoryReady;
        const chat = chats.find(item => item.id === activeChatId);
        if (chat?.agentEnabled) await renderMessagesWithResolvedRefs(chat.messages, true);
    };
    // The gateway reads only the active reasoning text, never raw model payloads.
    window.getGatewayAgentThinkingState = () => agentLiveThinkingRow && agentTaskChatId ? {
        chatId: String(agentTaskChatId), id: agentLiveThinkingRow.gatewayThinkingId,
        reasoning: agentLiveThinkingRow.reasoningText,
        durationMs: Math.max(0, Date.now() - agentLiveThinkingRow.thinkingStartedAt), status: "running"
    } : null;
})();
