# 保留可交互原网页并与聊天并排：可行路径、官方证据与边界

> 调研工单：[#427 Chrome 与 Firefox 如何保留可交互的原网页并与聊天并排显示？](https://github.com/devcxl/browser-agent/issues/427)
> 所属地图：[#426 从悬浮聊天到三栏主界面：站点会话与设置交互规范](https://github.com/devcxl/browser-agent/issues/426)
> 日期：2026-12-14
> 口径：只整理官方文档、规范与仓库现状；不替人类选型。每项结论标注 `[官方]`、`[仓库]`、`[推断]` 或 `[待实测]`。

## 1. 问题拆解

地图要求“从网页悬浮聊天进入三栏主界面”，右栏必须是可以直接操作的原网页，保留登录、未提交表单和滚动位置，不能拿静态预览冒充正常路径；同时要支持地址导航与设置切换。问题因此不是“怎样在扩展里显示网页”，而是“怎样在不复制、不重载原文档的前提下，把聊天放在它旁边”。

### 1.1 判定维度

| 维度      | 判定问题                                                              |
| --------- | --------------------------------------------------------------------- |
| 原文档    | 右栏是否仍是用户原来那个标签页的同一个 `Document`，而不是新加载的副本 |
| 登录/表单 | 页面 Cookie、会话、未提交输入是否原样保留                             |
| 滚动      | 进入布局前后 `scrollY` / 内部滚动容器是否稳定                         |
| 地址导航  | 右栏是否能用浏览器原生地址栏导航，导航时聊天是否还能保留              |
| 设置切换  | 聊天侧进入设置时，右栏是否不被卸载或重载                              |
| 并排形态  | 是否能在同一个浏览器窗口内形成“左会话 / 中聊天 / 右网页”              |
| 双端      | Chrome 与 Firefox 是否都有可用的承载面                                |
| 受限页    | `chrome://`、商店页、PDF、`about:` 等页面上还能显示什么               |
| 生命周期  | 切 tab、导航、关窗、关面板后聊天与页面各自如何存活                    |

### 1.2 承载面

本文比较五类承载面。前三类是问题中明确列出的方向；第四类是 2026 年新增、直接针对“并排”的原生能力；第五类是“分窗”的常见实现。

| 代号 | 承载面                | 一句话                                                                  |
| ---- | --------------------- | ----------------------------------------------------------------------- |
| A    | 原标签页内布局        | content script 在页面里画悬浮层，或给页面让出位置                       |
| B    | 扩展页嵌入原站点      | 扩展页/侧栏里用 `<iframe>` 加载目标站点                                 |
| C    | 浏览器原生侧栏        | Chrome `sidePanel` / Firefox `sidebar_action`，聊天在侧栏，页面仍在 tab |
| D    | 浏览器原生 Split View | 同一窗口内两个 tab 并排；聊天是一个扩展页 tab，页面是原 tab             |
| E    | 独立窗口              | `windows.create` 打开聊天窗口，原页面留在原窗口                         |

## 2. 路径 A：原标签页内布局

### 2.1 现有实现是“悬浮覆盖”，不是“并排分栏”

仓库当前的浮动聊天是 content script 创建 closed shadow root，面板内用 iframe 加载扩展自己的 `sidepanel.html?embedded=1`，固定/可调宽度覆盖在页面上；面板关闭只隐藏，不销毁 iframe，以保留聊天上下文。`[仓库]`

- 入口与面板：`src/content/floating-widget/index.ts`、`src/content/floating-widget/widget.ts`、`src/content/floating-widget/panel.ts`。
- 面板宽度约束：`src/shared/panel-width.ts`，最小 320px、最大 720px、默认 420px。
- 既有 ADR 明确选择“iframe 加载扩展页”，而不是在 content script 内重挂 React 或重写轻量聊天：`docs/adr/2026-07-19-floating-entry-iframe.md`。
- 既有 PRD 也把它描述为“手机大小面板”覆盖在页面之上，而不是把页面挤到右栏：`docs/prd/floating-chat-entry.md`。

因此 A 的现状是 A1“悬浮覆盖”。还有一个未实现的变体 A2“页面内停靠”：给 `html/body` 加右边距或改变页面宽度，让页面真正让出一列。A2 仍然使用同一个文档，但对任意站点改布局，风险显著高于悬浮层，仓库目前没有实现。`[仓库]` `[推断]`

### 2.2 对硬约束的满足情况

| 维度       | A1 悬浮覆盖                                                                                    | A2 页面内停靠（未实现）                            |
| ---------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 原文档     | 保留；面板是页面上的固定层                                                                     | 保留                                               |
| 登录/表单  | 保留；不触碰页面表单与 Cookie                                                                  | 保留                                               |
| 滚动       | 视口不变，滚动位置通常不变；面板会遮住部分内容                                                 | 页面宽度改变，可能触发响应式重排与滚动锚定，需实测 |
| 地址导航   | 浏览器地址栏正常；但整页导航会卸载 content script 与面板，聊天 UI 需重新挂载；SPA 软导航可存活 | 同 A1                                              |
| 设置切换   | 面板内切换设置，页面不动                                                                       | 同 A1                                              |
| 单窗口并排 | 不是真正并排：面板覆盖页面，右栏只是被遮住后露出的页面区域                                     | 可以近似“页面让出一列”，但依赖改站点布局           |
| 双端       | Chrome / Firefox 同一套 content script 方案                                                    | 同 A1                                              |
| 受限页     | content script 不能注入的页面完全没有入口                                                      | 同 A1                                              |

A1 的关键优势是“页面视口完全不变”，所以滚动位置最稳；代价是它没有“右栏”，只是覆盖。A2 才有可能形成视觉上的右栏，但它要改页面布局，固定定位元素、全屏应用、带自身滚动容器的站点都可能被破坏，不能当作对任意站点的通用能力。`[推断]` `[待实测]`

### 2.3 权限与站点限制

- content script 依赖 host permissions；Chrome 用户可以把扩展权限收窄为“点击时”或指定站点，收窄后自动注入不会发生。`[官方]`（Chrome: Declare permissions / content scripts）
- Chrome 的 `<all_urls>` 只匹配允许的 scheme；`chrome://` 不能注入，`chrome.google.com` 等商店页也受限。`[官方]`（Chrome: Match patterns；Chrome FAQ “Can extensions modify chrome:// URLs?”）
- `activeTab` 也不授予 `chrome://` 页面。`[官方]`（Chrome: activeTab）
- Firefox 明确列出 `addons.mozilla.org`、`accounts.firefox.com` 等受限域；`about:debugging`、`about:addons`、阅读模式、`view-source`、PDF 查看器、扩展页都不能注入 content script。`[官方]`（MDN: Content scripts > Restricted domains / Limitations）
- `file://` 需要用户额外授权：Chrome 在扩展详情页打开“允许访问文件网址”；Firefox 153+ 需要“访问本地文件”。`[官方]`（MDN: Match patterns；Chrome: Declare permissions）

### 2.4 生命周期

content script 的生命周期跟随文档：整页导航会卸载，SPA 路由变化通常不卸载，页面被 discard 后内容丢失，扩展更新后已有 tab 通常要刷新才恢复注入。`[推断]` `[待实测]`

聊天会话本身存在扩展存储（IndexedDB / `ConfigStore`），面板重新挂载后可以恢复；但输入框草稿、面板内滚动位置、打开中的设置页这类 UI 状态是否恢复，取决于实现，当前没有跨导航保留的承诺。`[仓库]`

### 2.5 静态预览不能作为正常路径

截图、Readability 正文、DOM 快照都不保留登录、表单、滚动和交互，不能作为“右栏原网页”的正常路径；只能作为受限页面的只读降级。地图已明确排除“静态预览充当正常路径”，本文不把它列为候选。`[地图 #426]`

## 3. 路径 B：扩展页 iframe 嵌入原站点

### 3.1 机制

扩展页（独立 tab、侧栏页或弹窗页）里放一个 `<iframe src="https://target.example/">`，让目标站点在 iframe 中显示；聊天与 iframe 在同一个扩展页布局里并排。

### 3.2 为什么不能作为正常路径

1. **站点可以拒绝被嵌入。** `X-Frame-Options: DENY` 禁止任何 frame；`SAMEORIGIN` 只允许同源祖先；CSP `frame-ancestors` 会逐个检查所有祖先，不匹配就取消加载。扩展页的顶层 origin 是 `chrome-extension://` / `moz-extension://`，与站点不同源，因此大量站点会直接拒绝。`[官方]`（MDN: X-Frame-Options；CSP frame-ancestors）
2. **即使能显示，也不是原文档。** iframe 是新加载的文档，原 tab 的 DOM、未提交表单、滚动位置、页面内历史都不在同一个文档里。`[官方]`（HTML/浏览器文档模型；同源策略）
3. **跨源 DOM 不可读。** 扩展页不能直接读 iframe 内的 DOM、表单值、滚动位置；只能通过 `postMessage` 与站点配合，或依赖 content script 注入，能力远不如原 tab。`[官方]`（MDN: Same-origin policy）
4. **登录态不保证。** 对站点而言，iframe 是第三方上下文：Firefox 自 103 起默认按顶层站点分区第三方存储，Cookie 也可能被分区；Chrome 的第三方 Cookie 行为受版本、用户设置、企业策略和站点使用的分区 Cookie/Storage Access API 影响，不能假定“原 tab 已登录，iframe 也登录”。`[官方]`（MDN: State Partitioning；Privacy Sandbox: Third-party cookie restrictions）
5. **地址栏不是原生的。** 扩展页的地址栏是扩展 URL；站点导航需要在 iframe 内自建地址栏，且受跨源限制，无法像原 tab 一样读最终 URL / 历史。`[推断]`

结论：B 可以在少数允许嵌入、且不依赖第三方登录的站点上工作，但不能作为“保留可交互原网页”的正常路径。它只能作为“站点明确允许嵌入”的受限方案。`[官方]` `[推断]`

### 3.3 权限与安全边界

- host permissions 不能绕过 `X-Frame-Options` / `frame-ancestors`；这是响应头/浏览器安全策略，不是扩展权限问题。`[官方]`
- 扩展页若要被网页嵌入，需要 `web_accessible_resources`；但这是“网页嵌入扩展页”，与“扩展页嵌入站点”方向相反，不能解决站点拒绝被嵌入。`[仓库]` `[官方]`
- 在 iframe 上放 `sandbox` 会进一步限制表单、脚本、同源存储；放宽 sandbox 又会引入安全风险。`[推断]`

## 4. 路径 C：浏览器原生侧栏

### 4.1 Chrome：`sidePanel`

Chrome 的 `chrome.sidePanel` API 把扩展自己的页面放在浏览器侧栏，和主网页并排。`[官方]`（Chrome: sidePanel API）

关键事实：

- 需要 manifest `"permissions": ["sidePanel"]`；侧栏页面由 `"side_panel": { "default_path": ... }` 指定。`[官方]`
- Chrome 114+ 提供 API；`sidePanel.open()` 从 Chrome 116+ 开始，且只能在用户动作的响应中调用。`[官方]`
- 侧栏是扩展页，拥有全部 Chrome API 权限；它不是网页，也不是网页的 iframe。`[官方]`
- 可以配置为全局侧栏，或按 tab 启用/禁用；tab-specific 与 default 面板是不同实例。`[官方]`
- 全局侧栏在切换 tab 时可以保持打开；切到未启用侧栏的 tab 会隐藏/关闭，切回再显示。`[官方]`
- 侧栏显示在左侧还是右侧由 Chrome 设置决定；扩展只能通过 Chrome 140+ 的 `getLayout()` 读取 `side`，没有设置位置的 API。`[官方]`
- 同一窗口的侧栏是共享槽位：扩展可以用 `setOptions({ path })` 切换面板，但没有同时显示两个扩展侧栏的 API。文档用“Switch to a different panel”描述替换；具体与其他扩展面板的冲突行为需实测。`[官方]` `[推断]`

对硬约束：

- 原网页仍在原 tab，登录、未提交表单、原文档都保留。`[官方]` `[推断]`
- 侧栏停靠会占用浏览器窗口宽度，页面可视宽度变小，可能触发响应式重排；官方没有承诺滚动位置不变，必须实测。`[推断]` `[待实测]`
- 地址栏仍是浏览器原生地址栏，导航的是页面 tab；侧栏不随页面导航卸载（全局面板按配置保持）。`[官方]`
- 聊天侧栏内切换设置，不会导航页面 tab。`[推断]`
- 形态是“页面 + 侧栏”，不是严格三栏；要放“左会话 + 中聊天”，只能在一个侧栏文档内部再做两栏，宽度由用户/浏览器控制。`[推断]`

Chrome 侧栏的打开手势有一个实际约束：官方文档把“内容脚本中的用户手势”列为可触发来源，但 `open()` 只能在用户动作响应中调用；如果经过 background 消息、`await` 或异步查询，手势可能已经丢失。仓库当前的浮动球若要直接打开侧栏，必须把 `sidePanel.open()` 放在同步消息处理路径里，并逐版本实测。`[官方]` `[待实测]`

### 4.2 Firefox：`sidebar_action`

Firefox 用 `sidebar_action` manifest key 定义扩展侧栏，用 `browser.sidebarAction` 在运行时改标题、图标、面板和开合。`[官方]`（MDN: sidebar_action；sidebarAction）

关键事实：

- `sidebar_action` 从 Firefox 54 起支持，Manifest V2/V3 都可；`default_panel` 必填。`[官方]`（MDN + BCD）
- Firefox Android 不支持 `sidebar_action`。`[官方]`（MDN BCD：`firefox_android: false`）
- 每个浏览器窗口可以有自己的侧栏；侧栏对窗口内所有 tab 生效；每个窗口有自己的侧栏文档实例。`[官方]`（MDN: Sidebars）
- 侧栏文档在窗口关闭或用户关闭侧栏时卸载；用户与网页交互期间保持加载。`[官方]`
- `open_at_install` 默认 `true`，安装后侧栏会自动打开。`[官方]`
- `sidebarAction.open()` / `close()` / `toggle()` 只能在用户动作的处理函数中调用。`[官方]`（MDN: sidebarAction.open / toggle；User actions）
- **普通网页内的点击不算 user action。** MDN 明确写：“User interactions in normal web pages aren't treated as user actions.” 因此，页面里 content script 注入的浮动球点击，经消息转给 background 后，不能用来打开 Firefox 侧栏；可用的入口是浏览器 action、右键菜单、扩展快捷键、扩展页里的按钮。`[官方]`（MDN: User actions）
- 侧栏位置：manifest 页写“显示在浏览器窗口左侧”，API 页写“显示在网页左侧或右侧”；两处表述不一致，且 `sidebarAction` 没有设置位置/宽度的 API，实际由浏览器/用户控制，需实测。`[官方]` `[待实测]`

对硬约束：

- 原网页留在原 tab，登录/表单/原文档保留；侧栏是独立扩展页。`[官方]` `[推断]`
- 打开侧栏会压缩页面宽度，滚动/响应式布局需实测。`[推断]` `[待实测]`
- 地址栏是原生地址栏，页面导航不受侧栏影响；侧栏按窗口存在，切 tab 仍显示。`[官方]`
- 设置切换在侧栏内完成，页面不动。`[推断]`
- 双端都有原生侧栏，但 API 完全不同（Chrome `sidePanel` / Firefox `sidebar_action`），不能共用同一调用；仓库已有适配层可按 UA 分支，但新能力要单独做能力检测。`[官方]` `[仓库]`

### 4.3 侧栏路径的共同边界

- Chrome 不支持 `sidebar_action`，Firefox 不支持 `sidePanel`；MDN `sidebarAction` 页明确写“Chrome 通过 sidePanel 提供侧栏，此 API 不兼容”。`[官方]`（MDN: sidebarAction；BCD）
- 侧栏是“浏览器 UI + 扩展页”，不是网页 iframe，所以它不受目标站点 `X-Frame-Options` / `frame-ancestors` 影响；这是它相对 B 的关键优势。`[推断]`
- 侧栏本身可以在受限页面（`chrome://`、商店页、PDF 等）继续显示，因为它不属于页面文档；但页面读取/点击工具仍受 content script 注入限制。`[推断]` `[待实测]`
- 侧栏宽度、位置、是否可拖拽由浏览器控制；扩展没有宽度/位置 setter。三栏设计不能假定侧栏足够宽。`[官方]` `[推断]`
- 侧栏只有一个槽位；不能用两个原生侧栏分别放“会话列表”和“聊天”。只能在一个侧栏文档内部做布局。`[官方]` `[推断]`

## 5. 路径 D：浏览器原生 Split View

这是 2026 年新增、与问题最直接相关的能力：浏览器原生把两个 tab 并排放在同一窗口，而不是扩展自己画 iframe 或调窗口大小。

### 5.1 Chrome：原生 Split View + Chrome 155 扩展 API

事实：

- Chrome 145（2026 年 2 月）向用户提供原生 Split View，可以在同一窗口内把两个 tab 并排或上下排列。`[官方]`（Chrome blog: Split View API for extensions）
- Chrome 155 起提供扩展 API：`tabs.create({ splitWithTabId })` 创建新 tab 并与现有 tab 组成 split；`tabs.createSplit([tabId1, tabId2])` 配对两个现有 tab；`tabs.unsplit(splitViewId)` 拆分；`Tab.splitViewId` 识别成员。`[官方]`（Chrome: Tabs API；Chrome blog）
- Split View API 属于 `tabs` 命名空间，不需要额外权限。`[官方]`（Chrome blog）
- 约束：两个 tab 必须相邻、不能已在 split 中、`windowId` / `pinned` / `groupId` 必须一致。`[官方]`
- Chrome 155 于 2026-10-06 进入 Stable；截至 2026-12-14 已是稳定版本。`[官方]`（Chrome Releases / Chrome 155 release notes）
- 不支持该 API 的旧 Chrome 仍可由用户手动创建 Split View（Chrome 145+），但扩展不能程序化创建。`[官方]` `[推断]`

它如何映射到三栏：

```text
同一个 Chrome 窗口
├─ 左 pane：扩展页 tab（可内部渲染“会话列表 + 聊天/设置”两栏）
└─ 右 pane：用户原来的网页 tab（同一个 Document）
```

- 原网页 tab 不被替换；`splitWithTabId` 是“新建一个 tab 与现有 tab 组成 split”，不是把网页搬进 iframe。按 API 语义，现有 tab 不应被重新加载；登录、表单、原文档应保留。`[官方]` `[待实测]`
- 进入 split 会把页面 pane 的宽度从整窗改为约一半，可能触发响应式重排和滚动锚定；滚动位置是否保持必须实测。这是“保留原文档”与“保持滚动位置”之间的差别：文档在，视口变了。`[推断]` `[待实测]`
- 地址栏行为是 Split View 的关键边界：Chrome 帮助页明确写“工具栏中的后退、前进、主页按钮或地址栏只作用于 active view”；一个 view 始终 active，另一个 inactive，点击 inactive view 才会切换 active。也就是说，当聊天 pane 处于 active 时，地址栏显示的是扩展页 URL；要导航网页，必须先点击网页 pane。它不是“右栏永久拥有自己的地址栏”。`[官方]`（Chrome Help: Use split view）
- 方向：Chrome UI 支持左右并排和上下堆叠；API 的 `createSplit` 只接收两个 tab ID，没有方向参数。默认新 tab 在右侧；把 `index` 设为现有 tab 的 index 可以放到左侧。API 是否固定左右、用户切换方向后扩展能否感知，需实测。`[官方]` `[待实测]`
- 关闭 split 的一侧会结束 split，另一侧保留为普通 tab（Firefox 文档明确；Chrome 需实测对应行为）。扩展可以用 `unsplit` 主动拆分。`[官方]` `[待实测]`
- 如果用户的网页 tab 在 tab group 中，聊天 tab 必须加入同一个 group 才能满足 `groupId` 一致；`pinned` 也必须一致。`[官方]`
- 受限页面：Split View 是浏览器 tab 级能力，可能可以把 `chrome://` / 商店页 tab 与扩展页 tab 并排；但页面读取/点击工具仍不能注入。是否允许与受限 tab 组成 split 需实测。`[推断]` `[待实测]`

按 API 条件推断，扩展页 tab 没有 URL 类型限制，因此“扩展页 tab + 原网页 tab”可以成为 split 成员；但官方示例只展示普通 tab，实际是否允许扩展页 tab 需在目标 Chrome 155+ 上验证。`[推断]` `[待实测]`

### 5.2 Firefox：Split View 是用户功能，扩展只能观察，不能创建

事实：

- Firefox 149 向用户提供 Split View：两个 tab 在同一窗口内并排。`[官方]`（Firefox blog: Split View in Firefox，2026-03-23）
- Firefox 149 在 `tabs.Tab` 上提供只读 `splitViewId`；`tabs.onUpdated` 的 `changeInfo.splitViewId` 可观察成员变化，`tabs.query` 可按 `splitViewId` 过滤。`[官方]`（Mozilla Add-ons blog: WebExtensions API Changes Firefox 149–152）
- 截至 2026-12-14，Firefox 仍没有创建 Split View 的扩展 API：`tabs.createSplit()` / `tabs.unsplit()` / `tabs.create({ splitWithTabId })` 未在 MDN 的 Firefox API 中提供；Bug 2016928 “Add extension API to create split views, or remove split views” 仍为 ASSIGNED，补丁在评审/待落地。`[官方]`（MDN: Working with the Tabs API 明确写“APIs to enable the creation and removal ... being developed”；Bugzilla 2016928）
- 因此 Firefox 端只能：先打开聊天扩展页 tab，然后由用户手动把聊天 tab 与原网页 tab 组成 Split View；扩展可以检测 `splitViewId` 并适配布局，但不能替用户创建或拆分。`[官方]` `[推断]`

对硬约束：

- 用户手动 split 后，原网页 tab 仍是同一个文档，登录、表单、原文档保留；页面 pane 宽度变为约一半，滚动/响应式布局需实测。`[推断]` `[待实测]`
- 地址栏行为是否与 Chrome 一样“只作用于 active view”，需在 Firefox 149+ 实测；不能直接套用 Chrome 帮助页。`[待实测]`
- 聊天 tab 内切换设置，网页 pane 不动。`[推断]`
- 双端差异很大：Chrome 可以程序化创建，Firefox 只能用户手动创建；同一套“从悬浮球进入三栏”的自动路径在 Firefox 上不成立。`[官方]`

### 5.3 Split View 的额外约束

- 它会在 tab 条上多出一个聊天 tab；用户可能关闭、移动、分组、固定它，扩展必须按 `splitViewId` / tab ID 重新解析，不能假定配对永久存在。`[推断]`
- 聊天 tab 处于 active 时，仓库现有“运行上下文绑定”所依赖的 active tab 会变成扩展页，而不是网页。必须改为按 `splitViewId` 找到配对的网页 tab，或显式记录运行起点 tab ID；否则页面工具会打到自己。`[仓库]` `[推断]`
- 小窗口下每个 pane 只有半宽，聊天 tab 内部再放“会话 + 聊天”两栏可能过窄；需要最小宽度/折叠策略。`[推断]` `[待实测]`

## 6. 路径 E：独立窗口

### 6.1 机制

用 `windows.create({ type: 'popup', url: extensionUrl('sidepanel.html'), width, height, left, top })` 打开一个聊天窗口，原网页留在原浏览器窗口。用户可用操作系统窗口管理把两个窗口并排；扩展也可以尽力设置位置/尺寸。`[官方]`（Chrome: windows.create；MDN: windows.create）

### 6.2 对硬约束

- 原网页仍在原 tab，登录、表单、原文档保留；创建聊天窗口不会重载页面。`[官方]` `[推断]`
- 滚动：如果原窗口尺寸不变，滚动位置通常保留；但用户/系统把窗口并排时会 resize，可能触发重排。`[推断]` `[待实测]`
- 地址栏：原网页窗口仍有原生地址栏；聊天窗口是扩展页。`[官方]`
- 设置切换：聊天窗口内切换设置，原网页窗口不动。`[推断]`
- 并排形态：两个 OS 窗口，不是单窗口三栏；需要用户或窗口管理器配合。`[官方]` `[推断]`
- 双端：Chrome / Firefox 都有 `windows.create`；但窗口位置/尺寸是“尽力而为”，受平台/窗口管理器影响。`[官方]`
- 受限页：原网页窗口可以显示受限页；聊天窗口独立存在；页面工具仍受 content script 限制。`[推断]`

### 6.3 边界

- `left` / `top` / `width` / `height` 是建议值；Chrome 文档说明某些情况下窗口可能没有这些属性，`panel` 类型会忽略位置；Firefox 文档说明旧版本对 `panel` / `popup` 类型忽略位置，可用 `windows.update` 变通。`[官方]`
- Wayland、平铺窗口管理器、多显示器缩放可能忽略或改写位置；不能承诺“自动贴在浏览器窗口右侧”。`[推断]` `[待实测]`
- 聊天窗口成为焦点窗口后，`tabs.query({ active: true, lastFocusedWindow: true })` 会返回聊天窗口的扩展页，而不是原网页；需要显式保存原 tab ID。`[仓库]` `[推断]`
- 需要额外的窗口生命周期管理：聊天窗口关闭、浏览器窗口关闭、用户把 tab 拖到别的窗口，都会改变配对关系。`[推断]`

### 6.4 Document Picture-in-Picture（补充，不作为并排方案）

Chrome 116+ 的 Document Picture-in-Picture 可以把任意 HTML 放进一个始终置顶的小窗口；MDN 兼容表显示 Firefox 151+ 也已支持。该窗口不能由站点设置位置、不能被导航，也不会随原窗口关闭而保留；它不能 dock 到浏览器窗口，不能形成三栏。可作为“聊天浮在网页上方”的补充形态，但不满足“并排三栏”。`[官方]`（Chrome: Document Picture-in-Picture；MDN 兼容表）`[推断]`

## 7. 对比矩阵

> 符号：✅ 满足；⚠️ 有条件/需实测；❌ 不满足。矩阵只做证据归纳，不是选型结论。

| 路径                          | 原文档/登录/表单            | 滚动                    | 地址导航                  | 设置切换              | 单窗口并排                 | 双端           | 受限页                    | 主要不确定性                        |
| ----------------------------- | --------------------------- | ----------------------- | ------------------------- | --------------------- | -------------------------- | -------------- | ------------------------- | ----------------------------------- |
| A1 原页内悬浮                 | ✅                          | ✅（视口不变）          | ⚠️ 导航卸载面板，SPA 存活 | ✅                    | ⚠️ 覆盖页面，不是分栏      | ✅             | ❌ 无法注入               | 遮挡、固定元素、全屏                |
| A2 原页内停靠                 | ✅                          | ⚠️ 改宽度可能重排       | ⚠️ 同 A1                  | ✅                    | ⚠️ 近似右栏，依赖改站点    | ✅             | ❌                        | 站点布局破坏面                      |
| B 扩展页 iframe               | ❌ 新文档                   | ❌                      | ⚠️ 需自建地址栏           | ⚠️ 需保持 iframe 挂载 | ✅ 布局可做，内容不成立    | ✅             | ⚠️ 站点限制               | XFO/CSP、第三方存储、登录           |
| C 原生侧栏                    | ✅                          | ⚠️ 页面变窄可能重排     | ✅                        | ✅                    | ⚠️ 侧栏 + 页面，不是三栏   | ✅ API 不同    | ⚠️ UI 可见，工具不可用    | 宽度/位置、单槽位、Firefox 打开手势 |
| D Chrome Split View           | ✅（原 tab 不重载，待实测） | ⚠️ pane 变窄可能重排    | ⚠️ 地址栏随 active view   | ✅                    | ✅ 两 pane，聊天页内可两栏 | ❌ Chrome only | ⚠️ 可能可并排，工具不可用 | 扩展页 tab 资格、方向、active 语义  |
| D′ Firefox Split View（手动） | ✅                          | ⚠️ 同上                 | ⚠️ 需实测                 | ✅                    | ✅ 用户手动创建            | ⚠️ 只能手动    | ⚠️ 同上                   | 创建 API 未落地                     |
| E 独立窗口                    | ✅                          | ✅/⚠️ 取决于是否 resize | ✅                        | ✅                    | ❌ 两个窗口                | ✅             | ⚠️ 原页可见，工具不可用   | 窗口位置/焦点/平铺                  |

## 8. 双端权限与版本边界

### 8.1 Chrome

| 能力                             | 版本        | 权限/声明                                      | 备注                                                         |
| -------------------------------- | ----------- | ---------------------------------------------- | ------------------------------------------------------------ |
| `sidePanel`                      | Chrome 114+ | `"sidePanel"` 权限 + `side_panel.default_path` | 扩展页；全局或 tab-specific                                  |
| `sidePanel.open()`               | Chrome 116+ | 同上                                           | 只能在用户动作响应中调用                                     |
| `sidePanel.getLayout()`          | Chrome 140+ | 同上                                           | 只读 `left`/`right`                                          |
| `sidePanel.close()` / `onOpened` | Chrome 141+ | 同上                                           | 关闭/打开事件                                                |
| `sidePanel.onClosed`             | Chrome 142+ | 同上                                           | 关闭事件                                                     |
| 原生 Split View（用户）          | Chrome 145+ | 无                                             | 用户手动                                                     |
| Split View API                   | Chrome 155+ | 无（`tabs` 命名空间）                          | `splitWithTabId` / `createSplit` / `unsplit` / `splitViewId` |
| `windows.create`                 | 长期        | 无专门权限                                     | 位置/尺寸尽力而为                                            |

仓库现状：`wxt.config.ts` 已声明 Chrome `side_panel.default_path = sidepanel.html`，但权限列表没有 `sidePanel`，代码也没有调用 `sidePanel` API；点击 action 实际是 `browser.tabs.create({ url: sidepanel.html })`，打开的是扩展页 tab。`[仓库]` 这意味着仓库目前既没有真正使用 Chrome 原生侧栏，也没有 Split View 代码；但已有“扩展页 tab”这个可复用承载面。

### 8.2 Firefox

| 能力                              | 版本                   | 权限/声明                                         | 备注                         |
| --------------------------------- | ---------------------- | ------------------------------------------------- | ---------------------------- |
| `sidebar_action`                  | Firefox 54+            | manifest key，无额外权限                          | 每窗口一个侧栏文档           |
| `sidebarAction.open/close/toggle` | Firefox 57+ 等         | 无额外权限                                        | 只能从 user action 调用      |
| `open_at_install`                 | Firefox 62+            | manifest key                                      | 默认 true                    |
| Split View（用户）                | Firefox 149+           | 无                                                | 用户手动创建                 |
| `splitViewId` 读取                | Firefox 149+           | `tabs` 权限用于 URL/title；`splitViewId` 本身只读 | 可观察，不可创建             |
| 创建/拆分 Split View API          | 截至 2026-12-14 未提供 | —                                                 | Bug 2016928 仍 ASSIGNED      |
| `sidebar_action` Android          | 不支持                 | —                                                 | BCD `firefox_android: false` |

仓库现状：Firefox manifest 没有 `sidebar_action`；最低支持 Firefox 140（`strict_min_version`），低于 Split View 的 149。也就是说，即使未来接入 Firefox Split View，140–148 的用户也没有该能力，必须保留降级路径。`[仓库]`

## 9. 站点限制与共享状态

### 9.1 受限页面

| 页面类型                  | content script                      | 侧栏 UI             | Split View 聊天 tab | iframe 站点          |
| ------------------------- | ----------------------------------- | ------------------- | ------------------- | -------------------- |
| `chrome://` / `about:`    | 禁止                                | 可显示（浏览器 UI） | 可能可并排，需实测  | 不能作为正常路径     |
| Chrome Web Store / AMO    | 禁止（商店页限制）                  | 可显示              | 可能可并排，需实测  | 站点通常拒绝/不适用  |
| PDF 查看器                | 禁止（Firefox 明确；Chrome 需实测） | 可显示              | 可能可并排，需实测  | 不适用               |
| `view-source:` / 阅读模式 | 禁止（Firefox 明确）                | 可显示              | 可能可并排，需实测  | 不适用               |
| 扩展页                    | 禁止注入                            | 可显示              | 聊天 tab 本身       | 不适用               |
| `file://`                 | 需用户授权                          | 可显示              | 可能可并排，需实测  | 可能受 CORS/同源限制 |

“侧栏 UI 可显示”不等于“页面工具可用”：页面读取、点击、快照仍需要 content script 或调试协议；受限页面上只能让用户自己操作。`[官方]` `[推断]`

### 9.2 登录与 Cookie

- 原 tab / Split View 原 tab / 独立窗口中的原 tab：使用第一方上下文，登录态按站点正常规则。`[官方]` `[推断]`
- 扩展页 iframe：第三方上下文。Firefox 默认 State Partitioning；Chrome 受第三方 Cookie 限制、用户设置、企业策略影响。不能承诺登录态延续。`[官方]`
- 侧栏/Split View 的聊天页本身是扩展页，不承载站点 Cookie；页面工具通过原 tab 执行，登录态仍在原 tab。`[官方]` `[推断]`

### 9.3 宿主权限被用户收窄

Chrome 用户可以把扩展的站点访问改为“点击时”或指定站点；Firefox 用户也可以在安装后取消 host permissions。此时：

- 侧栏/聊天 tab 仍可显示（扩展页不依赖 host permission）。`[官方]`
- 页面读取/点击工具会失败或需要重新授权。`[官方]`
- 原页内悬浮层不会自动注入到未授权站点。`[官方]`

## 10. 与仓库现状的接口

### 10.1 已有可复用部分

- `sidepanel.html` 是完整聊天应用，支持 `?embedded=1` 内嵌形态；已有 `ConversationSidebar` 抽屉和 `SettingsPanel`。`[仓库]`
- 浮动面板已解决“扩展页 iframe 常驻、关闭不销毁、跨开合保留聊天上下文”的问题；这套 iframe 管理逻辑可以复用于扩展页 tab / 侧栏页 / split 聊天 tab，只是外层容器不同。`[仓库]`
- `capability-detector` 已按浏览器暴露 `sidePanel` 能力（Chrome true / Firefox false），但当前没有消费方。`[仓库]`

### 10.2 需要重新验证的现有语义

1. **运行上下文绑定。** 当前约定是“运行开始时的 active tab/window”作为页面工具默认目标。侧栏不会改变 active tab；但 Split View 的聊天 tab、独立聊天窗口会让 active tab 变成扩展页。若直接复用现有逻辑，页面工具会指向聊天页而不是网页。需要按 `splitViewId` / 显式 tab ID 解析目标。`[仓库]` `[推断]`
2. **会话与站点归属。** 三栏左栏按站点分组会话；Split View 下“站点”应由配对的网页 tab 决定，而不是聊天 tab 的扩展 URL。`[推断]`
3. **设置切换。** 现有 `SettingsPanel` 是覆盖层；在聊天 tab/侧栏内切换设置不会影响网页，但 Split View 中聊天 tab 处于 active 时地址栏显示扩展 URL，用户若在地址栏输入会导航聊天页。需要 UI 层避免把地址栏当设置入口。`[推断]`
4. **关闭与清理。** Split View 关闭一侧会结束 split；侧栏关闭会卸载文档；独立窗口关闭只影响聊天。会话持久化可以复用，但“面板关闭即复位头像/状态”的现有规则需要按新承载面重新定义。`[仓库]` `[推断]`

### 10.3 现有实现与目标形态的差距

- 现有浮动面板是覆盖层，不是三栏；左栏会话目前是抽屉，不是常驻列。`[仓库]`
- Chrome 原生侧栏已声明但没有真正启用；Firefox 没有 `sidebar_action`。`[仓库]`
- 没有 Split View 代码，也没有 Firefox `splitViewId` 适配。`[仓库]`
- 没有“配对网页 tab”的持久化模型；现有运行记录只覆盖 Agent 打开的 tab 分组，不覆盖用户原 tab 与聊天 tab 的配对。`[仓库]` `[推断]`

## 11. 未决问题与验证清单

以下不是实现任务，而是把“官方未承诺、必须实测”的点列出来，供后续规范/原型逐项打勾。

### 11.1 Chrome Split View

1. 在 Chrome 155+ 上，`tabs.create({ url: extensionUrl('sidepanel.html'), splitWithTabId: pageTab.id, index: pageTab.index })` 能否成功把扩展页 tab 与原网页 tab 组成 split？`[待实测]`
2. 组成 split 前后，原网页的 `scrollY`、内部滚动容器、未提交表单、登录态是否保持？记录 1366×768、1920×1080 两档。`[待实测]`
3. 聊天 pane active 时，地址栏显示什么？输入 URL 会导航哪个 pane？点击网页 pane 后地址栏是否恢复页面 URL？`[官方]` `[待实测]`
4. API 是否支持上下堆叠？默认方向是什么？用户切换方向后扩展能否读取/恢复？`[官方]` `[待实测]`
5. 页面 tab 在 tab group / pinned 状态时，聊天 tab 如何满足 `groupId` / `pinned` 一致？`[官方]` `[待实测]`
6. 关闭聊天 tab / 关闭网页 tab / 关闭窗口时，另一侧与 split 的生命周期如何？`[官方]` `[待实测]`
7. 受限页面（`chrome://`、商店页、PDF）能否与扩展页 tab 组成 split？`[待实测]`
8. 扩展页 tab 被用户拖动、分组、固定后，`splitViewId` 与配对关系如何变化？`[推断]` `[待实测]`

### 11.2 Chrome 侧栏

9. `sidePanel.open()` 从浮动球点击经 background 同步调用是否稳定？在目标 Chrome 版本上连续测试 20 次，记录失败率。`[官方]` `[待实测]`
10. 打开侧栏前后，原网页 `scrollY` / 表单 / 登录态是否保持？页面响应式断点是否触发重排？`[待实测]`
11. 全局侧栏与 tab-specific 侧栏在切换 tab、导航到未启用站点时的显示/隐藏/实例状态。`[官方]` `[待实测]`
12. 同一窗口打开另一个扩展的侧栏时，当前面板是关闭还是替换？`[推断]` `[待实测]`
13. 侧栏在 `chrome://`、商店页、PDF 上能否保持显示？页面工具是否按预期失败？`[推断]` `[待实测]`

### 11.3 Firefox 侧栏

14. 页面内浮动球点击经 background 调 `sidebarAction.open()` 是否必然失败？用 action / 右键菜单 / 快捷键 / 扩展页按钮分别验证。`[官方]` `[待实测]`
15. 侧栏打开前后页面滚动/表单/登录态是否保持？页面宽度变化是否触发重排？`[待实测]`
16. 侧栏在左/右的位置由什么决定？扩展能否通过任何 API 读取/设置？多窗口是否各自独立？`[官方]` `[待实测]`
17. `open_at_install` 默认 true 对首次安装体验的影响；是否需要在安装后引导关闭。`[官方]`

### 11.4 Firefox Split View

18. 用户手动把“聊天扩展页 tab”和“网页 tab”组成 Split View 是否可行？`[待实测]`
19. `splitViewId` 在 `tabs.onUpdated` / `tabs.query` 中的实际取值与生命周期；关闭一侧、移动 tab、切换 active view 后如何变化。`[官方]` `[待实测]`
20. Firefox 149+ 的地址栏在 split 中是否也只作用于 active view？`[待实测]`
21. Bug 2016928 落地后，`tabs.createSplit` / `splitWithTabId` 的 Firefox 版本与行为是否与 Chrome 对齐？`[官方]` `[待实测]`

### 11.5 路径 A/B/E 的对照

22. A1 悬浮层在整页导航、SPA 路由、bfcache 恢复后的面板/输入状态。`[待实测]`
23. A2 停靠方案在固定头部、全屏应用、带内部滚动容器站点上的破坏面；不建议在未验证前作为通用方案。`[推断]` `[待实测]`
24. B 在目标站点上的 `X-Frame-Options` / `frame-ancestors` / 第三方 Cookie 实测清单；至少覆盖 GitHub、Google、银行/邮箱类站点。`[官方]` `[待实测]`
25. E 在 Linux Wayland / 平铺窗口管理器下 `windows.create` 的 `left/top/width/height` 是否被尊重；聊天窗口成为焦点后 active tab 解析。`[官方]` `[待实测]`

## 12. 硬约束对照与结论边界

把地图的硬约束逐条对照，不替人类做选择：

1. **“原文档、登录、未提交表单”**：A / C / D / D′ / E 都可以保留；B 是新文档，不满足。`[官方]` `[推断]`
2. **“滚动位置”**：A1 最稳（视口不变）；A2 / C / D / D′ 都可能因页面变窄触发重排；E 取决于是否 resize。没有一条路径能在所有站点上“无条件保证滚动不变”，必须逐站点验收。`[推断]`
3. **“地址导航”**：C / E 原生地址栏最直接；D / D′ 的地址栏只作用于 active view，聊天 active 时不指向网页；A 导航会卸载聊天 UI；B 需要自建地址栏且受跨源限制。`[官方]` `[推断]`
4. **“设置切换”**：A / C / D / D′ / E 都可以在聊天侧切换设置而不导航网页；B 只有在保持 iframe 挂载时才可能。`[推断]`
5. **“单窗口三栏”**：D（Chrome）最接近：扩展页 tab 内部可做“会话 + 聊天”，右侧是原网页 tab；C 是“侧栏 + 页面”，不是严格三栏；A 是覆盖；E 是双窗口；B 布局可做但内容不成立。`[官方]` `[推断]`
6. **“双端”**：C 双端都有，但 API 完全不同；D 的自动创建只有 Chrome 155+，Firefox 仅支持用户手动 + 只读观察；A/E 双端；B 双端但不可靠。`[官方]`
7. **“受限页面”**：C / D / E 的聊天 UI 可以独立于页面存在；A 完全无法注入；B 不适用。页面工具在所有路径上都受 content script/权限限制。`[官方]` `[推断]`

因此，当前不存在“单一方案在所有维度同时满足”的路径：

- 若把“单窗口内原网页 + 聊天并排”视为硬约束，Chrome 155+ 的 Split View 是唯一可由扩展程序化创建、且原生满足该形态的路径；Firefox 虽有原生 Split View，但扩展不能创建，且 Chrome 的地址栏/滚动/active view 有明确代价。`[官方]`
- 若把“Chrome/Firefox 双端一致可用”视为硬约束，原生侧栏是唯一双端都有的原生承载面，但它不是三栏、宽度/位置不可控、Firefox 还不能从页面浮动球直接打开。`[官方]`
- 若把“保留原页面状态最好”视为硬约束，原页内悬浮保留最完整，但它不并排；停靠变体对站点布局有破坏面。`[官方]` `[推断]`
- iframe 嵌入原站点在 X-Frame-Options/CSP、第三方存储和地址导航上都不满足正常路径，只能作为明确允许嵌入站点的受限降级。`[官方]`

## 13. 来源

以下为本文引用的官方资料（访问日期均为 2026-12-14）：

1. Chrome Side Panel API：<https://developer.chrome.com/docs/extensions/reference/api/sidePanel>
2. Chrome Tabs API：<https://developer.chrome.com/docs/extensions/reference/api/tabs>
3. Chrome Windows API：<https://developer.chrome.com/docs/extensions/reference/api/windows>
4. Chrome Split View API 公告（2026-09-16）：<https://developer.chrome.com/blog/split-view-api-extensions>
5. Chrome 155 Stable 发布（2026-10-06）：<https://chromereleases.googleblog.com/2026/10/stable-channel-update-for-desktop_086471744.html>
6. Chrome Help：Use split view for multitasking：<https://support.google.com/chrome/answer/16971124?co=GENIE.Platform%3DDesktop&hl=en>
7. Chrome Content scripts：<https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts>
8. Chrome Match patterns：<https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns>
9. Chrome activeTab：<https://developer.chrome.com/docs/extensions/develop/concepts/activeTab>
10. Chrome Declare permissions：<https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions>
11. Chrome FAQ（`chrome://` 不可修改）：<https://developer.chrome.com/docs/extensions/mv2/faq>
12. MDN `sidebar_action`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sidebar_action>
13. MDN Sidebars：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/user_interface/Sidebars>
14. MDN `sidebarAction`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction>
15. MDN `sidebarAction.open()`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/open>
16. MDN `sidebarAction.toggle()`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/toggle>
17. MDN `sidebarAction.isOpen()`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/sidebarAction/isOpen>
18. MDN User actions：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/User_actions>
19. MDN Content scripts（受限域与限制）：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_scripts>
20. MDN Match patterns：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Match_patterns>
21. MDN Working with the Tabs API（Split View 只读与待开发）：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Working_with_the_Tabs_API>
22. MDN `windows.create()`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/windows/create>
23. Mozilla Add-ons Blog：WebExtensions API Changes Firefox 149–152（`splitViewId`）：<https://blog.mozilla.org/addons/2026/04/23/webextensions-api-changes-firefox-149-152/>
24. Firefox Blog：Split View in Firefox（2026-03-23）：<https://www.firefox.com/en-US/blog/split-view/>
25. Bugzilla 2016928：Add extension API to create split views, or remove split views：<https://bugzilla.mozilla.org/show_bug.cgi?id=2016928>
26. MDN X-Frame-Options：<https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Frame-Options>
27. MDN CSP `frame-ancestors`：<https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors>
28. MDN Same-origin policy：<https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Same-origin_policy>
29. MDN State Partitioning：<https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/State_Partitioning>
30. Privacy Sandbox：Third-party cookie restrictions：<https://privacysandbox.google.com/cookies/prepare/overview>
31. MDN Browser Compat Data：`sidebar_action`（Chrome false、Firefox Android false）：<https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/sidebar_action.json>
32. Chrome Document Picture-in-Picture（含 Firefox 151+ 兼容表）：<https://developer.chrome.com/docs/web-platform/document-picture-in-picture>
33. 仓库文件：`wxt.config.ts`、`src/content/floating-widget/{index,widget,panel}.ts`、`src/shared/panel-width.ts`、`src/entrypoints/background.ts`、`src/entrypoints/sidepanel/App.tsx`、`docs/adr/2026-07-19-floating-entry-iframe.md`、`docs/prd/floating-chat-entry.md`、`CONTEXT.md`。
