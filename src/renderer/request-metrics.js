(function(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AIUIRequestMetrics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    function create() { return { input:0, cached:0, reasoningText:'', first:null, last:null, text:'', tools:new Map(), responseToolKeys:new Map(),
        hasUsage:false, hasOutputUsage:false, outputUsageAt:null,
        cacheWrite5m:0, cacheWrite1h:0, cacheWriteOther:0, webSearches:0, searchIds:new Set(), usageRecorded:false, totalOutput:0 }; }

    function mergeOutput(previous, delta, snapshot) {
        const next = previous + (delta || '');
        if (!snapshot || next.startsWith(snapshot) || next.endsWith(snapshot)) return next;
        return snapshot;
    }

    function ingestTools(state, payload, response) {
        let changed = false;
        const add = (key, name, args, delta = false) => {
            const previous = state.tools.get(key) || { name:'', args:'' };
            const input = typeof args === 'string' ? args : args && typeof args === 'object' ? JSON.stringify(args) : '';
            let nextName = name || previous.name;
            if (delta && name && !name.startsWith(previous.name)) {
                nextName = previous.name.endsWith(name) ? previous.name : previous.name + name;
            }
            const next = { name:nextName, args:delta ? previous.args + input : input || previous.args };
            if (next.name === previous.name && next.args === previous.args) return;
            state.tools.set(key, next);
            changed = true;
        };
        const openAI = (container, delta) => {
            const calls = container?.tool_calls ?? (container?.function_call ? [container.function_call] : []);
            if (!Array.isArray(calls)) return;
            for (const [index, call] of calls.entries()) {
                if (!call || typeof call !== 'object') continue;
                add(`chat:${call.index ?? index}`, call.function?.name ?? call.name, call.function?.arguments ?? call.arguments, delta);
            }
        };
        const choice = payload?.choices?.[0];
        openAI(choice?.delta, true);
        openAI(choice?.message ?? payload?.message ?? payload, false);

        const responsesKey = (id, callId, index) => {
            const keys = [id, callId, index].filter(value => value != null && value !== '');
            const key = keys.map(value => state.responseToolKeys.get(value)).find(Boolean) ?? `response:${keys[0] ?? 0}`;
            for (const value of keys) state.responseToolKeys.set(value, key);
            return key;
        };
        const responsesItem = (item, index) => {
            if (item?.type !== 'function_call' && item?.type !== 'custom_tool_call') return;
            add(responsesKey(item.id, item.call_id, index), item.name, item.arguments ?? item.input);
        };
        responsesItem(payload?.item, payload?.output_index);
        if (Array.isArray(response?.output)) response.output.forEach(responsesItem);
        const type = payload?.type || '';
        if (/^response\.(?:function_call_arguments|custom_tool_call_input)\.(?:delta|done)$/.test(type)) {
            add(responsesKey(payload.item_id, payload.call_id, payload.output_index), payload.name,
                payload.delta ?? payload.arguments ?? payload.input, type.endsWith('.delta'));
        }

        const claudeBlock = (block, index, starting = false) => {
            if (block?.type !== 'tool_use') return;
            const input = starting && block.input && !Object.keys(block.input).length ? undefined : block.input;
            add(`claude:${index}`, block.name, input);
        };
        const blocks = payload?.message?.content ?? payload?.content;
        if (Array.isArray(blocks)) blocks.forEach((block, index) => claudeBlock(block, index));
        if (type === 'content_block_start') claudeBlock(payload.content_block ?? payload.block, payload.index, true);
        if (type === 'content_block_delta' && typeof payload.delta?.partial_json === 'string') {
            add(`claude:${payload.index ?? payload.block_index}`, '', payload.delta.partial_json, true);
        }

        const parts = payload?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
            for (const [index, part] of parts.entries()) {
                const call = part?.functionCall;
                if (call) add(`gemini:${call.id ?? index}`, call.name, call.args);
            }
        }
        return changed;
    }

    function outputText(state) {
        return [state.reasoningText, state.text, ...Array.from(state.tools.values(), tool => [tool.name, tool.args].filter(Boolean).join('\n'))]
            .filter(Boolean).join('\n');
    }

    function estimateOutput(state, model, fallbackText = '') {
        const text = outputText(state) || fallbackText;
        if (!text) return Promise.resolve(0);
        if (state.estimate?.text !== text || state.estimate.model !== model) {
            const result = Promise.resolve().then(() => globalThis.electronAPI?.countContextTokens?.(text, model)).then(count, () => 0);
            state.estimate = { text, model, result };
        }
        return state.estimate.result;
    }

    const needsEstimate = state => !state.hasOutputUsage || (state.last !== null && state.outputUsageAt < state.last);
    function ingest(state, payload, update = {}, now = performance.now()) {
        const response = payload?.response || payload;
        const usage = response?.usage || payload?.message?.usage || payload?.usageMetadata
            || (Number.isFinite(payload?.eval_count) ? { input_tokens:payload.prompt_eval_count, output_tokens:payload.eval_count } : null);
        for (const item of [payload?.item, ...(Array.isArray(response?.output) ? response.output : [])]) {
            if (item?.type === 'web_search_call' && item.status === 'completed' && item.id) state.searchIds.add(item.id);
        }
        if (usage) {
            const input = usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount;
            const cached = usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cachedContentTokenCount;
            const creation = usage.cache_creation;
            const write = usage.cache_creation_input_tokens ?? usage.input_tokens_details?.cache_write_tokens ?? usage.prompt_tokens_details?.cache_write_tokens;
            if (Number.isFinite(write) || creation) {
                state.cacheWrite5m = count(creation?.ephemeral_5m_input_tokens);
                state.cacheWrite1h = count(creation?.ephemeral_1h_input_tokens);
                state.cacheWriteOther = Math.max(0, count(write) - state.cacheWrite5m - state.cacheWrite1h);
            }
            if (Number.isFinite(input)) {
                // Anthropic's input_tokens excludes both cache reads and writes.
                const created = creation || Number.isFinite(usage.cache_creation_input_tokens)
                    ? state.cacheWrite5m + state.cacheWrite1h + state.cacheWriteOther : 0;
                state.input = input + count(usage.cache_read_input_tokens) + created;
                state.hasUsage = true;
            }
            if (Number.isFinite(cached)) state.cached = cached;
            const output = usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount;
            if (Number.isFinite(output)) {
                state.totalOutput = count(output) + count(usage.thoughtsTokenCount);
                state.hasOutputUsage = true;
                state.outputUsageAt = now;
            }
            state.webSearches = Math.max(state.webSearches, count(usage.server_tool_use?.web_search_requests ?? usage.web_search_requests));
        }
        const nextText = mergeOutput(state.text, update.contentDelta, update.contentSnapshot);
        const nextReasoning = mergeOutput(state.reasoningText, update.reasoningDelta, update.reasoningSnapshot);
        if (ingestTools(state, payload, response) || nextText !== state.text || nextReasoning !== state.reasoningText) {
            state.first ??= now;
            state.last = now;
        }
        state.text = nextText;
        state.reasoningText = nextReasoning;
        return state;
    }
    function finish(state, fallbackOutput = 0) {
        const duration = state.first !== null ? state.last - state.first : 0;
        return { input:state.input, cached:Math.min(state.input,state.cached),
            output:needsEstimate(state) ? Math.max(state.totalOutput, fallbackOutput || state.localOutput || 0) : state.totalOutput,
            streamMs:duration, hasUsage:state.hasUsage };
    }
    function usageTotals(state, fallbackOutput = 0) {
        return {
            input: Math.max(0, count(state.input) - count(state.cached) - state.cacheWrite5m - state.cacheWrite1h - state.cacheWriteOther),
            output: finish(state, fallbackOutput).output,
            cacheRead: count(state.cached),
            cacheWrite5m: state.cacheWrite5m,
            cacheWrite1h: state.cacheWrite1h,
            cacheWriteOther: state.cacheWriteOther,
            webSearches: Math.max(state.webSearches, state.searchIds.size)
        };
    }
    const usageKey = 'aiui_local_usage_statistics';
    const readLocalUsage = () => JSON.parse(globalThis.localStorage.getItem(usageKey) || '{}');
    function readUsage(days, includeDaily) {
        if (globalThis.electronAPI?.getUsageStatistics) return globalThis.electronAPI.getUsageStatistics(days, includeDaily);
        const data = readLocalUsage();
        const now = new Date();
        const totals = globalThis.AIUIUsageBuckets.read(data, days, now);
        return includeDaily ? { totals, daily: globalThis.AIUIUsageBuckets.readDaily(data, days, now) } : totals;
    }
    async function recordUsage(category, state, model, text) {
        if (!state || state.usageRecorded) return;
        state.usageRecorded = true;
        const fallback = needsEstimate(state) ? await estimateOutput(state, model, text) : 0;
        const totals = usageTotals(state, fallback);
        if (globalThis.electronAPI?.addUsageStatistics) {
            globalThis.electronAPI.addUsageStatistics(category, totals);
        } else if (globalThis.AIUIUsageBuckets) {
            try {
                const next = globalThis.AIUIUsageBuckets.add(readLocalUsage(), category, totals);
                if (!next) return;
                globalThis.localStorage.setItem(usageKey, JSON.stringify(next));
                globalThis.dispatchEvent(new Event('aiui-usage-changed'));
            } catch (error) { console.warn('无法保存用量统计', error); }
        }
    }
    return { create, ingest, finish, estimateOutput, needsEstimate, usageTotals, recordUsage, readUsage };
});
