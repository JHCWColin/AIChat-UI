(function(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.AIUIRequestMetrics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    function create() { return { input:0, cached:0, output:0, reasoning:0, reasoningText:'', first:0, last:0, text:'', hasUsage:false, hasOutputUsage:false,hasReasoningUsage:false,
        cacheWrite5m:0, cacheWrite1h:0, cacheWriteOther:0, webSearches:0, searchIds:new Set(), usageRecorded:false, totalOutput:0 }; }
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
                state.output = output;
                state.totalOutput = count(output) + count(usage.thoughtsTokenCount);
                state.hasOutputUsage = true;
            }
            state.webSearches = Math.max(state.webSearches, count(usage.server_tool_use?.web_search_requests ?? usage.web_search_requests));
            const reasoning = usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens;
            if (Number.isFinite(reasoning)) { state.reasoning = reasoning; state.hasReasoningUsage = true; }
            // Gemini candidate counts already exclude thoughtsTokenCount.
            if (Number.isFinite(usage.candidatesTokenCount)) { state.reasoning = 0; state.hasReasoningUsage = true; }
        }
        state.reasoningText = update.reasoningSnapshot || state.reasoningText + (update.reasoningDelta || '');
        if (update.contentDelta || (update.contentSnapshot && update.contentSnapshot !== state.text)) {
            if (!state.first) state.first = now;
            state.last = now;
            state.text = update.contentSnapshot || state.text + (update.contentDelta || '');
        }
        return state;
    }
    function finish(state, fallbackOutput = 0) {
        const duration = state.first && state.last > state.first ? state.last - state.first : 0;
        return { input:state.input, cached:Math.min(state.input,state.cached),
            output:state.hasOutputUsage && (!state.reasoningText || state.hasReasoningUsage)
                ? Math.max(0,state.output-state.reasoning) : fallbackOutput || state.localOutput || 0,
            streamMs:duration, hasUsage:state.hasUsage };
    }
    function usageTotals(state, fallbackOutput = 0) {
        return {
            input: Math.max(0, count(state.input) - count(state.cached) - state.cacheWrite5m - state.cacheWrite1h - state.cacheWriteOther),
            output: state.hasOutputUsage ? state.totalOutput : count(fallbackOutput || state.localOutput),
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
    async function recordUsage(category, state, model, text = state?.text) {
        if (!state || state.usageRecorded) return;
        state.usageRecorded = true;
        let fallback = 0;
        if (!state.hasOutputUsage && text && globalThis.electronAPI?.countContextTokens) {
            try { fallback = await globalThis.electronAPI.countContextTokens(text, model); }
            catch (_) { /* Keep provider usage even when local estimation fails. */ }
        }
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
    return { create, ingest, finish, usageTotals, recordUsage, readUsage };
});
