# 简化审计（2026-12-11）

状态：候选清单，未实施。
基线：`6d3ed51`（豆包/Qwen 官方 ASR 直连合并后）。
方法：并行扫描 ASR/语音、Provider/LLM、设置 UI 与共享层；对每个强候选用 `rg` 复核生产消费者、测试消费者与动态引用。本文只记录有证据的候选，不把“代码看起来复杂”当作理由。

## 结论速览

| ID  | 动作                                                 | 生产消费者证据           | 预计净删除               | 优先级       |
| --- | ---------------------------------------------------- | ------------------------ | ------------------------ | ------------ |
| P1  | 删除 `ProviderConfig` 的只写字段                     | 无读取点（仅写入/测试）  | ~30 行 + 类型            | 高           |
| P2  | 删除 `ProviderCatalog` 的三个死 API                  | 仅测试                   | ~70 行（含测试）         | 高           |
| P3  | 删除未接线的 VAD / `planVoiceInput` / `checkHealth`  | 仅测试/文档              | ~400 行（含测试）        | 高（需确认） |
| P4  | 清理 ASR 只写字段与冗余 barrel 导出                  | 仅写入/仅测试/无外部导入 | ~80 行                   | 中高         |
| P5  | 删除 10 个双语言死 key                               | `rg` 零引用              | 20 个 key                | 高           |
| P6  | 归档 5 份 voice-input-mode 任务文档 + task graph     | 无入链，描述已删代码     | ~2600 行                 | 高           |
| P7  | 收敛重复的自定义 Provider 草稿/模型合并/默认模型回退 | 多处重复实现             | ~50 行                   | 中           |
| P8  | 抽取 ASR HTTP 公共工具并集中默认端点                 | 5 处同构实现             | 净收益有限，主要是降漂移 | 中           |
| P9  | 收拢 `endpoint` / `providerId` 历史镜像字段          | 有真实兼容读取           | 需迁移，非纯删除         | 低（暂缓）   |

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

## P5. 删除 10 个双语言死 key

### 问题

以下 key 在 `src`、`e2e` 的 `t('...')` 字面量、动态拼接和测试中均无引用：

`settings.provider.cancel`、`settings.provider.edit`、`settings.provider.local`、`settings.provider.localLabel`、`settings.provider.placeholder.apiKey`、`settings.provider.placeholder.endpoint`、`settings.provider.placeholder.model`、`settings.provider.placeholder.name`、`settings.provider.save`、`settings.provider.wizard.validation.noModels`。

`noModels` 已被 `ProviderWizard.tsx:160` 的 `validation.modelInvalid` 取代；其余是旧 SettingsPanel 表单的遗留文案。

### 提案

从 `public/_locales/en/messages.json` 与 `zh_CN/messages.json` 成对删除。

### 验收

- `rg` 这 10 个 message name 无结果。
- `src/entrypoints/sidepanel/__tests__/i18n.test.tsx` 通过（两侧 key 集合仍一致）。

### 风险

低。只是死文案，不影响运行时。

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
6. P9（endpoint/providerId）：等迁移覆盖面确认后再做，不与本轮混合。
