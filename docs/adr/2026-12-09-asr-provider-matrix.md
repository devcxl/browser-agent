# ASR Provider 矩阵与默认识别降级策略

**状态：已接受（2026-12-09）。**

> 2026-12-11 修订：豆包与 Qwen 已改为官方 HTTP 直连，删除自托管桥接；见 [`2026-12-11-doubao-qwen-official-asr.md`](./2026-12-11-doubao-qwen-official-asr.md)。本文其余内容保留为历史决策记录。

关联：#294（设计）、#295（纯语音）、#305（研究）、#306（盘问）；寻路地图 #299；实现切片 #307、#325、#326、#327、#328、#329。

## 背景

当前语音输入只有一条路径：`useVoiceInput` 用 `MediaRecorder` 录音，`SttClient` 通过 AI SDK 调 OpenAI-compatible `/audio/transcriptions`；ASR 模型挂在聊天 Provider 的 `sttModel` 上，没有浏览器识别、多 Provider 或实时转写。

[ASR 接入研究](../2026-12-09-asr-integration-research.md) 的一手结论：

- Web Speech API 在 Chrome 139+ / Firefox 160+ 正式可用；Firefox 为本机识别；Chrome 默认可能走云端，`processLocally = true` 才保证本机。
- 麦克风权限属于扩展 origin；sidepanel / popup / offscreen 没有申请 UX，需要完整扩展页面发起；浮动面板 iframe 需要 `allow` 放行麦克风与 `on-device-speech-recognition`。
- DeepSeek `/v1/tools/asr` 可直连（multipart、WAV PCM16/Ogg Opus、≤120s、≤8 MiB、非流式）。
- 豆包与 Qwen 的实时 ASR 握手需要自定义请求头，浏览器 `WebSocket` 无法设置，**必须自托管桥接**。
- OpenAI Realtime transcription 可直连：后台用长期 key 换短期 `ek_`，文档侧走 WebRTC；官方推荐 WebRTC。

## 决策

### 1. 三种能力形态

适配层按形态分层，不使用单一「兼容开关」：

- `browser-native`：Web Speech，临时/最终结果，可本机或在线；
- `file-transcription`：录音文件一次性转写（OpenAI-compatible、DeepSeek）；
- `streaming`：持续音频输入（OpenAI Realtime；豆包/Qwen 经桥接）。

### 2. 首版 Provider 矩阵

| Provider                     | 形态           | 接入方式                     | 首版           |
| ---------------------------- | -------------- | ---------------------------- | -------------- |
| 浏览器识别（Chrome/Firefox） | browser-native | Web Speech                   | 默认，本机优先 |
| OpenAI-compatible 文件转写   | file           | 现有 `/audio/transcriptions` | 保留并迁移     |
| DeepSeek                     | file           | `/v1/tools/asr` 直连         | 支持           |
| OpenAI Realtime              | streaming      | 后台换 `ek_` + WebRTC        | 支持           |
| 豆包实时 ASR                 | streaming      | 用户自托管 WSS 桥接          | 支持但需桥接   |
| Qwen ASR Realtime            | streaming      | 用户自托管 WSS 桥接          | 支持但需桥接   |

- 桥接是**用户配置的 WSS 地址**；桥接负责注入官方端点要求的鉴权头，扩展只连桥接，不假设能直连带 header 的官方端点。
- 仓库不发布官方桥接服务；文档说明协议与「桥接会看到明文音频」的隐私影响。
- 豆包/Qwen 默认不出现在可用列表；用户填入桥接地址后才启用，UI 必须明确标注。

### 3. 默认引擎与降级

- 默认使用浏览器识别；`processLocally = true` 优先。
- `available()` 为 `downloadable` 时引导安装语言包；为 `unavailable` 或本机不可用时，弹窗让用户显式选择：
  1. 浏览器在线识别（提示音频可能离开设备）；
  2. 配置/使用手动 ASR Provider；
  3. 取消。
- 记住用户选择（按语言/浏览器），可在设置中修改；**绝不静默把音频改送其他供应商**。
- 浏览器完全不可用（版本过低）时，保留手动 Provider 路径与设置指引。

### 4. 设置与密钥

- 新增独立 `asrSettings`，与聊天 Provider 解耦：
  - `defaultEngine: 'browser' | 'provider'`、`providerId?`；
  - `providers: AsrProviderConfig[]`（kind、adapter、endpoint、apiKey、model、bridgeUrl、language 等）；
  - 浏览器在线识别同意状态。
- ASR 密钥只存本机 `chrome.storage.local`，排除在全量快照之外；不写入日志、工具结果或 LLM 上下文。
- 现有 `ProviderConfig.sttModel` 迁移为一条 OpenAI-compatible 文件转写 Provider；迁移不丢失既有配置。

### 5. 权限、隐私与错误

- 新增完整扩展页面（`chrome.tabs.create`）申请麦克风；sidepanel/popup 不直接假设能弹权限。
- 浮动面板 iframe 增加 `allow="microphone; on-device-speech-recognition"`。
- 不新增 manifest 麦克风权限（Chrome 没有该权限项）。
- 错误码分别映射：`not-allowed`、`service-not-allowed`、`network`、`no-speech`、`aborted`、`audio-capture`。
- 默认不保存原始音频；在线识别前必须明示。

### 6. 测试与验收

- 单测注入 fake `SpeechRecognition`、mock fetch/WS/WebRTC、mock `client_secrets`；覆盖 available/install、interim/final、取消、错误映射、桥接缺失。
- 集成/e2e：`page.addInitScript` 注入 fake SpeechRecognition；本地 mock WS；`context.route` 拦截 client_secrets。
- 真实麦克风/语言包/权限弹窗进入 Chrome/Firefox 手工清单。

## 影响

- 语音输入从「单文件转写」升级为「默认浏览器识别 + 多 Provider 适配层」；设置页新增 ASR 区块。
- 豆包/Qwen 的能力受用户桥接影响，不能承诺开箱即用。
- OpenAI Realtime 为 #295 提供实际流式 Provider。
- 权限引导与 iframe `allow` 是首次使用体验的关键路径。

## 备选方案

- **只做可直连项**：豆包/Qwen 不满足 #294 的四家配置验收；不采用。
- **最小版本**：只保留浏览器 + 现有文件转写；无法支撑 #295 的流式目标；不采用。
- **浏览器在线识别默认**：会把音频交给浏览器厂商而不一定告知；不采用。
- **配置 Provider 优先**：违背「安装后不用先填 Key」的默认体验；不采用。
- **单一兼容开关**：文件、浏览器、流式三种形态的鉴权与事件模型不同；不采用。

## 实施切片

- [ASR 设置模型、适配层接口与 OpenAI-compatible 文件转写迁移](https://github.com/devcxl/browser-agent/issues/307)。
- [默认浏览器识别：本机优先、权限引导与在线降级](https://github.com/devcxl/browser-agent/issues/325)。
- [DeepSeek 文件转写与音频转码](https://github.com/devcxl/browser-agent/issues/326)。
- [OpenAI Realtime 流式转写（短期凭证 + WebRTC）](https://github.com/devcxl/browser-agent/issues/327)。
- [豆包/Qwen 实时 ASR 的自托管桥接适配器](https://github.com/devcxl/browser-agent/issues/328)。
- [ASR 设置 UI 与 Chrome/Firefox 验收矩阵](https://github.com/devcxl/browser-agent/issues/329)。
