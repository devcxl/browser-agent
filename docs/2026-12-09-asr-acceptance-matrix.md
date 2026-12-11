# ASR 设置与 Chrome/Firefox 验收矩阵

关联：#329、#294；前置手工清单：`docs/2026-12-09-browser-asr-manual-checklist.md`。

## 自动化

| 场景                                                              | 覆盖                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 设置读写、默认引擎、在线同意                                      | `AsrSettingsSection.test.tsx`、`config-store.test.ts`                                   |
| 浏览器 available/downloadable/downloading/unavailable/unsupported | `browser-native-adapter.test.ts`、`AsrSettingsSection.test.tsx`                         |
| 安装成功/失败、错误码文案映射                                     | `AsrSettingsSection.test.tsx`、`asr-error-messages.test.ts`                             |
| Provider 增删改、密钥不回显、留空保留                             | `AsrSettingsSection.test.tsx`                                                           |
| 豆包/Qwen 官方预设与旧桥接迁移                                    | `AsrSettingsSection.test.tsx`、`asr-settings.test.ts`                                   |
| Provider 配置完整性检测                                           | `asr-settings.test.ts`、`AsrSettingsSection.test.tsx`                                   |
| 切换 Provider/引擎后的持久化                                      | `AsrSettingsSection.test.tsx`                                                           |
| 权限拒绝、麦克风引导、iframe allow                                | `useVoiceInput.test.ts`、`MessageInput.test.tsx`、`panel.test.ts`                       |
| 文件/Realtime 取消、错误、断线                                    | `deepseek-file-adapter.test.ts`、`doubao-file-adapter.test.ts`、`qwen-file-adapter.test.ts`、`openai-*.test.ts` |

## Chrome / Firefox 手工矩阵

| 场景               | Chrome 139+ | Firefox 160+ | 预期                                                         |
| ------------------ | ----------- | ------------ | ------------------------------------------------------------ |
| 浏览器本机识别可用 | ✅          | ✅           | 默认 `processLocally`；不弹在线确认                          |
| 语言包缺失         | ✅          | ✅           | 显示「需要安装语言包」+ 安装按钮；不直接开麦                 |
| 语言包下载中       | ✅          | ✅           | 显示下载中；可重新检测                                       |
| 浏览器不支持       | ✅          | ✅           | 显示不支持；保留手动 Provider/设置指引                       |
| 在线识别降级       | ✅          | ⚠️ 未确认    | 必须勾选在线同意后才允许；未同意时要求选择                   |
| 麦克风权限拒绝     | ✅          | ✅           | 错误文案 + 「去授权麦克风」；完整扩展页可重试                |
| 侧栏录音           | ✅          | ✅           | 授权后可用；停止后释放麦克风                                 |
| 浮窗 iframe 录音   | ✅          | ✅           | iframe `allow` 含 `microphone; on-device-speech-recognition` |
| 切换 Provider      | ✅          | ✅           | 持久化 `providerId`；旧会话应取消（语音模式实现后验证）      |
| Provider 报错      | ✅          | ✅           | 映射为本地化文案，不显示密钥/上游报文                        |
| 取消               | ✅          | ✅           | 停止采集/连接，不再写回结果                                  |
| 删除 Provider      | ✅          | ✅           | `providerId` 回退到剩余 Provider；无 Provider 时回到 browser |

## 密钥与隐私检查

1. 保存 Provider 后重新编辑：API Key 输入框为空，留空保存不覆盖原值。
2. 导出全量快照：不包含 `asrSettings` 密钥。
3. 对话/工具结果/日志：不出现 ASR 密钥。
4. 豆包/Qwen：设置页选择官方预设后只需填 API Key；旧桥接配置显示迁移提示。
5. 撤销站点麦克风权限后再次录音：显示权限拒绝与引导入口。
