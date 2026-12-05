<p align="center">
  <img src="docs/screenshots/logo.png" width="440" alt="AI Chat UI">
</p>
<h2 align="center">Your Next Gen Vibe Coding Toolkit</h2>

本地Agent，给你开箱即用的体验。内置Python,FFmpeg,Office套件以及数十个Skill可供调用。一个一体化的全能AI桌面客户端，在日常对话、语音聊天、共享屏幕、Agent工作流中帮到你的每一步。

<p align="center">
  <a href="https://github.com/JHCWColin/AIChat-UI/releases/tag/V11.1.1"><img src="https://img.shields.io/badge/version-V11.1.1-blue" alt="Version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License"></a>
</p>

1. 从Release下载对应平台的安装包或便携包。
2. 打开「设置 → API 配置」，按服务商要求填写 Base URL 和 API Key，选择请求端点，填写或获取模型列表。
3. 返回聊天窗口，在输入栏下方选择模型并发送消息。通过输入框旁的「+」打开 Agent、语音或附件功能。

# 一、Agent 工作流

<p align="center">
  <img src="docs/screenshots/agent-loop-preview.png" alt="agent页面，只有运行提示">
</p>

在"+"中选择进入Agent模式并选择好工作区目录以后，你就可以在当前工作区执行Agent任务。你可以在对话框下方查看当前选择的模型及推理深度、上下文用量及缓存占比、Token速度及Token总量、和轮数信息。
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

# 二、Aqueous Cloud（溶液云）云端存储

<p align="center">
  <img src="docs/screenshots/aqueous-cloud.png" alt="溶液云的账号界面">
</p>

### 这当然是一次意义重大的更新。
我们重新加入了云端数据存储的功能。这一次是改头换面的用户态云端"溶液云"可以带来快速登录，多端同步的一体化体验。**除了API配置等敏感数据以外**，你的数据**私密**地存在了云端中，并且我们**透明**地提供了最近同步的查看渠道、以及注销账号、删除记录的流程。  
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

采用纯HTTP请求的方式，配合TTS后端实现了低延迟语音聊天技术。搭配随机的预设语音，如“啊……”“哦……”“等一下啊……”等9种靠概率轮换减少用户的等待感。  
其中，**VAD大模型在本地运行**，所以会占用一定的CPU与内存。如果经常发现识别不上第一个字，可以在说话之前习惯性的加一个“嗯”来加强触发VAD，确保科大讯飞流式转文字及时开启。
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
