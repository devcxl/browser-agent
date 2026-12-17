# 页面交互工具、动作分级与高级交互降级边界

**状态：已接受（2026-12-16）。**

关联：Spec #483、实现工单 #484–#490；相关 ADR `2026-12-13-element-snapshot-refs.md`（本 ADR 修订其遗留点击路径与快照字段）、`2026-12-12-tool-side-effects-and-read-only.md`、`2026-12-12-plan-approval.md`、`2026-12-12-site-policy.md`、`2026-12-13-handover-requests.md`、`2026-12-15-cross-site-readonly-resume-and-new-tab-follow.md`。

## 背景

原页面能力只有读取、快照、窗口滚动、ref 点击与截图；常见表单填写、选择、键盘、悬停、元素等待、内部容器滚动与页面级导航缺失。同时只读页面工具被标成 high 逐次确认、`page_click` 的 selector/xpath/text 旧路径绕过了点击安全问题、敏感字段无硬拦截、高级交互边界未明确。

## 决策

### 1. 工具与定位契约

- 新增原子 `page` 类工具：`page_type`（replace/append/clear）、`page_select`（原生 select/checkbox/radio）、`page_press_key`、`page_hover`、`page_wait`、`page_navigate`、`page_history`（back/forward/reload）；扩展 `page_scroll` 支持内部滚动容器（`ref` 优先，取自身或最近可滚动祖先，无则 window，保留 `targetSelector` 兼容）。
- `page_type` / `page_select` / `page_press_key` / `page_hover` 只接受最新 `page_snapshot` 的 `ref`，不提供 selector/xpath/text；`page_wait` 只读，可用 `ref` 或 `selector`；所有页面工具只作用于显式网页操作目标、本轮 @ 选择标签或本 run 新开标签，不回落活动标签页。
- 写入使用原生原型 setter / contenteditable 文本赋值并派发 `input`/`change`，兼容 React/Vue 受控输入；整段写入而非逐字模拟。结果只返回低敏摘要（目标、模式、长度、布尔/耗时），绝不回显输入或选项文本。
- `page_navigate` / `page_history` 由后台发起并等待：整页导航等待标签 `complete` 与内容脚本可用时的 DOM 稳定确认；SPA 历史等待 URL 变化与 DOM 短暂稳定，不等待网络空闲。默认 15s、上限 30s，超时返回 `navigation-timeout` 且不伪报成功；成功后旧 ref 全部失效并要求重新快照。接入既有预期导航、跨站只读续跑、页面目标核验与权限指纹规则。

### 2. 快照元数据（修订快照 ADR）

- 在 `{ref, role, name, tag, bbox, disabled, visible}` 基础上增加 `editable`、`inputType`、`readOnly`、`hasValue`（布尔）、`checked`、`selected`、`options` 摘要（`value`/`label`/`selected`，限 50 项/100 字符，标记截断）。
- 绝不读取或返回 input/textarea/contenteditable 当前值；可访问名称也不再用可编辑控件的 `textContent`。
- 覆盖范围保持顶层文档 + open shadow root，整体排除 iframe/frame，不开放 closed shadow root。

### 3. 动作分级、参数级升级与只读

- 默认元数据：`page_hover`/`page_wait`/`page_scroll` 为 `low`/`none`/免确认；`page_type`/`page_select`/`page_press_key`（普通键）为 `medium`/`write`；`page_press_key` 的 Enter/提交类组合通过 `ToolDefinition.resolveRiskLevel` 参数级升级为 `high`（`requiresPreflight`、逐次确认，已批准计划不能覆盖）；`page_click` 保持 `high`/`write`/逐次确认 + preflight；`page_navigate`/`page_history` 为 `medium`/`navigation`；只读模式继续拒绝所有非 `none` 工具。
- Guardrail 对单次调用取默认风险与参数升级风险的最大值（fail closed）；审批层在 medium 因站点策略或可疑内容触发确认时同样调用 `preflight` 展示受影响对象。Preflight 不包含输入文本。
- 页面读取类工具（`page_read_content` / `page_read_markdown` / `page_read_many` / `page_take_screenshot` / `page_read_selection`）统一为 `low`/`none`/免逐次确认，保持 `resultSensitivity: sensitive`、站点策略、数据外发授权、suspicious 标记与不可信内容包裹；`page_view_markdown` 保持 `low`/`navigation`。
- 普通字段输入文本仍按现有工具参数持久化到会话历史/ToolBubble 供审计，但不进入工具结果、运行摘要或额外日志；敏感字段因硬拒绝不会保存。

### 4. 敏感字段硬拒绝

- `page_type`/`page_select`/`page_press_key`（以及点击边界）识别敏感字段：`input[type=password]`、敏感 autocomplete（`current-password`/`new-password`/`one-time-code`/`cc-*` 等）、name/id/aria-label/placeholder/关联 label 中的密码/验证码/OTP/支付/银行卡/信用卡/CVV/CVC/有效期/身份证/SSN 等关键词。
- 命中时返回 `sensitive-field`，不读取现值、不执行操作、不进入逐次确认；YOLO 也不能绕过，提示调用 `task_request_handover` 或用户手动填写。

### 5. 高级交互降级边界

- 原生 `alert`/`confirm`/`prompt`/`beforeunload`：不自动确认或取消，不做 MAIN world 覆写，不调用 debugger `sendCommand`；对可静态识别的内联处理器/javascript: 链接/beforeunload 声明返回 `native-dialog-required`；运行中真正弹出的原生框依赖工具说明/系统提示要求模型转 `task_request_handover` 或手动处理。
- 文件上传：不提供上传工具；file input 在点击/按键路径返回 `file-upload-requires-handover`，填写/选择路径返回 `unsupported-control` 并提示接管或手动选择；不读取本地路径/文件内容。
- 拖拽、右键、复杂富文本编辑器（ProseMirror/Slate/Lexical/Quill/CodeMirror/Monaco/Ace）、Canvas：返回 `unsupported-interaction`；`page_click` 仍升级为 pointer + mouse + focus + 元素中心坐标序列，不提供拖拽/右键工具。
- iframe/frame 与 closed shadow root：维持快照排除与 manifest 权限边界；显式 iframe 目标或 iframe 选择器返回 `iframe-unsupported`，shadow 深穿透选择器返回 `closed-shadow-root-unsupported`，提示接管或手动。
- 不新增 manifest 权限、`all_frames`/frameId 协议或 Chrome-only 调试自动化；Chrome/Firefox 行为一致。

### 6. 遗留 page_click 安全检查（修订快照 ADR）

- selector/xpath/text 兼容路径在点击前执行与 ref 一致的检查：disabled/aria-disabled/fieldset（含第一个 legend 豁免）、可见性（display/visibility/尺寸）、`pointer-events`、`scrollIntoView` 后的 `elementFromPoint` 遮挡；不做 ref 身份校验，失败原因结构化并在结果中标记 `legacy: true`。
- ref 路径的身份校验、失效原因（`no-snapshot`/`invalid-ref`/`stale-ref`/`dom-changed`/`navigated`/`not-found`/`detached`/`identity-changed`）保持不变。

## 后果

- 模型可以在明确目标与最新 ref 下完成表单交互；页面读取不再被无谓确认打断，但敏感数据外发与站点策略照旧生效。
- 敏感字段和高级交互的失败是可预测的结构化降级，而不是猜 selector/脚本或伪报成功。
- 原生对话框的通用拦截仍受浏览器隔离限制，无法保证静态识别所有动态处理器；工具说明/系统提示与结构化错误共同要求模型转接管。
- 测试通过 Page tool runtime、Content action DOM 与 Playwright 扩展 e2e fixture 三层覆盖；新增工具需保持 sideEffect/风险快照与双语/文档同步。
