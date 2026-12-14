# 按需工具发现与运行起点上下文绑定

**状态：已接受（2026-12-09）；目标默认策略部分被 [2026-12-14 显式网页操作目标](2026-12-14-explicit-page-target-binding.md) 取代。**

关联：#292（设计）、#303（盘问）；寻路地图 #299；实现切片 #304、#322。

## 背景

当前 `ToolSelector` 只在第 0 步根据用户消息分类，后续步骤继承同一 `activeTools`。跨域任务（例如先查标签页、再读页面）在首步分类后无法获得新工具域。

同时，`useAgent` 传给 `ToolLoopAdapter.browserContext` 的 `currentWindow` / `allWindows` / `tabGroups` 都是空数组；页面工具在未传 `tabId` 时由后台解析为「当前活动标签页」。用户在任务中途切换标签页，会让后续页面操作漂移到新页面。

## 决策

### 1. 模型主动请求类别（按需发现）

- 新增常驻元工具 `tool_request_categories`。模型在后续步骤需要新工具域时显式调用，传入类别列表。
- `ToolSelector` 在 `getBaseTools()` 的范围内合并请求：
  - 只接受存在工具、且未被 Expert Mode / 已授予权限排除的类别；
  - 拒绝未知类别、未授权类别与 Expert 专属类别，并返回原因；
  - 不自动扩大候选集；不在模型未请求时重新分类。
- 元工具本身在每一步都可用；它只改变 `activeTools`，不执行浏览器操作，也不扩大权限。
- 合并结果对后续步骤生效；第 0 步的分类保持不变。

### 2. 运行起点上下文快照（绑定 tab/window）

- 发起运行时采集一次 `BrowserState`（tabs/windows/tabGroups），映射为 `LowSensitivityContext`：
  - `activeTab`（id/title/url/windowId）；
  - `currentWindow`（窗口 id + 该窗口标签页的 id/title/url/active/pinned/groupId）；
  - `allWindows`（id/focused/tabCount/title）；
  - `tabGroups`（id/title/color/tabCount）。
- 只含标题/URL 等低敏字段，不读取页面正文；快照在本次运行内不实时刷新。
- 页面工具在模型未传 `tabId` 时使用运行起点的 bound tab id；任务中途切换活动标签页不改变目标。模型显式传入 `tabId` 时以显式值为准。
- 没有 `activeTab` 或采集失败时，保持现有「当前活动标签页」回退行为。
  - **已取代（2026-12-14）**：运行起点 `activeTab` 不再作为页面工具默认目标，也不再回退当前活动标签页；页面工具只使用用户显式选定并核验的目标、用户显式选择的标签或本运行新开的标签。见 [显式网页操作目标与运行绑定](2026-12-14-explicit-page-target-binding.md)。

### 3. 权限上限

- `getBaseTools()` 在 Expert 过滤之外，再按 `getRequiredPermissions(category)` ⊆ `grantedPermissions` 过滤。
- 分类、发现与执行三层使用同一上限：分类/发现只提供已授权工具，`Guardrail` 仍是最终执行闸门。

## 影响

- `activeTools` 可能在运行中增长；需要测试合并、拒绝与重复请求的幂等性。
- `browserContext` 从空快照变为真实低敏快照；system prompt 体积增加有限。
- 页面工具会收到注入的 `tabId`；后台的「当前活动标签页」回退仅在无绑定时使用。
- 需要覆盖两步跨域、未授权类别拒绝、未知类别、切换 tab 的目标归属。

## 备选方案

- **每步自动重分类**：无需模型请求，但工具结果噪声可能带入无关类别，且更难预测；不采用。
- **实时跟随活动 tab**：实现简单，但任务中途切换会改变目标；不采用。
- **发送前显式选择 tab/window**：最可控，但首版需要额外交互；后续已由 [显式网页操作目标与运行绑定](2026-12-14-explicit-page-target-binding.md) 采用。
- **发现时包含全部工具**：会绕过分类与权限上限；不采用。

## 实施切片

- [实现按需工具发现（元工具 + 权限上限）](https://github.com/devcxl/browser-agent/issues/304)。
- [实现运行起点上下文绑定与页面目标归属](https://github.com/devcxl/browser-agent/issues/322)。
