(function(root, factory) {
    const commonJS = typeof module === 'object' && module.exports;
    const api = factory(commonJS ? require('./model-catalog') : root.AIUIModelCatalog);
    if (commonJS) module.exports = api;
    if (root) root.AIUIModelCapabilities = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(catalog) {
    const families = [
        [/^(?:gpt-|o[134](?:$|[-_.:@+]))/, 'openai', ['openai']],
        [/^claude-/, 'anthropic', ['anthropic', 'google-vertex']],
        [/^grok-/, 'xai', ['xai']],
        [/^deepseek-/, 'deepseek', ['deepseek']],
        [/^glm-/, 'zhipu', ['zai', 'zhipuai']],
        [/^(?:kimi-|moonshot-)/, 'moonshot', ['moonshotai', 'moonshotai-cn']],
        [/^qwen[-\d]/, 'qwen', ['alibaba-cn', 'alibaba']],
        [/^gemini-/, 'google', ['google', 'google-vertex']],
        [/^(?:hy(?:\d|-)|hunyuan)/, 'tencent', ['tencent-tokenhub', 'tencent-token-plan', 'tencent-token-plan-intl']]
    ];
    const knownEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent'];
    const fixed = { provider: 'unknown', mechanism: 'fixed', values: ['default'], default: 'default' };
    const providers = Object.fromEntries(Object.entries(catalog || {}).map(([key, value]) => [key,
        new Map(Object.entries(value.models).map(([id, record]) => [id.toLowerCase(), record]))
    ]));
    const family = name => families.find(([pattern]) => pattern.test(name));
    const relayNames = new Map();
    for (const [slug, record] of providers.openrouter) {
        const name = slug.split('/').at(-1);
        if (!name.includes(':')) relayNames.set(name, relayNames.has(name) ? null : record);
    }
    const legacy = new Map();
    function addLegacy(names, context, output, ...options) {
        for (const name of names.split(' ')) legacy.set(name, [context, 0, output, ...options]);
    }
    // Models still used through compatible endpoints after leaving a primary catalog.
    addLegacy('gpt-5 gpt-5-mini gpt-5-nano', 400000, 128000, ['effort','minimal','low','medium','high']);
    addLegacy('gpt-5-pro', 400000, 272000, ['effort','high']);
    addLegacy('o1 o3 o3-pro o4-mini', 200000, 100000, ['effort','low','medium','high']);
    addLegacy('o1-mini', 128000, 65536);
    addLegacy('gpt-4.1-nano', 1047576, 32768);
    addLegacy('claude-sonnet-4-5', 200000, 64000, ['toggle'], ['budget',1024,63999]);
    addLegacy('claude-sonnet-4 claude-opus-4 claude-opus-4-1 claude-3-7-sonnet', 200000, 32000, ['toggle'], ['budget',1024,0]);
    addLegacy('claude-mythos-preview', 1000000, 128000, ['effort','low','medium','high','max']);
    addLegacy('grok-3-mini grok-3-mini-fast', 131072, 0, ['effort','low','high']);
    addLegacy('grok-3 grok-4 grok-4-0709', 256000, 0);
    addLegacy('grok-4-1-fast-reasoning grok-4-1-fast-non-reasoning grok-4.1-fast', 2000000, 0);
    addLegacy('deepseek-chat', 1048576, 0, ['toggle']);
    addLegacy('deepseek-reasoner', 1048576, 0);
    addLegacy('deepseek-v4.1-flash', 1048576, 393216, ['toggle'], ['effort','low','high','max']);
    addLegacy('kimi-k2.5', 262144, 0, ['toggle']);
    addLegacy('kimi-k2-thinking kimi-k2-thinking-turbo kimi-k2-0905-preview', 262144, 0);
    addLegacy('kimi-k2 kimi-k2-0711-preview', 131072, 0);
    addLegacy('moonshot-v1-8k moonshot-v1-8k-vision-preview', 8192, 0);
    addLegacy('moonshot-v1-32k moonshot-v1-32k-vision-preview', 32768, 0);
    addLegacy('moonshot-v1-128k moonshot-v1-128k-vision-preview', 131072, 0);
    addLegacy('qwen3-max qwen3-max-preview', 262144, 0);
    addLegacy('gemini-3-pro-preview', 1048576, 65536, ['effort','low','high']);
    addLegacy('hunyuan-t1 hunyuan-turbos-latest', 128000, 0);

    const routePatterns = [
        [/^openrouter\.ai\//, 'openrouter'],
        [/^open\.bigmodel\.cn\//, 'zhipuai'],
        [/^api\.z\.ai\//, 'zai'],
        [/^api\.moonshot\.cn\//, 'moonshotai-cn'],
        [/^api\.(?:moonshot\.ai|kimi\.ai)\//, 'moonshotai'],
        [/^(?:dashscope|[\w.-]+\.maas)\.aliyuncs\.com\//, 'alibaba-cn'],
        [/^dashscope-(?:intl|us)\.aliyuncs\.com\//, 'alibaba'],
        [/^tokenhub\.tencentmaas\.com\//, 'tencent-tokenhub'],
        [/^api\.(?:lkeap|hunyuan)\.cloud\.tencent\.com\//, 'tencent-tokenhub'],
        [/^api\.deepseek\.com\//, 'deepseek'],
        [/^[\w.-]*aiplatform\.googleapis\.com\//, 'google-vertex']
    ];
    function routeFor(baseURL) {
        try {
            const { hostname, pathname } = new URL(baseURL);
            return routePatterns.find(([pattern]) => pattern.test(hostname + pathname))?.[1];
        } catch (_) { return undefined; }
    }

    function modelParts(model) {
        return String(model || '').toLowerCase().split('/').map(part => part.trim()).filter(Boolean);
    }

    function primaryModelName(model) {
        const parts = modelParts(model);
        return parts.find(family) || parts.at(-1) || '';
    }

    // Preserve routing prefixes and suffixes so similarly named models remain distinguishable.
    function displayName(model) {
        const normalized = String(model || '').trim()
            .replace(/^.*\//, '')
            .replace(/:.*/, '');
        return normalized.split('/').map(part => {
            if (/^claude-/i.test(part)) {
                part = part.replace(/-(\d{1,2})-(\d{1,2})(?=$|[-:@+])/, '-$1.$2');
            }
            return part.split(/[-\s]+/).filter(Boolean).map(word =>
                /^gpt$/i.test(word) ? 'GPT' : word[0].toUpperCase() + word.slice(1)
            ).join(' ');
        }).join('/');
    }

    function candidates(name) {
        const result = [name];
        const snapshot = name.replace(/(?:[-@](?:20\d{6}|20\d\d-\d\d-\d\d)|@default)(?=$|[:+])/, '');
        if (snapshot !== name) result.push(snapshot);
        const variant = snapshot.replace(/[:+].*$/, '');
        if (variant !== snapshot) result.push(variant);
        // These stems are also used with profile-specific suffixes by compatible gateways.
        const alias = /^(gpt-5\.6|claude-haiku-5-5|deepseek-v4\.1-flash)(?:-[^-]+)$/.exec(variant);
        if (alias) result.push(alias[1]);
        return result;
    }

    function defaultFor(name, provider, mechanism, values, route) {
        const model = name.replace(/[-@]20\d\d(?:-?\d\d){2}$/, '').replace(/-\d{4}$/, '');
        let value;
        if (provider === 'zhipu') value = mechanism === 'thinking-toggle' ? 'on' : 'max';
        if (provider === 'moonshot') value = /^kimi-k2\.[56]$/.test(model) ? (route?.startsWith('alibaba') ? 'off' : 'on') : 'max';
        if (provider === 'deepseek') value = model === 'deepseek-chat' ? 'off' : 'high';
        if (provider === 'qwen' && model === 'qwen4-max') value = 'high';
        if (provider === 'qwen' && /^qwen3\.8-(?:max|flash|omni-flash)$/.test(model)) value = 'xhigh';
        if (provider === 'qwen' && /^qwen3\.[567](?:-|$)/.test(model)) value = 'on';
        if (provider === 'qwen' && /^qwen-(?:plus|flash)(?:-latest)?$/.test(model)) value = 'off';
        if (provider === 'openai') {
            if (/^gpt-5\.[124](?:$|-(?:mini|nano)$)/.test(model)) value = 'none';
            else if (!/^gpt-6(?:\.\d+)?-astra/.test(model) && !model.endsWith('-pro')) value = 'medium';
        }
        if (provider === 'anthropic') {
            if (/^claude-(?:opus|haiku)-5-5/.test(model)) value = 'medium';
            else value = mechanism === 'budget' ? 'off' : 'high';
        }
        if (provider === 'xai') {
            if (/^grok-3-mini/.test(model)) value = 'low';
            if (/^grok-4\.[567]$/.test(model)) value = 'high';
        }
        if (provider === 'google') {
            if (model === 'gemini-2.5-flash-lite') value = 'off';
            else if (mechanism === 'thinking-budget') value = 'auto';
            else if (model === 'gemini-3.5-flash-lite') value = 'minimal';
            else if (/^gemini-3(?:\.1)?-(?:pro|flash)-preview/.test(model)) value = 'high';
        }
        return values.includes(value) ? value : 'default';
    }

    function reasoningControls(name, provider, record, route) {
        const [, , outputLimit, ...options] = record;
        let toggle = options.some(([type]) => type === 'toggle');
        const efforts = options.find(([type]) => type === 'effort')?.slice(1).filter(value => knownEfforts.includes(value)) || [];
        // Persistent is an experimental Responses mode outside the public effort enum.
        if (route !== 'openrouter' && candidates(name).includes('gpt-6.3-astra') && !efforts.includes('persistent')) {
            efforts.push('persistent');
        }
        const budget = options.find(([type]) => type === 'budget');
        const min = Math.max(1, budget?.[1] || 1);
        const max = budget ? (budget[2] || (provider === 'anthropic' && outputLimit > min ? outputLimit - 1 : null)) : null;
        let mechanism = 'fixed';
        if (provider === 'deepseek' && efforts.length) mechanism = 'thinking-effort';
        else if (provider === 'zhipu' && efforts.length) {
            mechanism = 'thinking-effort';
            toggle = /^glm-5\.2(?:$|-)/.test(name);
        }
        else if (provider === 'anthropic' && efforts.length) mechanism = /^claude-opus-4-5(?:$|-)/.test(name) ? 'manual-effort' : 'adaptive-effort';
        else if (provider === 'google' && efforts.length) mechanism = 'thinking-level';
        else if (provider === 'google' && budget) mechanism = 'thinking-budget';
        else if (provider === 'qwen' && (efforts.length || budget)) mechanism = 'qwen-thinking';
        else if (efforts.length) mechanism = 'effort';
        else if (budget) mechanism = 'budget';
        else if (toggle) mechanism = 'thinking-toggle';
        const values = [];
        if (toggle) {
            values.push('off');
            if (!efforts.length && mechanism !== 'thinking-budget' && provider !== 'anthropic') values.push('on');
        }
        values.push(...efforts);
        if (mechanism === 'thinking-budget') values.push('auto');
        if (max >= min) {
            values.push(...[...new Set([min, 1024, 4096, 8192, 16384, max])]
                .filter(value => value >= min && value <= max).sort((a, b) => a - b).map(String));
        }
        const defaultValue = route === 'openrouter' ? 'default' : defaultFor(name, provider, mechanism, values, route);
        if (defaultValue === 'default') values.unshift('default');
        return { mechanism, values, default: defaultValue, minBudget: max ? min : null, maxBudget: max, toggle };
    }

    function get(model, baseURL) {
        const parts = modelParts(model);
        const name = primaryModelName(model);
        const [, provider, native] = family(name) || [];
        if (!provider) return { ...fixed, model: name };
        const route = routeFor(baseURL);
        const slug = parts.slice(0, parts.indexOf(name) + 1).join('/');
        const names = candidates(name);
        // Exact provider records win before resolving snapshots or legacy aliases.
        let source = route;
        let record = providers[route]?.get(slug) || providers[route]?.get(name);
        if (!record && route === 'openrouter') record = providers[route]?.get(slug.replace(/:(?:free|nitro|extended)$/, ''));
        for (const candidate of names) {
            if (record) break;
            source = native.find(key => providers[key]?.has(candidate));
            record = providers[source]?.get(candidate) || legacy.get(candidate);
        }
        if (!record) {
            source = 'openrouter';
            record = providers[source].get(slug) || relayNames.get(name);
        }
        const routing = route === 'openrouter' ? route : source === 'openrouter' ? undefined : route;
        if (!record) return { ...fixed, model: name };
        return { model: name, provider, route: routing, contextWindow: record[0] || null, inputLimit: record[1] || null,
            outputLimit: record[2] || null, ...reasoningControls(name, provider, record, routing) };
    }

    function normalizeDepth(value) {
        return value === 'persistant' ? 'persistent' : value;
    }

    function preferredEndpoint(model, baseURL, endpoint, selected) {
        if (endpoint === '/chat/completions' && normalizeDepth(selected) === 'persistent' &&
            get(model, baseURL).values.includes('persistent') && /^https:\/\/api\.openai\.com(?:\/|$)/i.test(baseURL)) {
            return '/responses';
        }
        return endpoint;
    }

    function accepts(capability, value) {
        const text = String(normalizeDepth(value));
        return capability.values.includes(text) || (capability.maxBudget > 0 && /^\d+$/.test(text) &&
            Number(text) >= capability.minBudget && Number(text) <= capability.maxBudget);
    }

    function compatible(previous, next, value) {
        return previous.provider === next.provider && previous.mechanism === next.mechanism && accepts(next, value);
    }

    function map(payload, model, endpoint, selected, baseURL) {
        const cap = get(model, baseURL);
        const value = accepts(cap, selected) ? String(normalizeDepth(selected)) : cap.default;
        const { reasoning_effort, reasoning, thinking, output_config, thinking_budget, enable_thinking, extra_body, ...result } = payload;
        const messages = endpoint === '/messages' || endpoint === '/v1/messages';
        const chat = endpoint === '/chat/completions';
        const responses = endpoint === '/responses';
        const budget = /^\d+$/.test(value) ? Number(value) : null;
        const enabled = !['off', 'none'].includes(value);

        if (responses && value !== 'persistent' && Array.isArray(result.input)) {
            result.input = result.input.filter(item =>
                !['reasoning_deadline', 'current_time_reminder', 'clock_call', 'clock_call_output'].includes(item?.type));
        }
        if (cap.route === 'openrouter' && (chat || responses)) {
            if (value === 'off' || value === 'on') result.reasoning = { enabled };
            else if (budget !== null) result.reasoning = { max_tokens: budget };
            else if (knownEfforts.includes(value)) result.reasoning = { effort: value };
        } else if (cap.provider === 'anthropic' && messages) {
            if (budget !== null) {
                result.thinking = { type: 'enabled', budget_tokens: budget };
                if (!result.max_tokens || result.max_tokens <= budget) result.max_tokens = Math.min(budget + 4096, cap.outputLimit || Infinity);
                delete result.temperature;
                delete result.top_p;
            } else if (value === 'off' && cap.toggle && cap.mechanism !== 'budget') {
                result.thinking = { type: 'disabled' };
            } else if (cap.mechanism === 'adaptive-effort' || cap.mechanism === 'manual-effort') {
                if (cap.mechanism === 'adaptive-effort') {
                    result.thinking = { type: 'adaptive' };
                    delete result.temperature;
                    delete result.top_p;
                }
                if (knownEfforts.includes(value)) result.output_config = { effort: value };
            }
        } else if (cap.provider === 'google' && (chat || endpoint === '/gemini')) {
            const native = endpoint === '/gemini';
            if (cap.mechanism === 'thinking-level' && knownEfforts.includes(value)) {
                if (native) result.generationConfig = { ...result.generationConfig, thinkingConfig: { thinkingLevel: value.toUpperCase() } };
                else result.extra_body = { google: { thinking_config: { thinking_level: value } } };
            } else if (cap.mechanism === 'thinking-budget' && value !== 'default') {
                const limit = budget ?? (enabled ? -1 : 0);
                if (native) result.generationConfig = { ...result.generationConfig, thinkingConfig: { thinkingBudget: limit } };
                else result.extra_body = { google: { thinking_config: { thinking_budget: limit } } };
            }
        } else if (chat && cap.route?.startsWith('alibaba') && ['deepseek','zhipu','moonshot'].includes(cap.provider)) {
            if (cap.toggle && value !== 'default') result.enable_thinking = enabled;
            if (knownEfforts.includes(value)) result.reasoning_effort = value;
        } else if (cap.provider === 'deepseek' || cap.provider === 'zhipu') {
            if (['thinking-toggle', 'thinking-effort'].includes(cap.mechanism) && value !== 'default') {
                if (chat || (messages && cap.provider === 'deepseek')) result.thinking = { type: enabled ? 'enabled' : 'disabled' };
                if (enabled && chat && cap.mechanism === 'thinking-effort') result.reasoning_effort = value;
                if (enabled && messages && cap.provider === 'deepseek' && cap.mechanism === 'thinking-effort') result.output_config = { effort: value };
                if (responses && cap.provider === 'deepseek' && cap.mechanism === 'thinking-effort') result.reasoning = { effort: enabled ? value : 'none' };
                if (enabled && cap.provider === 'deepseek') delete result.temperature;
            }
        } else if (cap.provider === 'qwen' && chat) {
            if (cap.toggle && value !== 'default') result.enable_thinking = enabled;
            if (budget !== null) result.thinking_budget = budget;
            else if (knownEfforts.includes(value)) result.reasoning_effort = value;
        } else if (cap.provider === 'moonshot' && chat && cap.mechanism === 'thinking-toggle' && value !== 'default') {
            result.thinking = { type: enabled ? 'enabled' : 'disabled' };
        } else if (cap.mechanism === 'effort') {
            if (chat && knownEfforts.includes(value)) result.reasoning_effort = value;
            if (responses && value === 'persistent') {
                result.reasoning = { experimental: { persistent: { deadline: '24h' } } };
                const tools = result.tools || [];
                if (!tools.some(tool => tool.type === 'clock')) result.tools = [...tools, { type: 'clock' }];
            } else if (responses && ['openai', 'xai'].includes(cap.provider) && knownEfforts.includes(value)) {
                result.reasoning = { effort: value };
            }
            if (cap.provider === 'openai' && enabled) {
                delete result.temperature;
                delete result.top_p;
                delete result.top_logprobs;
            }
            if (cap.provider === 'moonshot') delete result.temperature;
        }
        return result;
    }

    const registry = Object.create(null);
    for (const name of new Set([...legacy.keys(), ...families.flatMap(([, , keys]) => keys.flatMap(key => [...providers[key].keys()]))])) {
        if (family(name)) registry[name] = get(name);
    }
    return { registry, get, primaryModelName, displayName, preferredEndpoint, normalizeDepth, accepts, compatible, map,
        label: value => value === 'default' ? 'Automatic' : /^\d+$/.test(value) ? `${Number(value).toLocaleString()} tokens` : value };
});
