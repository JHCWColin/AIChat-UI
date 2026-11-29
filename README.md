<div align="center">

<img src="docs/logo.png" alt="AIUI 标志" width="96">

# AIUI

一个可连接自选模型服务的 AI 聊天与编程工作台，支持多模型对话、本地 Agent、Canvas 代码编辑和语音协作。

[![Version](https://img.shields.io/badge/version-V10.5.1-blue)](https://github.com/JHCWColin/AIChat-UI/releases/tag/V10.5.1-release)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[下载安装](https://github.com/JHCWColin/AIChat-UI/releases/tag/V10.5.1-release) · [快速开始](#快速开始) · [完整更新日志](UPDATE.md)

</div>

![AIUI 深色聊天界面。示例对话用 Markdown 表格安排一周的阅读计划](docs/screenshots/chat.png)

*README 截图均来自当前 Electron 界面，使用示例对话和配置。*

## 快速开始

1. 从 [V10.5.1 Release](https://github.com/JHCWColin/AIChat-UI/releases/tag/V10.5.1-release) 下载对应平台的包。Windows 提供 Setup 安装版和 Portable 便携版，macOS 提供 Apple Silicon DMG，Linux 提供 AppImage，Android 提供 APK。iOS ZIP 供模拟器使用。
2. 打开「设置 → API 配置」，按服务商要求填写 Base URL 和 API Key，选择请求端点，填写或获取模型列表。
3. 返回聊天窗口，在输入栏下方选择模型并发送消息。通过输入框旁的「+」打开 Agent、语音或附件功能，输入 `/canvas` 打开代码画布。

## 功能与示例

### Agent 工作流

![Agent 为示例项目补写本地启动文档，右侧显示任务计划和文件变更统计](docs/screenshots/agent.png)

通过「+ → 进入 Agent 模式」进入模式并确认信任工作区。Agent 可以在绑定目录内读取、写入和局部编辑文件，也可以运行 Shell 指令。正文实时流式显示，工具活动可展开查看，右侧面板提供任务计划、文件变更和统计信息。运行中发出的新消息可排队或打断当前回复。

输入栏的 **Command Mode** 控制 Shell 审批。**Safe Commands Only** 自动放行符合规则的指令，其余需确认。**Always Ask** 每次执行前询问。**YOLO Mode** 跳过 Shell 审批。

#### 局域网 Agent 网关

在 Electron 侧栏或系统托盘打开「Agent 网关」，选择监听 IP 和端口，再在同一局域网的手机或电脑上访问控制台显示的地址。只读访问码用于查看当前 Agent 会话，启用远程写入后，可写访问码还允许追加消息。工作区工具执行和命令审批由桌面端处理。网关使用 HTTP，适用于可信局域网。

### Canvas 代码画布

![Canvas 界面。左侧解释计时器格式化逻辑，右侧显示可编辑的 JavaScript 实现](docs/screenshots/canvas.png)

输入 `/canvas` 打开画布，也可把任务写在命令后面，例如 `/canvas 写一个函数，把秒数转成 MM:SS`。右侧编辑器支持行号、语法高亮和手动编辑，模型可按行替换代码，修改后可继续在同一对话里迭代。

### 语音聊天与桌面协作

![语音聊天的双区字幕。上方是 AI 对周末雨天安排的建议，下方是用户的问题](docs/screenshots/voice-chat.png)

在「偏好设置 → 语音聊天」配置 Fish Audio API Key、音色 ID 和讯飞流式听写凭据，再从输入框旁的「+」进入语音聊天。语音聊天将 Silero VAD、讯飞流式听写、文本模型的 HTTP 接口和 Fish Audio TTS 串联起来。通话窗口分别显示 AI 字幕和用户识别文本，通话结束后可在主会话继续聊天并回放已保存的 AI 语音。普通对话和 Agent 的文本回复也支持朗读，可在语音偏好中开启自动朗读。

桌面协作使用透明置顶字幕，可点击穿透。通过全局快捷键截取屏幕后，下一轮语音可把图片一并发给模型。结束协作时，文字、已保存的语音和截图会写回主会话。

![桌面协作的置顶字幕示例，上方显示 AI 回复，下方显示用户语音转写](docs/screenshots/desktop-overlay.png)

### 多模型与 API 配置

![API 配置页展示五种请求端点和模型列表](docs/screenshots/api-settings.png)

API 配置档案可保存并切换 Base URL、API Key、请求端点、模型列表和 Token 上限。支持 OpenAI Responses、Chat Completions、Anthropic Messages、Gemini `generateContent` 和 Ollama `/api/chat`。Claude 模型优先尝试原生 Messages，失败时回退到选定的接口。Ollama 可使用本机地址 `http://127.0.0.1:11434`，API Key 可留空。

### 对话、记忆与附件

- 文本对话支持 Markdown、公式、代码高亮与会话 ZIP 导入导出。
- 普通对话、Agent、语音聊天和桌面协作可以共用跨会话记忆。可在偏好设置的「对话设置」里查看、删除或关闭记忆。
- 输入栏显示上下文用量，展开可查看消息、系统提示和工具等分类。Tokenizer 和上下文容量可按模型配置，长对话可通过 `/compact` 手动压缩，也可在偏好设置中启用自动压缩。
- 支持粘贴和上传图片，以及解析 DOCX、PPTX、XLSX、TXT、Markdown 等附件。图像生成可在提示词中指定 `16:9`、`4:3`、`1:1` 等宽高比。

## 本版更新

**V10.5.1 · 2026-11-28** 修复 Agent 在最终答复后继续调用工具时的时间显示。时间戳和耗时会一起显示在最后一组工具活动下方。历次发布记录见 [完整更新日志](UPDATE.md)。

## 从源码运行

使用 Node.js 20，在仓库根目录执行。

```sh
npm ci
npm start
```

`npm test` 运行单元和接口回归测试，`npm run test:gateway-ui` 使用本地模拟模型验证 Electron 网关。Windows 下运行 `npm run build` 可构建 Setup 和 Portable，产物位于 `dist/`。Windows Setup 版支持通过 GitHub Releases 检查更新。

GitHub Actions 在推送 `V*` 标签后构建并发布各平台产物，手动触发用于验证构建。详见 [构建工作流](.github/workflows/electron-build.yaml)。

[源码结构](INDEX.md) · [模型推理参数与 Token 计算](MODEL_SUPPORT.md) · [MIT License](LICENSE)
