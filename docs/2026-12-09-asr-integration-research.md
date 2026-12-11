# 扩展内 ASR 接入事实调研（Web Speech API / DeepSeek / 豆包 / Qwen / OpenAI）

- 工单：[#305](https://github.com/devcxl/browser-agent/issues/305)（父：[#294](https://github.com/devcxl/browser-agent/issues/294)）
- 调研日期：2026-12-09
- 研究分支：`research/asr-integration`
- 方法：只采信一手来源（MDN / MDN 的 browser-compat-data / Chrome 官方发布说明与扩展文档 / OpenAI、DeepSeek、火山引擎、阿里云官方文档），并对 HTTP 端点做了**无凭证、无计费**的 `OPTIONS` 预检实测与官方 demo 包静态检查。凡未能从一手来源确认的，明确标注「未确认」，不做推测性断言。

> 2026-12-11 后续：豆包/Qwen 已改为官方 HTTP 文件转写直连（方舟 `/audio/transcriptions`、百炼 `/chat/completions`），不再使用桥接；见 [`docs/adr/2026-12-11-doubao-qwen-official-asr.md`](./adr/2026-12-11-doubao-qwen-official-asr.md)。本文关于实时 WebSocket 需要桥接的结论保留为历史记录。

---

## 0. 结论速览

| 方案                          | 形态                                   | 扩展内可行性               | 关键阻碍                                                     |
| ----------------------------- | -------------------------------------- | -------------------------- | ------------------------------------------------------------ |
| Web Speech API（Chrome）      | 浏览器原生，临时/最终结果              | **可用（需权限授权路径）** | 麦克风权限属扩展 origin；side panel / popup 无法发起权限请求 |
| Web Speech API（Firefox）     | 浏览器原生，**本机**识别               | **可用（需实测）**         | Firefox 只有 160+ 支持；扩展页面权限行为未确认               |
| DeepSeek 文件转写             | HTTP multipart，非流式                 | **可直连**                 | 单次 ≤120s、≤8 MiB；不支持流式                               |
| 豆包（火山引擎）实时 ASR      | WebSocket，header 鉴权                 | **需自托管桥接**           | 浏览器 WebSocket API 不能设置 `X-Api-Key` 头                 |
| Qwen ASR Realtime             | WebSocket，header 鉴权（少数临时 key） | **需自托管桥接**           | 同上；临时 key 只解决时效，不解决「浏览器不能带 header」     |
| OpenAI Realtime transcription | WebSocket / WebRTC + 短期客户端凭证    | **可直连（WebRTC 优先）**  | 需先由扩展后台签发 ephemeral key；WebRTC 需文档上下文        |

一句话：**默认体验用 Web Speech API（本机识别优先），文件转写直连 DeepSeek/OpenAI，实时第三方 ASR 里只有 OpenAI 能真正从扩展直连，豆包与 Qwen 必须桥接。**

---

## 1. Web Speech API

### 1.1 接口与浏览器版本

| 事实                                                                                                                                                                | 来源                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SpeechRecognition`（无前缀）Chrome **139+**、Firefox **160+**（两者均为正式支持，非实验状态）                                                                      | [MDN BCD `api.SpeechRecognition`](https://github.com/mdn/browser-compat-data/blob/main/api/SpeechRecognition.json)（MDN 兼容表的机器可读来源）       |
| `webkitSpeechRecognition`（前缀）Chrome 33+、Firefox 160+、Safari 14.1+；Chrome 侧备注「需要通过 Web 服务器提供代码」                                               | 同上                                                                                                                                                 |
| `processLocally`（强制本机识别）Chrome 139+、Firefox 160+；Safari 不支持                                                                                            | 同上                                                                                                                                                 |
| `SpeechRecognition.available()` / `install()`（语言包检测与安装）Chrome 139+、Firefox 160+                                                                          | 同上                                                                                                                                                 |
| `phrases`（上下文热词）Chrome 142+；Firefox 160 部分实现，**设置后不影响识别**                                                                                      | 同上                                                                                                                                                 |
| `unspokenPunctuation` Chrome 151+；Firefox 160 部分实现，**设为 true 无效**                                                                                         | 同上                                                                                                                                                 |
| Chrome 139 发布说明正式列入「On-device Web Speech API」：可查询某语言的本机识别可用性、安装语言包、在本机与云端之间选择，「确保音频与转写文本不被发送给第三方处理」 | [Chrome 139 release notes](https://developer.chrome.com/release-notes/139)、[New in Chrome 139](https://developer.chrome.com/blog/new-in-chrome-139) |
| Firefox 160（2026-11-10 发布）发布说明：支持 `SpeechRecognition`，提供「on-device, real-time speech-to-text in 40 languages」                                       | [Firefox 160.0 Release Notes](https://www.mozilla.org/en-US/firefox/160.0/releasenotes/)                                                             |

结论：`SpeechRecognition` 已是两个目标浏览器的**正式 API**，但版本门槛高——Chrome ≥139、Firefox ≥160。低于该版本只有 Chrome 的 `webkitSpeechRecognition`（走云端），Firefox 完全没有。

### 1.2 临时/最终结果

- `interimResults = true` 时 `result` 事件会返回非最终结果（`SpeechRecognitionResult.isFinal === false`），最终结果 `isFinal === true`；`continuous` 控制是否连续多句返回。来源：[MDN `SpeechRecognition`](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)（属性表）、[MDN 使用指南](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API)。
- 事件面：`start`/`audiostart`/`speechstart`/`result`/`nomatch`/`error`/`end`（同上）。做 UI 时「开始说话」「有临时文本」「定稿一句」「结束/出错」都能拿到独立信号，不需要额外 VAD。
- 错误码（决定了要区分「权限拒绝」「无语音」「网络」「服务被禁」四类提示）：`aborted`、`audio-capture`、`network`、`no-speech`、`not-allowed`、`service-not-allowed`、`language-not-supported`、`phrases-not-supported`。来源：[MDN `SpeechRecognitionErrorEvent.error`](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionErrorEvent/error)。

### 1.3 本机识别 vs 在线识别（隐私行为）

- 默认 **由浏览器决定**用本机还是远程：MDN 明确「On some browsers, speech recognition uses a server-based recognition engine by default. Your audio is sent to a web service for recognition processing, so recognition won't work offline unless you require on-device recognition using `processLocally`」。来源：[MDN `SpeechRecognition`](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)。
- `processLocally` 默认 `false`（浏览器自行选择）；设为 `true` 后**必须**本机处理，因此「音频与转写都不会发给第三方服务」。来源：[MDN 使用指南 §On-device speech recognition](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API#on-device_speech_recognition)、[MDN `processLocally`](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally)。
- 本机识别需要对应语言的语言包：`available({ langs, processLocally })` 返回 `available | downloadable | downloading | unavailable`；未装包就 `start()` 会以 `service-not-allowed` 失败；`install()` 负责下载。来源：[MDN 使用指南](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API#checking-availability-and-installing-language-packs)、[MDN `install()`](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/install_static)。
- `quality` 档位（`command` / `dictation` / `conversation`）会影响本机可用性：短指令比长听写更容易在本机支持。来源：同上。
- Firefox 的实现按官方发布说明是**本机**识别（40 种语言）；是否也回落到远程服务，文档未说明 → **未确认**。

对产品的直接含义：默认路径应当 `processLocally = true`；若语言包不可用，**必须显式告知用户「改用浏览器在线识别会把音频交给浏览器厂商」**再降级，不能静默切换（父 issue #294 已有同样要求）。

### 1.4 扩展页面 / sidepanel / iframe 中的可用性与权限模型

这是全篇最容易踩坑的部分，逐条拆开：

1. **没有 manifest 权限可声明麦克风。** Chrome 扩展权限列表里没有 microphone / audioCapture 项（`"audio"` 指的是 `chrome.audio` API，用于音频设备枚举与音量，不是采集麦克风）。来源：[\"permissions\" list](https://developer.chrome.com/docs/extensions/reference/permissions-list)。麦克风是**网页权限**（site permission），由 `contentSettings.microphone`（`allow`/`block`/`ask`，默认 `ask`）描述。来源：[chrome.contentSettings](https://developer.chrome.com/docs/extensions/reference/api/contentSettings)。
2. **麦克风权限挂在 origin 上，扩展的 origin 是 `chrome-extension://<id>`**，一次授权对该扩展的所有页面生效。这一点由 Chrome 团队在 chromium-extensions 邮件组的答复给出，并附带「side panel / popup 没有申请该权限的 UX，`getUserMedia()` 会直接以 `NotAllowedError: Permission dismissed` 失败；需要用 `chrome.tabs.create` 打开一个完整扩展页面去请求，授权后 sidepanel 才能用」。来源：[chromium-extensions 邮件组（2025-02-27，Google Chrome 团队 Patrick Kettner 答复）](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/V09VMCLzvWM)。
   > 这是**非正式文档**（官方支持邮件组中的官方人员答复），因此本报告把它当作「当前行为的可信描述」，但结论仍标注为「需实测确认」。
3. **offscreen document 可以采集**（`chrome.offscreen` 的 `USER_MEDIA` reason 明确面向 `getUserMedia()`），但它同样没有权限申请 UX。来源：[chrome.offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen)、同上邮件组。
4. **service worker 里没有 `SpeechRecognition`、`AudioContext`、`MediaRecorder`、`RTCPeerConnection`**：这些是 DOM/Window 接口，MV3 background 只有 ServiceWorkerGlobalScope。因此录音与识别只能发生在 sidepanel、offscreen 文档或完整标签页扩展页面里（`SpeechRecognition` 在 MDN 上是 `EventTarget` 子接口，通过 Window 构造，见 [MDN](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)）。
5. **iframe 内嵌（浮动面板）需要 Permissions-Policy 放行。** 浮动面板的实现是把 `sidepanel.html?embedded=1` 用 iframe 嵌进任意网页（[`src/content/floating-widget/panel.ts`](../src/content/floating-widget/panel.ts)）。跨源 iframe 使用麦克风需要 `microphone` 指令放行，该指令**默认 allowlist 是 `self`**，未放行时 `getUserMedia()` 会以 `NotAllowedError` 拒绝。来源：[MDN Permissions-Policy: microphone](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/microphone)。
   本机识别另有独立指令 `on-device-speech-recognition`，默认 allowlist 同样是 `self`；被策略阻止时 `available()` 解析为 `unavailable`、`install()` 抛 `NotAllowedError`。来源：[MDN Web Speech API §Security considerations](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API#security_considerations)、[MDN 使用指南 §Permissions-policy integration](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API#permissions-policy-integration)。
   仓库现状：iframe 只设了 `allow="clipboard-read; clipboard-write"`，**没有 microphone / on-device-speech-recognition**（见 `panel.ts` 的 `createIframe()`）。
6. **Firefox 扩展页面的麦克风权限 UX 未找到官方文档** → **未确认**（需要在 Firefox 里实机点一次看是否弹权限、以及拒绝后如何重新授权）。

---

## 2. DeepSeek 文件转写

全部来自官方文档：[Speech to Text | DeepSeek API Docs](https://api-docs.deepseek.com/guides/asr/)。

| 项目     | 事实                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 端点     | `POST https://api.deepseek.com/v1/tools/asr`                                                                                                         |
| 鉴权     | `Authorization: Bearer <DeepSeek API Key>`                                                                                                           |
| 请求体   | `multipart/form-data`，音频放在 `file` 字段                                                                                                          |
| 音频格式 | **16-bit PCM WAV** 或 **Ogg Opus**（按文件内容探测）。WAV 支持 8000/16000/22050/24000/32000/44100/48000 Hz；单声道或立体声（立体声**只识别左声道**） |
| 限制     | 文件 ≤ 8 MiB；上传须在 10 分钟内完成；音频时长 ≤ 120 秒                                                                                              |
| 流式     | **不支持**：「The whole audio file is sent in one request and the complete transcript is returned. Streaming recognition is not supported.」         |
| 语言     | 无 `language` 参数，自动检测；文档列出 22 种语言（含 zh / yue / en / ja / ko …）                                                                     |
| 响应     | `{ request_id, text, duration_ms }`                                                                                                                  |
| 错误码   | 400（格式/缺 field）、408（上传超时）、413（>8 MiB）、429（并发超限）、503、504                                                                      |
| 限流     | 单账号最多 50 个进行中请求                                                                                                                           |
| 计费     | 按音频秒数计费，$0.116/小时（限时 5 折 $0.058）                                                                                                      |

**能否从扩展直连：可以。**

- 实测（2026-12-09，无凭证 `OPTIONS` 预检，未产生调用）：`access-control-allow-origin` 回显请求 Origin、`access-control-allow-methods: POST`、`access-control-allow-headers: authorization,content-type`，即端点本身是 CORS 友好的。
- 更关键的是仓库已在 `wxt.config.ts` 声明 `host_permissions: ['<all_urls>']`；按 Chrome 官方说明，扩展页面/服务工作线程在有 host permission 时可以跨源请求远端服务。来源：[Chrome: Network requests](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)。

**实现约束**：它**不是** OpenAI 兼容的 `/audio/transcriptions`（字段名、响应体都不同），因此不能复用 `src/provider/stt-client.ts` 里的 AI SDK `transcribe()` 适配器，需要独立的 multipart 适配器；同时现有录音用的是 `MediaRecorder`（`useVoiceInput.ts` 里优先 `audio/webm;codecs=opus`），与 DeepSeek 要求的 WAV/Ogg 不兼容，需要转码（AudioWorklet/`AudioContext` 解码后写 16-bit PCM WAV，或输出 Ogg Opus）。

---

## 3. 豆包（火山引擎）实时 ASR

来源：[实时语音识别（Realtime 协议）](https://docs.volcengine.com/docs/doubao-voice/real-time-speech-recognition?lang=zh)、[接入必读](https://docs.volcengine.com/docs/doubao-voice/realtime-voice-access-guide?lang=zh)。

| 项目     | 事实                                                                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 端点     | `wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime`                                                                                                 |
| 鉴权     | **请求头 `X-Api-Key`**（必选，控制台 API Key 管理获取）；文档只列这一种鉴权方式                                                                                 |
| 协议     | 纯 JSON 文本帧的 Realtime 事件协议：`session.create` → `session.created` → 反复 `input_audio_buffer.append` → `session.close` → `session.closed`                |
| 模型     | `seed-asr-realtime-2.0`（固定）                                                                                                                                 |
| 音频     | `format.type` 支持 `pcm` / `wav` / `mp3` / `ogg`；`rate` 推荐 16000（其他采样率服务端重采样）；**单声道**；base64 编码；建议 20–100 ms 分包                     |
| 分句     | 服务端 VAD（`turn_detection: server_vad`，`silence_duration_ms` 100–5000，默认 800）                                                                            |
| 临时结果 | `conversation.item.input_audio_transcription.partial`（`partial_transcript`），最终结果 `conversation.item.input_audio_transcription.completed`（`transcript`） |
| 延迟档位 | `delay: low / medium / high`（默认 high）                                                                                                                       |
| 语言     | 中文（普通话及多种方言）+ 英语                                                                                                                                  |
| 结束语义 | 必须先发 `session.close` 并收到 `session.closed` 再断开，否则丢结果                                                                                             |

**能否从扩展直连：不能，需要桥接（自建 WebSocket 代理）。**

- 依据一：鉴权只能放在握手请求头 `X-Api-Key`，而浏览器 `WebSocket` 构造器只接受 URL 与子协议，**无法设置自定义请求头**（这是 `WebSocket` 规范/API 面的限制；端点侧文档也只给了 header 方式）。
- 依据二：官方提供的「快速体验 Web_demo」压缩包，解压后是 `server.py` + `static/index.html`，前端连接的是 `ws(s)://location.host + "/ws"`（**本机代理**），并不直连火山端点。实测下载该官方 demo（`volc-asr-realtime-client.zip`）静态检查得到该结论。
- 因此：要么用户/部署方自建代理，要么放弃豆包直连。

---

## 4. Qwen ASR Realtime（阿里云百炼）

来源：[WebSocket access guide](https://www.alibabacloud.com/help/en/model-studio/qwen-asr-realtime-interaction-process)、[Client events](https://www.alibabacloud.com/help/en/model-studio/qwen-asr-realtime-client-events)、[生成临时 API Key](https://help.aliyun.com/zh/model-studio/generate-temporary-api-key)、[Realtime API 概述](https://help.aliyun.com/zh/model-studio/realtime-api-overview)。

| 项目       | 事实                                                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 端点       | `wss://{WorkspaceId}.{region}.maas.aliyuncs.com/api-ws/v1/realtime?model=<model>`；北京 `cn-beijing`、新加坡 `ap-southeast-1`（旧域 `dashscope[-intl].aliyuncs.com` 仍可用）      |
| 模型       | 文档示例 `qwen3-asr-flash-realtime`                                                                                                                                               |
| 鉴权       | **握手时 `Authorization: Bearer <api_key>` 请求头**；无效/缺失 → 握手 401/403                                                                                                     |
| 临时凭证   | `POST https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api/v1/tokens?expire_in_seconds=…`（用永久 key 换 `st-****`），TTL 1–1800 秒，默认 60 秒；临时 key 继承原 key 的全部权限 |
| 协议       | `session.update` 配置 → `input_audio_buffer.append` → （Manual 模式 `input_audio_buffer.commit`）→ `session.finish` → `session.finished`                                          |
| 模式       | VAD（`turn_detection.type = server_vad`，`threshold` 默认 0.2，`silence_duration_ms` 默认 800）或 Manual（`turn_detection: null`）                                                |
| 音频       | `input_audio_format`: `pcm` 或 `opus`；`sample_rate`: 16000 或 8000；base64                                                                                                       |
| 临时/最终  | `conversation.item.input_audio_transcription.text`（实时）与 `.completed`（最终）                                                                                                 |
| 结束语义   | VAD 模式必须先 `session.finish` 再关连接，否则丢弃 in_progress item                                                                                                               |
| WebRTC     | 官方 Realtime 概览的模型矩阵里，**实时语音识别（ASR）系列不支持 WebRTC**，仅 WebSocket（语音对话类模型才支持 WebRTC）                                                             |
| 客户端安全 | 文档明确「长期 API Key 应保存在服务端，不放入浏览器或移动端应用」，并指向临时 API Key                                                                                             |

**能否从扩展直连：不能，需要桥接。**

- 临时 key（`st-…`）只解决「时效与泄露面」，**没有改变鉴权载体**——它仍然是 `Authorization` 请求头，而浏览器 WebSocket 无法设置请求头。
- WebRTC 通道对 ASR 模型不开放（见上表），所以也没有 OpenAI 那样的浏览器原生路径。
- 结论：Qwen 实时 ASR 在扩展里只能经由自建 WS 代理（代理侧持有永久或临时 key）。

---

## 5. OpenAI Realtime transcription

来源：[Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription)、[WebSockets 指南](https://developers.openai.com/api/docs/guides/voice-websockets)、[WebRTC 指南](https://developers.openai.com/api/docs/guides/voice-webrtc)、[client_secrets 参考](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets)。

| 项目          | 事实                                                                                                                                                                                                                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 服务端 WS     | `wss://api.openai.com/v1/realtime?intent=transcription`，用 `Authorization: Bearer $OPENAI_API_KEY`；**URL 不带 `model`**（带 model 会建成 conversation session，不接受 transcription 配置）                                                                                                    |
| 模型          | `gpt-live-transcribe`（流式delta）；`gpt-transcribe` 仅在「提交整段后再转写」场景使用，且需要 WebSocket                                                                                                                                                                                         |
| 会话配置      | `session.update` → `{ type: "transcription", audio: { input: { format: {type:"audio/pcm", rate:24000}, transcription:{model:"gpt-live-transcribe"}, turn_detection: null } } }`；`gpt-live-transcribe` **不支持 server_vad / semantic_vad**，需客户端自己判断句尾后 `input_audio_buffer.commit` |
| 音频          | 该指南示例为 24 kHz 单声道 PCM16，base64 放在 `input_audio_buffer.append.audio`；Live 相关文档另列 pcm16/16k、G.711 μ-law/A-law 8k（transcription 会话是否支持 G.711 → **未确认**）                                                                                                             |
| 临时/最终     | `conversation.item.input_audio_transcription.delta`（增量）与 `.completed`（`transcript`）；可用 `prompt` / `keywords` / `languages` 做上下文偏置（关键词不允许 `<`、`>`、换行）                                                                                                                |
| 短期凭证      | `POST https://api.openai.com/v1/realtime/client_secrets`（用标准 API Key 鉴权）→ 返回 `value`（客户端凭证，即 `ek_…`）与 `expires_at`；**浏览器端用 `value` 作为 bearer token 走 WebRTC**                                                                                                       |
| 浏览器 WS     | 官方承认可行：`new WebSocket(url, ["realtime", "openai-insecure-api-key." + EPHEMERAL_KEY])`；但文档同时建议浏览器优先用 WebRTC                                                                                                                                                                 |
| 浏览器 WebRTC | 浏览器建 `RTCPeerConnection` + SDP offer，交换 SDP 到 `/v1/realtime/calls`；统一接口要求「服务端持 key 换 SDP」（`POST /v1/realtime/calls`，Bearer 标准 key）；用 ephemeral key 时由浏览器侧携 `value` 建连                                                                                     |
| 建议          | 「When connecting to a Realtime model from the client (like a web browser or mobile device), we recommend using WebRTC rather than WebSockets for more consistent performance.」                                                                                                                |

**能否从扩展直连：可以（推荐 WebRTC），但必须走「短期凭证」路径。**

- 扩展后台（`chrome.storage.local` 里存着用户自己的 API Key）可以直接 `POST /v1/realtime/client_secrets` 换一个 `ek_…`，再把 `ek_` 交给 sidepanel/offscreen 去建 WebRTC —— 长期 key 不进 UI、不进 LLM 上下文，符合父 issue 的约束。
- 实测（2026-12-09，无凭证 `OPTIONS`）：`https://api.openai.com/v1/realtime/transcription_sessions` 返回 `access-control-allow-origin: *`、允许 `POST` 与 `authorization`，即 HTTP 侧对浏览器来源友好；加上仓库已有 `host_permissions: <all_urls>`，扩展内的 `fetch` 不受 CORS 阻碍。
- 约束：**WebRTC 与麦克风都只能在文档上下文**（sidepanel / offscreen / 标签页）做，MV3 service worker 里没有 `RTCPeerConnection`；且 WebRTC 需要 HTTPS/安全上下文与麦克风权限。

---

## 6. 可行性矩阵

| 方案                                            | 可直连                       | 需短期凭证                                | 需桥接  | 不可用 | 未确认                                                       |
| ----------------------------------------------- | ---------------------------- | ----------------------------------------- | ------- | ------ | ------------------------------------------------------------ |
| Web Speech API · Chrome（本机）                 | ✅（浏览器原生）             | —                                         | —       | —      | 扩展 origin 是否自动授予麦克风；139 是否需 flag              |
| Web Speech API · Chrome（云端回退）             | ✅                           | —                                         | —       | —      | 同上下 + 具体供应方未公开                                    |
| Web Speech API · Firefox 160+                   | ✅（本机）                   | —                                         | —       | —      | 扩展页权限 UX；是否支持远程识别                              |
| Web Speech API · iframe 内嵌（两浏览器）        | ⚠️ 需 `allow` 放行           | —                                         | —       | —      | 扩展 origin 在跨源 iframe 中是否仍受 Permissions-Policy 约束 |
| DeepSeek `/v1/tools/asr`                        | ✅ 直连 `fetch`              | —                                         | —       | —      | —                                                            |
| 豆包实时 ASR（火山）                            | —                            | —                                         | ✅ 必须 | —      | 是否存在 query/子协议鉴权（文档只列 `X-Api-Key`）            |
| Qwen ASR Realtime                               | —                            | 有临时 key 机制，但**不解决 header 限制** | ✅ 必须 | —      | 临时 key 能否用于 WS（浏览器仍无法带 header）                |
| OpenAI Realtime transcription                   | ✅ WebRTC（推荐）/ 浏览器 WS | ✅ 需 `client_secrets` 换 `ek_`           | —       | —      | 浏览器 WS + `intent=transcription` 组合官方未给示例          |
| OpenAI 文件转写（现网 `/audio/transcriptions`） | ✅（现有 `SttClient`）       | —                                         | —       | —      | —                                                            |

---

## 7. 对扩展实现的约束（可直接落到代码结构）

1. **识别能力必须按「形态」分层**，不能用单个「兼容开关」抹平：
   - `browser-native`（Web Speech，临时+最终，本机/云端可切换）
   - `file-transcription`（DeepSeek / OpenAI 兼容 `/audio/transcriptions`，一次性返回）
   - `streaming-ws`（OpenAI Realtime；豆包/Qwen 仅在被显式配置了桥接地址时才出现）
     父 issue #294 已把这一点写成验收项。
2. **权限申请要单独一个完整标签页流程**：sidepanel / popup / offscreen 都拿不到申请 UX。建议新增 `request-mic.html`（扩展页面，`chrome.tabs.create` 打开），在其中调 `getUserMedia({audio:true})`（或 `navigator.permissions.request({name:'microphone'})`），成功后关闭，sidepanel 再走正常路径。来源：[chromium-extensions 邮件组](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/V09VMCLzvWM)（非正式文档，需实测）。
3. **iframe 必须补 `allow` 属性**：`src/content/floating-widget/panel.ts` 的 `createIframe()` 目前只有 `clipboard-read; clipboard-write`，需追加 `microphone` 与 `on-device-speech-recognition`，否则浮动面板里语音功能不可用（哪怕 sidepanel 里已经授权）。默认 allowlist 为 `self` 是 MDN 明文。
4. **manifest 不需要（也不能）声明麦克风权限**：Chrome 扩展权限列表无此项；Firefox 侧同样未找到对应 manifest 权限 → 不要为语音新增 `permissions` 条目，避免误以为声明即授权。
5. **MV3 的上下文分工**：录音（`getUserMedia`/`AudioWorklet`/`MediaRecorder`）、`SpeechRecognition`、`RTCPeerConnection` 只能在文档上下文；service worker 只能做 HTTP（换取 ephemeral key、文件转写）。
6. **长期 key 的落点**：DeepSeek key 与 OpenAI key 已存 `chrome.storage.local`（`src/shared/storage/config-store.ts`），侧栏可用；但 OpenAI Realtime 应改为「后台换 `ek_` → 文档侧用 `ek_`」，避免把长期 key 交给 iframe 内的页面逻辑或写进工具结果。
7. **DeepSeek 需要新适配器 + 音频转码**：端点不是 OpenAI 兼容（multipart `file`、`{request_id,text,duration_ms}`），且只吃 WAV PCM16 / Ogg Opus、≤120s、≤8 MiB；现有 `MediaRecorder` 首选 `audio/webm;codecs=opus`（`useVoiceInput.ts`），必须转码或改采集链路。
8. **豆包 / Qwen 在产品上必须显式标注「需要自建代理」**，默认隐藏，不要出现「填个 key 就能用」的假象；代理地址属于用户配置项，且代理会看到明文音频，需要提示。
9. **隐私提示是硬要求**：Chrome 默认可能走云端（音频给 Google）；降级到云端前必须明示。错误码里 `not-allowed`（权限）、`service-not-allowed`（服务/语言包）、`network`、`no-speech` 要映射成不同文案，不能统一成「识别失败」。
10. **版本门禁**：Chrome <139 只有前缀云端识别、Firefox <160 完全没有 → UI 需给「不可用 + 手动配置」的降级路径，不静默切供应商。

---

## 8. 可 mock 的验证建议（不花钱、不碰真 key）

**单测（vitest + jsdom）**

- 语音识别适配器用**依赖注入**而不是直接 `new (window.SpeechRecognition)`：注入一个 fake 构造器，按脚本回放 `start` → `result(isFinal=false)`×n → `result(isFinal=true)` → `end`，断言 UI 只把最终文本写进输入框、临时文本不落库。
- 覆盖 `available()` 的四种返回值（`available`/`downloadable`/`downloading`/`unavailable`）与 `install()` 的 `true/false/NotAllowedError` 分支。
- 覆盖 `error` 事件到用户文案的映射表（`not-allowed`/`service-not-allowed`/`network`/`no-speech`/`aborted`）。
- DeepSeek 适配器：拦截 `fetch`，断言 `Content-Type: multipart/form-data`、字段名 `file`、`Authorization` 头存在但**不写入日志**；断言 413/429/504 的映射。
- OpenAI Realtime：把 WS 客户端抽成接口，喂一段记录的 `session.created → .delta → .completed` 事件序列，断言增量拼接与 `item_id` 配对逻辑。

**集成/e2e（playwright，构建产物 + `context.route()`）**

- 用 `page.addInitScript` 在 sidepanel 页面注入 `window.SpeechRecognition` 假对象（jsdom 没有、真实浏览器又会弹权限，注入最稳）。
- WS：本地起一个 mock WS 服务器回放豆包/Qwen/OpenAI 的事件序列；用 `context.route` 拦 `/v1/realtime/client_secrets` 返回伪造 `{value, expires_at}`，确认「后台签发 → 文档侧建连」的链路不需要真 key。
- 明确不能自动化的部分：真实麦克风权限弹窗、语言包下载、`processLocally` 是否真在本机。这些进手工核对清单。

**手工核对清单（每次改语音相关代码跑一遍）**

| 场景                               | Chrome                           | Firefox |
| ---------------------------------- | -------------------------------- | ------- |
| sidepanel 首次点麦克风（未授权）   | 有申请路径/有明确指引            | 待确认  |
| 已拒绝后再次点击                   | 文案可恢复、不静默失败           | 待确认  |
| 浮动面板（iframe）内点麦克风       | 需验证 `allow` 生效              | 需验证  |
| `processLocally=true` 且语言包缺失 | `service-not-allowed` + 安装引导 | 同      |
| 断网 / 拒绝网络                    | `network` 错误可读               | 同      |
| 切换 ASR 供应商                    | 不串台、旧会话被 abort           | 同      |

---

## 9. 明确「未确认」的清单

1. Chrome 是否对 `chrome-extension://` origin **自动授予**麦克风（历史上存在 auto-grant 代码路径；当前版本行为未见官方文档）。
2. Firefox 扩展页面申请麦克风的 UX 与拒绝后的恢复路径（未找到官方文档）。
3. Firefox 160 的 `SpeechRecognition` 是否也支持远程识别（发布说明只写 on-device）。
4. 扩展 origin 被跨源 iframe 内嵌时，是否仍受宿主页 Permissions-Policy 的 `microphone` / `on-device-speech-recognition` 约束（理论上受约束，需实测）。
5. Chrome 139 的本机识别是否需要开启 flag（Chrome 139 发布说明写「shipped」，第三方页面称其为 developer trial）。
6. `declarativeNetRequest` 的 `modifyHeaders` 能否给**扩展自身发起**的 WebSocket 握手加 `Authorization`/`X-Api-Key`（DNR 的 `resourceTypes` 确实含 `websocket`，但规则是否作用于扩展页请求未验证；若可行可省掉桥接）。
7. OpenAI 浏览器 WebSocket + `intent=transcription` 的组合（官方给了子协议写法与 transcription intent，但未给二者组合的示例）。
8. Qwen 临时 API Key 能否用于 WebSocket 握手（文档说「把 API Key 换成临时 Token」，但载体仍是 header）。
9. 火山引擎是否存在 query 参数或子协议形式的鉴权（文档只列 `X-Api-Key`；官方 web demo 走本机代理）。
10. OpenAI transcription 会话是否支持 PCM 之外的格式（G.711 等）——Live 文档列了，transcription 文档只示例 24 kHz PCM16。

---

## 10. 来源清单

一手来源（按引用顺序）

- MDN `SpeechRecognition` — https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition
- MDN Web Speech API（含 Security considerations） — https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API
- MDN 使用指南（本机识别、语言包、Permissions-Policy） — https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API
- MDN `processLocally` — https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally
- MDN `install()` — https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/install_static
- MDN `SpeechRecognitionErrorEvent.error` — https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionErrorEvent/error
- MDN Permissions-Policy: microphone — https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy/microphone
- MDN browser-compat-data `api/SpeechRecognition.json` — https://github.com/mdn/browser-compat-data/blob/main/api/SpeechRecognition.json
- Chrome 139 release notes — https://developer.chrome.com/release-notes/139
- New in Chrome 139 — https://developer.chrome.com/blog/new-in-chrome-139
- Chrome 扩展权限列表 — https://developer.chrome.com/docs/extensions/reference/permissions-list
- chrome.contentSettings（microphone 设置） — https://developer.chrome.com/docs/extensions/reference/api/contentSettings
- chrome.offscreen（USER_MEDIA） — https://developer.chrome.com/docs/extensions/reference/api/offscreen
- Chrome 扩展网络请求（host permissions 与跨源） — https://developer.chrome.com/docs/extensions/develop/concepts/network-requests
- chrome.declarativeNetRequest（resourceTypes 含 websocket） — https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest
- Firefox 160.0 Release Notes — https://www.mozilla.org/en-US/firefox/160.0/releasenotes/
- DeepSeek Speech to Text — https://api-docs.deepseek.com/guides/asr/
- 火山引擎 实时语音识别 — https://docs.volcengine.com/docs/doubao-voice/real-time-speech-recognition?lang=zh
- 火山引擎 接入必读 — https://docs.volcengine.com/docs/doubao-voice/realtime-voice-access-guide?lang=zh
- 火山引擎官方 web demo 包（`volc-asr-realtime-client.zip`，内含 `server.py` 代理） — https://portal.volccdn.com/obj/volcfe/cloud-universal-doc/upload_4d3065a261c4b08e8ff7bdc6753b7634.zip
- 阿里云百炼 Qwen-ASR-Realtime WebSocket 接入 — https://www.alibabacloud.com/help/en/model-studio/qwen-asr-realtime-interaction-process
- 阿里云百炼 Qwen-ASR-Realtime 客户端事件 — https://www.alibabacloud.com/help/en/model-studio/qwen-asr-realtime-client-events
- 阿里云百炼 Realtime API 概述（协议/WebRTC 支持矩阵） — https://help.aliyun.com/zh/model-studio/realtime-api-overview
- 阿里云百炼 生成临时 API Key — https://help.aliyun.com/zh/model-studio/generate-temporary-api-key
- OpenAI Realtime transcription — https://developers.openai.com/api/docs/guides/realtime-transcription
- OpenAI WebSockets 指南（浏览器子协议写法） — https://developers.openai.com/api/docs/guides/voice-websockets
- OpenAI WebRTC 指南 — https://developers.openai.com/api/docs/guides/voice-webrtc
- OpenAI `client_secrets` 参考 — https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets

辅助来源（非正式文档，已在正文标注）

- chromium-extensions 邮件组：side panel / popup 无法申请麦克风权限 — https://groups.google.com/a/chromium.org/g/chromium-extensions/c/V09VMCLzvWM

本仓库相关文件（只读引用）

- `src/content/floating-widget/panel.ts`（iframe 创建，`allow` 仅 clipboard）
- `wxt.config.ts`（`host_permissions: ['<all_urls>']`，无麦克风相关权限）
- `src/provider/stt-client.ts`（现有 OpenAI 兼容文件转写）
- `src/entrypoints/sidepanel/hooks/useVoiceInput.ts`（`MediaRecorder` mime 优先级）

实测记录（2026-12-09，无凭证、无计费）

- `OPTIONS https://api.deepseek.com/v1/tools/asr` → 200，`access-control-allow-origin` 回显 Origin，允许 `POST`、`authorization,content-type`。
- `OPTIONS https://api.openai.com/v1/realtime/transcription_sessions` → 200，`access-control-allow-origin: *`，允许 `POST`、`authorization,content-type`。
- `OPTIONS https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation` → 200，`access-control-allow-origin` 回显 Origin，允许 `POST`、`authorization`（说明 DashScope HTTP 侧对浏览器来源友好；`{WorkspaceId}.maas.aliyuncs.com` 的 token 端点未单独实测 → 未确认）。
- 火山官方 web demo 包静态检查：前端只连 `location.host + "/ws"`，鉴权在 `server.py` 侧完成。
