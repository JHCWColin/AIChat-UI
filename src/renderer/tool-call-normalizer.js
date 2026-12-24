(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.ToolCallNormalizer = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    /**
     * @typedef {Object} NormalizedToolCall
     * @property {string=} id
     * @property {string} name
     * @property {Record<string, any>} arguments
     */

    function isRecord(value) {
        return Boolean(value && typeof value === "object" && !Array.isArray(value));
    }

    function parseArguments(value) {
        if (isRecord(value)) return value;
        if (value === undefined || value === null || value === "") return {};
        if (typeof value !== "string") return {};
        const source = decodeEntities(value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim());
        const xmlArguments = parseXmlArguments(source);
        if (xmlArguments && Object.keys(xmlArguments).length) return xmlArguments;
        const candidates = [source, ...scanJsonValues(source).map(item => item.raw)];
        for (const candidate of candidates) {
            try {
                const parsed = parseJsonValue(candidate);
                if (parsed === null) continue;
                if (isRecord(parsed)) return parsed;
                if (typeof parsed === "string" && parsed !== candidate) {
                    const nested = parseArguments(parsed);
                    if (isRecord(nested) && Object.keys(nested).length) return nested;
                }
            } catch (_) { /* try the next candidate */ }
        }
        return {};
    }

    function decodeEntities(value) {
        return String(value || "")
            .replace(/&quot;/gi, '"').replace(/&#34;/g, '"')
            .replace(/&apos;|&#39;/gi, "'").replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">").replace(/&amp;/gi, "&");
    }

    // Relays emit both <｜DSML｜invoke> and <｜｜DSML｜｜ invoke>.
    // Keep a dedicated tag prefix so ordinary HTML is never a tool protocol.
    function canonicalizeDsmlMarkers(value) {
        const source = String(value || "").replace(/(?:\\(?=(?:<|&lt;)\s*\/))?(?:<|&lt;)\s*(\/?)\s*[|｜]+\s*DSML\s*[|｜]+\s*([\w.-]*)([\s\S]*?)(?:>|&gt;|$)/gi,
            (_, close, name, attrs) => `<${close}dsml${name ? `_${name.toLowerCase()}` : ""}${attrs}>`);
        return source.replace(/(<dsml_parameter\b[^>]*\bstring\s*=\s*["']?false["']?[^>]*>)([\s\S]*?)<\/dsml>(?=\s*(?:<dsml_parameter\b|<\/dsml_invoke\b))/gi,
            (whole, open, body) => {
                // Repair a missing parameter name only when its typed value is
                // valid JSON and the next structural boundary is explicit.
                try { JSON.parse(decodeEntities(body.trim())); }
                catch (_) { return whole; }
                return open + body + "</dsml_parameter>";
            });
    }

    function dsmlProtocolRanges(source) {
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
        return ranges;
    }

    function stripDsmlProtocol(value, preserveOffsets = false) {
        const source = canonicalizeDsmlMarkers(value);
        const ranges = dsmlProtocolRanges(source);
        let cursor = 0;
        let text = "";
        for (const range of ranges) {
            text += source.slice(cursor, range.start);
            if (preserveOffsets) text += source.slice(range.start, range.end).replace(/[^\r\n]/g, " ");
            cursor = range.end;
        }
        return text + source.slice(cursor);
    }

    function hasMalformedDsmlProtocol(source, acceptedCalls) {
        const stack = [];
        const tags = /<(\/?)dsml(?:_([\w.-]+))?\b[^>]*>/gi;
        let match;
        let invokes = 0;
        let hasProtocol = false;
        const hasInvoke = /<dsml_invoke\b/i.test(source);
        while ((match = tags.exec(source))) {
            if (!match[2]) {
                if (hasInvoke && match[1]) return true;
                continue;
            }
            hasProtocol = true;
            const name = match[2].toLowerCase();
            if (!["calls", "function_calls", "invoke", "parameter"].includes(name)) return true;
            if (match[1]) {
                if (stack.pop() !== name) return true;
            } else {
                if (name === "invoke") invokes += 1;
                stack.push(name);
            }
        }
        return stack.length > 0 || invokes > acceptedCalls || (hasProtocol && invokes === 0);
    }

    function normalizeJsonPunctuation(value) {
        return String(value || "")
            .replace(/[｛]/g, "{").replace(/[｝]/g, "}")
            .replace(/[［]/g, "[").replace(/[］]/g, "]")
            .replace(/[：]/g, ":").replace(/[，]/g, ",")
            .replace(/[“”＂]/g, '"');
    }

    function parseJsonValue(value) {
        const source = String(value || "").replace(/^\uFEFF/, "").trim();
        try { return JSON.parse(source); } catch (_) {
            const normalized = normalizeJsonPunctuation(source);
            if (normalized === source) return null;
            try { return JSON.parse(normalized); } catch (_) { return null; }
        }
    }

    function parseXmlArguments(source) {
        const text = String(source || "").trim();
        const result = {};
        const parameter = /<(?:parameter|arg|argument)(?:\s*=\s*["']?([^\s"'>]+)["']?|\s+(?:name|key)\s*=\s*["']?([^\s"'>]+)["']?)\s*>([\s\S]*?)<\/(?:parameter|arg|argument)>/gi;
        let match;
        while ((match = parameter.exec(text))) {
            const key = decodeEntities(match[1] || match[2]).trim();
            if (!key) continue;
            const raw = decodeEntities(match[3]).trim();
            result[key] = parseScalar(raw);
        }
        if (Object.keys(result).length) return result;
        const namedParameter = /<(?:parameter|arg|argument)\s+([^>]+)>([\s\S]*?)<\/(?:parameter|arg|argument)>/gi;
        while ((match = namedParameter.exec(text))) {
            const attrs = match[1].match(/(?:name|key)\s*=\s*["']([^"']+)["']/i);
            if (!attrs) continue;
            const raw = decodeEntities(match[2]).trim();
            result[decodeEntities(attrs[1]).trim()] = /\bstring\s*=\s*["']true["']/i.test(match[1]) ? raw : parseScalar(raw);
        }
        return result;
    }

    function parseScalar(value) {
        const text = String(value || "").trim();
        if (!text) return "";
        try { return JSON.parse(text); } catch (_) { return text; }
    }

    function scanJsonValues(text, includePartial = false) {
        const source = String(text || "");
        const values = [];
        let start = -1;
        let depth = 0;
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
            // Quotes in surrounding prose are not JSON delimiters. Otherwise
            // a natural-language quote can hide every later tool object.
            if (depth > 0 && (char === '"' || char === '＂' || char === '“' || char === '”')) { inString = true; curlyString = char === '“' || char === '”'; continue; }
            if (char === "{" || char === "[" || char === "｛" || char === "［") {
                if (depth === 0) start = index;
                depth += 1;
            } else if ((char === "}" || char === "]" || char === "｝" || char === "］") && depth > 0) {
                depth -= 1;
                if (depth === 0 && start >= 0) {
                    values.push({ start, end: index + 1, raw: source.slice(start, index + 1) });
                    start = -1;
                }
            }
        }
        if (includePartial && start >= 0) values.push({ start, end: source.length, raw: source.slice(start), partial: true });
        return values;
    }

    function makeCall(name, args, id) {
        const normalizedName = typeof name === "string" ? name.trim() : "";
        if (!normalizedName) return null;
        const call = { name: normalizedName, arguments: parseArguments(args) };
        if (id !== undefined && id !== null && String(id).trim()) call.id = String(id).trim();
        return call;
    }

    function callsFromClaude(value) {
        const items = Array.isArray(value) ? value : (isRecord(value) && value.type === "tool_use" ? [value] : []);
        return items.filter(item => item?.type === "tool_use")
            .map(item => makeCall(item.name, item.input, item.id)).filter(Boolean);
    }

    function callsFromGemini(value) {
        if (!isRecord(value?.functionCall)) return [];
        const call = makeCall(value.functionCall.name, value.functionCall.args, value.functionCall.id);
        return call ? [call] : [];
    }

    function callsFromGeneric(value, build = makeCall) {
        if (!isRecord(value)) return [];
        if (value.tool_call) {
            const nested = isRecord(value.tool_call) ? value.tool_call : { name: value.tool_call, arguments: value.arguments };
            const call = build(nested.name, nested.arguments ?? nested.args, nested.id || value.id);
            return call ? [call] : [];
        }
        if (typeof value.tool === "string") {
            const call = build(value.tool, value.args ?? value.arguments, value.id);
            return call ? [call] : [];
        }
        if (isRecord(value.function_call)) {
            const nested = value.function_call;
            const call = build(nested.name, nested.arguments ?? nested.args, nested.id || nested.call_id || value.id);
            return call ? [call] : [];
        }
        if (isRecord(value.functionCall)) return callsFromGemini(value);
        if (isRecord(value.function)) {
            const nested = value.function;
            const call = build(nested.name, nested.arguments ?? nested.args, nested.id || value.id);
            return call ? [call] : [];
        }
        const routedName = value.tool_name || value.toolName || value.recipient || value.function_name;
        if (typeof routedName === "string") {
            const routedArgs = value.arguments ?? value.args ?? value.input ?? value.parameters ?? value.action;
            const call = build(routedName, routedArgs, value.id || value.call_id);
            return call ? [call] : [];
        }
        if (typeof value.name === "string" && (value.arguments !== undefined || value.args !== undefined || value.input !== undefined)) {
            const call = build(value.name, value.arguments ?? value.args ?? value.input, value.id || value.call_id);
            return call ? [call] : [];
        }
        return [];
    }

    function dedupe(calls) {
        const seen = new Set();
        return calls.filter(call => {
            const key = `${call.id || ""}|${call.name}|${JSON.stringify(call.arguments)}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    function collectOpenAIToolCalls(values, build = makeCall) {
        const entries = [];
        for (const value of values) {
            if (!isRecord(value)) continue;
            const containers = [value, value.message, value.delta];
            for (const choice of Array.isArray(value.choices) ? value.choices : []) {
                containers.push(choice, choice?.message, choice?.delta);
            }
            for (const container of containers) {
                if (!isRecord(container) || !Array.isArray(container.tool_calls)) continue;
                const delta = container === value.delta || (Array.isArray(value.choices) && value.choices.some(choice => container === choice?.delta));
                container.tool_calls.forEach((item, position) => entries.push({ item, position, delta }));
            }
        }
        const merged = new Map();
        entries.forEach(({ item, position, delta }) => {
            if (!isRecord(item)) return;
            const fn = isRecord(item.function) ? item.function : item;
            const key = String(item.index ?? item.id ?? item.call_id ?? position);
            const current = merged.get(key) || { id: item.id || item.call_id, name: "", args: "", argsObject: null };
            if (item.id || item.call_id) current.id = item.id || item.call_id;
            if (typeof fn.name === "string") {
                if (!current.name || fn.name.startsWith(current.name)) current.name = fn.name;
                else if (!current.name.endsWith(fn.name)) current.name += fn.name;
            }
            const args = fn.arguments ?? fn.args ?? item.arguments ?? item.args;
            if (isRecord(args)) current.argsObject = args;
            else if (typeof args === "string") {
                if (delta) current.args += args;
                else if (!current.args || args.startsWith(current.args)) current.args = args;
                else if (!current.args.endsWith(args)) current.args += args;
            }
            merged.set(key, current);
        });
        return [...merged.values()].map(item => build(item.name, item.argsObject || item.args, item.id)).filter(Boolean);
    }

    function collectResponsesCalls(values, build = makeCall) {
        const merged = new Map();
        let sequence = 0;
        const deltaKey = value => String(value.item_id ??
            [...merged].find(([, item]) => value.call_id && item.id === value.call_id)?.[0] ??
            value.call_id ?? value.output_index ?? 0);
        const mergeItem = (item, fallbackKey) => {
            if (!isRecord(item) || !["function_call", "custom_tool_call"].includes(item.type)) return;
            const key = String(item.id || item.call_id || fallbackKey);
            const current = merged.get(key) || { id: item.call_id || item.id, name: "", args: "", argsObject: null, custom: item.type === "custom_tool_call" };
            if (item.type === "custom_tool_call") current.custom = true;
            if (item.call_id || item.id) current.id = item.call_id || item.id;
            if (typeof item.name === "string") current.name = item.name;
            const rawArgs = item.type === "custom_tool_call" ? (item.input ?? item.arguments ?? item.args) : (item.arguments ?? item.args);
            if (isRecord(rawArgs)) current.argsObject = rawArgs;
            else if (typeof rawArgs === "string") {
                if (item.type === "custom_tool_call" && rawArgs.trim()) current.argsObject = { input: rawArgs };
                else current.args = rawArgs;
            }
            merged.set(key, current);
        };
        for (const value of values) {
            if (!isRecord(value)) continue;
            mergeItem(value, sequence += 1);
            for (const item of Array.isArray(value.output) ? value.output : []) mergeItem(item, sequence += 1);
            for (const item of Array.isArray(value.response?.output) ? value.response.output : []) mergeItem(item, sequence += 1);
            const itemKey = value.output_index ?? (sequence += 1);
            mergeItem(value.item, itemKey);
            if (value.type === "response.function_call_arguments.delta" || value.type === "response.function_call_arguments.done") {
                const key = deltaKey(value);
                const current = merged.get(key) || { id: value.call_id || value.item_id, name: "", args: "", argsObject: null };
                if (value.type.endsWith(".done") && typeof value.arguments === "string") current.args = value.arguments;
                else if (typeof value.delta === "string") current.args += value.delta;
                merged.set(key, current);
            }
            if (value.type === "response.custom_tool_call_input.delta" || value.type === "response.custom_tool_call_input.done") {
                const key = deltaKey(value);
                const current = merged.get(key) || { id: value.call_id || value.item_id, name: value.name || "", args: "", argsObject: null, custom: true };
                current.custom = true;
                if (value.name && !current.name) current.name = value.name;
                if (value.type.endsWith(".done") && typeof value.input === "string") current.args = value.input;
                else if (typeof value.delta === "string") current.args += value.delta;
                merged.set(key, current);
            }
        }
        return [...merged.values()].map(item => build(item.name, item.argsObject || (item.custom && item.args ? { input: item.args } : item.args), item.id)).filter(Boolean);
    }

    function collectClaudeCalls(values) {
        const calls = [];
        for (const value of values) {
            if (!isRecord(value)) continue;
            calls.push(...callsFromClaude(value), ...callsFromClaude(value.content), ...callsFromClaude(value.message?.content));
        }
        return calls;
    }

    function collectClaudeStreamCalls(values, build = makeCall) {
        const merged = new Map();
        let sequence = 0;
        for (const value of values) {
            if (!isRecord(value)) continue;
            const block = value.content_block || value.block;
            if (value.type === "content_block_start" && isRecord(block) && block.type === "tool_use") {
                const key = String(value.index ?? block.id ?? (++sequence));
                const item = { id: block.id, name: block.name || "", argsObject: isRecord(block.input) && Object.keys(block.input).length ? block.input : null, args: "" };
                merged.set(key, item);
                if (block.id) merged.set(String(block.id), item);
            }
            if (value.type === "content_block_delta" && isRecord(value.delta)) {
                const key = String(value.id ?? value.index ?? value.block_index ?? "0");
                const current = merged.get(key) || { id: value.id, name: "", argsObject: null, args: "" };
                if (typeof value.delta.partial_json === "string") current.args += value.delta.partial_json;
                merged.set(key, current);
            }
        }
        return [...new Set(merged.values())].map(item => build(item.name, item.argsObject || item.args, item.id)).filter(Boolean);
    }

    function collectGeminiCalls(values) {
        const calls = [];
        for (const value of values) {
            if (!isRecord(value)) continue;
            calls.push(...callsFromGemini(value), ...callsFromGemini(value.delta));
            for (const candidate of Array.isArray(value.candidates) ? value.candidates : []) {
                for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) calls.push(...callsFromGemini(part));
            }
        }
        return calls;
    }

    function normalizeStructured(input) {
        const values = Array.isArray(input) ? input : [input];
        const openAI = collectOpenAIToolCalls(values);
        const responses = collectResponsesCalls(values);
        const claude = collectClaudeCalls(values);
        const claudeStream = collectClaudeStreamCalls(values);
        const gemini = collectGeminiCalls(values);
        const generic = [];
        for (const value of values) {
            if (!isRecord(value)) continue;
            generic.push(...callsFromGeneric(value));
            if (isRecord(value.message)) {
                generic.push(...callsFromGeneric(value.message));
            }
        }
        // Detection order is part of the public contract.
        for (const group of [openAI, responses, claude, claudeStream, gemini, generic]) {
            if (group.length) return dedupe(group);
        }
        return [];
    }

    function classifyStructured(value) {
        const values = Array.isArray(value) ? value : [value];
        const groups = [
            collectOpenAIToolCalls(values),
            collectResponsesCalls(values),
            collectClaudeCalls(values), collectClaudeStreamCalls(values),
            collectGeminiCalls(values),
            values.flatMap(item => isRecord(item) ? callsFromGeneric(item) : [])
        ];
        const priority = groups.findIndex(group => group.length > 0);
        return { priority, calls: priority >= 0 ? dedupe(groups[priority]) : [] };
    }

    const streamsToolBody = key => /^(?:content|file_text|old_text|new_text|old_str|new_str|insert_text|input|patch|diff|arguments)$/.test(key);

    // Incomplete edit bodies feed the diff preview. Labels wait for complete values.
    function partialJson(source) {
        const token = /\s*("(?:[^"\\]|\\[\s\S])*"?|[{}\[\],:]|[^"\s{}\[\],:]+)/gy;
        const take = () => token.exec(source)?.[1];
        const read = (part, key, depth) => {
            if (!part || depth > 32) return undefined;
            if (part === "{" || part === "[") {
                const object = part === "{";
                const result = object ? Object.create(null) : [];
                let next = take();
                while (next && next !== (object ? "}" : "]")) {
                    const property = object ? read(next, "", depth + 1) : "";
                    if (object && (typeof property !== "string" || take() !== ":")) break;
                    const value = read(object ? take() : next, property, depth + 1);
                    if (value === undefined) break;
                    if (object) result[property] = value;
                    else result.push(value);
                    if (take() !== ",") break;
                    next = take();
                }
                return result;
            }
            if (token.lastIndex === source.length && /^-?\d/.test(part)) return undefined;
            try { return JSON.parse(part); }
            catch (_) {
                if (part[0] !== '"' || !streamsToolBody(key)) return undefined;
                // Drop an unfinished escape while preserving already decoded lines.
                const prefix = part.match(/^"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*/)?.[0];
                return prefix ? JSON.parse(prefix + '"') : undefined;
            }
        };
        return read(take(), "", 0);
    }

    function previewToolCalls(values, text, accept = () => true) {
        const build = (name, raw, id) => {
            if (typeof name !== "string" || !name.trim()) return null;
            const args = typeof raw === "string" ? partialJson(raw) : raw;
            return canonicalizeToolCall({ id, name, arguments: isRecord(args) ? args : {} });
        };
        const native = collectOpenAIToolCalls(values, build).filter(accept);
        if (native.length) return native;
        const responses = collectResponsesCalls(values, build).filter(accept);
        if (responses.length) return responses;
        const claude = collectClaudeStreamCalls(values, build).filter(accept);
        if (claude.length) return claude;
        const structured = [...collectClaudeCalls(values), ...collectGeminiCalls(values),
            ...values.flatMap(value => callsFromGeneric(value.message || value, build))];
        const named = canonicalizeToolCalls(structured).filter(accept);
        if (named.length) return named;

        const examples = protectAgentCodeExamples(text);
        const source = canonicalizeDsmlMarkers(stripReasoningSections(examples.text));
        const calls = [];
        for (const candidate of scanJsonValues(source, true)) {
            const value = candidate.partial ? partialJson(candidate.raw) : parseJsonValue(candidate.raw);
            calls.push(...collectOpenAIToolCalls([value], build), ...callsFromGeneric(value, build));
        }
        if (calls.some(accept)) return calls.filter(accept).map(examples.restoreCall);
        for (const match of source.matchAll(/<dsml_invoke\s+name\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)(?=<\/?dsml_invoke\b|$)/gi)) {
            const args = Object.create(null);
            for (const parameter of match[2].matchAll(/<dsml_parameter\s+name\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)(<\/dsml_parameter>|$)/gi)) {
                if (!parameter[4] && !streamsToolBody(parameter[1])) continue;
                const value = decodeEntities(parameter[3]);
                args[parameter[1]] = /\bstring\s*=\s*["']false["']/i.test(parameter[2]) ? partialJson(value) : value;
            }
            calls.push(build(match[1], args));
        }
        for (const match of source.matchAll(/<(?:function|tool|recipient)\s*=\s*["']?([\w.-]+)["']?\s*>([\s\S]*?)(?=<\/(?:function|tool|recipient)>|$)/gi)) {
            calls.push(build(match[1], match[2].trimStart()));
        }
        return calls.filter(call => call && accept(call)).map(examples.restoreCall);
    }

    function cleanText(value) {
        return stripDsmlProtocol(value)
            .replace(/<\/?json\b[^>]*>/gi, "")
            .replace(/&lt;\/?json\b[^&]*&gt;/gi, "")
            .replace(/```(?:json)?\s*```/gi, "")
            .replace(/<\/?tool_call\b[^>]*>/gi, "")
            .replace(/<\/?function(?:\s*=\s*[^>]+)?\b[^>]*>/gi, "")
            .replace(/<\/?(?:parameter|arg|argument)(?:\s+[^>]*)?>/gi, "")
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }

    function toolCallFenceRanges(source, calls) {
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
        return ranges;
    }

    function maskToolCallFences(source, calls) {
        let cursor = 0;
        let result = "";
        for (const range of toolCallFenceRanges(source, calls)) {
            result += source.slice(cursor, range.start) + source.slice(range.start, range.end).replace(/[^\r\n]/g, " ");
            cursor = range.end;
        }
        return result + source.slice(cursor);
    }

    function hasToolJsonMarker(value) {
        return /["“＂](?:tool_calls?|function_call|functionCall|tool_result|function_call_output|functionResponse)["”＂]\s*[:：]|"type"\s*:\s*"(?:tool_use|tool_result|function_call|function_call_output)"/i.test(value);
    }

    function hasIncompleteAgentToolJson(source) {
        const candidate = scanJsonValues(source, true).at(-1);
        if (!candidate?.partial) return false;
        const text = normalizeJsonPunctuation(candidate.raw).replace(/\\"/g, '"');
        if (hasToolJsonMarker(text)) return true;
        const key = /^[{\[\s]*"([a-z_]+)"?\s*$/i.exec(text)?.[1]?.toLowerCase();
        return Boolean(key?.length > 1 && ["tool_call", "function_call", "functioncall"].some(name => name.startsWith(key)));
    }

    function isToolResultJson(value) {
        if (Array.isArray(value)) return value.length > 0 && value.every(isToolResultJson);
        return isRecord(value) && (value.role === "tool" || value.tool_result !== undefined ||
            ["tool_result", "function_call_output", "custom_tool_call_output"].includes(value.type) ||
            isRecord(value.functionResponse));
    }

    function closesMarkdownFence(source, index) {
        let opening = "";
        for (const [, marker, info] of source.slice(0, index).matchAll(/^[ \t]*(\x60{3,}|~{3,})([^\r\n]*)/gm)) {
            if (opening) {
                if (marker[0] === opening[0] && marker.length >= opening.length && !info.trim()) opening = "";
            } else if (marker[0] === "~" || !info.includes("`")) {
                opening = marker;
            }
        }
        return opening === "```";
    }

    function removeReplyProtocol(source, spans, streaming) {
        const envelopes = [
            /<(tool_call|tool_result|function_response|function_call_output)(?=\s|>|$)[^>]*(?:>[\s\S]*?(?:<\/\1\s*>|$)|$)/gi,
            /<(function|tool|recipient)\s*=[^>]*(?:>[\s\S]*?(?:<\/\1\s*>|$)|$)/gi
        ];
        for (const pattern of envelopes) {
            for (const match of source.matchAll(pattern)) spans.push({ start: match.index, end: match.index + match[0].length });
        }
        const textResult = /(?:^|\n)[ \t]*(?:user\s*:\s*)?(?:\[\s*Tool\s+Result\s*:|ToolResult\s*:)[\s\S]*$/i.exec(source);
        if (textResult) spans.push({ start: textResult.index, end: source.length });
        if (streaming) {
            const tag = /(?:\\)?(?:<|&lt;)[^<>\r\n]*$/i.exec(source);
            const prefix = tag?.[0].replace(/^\\?(?:<|&lt;)\s*\/?\s*/i, "").toLowerCase();
            if (tag && (/^[|｜]/.test(prefix) ||
                ["think", "thinking", "analysis", "reasoning", "reflection", "scratchpad", "tool_call", "tool_result",
                    "function_response", "function_call_output", "function=", "tool=", "recipient="].some(name => name.startsWith(prefix)))) {
                spans.push({ start: tag.index, end: source.length });
            }
            // Do not emit a JSON fence while a potential call is still arriving.
            const fence = /(?:^|\n)[ \t]*(?:\x60{1,2}|\x60{3}(?:j(?:s(?:o(?:n)?)?)?)?)\s*$/i.exec(source);
            if (fence) {
                const closesFence = /^\s*\x60{3}\s*$/.test(fence[0]) && closesMarkdownFence(source, fence.index);
                if (!closesFence) spans.push({ start: fence.index, end: source.length });
            }
        }
        const ordered = spans.sort((a, b) => a.start - b.start);
        const merged = [];
        for (const span of ordered) {
            const previous = merged[merged.length - 1];
            if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
            else merged.push({ start: span.start, end: span.end });
        }
        const fences = toolCallFenceRanges(source, merged);
        const lastSpan = merged.at(-1);
        const hiddenTail = streaming && lastSpan && !source.slice(lastSpan.end).trim() && lastSpan;
        if (hiddenTail) {
            const openFence = /(?:^|\n)[ \t]*\x60{3}(json)?[ \t]*\r?\n\s*$/i.exec(source.slice(0, hiddenTail.start));
            if (openFence && (openFence[1] || !closesMarkdownFence(source, openFence.index))) {
                fences.push({ start: openFence.index, end: hiddenTail.start });
            }
        }
        let text = "";
        let cursor = 0;
        for (const span of [...merged, ...fences].sort((a, b) => a.start - b.start)) {
            if (span.start > cursor) text += source.slice(cursor, span.start);
            cursor = Math.max(cursor, span.end);
        }
        text += source.slice(cursor);
        return text.trim() ? text : "";
    }

    // Reasoning/scratchpad channels are never executable output.  Some relays
    // flatten them into the text stream, so remove those sections before any
    // JSON/XML tool-call detection takes place.
    function stripReasoningSections(value) {
        let source = String(value || "");
        source = source.replace(/<(think|thinking|analysis|reasoning|reflection|scratchpad)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
        source = source.replace(/<(think|thinking|analysis|reasoning|reflection|scratchpad)\b[^>]*>[\s\S]*$/gi, "");
        source = source.replace(/(?:^|\n)[ \t]*\x60{3,}(?:think|thinking|analysis|reasoning)\b[^\r\n]*(?:\r?\n|$)[\s\S]*?(?:^[ \t]*\x60{3,}[ \t]*(?=\r?$)|(?![\s\S]))/gim, "");
        // Harmony/Codex channel markers occasionally arrive in plain text.
        source = source.replace(/<\|channel\|>\s*(?:analysis|thinking|reasoning)\b[\s\S]*?(?=<\|channel\|>\s*(?:final|commentary|tool|functions?)\b|$)/gi, "");
        source = source.replace(/<\|(analysis|thinking|reasoning)\|>[\s\S]*?(?=<\|(?:final|commentary|tool|functions?)\|>|$)/gi, "");
        return source;
    }

    function protectAgentCodeExamples(value) {
        const source = String(value || "");
        const literals = [];
        let prefix = "\uE000";
        while (source.includes(prefix)) prefix += "\uE000";
        const protect = text => prefix + (literals.push(text) - 1) + "\uE001";
        const inline = text => text.replace(/(?<!\x60)(\x60+)(?!\x60)([^\r\n]+?)\1(?!\x60)/g, (example, _marker, _body, index) => {
            const before = text.slice(text.lastIndexOf("\n", index - 1) + 1, index);
            return /^\s*[{[｛［"<]/.test(before) ? example : protect(example);
        });
        let text = "";
        let cursor = 0;
        let fence;
        // A bare or JSON fence can still contain a legacy tool message. Other
        // language fences and prose in a fence are ordinary answer text.
        const protectFence = (end, bodyEnd) => {
            const example = source.slice(fence.index, end);
            const body = source.slice(fence.end, bodyEnd).trimStart();
            const beforeFence = source.slice(0, fence.index).trimEnd();
            const leadIn = beforeFence.slice(beforeFence.lastIndexOf("\n") + 1);
            const labelledExample = /(?:示例|例子|样例|examples?|samples?)[:：]$/i.test(leadIn.trim());
            const legacyInfo = /^(?:json)?$/i.test(fence.info) || (!body && "json".startsWith(fence.info.toLowerCase()));
            const legacy = legacyInfo && (!body || /^[{[｛［"<]/.test(body))
                && !labelledExample && !/"arguments"\s*:\s*\{\s*\.\.\.\s*\}/.test(body);
            const reasoning = /^(?:think|thinking|analysis|reasoning)\b/i.test(fence.info);
            text += legacy || reasoning ? example : protect(example);
            cursor = end;
        };
        for (const match of source.matchAll(/^[ \t]*(\x60{3,}|~{3,})([^\r\n]*)/gm)) {
            const [line, marker, info] = match;
            if (!fence) {
                text += inline(source.slice(cursor, match.index));
                fence = { index: match.index, end: match.index + line.length, marker, info: info.trim() };
            } else if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length
                && (!info.trim() || /^\s*<\/(?:[|｜]+\s*DSML\s*[|｜]+\s*)?(?:dsml_)?(?:parameter|arg|argument|function|tool_call)\b/i.test(info))) {
                const end = info.trim() ? match.index + line.length - info.length : match.index + line.length;
                protectFence(end, match.index);
                fence = null;
            }
        }
        if (fence) protectFence(source.length, source.length);
        text += inline(source.slice(cursor));
        const marker = new RegExp(prefix + "(\\d+)\uE001", "g");
        const restore = value => literals.length ? value.replace(marker, (_match, index) => literals[index]) : value;
        const restoreValue = value => {
            if (typeof value === "string") return restore(value);
            if (Array.isArray(value)) return value.map(restoreValue);
            if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [restore(key), restoreValue(item)]));
            return value;
        };
        const restoreCall = call => literals.length ? { ...call, arguments: restoreValue(call.arguments) } : call;
        return { text, restore, restoreCall };
    }

    function extractToolCallEvidence(value, maxLength = 2000) {
        const source = canonicalizeDsmlMarkers(normalizeJsonPunctuation(stripReasoningSections(value))).trim();
        if (!source) return "";
        const candidates = [];
        for (const item of scanJsonValues(source)) {
            if (/\b(?:tool_call|tool_calls|function_call|functionCall|tool_name|recipient|arguments|args)\b/i.test(item.raw)) candidates.push(item.raw);
        }
        const xml = source.match(/<(?:tool_call|function|tool|recipient)\b[\s\S]*?(?:<\/\s*(?:tool_call|function|tool|recipient)>|$)/i);
        if (xml) candidates.push(xml[0]);
        const dsml = source.match(/<dsml(?:_[\w.-]+)?\b[\s\S]*/i);
        if (dsml) candidates.push(dsml[0]);
        const action = source.match(/(?:^|\n)\s*Action\s*:[\s\S]*?(?:\n\s*Action\s*Input\s*:[\s\S]*?(?=\n\s*Action\s*:|$)|$)/i);
        if (action) candidates.push(action[0].trim());
        const evidence = candidates.length ? candidates.join("\n") : source;
        return evidence.length > maxLength ? `${evidence.slice(0, maxLength)}\n…(已截断)` : evidence;
    }

    function hasMalformedToolCall(value) {
        const source = canonicalizeDsmlMarkers(normalizeJsonPunctuation(stripReasoningSections(value)));
        return /(?:"tool_call"\s*:|"tool_calls"\s*:|"function_call"\s*:|<tool_call\b|<dots_function_call\b|<\|tool_call_start\|>|<function\s*=|<tool\s*=|<\/?dsml(?:_[\w.-]+)?\b|(?:^|\n)\s*(?:to|recipient)\s*[=:])/i.test(source);
    }

    function diagnoseToolCallResponse(value) {
        const source = normalizeJsonPunctuation(stripReasoningSections(value)).replace(/^\uFEFF/, "").trim();
        const evidence = extractToolCallEvidence(source, 4000);
        const markers = hasMalformedToolCall(source);
        let issue = "no_tool_call";
        let location = "response";
        let suggestion = "Return one standalone JSON object per tool call using the required tool_call wrapper.";
        if (!source) {
            issue = "empty_response";
            suggestion = "Return the next required tool call or give the final answer in plain text.";
        } else if (markers) {
            issue = "malformed_or_unsupported_tool_call";
            location = evidence ? "tool-call fragment" : "response";
            suggestion = "Use JSON syntax, double quotes, and the exact local tool name. Unicode values such as Chinese are allowed inside strings.";
            const open = (source.match(/{/g) || []).length;
            const close = (source.match(/}/g) || []).length;
            if (open !== close) {
                issue = "unbalanced_json_braces";
                suggestion = "Close every JSON object and ensure the arguments object is complete before sending the call.";
            }
        } else if (source) {
            issue = "missing_tool_call";
            suggestion = "Encode each intended action as a standalone tool_call JSON object. Give the final answer after receiving any required tool results.";
        }
        return { issue, location, suggestion, evidence, sourceLength: source.length };
    }

    function parseText(text, replyOptions) {
        const source = canonicalizeDsmlMarkers(stripReasoningSections(text));
        if (/^\s*"(?:\\.|[^"\\])*"\s*$/.test(source)) {
            try {
                const decoded = parseJsonValue(source);
                if (decoded === null) throw new Error("invalid JSON");
                if (typeof decoded === "string" && decoded !== source) {
                    const parsed = parseText(decoded, replyOptions);
                    if (!replyOptions || parsed.text !== decoded || parsed.calls.length) return parsed;
                }
            } catch (_) { /* continue with the original text */ }
        }
        const found = [];
        const add = (call, start, end) => { if (call) found.push({ call, start, end }); };
        const dsmlRanges = dsmlProtocolRanges(source);
        const privateSpans = [...dsmlRanges];
        const insideDsml = candidate => dsmlRanges.some(range => candidate.start < range.end && candidate.end > range.start);
        let match;

        let structuredPriority = Infinity;
        const jsonSource = replyOptions && dsmlRanges.length ? stripDsmlProtocol(source, true) : source;
        for (const candidate of scanJsonValues(jsonSource, Boolean(replyOptions))) {
            if (insideDsml(candidate)) continue;
            if (candidate.partial) {
                const resemblesJson = /^[{\[｛［]\s*(?:["“＂{\[｛［]|$)/.test(candidate.raw);
                if ((replyOptions.streaming && (replyOptions.agent || resemblesJson)) || hasToolJsonMarker(candidate.raw)) privateSpans.push(candidate);
                continue;
            }
            let parsed;
            parsed = parseJsonValue(candidate.raw);
            if (parsed === null) {
                if (replyOptions && hasToolJsonMarker(candidate.raw.replace(/\\"/g, '"'))) privateSpans.push(candidate);
                continue;
            }
            const classified = classifyStructured(parsed);
            if (replyOptions && isToolResultJson(parsed)) privateSpans.push(candidate);
            if (!classified.calls.length) continue;
            structuredPriority = Math.min(structuredPriority, classified.priority);
            let start = candidate.start;
            let end = candidate.end;
            const prefix = source.slice(0, start).match(/<tool_call\b[^>]*>\s*$/i);
            const suffix = source.slice(end).match(/^\s*<\/tool_call>/i);
            if (prefix && suffix) {
                start -= prefix[0].length;
                end += suffix[0].length;
            }
            classified.calls.forEach(call => add({ ...call, _priority: classified.priority }, start, end));
        }
        let acceptedDsmlCalls = 0;
        const dsmlInvoke = /<dsml_invoke\b([^>]*)>([\s\S]*?)<\/dsml_invoke\s*>/gi;
        while ((match = dsmlInvoke.exec(source))) {
            const attrs = match[1].match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
            if (!attrs) continue;
            const args = {};
            const parameters = /<dsml_parameter\b([^>]*)>([\s\S]*?)<\/dsml_parameter\s*>/gi;
            let parameter;
            let parameterCount = 0;
            let valid = true;
            while ((parameter = parameters.exec(match[2]))) {
                parameterCount += 1;
                const key = parameter[1].match(/\bname\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
                if (!key) { valid = false; break; }
                const raw = decodeEntities(parameter[2]).trim();
                const stringFlag = parameter[1].match(/\bstring\s*=\s*["']?(true|false)["']?/i)?.[1]?.toLowerCase();
                let value = stringFlag === "true" ? raw : parseScalar(raw);
                if (stringFlag === "false") {
                    try { value = JSON.parse(raw); } catch (_) { valid = false; break; }
                }
                args[decodeEntities(key[1] || key[2] || key[3]).trim()] = value;
            }
            if ((match[2].match(/<dsml_parameter\b/gi) || []).length !== parameterCount) valid = false;
            // Only parameter elements (or a valid empty body) are executable.
            if (match[2].replace(/<dsml_parameter\b[^>]*>[\s\S]*?<\/dsml_parameter\s*>/gi, "").trim()) valid = false;
            const call = valid && makeCall(decodeEntities(attrs[1] || attrs[2] || attrs[3]), args);
            if (call) {
                acceptedDsmlCalls += 1;
                add({ ...call, _priority: 4 }, match.index, dsmlInvoke.lastIndex);
            }
        }
        // XML tool calling variants emitted by OpenAI-compatible and Codex relays.
        const xmlPatterns = [
            /<tool_call\b[^>]*>\s*<(?:function|tool)\s*=\s*["']?([^\s>"']+)["']?[^>]*>([\s\S]*?)<\/(?:function|tool)>\s*<\/tool_call>/gi,
            /<(?:function|tool|recipient)\s*=\s*["']?([^\s>"']+)["']?[^>]*>([\s\S]*?)<\/(?:function|tool|recipient)>/gi,
            /<tool_call\b[^>]*>\s*<name>\s*([^<]+?)\s*<\/name>([\s\S]*?)<\/tool_call>/gi
        ];
        for (const pattern of xmlPatterns) {
            while ((match = pattern.exec(source))) {
                const name = decodeEntities(match[1]).trim();
                const body = decodeEntities(match[2]).trim();
                let args = parseArguments(body);
                if (!Object.keys(args).length) {
                    const jsonBody = body.match(/\{[\s\S]*\}/);
                    if (jsonBody) args = parseArguments(jsonBody[0]);
                }
                add({ ...makeCall(name, args), _priority: 4 }, match.index, pattern.lastIndex);
            }
        }
        // Harmony/Codex relays sometimes expose the recipient channel in text.
        const harmony = /(?:^|\n)\s*(?:to|recipient)\s*[=:]\s*([\w.-]+)(?:\s+[^\n]*)?\s*\n\s*(\{[\s\S]*?\})(?=\n|$)/gi;
        while ((match = harmony.exec(source))) {
            const recipient = match[1];
            const args = parseArguments(match[2]);
            const call = makeCall(recipient, args);
            if (call) add({ ...call, _priority: 4 }, match.index, harmony.lastIndex);
        }
        const xml = /<tool_call\b[^>]*>([\s\S]*?)<\/tool_call>/gi;
        while ((match = xml.exec(source))) {
            const calls = parseText(match[1]).calls;
            calls.forEach(call => add({ ...call, _priority: 5 }, match.index, xml.lastIndex));
        }
        const action = /(?:^|\n)\s*Action\s*:\s*([^\r\n]+)\s*\r?\n\s*Action\s*Input\s*:\s*([\s\S]*?)(?=\r?\n\s*(?:Action\s*:|$)|$)/gi;
        while ((match = action.exec(source))) add({ ...makeCall(match[1], match[2]), _priority: 6 }, match.index, action.lastIndex);

        if (replyOptions) {
            const malformedDsml = hasMalformedDsmlProtocol(source, acceptedDsmlCalls);
            const calls = found
                .filter(item => !malformedDsml || !insideDsml(item))
                .sort((a, b) => a.start - b.start)
                .map(({ call: { _priority, ...call } }) => call);
            return { calls: replyOptions.streaming ? [] : dedupe(calls),
                text: removeReplyProtocol(source, privateSpans.concat(found), replyOptions.streaming) };
        }

        if (structuredPriority < Infinity) {
            for (let index = found.length - 1; index >= 0; index -= 1) {
                if (found[index].call._priority !== structuredPriority) found.splice(index, 1);
            }
        } else if (found.length) {
            const textPriority = Math.min(...found.map(item => item.call._priority ?? 6));
            for (let index = found.length - 1; index >= 0; index -= 1) {
                if ((found[index].call._priority ?? 6) !== textPriority) found.splice(index, 1);
            }
        }

        found.sort((a, b) => a.start - b.start);
        const unique = [];
        const keys = new Set();
        for (const item of found) {
            const key = `${item.start}:${item.end}:${item.call.name}:${JSON.stringify(item.call.arguments)}`;
            if (!keys.has(key)) { keys.add(key); unique.push(item); }
        }
        const proseSource = maskToolCallFences(stripDsmlProtocol(source, true), unique);
        const segments = [];
        const emittedCalls = [];
        let cursor = 0;
        for (const item of unique) {
            if (item.start < cursor) continue;
            const before = cleanText(proseSource.slice(cursor, item.start));
            if (before) segments.push({ type: "text", text: before });
            const call = { ...item.call };
            delete call._priority;
            segments.push({ type: "tool_call", call });
            emittedCalls.push(call);
            cursor = Math.max(cursor, item.end);
        }
        const tail = cleanText(proseSource.slice(cursor));
        if (tail) segments.push({ type: "text", text: tail });
        const visibleText = segments.filter(item => item.type === "text").map(item => item.text).join("\n\n");
        const malformed = (emittedCalls.length === 0 && hasMalformedToolCall(source)) || hasIncompleteAgentToolJson(source)
            || hasMalformedDsmlProtocol(source, acceptedDsmlCalls);
        return { calls: emittedCalls, segments, text: visibleText, hasMalformedToolCall: malformed, diagnostics: diagnoseToolCallResponse(source) };
    }

    const FALLBACK_END_LINE = 1000000;
    function normalizeUserQuestions(input) {
        const args = parseArguments(input);
        let questions = args.questions;
        if (typeof questions === "string") {
            try { questions = parseJsonValue(questions); } catch (_) { /* plain question */ }
        }
        const items = Array.isArray(questions) ? questions : [questions ?? args];
        const firstText = (...values) => values.find(value => typeof value === "string" && value.trim())?.trim() || "";
        const entries = [];
        const ids = new Set();
        for (const [index, item] of items.slice(0, 6).entries()) {
            const question = firstText(item?.question, item?.title, item?.prompt, item?.text, item, item?.header);
            if (!question) continue;
            let id = String(item?.id ?? index);
            while (ids.has(id)) id += `-${index}`;
            ids.add(id);
            const options = item?.options ?? item?.choices;
            entries.push({ id, question, options: (Array.isArray(options) ? options : []).slice(0, 12)
                .map(option => ({ label: firstText(option, option?.label, option?.title, option?.value),
                    description: firstText(option?.description) }))
                .filter(option => option.label) });
        }
        return entries;
    }

    function translateToolName(value) {
        const original = String(value || "").trim();
        if (!original) return "";
        const key = original.toLocaleLowerCase("en-US").replace(/^\/*/, "").replace(/[\s:-]+/g, "_");
        const aliases = {
            "askuserquestion": "ask_user_question", "request_user_input": "ask_user_question", "ask_user": "ask_user_question", "functions.request_user_input": "ask_user_question",
            "functions.exec": "run_shell", "functions.exec_command": "run_shell", "tools.exec": "run_shell",
            "functions.run_shell": "run_shell", "tools.run_shell": "run_shell",
            "container.exec": "run_shell", "container.exec_command": "run_shell", "shell_command": "run_shell",
            "exec_command": "run_shell", "execute_command": "run_shell", "terminal": "run_shell", "bash": "run_shell", "shell": "run_shell",
            "local_shell": "run_shell", "command": "run_shell", "sh": "run_shell", "powershell": "run_shell",
            "read": "read_file_range", "cat": "read_file_range", "read_file": "read_file_range",
            "functions.read_file": "read_file_range", "create_file": "write_file", "write": "write_file",
            "functions.read_file_range": "read_file_range", "tools.read_file": "read_file_range",
            "functions.write_file": "write_file", "functions.edit_file": "edit_file", "edit": "edit_file",
            "str_replace_editor": "str_replace_editor", "str_replace_based_edit_tool": "str_replace_based_edit_tool",
            "functions.apply_patch": "apply_patch", "codex.apply_patch": "apply_patch",
            "list_directory": "list_dir", "ls": "list_dir", "functions.list_dir": "list_dir",
            "search": "grep_files", "find": "grep_files", "ripgrep": "grep_files", "grep": "grep_files",
            "functions.grep_files": "grep_files", "open_image": "view_image", "read_image": "view_image",
            "show_image": "view_image", "functions.view_image": "view_image", "plan": "update_plan",
            "set_plan": "update_plan", "functions.update_plan": "update_plan",
            "find_files": "glob_files", "glob": "glob_files", "file_search": "glob_files",
            "functions.glob_files": "glob_files", "list_files": "glob_files",
            "multi_edit": "multi_edit_file", "batch_edit": "multi_edit_file", "edit_many": "multi_edit_file",
            "functions.multi_edit_file": "multi_edit_file",
            "delete_file": "delete_path", "remove_file": "delete_path", "rm": "delete_path", "unlink": "delete_path",
            "delete_directory": "delete_path", "remove": "delete_path",
            "move_file": "move_path", "rename": "move_path", "mv": "move_path",
            "copy_file": "copy_path", "cp": "copy_path",
            "start_background_process": "start_process", "run_background": "start_process",
            "background_process": "start_process", "spawn_process": "start_process",
            "read_process": "read_process_output", "get_process_output": "read_process_output",
            "process_output": "read_process_output",
            "kill_process": "stop_process", "terminate_process": "stop_process",
            "search_web": "web_search", "google_search": "web_search", "bing_search": "web_search",
            "fetch_url": "browse_web", "fetch_web_page": "browse_web", "read_url": "browse_web"
        };
        if (key === "ask_user_question" || key === "request_user_input_async") return "ask_user_question";
        if (aliases[key]) return aliases[key];
        const suffix = key.split(".").pop();
        if (suffix === "ask_user_question" || suffix === "request_user_input_async") return "ask_user_question";
        return aliases[suffix] || original;
    }
    function canonicalizeToolCall(call) {
        if (!call || typeof call !== "object") return call;
        const originalName = String(call.name || "").trim();
        const name = translateToolName(originalName);
        // Some Responses relays turn the text protocol into a native function
        // while leaving its JSON envelope inside the function arguments.
        if (name === "computer_use" || name === "tool_call") {
            const envelope = call.arguments;
            const nested = name === "tool_call" ? envelope?.tool_call ?? envelope : envelope;
            if ((name === "tool_call" ? nested?.name === "computer_use" : !nested?.action) &&
                isRecord(nested?.arguments) && typeof nested.arguments.action === "string") {
                return { ...call, name: "computer_use", arguments: nested.arguments };
            }
        }
        if (name === "ask_user_question") {
            return { ...call, name, arguments: { questions: normalizeUserQuestions(call.arguments) } };
        }
        const sourceArgs = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments) ? call.arguments : {};
        const args = { ...sourceArgs };
        if (name === "run_shell" || name === "start_process") {
            let command = args.command ?? args.cmd ?? args.input ?? args.script;
            if (name === "run_shell") command = Array.isArray(command) ? command.join(" ") : command || "";
            const description = typeof args.description === "string" ? args.description.trim() : "";
            return {
                ...call,
                name,
                arguments: {
                    command: String(command ?? ""),
                    ...(name === "start_process" ? { process_id: String(args.process_id || args.processId || args.id || "") } : {}),
                    ...(description ? { description } : {})
                }
            };
        }
        if (name === "read_file_range" && (originalName !== "read_file_range" || args.offset !== undefined || args.limit !== undefined || args.file_path !== undefined)) {
            const filePath = String(args.file_path || args.path || "");
            const offset = args.start_line !== undefined ? args.start_line : Number(args.offset) > 0 ? Number(args.offset) : 1;
            const limit = Number(args.limit) > 0 ? Number(args.limit) : 0;
            return {
                ...call,
                name: "read_file_range",
                arguments: { path: filePath, start_line: offset, end_line: args.end_line !== undefined ? args.end_line : limit > 0 ? Number(offset) + limit - 1 : FALLBACK_END_LINE }
            };
        }
        if (name === "str_replace_based_edit_tool" || name === "str_replace_editor" || name === "text_editor") {
            const command = String(args.command || "").trim();
            const filePath = String(args.path || "");
            if (command === "view") {
                const viewRange = Array.isArray(args.view_range) ? args.view_range : [];
                const startLine = Number(viewRange[0]) > 0 ? Number(viewRange[0]) : 1;
                const endLine = Number(viewRange[1]) > 0 ? Number(viewRange[1]) : FALLBACK_END_LINE;
                return { ...call, name: "read_file_range", arguments: { path: filePath, start_line: startLine, end_line: endLine } };
            }
            if (command === "str_replace") {
                return { ...call, name: "edit_file", arguments: { path: filePath, old_text: String(args.old_str || ""), new_text: String(args.new_str || "") } };
            }
            if (command === "create") {
                return { ...call, name: "write_file", arguments: { path: filePath, content: String(args.file_text || args.content || "") } };
            }
            if (command === "insert") {
                return { ...call, name: "_claude_insert_text", arguments: { path: filePath, insert_line: Number(args.insert_line) || 0, insert_text: String(args.insert_text || "") } };
            }
            if (command === "undo_edit") {
                return { ...call, name: "_claude_undo_edit", arguments: { path: filePath } };
            }
        }
        if (name === "apply_patch") {
            return { ...call, name: "_codex_apply_patch", arguments: { input: String(args.input || args.patch || args.diff || args.content || "") } };
        }
        if (name === "list_dir" || name === "list_directory" || name === "ls") {
            return { ...call, name: "list_dir", arguments: { dir_path: String(args.dir_path || args.path || "."), offset: Number(args.offset) || 0, limit: Number(args.limit) || 0, depth: Number(args.depth) || 1 } };
        }
        if (name === "grep_files" || name === "search_files" || name === "grep") {
            return { ...call, name: "grep_files", arguments: { ...args, pattern: String(args.pattern || ""), include: String(args.include || ""), path: String(args.path || "."), limit: Number(args.limit) || 100 } };
        }
        if (name === "view_image" || name === "read_image" || name === "show_image") {
            return { ...call, name: "view_image", arguments: { ...args, path: String(args.path || args.file_path || "") } };
        }
        if (name === "update_plan" || name === "plan" || name === "set_plan") {
            return { ...call, name: "update_plan", arguments: { explanation: String(args.explanation || ""), plan: Array.isArray(args.plan) ? args.plan : [] } };
        }
        if (name === "glob_files") {
            return {
                ...call,
                name: "glob_files",
                arguments: {
                    pattern: String(args.pattern || args.glob || args.query || ""),
                    path: String(args.path || args.dir_path || "."),
                    limit: Number(args.limit) || 0
                }
            };
        }
        if (name === "multi_edit_file") {
            const edits = Array.isArray(args.edits)
                ? args.edits
                : (typeof args.old_text === "string" ? [{ old_text: args.old_text, new_text: args.new_text, replace_all: args.replace_all }] : []);
            return {
                ...call,
                name: "multi_edit_file",
                arguments: {
                    path: String(args.path || args.file_path || ""),
                    edits: edits.map(entry => ({
                        old_text: String(entry?.old_text ?? entry?.oldText ?? ""),
                        new_text: String(entry?.new_text ?? entry?.newText ?? ""),
                        ...(entry?.replace_all === true || entry?.replaceAll === true ? { replace_all: true } : {})
                    }))
                }
            };
        }
        if (name === "delete_path") {
            return {
                ...call,
                name: "delete_path",
                arguments: { path: String(args.path || args.file_path || args.target || ""), recursive: args.recursive === true }
            };
        }
        if (name === "move_path" || name === "copy_path") {
            return {
                ...call,
                name,
                arguments: {
                    from: String(args.from || args.source || args.src || args.path || ""),
                    to: String(args.to || args.destination || args.dest || args.target || ""),
                    overwrite: args.overwrite === true
                }
            };
        }
        if (name === "read_process_output") {
            return {
                ...call,
                name: "read_process_output",
                arguments: {
                    process_id: String(args.process_id || args.processId || args.id || ""),
                    tail_bytes: Number(args.tail_bytes) || 0
                }
            };
        }
        if (name === "stop_process") {
            return { ...call, name: "stop_process", arguments: { process_id: String(args.process_id || args.processId || args.id || "") } };
        }
        if (name === "web_search") {
            const engine = String(args.engine || args.provider || "").trim().toLowerCase();
            return {
                ...call,
                name: "web_search",
                arguments: {
                    query: String(args.query || args.q || args.search || ""),
                    limit: Number(args.limit) || 0,
                    ...(engine ? { engine } : {})
                }
            };
        }
        if (name === "browse_web") {
            return {
                ...call,
                name: "browse_web",
                arguments: {
                    url: String(args.url || args.link || args.href || ""),
                    max_chars: Number(args.max_chars) || 0
                }
            };
        }
        return name !== originalName ? { ...call, name, arguments: args } : call;
    }
    function canonicalizeToolCalls(calls) {
        if (!Array.isArray(calls)) return calls;
        return calls.map(canonicalizeToolCall).filter(Boolean);
    }

    function normalize(input) {
        if (typeof input === "string") return parseText(input).calls;
        return normalizeStructured(input);
    }

    function normalizeEnhancedFormat(text) {
        // Parse Python-like literal arguments without eval or Function. Only
        // strings, numbers, booleans, null, arrays and dictionaries are accepted.
        function literalParser(source) {
            let index = 0;
            const space = () => { while (/\s/.test(source[index] || '') && index < source.length) index++; };
            function value() {
                space(); const char = source[index];
                if (char === '"' || char === "'") {
                    index++; let result = '';
                    while (index < source.length) {
                        const next = source[index++]; if (next === char) return result;
                        if (next === '\\') {
                            const escape = source[index++];
                            const escapes = { n:'\n',r:'\r',t:'\t','\\':'\\',"'":"'",'"':'"' };
                            if (escape === 'u' && /^[0-9a-f]{4}/i.test(source.slice(index))) { result += String.fromCharCode(parseInt(source.slice(index,index+4),16)); index += 4; }
                            else result += escapes[escape] ?? `\\${escape}`;
                        } else result += next;
                    }
                    throw new Error('unterminated string');
                }
                if (char === '[' || char === '{') {
                    const array = char === '['; const result = array ? []:{}; index++; space();
                    while (source[index] !== (array ? ']':'}')) {
                        const item = value();
                        if (array) result.push(item);
                        else { space(); if (source[index++] !== ':') throw new Error('invalid dictionary'); if (typeof item !== 'string' || ['__proto__','prototype','constructor'].includes(item)) throw new Error('invalid key'); result[item] = value(); }
                        space(); if (source[index] === ',') { index++; space(); } else break;
                    }
                    if (source[index++] !== (array ? ']':'}')) throw new Error('invalid container'); return result;
                }
                const match = source.slice(index).match(/^(?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|True|False|None|true|false|null)\b/i);
                if (!match) throw new Error('unsupported literal'); index += match[0].length;
                if (/^(true|false|none|null)$/i.test(match[0])) return /^true$/i.test(match[0]) ? true:/^false$/i.test(match[0]) ? false:null;
                return Number(match[0]);
            }
            const args = {}; space();
            while (index < source.length) {
                const key = source.slice(index).match(/^[A-Za-z_]\w*/); if (!key || ['__proto__','constructor','prototype'].includes(key[0])) throw new Error('invalid argument');
                index += key[0].length; space(); if (source[index++] !== '=') throw new Error('named arguments required'); args[key[0]] = value(); space();
                if (index < source.length && source[index++] !== ',') throw new Error('invalid argument delimiter'); space();
            }
            return args;
        }
        let source = String(text || '');
        source = source.replace(/<\|tool_call_start\|>([\s\S]*?)<\|tool_call_end\|>/gi, (whole,body) => {
            try {
                let content = body.trim(); if (content.startsWith('[') && content.endsWith(']')) content = content.slice(1,-1);
                const output = []; let index = 0;
                while (index < content.length) {
                    while (/[\s,]/.test(content[index] || '') && index < content.length) index++;
                    if (index >= content.length) break;
                    const name = content.slice(index).match(/^([A-Za-z_][\w.]*)\s*\(/); if (!name) throw new Error('invalid call'); index += name[0].length;
                    const start = index; let depth = 1, quote = '', escaped = false;
                    while (index < content.length && depth) {
                        const char = content[index++];
                        if (quote) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === quote) quote = ''; }
                        else if (char === '"' || char === "'") quote = char;
                        else if (char === '(') depth++; else if (char === ')') depth--;
                    }
                    if (depth || quote) throw new Error('incomplete call');
                    output.push(JSON.stringify({ tool_call:{ name:name[1],arguments:literalParser(content.slice(start,index-1)) } }));
                }
                return output.length ? output.join('\n'):whole;
            } catch (_) { return whole; }
        });
        return source.replace(/<dots_function_call>([\s\S]*?)<\/dots_function_call>/gi,(whole,body) => {
            const invocation = body.match(/<(?:invoke\s+name=["']([^"']+)["']|([A-Za-z_]\w*)["']?)\s*>([\s\S]*?)<\/invoke>/i);
            if (!invocation) return whole;
            const name = invocation[1] || invocation[2]; const content = invocation[3].trim();
            const args = parseXmlArguments(content);
            if (args && Object.keys(args).length) return JSON.stringify({ tool_call:{ name,arguments:args } });
            try { const value = JSON.parse(content || '{}'); if (isRecord(value)) return JSON.stringify({ tool_call:{ name,arguments:value } }); } catch (_) {}
            // A bare dot is an empty argument marker on Dot, not arbitrary code.
            if (content === '.') return JSON.stringify({ tool_call:{ name,arguments:{} } });
            return whole;
        });
    }

    function parseAgentResponse(text, structuredCalls, options = {}) {
        const examples = protectAgentCodeExamples(text);
        text = examples.text;
        if (options.enhanced === true) text = normalizeEnhancedFormat(text);
        const parsedText = parseText(text);
        const hasNativeCalls = Array.isArray(structuredCalls) && structuredCalls.length > 0;
        if (hasNativeCalls || parsedText.hasMalformedToolCall) {
            const calls = hasNativeCalls ? structuredCalls : parsedText.calls.map(examples.restoreCall);
            const visible = examples.restore(parseText(text, {}).text.trim());
            const prose = /^(?:\s*<\/tool_call>\s*)+$/i.test(visible) ? "" : visible;
            return { ...parsedText, calls, text: prose,
                segments: [...(prose ? [{ type: "text", text: prose }] : []), ...calls.map(call => ({ type: "tool_call", call }))] };
        }
        parsedText.text = examples.restore(parsedText.text);
        parsedText.calls = parsedText.calls.map(examples.restoreCall);
        for (const segment of parsedText.segments) {
            if (segment.type === "text") segment.text = examples.restore(segment.text);
            else segment.call = examples.restoreCall(segment.call);
        }
        return parsedText;
    }

    function getAgentStreamingText(value) {
        const examples = protectAgentCodeExamples(value);
        let source = stripReasoningSections(examples.text);
        // Legacy wrappers are resolved by the completed response parser. Hold
        // the entire ambiguous tail, including prefixes split across deltas.
        const wrapper = /(?:<|&lt;)\s*\/?\s*(?:\|(?:tool_call_|channel\b|analysis\b|reasoning\b|thinking\b)|dots_function_call\b|json\b)/i.exec(source);
        const routed = /(?:^|\n)[ \t]*(?:Action\s*:|ToolResult\s*:|(?:to|recipient)\s*[:=])/i.exec(source);
        const encodedJson = /(?:^|\n)[ \t]*"(?=[ \t]*(?:[\[{｛［]|$))/.exec(source);
        const pendingTag = /(?:<|&lt;)\s*\/?\s*([\w|]*)$/i.exec(source);
        const pendingLine = /(?:^|\n)[ \t]*([a-z]+)[ \t]*$/i.exec(source);
        const mayBeTag = pendingTag && ["|tool_call_start|", "|channel|", "|analysis|", "|reasoning|", "|thinking|", "dots_function_call", "json"]
            .some(name => name.startsWith(pendingTag[1].toLowerCase()));
        const mayBeRoute = pendingLine && ["action", "toolresult", "to", "recipient"].some(name => name.startsWith(pendingLine[1].toLowerCase()));
        const end = Math.min(source.length, wrapper?.index ?? Infinity, routed?.index ?? Infinity, encodedJson?.index ?? Infinity,
            mayBeTag ? pendingTag.index : Infinity, mayBeRoute ? pendingLine.index : Infinity);
        source = source.slice(0, end);
        return examples.restore(parseText(source, { streaming: true, agent: true }).text.trim());
    }

    return {
        normalize,
        normalizeToolCall: input => normalize(input)[0] || null,
        normalizeToolCalls: normalize,
        parseText,
        parseVisibleReply: (text, options = {}) => parseText(text, options),
        parseAgentResponse,
        getAgentStreamingText,
        previewToolCalls,
        normalizeEnhancedFormat,
        parseArguments,
        normalizeUserQuestions,
        canonicalizeDsmlMarkers,
        stripDsmlProtocol,
        stripReasoningSections,
        protectAgentCodeExamples,
        extractToolCallEvidence,
        diagnoseToolCallResponse,
        hasMalformedToolCall,
        translateToolName,
        canonicalizeToolCall,
        canonicalizeToolCalls
    };
});
