# 规格：Jev 标签页快速分类工具

**日期:** 2026-12-27
**状态:** Confirmed（经 wayfinder 决策票 #531 盘问确认）
**关联:** 寻路地图 #528、决策票 #531、Jev API 调研 #534、ADR `2026-10-23-jev-as-optional-decision-layer.md`、ADR `2026-12-27-jev-tab-classification.md`

## 1. 概述

### 1.1 问题陈述

用户打开大量标签页后，让聊天模型逐个调用 `tab_search` + `group_create` 整理分组既慢又不稳定。本规格引入一个由 Jev 分类模型驱动的只读分类工具：把当前标签页按用户定义的候选类别快速分类，先在「整理预览」卡片中复核，用户确认后再由运行宿主批量应用为标签组。

### 1.2 目标

- 有 Jev 配置时，通过一个 Agent 工具完成标签页分类，并渲染只读整理预览卡片。
- 没有 Jev 配置时，分类模块完全不启用：不注册工具，设置区显示未启用说明。
- 分类结果在用户确认前不产生任何浏览器变更；确认后一次性批量应用，不新增模型可调用的应用工具。
- 数据边界清晰：只发送 hostname + 标题到 Jev，且只在用户明确发起分类时发送。

### 1.3 非目标

- 书签分类（另行处理）。
- 本地规则/启发式分类降级；Jev 不可用时不做本地替代分类。
- 可编辑的整理预览（改组名、移动标签页归属）。
- 后台定时/自动分类。
- 独立的模块启用开关（仅由 Jev 配置门控）。
- 新的 Jev 端点或自建后端。
- 本规格不包含代码实现；实现另行开票。

## 2. 已定决策摘要

| 主题         | 决定                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| 交互入口     | `tab_classify` 只读工具产出分类方案 + 消息内「整理预览」卡片，确认后应用                                |
| 整理预览     | 独立卡片，只读（仅确认/取消），不可编辑；确认后由运行宿主批量应用                                       |
| 模式语义     | 完全沿用操作审批：只读模式拒绝应用；YOLO 跳过确认直接应用，仍渲染结果卡片                               |
| 启用门控     | `jevSettings.enabled && apiKey.trim()` 才注册工具；不设独立开关                                         |
| 设置区       | 新增独立「标签页分类」设置区；未启用时显示未启用说明与跳转 Jev 设置入口                                 |
| 候选类别     | 设置可编辑的候选类别（内置默认 + 可增删改名称/颜色）；工具可临时传入 `categories` 覆盖                  |
| 分类范围     | 默认最近聚焦窗口全部标签页；工具可选 `windowId` 或 `tabIds` 限定范围                                    |
| 数据发送     | 仅 hostname + 标题（不含 path/query/fragment）；仅设置页披露                                            |
| 请求粒度     | 每个标签页一次 Jev 请求，请求内放该标签页全部候选类别的 Noul 问题                                       |
| 类别判定     | 每类别一个 Noul 问题；取最高概率且 ≥ 0.8 的类别，否则未分类                                             |
| 失败处理     | 部分失败：失败标签页归入未分类并标注，仍渲染预览；全部失败/配置错误：结构化失败、无预览、零变更、不降级 |
| 应用规则     | 跳过 pinned 与已分组标签页；同名标签组已存在则复用加入，否则新建；应用前重新核验标签页                  |
| 模型可见范围 | 完整方案返回给模型（`resultSensitivity: sensitive`，远程 Provider 需数据授权，同 `tab_search`）         |
| 工具契约     | 工具名 `tab_classify`，归入 `tabGroups` 类别，`sideEffect: none`，`riskLevel: low`                      |
| 文档产出     | 新增 ADR + CONTEXT.md 新增「标签页分类」术语                                                            |

## 3. 功能需求

### F1 模块启用与门控

- 启用条件：`jevSettings.enabled === true` 且 `jevSettings.apiKey.trim().length > 0`。
- 不满足条件时：
  - 不注册 `tab_classify` 工具，模型不可见、不可调用；
  - 设置页「标签页分类」区显示未启用说明，并提供跳转到 Jev 设置入口的按钮；
  - 不发送任何 Jev 请求。
- 不提供独立的模块开关：满足 Jev 条件即启用标签页分类。
- 工具注册判定必须读取**当前** Jev 配置：设置切换后，下一次运行即生效，无需重开侧边栏或重新加载扩展（不得依赖启动时一次性缓存）。
- 设置区未启用时，候选类别编辑区隐藏或禁用，仅显示说明与跳转入口。

### F2 候选类别

- 新增配置键 `tabClassificationSettings`，结构：

```ts
interface TabClassificationCategory {
  name: string;
  color: TabGroupColor; // grey | blue | red | yellow | green | pink | purple | cyan | orange
}

interface TabClassificationSettings {
  candidateCategories: TabClassificationCategory[];
}
```

- 默认候选类别（每个带默认颜色）：

| 名称 | 颜色   |
| ---- | ------ |
| 工作 | blue   |
| 学习 | cyan   |
| 开发 | purple |
| 购物 | orange |
| 娱乐 | pink   |
| 社交 | green  |
| 新闻 | yellow |
| 其他 | grey   |

- 用户可在设置区增删改候选类别（名称 + 颜色）；校验规则：名称 trim 后非空、长度 ≤ 20 字符、不重复、至少保留 1 个、最多 30 个。
- 配置属于用户偏好（非密钥），纳入 data-transfer 备份/导入导出快照；需更新相关类型、快照与测试。
- 工具参数 `categories` 可临时覆盖候选类别（不影响设置存储）：
  - 非空字符串数组，trim、去重、最多 30 个；
  - 颜色优先匹配设置中同名类别的颜色，未匹配时按色板顺序循环分配；
  - 空数组或非法值返回参数错误。

### F3 `tab_classify` 工具

- 工具定义：

| 字段                   | 值                                   |
| ---------------------- | ------------------------------------ |
| `name`                 | `tab_classify`                       |
| `category`             | `tabGroups`                          |
| `riskLevel`            | `low`                                |
| `sideEffect`           | `none`                               |
| `confirmationRequired` | `false`                              |
| `siteScoped`           | `false`                              |
| `resultSensitivity`    | `sensitive`                          |
| `requireBackground`    | `true`（如需 RPC 读取标签页/标签组） |

- 参数：

| 参数         | 类型        | 说明                                             |
| ------------ | ----------- | ------------------------------------------------ |
| `windowId`   | `number?`   | 限定窗口；缺省使用最近聚焦窗口                   |
| `tabIds`     | `number[]?` | 限定标签页；与 `windowId` 同时提供时返回参数错误 |
| `categories` | `string[]?` | 临时覆盖候选类别                                 |

- 范围与预处理：
  - 默认取最近聚焦窗口的全部标签页；`tabIds` 提供时只取这些标签页（不存在的 ID 归入跳过并标注）。
  - 分类阶段**排除** pinned 标签页与已分组标签页（`groupId !== -1`）：它们不发送给 Jev，在方案中记为 `skipped: { pinned, grouped }`。
  - 排除后没有可分类标签页时：返回成功但无方案（不调用 Jev、不渲染可应用卡片），提示没有可分类的标签页。
- 输出结构（完整方案返回给模型并供卡片渲染）：

```ts
interface TabClassificationPlan {
  windowId: number;
  categories: string[];
  groups: Array<{
    category: string;
    color: TabGroupColor;
    tabIds: number[];
    tabs: Array<{ id: number; title: string; hostname: string }>;
  }>;
  unclassified: Array<{ id: number; title: string; hostname: string; reason: 'low-confidence' }>;
  failed: Array<{ id: number; title?: string; hostname?: string; reason: JevFailureReason }>;
  skipped: { pinned: number; grouped: number };
  sentFields: ['hostname', 'title'];
}
```

- 工具返回完整方案，`resultSensitivity: 'sensitive'`（含标签页标题与域名，与 `tab_search` 一致；远程 Provider 无数据授权时整条结果被 Guardrail 拒绝/需授权，本地 Provider 原样返回，YOLO 不拦截）。
- 分类方案与卡片数据随消息记录持久化（本地 IndexedDB），历史重载后卡片保持对应状态。
- 工具不产生任何浏览器变更。

### F4 Jev 请求与判定

- 数据发送边界：每个标签页只发送 hostname 与标题，不发送 path、query、fragment；只在用户明确发起分类（模型调用 `tab_classify`）时发送。
- 请求粒度：每个待分类标签页一次请求；请求内放该标签页全部候选类别的 Noul 问题（沿用 `JevApiClient` 现有 `type: 'noul'` 契约；state 包含该标签页的 hostname 与标题）。
- 并发与重试：
  - 并发请求数 4–8（建议 6）；
  - 单请求超时沿用 `JEV_REQUEST_TIMEOUT_MS`（5s）；
  - 429/529/5xx/网络错误最多退避重试 1 次（0.5–5s 退避）；402、配置错误、无效响应、取消不重试；
  - 支持整体取消（AbortSignal）。
- 类别判定：
  - 每个候选类别返回 0–1 的 `noul` 概率；取概率最高且 ≥ 0.8（`JEV_POSITIVE_THRESHOLD`）的类别；
  - 多个类别 ≥ 0.8 时取概率最高者；并列最高时按候选类别顺序取第一个；
  - 没有类别达到 0.8 时归入 `unclassified`（`reason: 'low-confidence'`）。
- 失败处理：
  - 单个标签页请求失败：该标签页归入 `failed` 并记录失败原因；其余成功结果继续形成方案并渲染预览（失败项在卡片中标注，不参与应用）；
  - 全部标签页失败、缺少配置（无 key / Jev 关闭）、或参数错误：返回结构化失败，不渲染可应用预览，零浏览器变更，不降级到本地规则；
  - 失败不自动重试整个批次（仅上述单请求有限重试）。
- `JevApiClient` 扩展：
  - 支持任意 questions 定义的通用分类方法（state + 任意 Noul 问题集合 → 概率表），并保留现有固定工具类别路由的请求与解析行为不变；
  - 无效响应校验沿用现有严格校验（模型名、问题集合完整性、概率范围）。

### F5 整理预览卡片

- 新增消息内卡片（形态参照 `PlanCard`）：只读展示分类方案，不执行工具、不授予权限。
- 展示内容：
  - 每个分组的类别名、颜色、标签页列表（标题 + hostname）；
  - 未分类标签页（低置信度）；
  - 失败标签页及原因；
  - 跳过数量（pinned / 已分组）。
- 不展示数据发送披露（仅在设置页披露）。
- 操作按钮：
  - 「应用」：触发运行宿主批量应用（见 F6）；
  - 「取消」：状态变为已取消，零变更，不可再次应用。
- 卡片状态：`proposed`（待确认）→ `applied`（已应用）/ `partially-applied`（部分应用）/ `dismissed`（已取消）；应用结果（每项成功/跳过/失败）随状态持久化并在卡片展示。
- 只读模式：卡片仍可展示，但「应用」禁用并说明只读模式禁止变更。
- YOLO 模式：不等待确认，工具调用即由运行宿主直接应用，卡片直接渲染为已应用（或部分应用）结果。
- 历史重载：卡片按持久化状态只读展示，不重复提供可执行按钮（已应用/已取消均不可再操作）。

### F6 应用执行（运行宿主批量执行）

- 用户确认（或 YOLO 直接通过）后，由运行宿主/后台执行批量分组；**不新增**暴露给模型的应用工具，模型无法绕过整理预览直接应用分类结果。
- 审批语义与 `group_create` 一致（`medium`/`write`）：
  - 只读模式：拒绝应用并返回原因；
  - YOLO 模式：跳过确认直接应用；
  - 普通模式：卡片上的确认即用户确认，不再弹二次确认弹窗；
  - 应用动作不属于模型工具调用，不参与计划批准/计划漂移判定。
- 应用前重新核验（不依赖分类时的快照）：
  - 重新读取每个标签页：仍存在、未 pinned、未分组才应用；否则跳过并记录原因；
  - 目标窗口仍存在。
- 分组规则（对每个非空分组）：
  - 目标窗口内已存在同名标签组（标题完全匹配）→ 复用该组，将标签页加入（`tabs.group({ tabIds, groupId })`），不修改该组标题与颜色；
  - 否则新建组（`tabs.group({ tabIds, createProperties: { windowId } })`）并设置标题=类别名、颜色=类别颜色（`tabGroups.update`）；
  - 未分类与失败标签页不移动。
- 执行结果逐组记录：成功、跳过（含原因）、失败；部分组失败不回滚已成功的组，卡片状态记为部分应用并展示明细；不自动重试。
- 复用现有 tabGroups RPC 通道（`tabs.group`、`tabGroups.update`、`tabGroups.query`）。

### F7 设置区

- 新增独立设置区「标签页分类」并加入设置导航。
- 未启用（Jev 未启用或无 API key）：显示未启用说明 + 跳转 Jev 设置的入口；隐藏/禁用候选类别编辑。
- 已启用：
  - 候选类别编辑（名称、颜色、增删改，带校验提示与保存状态）；
  - 数据披露文案：分类时会把标签页的域名与标题发送给 Jev，且只在用户发起分类时发送；
  - 当前启用状态说明（由 Jev 配置决定）。
- 新增 UI 文案必须同时更新 `public/_locales/en/messages.json` 与 `public/_locales/zh_CN/messages.json`，保持 key 集合一致。
- 新增配置键需接入 ConfigStore 类型与默认值，并纳入 data-transfer 快照（见 F2）。

### F8 工具路由

- `tab_classify` 归入 `tabGroups` 类别；`TOOL_CATEGORY_DESCRIPTIONS` 与 22 个工具类别不变。
- 本地关键词 `tabGroups` 增加「分类」，使本地关键词路由可命中。
- Jev 工具路由的问题定义（固定 22 类别）不变。

### F9 文档与术语

- 新增 ADR：`docs/adr/2026-12-27-jev-tab-classification.md`。
- `CONTEXT.md` 新增术语「标签页分类」，沿用已有「候选类别」「整理预览」「Jev 决策」「操作审批」「计划批准」。

## 4. 验收标准

1. 未配置 Jev（关闭或无 key）：`tab_classify` 不注册；设置区显示未启用说明与跳转入口；不发出 Jev 请求。
2. 配置 Jev 后：`tab_classify` 可用，默认分类最近聚焦窗口；`windowId`/`tabIds` 限定范围生效；两者同传返回参数错误。
3. 分类阶段排除 pinned 与已分组标签页并计入 `skipped`；不发送给 Jev。
4. 发给 Jev 的每个请求只含 hostname + 标题（不含 path/query/fragment）；每标签页一次请求；候选类别为设置值或 `categories` 临时覆盖值。
5. 概率判定：取最高且 ≥ 0.8；无达标归入未分类；并列按候选类别顺序。
6. 部分失败时仍渲染预览并标注失败项；全部失败/配置错误时结构化失败、无预览、零变更、不降级。
7. 整理预览卡片只读，仅确认/取消；确认后由运行宿主批量应用：跳过 pinned/已分组（应用前重新核验）、复用同名组、否则新建并设置标题/颜色；模型无法调用应用工具绕过预览。
8. 只读模式拒绝应用；YOLO 模式直接应用并渲染结果卡片；普通模式卡片确认即应用。
9. 完整方案返回给模型且 `resultSensitivity: 'sensitive'`；远程 Provider 无数据授权时按现有 Guardrail 语义处理。
10. 设置区候选类别可增删改并校验；数据披露文案仅出现在设置区；中英文 key 集合一致。
11. 卡片状态与结果随消息持久化，历史重载只读展示。
12. 新增单测覆盖：Jev 通用分类请求/解析、判定阈值与并列、并发/重试/部分失败、工具门控与注册、参数校验、设置区、卡片状态、应用核验与分组复用、工具路由关键词、i18n key 一致性、data-transfer 快照。

## 5. 风险与未决

- Jev API 准确率与延迟未用真实 key 实测；阈值 0.8 沿用现有常量，模型版本变化后需重评（见调研 #534）。
- 运行宿主批量应用是新增通道，需与现有只读模式、YOLO、消息持久化、UI 控制权/重连语义对齐。
- `JevApiClient` 通用化需保证现有工具路由回归不破坏。
- 分类方案含标签页标题/域名，持久化在消息记录中，与现有 `tab_search` 结果同级别敏感度。
