# F1–F11 代码现状审计（2026-12-12）

> 事实基线，服务于寻路地图 [#352](https://github.com/devcxl/browser-agent/issues/352) 的决策工单。
> 审计分支：master（测绘时点）；竞品调研与决策见 PR #350。
> 结论：安全与执行能力的地基**部分存在**（审批、数据外发、按需发现、运行上下文、预算/熔断），但缺三块共享基础设施：**工具变更元数据**、**统一来源元数据**、**run 状态/事件出口**。

## 0. 总览

| 共享基础设施                   | 必要性                                                   | 现状                                                                                                                            |
| ------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `mutating` / `readOnly` 元数据 | F2 唯一可靠判据（`riskLevel` 会把只读页面工具判成 high） | 缺失，`src/shared/types/tool.ts:86-113`                                                                                         |
| `ToolResult.source`            | F3 包裹锚点、F7 逐标签来源、F11 引用卡片共用             | 缺失，`src/shared/types/tool.ts:51-62`；页面 URL 只塞在 markdown frontmatter                                                    |
| 站点解析（tabId → URL/origin） | F1 策略、F5 计划站点、F10 目标                           | 半成品：`resolveContentTabId` 只做 active-tab 回退（`src/background/index.ts:58-67`）                                           |
| run 事件与状态                 | F6 接管、F10 步数/耗时、F5 计划阶段                      | `AgentRunCallbacks` 只有 stream/reasoning/toolCall/dataGrant（`src/shared/types/agent.ts:35-41`）                               |
| 轻量持久层                     | F10 摘要                                                 | DB v4 已删 `toolCallLogs`（`src/shared/db/schema.ts:59-66`），`messages` 存全文不可复用                                         |
| 统一策略上下文                 | F1/F2/F4 都要进 Guardrail                                | `GuardrailContext` 仅 6 字段（`src/shared/types/guardrail.ts:7-20`），且 `check` 丢弃 params（`src/guardrail/guardrail.ts:17`） |

## F1 站点策略与敏感站点保护

**已有**

- 唯一审批入口：`src/agent/tool-approval.ts:30-72`，先 `guardrail.check`，再按 `requiresUserConfirmation` 请求确认。
- 后台第二道闸门与审批票据：`src/background/rpc-policy.ts:205-271`；票据绑定风险级 + `targetIds` + 60s TTL（`:149-155`），**无 origin 维度**。
- 站点维度的唯一实现是 WebMCP origin allowlist：`src/shared/webmcp-settings.ts:44-51`、`src/tools/webmcp/webmcp-tools.ts:85-95`、`DataSettingsSection.tsx:222-287`。
- `StorageSchema` 无站点策略 key（`src/shared/types/storage.ts:23-46`）。

**缺口**

- 缺 `sitePolicy` 类型、存储 key、归一化与撤销 UI。
- 缺「工具参数 → 目标 tab → URL/origin」解析链路；`browserContext.activeTab.url` 只在运行起点采集一次（`src/shared/browser-context.ts:44-56`）。
- `ConfirmRequest` 无站点字段（`src/entrypoints/sidepanel/types.ts:75-85`）。
- Guardrail 只看工具属性，不看调用目标（`src/guardrail/guardrail.ts:17` 丢弃 `_params`）。

**约束**

- ADR `2026-12-09-unified-runtime-policy.md` 已确立「操作审批 / 数据外发 / 连接类型」三概念；站点策略只能是**第四维**，不得折叠进 `isLocal` 或数据授权。
- WebMCP 站点授权语义独立（ADR `2026-12-09-webmcp-readonly-integration.md`），UI 可并列但记录分开。
- 后台票据按 `targetIds` 校验；若站点策略要覆盖页面工具，需扩展票据或由 sidepanel 独占执行点。

**建议切片**

1. `GuardrailContext` 增 `targetUrl?: string`，由 `ToolExecutor` 从 `tabId`/bound tab 解析后注入。
2. `sitePolicy` 存 `ConfigStore`，敏感域名默认 `ask`；`Guardrail.check` 用 params 做 fail closed。
3. `ConfirmRequest` + `ConfirmDialog` 增站点行与「本次/始终/阻止」，撤销入口并入 `DataSettingsSection`。

## F2 只读/安全模式

**已有**

- 工具集合过滤点唯一：`ToolSelector.getBaseTools()`（`src/agent/tool-selection.ts:120-127`）。
- 执行闸门：`ToolExecutor.executeTool` 的 `guardrail.check`（`src/agent/tool-executor.ts:60-65`）。
- 「不扩大权限」范例：`tool_request_categories`（`src/agent/tool-loop-adapter.ts:140-161`，`tool-selection.ts:133-198`）。

**缺口**

- `ToolDefinition` 无 `mutating`/`readOnly`（`src/shared/types/tool.ts:86-113`）；全仓无 `mutating`。
- `AgentConfig` / `UserPreferences` 无 `readOnlyMode`（`src/shared/types/agent.ts:9-20`、`storage.ts:102-111`）。
- 设置页无开关（`AgentSettingsSection.tsx:51-103`）；输入框无徽标；system prompt 无只读注入点（`src/agent/system-message.ts:18-42`）。

**约束**

- 不能用 `riskLevel` 判只读：`page_read_content` / `page_read_markdown` 是 `high`（`page-get-content.ts:16`、`page-get-markdown.ts:17`）。
- 只读必须高于 Expert Mode；`getBaseTools` 的 expert 过滤在权限过滤之前（`tool-selection.ts:124`）。
- 只读 ≠ 数据外发授权；`filterResultForRemote` / `evaluateDataEgress` 不受影响。

**建议切片**

1. `ToolDefinition.mutating` 必填，全量补标；写类工具与 `page_click` 为 true。
2. `getBaseTools()` + Guardrail 双保险；`GuardrailContext` 增 `readOnlyMode`。
3. `UserPreferences.readOnlyMode` + 输入框徽标 + system prompt 一句。

## F3 不可信内容隔离与注入防护

**已有**

- 静态安全边界：`src/agent/system-message.ts:11-15`，测试断言存在（`tool-loop-adapter.test.ts:1829-1830`）。
- 结果进入上下文唯一收口：`ToolExecutor.executeTool` → `filterResultForRemote` + `truncateToolResult`（`tool-executor.ts:72-88`）。
- 截断仅长度（`src/agent/tool-result-utils.ts:4-25`）。
- WebMCP 已声明描述不可信（`webmcp-tools.ts:103-108,131-141`）；`chat-agent` 拒绝带 `sender.tab` 的发送方（`src/background/index.ts:227-234`）。

**缺口**

- 无 `wrapUntrusted`；无可疑内容启发式与 UI 提示；无 prompt-injection 回归集。

**约束**

- 只做本地启发式，不接远程分类器（决策 §9.1）。
- 包裹必须在 `truncateToolResult` 之后、`persistStepMessages` 之前作用于「喂模型」的副本；落库保持原 JSON，否则历史回放与 `data-egress` 解析会被污染。

**建议切片**

1. `ToolResult.source?: {url,title,tabId?,fetchedAt}`（与 F11 共用），包裹只作用于模型上下文副本。
2. `scanSuspicious(text)` + `ToolBubble` 提示。
3. 新增 `src/agent/__tests__/prompt-injection.test.ts`。

## F4 外发预览与来源标记

**已有**

- `evaluateDataEgress`（`src/shared/policy.ts:71-94`）与 `filterCriticalFields`（`:100-111`）。
- 发送时执行点：`ToolLoopAdapter.ensureDataEgressAllowed`（`tool-loop-adapter.ts:403-449`），授权按 `(conversationId, providerId)` 存在 `Conversation.sensitiveDataGrants`（`conversation.ts:60-61`）。
- 弹窗 `DataGrantDialog.tsx:46-59` 只显示 provider / sensitivity / reason。
- 撤销入口：`DataSettingsSection.tsx:86-109`。

**缺口**

- 无 `EgressPreview`；`DataGrantRequest` 无字段/来源工具/目标 URL/剥离信息（`src/shared/types/agent.ts:25-31`）。
- 无「仅本次 / 本会话」语义（目前无「本次」概念）。

**约束**

- ADR 已否决字段级勾选授权；预览必须复用同一策略函数，避免预览与实际发送漂移。
- critical 永不出站，预览不能提供覆盖入口。

**建议切片**

1. 纯函数 `buildEgressPreview(tool, result, context)`，只读复用 `evaluateDataEgress` + `sensitivityMap`。
2. `DataGrantRequest.preview` + `DataGrantDialog` 渲染类别清单。
3. 只提供「仅本次 / 本会话」两档，不做字段勾选。

## F5 计划预览（Plan-first）

**已有**

- 逐工具确认链路完整（`tool-approval.ts:16-74`），`preflight` 装配受影响对象（`:55-64`）。
- 常驻元工具先例：`tool_request_categories`（`tool-loop-adapter.ts:140-161`）。
- 停止原因可回注：`formatInterruptionMessage`（`circuit-breaker.ts:105-107`）。

**缺口**

- 无 `task_propose_plan`、无计划 schema、无计划卡 UI、无批准后写入 system context 的通道。
- `run()` 直接 `agent.stream()`（`tool-loop-adapter.ts:222-235`），无运行前 pre-flight 钩子。
- `AgentStatus` 无 planning 态（`src/entrypoints/sidepanel/types.ts:4`）。

**约束**

- 计划批准不等于操作审批；不得扩大 `getBaseTools()` 上限（ADR unified-runtime-policy §1）。
- 计划来自模型，属不可信内容，需走 F3 包裹。
- 浮动面板是 iframe 内 sidepanel，新增弹层须同时适配侧栏与内嵌（ADR `2026-07-19-floating-entry-iframe.md`）。

**建议切片**

1. 元工具 + 打印为 assistant 消息，不做强制与可编辑。
2. `run()` 入口按「预计多步 / 含 mutating」插入一次计划请求（可先用「首个 mutating 工具前拦截」）。
3. 批准只记录到会话/本轮 context，不写授权、不跳审批。

## F6 接管请求（Handover）

**已有**

- `AbortController`（`tool-loop-adapter.ts:165-169`、`useAgent.ts:458-465`）。
- 通知工具 `notification_create`（`src/tools/misc/misc-tools.ts:58-87`）。
- 暂停/恢复雏形：`setStatus('waitingConfirmation')` + `confirmResolveRef` Promise（`useAgent.ts:296-332`）。

**缺口**

- 无 `task_request_handover` 与 reason 枚举；`AgentStatus` 无 `handover`。
- 无超时/恢复策略；system prompt 无「不要索取密码/验证码」。

**约束**

- 接管发生在页面，不得把密码/验证码带回聊天；后续 mutating 仍过 Guardrail。
- content script 只注入顶层 frame（`src/content/index.ts:10-12`），跨域登录 iframe 检测做不到，只能给通用提示。

**建议切片**

1. 元工具 `task_request_handover`（不执行浏览器动作），返回结构化 reason + instructions。
2. `AgentStatus` 增 `handover`，复用 `confirmResolveRef` 的 Promise 模式。
3. 可选：`notification_create` 提示。

## F7 多标签上下文包

**已有**

- 运行起点快照含当前窗口全部 tab 的 `id/title/url/active/pinned/groupId`（`src/shared/browser-context.ts:5-56`）。
- 单标签读工具齐备（`src/tools/page/index.ts:16-24`）。
- `tabId` 注入：`ToolExecutor.applyBoundTab`（`tool-executor.ts:91-102`）。
- 截断与敏感级：`tool-result-utils.ts`、`tool-executor.ts:87-88`。

**缺口**

- 无 `page_read_many` / `tabs_read_context`。
- **接线缺陷**：`page_click` 与 `page_take_screenshot` 的 schema 没有 `tabId`（`page-simulate-click.ts:9-25`、`page-get-screenshot.ts:6-27`），会落到 active tab / 当前窗口活动页，ADR 的绑定语义对二者未生效。
- 无 `@tab` 选择 UI；无多标签一次性 preflight。

**约束**

- 显式 `tabIds` 优先，未传时用 bound tab，不实时跟随活动 tab（ADR `2026-12-09-tool-discovery-and-run-context.md`）。
- 一次读取 N 页会放大敏感数据量，必须单次 preflight 列全部目标并统一 `sensitive`。
- `truncateToolResult` 是单结果 8000 字符上限，多标签需要总预算，否则 5×8000 顶穿。

**建议切片**

1. 先修 `page_click` / `page_take_screenshot` 的 `tabId` 参数。
2. `page_read_many`：`tabIds[] ≤ 5` + `mode`，总长预算裁剪，单次 preflight。
3. `@` 选择 UI 后置，先靠模型显式传 `tabIds`。

## F8 元素快照与 ref 点击

**已有**

- `page_click` 支持 CSS/XPath/文本（`page-simulate-click.ts:9-25`），内容脚本用合成鼠标事件（`src/content/simulate-click.ts:1-48`）。
- 内容脚本 RPC 分发：`src/content/index.ts:33-77`；端口桥 `src/background/content-bridge.ts:17-73`（10s 超时）。

**缺口**

- 无 `page_snapshot`、无 `ref` 参数与失效语义。
- 点击前无 `disabled`/`visibility`/`pointer-events`/`elementFromPoint` 遮挡检查。
- `page_click` 无 `preflight`；`snapshots` store 已在 DB v4 删除（`schema.ts:59-66`）。
- 只注入顶层 frame，Shadow DOM / 跨域 iframe 无覆盖。

**约束**

- 不引入 `debugger`；ref 表放 content script 内存，随导航失效，不进 IndexedDB。

**建议切片**

1. `page_snapshot` 返回 `{ref, role, name, tag, bbox, disabled, visible}`，上限 200 条。
2. `page_click` 增 `ref` + 可见/可用/遮挡检查 + `ref_stale` 错误码。
3. 补 `page_click` 的 `preflight`。

## F9 Agent 专属工作区

**已有**

- 分组工具齐全（`src/tools/tabgroups/tabgroups-tools.ts:11-165`）。
- 后台策略已登记 `tabs.group` / `tabGroups.update`（`rpc-policy.ts:31-32,43`）。
- 运行起点快照含 `tabGroups`（`browser-context.ts:46-56`）。

**缺口**

- `tab_open` 无 `groupId`；`tabs.create` 不支持 groupId，需 create→group 两步（`tabgroups-tools.ts:40-42`）。
- 无 run 级 `workspaceGroupId`；无结束清理策略；无工作区开关。

**约束**

- 工作区只管理「agent 新建/接管的 tab」，不得改变 bound tab 语义，不得自动移动用户已有 tab。
- Firefox 有 `tabs.group` 运行时守卫（`firefox-adapter.ts:67-78`）；关闭 agent 新建 tab 属高危批量动作，走 `tab_close` 语义。

**建议切片**

1. run 内记录 `workspaceGroupId`；`tab_open` 增可选 `groupId`。
2. 结束策略默认「保留」，另两档需显式选择。
3. UI 用现有分组色/徽标标注来源。

## F10 轻量运行记录

**已有**

- 预算/熔断：`CircuitBreaker`（`circuit-breaker.ts:16-21,33-37`）、`createStopConditions`（`tool-loop-stop-conditions.ts:24-79`）。
- 单次运行调用聚合：`ToolCallRecord[]` 与 `onToolCall`（`tool-loop-adapter.ts:226-234`）。
- 落库 `persistStepMessages`（`step-persistence.ts:80-119`）；token 用量（`tool-loop-adapter.ts:256-295`）。
- 展示层三档详细度已落地（PR #351）。

**缺口（数据采集未开始）**

- **耗时拿不到**：`onToolCall` 在 `onStepFinish` 内触发，只有结束时刻，无 start。
- **风险级/确认状态是假的**：`recordStepToolCalls` 硬编码 `riskLevel: 'low'`、`confirmed: true`（`step-persistence.ts:62-70`）。
- **无步数/失败出口**：`AgentRunOutput` 只有 `finalMessage/toolCalls/tokenUsage`（`agent.ts:74-78`）；`CircuitBreaker.failureStreak` 不暴露。
- **无存储位**：DB v4 删了 `toolCallLogs`；`Conversation`/`UIMessage` 无 run summary 字段。

**约束（关键）**

- 不能复用 messages 当摘要：tool 行存 `JSON.stringify(result)` 全文，assistant 行存原始参数（`step-persistence.ts:91-115`），与「不保存正文/参数原文」冲突。
- PRD §2.4 禁止事件溯源/完整操作日志 → F10 只能是轻量摘要，需 PRD 修订或 ADR 引用。
- 敏感结果只存级别 + 长度/哈希；`StoredMessage.sensitivity` 是唯一可复用字段。

**建议切片**

1. `ToolExecutor` 执行前后打点（`onToolStart/onToolFinish` 或 `ToolCallRecord` 增 `startedAt/durationMs/riskLevel/confirmed`），先修硬编码。
2. `AgentRunOutput.runSummary: {steps, toolCalls, failures, durationMs, stops}`。
3. 持久化时新增 `runSummaries` store（DB_VERSION 5），白名单字段，不带 params/正文。

## F11 来源引用卡片

**已有**

- `page_read_markdown` 正文带 YAML frontmatter（含 title/url，`src/content/markdown-converter.ts:83-90,181-195`）。
- `page_read_metadata` 返回 title/url/description/ogImage。
- tab 结果保留 url/title（`src/tools/tab-sanitize.ts:10-18`）。
- 消息渲染支持 markdown 链接与 URL 白名单（`MessageBubble.tsx:21-38`）。

**缺口**

- `ToolResult` 无 `source`；`page_read_content` 返回无 URL（`src/content/types.ts:1-7`）。
- `StoredMessage` / `DbMessage` 无引用映射；system prompt 无引用格式；无引用 chip 与跳转。
- 模型可能编造 `[n]`，渲染前必须校验来源集合。

**约束**

- URL 低敏但标题可能敏感，引用不能绕过 `sensitivityMap` / `filterCriticalFields`。
- 内嵌 iframe 面板点击「切到来源 tab」需走扩展 RPC；跨窗口/分组定位受 Firefox 权限差异影响。

**建议切片**

1. `ToolResult.source` 由页面工具填充（与 F3/F7 共用）。
2. run 收尾按本轮 toolCalls 生成 `citations` 映射。
3. system prompt 引用规则 + 校验后的 chip 渲染。

## 跨浏览器风险

| 点                          | 证据                                                                                                                                                               | 影响                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| 权限差异                    | Chrome：`tabGroups`/`windows`/`dnr` + optional `debugger`/`clipboard`；Firefox：有 `tabGroups`，无 `windows`/`dnr`/`debugger`/`clipboard`（`wxt.config.ts:14-40`） | F8 不能退回 debugger；F4/F11 的剪贴板/导出需降级 |
| `tabs.group` 守卫           | Firefox 运行时判空（`firefox-adapter.ts:67-78`）                                                                                                                   | F9/F10                                           |
| `sidePanel` 仅 Chrome       | `capability-detector.ts:40`；Firefox 用 action 开新 tab（`background.ts:7-9`）                                                                                     | 新 UI 必须适配侧栏 + iframe 内嵌                 |
| content script 仅顶层 frame | `src/content/index.ts:10-12`                                                                                                                                       | F8 / F6 iframe 检测                              |
| Firefox 数据采集声明        | `wxt.config.ts:95-110` 含 websiteContent/browsingActivity                                                                                                          | F1/F10 新增数据需评估是否扩大声明                |

## 测试基础

- 策略/审批：`src/guardrail/__tests__/guardrail.test.ts`、`src/shared/__tests__/policy.test.ts`、`src/agent/__tests__/data-egress.test.ts`、`src/background/__tests__/rpc-policy.test.ts`。
- 工具循环/预算：`src/agent/__tests__/tool-loop-adapter.test.ts`、`circuit-breaker.test.ts`、`tool-selection.test.ts`。
- 页面：`src/content/__tests__/*`、`src/tools/page/__tests__/*`。
- Mock：`src/entrypoints/sidepanel/__tests__/test-utils.ts`、`src/content/floating-widget/__tests__/helpers/widget-harness.ts`、`src/test/i18n-mock.ts`、`e2e/helpers/mock-llm.ts`。
- 缺口：无 prompt-injection 回归集、无 site-policy / run-summary / ref 失效用例。

## 对决策工单的直接输入

- #353 站点策略：从 `GuardrailContext.targetUrl` 与 `sitePolicy` 两层入手，先解决解析链路，再谈三态与敏感清单。
- #354 只读模式：先定义 `mutating` 元数据并全量补标；`page_click`、`tab_open`、写类工具是第一批争议项。
- #355 注入防护：`wrapUntrusted` 只作用于模型上下文副本，落库保持原 JSON；回归集从「页面文本诱导 `tab_close`」开始。
- #356 外发预览：先做类别级预览，复用 `evaluateDataEgress`；不要引入字段级勾选。
- #357 计划批准：先补 `AgentStatus.planning` 与 run 前钩子；计划卡需同时适配侧栏与 iframe。
