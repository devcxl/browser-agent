# ADR: 悬浮聊天从贴边面板改为可拖动浮卡

- **日期**: 2026-12-14
- **状态**: 已接受（2026-12-14）
- **决策者**: Felix
- **相关**: [#440](https://github.com/devcxl/browser-agent/issues/440)、[#438](https://github.com/devcxl/browser-agent/issues/438)、[#429 解决结论](https://github.com/devcxl/browser-agent/issues/429#issuecomment-7678999941)、[浮动入口 iframe ADR](2026-07-19-floating-entry-iframe.md)、[浮窗原生 DOM ADR](2026-07-19-floating-widget-native-dom.md)

---

## 背景

原实现点击悬浮球后展开全高贴边面板，会压缩网页可用宽度、遮挡表单，且没有拖动能力。原型对照后确认采用「A 完整对话气泡 + C 标题栏拖动」：浮窗独立悬浮、可移动、可收起，聊天历史与草稿不随收起丢失。

## 决策

1. **继续保持 iframe 承载聊天**：`sidepanel.html?embedded=1` 不变，聊天引擎、会话与草稿仍由扩展页面持有；content script 只管理浮卡外壳、位置与消息通道。宿主页面无法读取 iframe 内容。
2. **浮卡尺寸与定位**：默认 420×548，右下/左下 12px 停靠；窄视口按 `100vw/100vh - 24px` 收敛。位置由外层内联 `left/top` 管理，拖动后保留到当前页面会话结束。浮卡 `z-index` 低于悬浮球，球始终可作为收起入口。初始定位会避开悬浮球：若默认底部位置压住标题栏，优先移到球上方，其次移到球下方；窄视口无法整卡避让时至少保证标题栏不被遮挡。
3. **悬浮球开合状态**：展开时按钮加 `.is-open`，隐藏 canvas、显示「×」并切换可访问名为「收起聊天」；再次点击仅 `ChatPanel.close()`，iframe 常驻，不销毁会话或清空草稿。系统开启「减少动效」时不播放缩放/位移过渡，关闭立即隐藏。
4. **标题栏拖动走协议**：内嵌标题栏用 Pointer Capture 监听拖动，向父窗口发送 `panel-drag` 的 `start/move/end`，坐标使用 `screenX/screenY`。外层据此移动浮卡；iframe 移动后屏幕坐标仍稳定，不会漂移。
5. **宿主信息反向同步**：外层在 iframe load 与每次打开时发送 `host-info`（仅 `hostname`）。标题栏据此显示「当前网页」。`hostname` 来自宿主页面，是不可信的展示数据：iframe 只接受 `event.origin` 主机名与声明值一致的消息，禁止用于权限、站点策略、数据外发或展开能力判断；不传页面正文、会话内容或凭据。
6. **消息投递与来源校验**：`postHostInfo` 以扩展页面精确 origin（`chrome-extension://<id>` / `moz-extension://<uuid>`）为 targetOrigin，不再使用 `*`；外层接收消息时同时校验 `event.source === iframe.contentWindow` 与 `event.origin === 扩展 origin`，防止 iframe 被导航到非扩展文档后伪造协议消息。
7. **展开入口暂不可用**：主界面三栏展开由后续切片实现，能力位不由宿主消息决定，当前固定禁用，按钮通过 `title` + `aria-describedby` 解释原因；后续应通过可信扩展通信（background / 扩展页面）提供能力，而不是依赖网页可写的 `postMessage`。
8. **窗口尺寸变化与宽度调整**：外层监听 `resize`，把悬浮球与浮卡重新收敛回视口；`setWidth()` 后同样重新收敛卡片位置，避免加宽后右缘越出视口。标题栏与收起入口保持可达。

## 消息协议增量

| 方向          | 类型                | 字段                                          | 说明                                           |
| ------------- | ------------------- | --------------------------------------------- | ---------------------------------------------- |
| iframe → 外层 | `panel-drag`        | `phase: start/move/end`、`screenX`、`screenY` | 标题栏拖动；未知阶段/非有限坐标忽略            |
| iframe → 外层 | `host-info-request` | 无                                            | 挂载完成时请求宿主信息                         |
| 外层 → iframe | `host-info`         | `hostname: string`                            | 不可信展示数据；须与 `event.origin` 主机名一致 |

`close-request` 与 `status` 契约保持不变。旧外层会忽略未知 `type`；旧 iframe 不会发送 `panel-drag` / 接收 `host-info`，属于纯增量扩展。`host-info` 不再携带能力位：能力后续通过可信扩展通信决定。

## 替代方案

- **继续贴边面板**：不采用，直接违背「点球展开不挤压网页」的用户故事。
- **标题栏放在 content script（iframe 外）**：技术上拖动更简单，但会话标题、后续上下文占用环都在 iframe 内，外层头部会成为第二套 UI；且 iframe 外头部需要额外标题协议。选择 iframe 内标题栏 + 拖拽协议。
- **标题栏拖动用 iframe 内 client 坐标**：不采用。外层移动 iframe 后元素坐标系变化，拖动会逐渐漂移；屏幕坐标不受影响。
- **父窗口用 `chrome.sidePanel.open` 假装展开**：不采用。与三栏主界面语义不同，且会引入新的界面与权限行为，超出本切片。

## 影响

- `panel.ts` 由全高侧栏改为浮卡，新增拖动、resize 收敛、悬浮球避让与 `host-info` 发送。
- `widget.ts` 增加开合态视觉、`data-bot-state`（供测试与调试观察头像状态）与 resize 收敛。
- `EmbeddedHeader` 变为可拖动标题栏；新增 `useEmbeddedHostBridge` 接收宿主信息。
- 现有单测与 e2e 需从「translateX 滑入」断言改为浮卡位置/开合态断言。
- 主界面展开能力接入后，由可信扩展通信提供能力并传入展开回调；`host-info` 协议不再扩展能力字段。
