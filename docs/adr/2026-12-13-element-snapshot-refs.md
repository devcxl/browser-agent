# 元素快照与 ref 点击契约

**状态：已接受（2026-12-13）；修订（2026-12-18，Spec #504 / 工单 #505–#509）。**

关联：寻路地图 #352、F8 毕业决策 #396、快照切片 #401、ref 点击切片 #402、Spec #504；相关 ADR `2026-12-12-tool-side-effects-and-read-only.md`、`2026-12-12-untrusted-tool-results.md`、`2026-12-16-page-interaction-tools-and-risk-grading.md`。

> 2026-12-18 修订摘要：同一文档内元素 ref 改为稳定标识，新快照与无关 DOM 增删不再使旧 ref 失效；退役“DOM 节点增删累计超过 50 个即全部作废”规则；增加增量快照、可访问名称/角色/状态修正、只读 role + name 语义等待、动作可操作性自动等待与 `includeSnapshot`。原 2026-12-13 版中与新契约冲突的条款以本修订为准。

## 背景

模型需要通过自然语言点击页面元素，但 CSS 选择器由模型现编现用，容易选中错误的同类元素，也无法表达「第 N 个结果里的按钮」这类语义。F8 引入两步流程：`page_snapshot` 返回带 `ref` 的可交互元素清单，`page_click` 只按 `ref` 操作。这样点击目标来自页面真实结构，而不是模型猜测的选择器。

页面还会持续变化：SPA 局部刷新、列表重排、懒加载都会让旧引用指向不再有意义的位置。如果静默回退到「同名元素」或「最新 ref」，就可能点中付款、删除等高风险按钮。因此 ref 的生命周期必须显式、可解释，并且失败时要求重新快照。

旧实现采用“每次快照生成新编号，任何新快照、导航或 DOM 累计增删超过 50 个节点都使全部旧 ref 失效”的保守策略，但实际页面中广告轮播、推荐流、无关列表刷新等无关变化频繁触发全局失效，导致模型被迫反复重拍整页快照；同时快照每次都回传完整清单，token 与往返成本高。2026-12-18 修订改为“文档内稳定 ref + 按目标校验 + 增量快照”。

## 决策

### 1. 快照范围与语义字段

- composed 遍历顶层文档与所有 **open** shadow root；closed shadow root 不可访问，自然跳过。
- **iframe / frame 整体排除**：不列出 iframe 元素本身，也不进入其内部文档，同源与跨域一致。需要操作 iframe 时由用户手动完成，后续单独立规格（#510）。
- 每个快照项的基础字段为 `{ref, role, name, tag, bbox, disabled, visible}`；表单元数据扩展为 `editable` / `inputType` / `readOnly` / `hasValue`（布尔）/ `checked` / `selected` / `expanded` / `options`（`value`/`label`/`selected`，限 50 项/100 字符，标记截断），仍绝不读取输入框、文本域或可编辑区域当前值/用户输入文本。
- `bbox` 使用 `getBoundingClientRect()` 的**视口坐标**（px，四舍五入），在工具 description 与结果 `note` 中写明。
- 上限 200 项、单次遍历节点预算 20,000，并设有条目 JSON 输出字符预算 48,000（配套工具 maxResultChars 60,000，避免被全局 8,000 字符截断退化成字符串导致增量基线失真）；超出时 `truncated: true`，节点预算耗尽时另标 `nodeLimitReached: true`。`aria-labelledby` 查找共享有界节点搜索预算，直接 id 查询优先。
- `name` 取可访问名称的保守近似，优先级为：`aria-labelledby` → `aria-label` → 原生关联 label → `alt`/按钮 value → 非可编辑元素文本内容 → `title`/`placeholder`；统一压缩空白并截断到 100 字符。`aria-labelledby` 可跨顶层文档与 open shadow root 解析关联文本；引用目标若为输入框/文本域/可编辑区域（含继承 `contenteditable` 的子孙）则跳过其内容，避免把用户输入带入名称。**不读取文本输入框的 `value`**。
- `role` 按显式 role 优先、否则保守推导原生角色（链接、按钮、单选/多选 select 的 combobox/listbox、input 各类型、option、summary 等）；状态字段（checked/selected/readOnly/disabled/visible/editable 等）只在已知时输出。
- `visible` 由 `display` / `visibility` / 几何尺寸判断，不依赖 `offsetParent`；`opacity: 0` 仍算可见，因为透明元素可以接收指针事件。
- 本轮不改变交互元素入选启发式（不新增 `cursor: pointer` 捕获），因此无语义/无 role/tabindex/onclick 的自定义控件仍可能不在快照中；需要时走视觉/CDP 等后续方案。

### 2. ref 格式与生命周期

- ref 形如 `s<文档编号>:<元素序号>`：
  - `文档编号` 在新文档/导航（含 SPA `location.href` 变化后首次快照）时开启新标识空间，带随机种子避免跨文档从固定编号碰撞；
  - `元素序号` 在文档内按元素首次进入快照的顺序递增并保持稳定。
- **稳定 ref**：同一文档内，同一元素在后续快照中复用同一 ref；调用新的 `page_snapshot` 不再使未变化元素的 ref 失效。
- **全局失效规则退役**：不再因 DOM 节点增删累计超过阈值而作废全部 ref，也不再使用 MutationObserver 观察全局变更来失效快照。
- **按目标校验**：每次使用 ref（动作前等待、等待循环每轮、最终派发前、只读等待、滚动）都重新校验：
  1. 仍有当前文档快照上下文；
  2. 页面未导航（`location.href` 未变化）；
  3. ref 属于当前文档标识空间；
  4. 元素仍在当前文档中（`isConnected` 且 `ownerDocument === document`，不能是移入 iframe/其他文档的节点）；
  5. 元素身份（`tag` / `role` / `name`）与最近一次快照记录一致。
- 失败原因保持结构化：`no-snapshot` / `invalid-ref` / `stale-ref`（旧文档或不存在空间）/ `navigated` / `not-found` / `detached` / `identity-changed`。旧 `dom-changed` 原因随全局失效规则一并退役。
- 新快照会重新记录当前身份：元素原地改名后，在重新调用 `page_snapshot`（增量中报告同名 ref 的语义变化）之前使用旧 ref 返回 `identity-changed`；重新快照确认后，同一 ref 可按新状态继续使用。
- 动作等待期间会冻结动作开始时的身份基线，并传给每轮等待与最终复验；即使并发新快照更新了快照记录，也不能把已批准动作的基线悄悄替换成新语义。
- **绝不猜测替代元素**：不按 name/tag 重新匹配，不回退到 selector，也不自动刷新快照；移除的元素返回 `detached`，新元素分配新 ref。
- 页面导航后，旧 ref 在无新快照时返回 `navigated`；新文档首次快照后旧文档 ref 返回 `stale-ref`。
- 现有写操作工具仍只接受快照返回的具体 ref；稳定 ref 不等于允许按 role/name 写定位。

### 3. 增量快照契约

- `page_snapshot` 返回 `{snapshotId, revision, full, itemCount, truncated, nodeLimitReached, items, removed, note}`：
  - `snapshotId`：当前文档的 ref 标识空间编号；
  - `revision`：同一文档内每次快照递增的修订号；
  - `full=true`：首次快照或显式传 `full: true` 时返回当前全部条目（含最新 bbox）；
  - `full=false`（同文档后续默认）：`items` 只包含新增项与语义变化项，`removed` 列出不在本次清单中的旧 ref，其余旧 ref 保持有效；`itemCount` 为当前捕获到的交互元素总数。
- 语义变化比较忽略 `bbox`：仅滚动/动画造成的 bbox 抖动不逐项重发；名称、角色、可见/禁用/编辑/只读/勾选/选中/展开/选项等变化必须上报。需要最新 bbox 时调用 `full: true`。
- 输出字符预算在内容层捕获阶段生效：只把实际纳入本次 `items`/基线的条目记入清单；超出预算即 `truncated: true` 并停止继续采集，避免工具层全局截断把结构化成字符串后基线继续推进。
- 条目上限、节点预算与截断标记在增量/全量模式下保持一致；结果继续按 `resultSensitivity=sensitive`、不可信页面内容包裹与数据外发授权处理。

### 4. 动作前可操作性等待与安全校验

- 写交互动作（`page_click` / `page_type` / `page_select` / `page_hover` / `page_press_key`）先执行参数校验、敏感字段硬拒绝、高级交互边界拒绝与原有安全预检；命中硬拒绝立即返回，**不进入等待**。
- 等待在用户确认之后、真正派发动作之前执行，默认 2000ms，可用单次调用 `waitTimeoutMs` 覆盖（上限 5000ms；低于 20ms 按 20ms 保底以完成稳定帧检查）。等待期间不切换目标。
- 通过条件：目标 ref 连接/身份/导航有效；未禁用（含 `aria-disabled` / fieldset 规则）；非 `inert` 子树；可见且尺寸非 0；`pointer-events` 可接收；滚动入视口后连续两帧 bbox 稳定（小容差；后台标签页或无 `requestAnimationFrame` 环境用定时器兜底）；中心点 `elementFromPoint` 命中目标或其组合树后代。输入填写额外要求可写控件类型、非只读（只读/`aria-readonly` 纳入等待，允许超时内恢复）；按键要求可聚焦（可聚焦性纳入等待）；悬停/选择按各自语义检查（高级边界与敏感字段先于等待拒绝，悬停也执行边界/敏感检查）。
- 超时返回最后一次阻塞原因（沿用 `disabled` / `inert` / `hidden` / `pointer-events` / `occluded` / `unstable` / `not-editable` / `not-focusable` 等）并携带 `timeout: true` 与 `elapsedMs`，**不派发事件、不伪报成功**；检查顺序先判定截止时间再判定成功，后台定时器节流导致恢复时已超时的，即使此刻稳定也不得派发。元素在等待中移除/替换/身份变化/导航立即按 ref 失败原因返回，不改用同名元素。
- 遗留 selector/XPath/文本点击路径同样执行等待与安全检查，但目标只在动作开始时解析一次，等待期间不重新解析成其他元素；结果仍标记 `legacy: true`。
- `elementFromPoint` 不可用的环境（如 jsdom）沿用 `unverifiable` 降级，不把环境能力缺失误判为遮挡；真实浏览器保持严格遮挡检查。
- 身份变化 / 连接断开 / 导航属于立即失败，不等待成超时；临时不可操作状态在超时内重试。

### 5. 只读语义等待与动作附带快照

- `page_wait` 的只读条件支持 `ref`、`selector`，以及 `role` + `name` 语义定位（两者必须同时提供）：必须在顶层文档 + open shadow root 中恰好唯一匹配；匹配多个立即返回 `ambiguous-target`，零匹配按等待条件继续/超时；`disappear` 在零匹配时满足。语义定位只用于只读等待，写操作仍只接受快照 ref。
- 写交互动作工具（`page_click` / `page_type` / `page_select` / `page_press_key`）支持可选 `includeSnapshot` 布尔参数，默认 `false`；成功且为 `true` 时在结果 `data.snapshot` 附带动作后的增量快照（无历史快照时为全量）。失败动作不附带快照。附带快照通过结果敏感字段声明提升为 `sensitive`，参与既有外发授权/过滤与不可信内容包裹；不改变动作的风险等级、确认要求与 preflight。
- 附带快照属于读取页面结构：非 YOLO 模式下 Guardrail 额外要求同站点 `read` 轴策略显式为 `allow`；`read=ask/block` 时整个调用在审批/执行前拒绝（错误提示可关闭 `includeSnapshot` 或先允许读取），不能用写动作的 `act=allow` 夹带读取。YOLO 仍按既有契约跳过站点策略，但外发授权/敏感过滤不跳过。

### 6. 工具元数据

- `page_snapshot`：`sideEffect=none`、`riskLevel=low`、`siteScoped=true`、`confirmationRequired=false`、`resultSensitivity=sensitive`，结果由执行层附带 `source` 并进入不可信内容包裹；外发预览归入 `page-content` 类别。
- `page_click`：保持 `riskLevel=high`、`sideEffect=write`、`confirmationRequired=true` 与 preflight；优先级仍为 `ref > selector > xpath > text`。
- 其它页面交互工具的风险/确认/只读分类保持不变（详见 `2026-12-16-page-interaction-tools-and-risk-grading.md` 修订版）。
- 不新增 manifest 权限，不引入 `debugger`，不改截图默认行为，Chrome/Firefox 行为一致。

## 测试与验收

- 内容层单测覆盖：稳定 ref、无关 DOM 大变化不作废、目标 detached / identity-changed / navigated、增量新增/修改/移除、bbox-only 忽略、full 恢复、语义等待唯一/歧义/超时、动作等待与超时字段、敏感字段/边界先于等待、只读语义定位、名称/角色/状态映射、值不泄漏。
- 工具层测试覆盖：新参数 schema、描述/系统提示、风险/确认/敏感级别、`includeSnapshot` 动态敏感与结果包裹。
- 真实浏览器 Playwright E2E 覆盖：延迟启用/真实移动稳定/临时遮挡/永久禁用超时、名称优先级与影子标签、稳定 ref + 增量快照 + removed/detached、`includeSnapshot` 附带与失败不附带、既有导航/交互/安全旅程回归。
- 门禁：全量单元测试与覆盖率阈值、类型检查、lint、manifest 测试、Chrome/Firefox 构建、包大小上限 2048KB、全量 Playwright E2E、Firefox smoke。

## 后果

- 页面无关变化不再造成全量 ref 失效与重复整页快照；模型可继续使用稳定 ref，并通过增量快照低成本同步变化。
- 动作不再因短暂的禁用/动画/加载遮罩立即失败；真实不可操作会在默认 2 秒超时后以结构化原因失败并保持 fail closed。
- 安全边界不变：仍以具体 ref 为责任主体，不按名称自动重解析；敏感字段/高级交互边界在等待前硬拒绝；超时/身份变化/移除绝不误点。
- 快照结果在首次与显式 `full=true` 时仍可能较大，但后续增量显著降低重复传输；仅 bbox 变化需显式 `full=true` 才能刷新最新坐标。
- 快照只覆盖 open shadow root 与顶层文档，覆盖不到 iframe、closed shadow root 与跨文档内容；`cursor: pointer` 等无语义控件启发式未纳入本轮。
- 合成事件仍非可信事件（`isTrusted=false`）；原生对话框、上传、拖拽、右键、复杂编辑器、Canvas、closed shadow root 仍按高级交互边界拒绝或接管。
- 失效策略仍为 fail closed：宁可返回结构化失败要求重新快照/接管，也不冒误点风险。
