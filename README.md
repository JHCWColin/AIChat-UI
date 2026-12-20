<p align="center">
  <img src="docs/screenshots/logo.png" width="440" alt="AI Chat UI">
</p>
<h1 align="center">Your Next Gen Vibe Coding Toolkit</h2>

<p align="center">
  <a href="https://github.com/JHCWColin/AIChat-UI/releases/tag/V11.5.1"><img src="https://img.shields.io/badge/version-V11.5.1-blue" alt="Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License"></a>
</p>

<p align="center">
  <a href="#english"><b>English</b></a> &nbsp;·&nbsp; <a href="#chinese"><b>中文</b></a>
</p>

---

<a id="english"></a>

A local Agent with an out-of-the-box experience. Built-in Python, FFmpeg, an Office suite, and dozens of callable Skills. An all-in-one AI desktop client that helps you every step of the way — in daily conversations, voice chat, screen sharing, and Agent workflows.

1. Download the installer or portable package for your platform from the Releases page.
2. Open the bottom-left account menu and select **Settings → API Configuration**, fill in the Base URL and API Key as required by your provider, choose the request endpoint, and fill in or fetch the model list.
3. Return to the chat window, select a model below the input bar, and send a message. Switch between Chat and Agent at the top of the sidebar. Use the plus button in the composer for attachments or voice chat.

## 1. Agent Workflow

<p align="center">
  <img src="docs/screenshots/agent-loop-preview.png" alt="Agent page, only a running hint">
</p>

Select Agent, then choose a recent project or a new folder below the composer. Confirm that you trust the folder. Sending the first message locks the conversation mode and project. If the folder becomes unavailable, you can select a replacement. Switching modes opens the shared blank conversation and shows the history for that mode. Below the chat box you can view the currently selected model and reasoning depth, context usage and cache ratio, token speed and total tokens, and the round count.

With an image-capable model, ask Agent to inspect a specific page, slide, or image frame. `view_document_page` reads a workspace file or the original of a supported attachment on this device. It renders PDFs and raster images with the bundled Agent runtime. Word, PowerPoint, Excel, OpenDocument, and supported vector drawings require a local LibreOffice installation. Excel uses print pagination, including configured print areas. Reattach older files if their originals are unavailable.

### Command approval modes:
- **Safe Commands Only** means the Agent will only ask for approval when it tries to run a command you have never authorized before.
- **Always Ask** asks you before every single execution.
- **YOLO Mode** gives the Agent the possibility of executing commands without any restriction — please use it with extreme caution.

<p align="center">
  <img src="docs/screenshots/agent-loop-workflow.png" alt="Agent, with stronger scalability">
</p>

- You can collapse the left sidebar and expand the right sidebar for a better visual experience.
- The right sidebar gives you a fixed **context usage window** and **statistics**, and shows even more when a **plan** or a **running command** is present, so you can keep track of the overall project progress.
- You can also expand the Agent tool hints layer by layer to see what it actually did and what it was thinking during an Agent Loop.

<p align="center">
  <img src="docs/screenshots/agent-not-final.png" alt="Agent — what if it's not the final answer?">
</p>

If the model sends plain text mid-task and is mistaken for having finished, click "**Not the final answer?**" below the final reply at the end of the conversation to continue.

> ### Why do this?
> This is a compromise. A compromise for the serious behavior where an abnormal "task completion" keeps the Agent Loop from terminating and the Agent starts looping by outputting plain text. This problem was especially prominent during the old versions (V7–V10). We would rather manually press the button to continue the task than let our API balance be drained in meaningless loops.

### Computer Use

On Windows 10 version 2004 or later, choose a model and API endpoint that accept images. Open **+ → Computer Use** in an Agent chat and allow access for that conversation once. The model receives a screenshot at the start of each task, can bring open applications forward, and receives an updated view after desktop input. The desktop indicator appears during computer operations and fades after six idle seconds.

Press **Esc** during the task or click **Esc to stop** in the indicator to revoke desktop access. The Agent receives the reason and can continue the task without desktop controls. Turning off **Computer Use** or switching chats also revokes access. Screenshots are sent to the configured model and held in memory for the current task. The unit tests cover timing and pixel mapping in a headless environment. Running `npm run test:computer-use` on an interactive Windows desktop exercises the real controller against a local test window.

## 2. Aqueous Cloud Storage

<p align="center">
  <img src="docs/screenshots/aqueous-cloud.png" alt="Aqueous Cloud account interface">
</p>

### This is, of course, a significant update.

We've reintroduced cloud data storage. This time it's a completely revamped user-facing cloud — "Aqueous Cloud" — that brings a unified experience of fast login and multi-device sync. **Except for sensitive data such as API configuration**, your data is stored **privately** in the cloud, and we **transparently** provide a channel to view recent syncs, as well as flows to cancel your account and delete records.

Signing in syncs user memories. Recent projects and unsent text in a new chat stay on this device. Token counting starts after you send the first message. The bottom-left menu also opens Language and Agent Gateway.

**Don't want to sign in to Aqueous Cloud?**

Your actual usage won't be affected at all — after all, Aqueous Cloud only provides cloud storage.

> ### What did we go through?
> In older versions of AIUI, the app supported letting users fill in their own LeanCloud App credentials in the form of LeanCloud parameters, forming a private cloud mode. However, as LeanCloud is about to officially shut down on January 12, 2027, we had to remove this feature. Later, to make the out-of-the-box experience easier for users, we added "Aqueous Cloud", a free, non-profit cloud, and ensured that users' configuration information (such as API_KEY) is never uploaded — it serves purely as a public-welfare cloud providing cloud storage for conversation records and attachments.

## 3. LAN Agent Gateway

<p align="center">
  <img src="docs/screenshots/gateway.png" alt="Gateway console screenshot">
</p>

Advocating the idea of "**running the Agent on any device**", we added a remote control option to the desktop AIUI. Relying on the browser, you can enter the authentication page of remote control from any device on the LAN. Only by entering the randomly refreshed **read-only access code** or **writable access code** from the desktop are you allowed to enter the remote collaboration page. The desktop can **view** connected devices, **disconnect** devices, or **change permissions** at any time.

<p align="center">
  <img src="docs/screenshots/gateway-web.png" alt="Gateway web client">
</p>

This is the interface for remote control on the web. For users with write permission, the chat box below works exactly the same as on the desktop.

> ### Why is the web UI different from the desktop UI? Are requests sent from the desktop or the web? Will an unstable connection interrupt the Agent?
> For the sake of lightweight design and byte-transfer efficiency. Considering that some users pair our Gateway with their own intranet penetration tools, too many HTTP requests or UDP connections are not a good approach. We had to adopt a pure-HTTP communication method, which makes the desktop UI impossible to adapt directly to the web. As for all the requests — if conditions allow, sitting in front of your computer and enjoying the sight of it working for you is quite a pleasure, isn't it?

## 4. Voice Chat

<p align="center">
  <img src="docs/screenshots/voice-chat.png" alt="Voice chat in progress">
</p>

Using pure HTTP requests together with a TTS backend, we implemented low-latency voice chat. Paired with random preset voices such as "Ah…", "Oh…", "Hold on…" and 9 kinds in total, they rotate probabilistically to reduce the user's sense of waiting.

Among them, the **VAD model runs locally**, so it occupies some CPU and memory. If you often find that the first character isn't recognized, you can habitually add an "mm" before speaking to strengthen the VAD trigger and ensure iFLYTEK's streaming speech-to-text starts in time.

### Pick a model with fast responses and low reasoning depth to start a voice chat!

<p align="center">
  <img src="docs/screenshots/voice-chat-continue.png" alt="Voice chat switched to text chat">
</p>

After ending the voice chat, the frontend saves the session, and you can also start voice chat from a conversation that already has context. The two can be **switched seamlessly**.

> ### The design inspiration for voice chat?
> It started with the project at ```https://github.com/JHCWColin/AI-Desktop-Lover```. We migrated the voice-chat-related code from that project and found that it's more suitable in this minimalist UI — especially the convenience of continuing from a chat that already has context, or continuing the conversation directly in plain text, both of which exceed the original project. However, the original project is a very bold attempt — why not go take a look?

## 5. Desktop Collaboration

<p align="center">
  <img src="docs/screenshots/desktop-cowork.png" alt="Desktop collaboration">
</p>

What if the model could not only talk, but also **see your screen**? Try desktop collaboration!

Its voice part is the same as voice chat, but it adds an automatic screenshot feature so the AI can see your screen. We've walked far down this road of human-machine collaboration.

## 6. Final Words

As the most long-lasting project I've ever built, it has truly witnessed my growth. Every step of its iteration is a practice of my own ideas, leading me further and deeper down the road of leveraging artificial intelligence. Every one of its features contains my thoughts and my wishes. I hope it — AIUI — can bring you warmth and convenience.

December 6, 2026, 01:07
Developer: JHCWColin
<jhcwcolin@gmail.com>

---

<a id="chinese"></a>

本地Agent，给你开箱即用的体验。内置Python,FFmpeg,Office套件以及数十个Skill可供调用。一个一体化的全能AI桌面客户端，在日常对话、语音聊天、共享屏幕、Agent工作流中帮到你的每一步。

1. 从Release下载对应平台的安装包或便携包。
2. 点击左下角的头像或设置图标，打开「设置 → API 配置」，按服务商要求填写 Base URL 和 API Key，选择请求端点，填写或获取模型列表。
3. 返回聊天窗口，在输入栏下方选择模型并发送消息。在侧栏顶部切换聊天和 Agent 模式。通过输入框里的「+」添加附件或开启语音聊天。

# 一、Agent 工作流

<p align="center">
  <img src="docs/screenshots/agent-loop-preview.png" alt="agent页面，只有运行提示">
</p>

切换到 Agent 模式，在输入框下方选择最近的专案或新的文件夹，确认信任后即可开始。首条消息发出后，该会话的模式和专案随即固定。原目录失效时可以重新选择。两种模式共用一个空白会话，分别显示各自的历史记录。你可以在对话框下方查看当前选择的模型及推理深度、上下文用量及缓存占比、Token速度及Token总量、和轮数信息。

使用支持图片输入的模型时，可以直接让 Agent 查看某一页文档、某张幻灯片或某一帧图像。`view_document_page` 可以读取工作区原件及本机保留的附件原件。PDF 和位图由随桌面版提供的 Agent 运行时渲染。Word、PowerPoint、Excel、OpenDocument 以及受支持的矢量绘图需要本机安装 LibreOffice。Excel 按打印设置分页，包含已有的打印区域设置。旧附件若未保留原件，请重新添加。

### 指令审批模式：
- **Safe Commands Only**意味着Agent只会在尝试运行你曾经没有授权过的指令时向你发出审批。
- **Always Ask**则在每次执行前均会向你询问。
- **YOLO Mode**则给了Agent无约束执行指令的可能性，请务必慎重使用。

<p align="center">
  <img src="docs/screenshots/agent-loop-workflow.png" alt="Agent，但是更强的伸缩性">
</p>

- 你可以将左侧侧边栏折叠，展开右侧侧边栏以获得更好的视觉体验。
- 右侧侧边栏给予了你固定的**上下文用量窗口**以及**统计信息**，在存在**计划**或**运行中指令**时还会显示更多，便于你了解整体项目进行进度。
- 你也可以逐层展开Agent工具提示来查看这次Agent Loop过程中它到底做了什么，思考了什么。

<p align="center">
  <img src="docs/screenshots/agent-not-final.png" alt="Agent，如果不是最终回复怎么办？">
</p>

若模型在任务中途发送纯文本而被误判为完成任务，可以点击会话末尾最终回复下方的「**不是最终回复？**」继续。

> ### 为什么这么做？
> 这是妥协。针对不正常完成任务导致Agent Loop不终止，Agent输出纯文本开始循环的严重的行为妥协。这个问题在旧版本（V7-V10）期间尤为显著。我们宁愿希望手动按下继续任务的按钮，也不希望我们的API余额在无意义循环中耗尽。

### 操控电脑

在 Windows 10 2004 或更新版本上，选择支持图片输入的模型和 API 接口，在 Agent 对话的「**+ → 操控电脑**」中为整个会话授权一次。任务开始时模型会收到截图，可以将已打开的应用置于前台，桌面操作后会看到更新的画面。桌面提示在操控期间显示，空闲六秒后淡出。

任务中可按 **Esc** 或点击桌面提示中的「**Esc to stop**」撤销桌面权限。Agent 会收到停止提示，并可继续任务中无需桌面操作的部分。关闭菜单中的「**操控电脑**」或切换会话也会撤销授权。截图发送给所选模型，AIUI 仅在当前任务内存中保留。淡出和坐标映射可通过无头单测验证，在交互式 Windows 桌面上可运行 `npm run test:computer-use` 验证实际操作。

# 二、Aqueous Cloud（溶液云）云端存储

<p align="center">
  <img src="docs/screenshots/aqueous-cloud.png" alt="溶液云的账号界面">
</p>

### 这当然是一次意义重大的更新。

我们重新加入了云端数据存储的功能。这一次是改头换面的用户态云端"溶液云"可以带来快速登录，多端同步的一体化体验。**除了API配置等敏感数据以外**，你的数据**私密**地存在了云端中，并且我们**透明**地提供了最近同步的查看渠道、以及注销账号、删除记录的流程。

登录后，用户记忆会随溶液云同步，最近专案列表和新会话的文字草稿仅保存在本机。发送首条消息后才开始统计上下文用量。点击左下角的头像或设置图标，还可以切换语言、打开 Agent 网关。

**不想登录Aqueous Cloud？**

你的实际使用功能不会有任何影响，毕竟，溶液云只是提供了云端存储功能。

> ### 我们经历了什么？
> 在旧版本的AIUI中，应用本身支持以LeanCloud参数的方式让用户填入自己的LeanCloud App凭据，形成用户私人的云端模式。但是随着LeanCloud即将在2027年1月12日正式停服，我们不得不删除了这一项功能。后来，我们为了方便用户开箱即用的体验，加入了"溶液云"这个免费的无利益的云端，并且确保永不上传用户的配置信息（如API_KEY），仅作为公益云端为用户提供会话记录和附件的云存储功能。

# 三、局域网 Agent 网关

<p align="center">
  <img src="docs/screenshots/gateway.png" alt="gateway控制台截图">
</p>

倡导"**在任何设备都可以进行Agent**"的理念，我们对桌面端的AIUI加入了远程控制的选项。依赖于浏览器，你可以在局域网内的任何一台设备上进入远程控制的鉴权界面，只有输入了桌面端的随机刷新的**只读访问码**或**可写访问码**，才有权进入远程协作页面。桌面端可以随时**查看**连接设备，**下线**设备，或**更改权限**许可。

<p align="center">
  <img src="docs/screenshots/gateway-web.png" alt="gateway web端">
</p>

这就是在Web端进行远程操控的界面。对于权限可写的用户，下方的对话框的实际作用将与电脑端的完全一致。

> ### 为什么Web端的UI与桌面端不一致？请求在桌面端发送还是Web端？连接不稳定会中断Agent吗？
> 为了轻量以及字节传输效率考虑。考虑到部分用户会将我们的Gateway配合自己的内网穿透工具使用，过多的HTTP请求或UDP连接并不是好方法。我们只得采用了纯HTTP的通信方式，这使得桌面端的UI无法直接适配到Web端。所有的请求或许如果条件可行，坐在电脑前欣赏它帮你干活的样子何尝不是一种享受？

# 四、语音聊天

<p align="center">
  <img src="docs/screenshots/voice-chat.png" alt="语音聊天进行中">
</p>

采用纯HTTP请求的方式，配合TTS后端实现了低延迟语音聊天技术。搭配随机的预设语音，如"啊……""哦……""等一下啊……"等9种靠概率轮换减少用户的等待感。

其中，**VAD大模型在本地运行**，所以会占用一定的CPU与内存。如果经常发现识别不上第一个字，可以在说话之前习惯性的加一个"嗯"来加强触发VAD，确保科大讯飞流式转文字及时开启。

### 选择一个回应速度快，推理深度低的模型开始语音畅聊吧！

<p align="center">
  <img src="docs/screenshots/voice-chat-continue.png" alt="语音聊天转为文字聊天">
</p>

在结束了语音聊天之后，前端会将这次会话保存到此次会话中，你也可以从已有上下文的会话中开启语音。两者可以**无缝切换**。

> ### 语音聊天的设计灵感？
> 这要从```https://github.com/JHCWColin/AI-Desktop-Lover```这个项目说起。我们从这个项目中迁移了语音聊天相关的代码，发现在这种极简UI的情况下更加适用，尤其是从已有上下文的聊天中接续，或直接以纯文本继续对话的方便程度，都要大于原项目。不过，原项目是一次非常大胆的尝试，不妨去看看？

# 五、桌面协作

<p align="center">
  <img src="docs/screenshots/desktop-cowork.png" alt="桌面协作">
</p>

如果模型不仅能说话，也能**看到你的屏幕呢**？试试桌面协作吧！

它的语音部分与语音聊天一致，不过加入了自动截图的功能，使AI能够看到你的屏幕，我们在这条人机协作的路上走得很远。

# 六、写在最后的话

作为做的最持久的一个项目，它真的见证了我的成长。它的迭代，每一步，都是我对我自己想法的一次实践，让我在利用人工智能这一条路上走的更深，更远。它的每一项功能都包含了我的思考以及我的愿望。希望它，AIUI，能为你们带来温暖与便利。

2026年12月6日01点07分
开发者:JHCWColin
<jhcwcolin@gmail.com>
