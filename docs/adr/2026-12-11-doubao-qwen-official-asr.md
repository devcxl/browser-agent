# 豆包与通义千问 ASR 改为官方直连

**状态：已接受（2026-12-11）。**

关联：#344（配置简化）、#294（多 ASR Provider）、#328（旧桥接切片）；替代 `2026-12-09-asr-provider-matrix.md` 中豆包/Qwen 的桥接方案。

## 背景

旧方案让豆包与 Qwen 通过用户自托管 WebSocket 桥接接入，原因是它们的实时 ASR 握手需要自定义请求头，而浏览器 `WebSocket` 不能设置请求头。桥接带来三个问题：

- 用户必须额外部署并维护一个代理服务；
- 音频会经过用户自建服务，隐私边界更复杂；
- 设置页出现「桥接地址」这一非官方概念，和「选择供应商、填 Key」的简化目标冲突。

两家服务都提供了可由浏览器直接调用的官方 HTTP 接口：

- 豆包：火山方舟 OpenAI 兼容 `POST https://ark.cn-beijing.volces.com/api/v3/audio/transcriptions`，multipart 上传本地音频，`Authorization: Bearer <ARK_API_KEY>`，模型 `doubao-seed-asr-1-0`。
- 通义千问：百炼 OpenAI 兼容 `POST .../compatible-mode/v1/chat/completions`，`model=qwen3-asr-flash`，音频以 Base64 Data URI 放在 `input_audio.data`，同样使用 Bearer Key。

扩展页面已具备 `<all_urls>` host 权限，`fetch` 可以携带这些请求头，不需要服务端中转。

## 决策

1. 删除自托管桥接类型与适配器（`doubao-realtime` / `qwen-realtime`、`bridgeUrl`）。
2. 新增官方直连文件转写类型：
   - `doubao`：转码为 16 kHz 单声道 WAV 后 multipart 上传方舟 `/audio/transcriptions`；
   - `qwen`：转码后 Base64 编码，调用百炼 `/chat/completions`，解析 `choices[0].message.content`。
3. 设置页预设只展示官方端点与模型；用户只需填写对应平台的 API Key，端点/模型折叠到高级。
4. 旧桥接配置在归一化时迁移为官方类型，保留名称与 id，填入官方默认端点/模型并标记 `legacyBridge`，提示用户补填 API Key。
5. OpenAI Realtime 仍走既有 WebRTC 官方直连；浏览器无法直连的实时 WebSocket 协议不在本次范围。

## 备选方案

- **保留桥接**：与「官方直连」目标冲突，且用户需要额外运维，否决。
- **用浏览器给 WebSocket 注入请求头**：标准 WebSocket API 不支持；依赖 declarativeNetRequest 改握手头跨浏览器不可靠，否决。
- **豆包录音文件识别标准版 submit/query**：官方文档要求公网音频 URL，本地录音需先上传到第三方存储，增加隐私与实现成本；方舟同步转写端点更合适。
- **只保留 OpenAI 兼容类型**：云端官方服务需要单独的默认端点、模型和错误文案，独立类型更清晰，也便于迁移旧桥接配置。

## 影响

- 用户不再需要部署桥接服务，音频只发往所选官方云服务。
- 豆包/Qwen 使用同步文件转写，输入框听写会在停止录音后返回结果；实时流式仍由浏览器识别承担。
- 旧桥接用户升级后需要填写官方 API Key，配置不会静默丢失。
- 需要随官方模型/端点变化更新内置默认值，用户仍可在高级设置中覆盖。
