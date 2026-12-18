# 页面交互工具、动作分级与高级交互降级边界

**状态：已接受（2026-12-16）；修订（2026-12-18，Spec #504 / 工单 #505–#509）。**

关联：Spec #483、实现工单 #484–#490、Spec #504；相关 ADR `2026-12-13-element-snapshot-refs.md`（本 ADR 修订其遗留点击路径与快照字段，2026-12-18 再次修订稳定 ref/动作等待/增量快照）、`2026-12-12-tool-side-effects-and-read-only.md`、`2026-12-12-plan-approval.md`、`2026-12-12-site-policy.md`、`2026-12-13-handover-requests.md`、`2026-12-15-cross-site-readonly-resume-and-new-tab-follow.md`。

> 2026-12-18 修订摘要：写交互动作增加安全预检之后、派发之前的可操作性自动等待（默认 2000ms、可覆盖上限 5000ms、超时返回最后阻塞原因/`timeout`/`elapsedMs`）；快照改为稳定 ref + 增量输出；`page_wait` 增加只读 role + name 唯一语义等待；写交互动作新增可选 `includeSnapshot`（默认关闭，附加快照按 sensitive 处理）；快照可访问名称/角色/状态推导修正；`dom-changed` 失效原因退役。

## 背景

原页面能力只有读取、快照、窗口滚动、ref 点击与截图；常见表单填写、选择、键盘、悬停、元素等待、内部容器滚动与页面级导航缺失。同时只读页面工具被标成 high 逐次确认、`page_click` 的 selector/xpath/text 旧路径绕过了点击安全问题、敏感字段无硬拦截、高级交互边界未明确。

2026-12-18 进一步修订：真实页面中元素常在动作瞬间仍处于禁用、动画、加载遮罩或延迟渲染状态；DOM 无关区域变化会触发旧 ref 全局失效；快照完整输出重复消耗上下文；可访问名称/角色推导存在优先级与覆盖缺口。本 ADR 与快照 ADR 一起记录对应契约调整，同时保持全部安全审批与降级边界。

## 决策

### 1. 工具与定位契约

- 新增原子 `page` 类工具：`page_type`（replace/append/clear）、`page_select`（原生 select/checkbox/radio）、`page_press_key`、`page_hover`、`page_wait`、`page_navigate`、`page_history`（back/forward/reload）；扩展 `page_scroll` 支持内部滚动容器（`ref` 优先，取自身或最近可滚动祖先，无则 window，保留 `targetSelector` 兼容）。
- `page_type` / `page_select` / `page_press_key` / `page_hover` 只接受快照返回的具体 `ref`，不提供 selector/xpath/text；同一文档内元素 ref 稳定，动作时仍按目标校验连接/身份/导航，不按 role/name 自动重解析。所有页面工具只作用于显式网页操作目标、本轮 @ 选择标签或本 run 新开标签，不回落活动标签页。
- `page_wait` 只读，可用 `ref`、`selector`，或 `role` + `name` 语义定位（两者必须同时提供）：必须在顶层文档 + open shadow root 恰好唯一匹配；多个匹配立即返回 `ambiguous-target`，零匹配按条件继续/超时；`disappear` 在零匹配时满足。`selector` 仍只匹配顶层文档、不穿透 shadow/iframe。
- 写入使用原生原型 setter / contenteditable 文本赋值并派发 `input`/`change`，兼容 React/Vue 受控输入；整段写入而非逐字模拟。结果只返回低敏摘要（目标、模式、长度、布尔/耗时），绝不回显输入或选项文本；`includeSnapshot=true` 时另附带的页面快照按敏感内容处理。
- `page_navigate` / `page_history` 由后台发起并等待：整页导航等待标签 `complete` 与内容脚本可用时的 DOM 稳定确认；SPA 历史等待 URL 变化与 DOM 短暂稳定，不等待网络空闲。默认 15s、上限 30s，超时返回 `navigation-timeout` 且不伪报成功；成功后旧 ref（旧文档）全部失效并要求重新快照。接入既有预期导航、跨站只读续跑、页面目标核验与权限指纹规则。

### 2. 快照元数据与增量（修订快照 ADR）

- 基础字段与表单元数据、可访问名称优先级、role/state 映射、iframe/closed shadow 排除边界见 `2026-12-13-element-snapshot-refs.md` 修订版。
- 稳定 ref + 按目标校验：新快照、无关 DOM 增删不再使未变化 ref 失效；元素移除返回 `detached`、身份变化返回 `identity-changed`、导航返回 `navigated`，旧文档 ref 返回 `stale-ref`；不猜替代元素。
- 首次快照或 `full=true` 返回全量；同文档后续默认增量：`items` 只含新增/语义变化项（忽略仅 bbox 变化，纳入 `expanded` 等语义状态），`removed` 列出移除 ref，未列出的旧 ref 保持有效；`snapshotId`/`revision`/`itemCount`/截断标记随结果返回。内容层输出字符预算（48,000）与工具 `maxResultChars`（60,000）配套，避免全局截断字符串化后增量基线失真。
- 绝不读取或返回 input/textarea/contenteditable 当前值；可访问名称也不读取可编辑控件/区域的用户内容。`aria-labelledby` 可跨顶层文档与 open shadow root 解析。

### 3. 动作可操作性自动等待

- 写交互动作（`page_click` / `page_type` / `page_select` / `page_hover` / `page_press_key`，以及遗留 selector/XPath/text 点击路径）在参数校验、敏感字段硬拒绝、高级交互边界拒绝与原有安全预检**之后**、真正派发事件**之前**执行统一等待：
  - 每轮校验 ref 归属/元素连接（`isConnected` 且 `ownerDocument` 为当前文档）/身份/未导航；动作开始时冻结身份基线，并发新快照不得覆盖；步骤结束时与最终派发前再次确认；
  - 检查未禁用（含 `aria-disabled`、fieldset 规则）、非 `inert`、可见且尺寸非 0、`pointer-events` 可接收、滚动入视口后连续两帧 bbox 稳定（小容差，后台/无 rAF 环境用定时器兜底）、中心点 `elementFromPoint` 命中目标或其后代；
  - 填写/输入额外要求可写控件类型且非只读（`readOnly`/`aria-readonly` 纳入等待，可超时内恢复）；按键要求可聚焦（可聚焦性纳入等待）；悬停与选择按各自语义校验；`page_select` 的 value/checked 等参数与不支持控件类型在等待前校验；
  - 遗留路径目标只在动作开始时解析一次，等待中不切换目标。
- 等待默认 2000ms，可用单次调用可选参数 `waitTimeoutMs` 覆盖，工具层上限 5000ms（实现保底 20ms 以完成稳定帧检查）。
- 超时返回最后一次阻塞原因（`disabled` / `inert` / `hidden` / `pointer-events` / `occluded` / `unstable` / `not-editable` / `not-focusable` 等），携带 `timeout: true` 与 `elapsedMs`；**不派发事件、不伪报成功**。截止时间判定先于成功判定，恢复时已超时不得派发。元素移除/身份变化/导航立即按 ref 失败原因返回，不改用同名目标。
- 敏感字段、文件上传、原生弹窗风险声明、复杂编辑器、Canvas、iframe/closed shadow 边界等仍先于等待硬拒绝，命中时立即返回、不读取值、不进入等待、不派发事件。
- `elementFromPoint` 不可用环境（如 jsdom）保持 `unverifiable` 降级，不当作遮挡；真实浏览器执行严格命中检查。
- 等待不改变风险分级、`confirmationRequired`、preflight 受影响对象，也不改变写操作 ref-only 约束。

### 4. 动作结果可选附带快照

- `page_click` / `page_type` / `page_select` / `page_press_key` 增加可选 `includeSnapshot` 布尔参数，默认 `false`。
- 仅动作成功且 `includeSnapshot=true` 时，结果 `data.snapshot` 附带动作后的增量快照（当前文档尚无历史快照时为全量）；失败动作不附带伪成功快照。
- 附带快照在结果敏感字段中声明为 `sensitive`，执行层据此动态提升有效敏感级，参与既有结果过滤、数据外发授权与不可信页面内容包裹；不改变工具静态风险级别、确认要求、preflight、结果敏感级别契约与 ref-only 写定位。
- 附带快照同时需要站点 `read` 轴显式 `allow`：非 YOLO 下 Guardrail 在写动作检查之外按 `read` 轴额外判断，`ask/block` 直接拒绝（避免用 `act=allow` 夹带页面结构读取）；调用方关闭 `includeSnapshot` 或先允许站点读取。
- 工具 description 与系统提示明确“默认关闭”，避免意外增加 token 与数据外发面。

### 5. 动作分级、参数级升级与只读

- 默认元数据：`page_hover`/`page_wait`/`page_scroll` 为 `low`/`none`/免确认；`page_type`/`page_select`/`page_press_key`（普通键）为 `medium`/`write`；`page_press_key` 的 Enter/提交类组合通过 `ToolDefinition.resolveRiskLevel` 参数级升级为 `high`（`requiresPreflight`、逐次确认，已批准计划不能覆盖）；`page_click` 保持 `high`/`write`/逐次确认 + preflight；`page_navigate`/`page_history` 为 `medium`/`navigation`；只读模式继续拒绝所有非 `none` 工具。
- Guardrail 对单次调用取默认风险与参数升级风险的最大值（fail closed）；审批层在 medium 因站点策略或可疑内容触发确认时同样调用 `preflight` 展示受影响对象。Preflight 不包含输入文本。
- 页面读取类工具（`page_read_content` / `page_read_markdown` / `page_read_many` / `page_take_screenshot` / `page_read_selection`）统一为 `low`/`none`/免逐次确认，保持 `resultSensitivity: sensitive`、站点策略、数据外发授权、suspicious 标记与不可信内容包裹；`page_view_markdown` 保持 `low`/`navigation`。
- 普通字段输入文本仍按现有工具参数持久化到会话历史/ToolBubble 供审计，但不进入工具结果、运行摘要或额外日志；敏感字段因硬拒绝不会保存。
- 结果含更高敏感字段（如 `includeSnapshot` 附带快照或 suspicious 命中）时，执行层按提升后的有效敏感级做外发过滤；原有工具静态 `resultSensitivity` 不变。

### 6. 敏感字段硬拒绝

- `page_type`/`page_select`/`page_press_key`（以及点击边界）识别敏感字段：`input[type=password]`、敏感 autocomplete（`current-password`/`new-password`/`one-time-code`/`cc-*` 等）、name/id/aria-label/placeholder/关联 label 中的密码/验证码/OTP/支付/银行卡/信用卡/CVV/CVC/有效期/身份证/SSN 等关键词。
- 命中时返回 `sensitive-field`，不读取现值、不执行操作、不进入逐次确认、不进入动作等待；YOLO 也不能绕过，提示调用 `task_request_handover` 或用户手动填写。

### 7. 高级交互降级边界

- 原生 `alert`/`confirm`/`prompt`/`beforeunload`：不自动确认或取消，不做 MAIN world 覆写，不调用 debugger `sendCommand`；对可静态识别的内联处理器/javascript: 链接/beforeunload 声明返回 `native-dialog-required`；运行中真正弹出的原生框依赖工具说明/系统提示要求模型转 `task_request_handover` 或手动处理。
- 文件上传：不提供上传工具；file input 在点击/按键路径返回 `file-upload-requires-handover`，填写/选择路径返回 `unsupported-control` 并提示接管或手动选择；不读取本地路径/文件内容。
- 拖拽、右键、复杂富文本编辑器（ProseMirror/Slate/Lexical/Quill/CodeMirror/Monaco/Ace）、Canvas：返回 `unsupported-interaction`；`page_click` 仍升级为 pointer + mouse + focus + 元素中心坐标序列，不提供拖拽/右键工具。
- iframe/frame 与 closed shadow root：维持快照排除与 manifest 权限边界；显式 iframe 目标或 iframe 选择器返回 `iframe-unsupported`，shadow 深穿透选择器返回 `closed-shadow-root-unsupported`，提示接管或手动。
- 不新增 manifest 权限、`all_frames`/frameId 协议或 Chrome-only 调试自动化；Chrome/Firefox 行为一致。

### 8. 遗留 page_click 安全检查（修订快照 ADR）

- selector/xpath/text 兼容路径在点击前执行与 ref 路径一致的动作前等待与安全检查（含 inert）：disabled/aria-disabled/fieldset（含第一个 legend 豁免）、可见性（display/visibility/尺寸）、`pointer-events`、`scrollIntoView` 后 `elementFromPoint` 遮挡与稳定等待；不做 ref 身份校验，失败原因结构化并在结果中标记 `legacy: true`。目标只在动作开始时解析一次，等待中不切换元素。
- ref 路径的身份校验、失效原因（`no-snapshot`/`invalid-ref`/`stale-ref`/`navigated`/`not-found`/`detached`/`identity-changed`）与动作等待失败原因（`disabled`/`inert`/`hidden`/`pointer-events`/`occluded`/`unstable` 等，带 `timeout`/`elapsedMs`）保持明确、fail closed。

## 测试与验收

- 测试通过 Page tool runtime、Content action DOM/等待集成、工具层 schema/元数据、系统提示与 Playwright 扩展 E2E 多层覆盖。
- 新增工具或参数需保持 sideEffect、风险等级、只读/站点策略、确认/preflight、结果敏感与不可信包裹契约，并同步中英文案（如涉及 UI）与 ADR。
- 发布前执行全量单测/覆盖率、类型检查、lint、manifest 测试、Chrome/Firefox 构建与包大小、全量 Playwright E2E、Firefox smoke。

## 后果

- 模型可以在明确目标与稳定 ref 下完成表单交互；短暂禁用/动画/遮罩由自动等待吸收，真实不可操作以最后阻塞原因超时失败且不误点。
- 页面读取与动作结果不再被无谓确认打断，但敏感数据外发、站点策略与不可信内容包裹照旧生效；`includeSnapshot` 不会造成低敏感工具夹带敏感快照外发。
- 快照语义修正减少同名/错名目标；只读语义等待仅在唯一匹配时生效，写操作仍坚持具体 ref。
- 原生对话框、上传、拖拽、复杂编辑器、Canvas、iframe、closed shadow 的边界说明仍受浏览器隔离限制；工具说明/系统提示与结构化错误共同要求模型转接管。
- 历史文档中“新快照旧 ref 全失效”“50 节点全局失效”“`dom-changed`”描述已由本修订取代，后续实现与测试以本 ADR 及快照 ADR 修订版为准。
