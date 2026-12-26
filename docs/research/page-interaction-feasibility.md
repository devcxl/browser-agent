# 高级网页交互的浏览器扩展可行性与限制

关联：wayfinder 工单 #481（父地图 #477）、ADR `docs/adr/2026-12-13-element-snapshot-refs.md`、`docs/adr/2026-12-13-handover-requests.md`。

> 证据标记：**[文档]** = 官方文档/规范/仓库代码明确写出；**[推断]** = 由文档与实现推出的结论；**[需实验]** = 需在真实 Chrome/Firefox 站点做最小实验才能定论。本文未改生产代码。

## 0. 结论速览

| 能力                                  | 判断               | Chrome / Firefox        | 依赖                                       | 最小路径                                                                                               |
| ------------------------------------- | ------------------ | ----------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 简单按钮点击（现有 `page_click`）     | 可行               | 双端                    | 无                                         | 保持 ref 安全模型，补齐 pointer 事件序列与坐标                                                         |
| 受控 input/textarea 填写              | 可行（需实验）     | 双端                    | 无                                         | 原生 setter + 合成 `input`/`change`                                                                    |
| 键盘事件 / 组合键                     | 部分可行           | 双端                    | 无                                         | 先 `focus()`，派发 `keydown/keyup`；浏览器级快捷键不可合成                                             |
| 拖拽（pointer 库）                    | 部分可行（需实验） | 双端                    | 无                                         | `pointerdown/move/up` + 鼠标事件序列                                                                   |
| 原生 HTML5 drag & drop                | 受限               | 双端                    | 无                                         | 仅能对直接监听 `drop` 的页面做合成 drop；无法发起可信原生 drag                                         |
| 右键自定义菜单                        | 部分可行           | 双端                    | 无                                         | 派发 `contextmenu`；浏览器原生菜单不可控                                                               |
| iframe 内定位/操作                    | 需扩展协议         | 双端                    | 改 content script（`all_frames`）+ frameId | `tabs.connect({frameId})` / `scripting` 注入；需改 ADR                                                 |
| closed shadow root                    | 需实验             | Chrome/Firefox 路径不同 | 无/专用 API                                | Chrome `dom.openOrClosedShadowRoot`；Firefox `element.openOrClosedShadowRoot`（需实验）                |
| 文件上传（构造 `File`）               | 可行（有限制）     | 双端（需实验）          | 无                                         | `new DataTransfer()` + `items.add(File)` 赋给 `input.files`                                            |
| 文件上传（读任意本地文件/打开选择器） | 不可行，需用户     | 双端                    | 用户手势                                   | `showPicker()` 需 transient activation；任意路径只能用户选择或 Chrome debugger `DOM.setFileInputFiles` |
| 原生 `alert`/`confirm`/`prompt` 拦截  | 默认不可行         | 双端                    | —                                          | isolated world 覆盖无效；MAIN world 覆盖仅部分可用；Chrome 可选 debugger 接管                          |
| `beforeunload` 对话框响应             | 默认不可行         | 双端                    | —                                          | 只能观测/请用户确认；Chrome debugger 可接管；Firefox 无扩展 debugger API                               |
| 可信输入（`isTrusted=true`）          | 不可行（普通扩展） | Chrome 仅 debugger      | `debugger`                                 | CDP `Input.*`（Chrome，带调试警告条）；Firefox 只能接管                                                |

## 1. 原生对话框（`alert` / `confirm` / `prompt` / `beforeunload`）

**文档事实**

- content script 运行在 isolated world（Chrome）或 Xray 视图（Firefox），与页面 JS 上下文隔离；页面重定义 `window.confirm` 时 content script 看到的是原始版本，反向亦然，页面看不到 content script 的属性。[文档：MDN Content scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts)、[Chrome Content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)
- `beforeunload` 对话框由浏览器根据页面处理器调用 `preventDefault()`（或 legacy `returnValue`）触发；现代实现要求页面有 sticky activation，只显示浏览器通用文案，且不保证触发（移动端等）。[文档：MDN beforeunload](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event)
- 扩展在 Chrome 可用 `optional_permissions` 中的 `debugger` 附加标签页，通过 CDP `Page.javascriptDialogOpening` / `Page.handleJavaScriptDialog` 接管对话框、`Page.setInterceptFileChooserDialog` 拦截文件选择；附加期间浏览器窗口显示“正在调试”警告条且用户可点取消终止会话。[文档：Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)、[CDP Page](https://chromedevtools.github.io/devtools-protocol/tot/Page/)
- 仓库当前在 Chrome 可选权限里已有 `debugger`，但 adapter/proxy 只暴露 `getTargets/attach/detach`，尚未接 `sendCommand`；Firefox adapter 明确不支持 `debugger` API（`src/adapters/firefox-adapter.ts:426`、`src/background/proxies/debugger-proxy.ts`）。[文档：仓库代码]

**推断与需实验**

- **isolated world 覆盖无效**：在 content script 里改 `window.alert/confirm/prompt` 不会影响页面自己调用的函数，因为两者 JS 全局对象隔离。[推断]
- **MAIN world 注入**（`world: "MAIN"`，Chrome 111+/Firefox 128+，见 [MDN content_scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_scripts)；本仓库 Firefox 最低 140 满足）在 `document_start` 覆盖 `window.alert/confirm/prompt` 是最不依赖额外权限的方案。局限：[推断]/[需实验]
  - 覆盖必须早于页面脚本且页面未提前保存原函数引用；SPA 动态加载仍可能绕过；
  - `confirm`/`prompt` 是同步 API，覆盖函数无法“等待”用户在侧栏异步决定；只能立即返回预设值或回退到原函数（弹原生框）。可用于记录/上报“页面要弹框了”，由模型随后发接管请求；
  - 会改变页面行为且可被页面检测/反制，属于侵入式方案。
- **`beforeunload`**：内容脚本/MAIN world 可以监听事件并记录“页面将弹确认框”；但浏览器原生对话框的接受/取消、以及扩展发起导航时是否绕过该对话框，需在 Chrome/Firefox 实测。[需实验] 可靠处理只有：Chrome debugger（`Page.javascriptDialogOpening`，注意 Firefox 缺失且警告条影响体验）或默认为用户接管。
- 现有接管机制（`task_request_handover`，ADR `2026-12-13-handover-requests.md`）已经能承载“请用户在当前页处理弹框/确认后继续”，且取消/超时后拒绝写操作，语义安全。

**建议**：默认把原生对话框归入「不可行 -> 接管」；可先做“MAIN world 观测 + 接管请求”最小实验，不要承诺自动应答。若产品接受 Chrome-only 的调试警告条，再单独评估 debugger 模式（仓库 ADR 当前明确“不引入 debugger”）。

## 2. 文件上传（`<input type="file">`）

**文档事实**

- `input.files` 返回 `FileList`；可用 `new DataTransfer()` 构造并填充 `File`，再把 `dt.files` 赋给 `input.files`，然后派发 `change`。`DataTransferItemList.add(file)` 在合成 `DataTransfer` 上是否可写跨浏览器需实验（MDN 注明拖拽期间仅 `dragstart` 可写，合成对象是常见惯用法但须实测）。[文档：MDN DataTransfer](https://developer.mozilla.org/en-US/docs/Web/API/DataTransfer/DataTransfer)、[DataTransferItemList.add](https://developer.mozilla.org/en-US/docs/Web/API/DataTransferItemList/add)、[HTMLInputElement.files](https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/files)
- `<input type="file">` 的 `value` 只能设为空字符串来清空，不能通过 `value` 写入任意文件路径（HTML 规范对 file 输入值的限制）。[文档：WHATWG HTML](https://html.spec.whatwg.org/multipage/input.html#dom-input-value)、[MDN HTMLInputElement.value](https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/value)
- `showPicker()` 需要 transient user activation，否则抛 `NotAllowedError`；跨域 iframe 中除 file/color 外抛 `SecurityError`。[文档：MDN showPicker](https://developer.mozilla.org/en-US/docs/Web/API/HTMLInputElement/showPicker)
- 扩展不能读取任意本地文件路径：没有通用文件系统读取权限；内容脚本生成的 `File` 只能来自扩展资源、内存数据或用户选择/授权。Chrome debugger 的 CDP `DOM.setFileInputFiles` 可按路径设置，但需要 `debugger` 权限且属于高敏感能力。[文档：CDP DOM](https://chromedevtools.github.io/devtools-protocol/tot/DOM/)

**推断/需实验**

- **能做的**：content script 用 `DataTransfer` 构造内存中的 `File`（例如模型生成的小文本/图片/CSV，或读取扩展打包资源）并赋给 `input.files` + 派发 `input`/`change`；需验证 Chrome/Firefox 对 `dt.items.add(new File(...))`、React/Vue 上传组件监听 `change` 的兼容性。[需实验]
- **不能做的**：替用户选择本地磁盘上的任意文件、静默上传用户本地文件、伪造选择器手势。真实本地文件必须由用户通过系统选择器选择（接管），或让用户/扩展显式授权后由用户操作。
- 安全建议：文件内容外发属于敏感数据；默认不读取/不回显文件内容；工具结果只返回文件名/大小/是否成功；`confirm` + preflight 说明目标 input 与文件来源；禁止由模型传入绝对路径（Chrome debugger 路径能力不应默认开放）；必要时单独做成“构造测试文件上传”的受限工具，真实文件走 handover。

## 3. 拖拽、右键与合成事件

**文档事实**

- `dispatchEvent()` 产生的事件 `isTrusted=false`；`HTMLElement.click()` 触发的 `click` 同样 `isTrusted=false`。[文档：MDN isTrusted](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)
- `DataTransfer.files` 只在 `dragstart`/`drop` 处理器的数据存储可读；`DataTransferItemList.add` 在拖拽期间仅 `dragstart` 可写。[文档：MDN DataTransfer.files](https://developer.mozilla.org/en-US/docs/Web/API/DataTransfer/files)、[DataTransferItemList.add](https://developer.mozilla.org/en-US/docs/Web/API/DataTransferItemList/add)
- 仓库当前 `dispatchClick` 仅派发 `mouseover/mousedown/mouseup/click`，无坐标、无 `pointer*` 事件、无焦点处理（`src/content/simulate-click.ts`）。[文档：仓库代码]

**推断/需实验**

- 合成 `DragEvent`/`PointerEvent`/`MouseEvent` 对**直接监听 DOM 事件**的页面通常有效（React/Vue 自定义拖拽、dnd-kit 等 pointer 事件库、地图/画布组件可能还需匹配指针 id/坐标/按钮状态）；但：
  - 浏览器不会为不可信事件启动原生 HTML5 拖拽会话，也不会产生可信的默认动作（如原生右键菜单、拖拽文件到系统）；依赖 `isTrusted` 或浏览器内部拖拽状态机的站点会失败。
  - 合成事件不自动设置 pointer capture、不自动产生 mouse 兼容事件与 hover/focus；需要显式按序派发并匹配 `clientX/clientY/buttons/pointerId`。
- 右键：派发 `contextmenu`（`bubbles:true, cancelable:true`）可触发网页自定义右键菜单（Google Docs、地图等），但**不能**打开/操作浏览器原生上下文菜单；`browser.menus` API 只允许扩展增加自己的菜单项，不能代点页面菜单。
- HTML5 drag 的可行替代：对拖拽列表优先尝试“点击/键盘选择 + 目标点击”或 pointer 事件模拟；必须在真实站点验证 `isTrusted` 检查和目标库行为。
- 建议：升级仿真点击为完整序列（`pointerover/pointerdown/mousedown/focus/pointerup/mouseup/click`，带坐标、`bubbles`、`composed`、合理 `button/buttons`），坐标取元素中心；并在结果中说明「合成事件可能不被站点接受」。不要声称 100% 覆盖原生拖拽/右键菜单。

## 4. iframe / 跨文档 / closed shadow root

**文档事实**

- 清单 `content_scripts` 默认 `all_frames: false`，仅注入顶层 frame；`all_frames: true` 才逐 frame 匹配 URL（`about:blank`/`data:`/`blob:` 需 `match_about_blank` 或 `match_origin_as_fallback`）。`tabs.connect(tabId, {frameId/documentId})` 可连指定 frame，`scripting.executeScript` 支持 `allFrames/frameIds/documentIds`，需要 `scripting` 权限和 host 权限。[文档：MDN content_scripts](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_scripts)、[tabs.connect](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/connect)、[Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting)
- 浏览器禁止扩展向特权页面/受限域（`chrome.google.com`、`addons.mozilla.org`、PDF 查看器等）注入内容脚本。[文档：MDN Content scripts #restricted domains]
- `Element.shadowRoot` 对 closed shadow root 返回 `null`；`chrome.dom.openOrClosedShadowRoot(el)`（Chrome 88+）可返回 closed root；Firefox 等效为 `element.openOrClosedShadowRoot`（Firefox 63+，BCD 注释），其是否在 content script isolated world 直接可调用需实验。[文档：MDN Element.shadowRoot](https://developer.mozilla.org/en-US/docs/Web/API/Element/shadowRoot)、[Chrome dom API](https://developer.chrome.com/docs/extensions/reference/api/dom)、[MDN dom.openOrClosedShadowRoot](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/dom/openOrClosedShadowRoot)、[BCD](https://github.com/mdn/browser-compat-data)
- 仓库当前：无 `all_frames`、无 `scripting`、无 `webNavigation` 权限；`ContentBridge.sendToContent(tabId, ...)` 不带 `frameId`，固定连顶层 frame；快照 ADR 明确整体排除 iframe（同源与跨域），并跳过 closed shadow root（`wxt.config.ts`、`src/background/content-bridge.ts`、`src/content/element-snapshot.ts`、`src/content/index.ts`）。[文档：仓库代码]

**推断/需实验**

- **iframe**：同一个 tab 内每个 frame 独立拥有文档与 content script 实例；顶层脚本不能读跨域 iframe 的 `contentDocument`（安全模型拒绝），同源 iframe 从顶层脚本直接访问也可能因 isolated world / Firefox Xray 出现差异，需实测，不宜作为主路径。正确路径是 `all_frames` 注入 + 在消息协议和 ref 中加入 frame 标识（`frameId`/`documentId`），由背景按 frame 路由；frame 内导航/重排会使旧 ref 失效，应纳入现有 fail-closed 失效逻辑。权限上 `<all_urls>` host 权限已覆盖内容脚本注入；若用 `scripting.executeScript` 还需加 `scripting` 权限，枚举 frame 通常需 `webNavigation.getAllFrames`（需 `webNavigation` 权限）或让各 frame 主动上报 `runtime.getFrameId()`。
- **closed shadow root**：如果 Chrome/Firefox 的扩展专用 API 在 content script 可用，则技术上可读/定位 closed root 内元素，不再需要 MAIN world monkeypatch；但这**打破页面刻意设置的封装边界**，且快照/事件/样式行为需重新验证（closed 内部元素的 `composedPath` 会重定向、焦点与事件目标语义不同）。需产品与安全拍板是否允许；`input`/`video` 等 UA 内置 shadow root 仍可能拿不到。
- 结论：iframe 属于「需额外协议改造 + 兼容实验」，closed shadow root 属于「需实验 + 需 HITL 决定是否开放」。

## 5. 受控输入与复杂组件

**推断/需实验（前端社区成熟实践，非扩展标准保证）**

- **React/Vue 受控 input/textarea**：直接 `el.value = x` 会被 React 的内部 value tracker 记录为已见过的值，随后派发 `input` 可能不触发 `onChange`。惯用做法：从原型取原生 setter（`HTMLInputElement.prototype` / `HTMLTextAreaElement.prototype` 的 `value` descriptor）设置值，再派发冒泡的 `input`（可用 `InputEvent`，带 `inputType`），必要时补 `change`（失焦/提交时）与 `blur`/`focus` 事件。需在 React 18/19、Vue 2/3 上验证。
- **checkbox/radio/select**：用对应原型 setter 设置 `checked`/`value`，再派发 `input`（checkbox/radio）与 `change`；`select` 需触发 `change`；原生 `<select>` 可这样操作，自定义 select 不行。
- **contenteditable / 富文本编辑器**：`textContent`/`innerHTML` 修改 + `input` / `beforeinput` 事件对简单编辑器有效；ProseMirror/Slate/Lexical/Quill/CodeMirror/Monaco 有各自事务/状态层，直接改 DOM 常被忽略或回滚，需按各编辑器事件/命令模拟，或优先 `insertText`、键盘事件模拟。建议列为逐站点实验，不作为通用能力承诺。
- **自定义 select/combobox**：ARIA `combobox`/`listbox`/`option` 多为点击触发器后渲染 portal（挂到 body 或 shadow root），没有可写的 `value`。可靠方式是：`page_snapshot` -> 点击触发器 -> 重新快照 -> 点击/键盘选择选项；虚拟列表需先过滤/滚动。快照后 DOM 变化要重新快照（与现有 ADR 失效策略一致）。
- **已知坑**：IME 组合事件（`compositionstart/update/end`）可能被编辑器当作未提交文本，直接设最终值通常更稳；防抖/自动提交会在输入中途发请求或改 DOM（可能让 ref 失效）；受控组件状态更新是异步的，填写后需等待并校验（`el.value` / 可访问文本），但不要把敏感值回传对话；密码管理器/自动填充可能覆盖或触发额外 change，密码/支付/验证码字段不应由模型代填，坚持 handover。
- 仓库建议：新增 `page_fill`（ref + 文本，必要时 `submit`/`append` 选项）而不是让模型拼 JS；填写前沿用 ref 安全检查；结果只返回成功/校验状态和脱敏摘要；对 `type=password`、支付卡字段直接拒绝并建议接管。

## 6. 键盘与快捷键

**文档事实/推断**

- 合成 `KeyboardEvent`（`key/code/modifiers/bubbles/composed`）`isTrusted=false`，只会被页面 JS 监听器看到，不会触发浏览器默认动作（Tab 焦点移动、Enter 表单提交、Space 滚动、浏览器/系统快捷键等）；是否被页面接受取决于页面是否检查 `isTrusted` 或使用原生按键状态。[文档：MDN isTrusted] / [推断]
- 必须先 `el.focus()` 并确认 `document.activeElement`（跨 shadow root 时用 `shadowRoot.activeElement` 链）；否则快捷键处理器可能挂在目标元素上收不到事件。
- 扩展级快捷键由 `commands` 清单声明；已被浏览器占用的组合（如 `Ctrl+P`）无法覆盖，用户只能在浏览器快捷键页修改；Chrome 不支持编程改快捷键，Firefox 支持 `commands.update`。[文档：MDN commands](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/commands)
- 若页面需要可信键盘输入（canvas 应用、游戏、依赖浏览器默认行为的控件），普通扩展无法生成 `isTrusted=true`；Chrome debugger CDP `Input.dispatchKeyEvent` 可发送更接近真实输入的事件（需实测 `isTrusted` 与警告条代价），Firefox 无扩展 debugger 等价 API。

**建议**：提供受限的 `page_press_key`（只允许页面级按键，禁止浏览器/系统保留组合如 `Ctrl+L/T/W/N`、`Meta+Q` 等；先聚焦、校验、可选 `text` 通过输入事件写入）；把组合键冲突和可信输入风险写进工具说明与确认文案；高风险快捷键操作走确认。

## 6.1 与仓库现状的对应差距

- 已有：`page_snapshot`（顶层文档 + open shadow root，排除 iframe）、`page_click`（ref 校验/遮挡检查 + 简单 mouse 事件序列）、`page_scroll`、`page_get_*`、接管请求元工具。
- 缺失：受控输入填写、键盘/组合键、文件上传、拖拽/右键、closed shadow root 访问、iframe 路由、原生对话框观测/处理。
- 权限现状：`host_permissions: ["<all_urls>"]`、`tabs`、`storage` 等已具备；无 `scripting`、`webNavigation`；Chrome 可选 `debugger`（仅 attach/detach RPC，无 `sendCommand`），Firefox 无 debugger。WXT content script 默认只注入顶层 frame 且无 `run_at: document_start`；要早期 MAIN world 覆盖需新增脚本入口与清单配置。
- 兼容性约束：Firefox 最低 140 支持 `content_scripts.world=MAIN`（128+）与 `scripting`（102+）；但 Firefox 没有 `chrome.debugger` 等价 API，且 `dom.openOrClosedShadowRoot` 与 Chrome 形态不同，需要适配层差异探测。

## 7. 对仓库的落地建议与实验顺序

1. **无需新权限、可优先做**：增强 `page.simulateClick` 事件序列（pointer + mouse + 坐标 + composed）；新增受控填写与键盘工具（先做单元测试 + 真实站点最小实验）。
2. **协议改造（中等）**：iframe 支持需改 content script（`all_frames`、`match_about_blank`/`match_origin_as_fallback`）、消息桥接加 `frameId/documentId`、快照 ref 加 frame 维度并更新 ADR；单独立项，不建议与其它能力捆绑。
3. **最小实验清单**：
   - E1：真实 Chrome/Firefox 页验证 closed shadow root 的 `dom.openOrClosedShadowRoot` / `element.openOrClosedShadowRoot` 在 content script 中可用性。
   - E2：React 18/19、Vue 3 受控 input、contenteditable（ProseMirror/Lexical）原生 setter + `InputEvent` 成功率；IME 与密码管理器干扰。
   - E3：`new DataTransfer()` + `File` 赋给 `input.files` + `change` 的双端兼容与常见上传组件（Ant Design/Element/原生表单）。
   - E4：pointer 拖拽库（dnd-kit 等）与原生 HTML5 drag 的合成事件成功率；`contextmenu` 自定义菜单。
   - E5：MAIN world 在 `document_start` 覆盖 `alert/confirm/prompt` 与观测 `beforeunload` 的效果；Chrome debugger `Page.handleJavaScriptDialog` / `Input.dispatchKeyEvent` / `DOM.setFileInputFiles` 的警告条与生命周期。
   - E6：`all_frames` + `tabs.connect({frameId})` 对同源/跨域 iframe 的路由与 ref 失效验证。
4. **保持 fail-closed**：所有新交互继续沿用 ref 安全校验与接管语义；失败时要求重新快照或转为接管，不猜测替代元素。

## 8. 需 HITL 拍板的开放问题

1. **是否引入 Chrome-only debugger 模式**处理原生对话框/可信输入/文件选择？代价是调试警告条、商店审核与隐私敏感度、且 Firefox 无对等能力（当前 ADR 明确不引入）；还是坚持双端一致、统一转接管？
2. **closed shadow root** 是否开放读取/操作？Chrome/Firefox API 可用性实验通过后，是否接受打破组件封装边界（需更新快照 ADR）。
3. **文件上传边界**：只允许模型构造小文件/扩展资源，还是允许用户选择本地文件后由代理继续表单流程？真实本地文件是否一律 handover？绝不向模型暴露绝对路径或文件内容？
4. **iframe 支持范围**：是否投入协议改造支持跨域 iframe，还是维持 ADR 的“iframe 由用户手动完成”？若支持，先做同源还是跨域，ref 稳定性与安全边界如何定义？
5. **原生对话框策略**：默认一律接管，还是允许 MAIN world 覆盖（含同步返回预设值）作为 best-effort？如何避免误判/打断正常页面流程？
6. **敏感输入策略**：`page_fill` 是否禁止 password/支付/验证码字段？结果是否需要脱敏及何种确认级别？
7. **快捷键安全清单**：允许页面级哪些按键/组合、禁止哪些浏览器保留组合？是否接受“合成键盘无法驱动浏览器默认行为”的产品限制？

## 9. 主要来源

- MDN：Content scripts / content_scripts manifest / ExecutionWorld / tabs.connect / commands / beforeunload / isTrusted / shadowRoot / openOrClosedShadowRoot / showPicker / DataTransfer / DataTransferItemList.add / HTMLInputElement.files / HTMLInputElement.value
- Chrome Developers：Content scripts / scripting API / debugger API / dom API
- WHATWG HTML：input value/files、DnD data store；Chrome DevTools Protocol：Page.javascriptDialogOpening、Page.handleJavaScriptDialog、Page.setInterceptFileChooserDialog、Page.fileChooserOpened、DOM.setFileInputFiles、Input.dispatchKeyEvent/dispatchDragEvent
- MDN browser-compat-data：content_scripts.world（Chrome 111/Firefox 128）、all_frames、dom.openOrClosedShadowRoot
- 仓库：`wxt.config.ts`、`src/background/content-bridge.ts`、`src/adapters/{chrome,firefox}-adapter.ts`、`src/content/{element-snapshot,simulate-click}.ts`、`docs/adr/2026-12-13-element-snapshot-refs.md`、`docs/adr/2026-12-13-handover-requests.md`
