# 简化审计（2026-12-11）

状态：候选清单，部分实施（2026-12-15 已清理 P3 的未接线 VAD / planVoiceInput / checkHealth，以及 P10 中的 checkPermissions / fetchSkillsFromGitHub / WidgetMessage / WidgetStatusMessage / shared/db/index；其余仍待处理）。
基线：`6d3ed51`（豆包/Qwen 官方 ASR 直连合并后）。
方法：并行扫描 ASR/语音、Provider/LLM、设置 UI 与共享层；对每个强候选用 `rg` 复核生产消费者、测试消费者与动态引用。本文只记录有证据的候选，不把“代码看起来复杂”当作理由。

## 结论速览

| ID  | 动作                                                          | 生产消费者证据           | 预计净删除               | 优先级       |
| --- | ------------------------------------------------------------- | ------------------------ | ------------------------ | ------------ |
| P1  | 删除 `ProviderConfig` 的只写字段                              | 无读取点（仅写入/测试）  | ~30 行 + 类型            | 高           |
| P2  | 删除 `ProviderCatalog` 的三个死 API                           | 仅测试                   | ~70 行（含测试）         | 高           |
| P3  | 删除未接线的 VAD / `planVoiceInput` / `checkHealth`           | 仅测试/文档              | ~400 行（含测试）        | 高（需确认） |
| P4  | 清理 ASR 只写字段与冗余 barrel 导出                           | 仅写入/仅测试/无外部导入 | ~80 行                   | 中高         |
| P5  | 删除 39 个双语言死 key                                        | `rg` 零引用              | 39 个 key                | 高           |
| P6  | 归档 5 份 voice-input-mode 任务文档 + task graph              | 无入链，描述已删代码     | ~2600 行                 | 高           |
| P7  | 收敛重复的自定义 Provider 草稿/模型合并/默认模型回退          | 多处重复实现             | ~50 行                   | 中           |
| P8  | 抽取 ASR HTTP 公共工具并集中默认端点                          | 5 处同构实现             | 净收益有限，主要是降漂移 | 中           |
| P9  | 收拢 `endpoint` / `providerId` 历史镜像字段                   | 有真实兼容读取           | 需迁移，非纯删除         | 低（暂缓）   |
| P10 | 删除测试专用导出/死类型、收窄 `useAgent.error` 与 `AgentDeps` | 仅测试/同文件/无 UI 读取 | ~120 行                  | 高           |
| P11 | 收拢重复类型、设置 tab 与默认值                               | 两处镜像                 | ~80 行                   | 中           |
| P12 | 调查技能/parts 疑似漏接线                                     | 生产无赋值但可能预留     | 待定                     | 先调查       |

## P1. 删除 ProviderConfig 的只写字段

### 问题

以下字段被写入持久化配置，但全仓没有生产读取点：

- `isCustom`：`src/shared/types/llm.ts:47-48`；仅由 `ProviderWizard.tsx:33`、`ProviderQuickSetup.tsx:50` 写入，测试断言一次（`SettingsPanel.test.tsx:429`）。真正的“是否内置预设”由 `presetId` / `sourceProviderId` 承担。
- `env`：`src/shared/types/llm.ts:35-36`；由 `provider-catalog.ts:145,171`、`presets.ts:237`、两个向导写入，无任何读取。models.dev 的 `env` 只是被搬运，UI 不展示、运行时不用。
- `timeoutMs`：`src/shared/types/llm.ts:62-63`；`src/agent/**` 与 `src/provider/**` 均无读取。ASR 的 `timeoutMs` 属于另一个类型（`AsrProviderConfig`），不要一并删除。
- `legacyLocalTrusted`：`src/shared/types/llm.ts:58-59`；`provider-config.ts:13-21` 写入后无人读取。ADR 描述的“一次性迁移提示”并未在 UI 落地。

`tool_call` 属于同类但更敏感：`ProviderModelConfig.tool_call` 只被高级向导复选框编辑，运行时无条件注册工具，不读取该字段。删除会移除一个用户可见但当前无效的开关，建议单独决策，不并入本项。

### 提案

1. 从 `ProviderConfig` 删除 `isCustom`、`env`、`timeoutMs`、`legacyLocalTrusted`。
2. 删除 `ProviderQuickSetup.customDraft()` / `ProviderWizard.createCustomDraft()` 中的 `isCustom` 赋值，以及 `presets.ts:237` 的 `env: []` 和 catalog 快照/迁移里的 `env` 赋值。
3. 简化 `normalizeProviderConfig` 为只补 `isLocal`，删除 `legacyLocalTrusted` 派生分支；`isLocalTrusted` 保留为旧数据输入（仍被 normalize 读取）。
4. 同步删除 `SettingsPanel.test.tsx` 中对 `isCustom` 的断言与已失效的字段 fixture。
5. `tool_call` 另案：确认是否计划做“模型能力路由”；若否，删除字段、复选框与 `settings.provider.wizard.models.supportsTools`。

### 为什么不保留

这些字段没有读取者，保留只会让每次新增 Provider 流程都继续搬运数据，并让读取者误以为它们会影响运行时。旧数据里多余的字段天然被展开赋值容忍；删除类型字段不会破坏已存配置。

### 验收

- `rg "isCustom|\\.env\\b|timeoutMs|legacyLocalTrusted" src --glob '!**/__tests__/**'` 只命中 `AsrProviderConfig.timeoutMs` 等无关类型。
- `npm run typecheck`、`npm run test:run` 通过。
- 旧配置加载后仍可聊天；`isLocal` 仍由 `normalizeProviderConfig` 正确补齐。

### 风险

低。`timeoutMs` 当前从未生效，删除不会改变网络行为；若未来要做超时，应在 `createLanguageModel` / `streamText` 真正接入。

## P2. 删除 ProviderCatalog 的三个死 API

### 问题

`src/provider/provider-catalog.ts` 中三个方法只有测试消费者：

- `createProviderSnapshot`（`:134-152`）：唯一引用是 `provider-catalog.test.ts:241-260`。生产草稿由 `ProviderWizard.createDraft` 生成，且后者写 `sourceProviderId`；快照方法反而继续写 `providerId` / `endpoint`，与当前迁移方向相反。
- `clearCache`（`:195-199`）：仅 `provider-catalog.test.ts:372-384`。没有 UI/RPC 强制刷新入口；正常缓存由 24h TTL + 后台刷新处理。
- `getModels`（`:201-207`）：仅 `ChatOnboarding.test.tsx:81` 的过期 mock 行；生产统一读取 `provider.models` 本地快照。

### 提案

删除三个方法、它们的测试用例、`CatalogModel` 的仅本文件使用再导出，以及 `ChatOnboarding.test.tsx` 中过期的 `getModels` mock。若需要“强制刷新目录”，应先有真实 UI 入口再恢复 `clearCache`。

### 为什么不保留

三者都不是产品能力：没有调用点，测试只是在验证实现本身。保留它们会继续制造“公共目录 API”的错觉，并让 `providerId/endpoint` 这类历史字段看起来仍被生产使用。

### 验收

- `rg "createProviderSnapshot|clearCache|getModels\\(" src --glob '!**/__tests__/**'` 无结果。
- 目录加载、模型迁移、快速配置/高级向导测试通过。

### 风险

低。唯一需要同步的是测试文件与过期 mock。

## P3. 删除未接线的语音 VAD / planVoiceInput / checkHealth

### 问题

以下代码有测试或文档，但不在生产路径上：

- `src/voice/vad.ts`（74 行 + `vad.test.ts`）：只有测试 import。`VoiceModeController` 依赖 `VoiceAsrSession` 抽象，不消费能量 VAD；`useVoiceMode` 也不 import。PR #310 描述里的“本地能量 VAD”没有接线。
- `src/asr/engine-selection.ts` 的 `planVoiceInput`（72 行 + 127 行测试）：barrel 导出与测试是唯一消费者；真实决策在 `useVoiceInput.ts` 内联实现（provider 引擎、在线同意回退、语言包错误映射），并未调用它。`docs/2026-12-09-browser-asr-manual-checklist.md:11,28,51` 却把 `planVoiceInput` 描述为生产行为。
- `AsrTranscriptionClient.checkHealth`（18 行 + 约 70 行测试）：设置页的“检测”只做 `validateAsrProvider` 静态校验，不发网络请求；“测试连通性”没有 UI 入口。

### 提案

二选一，推荐删除：

1. 删除 `src/voice/vad.ts` + `vad.test.ts`。
2. 删除 `src/asr/engine-selection.ts` + 测试、barrel 导出，并更新 `docs/2026-12-09-browser-asr-manual-checklist.md` 与 `docs/2026-12-09-asr-acceptance-matrix.md` 中的引用，改指向 `useVoiceInput` 的在线同意回退测试。
3. 删除 `AsrTranscriptionClient.checkHealth` 及其 5 个测试。

若产品明确要保留这三项能力，则应把它们真正接入：

- VAD 接入 `VoiceModeController` 的句尾检测（会改变语音模式行为，需验收）；
- `planVoiceInput` 接入 `useVoiceInput`，并实现 `choice` 分支 UI；
- `checkHealth` 接入设置页真实“检测”按钮。

不能继续维持“测试/文档在用、生产不在用”的状态。

### 为什么不保留

当前状态会让后续维护者误以为 VAD 在上线路径、引擎决策由 `planVoiceInput` 负责、设置页“检测”会发网络请求；这些都是错误认知。删除的是未接线的实现和测试，不改变用户可见行为。

### 验收

- `rg "vad|VoiceActivityDetector|planVoiceInput|engine-selection|checkHealth" src --glob '!**/__tests__/**'` 无生产引用。
- 语音模式与输入框听写回归测试通过。
- 文档不再声称 `planVoiceInput` 是生产路径。

### 风险

中。`planVoiceInput` 的名字与 ADR 关联较强，删除需同步文档；若近期计划接入流式端点检测，应改为“接入”而不是删除。`vad.ts` 和 `checkHealth` 风险低。

## P4. 清理 ASR 只写字段与冗余 barrel 导出

### 问题

- `AsrProviderConfig.kind`（`src/shared/types/asr.ts:15`）只由 `asrProviderKind(type)` 计算写入（`asr-settings.ts:112,184`、`AsrSettingsSection.tsx:218`），全仓无读取；需要时应现算。
- `AsrProviderConfig.legacyProviderId`（`:24`）只在迁移时写入，生产无读取（测试 `asr-settings.test.ts:152` 断言一次）。
- `AsrPreset.requiresKey`（`src/asr/presets.ts:24` + 5 个值）从未被 ASR 设置页读取；必填性由 `validateAsrProvider` 按 type 判断。注意聊天 Provider 的同名字段仍在用，不能误删。
- `AsrAdapterFactory`（`src/asr/types.ts:49`）只被 barrel 转发，无实际消费者。
- `AsrTranscriptionConfig.extraHeaders`（`transcription-client.ts:14,59`）唯一生产构造点不传，只有测试使用。
- `src/asr/index.ts:8-72` 导出约 25 组符号，但 `src` 中只有 `createAsrAdapter` 通过 `@/asr` 导入；其余消费者都走子路径。

### 提案

1. 删除 `AsrProviderConfig.kind`、`legacyProviderId`，`normalizeProvider` 不再写回；需要形态时调用 `asrProviderKind(type)`。
2. 删除 ASR preset 的 `requiresKey`；保留聊天 Provider preset 的同名字段。
3. 删除 `AsrAdapterFactory`、`AsrTranscriptionConfig.extraHeaders` 及测试中的传参。
4. 把 `src/asr/index.ts` 收敛为只导出 `createAsrAdapter`（以及确有外部消费者的类型）；其余适配器/错误类型由调用方从子路径导入。

### 为什么不保留

`kind` 与 `type` 是同一事实的两份存储，`legacyProviderId` 没有消费端，`requiresKey` 与 `validateAsrProvider` 重复表达同一规则。barrel 的大面积导出让“公共 API”看起来比实际大，后续重构需要维护无用的兼容面。

### 验收

- `rg "provider\\.kind|legacyProviderId|AsrAdapterFactory" src --glob '!**/__tests__/**'` 无结果。
- 旧 ASR 配置加载后仍能识别形态（由 type 现算）。
- `src/asr` 相关测试与设置页测试通过。

### 风险

低-中。`kind` 已持久化，但 `normalizeProvider` 本就会丢弃未知字段并重算，删除对旧数据安全。`AsrAdapter.capabilities/kind` 是 ADR 明确的适配器契约，**不要**随本项删除。

## P5. 删除 39 个双语言死 key

### 问题

全量比对 `public/_locales/{en,zh_CN}/messages.json` 与 `src` / `e2e` / `wxt.config.ts` 的 key 使用后，有 39 个 key 无引用。已排除 4 个动态前缀（`sidebar.status.`、`settings.tabs.`、`settings.expert.domains.`、`settings.agent.reasoningOptions.`）、ASR 动态前缀（`asr.errors.*` / `asr.types.*` / `asr.presets.*` 等）、`home.sug*` 与 `__MSG_extName__` / `__MSG_extDesc__`。

**旧 UI / 命名空间残留（32 个）**

`browser.title/loading/error/noData/windows/tabs/active/windowLabel`、`token.title/input/output/total/noData`、`settings.provider.local/localLabel/save/cancel/edit`、`settings.provider.placeholder.name/endpoint/apiKey/model`、`settings.provider.wizard.validation.noModels`、`settings.agent.maxToolRounds`、`settings.skills.panelTitle/subscriptions/noSubscriptions`、`settings.floatingButton.resetSuccess`、`chat.input.requestingMic/transcribing`、`chat.message.copied`、`chat.onboarding.noProviderTitle`。

**通用 `common_*`（7 个）**

`common.delete/edit/add/loading/error/noData/enabled`。

注意：

- `settings.skills.noSubscriptions` 只是 `settings.skills.noSubscriptionsAndSkills` 的前缀，后者仍在用；删除时必须按完整 key 删除。
- `common.send` / `common.confirm` 仅被 `i18n.test.tsx` 使用，不列入本项。
- `ConversationSidebar.tsx:116` 仍有硬编码 `加载中...`，与 `common.loading` 重复；若团队想接线，应保留 `common.loading` 而不是删除。

### 提案

从两语言包成对删除上述 39 个 key；`common.loading` 与硬编码文案的去留单独确认（推荐接线或一起删除）。

### 验收

- 39 个 message name 在 `src`、`wxt.config.ts`、`public` 中无精确引用。
- `i18n.test.tsx` 通过（两侧 key 集合仍一致）。

### 风险

低。仅死文案；不触碰动态前缀与 `__MSG_*`。

## P6. 归档已过时的 voice-input-mode 任务文档

### 问题

以下 5 份实现任务文档 + task graph 共约 2599 行，描述的是已删除/已重写的 `SttClient`、`sttModel`、旧 `useVoiceInput` API 与设置页字段：

- `docs/dev/voice-input-mode-stt-client.md`（489 行，描述已删除的 `src/provider/stt-client.ts`）
- `docs/dev/voice-input-mode-use-voice-input-hook.md`（598 行，描述旧 `providers/sttModel` 入参）
- `docs/dev/voice-input-mode-message-input-mic.md`（608 行）
- `docs/dev/voice-input-mode-settings-stt-model.md`（431 行）
- `docs/dev/voice-input-mode-extend-provider-types.md`（217 行）
- `docs/design/voice-input-mode-task-graph.md`（258 行）

除历史 PR 评审外无入链；当前行为由 `src/asr/**`、`src/voice/**` 与新 ADR 承载。`docs/prd/voice-input-mode.md` 与 `docs/design/voice-input-mode.md` 可保留为产品/设计历史，但建议加“已实现，当前行为以代码与 ADR 为准”的状态行。

### 提案

删除上述 5 份 dev 任务文档与 task graph；在 PRD/design 顶部补状态说明，并链接 `docs/adr/2026-12-11-doubao-qwen-official-asr.md` / `docs/adr/2026-12-09-asr-provider-matrix.md`。若团队希望保留历史，可整体移入 `docs/archive/voice-input-mode/`，但不要继续放在 `docs/dev` 作为“开发文档”。

### 为什么不保留

它们不是当前契约，且反复引用已删除的类/字段，会误导新维护者；保留的成本是持续维护和阅读噪音。PRD/design 保留产品意图即可。

### 验收

- `rg "voice-input-mode-(stt-client|use-voice-input-hook|message-input-mic|settings-stt-model|extend-provider-types|task-graph)"` 无入链。
- 文档目录不再出现指向 `sttModel` / `SttClient` 的“当前实现”描述。

### 风险

低；若有人把任务文档当历史档案，可选择归档而非删除。

## P7. 收敛重复的 Provider 草稿/模型合并/默认模型回退

### 问题

- `ProviderWizard.createCustomDraft`（`:23-35`）与 `ProviderQuickSetup.customDraft`（`:40-52`）字段和默认值完全相同。
- `ProviderWizard.discoverModels` 手写 `nextModels[id] ??= createDiscoveredModel(id)`（`:138-144`），与 `presets.ts:249-260` 的 `mergeDiscoveredModels` 重复。
- `defaultModelId ?? Object.values(models)[0]?.id ?? ''` 在 `App.tsx:193,237,250`、`ProviderQuickSetup.tsx:80-84`、`connection-test.ts:137`、`ProviderWizard.tsx:164-167` 重复。
- `ProviderWizard.emptyModel`（`:52-54`）只是 `createDiscoveredModel('')` 的一行包装。

### 提案

1. 在 `src/provider/presets.ts` 导出 `createCustomProviderDraft()`，两个向导共用。
2. `ProviderWizard` 使用 `mergeDiscoveredModels(current.models ?? {}, ids)`。
3. 导出 `pickDefaultModelId(provider)`，替换 5 处回退逻辑。
4. 删除 `emptyModel` 包装，直接调用 `createDiscoveredModel('')`。

### 验收

- 两个向导保存结果结构不变。
- 模型发现与快速刷新共用同一合并函数。
- `npm run test:run` 通过。

### 风险

低。属于纯去重，行为应保持一致；`mergeDiscoveredModels` 会额外过滤空白 id，属于更严格的行为。

## P8. 抽取 ASR HTTP 公共工具并集中默认端点

### 问题

- 三份 `errorMessage`：`deepseek-file.ts:57-63`、`doubao-file.ts:60-66`、`qwen-file.ts:101-107`。
- 五处“超时 + 外部 signal”合并：三家 ASR 适配器、`transcription-client.ts:22-44`、`realtime/openai-client-secret.ts:88-95`。
- 六处 `(endpoint ?? DEFAULT).trim().replace(/\/+$/, '')`：三家适配器、`openai-webrtc.ts:25`、`openai-client-secret.ts:48`、`transcription-client.ts:76`。
- `mapHttpError` 在 Doubao/Qwen 中结构相同，DeepSeek 是其子集。
- DeepSeek/OpenAI 默认端点仍分散：`deepseek-file.ts:5` 与 `presets.ts:46`；`openai-client-secret.ts:8` 与 `presets.ts:36`。豆包/Qwen 已集中在 `src/shared/asr-defaults.ts`。

### 提案

1. 新建 `src/asr/adapters/http-common.ts`，导出 `normalizeBaseUrl`、`createRequestSignal`、`errorMessageOf`、`mapCommonHttpStatus`。保留各 provider 的错误类与特有文案。
2. 把 `DEEPSEEK_DEFAULT_ENDPOINT`、`OPENAI_DEFAULT_ENDPOINT`、`OPENAI_DEFAULT_TRANSCRIPTION_MODEL` 移入 `src/shared/asr-defaults.ts`（或各自的 `constants.ts`），adapter 与 preset 只引用常量。
3. 把 `AsrProviderType` 的“文件/流式”集合作为唯一形态映射，供 `asr-settings` 与设置页枚举复用，避免新增类型漏改三处。

### 验收

- 三个适配器的错误码与取消/超时语义保持不变，现有测试全绿。
- 预设与适配器不再各写一份相同端点。
- 新增 ASR 类型只需改枚举与映射两处。

### 风险

中。超时错误 reason 的区分（取消 vs 超时）必须保留；抽取时不要为了少代码把不同提供商的错误文案合并丢失。

## P10. 收窄 UI / 共享层的测试专用导出与死类型

### 问题

以下符号只有测试或同文件消费者：

- `checkPermissions`（`src/shared/permissions.ts:11-21`）：生产只用 `requestPermissions` / `getGrantedPermissions`；`permissions.test.ts` 是唯一调用方。
- `fetchSkillsFromGitHub`（`src/shared/github-skill-fetcher.ts:224-231`）：注释写“兼容旧调用方”，但生产 `SkillsSettingsSection.tsx:4,49` 已改用 `fetchSkillsFromGitHubDetailed`；仓库内无旧调用方。
- `WidgetMessage`（`src/shared/widget-protocol.ts:28`）：全仓只有定义行；实际使用 `CloseRequestMessage` / `StatusMessage`。
- `src/shared/db/index.ts`（1-3）：零代码引用；`database.ts` 与其它模块都直接走子路径。两份旧文档仍引用它。
- `ToolCallSDK` / `ToolCallSDKState`（`src/entrypoints/sidepanel/types.ts:16-34`）：全仓只有定义；`ToolBubble.tsx:131` 使用 `part: any`。
- `useAgent` 的 `error` state/返回值（`useAgent.ts:209,232,449,479`）：生产 UI 不读 `agent.error`；错误已经通过助手消息正文和 `console` 呈现，只有测试断言该字段。
- `AgentDeps` 返回但 `run()` 不解构的字段（`useAgent.ts:72-84`）：`ToolRegistry`、`Guardrail`、`ConversationManager`、`JsonRpcClient`、`skillStore`。
- `WidgetStatusMessage` 别名（`useEmbeddedStatusBridge.ts:6`）：仅同文件使用，可直接返回 `StatusMessage`。

### 提案

1. 删除 `checkPermissions` 及对应测试块。
2. 删除 `fetchSkillsFromGitHub` 包装；测试改为 `fetchSkillsFromGitHubDetailed(...).skills`，并删除 `SettingsPanel.test.tsx:71` 的 mock 键。
3. 删除 `WidgetMessage`、`src/shared/db/index.ts`、`ToolCallSDK` / `ToolCallSDKState`；同步修正两份指向 `shared/db/index` 的旧文档。
4. 删除 `useAgent` 的 `error` 状态与返回值，测试改为断言错误消息；删除 `AgentDeps` 的未消费字段。
5. `WidgetStatusMessage` 直接内联。

### 为什么不保留

兼容壳没有旧调用方；类型别名没有消费者；`useAgent.error` 没有 UI 展示路径，保留会让人误以为错误已经全局呈现。测试专用导出应尽量收窄，确需测试时通过行为断言或模块 mock 完成。

### 验收

- `rg "checkPermissions|fetchSkillsFromGitHub\b|WidgetMessage|ToolCallSDK|WidgetStatusMessage" src --glob '!**/__tests__/**'` 无结果。
- 技能获取、权限、widget 协议、Agent 错误路径测试通过。
- `src/shared/db/index.ts` 不再被文档引用。

### 风险

低。`loadReady` / `SkillStore` 等疑似“漏接线”的路径不在此项，见 P12。

## P11. 收拢重复的类型与设置常量

### 问题

- `AgentSettings` / `ExpertModeSettings` 在 `src/entrypoints/sidepanel/types.ts:63-73` 与 `src/shared/types/storage.ts:48-55,68-71` 各定义一份，字段相同；`useAgent.ts` 甚至同时从两边导入。
- `SettingsPanel` 的 tab 联合类型（`:87-97`）与渲染数组（`:239-250`）重复维护 9 个名称。
- `FloatingButtonSection` 的本地默认值（`:8-13`）与 `ConfigStore` 默认值（`config-store.ts:48-53`）完全相同。
- `UserPreferences.sidebarExpanded` / `reasoningAutoExpand`（`storage.ts:95,97`）只有默认值写入，没有生产读取；其余引用是测试 fixture。
- `TokenUsage`（`sidepanel/types.ts:87-90`）与 `AgentRunOutput.tokenUsage` 内联结构（`agent.ts:77`）重复。
- `ChatContext.isNotYetPersisted` 的 `msg.status === 'running'` 分支不可达（`UIMessage.status` 只有 streaming/complete/error），注释与实现不一致；这可能是隐藏 bug，建议先确认真实意图再删/改。

### 提案

1. sidepanel 删除本地 `AgentSettings` / `ExpertModeSettings`，统一从 `@/shared/types` 导入。
2. `SettingsPanel` 抽 `SETTINGS_TABS as const`，类型由数组派生。
3. `FloatingButtonSection` 复用 `ConfigStore.getDefaults()` 或共享默认常量。
4. 确认无计划后删除 `sidebarExpanded` / `reasoningAutoExpand`（持久化旧数据会保留多余字段，安全）。
5. `TokenUsage` 与 `AgentRunOutput.tokenUsage` 共用一个类型。
6. `isNotYetPersisted`：先把判断改为 `msg.toolCallDisplay?.status === 'running'` 或删除不可达分支，并修正注释；不要仅删分支而不确认历史合并行为。

### 验收

- 类型只有单一来源；设置面板 tab 不再两处维护。
- 设置页、历史装载、悬浮球测试通过。

### 风险

低-中。第 6 项可能改变历史消息合并行为，先确认再改；其余是纯类型/常量收敛。

## P12. 先调查“漏接线”，不要直接删

以下不是删除候选，但审计中发现生产路径可疑，建议单独立项：

- `SkillStore.loadReady` / `save` / `getContent`（`skill-store.ts:59-69,128-147`）无生产调用；而 `getEnabled` 只读 meta、`skill-tool.ts` 直接使用 `skill.prompt`。若技能 prompt 实际来自 IndexedDB，当前可能漏接线；先修 `getEnabled` 或补调用，再决定是否删除这些方法。
- `UIMessage.parts` + `MessageBubbleSDK` / `SDKToolBubble` 的 AI SDK parts 渲染路径（`types.ts:42-54`、`MessageBubble.tsx:59-101,267-420`、`ToolBubble.tsx:6-21,131-198`）生产无 parts 赋值，只有测试写入。它是有意的兼容层，不建议直接删；需产品确认是否还计划接入 AI SDK parts 消息。
- `AgentRunInput.skills` / `abortSignal`、`DataGrantRequest.purpose`（`agent.ts:30,63,64-65`）生产无赋值/无读取；可能是有意预留，确认后再删。
- `ProviderConfig.endpoint` / `providerId`（见 P9）仍有真实迁移读取，不能当纯死字段。

## 明确不建议删除（有意设计）

- `AsrAdapter.kind` / `capabilities`：ADR 明确用能力字段区分 browser/file/streaming 三种形态；即使当前 UI 用 `transcribeFile` 判定，也不应删除这个适配器契约。
- OpenAI Realtime 全链路：`client-factory` / `openai-realtime` / `realtime/openai-webrtc` / `background/asr-proxy` 目前无生产调用者，但 UI 明确标注“配置能力保留”，属于有意的未来能力；若产品确认放弃，可另开大范围删除提案。
- models.dev 全量目录、自定义 OpenAI 兼容端点、逐模型参数编辑：都是快速配置之外的有意高级能力。
- `endpoint` / `providerId`：确实是与 `api` / `sourceProviderId` 镜像的历史字段，但仍有真实迁移读取（`provider-catalog.ts:155-175`、`language-model.ts:40-44`、`provider-readiness.ts:30`）。应先完成所有旧数据迁移，再单独收拢。
- 桥接迁移字段（`legacyBridge`、`legacyMigrated`）：仍在 UI 提示与一次性迁移路径中使用，不能因桥接实现删除而删除。

## 建议顺序

1. P5（死 i18n）→ P2（Catalog 死 API）→ P1（Provider 只写字段）：纯删除，风险低。
2. P4（ASR 只写字段/barrel）：先跑 ASR 设置与迁移测试。
3. P3（VAD/planVoiceInput/checkHealth）：需产品确认“接入还是删除”；推荐删除并同步文档。
4. P6（过时任务文档）：docs-only，单独 PR。
5. P7（去重）→ P8（HTTP 工具/常量）：重构，放在行为测试稳定后。
6. P10（测试专用导出/死类型）→ P11（重复类型/常量）：小步、可分批。
7. P9（endpoint/providerId）与 P12（疑似漏接线）：先调查/迁移，不与纯删除混合。
