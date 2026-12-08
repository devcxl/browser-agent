# 浏览器 ASR 手工验收清单

关联：#325、#329；ADR `docs/adr/2026-12-09-asr-provider-matrix.md`。

自动化无法覆盖真实麦克风权限弹窗、语言包下载与是否真正本机识别，以下步骤在 Chrome / Firefox 手工执行。

## 1. 能力检测

1. 在版本低于要求的浏览器（Chrome <139、Firefox <160）打开侧边栏语音入口。
2. `BrowserSpeechAdapter.supported` 应为 false；UI 不应崩溃。
3. 保留手动 ASR Provider 路径；`planVoiceInput` 返回 `unsupported` 或 `provider`。

## 2. 麦克风权限

1. 清除扩展 origin 的麦克风权限。
2. 在侧边栏点击麦克风，应显示权限拒绝错误与「去授权麦克风」入口。
3. 点击入口应打开完整扩展页面 `mic-permission.html` 并弹出浏览器权限请求。
4. 允许后返回侧边栏，再次录音应成功；拒绝后应显示拒绝文案且可重试。
5. 浮窗（页面内嵌 iframe）录音应能获得麦克风；检查 iframe `allow` 含
   `microphone; on-device-speech-recognition`。

## 3. 本机语言包

1. 使用未安装中文语言包的 Chrome/Firefox，默认引擎保持浏览器识别。
2. `checkAvailability()` 返回 `downloadable`；`start()` 不直接开麦，应提示安装语言包。
3. 点击安装后 `installLanguagePack()` 成功；再次检测为 `available`。
4. 安装被拒（`NotAllowedError`）时提示权限问题；安装返回 false 时提示失败。
5. 不静默切换到在线识别：未记录 `browserOnlineConsent` 时 `planVoiceInput` 返回
   `choice`，只有用户明确同意后才返回 `browser-online`。

## 4. 识别事件

1. 说一句话：中间结果实时显示，最终结果进入输入框一次。
2. 连续说两句：两句最终结果按顺序追加。
3. 静音：触发 `no-speech`，错误可关闭并重新开始。
4. 断网（在线模式）：触发 `network`，不崩溃。
5. 取消：调用 `session.cancel()` 后不再有临时/最终结果回调，麦克风释放。
6. `stop()` 触发一次 `onEnd`；重复取消不重复结束。

## 5. 平台差异

- Chrome：默认 `processLocally = true` 才保证本机；在线模式必须由用户显式同意。
- Firefox：使用本机识别；确认 `SpeechRecognition.available/install` 存在时的行为。
- 均不新增 manifest 麦克风权限；权限属于扩展 origin，可在浏览器设置中撤销。

## 6. 自动化对照

| 场景                                                                            | 测试                                                                                                                           |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| available/downloadable/downloading/unavailable、安装、临时/最终、错误映射、取消 | `src/asr/__tests__/browser-native-adapter.test.ts`                                                                             |
| 默认本机、在线降级需同意、Provider 优先级                                       | `src/asr/__tests__/engine-selection.test.ts`                                                                                   |
| 权限页打开                                                                      | `src/shared/__tests__/mic-permission.test.ts`                                                                                  |
| sidepanel 权限失败与引导入口                                                    | `src/entrypoints/sidepanel/hooks/__tests__/useVoiceInput.test.ts`、`src/entrypoints/sidepanel/__tests__/MessageInput.test.tsx` |
| iframe `allow`                                                                  | `src/content/floating-widget/__tests__/panel.test.ts`                                                                          |
