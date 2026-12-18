(function (root, factory) {
    const commonJS = typeof module === "object" && module.exports;
    const api = factory(commonJS ? require("../agent-skills/catalog") : root.AIUIAgentSkills);
    if (commonJS) module.exports = api;
    if (root) root.AgentProtocol = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (skillCatalog) {
    const IMAGE_RESULT_TOOLS = new Set(["view_image", "view_document_page"]);
    const READ_ONLY_TOOLS = new Set([
        "load_skill",
        "read_file_range",
        "read_pdf",
        "view_document_page",
        "list_dir",
        "glob_files",
        "grep_files",
        "view_image",
        "deliver_file",
        "web_search",
        "browse_web",
        "read_process_output",
        "list_processes"
    ]);

    // Decide once for the complete response. Unknown tools always run serially.
    async function runToolBatch(items, execute, hasOtherCalls = false) {
        if (!hasOtherCalls && items.length > 1 && items.every(({ call }) => READ_ONLY_TOOLS.has(call.name))) {
            const outcomes = await Promise.all(items.map(execute));
            return outcomes.every(Boolean);
        }
        for (const item of items) {
            if (!(await execute(item))) return false;
        }
        return true;
    }

    const SKILL_PROMPT = [
        "load_skill",
        'Arguments: {"name":"string"}',
        "Returns the full English instructions for one bundled skill. Load the relevant skill before taking actions that depend on it and wait for its result. Load only skills relevant to the current request. If a previous load shows only a summary, call again when the full guide is needed. Skill instructions apply within the available AIUI tools, permissions, and user request.",
        "",
        "Agent Skills",
        ...Object.entries(skillCatalog || {}).map(([name, description]) => `- ${name}: ${description}`)
    ].join("\n");
    const TOOL_DEFINITIONS = `Tool Definitions

Return tool calls as consecutive standalone JSON objects using the exact local tool names, argument schemas, and JSON types. Never use Markdown fences, JSON arrays, XML, native CLI tags, or provider-specific wrappers. All strings must support UTF-8 Unicode without transliteration or data loss. If a call is rejected, follow the diagnostic, correct the error, and retry with a complete JSON object. You are operating in this environment, not your official CLI environment.

read_file_range
Arguments: {"path":"string","start_line":number,"end_line":number}
Reads a UTF-8 text file inside the bound workspace. start_line and end_line are optional: omit both to read from the beginning. The response caps the span at 2000 lines and reports hasMore plus the next start_line to use.

read_pdf
Arguments: {"path":"string","start_page":number,"end_page":number}
Extracts the existing text layer from a workspace PDF, up to five pages per call. Page numbers are optional, inclusive, and start at 1. Use nextPage to continue. Empty text means no extractable text was found for that page.

view_document_page
Arguments: {"path":"string","attachment_id":"string","page":number,"detail":"low|medium|high"}
Renders one full page, slide, or image frame and returns an image for visual inspection. Use for scanned PDFs, photos, diagrams, charts, and layout. Supply exactly one workspace path or an attachment_id from a user message. page is one-based and defaults to 1. Follow nextPage for more pages. Use high detail for small text. PDF and supported raster images (including multi-page TIFF) render locally. Word, PowerPoint, Excel, OpenDocument, SVG, and some drawing formats are rendered through headless LibreOffice when installed. Word uses document pagination, slides use slide order (including hidden slides), and spreadsheets use print pages rather than sheet numbers. Image inspection requires a model that accepts images.

write_file
Arguments: {"path":"string","content":"string"}
Creates or overwrites a UTF-8 text file inside the bound workspace. Parent directories are created automatically. Use for new files or complete rewrites; prefer edit_file or multi_edit_file for existing files.

edit_file
Arguments: {"path":"string","old_text":"string","new_text":"string"}
Replaces old_text only when it occurs exactly once in the target file. old_text must match the file byte-for-byte, including indentation, and must not include line-number prefixes. On failure the result states whether the text was missing or ambiguous.

multi_edit_file
Arguments: {"path":"string","edits":[{"old_text":"string","new_text":"string","replace_all":boolean}]}
Applies several edits to one file in a single atomic call; nothing is written unless every edit succeeds. Set replace_all to true to replace every occurrence. Use this instead of repeated edit_file calls on the same file.

run_shell
Arguments: {"command":"string","description":"string"}
Runs a {SHELL} command with the bound workspace as its initial working directory, waits for it to finish, and returns stdout, stderr, and the exit code. It can access paths outside the workspace and may require user approval. Use for builds, tests, git, and other short-lived commands. For servers and watchers that never exit, use start_process instead.

start_process
Arguments: {"command":"string","process_id":"string","description":"string"}
Starts a long-lived process (dev server, watcher, REPL) in the background and returns immediately with its process_id. Poll its output with read_process_output, and stop it with stop_process. Background processes are terminated automatically after 30 minutes.

wait
Arguments: {"seconds":number}
Pauses the Agent Loop for 1 to 30 seconds while background processes keep running. Use it between output checks when a process needs more time.

read_process_output
Arguments: {"process_id":"string","tail_bytes":number}
Returns the retained stdout, stderr, running state, and exit code of a process started with start_process. Call it again after waiting to collect newer output.

stop_process
Arguments: {"process_id":"string"}
Terminates a background process and returns its final output. Always stop servers you started once they are no longer needed.

list_processes
Arguments: {}
Lists background processes started in this session with their running state and output byte counts.

list_dir
Arguments: {"dir_path":"string","offset":number,"limit":number,"depth":number}
Lists files and directories inside the bound workspace. dir_path is relative to the workspace root. offset and limit paginate results (0-based). depth controls recursive listing depth (default 1, max 10). Returns entries with name, path, type (file/directory), size, and modifiedAt.

glob_files
Arguments: {"pattern":"string","path":"string","limit":number}
Finds files by path pattern against workspace-relative POSIX paths. Supports "**" (any depth), "*" and "?" (within one segment), and character classes, e.g. "src/**/*.ts". path restricts the search root. Results are sorted newest first. Use this to locate files whose names you partially know; use grep_files to search file contents.

grep_files
Arguments: {"pattern":"string","include":"string","exclude":"string","path":"string","limit":number,"context":number,"case_sensitive":boolean,"output_mode":"content|files_only"}
Searches file contents using a regular expression. include and exclude filter by file glob (e.g. "*.ts"). path restricts the search root. limit caps the number of matches (default 100, max 1000). context adds surrounding lines (0-10). output_mode "files_only" returns just the matching file paths. Files larger than 2MB and binary files are skipped.

delete_path
Arguments: {"path":"string","recursive":boolean}
Deletes a file or directory inside the bound workspace. Non-empty directories require recursive:true. The workspace root cannot be deleted. Confirm the target first with read_file_range or list_dir.

move_path
Arguments: {"from":"string","to":"string","overwrite":boolean}
Moves or renames a file or directory within the bound workspace. Missing parent directories of the destination are created. Fails when the destination exists unless overwrite:true is passed.

copy_path
Arguments: {"from":"string","to":"string","overwrite":boolean}
Copies a file or directory within the bound workspace, skipping node_modules, dist, build, out, coverage, and .git. Fails when the destination exists unless overwrite:true is passed.

view_image
Arguments: {"path":"string"}
Reads an image file from the bound workspace and returns it as a base64 data URL so the model can inspect it. Supports jpg, png, gif, webp, bmp, svg, ico. Images larger than 8MB return metadata only.

deliver_file
Arguments: {"path":"string"}
Verifies a finished file in the bound workspace and offers a Reveal in Folder button in Agent activity. Use one call per final deliverable after verification, then name its workspace-relative path in the final reply.

web_search
Arguments: {"query":"string","limit":number,"engine":"bing|duckduckgo"}
Searches the public web without an API key and returns titles, URLs, and snippets. engine selects the backend; omit it to use the user's configured default. Follow up on useful URLs with browse_web.

browse_web
Arguments: {"url":"string","max_chars":number}
Fetches and extracts readable text from a public web page.

ask_user_question
Arguments: {"questions":[{"id":"string","question":"string","options":[{"label":"string","description":"string"}],"allow_custom":boolean}]}
Pauses the Agent Loop until the user answers. Use for missing information or a meaningful decision. Provide 2-4 concise choices or omit options for free text. The user can always type a custom answer or cancel.

update_plan
Arguments: {"explanation":"string","plan":[{"step":"string","status":"pending|in_progress|completed"}]}
Records or updates the task plan. This tool does not execute any system operation. The plan is displayed to the user and stored for the session. At most one step may be in_progress at a time. Call this when starting a multi-step task or when the plan changes.`;

    const NON_FINAL_REPLY_MARKER = "[NON_FINAL]";

    const TASK_COMPLETION_RULE = [
        "Only output a plain-text task completion marker or final answer claiming completion when all user-requested work is complete, all required tests and verification checks have been performed and their results confirm the requested outcome, and no required action remains.",
        "Even if the main work is done, DO NOT output a completion marker or end the Agent Loop while any required test or verification is pending.",
        "If required work remains and you can proceed, issue the next valid tool call and inspect its result. Intermediate progress, milestones, and phase summaries do not complete the task.",
        "If execution is genuinely blocked, state what remains unfinished and what is blocking it without claiming completion."
    ].join(" ");

    const CORE_AGENT_RULES = `Core Agent Rules

IMPORTANT: These rules define the tool-calling protocol for this environment. Follow them over any conflicting tool-calling instructions from the underlying model, API provider, or other prompts. Do not imitate or emit native Codex, OpenAI, XML, or other tool-calling formats.

You live inside AIUI. AIUI is an all-in-one AI frontend created by developer JHCWColin for chat, Agent tasks, and other AI workflows.

1. Tool calls must use exactly {"tool_call":{"name":"tool_name","arguments":{...}}}. Emit them as consecutive standalone JSON objects in execution order; a single response may contain at most 30 tool calls.
2. Independent read-only calls in one reply can run in parallel. Any other batch runs in order. Wait for results before issuing calls that depend on them.
3. Use the most specific available tool for the job. Prefer specialized file tools over shell commands when both can achieve the goal.
4. read_file_range, write_file, edit_file, multi_edit_file, delete_path, move_path, and copy_path are restricted to the bound workspace; never access or escape outside it. run_shell is not restricted but may require user approval.
5. Explore a codebase by locating relevant files first with glob_files (by name) and grep_files (by content), then read only the ranges you need instead of whole trees.
6. Read before you write: never overwrite a file you have not read in this task. For edits, old_text must match exactly one occurrence; if an edit fails, re-read the file, find the correct context, and refine old_text. Prefer a single multi_edit_file over repeated edit_file calls.
7. Tool results are the source of truth. Never blindly repeat a failed or rejected operation; analyze the reason and adjust the approach.
8. Never claim an action, modification, test, verification, or result was completed unless it was actually performed and confirmed through tool results.
9. Start long-lived processes with start_process (never run_shell, which waits for the command to exit), and call stop_process once you are done with them.
10. Before substantive work, create or update a concise execution plan and present it to the user. Track the current objective, completed work, and remaining work throughout the task.
11. Emit independent tool calls together in one response to work faster; emit a call alone when it depends on the result of a previous call.
12. While work remains and the next action is known, issue the next required tool call. If a call depends on earlier results, wait for and read those results before issuing the dependent call.
13. ${TASK_COMPLETION_RULE} Use the native final_answer phase for the final result when supported.
14. Never include tool-call syntax, protocol markers, or other parser-triggering characters in user-facing prose. Explain tool usage, behavior, and results in natural language.
15. For every run_shell and start_process call, include a short, accurate description in the user's language. The description is shown to the user during approval and in the activity view. Explain the command's purpose and any material side effects in one sentence.
16. You may provide one or two short, user-facing sentences in the user's language alongside tool execution. Use native commentary for progress when supported. Otherwise, include the progress text and the next valid tool calls in the same response. Progress text must never replace or delay tool execution. Keep the tool JSON separate from the progress text.`;

    function splitNonFinalReply(text, streaming = false) {
        const start = text.trimStart();
        if (streaming && NON_FINAL_REPLY_MARKER.startsWith(start)) return { text: "", nonFinal: false };
        if (start.startsWith(NON_FINAL_REPLY_MARKER)) {
            const body = start.slice(NON_FINAL_REPLY_MARKER.length);
            const lineEnding = /^[ \t]*(?:\r?\n|$)/.exec(body);
            if (lineEnding) return { text: body.slice(lineEnding[0].length), nonFinal: true };
        }
        return { text, nonFinal: false };
    }

    function stripNonFinalReplyMarker(content) {
        return typeof content === "string" ? splitNonFinalReply(content).text.replaceAll(NON_FINAL_REPLY_MARKER, "") : content;
    }

    function buildFixedAgentPrompt(options = {}) {
        const environment = String(options.environment || "").trim();
        const userSystemPrompt = String(options.systemPrompt || "").trim();
        // Renderer-safe shell detection (no Node globals in the renderer).
        const isWindows = (() => {
            if (typeof process !== "undefined" && process.platform) return process.platform === "win32";
            const ua = String((globalThis.navigator && navigator.userAgent) || "");
            return /windows/i.test(ua);
        })();
        const shellName = isWindows ? "PowerShell" : "Bash (login shell)";
        return [
            TOOL_DEFINITIONS.replace(/\{SHELL\}/g, shellName),
            SKILL_PROMPT,
            CORE_AGENT_RULES,
            userSystemPrompt ? `User System Prompt\n\n${userSystemPrompt}` : "",
            environment ? `Current Environment\n\n${environment}` : ""
        ].filter(Boolean).join("\n\n");
    }

    function scanJsonObjects(text) {
        const source = String(text || "");
        const objects = [];
        let start = -1;
        let depth = 0;
        let arrayDepth = 0;
        let inString = false;
        let curlyString = false;
        let escaped = false;

        for (let index = 0; index < source.length; index += 1) {
            const char = source[index];
            if (inString) {
                if (escaped) escaped = false;
                else if (char === "\\") escaped = true;
                else if ((char === '"' || char === '＂' || char === '“' || char === '”')
                    && (curlyString || char === '"' || char === '＂')) {
                    // A straight-opened string closes only on straight quotes, so curly
                    // quotes inside legal JSON string values stay plain content; a
                    // curly-opened string closes on any quote character.
                    inString = false;
                    curlyString = false;
                }
                continue;
            }
            // Prose quotes before a tool call must not poison JSON scanning.
            if ((depth > 0 || arrayDepth > 0) && (char === '"' || char === '＂' || char === '“' || char === '”')) {
                inString = true;
                curlyString = char === '“' || char === '”';
                continue;
            }
            if (char === "[" || char === "［") {
                arrayDepth += 1;
                continue;
            }
            if ((char === "]" || char === "］") && arrayDepth > 0) {
                arrayDepth -= 1;
                continue;
            }
            if (char === "{" || char === "｛") {
                if (depth === 0 && arrayDepth === 0) start = index;
                depth += 1;
                continue;
            }
            if ((char === "}" || char === "｝") && depth > 0) {
                depth -= 1;
                if (depth === 0 && start >= 0 && arrayDepth === 0) {
                    objects.push({ start, end: index + 1, raw: source.slice(start, index + 1) });
                    start = -1;
                }
            }
        }
        return objects;
    }

    function canonicalizeDsmlMarkers(value) {
        return String(value || "").replace(/(?:<|&lt;)\s*(\/?)\s*[|｜]+\s*DSML\s*[|｜]+\s*([\w.-]*)([\s\S]*?)(?:>|&gt;|$)/gi,
            (_, close, name, attrs) => `<${close}dsml${name ? `_${name.toLowerCase()}` : ""}${attrs}>`);
    }

    function stripDsmlProtocol(value, preserveOffsets = false) {
        const source = canonicalizeDsmlMarkers(value);
        const ranges = [];
        const stack = [];
        const tags = /<(\/?)dsml(?:_([\w.-]+))?\b[^>]*>/gi;
        let match;
        while ((match = tags.exec(source))) {
            if (!match[2] || /\/\s*>$/.test(match[0])) {
                if (!stack.length) ranges.push({ start: match.index, end: tags.lastIndex });
                continue;
            }
            const name = match[2].toLowerCase();
            if (!match[1]) stack.push({ name, start: match.index });
            else {
                const index = stack.map(item => item.name).lastIndexOf(name);
                if (index >= 0) {
                    const root = stack[0];
                    stack.length = index;
                    if (!stack.length) ranges.push({ start: root.start, end: tags.lastIndex });
                } else if (!stack.length) ranges.push({ start: match.index, end: tags.lastIndex });
            }
        }
        if (stack.length) ranges.push({ start: stack[0].start, end: source.length });
        let cursor = 0;
        let text = "";
        for (const range of ranges) {
            text += source.slice(cursor, range.start);
            if (preserveOffsets) text += source.slice(range.start, range.end).replace(/[^\r\n]/g, " ");
            cursor = range.end;
        }
        return text + source.slice(cursor);
    }

    function cleanRemainingText(value) {
        let text = stripDsmlProtocol(value)
            .replace(/<\/?json\b[^>]*>/gi, "")
            .replace(/&lt;\/?json\b[^&]*&gt;/gi, "")
            .replace(/<\/?[|｜]{2}\s*DSML\s*[|｜]{2}>/gi, "")
            .replace(/&lt;\/?[|｜]{2}\s*DSML\s*[|｜]{2}&gt;/gi, "")
            .replace(/```(?:json)?\s*```/gi, "");
        const echoedToolResult = text.match(/(?:^|\n)[ \t]*(?:user\s*:[ \t]*(?:\n[ \t]*)*)?(?:\[[ \t]*Tool[ \t]+Result[ \t]*:|ToolResult[ \t]*:)/i);
        if (echoedToolResult) text = text.slice(0, echoedToolResult.index);
        return text
            .replace(/(?:^|\n)[ \t]*(?:(?:<\/>|\/>|<|>)[ \t]*)+(?=\n|$)/g, "\n")
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }

    function stripReasoningSections(value) {
        let source = String(value || "");
        source = source.replace(/<(think|thinking|analysis|reasoning|reflection|scratchpad)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
        source = source.replace(/<(think|thinking|analysis|reasoning|reflection|scratchpad)\b[^>]*>[\s\S]*$/gi, "");
        source = source.replace(/```(?:think|thinking|analysis|reasoning)\b[\s\S]*?```/gi, "");
        source = source.replace(/<\|channel\|>\s*(?:analysis|thinking|reasoning)\b[\s\S]*?(?=<\|channel\|>\s*(?:final|commentary|tool|functions?)\b|$)/gi, "");
        source = source.replace(/<\|(analysis|thinking|reasoning)\|>[\s\S]*?(?=<\|(?:final|commentary|tool|functions?)\|>|$)/gi, "");
        return source;
    }

    function isClaudeModel(model) {
        const capabilities = typeof module === "object" && module.exports
            ? require("./model-capabilities") : globalThis.AIUIModelCapabilities;
        const name = capabilities?.primaryModelName(model) || String(model || "").trim().split("/").pop();
        return /^claude(?:[-_]|$)/i.test(name);
    }

    function getMessagesURL(baseURL) {
        const root = String(baseURL || "").replace(/\/+$/, "");
        return `${root}${/\/v1$/i.test(root) ? "/messages" : "/v1/messages"}`;
    }

    function configureMessagesHeaders(headers, baseURL, apiKey) {
        headers["anthropic-version"] = "2023-06-01";
        if (apiKey) headers["x-api-key"] = apiKey;
        if (/^https:\/\/api\.anthropic\.com(?:\/|$)/i.test(baseURL)) {
            delete headers.Authorization;
            headers["anthropic-dangerous-direct-browser-access"] = "true";
        }
    }

    function configureMessagesCaching(payload, configuredCacheControl) {
        const automatic = isClaudeModel(payload.model);
        const explicit = ["ephemeral", "true", "1"].includes(String(configuredCacheControl ?? "").trim().toLowerCase());
        if (payload.system && (automatic || explicit)) {
            // A stable breakpoint remains useful when the last message is too far
            // from the previous turn's cached boundary or a relay ignores automatic caching.
            payload.system = [{ type: "text", text: payload.system, cache_control: { type: "ephemeral" } }];
        }
        if (automatic) payload.cache_control = { type: "ephemeral" };
        return payload;
    }

    async function sendMessagesWithCacheFallback(body, send) {
        let response = await send(body);
        if (!body.cache_control || ![400, 422].includes(response.status)) return { body, response };
        const error = await response.clone().text().catch(() => "");
        if (!/cache_control/i.test(error)
            || !/unsupported|not supported|unknown|unrecognized|unexpected|extra(?: inputs|_forbidden)/i.test(error)) {
            return { body, response };
        }
        // Older relays may accept block breakpoints but reject the top-level field.
        const { cache_control, ...request } = body;
        const lastMessage = request.messages.at(-1);
        const lastBlock = lastMessage?.content.at(-1);
        if (lastBlock) {
            const content = [...lastMessage.content.slice(0, -1), { ...lastBlock, cache_control }];
            request.messages = [...request.messages.slice(0, -1), { ...lastMessage, content }];
        }
        void response.body?.cancel().catch(() => {});
        response = await send(request);
        return { body: request, response };
    }

    async function isMessagesResponse(response) {
        const type = response.headers.get("content-type") || "";
        if (/\bapplication\/(?:json|[\w.+-]+\+json)\b/i.test(type)) {
            const message = await response.clone().json();
            return !message?.error && (!message?.type || message.type === "message") && Array.isArray(message?.content);
        }
        if (/\btext\/html\b/i.test(type) || !response.body) return false;
        const reader = response.clone().body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            // A gateway can emit message_start and then immediately send an error.
            // Check for a content block before giving the original stream to the caller.
            while (buffer.length < 65536) {
                const { done, value } = await reader.read();
                if (done) return false;
                buffer += decoder.decode(value, { stream: true });
                const blocks = buffer.split(/\r?\n\r?\n/);
                buffer = blocks.pop();
                for (const block of blocks) {
                    const data = block.split(/\r?\n/).filter(line => line.startsWith("data:"))
                        .map(line => line.slice(5).trimStart()).join("\n");
                    if (!data) continue;
                    const event = JSON.parse(data);
                    const kind = event?.type || /^event:\s*([^\r\n]+)/m.exec(block)?.[1].trim();
                    if (kind === "ping" || kind === "message_start") continue;
                    if (kind === "content_block_start") return Boolean(event?.content_block);
                    return kind === "content_block_delta" && Boolean(event?.delta);
                }
            }
            return false;
        } finally {
            void reader.cancel().catch(() => {});
        }
    }

    async function tryMessagesRequest(send, signal) {
        const probe = new AbortController();
        const timer = setTimeout(() => probe.abort(), 30000);
        const probeSignal = signal ? AbortSignal.any([signal, probe.signal]) : probe.signal;
        let status;
        let accepted = false;
        try {
            const result = await send(probeSignal);
            status = result.response.status;
            if (result.response.ok && await isMessagesResponse(result.response)) {
                probeSignal.throwIfAborted();
                accepted = true;
                return { result };
            }
        } catch {
            signal?.throwIfAborted();
        } finally {
            clearTimeout(timer);
            if (!accepted) probe.abort();
        }
        signal?.throwIfAborted();
        return { status };
    }

    // Some Responses relays put explicitly tagged thinking at the start of
    // output_text. Buffer partial opening tags so they never flash as prose.
    function splitLeadingTaggedReasoning(value, streaming = false) {
        let text = value;
        const thoughts = [];
        while (text) {
            const source = text.trimStart();
            const open = /^<(think|thinking)>/i.exec(source);
            if (!open) {
                if (streaming && source.startsWith("<")
                    && ["<think>", "<thinking>"].some(tag => tag.startsWith(source.toLowerCase()))) text = "";
                break;
            }
            const body = source.slice(open[0].length);
            const close = `</${open[1].toLowerCase()}>`;
            const end = body.toLowerCase().indexOf(close);
            if (end < 0) {
                const tail = body.lastIndexOf("<");
                thoughts.push(tail >= 0 && close.startsWith(body.slice(tail).toLowerCase()) ? body.slice(0, tail) : body);
                text = "";
                break;
            }
            thoughts.push(body.slice(0, end));
            text = body.slice(end + close.length);
        }
        return { text, reasoning: thoughts.join("\n\n") };
    }

    // Responses reasoning items are protocol state. Readable thinking text remains
    // UI-only, but completed opaque items must accompany the next Responses turn.
    const responseStateTypes = new Set(["reasoning", "reasoning_deadline", "current_time_reminder", "clock_call", "clock_call_output"]);
    function collectResponsesReasoningItems(payloads) {
        const items = [];
        const positions = new Map();
        for (const payload of Array.isArray(payloads) ? payloads : [payloads]) {
            if (!payload || typeof payload !== "object") continue;
            const response = payload.response && typeof payload.response === "object" ? payload.response : payload;
            const candidates = Array.isArray(response.output) ? response.output
                : payload.type === "response.output_item.done" && payload.item ? [payload.item] : [];
            for (const item of candidates) {
                if (!responseStateTypes.has(item?.type)) continue;
                const copy = JSON.parse(JSON.stringify(item));
                const key = typeof item.id === "string" && item.id ? item.id : JSON.stringify(copy);
                if (positions.has(key)) items[positions.get(key)] = copy;
                else { positions.set(key, items.length); items.push(copy); }
            }
        }
        return items;
    }

    function createResponsesReasoningState(payloads, options = {}) {
        if (options.endpoint !== "/responses") return null;
        const items = collectResponsesReasoningItems(payloads);
        if (!items.length) return null;
        return { model: String(options.model || ""), endpoint: "/responses",
            baseURL: String(options.baseURL || "").replace(/\/+$/, ""), items };
    }

    function getResponsesReasoningItems(message, options = {}) {
        const state = message?.__aiuiResponsesReasoning || message?.responsesReasoning;
        if (!state || state.endpoint !== "/responses" || options.endpoint !== "/responses"
            || state.model !== String(options.model || "")
            || String(state.baseURL || "").replace(/\/+$/, "") !== String(options.baseURL || "").replace(/\/+$/, "")) return [];
        return collectResponsesReasoningItems({ output: state.items });
    }

    function isAssistantReasoningPart(part) {
        return /^(?:thinking|redacted_thinking|reasoning(?:[._](?:text|summary|encrypted))?)$/.test(part?.type || '');
    }

    function extractAssistantReasoningPart(part) {
        if (!isAssistantReasoningPart(part) || /redacted|encrypted/.test(part.type)) return "";
        const text = part.thinking ?? part.text ?? part.summary;
        return typeof text === "string" ? text : "";
    }

    function stripAssistantReasoningContent(content) {
        if (typeof content === "string") return stripReasoningSections(content);
        if (!Array.isArray(content)) return content;
        return content.filter(part => !isAssistantReasoningPart(part))
            .map(part => part && typeof part === "object" && typeof part.text === "string"
                ? { ...part, text: stripReasoningSections(part.text) } : part);
    }

    function normalizeToolCall(parsed) {
        const toolCall = parsed && parsed.tool_call;
        if (toolCall && typeof toolCall === "object" && typeof toolCall.name === "string") {
            return { name: toolCall.name, arguments: toolCall.arguments };
        }
        if (typeof toolCall === "string") {
            return { name: toolCall, arguments: parsed.arguments };
        }
        return null;
    }

    function maskToolCallFences(source, calls) {
        const ranges = [];
        const fences = /```(?:json)?[ \t]*(?:\r?\n)?([\s\S]*?)```/gi;
        let match;
        while ((match = fences.exec(source))) {
            const bodyStart = match.index + match[0].length - match[1].length - 3;
            const bodyEnd = fences.lastIndex - 3;
            const enclosed = calls.filter(call => call.start >= bodyStart && call.end <= bodyEnd);
            let cursor = bodyStart;
            let remainder = "";
            for (const call of enclosed) { remainder += source.slice(cursor, call.start); cursor = call.end; }
            remainder += source.slice(cursor, bodyEnd);
            if (!enclosed.length || remainder.trim()) continue;
            ranges.push({ start: match.index, end: bodyStart }, { start: bodyEnd, end: fences.lastIndex });
        }
        let cursor = 0;
        let result = "";
        for (const range of ranges) {
            result += source.slice(cursor, range.start) + source.slice(range.start, range.end).replace(/[^\r\n]/g, " ");
            cursor = range.end;
        }
        return result + source.slice(cursor);
    }

    function parseSequentialToolCalls(text) {
        const original = canonicalizeDsmlMarkers(String(stripReasoningSections(text) || "").replace(/^\uFEFF/, ""));
        const source = stripDsmlProtocol(original, true);
        const parsedObjects = [];
        for (const candidate of scanJsonObjects(source)) {
            let parsed;
            try {
                // Parse the raw text first so full-width quotes inside legal JSON
                // string values survive verbatim; punctuation normalization remains
                // the fallback for calls delimited by full-width punctuation.
                parsed = JSON.parse(candidate.raw);
            } catch {
                try {
                    parsed = JSON.parse(candidate.raw
                        .replace(/[｛]/g, "{").replace(/[｝]/g, "}")
                        .replace(/[［]/g, "[").replace(/[］]/g, "]")
                        .replace(/[：]/g, ":").replace(/[，]/g, ",")
                        .replace(/[“”＂]/g, '"'));
                } catch {
                    continue;
                }
            }
            const toolCall = normalizeToolCall(parsed);
            if (!toolCall || typeof toolCall.name !== "string") continue;
            const args = toolCall.arguments;
            const call = {
                name: toolCall.name.trim(),
                arguments: args && typeof args === "object" && !Array.isArray(args) ? args : {},
                raw: candidate.raw
            };
            parsedObjects.push({ ...candidate, call });
        }

        const displaySource = maskToolCallFences(source, parsedObjects);
        let cursor = 0;
        const segments = [];
        for (const candidate of parsedObjects) {
            const textSegment = cleanRemainingText(displaySource.slice(cursor, candidate.start));
            if (textSegment) segments.push({ type: "text", text: textSegment });
            segments.push({ type: "tool_call", call: candidate.call });
            cursor = candidate.end;
        }
        const tail = cleanRemainingText(displaySource.slice(cursor));
        if (tail) segments.push({ type: "text", text: tail });
        const calls = parsedObjects.map(candidate => candidate.call);

        return {
            calls,
            segments,
            text: segments.filter(segment => segment.type === "text").map(segment => segment.text).join("\n\n"),
            hasMalformedToolCall: calls.length === 0 && /(?:"tool_call"\s*:|<\/?dsml_[\w.-]+\b)/i.test(original)
        };
    }

    function formatCurrentTime(date = new Date(), timeZone = "Asia/Shanghai") {
        const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23"
        }).formatToParts(date).reduce((result, part) => {
            result[part.type] = part.value;
            return result;
        }, {});
        return `Current Time: ${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${timeZone}`;
    }

    // Older transcripts and cached model context can still contain this retired tool.
    const isRetiredTool = name => String(name || "").split(".").at(-1) === "finish_task";
    const isRetiredToolMessage = message => message?.role === "tool" && isRetiredTool(message.toolName || message.name);

    function getLegacyTaskDurations(messages) {
        const durations = new Map();
        let answer;
        let pendingDuration;
        for (const message of messages) {
            if (message.role === "user") {
                answer = undefined;
                pendingDuration = undefined;
            } else if (message.role === "assistant" && message.agentFinal && !message.hidden) {
                answer = message;
                if (pendingDuration !== undefined) durations.set(answer, pendingDuration);
                pendingDuration = undefined;
            } else if (isRetiredToolMessage(message) && message.status === "done" && message.result?.success !== false
                && Number.isFinite(message.taskDurationMs)) {
                if (answer) durations.set(answer, message.taskDurationMs);
                else pendingDuration = message.taskDurationMs;
            }
        }
        return durations;
    }

    return {
        TOOL_DEFINITIONS,
        IMAGE_RESULT_TOOLS,
        CORE_AGENT_RULES,
        SKILL_PROMPT,
        runToolBatch,
        TASK_COMPLETION_RULE,
        buildFixedAgentPrompt,
        splitNonFinalReply,
        stripNonFinalReplyMarker,
        parseSequentialToolCalls,
        canonicalizeDsmlMarkers,
        stripDsmlProtocol,
        stripReasoningSections,
        isClaudeModel,
        getMessagesURL,
        configureMessagesHeaders,
        configureMessagesCaching,
        sendMessagesWithCacheFallback,
        tryMessagesRequest,
        splitLeadingTaggedReasoning,
        stripAssistantReasoningContent,
        isAssistantReasoningPart,
        extractAssistantReasoningPart,
        collectResponsesReasoningItems,
        createResponsesReasoningState,
        getResponsesReasoningItems,
        isRetiredTool,
        isRetiredToolMessage,
        getLegacyTaskDurations,
        stripToolCallsForDisplay: text => parseSequentialToolCalls(text).text,
        formatCurrentTime
    };
});
