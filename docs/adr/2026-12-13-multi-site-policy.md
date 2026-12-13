# 多站点策略：多目标工具的站点判定与确认合并

**状态：已接受（2026-12-13）。**

关联：寻路地图 #352、F7 毕业决策 #396、本切片 #399（多标签读取）与 #400（@tab 显式上下文）；相关 ADR `2026-12-12-site-policy.md`、`2026-12-12-plan-approval.md`、`2026-12-12-untrusted-tool-results.md`、`2026-12-12-tool-side-effects-and-read-only.md`。

## 背景

站点策略、确认与计划授权此前都建立在「一次工具调用只有一个目标站点」的假设上：`GuardrailContext.site` 是单个 `SiteContext`，审批请求只携带 `site` / `siteKey`。`page_read_many` 一次读取 1–5 个标签页，可能横跨多个注册域，因此需要把站点判定扩展为多目标，同时保证既有单站点语义与票据绑定不回退。

## 决策

### 1. 多目标判定

- `GuardrailContext` 新增可选 `sites: Array<SiteContext | undefined>`；存在时优先于 `site`，单站点工具继续只使用 `site`。
- 每个目标独立走 `evaluateSitePolicy`，再合并：**block > ask > allow**。
  - 任一目标 `block` → 整体拒绝，拒绝原因指向第一个被阻止的站点。
  - 任一目标 `ask` → 合并为一次站点确认，审批请求展示全部目标站点。
  - 全部 `allow` → 站点层放行；风险级确认、只读模式、Expert 与数据外发规则不变。
- 一个站点的 `allow` 绝不能覆盖另一个站点的 `ask` 或 `block`。
- 目标列表为空、目标无法解析（缺 tabId/URL、URL 非法）时，该目标 fail closed 为 `ask`，并保留 `key: null`（不提供「始终允许」）。
- `GuardrailCheck.sitePolicies` 携带逐站点判定；`sitePolicy` 保留合并结果，供审批层判断是否需要站点确认。

### 2. 计划覆盖

- `planCoversAllSites` 要求计划列出**全部**目标站点；只覆盖部分站点时不产生任何 run 级站点授权。
- 计划内 `write` / `destructive` 多目标动作触发漂移时，必须由计划覆盖全部站点，否则结构化拒绝（`planDrift.type = 'site'`），值取第一个未覆盖站点。
- 敏感目标仍每次 `ask`；用户显式 `block` 优先于计划。

### 3. 审批与票据

- `ToolApprovalRequest` 新增可选 `sites: ToolApprovalSite[]`；存在时不再提供单站点 `site` / `siteKey`，避免把多站点伪装成单站点票据。
- `sites` 只包含本次 **per-site verdict 为 `ask`** 的目标（含敏感或无法解析导致 ask 的目标）。已 `allow` 的目标仍参与站点判定与 preflight 列表，但不出现在站点决定里，也不会被本次合并确认改写。
- 多站点的「允许一次 / 始终允许 / 阻止 / 仅本次拒绝」是**一次决定**：
  - 操作本身对本次全部目标统一放行或拒绝（block 拒绝整次调用，allow-once 放行整次调用）；
  - 始终允许只把 `sites` 中非敏感的目标写入对应轴 `allow`；
  - 阻止只把 `sites` 中列出的目标写入 `block`；
  - 敏感目标即使收到始终允许也只按本次放行，不写入策略。
- 已 allow 的站点不会因为同一次多站点操作被静默撤销或改写。
- 单站点工具保持 `site` + `siteKey` 语义；后台 `policy.approve` 的站点绑定规则不变（当前仅 cookies 使用 `siteTarget`）。
- preflight 列出全部目标标签（`type: 'page'`），一次确认；preflight 失败不阻断确认流程。

### 4. `page_read_many` 的硬预算与结果

- `tabIds` 去重后必须为 1–5；`mode ∈ content | markdown | metadata`（缺省 content）。
- 预算在工具层执行：content/markdown 合计 8,000 字符、单标签 2,000 字符；metadata 合计 4,000 字符、单标签 1,200 字符。超出截断并附 `truncated` / `originalLength`。
- 返回数组，每项 `{ tabId, title, url, content, source, ok }`；单项失败只影响该项，全部失败才整体失败且不返回页面数据。
- 结果声明 `resultSensitivity: 'sensitive'`，走既有数据外发授权；critical 字段剥离与不可信包裹沿用现有实现。
- 工具自身已按正文预算截断，因此声明更大的结果信封上限（`maxResultChars`），避免全局 8,000 字符截断把结构化数组退化成字符串。
- 顶层 `ToolResult.source.url` 为空串：多标签读取没有单一来源页，逐项来源由结果内的 `source` 提供。

### 5. `@tab` 显式上下文

- 输入框 `@` 选择当前窗口标签页，最多 5 个，chips 可移除；选中结果通过 `AgentRunInput.selectedTabs` 显式传入本轮运行。
- Adapter 为本轮追加一条动态 system message，列出 tabId 并要求模型调用 `page_read_many`，不猜测或追加未选择的标签；该消息不落库、不跨轮保留。
- 取消选择或发送后不保留任何隐式上下文；未选择时保持既有的绑定标签语义。
- 选择不构成操作批准：站点策略、风险确认与数据外发授权仍然生效。

## 后果

- 多站点读取仍可能出现一次站点确认；弹窗只列出待确认站点，操作本身作用于全部目标；「始终允许 / 阻止」只记住待确认站点，敏感目标不提供「始终允许」。
- 计划要覆盖多站点读取必须显式列出每个目标站点；这会让计划卡更啰嗦，但避免「一个站点授权放宽另一个站点」。
- `GuardrailContext.sites` 是可选字段，单站点工具、票据绑定与既有测试行为保持不变。
- 当前只有 `page_read_many` 使用多站点通道；后续多目标工具应复用同一判定与审批合并逻辑，而不是自行实现。

## 备选方案

- **逐标签弹窗确认**：交互成本随标签数量线性增长，且用户难以看到整体读取范围；放弃。
- **取目标站点的并集/交集授权**：并集会用一个 allow 放宽另一个 ask，交集会让已有 allow 的站点反复询问；都不符合「一个站点的 allow 不覆盖另一个站点」。
- **把多站点拆成多次单站点调用**：模型需自行串联，失败与预算难以统一执行，且会破坏一次确认的语义。
- **复用 `siteKey` 列表承载多站点**：字符串列表无法表达每个站点的敏感标记与轴，确认弹窗无法按站点展示；改为结构化 `sites`。
