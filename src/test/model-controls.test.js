const test = require('node:test');
const assert = require('node:assert/strict');
const capabilities = require('../renderer/model-capabilities');
const metrics = require('../renderer/request-metrics');
const normalizer = require('../renderer/tool-call-normalizer');

test('model picker display names normalize routed model ids', () => {
    const names = {
        'gpt-6.3-astra': 'GPT 6.3 Astra',
        'gpt-4o-mini': 'GPT 4o Mini',
        'claude-fable-5-2': 'Claude Fable 5.2',
        'claude-sonnet-5-5': 'Claude Sonnet 5.5',
        'anthropic/claude-3-7-sonnet-20250219': 'Claude 3.7 Sonnet 20250219',
        'nvidia/nemotron-3.5-lightning:free': 'Nemotron 3.5 Lightning',
        'recursive/flint-v1.1:free': 'Flint V1.1',
        'gemini-3-pro-preview': 'Gemini 3 Pro Preview',
        'model-2-5-coder': 'Model 2 5 Coder',
        'DeepSeek-v4.1-flash': 'DeepSeek V4.1 Flash'
    };
    for (const [id, name] of Object.entries(names)) assert.equal(capabilities.displayName(id), name);
});

test('model contracts distinguish adaptive thinking, effort, switches and token budgets', () => {
    const sol = capabilities.get('gpt-6.1-sol');
    assert.deepEqual(sol.values,['low','medium','high','xhigh','max']);
    assert.equal(sol.default,'medium');
    assert.equal(capabilities.get('gemini-2.5-pro').values.includes('off'),false);
    assert.equal(capabilities.get('claude-opus-4-6').values.includes('xhigh'),false);
    assert.equal(capabilities.get('claude-opus-4-8').values.includes('xhigh'),true);
    assert.equal(capabilities.compatible(sol,capabilities.get('gpt-6.1-terra'),'max'),true);
    assert.equal(capabilities.compatible(sol,capabilities.get('deepseek-flash'),'high'),false);
});

test('GPT-6.3 Astra persistent uses the hosted clock, respects saved aliases and stays model-specific', () => {
    const model = 'gpt-6.3-astra';
    const cap = capabilities.get('openai/gpt-6.3-astra-2026-12-11');
    assert.deepEqual([cap.contextWindow, cap.inputLimit, cap.outputLimit], [1050000, 922000, 128000]);
    assert.deepEqual(cap.values, ['default', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent']);
    const memory = { type:'function', name:'manage_memory' };
    const payload = { temperature:0.7, reasoning:{ effort:'high' }, tools:[memory] };
    const mapped = capabilities.map(payload,model,'/responses','persistant');
    assert.deepEqual(mapped, { reasoning:{ experimental:{ persistent:{ deadline:'24h' } } }, tools:[memory,{ type:'clock' }] });
    assert.deepEqual(capabilities.map(mapped,model,'/responses','persistent'),mapped);
    assert.equal(capabilities.preferredEndpoint(model,'https://api.openai.com/v1','/chat/completions','persistent'),'/responses');
    assert.deepEqual(capabilities.map({},model,'/chat/completions','persistant'),{ reasoning_effort:'persistent' });
    assert.deepEqual(capabilities.map({},model,'/responses','max'),{ reasoning:{ effort:'max' } });
    assert.equal(capabilities.get('gpt-6.2-astra').values.includes('persistent'),false);
    assert.equal(capabilities.get('openai/gpt-6.3-astra','https://openrouter.ai/api/v1').values.includes('persistent'),false);
    const state = [{ type:'reasoning_deadline', id:'d' },{ type:'clock_call',id:'a' },{ type:'clock_call_output',id:'b' }];
    const protocol = require('../renderer/agent-protocol');
    assert.deepEqual(protocol.collectResponsesReasoningItems({ output:state }),state);
    assert.deepEqual(capabilities.map({ input:state },model,'/responses','high').input,[]);
});

test('protocol mapping never sends one vendors parameter to another vendor or endpoint', () => {
    const stale = { temperature:.7,reasoning_effort:'invalid',thinking:{ type:'enabled',budget_tokens:999 },reasoning:{ effort:'invalid' },output_config:{ effort:'max' } };
    assert.deepEqual(capabilities.map(stale,'unknown','/responses','high'),{ temperature:.7 });
    assert.deepEqual(capabilities.map(stale,'gpt-6.1-sol','/responses','none'),{ reasoning:{ effort:'medium' } });
    assert.deepEqual(capabilities.map(stale,'gpt-6.1-sol','/chat/completions','high'),{ reasoning_effort:'high' });
    assert.deepEqual(capabilities.map(stale,'claude-opus-4-8','/v1/messages','xhigh'),{ thinking:{ type:'adaptive' },output_config:{ effort:'xhigh' } });
    assert.deepEqual(capabilities.map(stale,'claude-opus-4-8','/responses','xhigh'),{ temperature:.7 });
    assert.deepEqual(capabilities.map(stale,'deepseek-flash','/chat/completions','off'),{ temperature:.7,thinking:{ type:'disabled' } });
    assert.deepEqual(capabilities.map(stale,'deepseek-flash','/chat/completions','max'),{ thinking:{ type:'enabled' },reasoning_effort:'max' });
    const budget = capabilities.map({ max_tokens:1024 },'claude-sonnet-4-5','/v1/messages','4096');
    assert.equal(budget.thinking.budget_tokens,4096); assert.ok(budget.max_tokens>4096); assert.equal(budget.output_config,undefined);
    const gemini = capabilities.map(stale,'gemini-2.5-pro','/chat/completions','auto');
    assert.deepEqual(gemini.extra_body,{ google:{ thinking_config:{ thinking_budget:-1 } } });
    for (const config of Object.values(capabilities.registry)) {
        assert.ok(config.values.includes(config.default),config.model);
        assert.equal(capabilities.get(config.model).model,config.model);
    }
});

test('reasoning aliases keep the most specific rule for the first model segment', () => {
    const protocol = require('../renderer/agent-protocol');
    for (const name of ['gpt-5.6', 'openai/gpt-5.6', 'jshdfuishrf/gpt-5.6', 'gpt-5.6/claude-5-5']) {
        assert.deepEqual(capabilities.map({ model: name }, name, '/responses', 'max'), {
            model: name, reasoning: { effort: 'max' }
        });
        assert.equal(protocol.isClaudeModel(name), false);
    }
    assert.equal(protocol.isClaudeModel('openrouter/anthropic/claude-haiku-5-5'), true);
    assert.equal(capabilities.get('anthropic/claude-haiku-5-5-provider').default, 'medium');
    assert.equal(capabilities.get('vendor/gemini-2.5-flash-lite-20261201').default, 'off');
    assert.equal(capabilities.get('gpt-5.60').provider, 'unknown');
    for (const name of ['glm-5.3', 'zai/glm-5.3-flash', 'vendor/glm-5.3-20260814']) {
        assert.deepEqual(capabilities.map({ model: name }, name, '/chat/completions', 'off'), {
            model: name, thinking: { type: 'enabled' }, reasoning_effort: 'max'
        });
    }
    assert.equal(capabilities.get('glm-5.3-hudsbfiusrf').provider, 'unknown');
});

test('catalog resolves model-specific context and reasoning by provider', () => {
    const windows = {
        'gpt-6.2-sol': 1050000, 'claude-haiku-4-5': 200000, 'grok-4.7': 500000,
        'claude-opus-5-6': 1000000, 'claude-sonnet-5-6': 1000000,
        'deepseek-v4-pro': 1048576, 'glm-5.3-flash': 1000000, 'kimi-k3.1-pro': 1048576,
        'qwen/qwen4-max': 1000000, 'models/gemini-4-neon': 1048576, 'hy4': 1048576
    };
    for (const [model, context] of Object.entries(windows)) assert.equal(capabilities.get(model).contextWindow, context, model);
    const relay = 'https://openrouter.ai/api/v1';
    assert.equal(capabilities.get('z-ai/glm-5.4', relay).contextWindow, 1048576);
    assert.equal(capabilities.get('z-ai/glm-5.4').contextWindow, 1000000);
    assert.equal(capabilities.get('gpt-6.2-sol').inputLimit, 922000);
    assert.deepEqual(capabilities.get('gemini-helium').values, ['default', 'minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.equal(capabilities.get('deepseek/deepseek-v4.1-flash-1214', relay).outputLimit, 262144);
    assert.equal(capabilities.get('deepseek-v4.1-flash-1214', 'https://dashscope.aliyuncs.com/').outputLimit, 393216);
    assert.deepEqual(capabilities.map({},'z-ai/glm-5.4','/chat/completions','max',relay), { reasoning: { effort: 'max' } });
    assert.deepEqual(capabilities.map({},'glm-5.2','/chat/completions','off'), { thinking: { type: 'disabled' } });
    assert.deepEqual(capabilities.map({},'kimi-k3.1-pro','/chat/completions'), { reasoning_effort: 'max' });
    assert.deepEqual(capabilities.map({},'hy4','/chat/completions','none'), { reasoning_effort: 'none' });
    assert.deepEqual(capabilities.map({},'qwen4-max','/chat/completions','60000'), { thinking_budget: 60000 });
    assert.deepEqual(capabilities.map({},'qwen3.6-plus','/chat/completions','off'), { enable_thinking: false });
    assert.deepEqual(capabilities.map({},'gemini-4-neon','/gemini','xhigh'), {
        generationConfig: { thinkingConfig: { thinkingLevel: 'XHIGH' } }
    });
});

test('metrics count all generated tokens and exclude response metadata from stream timing', () => {
    const state = metrics.create();
    metrics.ingest(state,{ usage:{ prompt_tokens:100,prompt_tokens_details:{ cached_tokens:60 } } },{},10);
    metrics.ingest(state,{}, { contentDelta:'hello ' },1000);
    metrics.ingest(state,{}, { contentDelta:'world' },2000);
    metrics.ingest(state,{ usage:{ completion_tokens:80,completion_tokens_details:{ reasoning_tokens:50 } } },{ contentSnapshot:'hello world' },9000);
    assert.deepEqual(metrics.finish(state),{ input:100,cached:60,output:80,streamMs:1000,hasUsage:true });
    const claude = metrics.create();
    metrics.ingest(claude,{ message:{ usage:{ input_tokens:20,cache_read_input_tokens:50,cache_creation_input_tokens:30 } } });
    metrics.ingest(claude,{ usage:{ output_tokens:10 } });
    assert.equal(metrics.finish(claude).input,100); assert.equal(metrics.finish(claude).cached,50);
});

test('metrics time and estimate tool-only native and text streams before the tool protocol is stripped', async t => {
    const samples = [];
    const previous = globalThis.electronAPI;
    globalThis.electronAPI = { countContextTokens: async text => { samples.push(text); return 20; } };
    t.after(() => { if (previous === undefined) delete globalThis.electronAPI; else globalThis.electronAPI = previous; });
    const responses = metrics.create();
    const item = { type:'function_call', id:'item', call_id:'call', name:'list_dir' };
    const start = { type:'response.output_item.added', output_index:0, item };
    const args = '{"dir_path":"docs"}';
    metrics.ingest(responses, { type:'response.created' }, {}, 0);
    metrics.ingest(responses, start, {}, 1000);
    metrics.ingest(responses, { type:'response.function_call_arguments.delta', call_id:'call', delta:args.slice(0, 6) }, {}, 1500);
    metrics.ingest(responses, { type:'response.function_call_arguments.delta', item_id:'item', delta:args.slice(6) }, {}, 2000);
    metrics.ingest(responses, { type:'response.completed', response:{ output:[{ ...item, arguments:args }] } }, {}, 9000);
    assert.equal(metrics.finish(responses, await metrics.estimateOutput(responses, 'model')).streamMs, 1000);
    assert.deepEqual(samples, [`list_dir\n${args}`]);

    const claude = metrics.create();
    metrics.ingest(claude, { type:'message_start', message:{ usage:{ output_tokens:1 } } }, {}, 0);
    metrics.ingest(claude, { type:'content_block_start', index:0, content_block:{ type:'tool_use', name:'list_dir', input:{} } }, {}, 1000);
    metrics.ingest(claude, { type:'content_block_delta', index:0, delta:{ partial_json:args } }, {}, 2000);
    assert.equal(metrics.finish(claude, await metrics.estimateOutput(claude, 'model')).output, 20);
    assert.equal(samples.at(-1), `list_dir\n${args}`);

    const text = metrics.create();
    const raw = '{"tool_call":{"name":"list_dir","arguments":{}}}';
    metrics.ingest(text, {}, { reasoningDelta:'reasoning' }, 0);
    metrics.ingest(text, {}, { contentDelta:raw }, 1500);
    const estimated = await metrics.estimateOutput(text, 'model');
    assert.equal(samples.at(-1), `reasoning\n${raw}`);
    assert.deepEqual(metrics.finish(text, estimated), { input:0,cached:0,output:20,streamMs:1500,hasUsage:false });
});

test('usage totals split cache writes and count full generated output once per request', () => {
    const state = metrics.create();
    metrics.ingest(state, { message: { usage: {
        input_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 60,
        cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 40 }
    } } });
    metrics.ingest(state, { usage: { output_tokens: 80, output_tokens_details: { reasoning_tokens: 30 },
        server_tool_use: { web_search_requests: 2 }
    } });
    const web = { id: 'search-1', type: 'web_search_call', status: 'completed' };
    metrics.ingest(state, { item: web, response: { output: [web] } });
    assert.deepEqual(metrics.usageTotals(state), {
        input: 20, output: 80, cacheRead: 50, cacheWrite5m: 10, cacheWrite1h: 40,
        cacheWriteOther: 10, webSearches: 2
    });
});

test('enhanced tool parsing is opt-in, handles quoted Windows paths and never evaluates code', () => {
    const source = String.raw`<|tool_call_start|>[list_dir(dir_path='D:\\msys64\\home', offset=0, limit=50, depth=2)]<|tool_call_end|>`;
    assert.equal(normalizer.parseAgentResponse(source).calls.length,0);
    const parsed = normalizer.parseAgentResponse(source,[],{ enhanced:true });
    assert.equal(parsed.calls.length,1); assert.equal(parsed.calls[0].name,'list_dir');
    assert.deepEqual(parsed.calls[0].arguments,{ dir_path:'D:\\msys64\\home',offset:0,limit:50,depth:2 });
    const injection = '<|tool_call_start|>[run_shell(command=process.exit())]<|tool_call_end|>';
    assert.equal(normalizer.parseAgentResponse(injection,[],{ enhanced:true }).calls.length,0);
    const dot = '<dots_function_call><list_dir">{"dir_path":"."}</invoke></dots_function_call>';
    assert.equal(normalizer.parseAgentResponse(dot,[],{ enhanced:true }).calls[0].name,'list_dir');
});

test('closing tool tags alone never become assistant prose next to native calls', () => {
    const result = normalizer.parseAgentResponse('</tool_call>\n</tool_call>',[{ name:'list_dir',arguments:{} }]);
    assert.equal(result.text,''); assert.equal(result.segments.filter(item => item.type==='text').length,0);
    assert.equal(normalizer.parseAgentResponse('实际答复 </tool_call>',[]).text,'实际答复');
});
