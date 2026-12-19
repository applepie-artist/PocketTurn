# PocketTurn

PocketTurn 是一款非官方 iPhone App，致力于恢复 Standard Voice 的体验——用语音跟 ChatGPT 的文本模型连续聊天，对话留在原来的 ChatGPT 账号里，安装后手机可以独立运行。

主要构思详见[通用教程.md](通用教程.md)，感兴趣的读者亦可参考，自行实现。

特色功能：

- **噪音过滤**　手机用 Silero VAD 在本地判断人声，可以对敲门、拍桌声等噪音进行过滤，避免噪音进入网页听写，导致整个转写失败的问题。
- **保住句首**　麦克风音频先在内存里留一小段。等检测到人声，再把开口前约 0.2 秒一起送进听写。说话打断朗读时也会回放刚刚缓存的开头。
- **第三方声音** 可以使用第三方 TTS 进行连续对话或朗读网页上的文字回复。
- **边写边读**　用第三方 TTS 时，在 200 字附近的自然段落处分块。播放这一段时，提前合成下一段。短回答完成就读。
- **锁屏连续对话**　按实际收到的音频长度计算停顿。网页动画在后台暂停时，手机仍能判断你什么时候说完。

> 注：本项目为个人实验性项目，和 OpenAI 官方无关，网页界面更新可能让按钮或正文定位失效。

## 安装说明

准备一台装好 Xcode 的 Mac、一部 iOS 17 或更高版本的 iPhone 和自己的 Apple 开发签名。用数据线连接手机，解锁并信任电脑。在 Xcode 的 Accounts 里登录自己的 Apple 账号，按手机提示开启开发者模式。

把源码放到 Mac，打开项目目录，把这段交给 coding agent。

> 先读 AGENTS.md 和 README.md。检查 Xcode、Node.js 和手机连接状态。用我的签名团队和一个唯一的 Bundle ID 同步修改 project.yml 与 Xcode 工程。有 XcodeGen 就改完 yml 后运行 xcodegen generate，否则直接改工程的 Signing & Capabilities。使用自动签名，运行 node --test Tests/*.cjs，针对我连接的 iPhone 编译、安装并启动 PocketTurn。遇到需要我登录或在手机确认的步骤时告诉我。请让我自己在手机输入账号、验证码和可选的 API Key。

也可以自己打开 StandardVoice.xcodeproj，选 StandardVoice target，在 Signing & Capabilities 选自己的 Team，修改 Bundle Identifier，选择手机后按 ⌘R。以后重新生成工程前，把相同的签名信息填入 project.yml。

## 使用说明

启动后，屏幕右下方会出现悬浮按钮：
- 拖拽可移动位置
- 点击可开始/停止工作
- 长按可打开弹窗，由此进入设置或回到 ChatGPT 主页
- 工作时，按钮会展示当前状态，如「聆听中」、「听到了」、「转写中」
- 按钮中的百分比表示近期判为人声的帧占比。

默认工作流程：
- 听到你说话后，连续停顿默认 1.6 秒，响一声咔，开始转写。
- 转写成功后自动发送。朗读结束再咔一声，自动听下一轮。无论用网页还是百炼，遇到纯表情回复也会咔一声，继续聆听。网页朗读失败且确认没有播放时也一样。
- 空转写也会咔。显示「没听清」后自动重试。每轮从开始聆听到发送最多 20 分钟，重试共用这个时限。
- 转写最多等 25 秒。网页恢复可听写且没有新文字时，见过忙碌提示就等约 0.7 秒判空，否则等约 6.5 秒。

## 设置说明

- **允许续说一次** 默认关。开启后，咔后约 1.2 秒内再开口，可把两段合并发送。前段转写慢时，第二声咔也可能晚。第二段为空时发送已有文字。
- **说话打断朗读** 默认关。开启后，朗读中持续说话可打断并开始听写。附近人声也可能触发。
- **朗读设置** 默认使用网页朗读。选择百炼后填写北京区域可用的 Key 并保存，下次开始通话生效。默认手动点网页朗读仍用网页声音。
- **替换网页朗读** 默认关。开启后，点击网页上的朗读按钮时，会使用第三方的声音。

新对话偶尔会恢复先前的听写内容。手动清空输入框后再开始。

## 用 Qwen 调语气

- **调整整段语气**　在「朗读指令」里写自然语言，例如「像跟熟悉的朋友聊天，语速稍慢，情绪平稳，句间停顿短一点」。
- **特定位置的声音**　当前使用 `qwen-audio-3.1-tts-flash`，支持把标签放进要朗读的正文。例如 `[gasp]` 表示倒吸一口气，`[giggles]` 表示轻笑。可以直接告诉 ChatGPT 在文本中使用这些标签。更多示例见[百炼官方文档中的指令控制和情感与副语言标签](https://help.aliyun.com/zh/model-studio/realtime-tts-user-guide)。

## 数据与可选朗读

网页听写把录音交给 ChatGPT。默认使用网页朗读。选择百炼后，App 会把提取出的回复正文分段发给阿里云，使用你自己的额度，每次朗读都会重新合成。Key 保存在手机钥匙串。使用前确认工作内容允许交给该服务。

[已知问题](FEEDBACK.md)

## 许可与致谢

本项目采用 [MIT 许可](LICENSE)。

网页交互参考 [Standard Voice Companion](https://github.com/shaunralston/standard-voice-companion)，保留[原许可](App/Companion-LICENSE.txt)。人声检测使用随 App 打包的 [Silero VAD 6.0 Core ML 模型](https://huggingface.co/FluidInference/silero-vad-coreml/tree/b419383c55c110e2c9271fa6ee0ea83d03c70d96/silero-vad-unified-v6.0.0.mlpackage)，由 FluidInference 转换，保留 [Silero 许可](App/Silero-LICENSE.txt)。
