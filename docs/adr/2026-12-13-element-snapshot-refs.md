# 元素快照与 ref 点击契约

**状态：已接受（2026-12-13）。**

关联：寻路地图 #352、F8 毕业决策 #396、快照切片 #401、ref 点击切片 #402；相关 ADR `2026-12-12-tool-side-effects-and-read-only.md`、`2026-12-12-untrusted-tool-results.md`。

## 背景

模型需要通过自然语言点击页面元素，但 CSS 选择器由模型现编现用，容易选中错误的同类元素，也无法表达「第 N 个结果里的按钮」这类语义。F8 引入两步流程：`page_snapshot` 返回带 `ref` 的可交互元素清单，`page_click` 只按 `ref` 操作。这样点击目标来自页面真实结构，而不是模型猜测的选择器。

页面还会持续变化：SPA 局部刷新、列表重排、懒加载都会让旧引用指向不再有意义的位置。如果静默回退到「同名元素」或「最新 ref」，就可能点中付款、删除等高风险按钮。因此 ref 的生命周期必须显式、可解释，并且失败时要求重新快照。

## 决策

### 1. 快照范围

- composed 遍历顶层文档与所有 **open** shadow root；closed shadow root 不可访问，自然跳过。
- **iframe / frame 整体排除**：不列出 iframe 元素本身，也不进入其内部文档，同源与跨域一致。需要操作 iframe 时由用户手动完成，后续切片再评估。
- 每个快照项的基础字段为 `{ref, role, name, tag, bbox, disabled, visible}`；后续由 `2026-12-16-page-interaction-tools-and-risk-grading.md` 扩展只读表单元数据（`editable` / `inputType` / `readOnly` / `hasValue` / `checked` / `selected` / `options`），仍绝不读取输入框当前值。
- `bbox` 使用 `getBoundingClientRect()` 的**视口坐标**（px，四舍五入），在工具 description 与结果 `note` 中写明。
- 上限 200 项；超出时 `truncated: true`，模型应先缩小范围（滚动、缩小页面）后重新快照。
- `name` 取可访问名称的保守近似（aria-label / aria-labelledby / alt / title / label / placeholder / 按钮 value / 文本），统一压缩空白并截断到 100 字符。**不读取文本输入框的 `value`**，避免把用户输入带进对话。
- `visible` 由 `display` / `visibility` / 几何尺寸判断，不依赖 `offsetParent`；`opacity: 0` 仍算可见，因为透明元素可以接收指针事件。

### 2. ref 格式与生命周期

- ref 形如 `s<snapshotId>:<index>`，`snapshotId` 在内容脚本生命周期内单调递增，`index` 是该快照内的元素序号。
- 以下任一情况使**所有旧 ref** 失效：
  1. 调用新的 `page_snapshot`；
  2. 页面导航（`location.href` 与快照时不同，覆盖 SPA 的 pushState）；
  3. DOM 节点增删累计超过阈值（默认 50 个节点）；
  4. 元素从文档移除（`isConnected === false`）。
- **元素身份校验**：快照为每个 ref 记录 `tag` / `role` / `name`，点击前重新推导并比对。React/Vue 等原地复用 DOM 只改文本、`aria-label` 或 `role` 时，节点增删和属性变化都可能低于失效阈值；身份不一致时返回 `identity-changed` 并要求重新快照，避免点到与用户确认时不同的语义元素。
- DOM 失效使用 `MutationObserver` 只观察 `childList` + `subtree`，**不观察属性变化**：样式或 class 切换不应轻易作废旧 ref。由于 MutationObserver 不跨 shadow 边界，快照时覆盖到的 open shadow root 会逐个被观察。阈值按节点数累计，做到「大变更失效、轻微变更不误伤」；属性造成的语义漂移由上面的身份校验兜底。
- 失效时 `page_click` 返回结构化失败。**快照相关原因**（`no-snapshot` / `invalid-ref` / `stale-ref` / `dom-changed` / `navigated` / `not-found` / `detached` / `identity-changed`）需要重新快照，错误文本统一包含「请重新快照」。
- **绝不猜测替代元素**：不按 name/tag 重新匹配，不回退到 selector，也不自动刷新快照。

### 3. ref 点击前检查

按顺序检查，命中即拒绝并返回原因，不执行点击：

1. ref 是否来自当前有效快照，且元素身份（tag / role / name）未变化；
2. `disabled` 或 `aria-disabled="true"`（沿组合树祖先检查，`fieldset[disabled]` 内第一个 `legend` 按 HTML 规范豁免）；
3. 可见性（自身与组合树祖先的 `display` / `visibility`，以及尺寸是否为 0）；
4. `pointer-events: none`；
5. `scrollIntoView` 后以元素中心点做 `elementFromPoint` 命中测试，穿透 open shadow root；命中元素必须是目标本身或其后代。

`reason` 是 `SnapshotRefFailureReason | ClickBlockReason` 的联合类型：前者表示需要重新快照（见 §2），后者为 `disabled` / `hidden` / `pointer-events` / `occluded`，表示元素在当前页面状态下不可点击，不得据此猜测或改用其它元素。

`elementFromPoint` 在环境不支持（如 jsdom）时返回 `unverifiable` 并继续点击，不把它当作遮挡；真实浏览器不存在该降级。原决策对 selector / xpath / text 旧定位方式不做快照安全检查；**该点已由 `2026-12-16-page-interaction-tools-and-risk-grading.md` 修订**：遗留路径现在同样执行禁用/可见性/`pointer-events`/`scrollIntoView` 后遮挡检查（仍不做 ref 身份校验，并在结果中标记为遗留路径）。

### 4. 工具元数据

- `page_snapshot`：`sideEffect=none`、`riskLevel=low`、`siteScoped=true`、`confirmationRequired=false`、`resultSensitivity=sensitive`，结果由执行层附带 `source` 并进入不可信内容包裹；外发预览归入 `page-content` 类别，避免被展示为「其他」。
- `page_click`：保持 `riskLevel=high`、`sideEffect=write`、`confirmationRequired=true` 与 preflight；新增 `ref`，优先级 `ref > selector > xpath > text`。
- 不新增 manifest 权限，不引入 `debugger`，不改截图默认行为。

## 后果

- 每次点击前多一次快照调用；快照结果可能较大（200 项），但比反复构造选择器更可靠。
- `resultSensitivity=sensitive` 意味着远程 Provider 需要数据外发授权；本地 Provider 不受影响。
- MutationObserver 阈值是一个经验值：极小的重渲染不会失效，大列表替换会失效；阈值可在后续根据实际误伤率调整，但调整会改变 ref 失效行为，需要同步更新本 ADR。
- 快照只覆盖 open shadow root 与顶层文档，覆盖不到 iframe、closed shadow root 与跨文档内容；模型与用户需要知道这一边界。
- 单次快照设有节点预算（默认 20,000 个元素），超大页面会提前结束并标记 `truncated=true`、`nodeLimitReached=true`；代价是页面靠后的交互元素可能不在本次快照中，需要滚动或缩小范围后重新快照。
- 失效策略选择 fail closed：宁可要求重新快照，也不冒误点风险。
