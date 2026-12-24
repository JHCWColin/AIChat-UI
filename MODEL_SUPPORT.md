# 模型推理参数与 Token 计算

V11.5.4 随包提供 2026-12-24 更新的 Models.dev 目录快照，覆盖 GPT、Claude、Grok、DeepSeek、GLM、Kimi、Qwen、Gemini 和混元。运行 `node scripts/update-model-catalog.cjs` 可重新下载并生成 `src/renderer/model-catalog.js`。目录中的模型 ID 对应各提供商的上下文窗口、输入上限、推理档位和预算。

`src/renderer/model-capabilities.js` 根据模型和 API 地址选择对应的协议。例如，智谱 GLM-5.3 支持 low、high、max，默认 max。GLM-5.2 也允许关闭推理。Kimi K3 同样默认 max，使用顶层 `reasoning_effort`。Qwen 支持的思考开关、预算或档位取决于型号。OpenRouter 使用其统一的 `reasoning` 参数。

GPT-6.3 Astra（`gpt-6.3-astra`）的上下文窗口为 1,050,000 tokens，输入上限为 922,000，输出上限为 128,000。除常规推理档位外，可选择 `persistent`，也兼容已保存的 `persistant` 拼写。该模式需服务端支持。按 [OpenAI Responses 协议](https://github.com/openai/openai-node/blob/master/src/resources/shared.ts)，请求指定 `reasoning.experimental.persistent.deadline` 为 `24h`，启用托管的 `clock` 工具，省略 `reasoning.effort`。直连 api.openai.com 时会为此选项切换到 Responses。第三方 Chat Completions 兼容接口按 `reasoning_effort=persistent` 传递，OpenRouter 按其目录提供档位。24 小时是服务端单轮预算上限，实际运行仍受网络、应用和服务端限制。

切换模型时恢复该模型已保存的合法设置，或采用该模型的默认档位。目录和厂商资料缺少默认档位时，界面显示 Automatic，由接口决定。支持自定义推理预算的型号也可输入额度。目录覆盖公开资料中的模型，私有代理的别名和实际限额以代理配置为准。

Token 计数在 Node worker 内执行，优先使用现有官方本地词表（DeepSeek V4 / V4.1）、已知 OpenAI 编码的本地实现；没有可靠本地词表的型号尝试配置后端提供的官方计数接口。计数接口失败时回退通用 o200k_base，并显示红色“通用预估”。官方接口返回总量时，详情分类占比仍按本地分类比例分配；本地图片、消息封装开销仍为估算。官方闭源模型没有公开兼容词表时，不把旧词表或 Hugging Face 分词引擎本身宣称为精准词表。

词表选择由偏好设置「Tokenizer」中的有序规则决定：模型名默认比较开头（不区分大小写，允许 `openrouter/` 这类厂商前缀），每条规则可单独切换为正则匹配；命中第一条即停止，全部未命中时使用可编辑的「默认」规则。预置规则覆盖 GPT / o 系列（o200k 或 cl100k）、DeepSeek V4 / V4.1、Anthropic Claude（内置 Anthropic 公布的分词器，纯 JS 实现，与官方包逐字符一致），Gemini 因 Google 未公开词表而使用通用 o200k_base 估算，并在可用时由官方 countTokens 接口校准。用户可以停用、删除、编辑或新增规则，并上传 HuggingFace `tokenizer.json`（Qwen、Llama、GLM、Kimi 等）作为精确词表；上传前会先解析并实际编码一段文本，格式不符直接拒绝，文件不会落盘。规则被更靠前的短前缀或正则覆盖、开头重复、正则无效时，界面会标红提示并回退通用估算。

预置规则按厂商覆盖文本模型：OpenAI（gpt-/o1/o3/o4）、Anthropic（claude-，本地词表）、Google（gemini-）、DeepSeek（v4 / v4.1 / flash）、xAI（grok-）、阿里（qwen / qwen-long）、智谱（glm- / glm-5）、月之暗面（kimi / moonshot-）、字节（doubao）、腾讯（hunyuan-）、阶跃（step-）。其中 OpenAI、DeepSeek、Anthropic、Qwen、GLM、Llama、Mistral、Yi、InternLM、Gemma 的词表已内置（从 Hugging Face 下载的官方 tokenizer.json 随应用打包，本地精确计数）；Kimi（月之暗面）仅发布 tiktoken.model、xAI Grok、字节 Doubao、腾讯 Hunyuan、阶跃 Step 没有公开 tokenizer.json，这些规则命中通用 o200k_base 估算并在界面标注「通用预估」，同时保留各自的默认上下文容量，用户可以随时把这些规则改指向自己上传的词表。仅出图、出视频或出音频的厂商（Midjourney、Suno、Kling、Stability AI、Vidu 等）不属于 Token 统计范围，未加入默认规则。

上下文容量按自定义规则、模型目录、预置规则和默认值的顺序解析。默认值为 128K，可在偏好设置中调整。Agent 在请求前检查即将发送的上下文，超过可用输入容量的 90% 时自动压缩。模型公布了更低的输入上限时，压缩采用该上限。固定轮数摘要仍可独立设置。

默认列表移除了已获官方确认废弃的 `gemini-3.7-flash`；保留能力配置以兼容用户已有列表。未将 Stable、Legacy 或代理自定义别名推断为废弃。

Claude Sonnet、Opus、Fable 的型号、日期快照及厂商前缀别名统一尝试 Anthropic `count_tokens`，支持 Base URL 带 `/v1`、`/v1/messages` 等完整端点，以及代理的 `/messages/count_tokens` 路径和 Bearer 认证。相同请求的成功计数复用，失败端点短暂退避。代理保留用户原始型号，不猜测或改写 Fable 等别名；实际是否可精确计数取决于后端是否支持该型号。Anthropic 官方 tokenizer 仓库明确说明旧词表从 Claude 3 起不再准确，故不将其用于现代型号的精确本地计数；接口失败时继续显示通用预估。

## 官方资料

- OpenAI [推理指南](https://developers.openai.com/api/docs/guides/reasoning)、[最新型号](https://developers.openai.com/api/docs/guides/latest-model)、[计数接口](https://developers.openai.com/api/docs/guides/token-counting)、[废弃公告](https://developers.openai.com/api/docs/deprecations)
- Anthropic [Effort](https://platform.claude.com/docs/en/build-with-claude/effort)、[Extended thinking](https://platform.claude.com/docs/en/build-with-claude/extended-thinking)、[Token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting)、[生命周期](https://platform.claude.com/docs/en/about-claude/model-deprecations)
- Anthropic [旧版 tokenizer 的精度限制](https://github.com/anthropics/anthropic-tokenizer-typescript#readme)：官方明确提示 Claude 3 起该算法不再准确。
- DeepSeek [Thinking mode](https://api-docs.deepseek.com/guides/thinking_mode)、[Token usage](https://api-docs.deepseek.com/quick_start/token_usage)
- xAI [Reasoning](https://docs.x.ai/developers/model-capabilities/text/reasoning)、[OpenAPI](https://docs.x.ai/openapi.json)
- Gemini [Thinking](https://ai.google.dev/gemini-api/docs/thinking)、[OpenAI 兼容接口](https://ai.google.dev/gemini-api/docs/openai)、[Token counting](https://ai.google.dev/gemini-api/docs/tokens)、[废弃公告](https://ai.google.dev/gemini-api/docs/deprecations)
- GLM [GLM-5.3](https://docs.z.ai/guides/llm/glm-5.3)、[Chat Completion API](https://docs.z.ai/api-reference/llm/chat-completion)
- Kimi [Chat API](https://platform.kimi.ai/docs/api/chat)
- Qwen [深度思考](https://help.aliyun.com/zh/model-studio/deep-thinking)、[模型列表](https://www.alibabacloud.com/help/en/model-studio/models)
- 腾讯混元 [模型目录](https://cloud.tencent.com/document/product/1823/130050)
- 模型目录数据 [Models.dev](https://models.dev/api.json)

运行 `npm test` 验证参数映射。运行 `node_modules/.bin/electron.cmd src/test/beta8-headless-smoke.js` 用本地模拟接口验证提问、90% 阈值、手动压缩和 Agent 续跑。
