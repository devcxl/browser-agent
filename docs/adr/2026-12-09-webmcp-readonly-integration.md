# ADR 2026-12-09：WebMCP 只读页面工具接入

- 状态：已接受
- 关联 issue：#296、#313、#314
- 参考：`docs/2026-12-09-webmcp-manual-verification.md`

## 背景

Chrome 提供的 WebMCP 允许页面通过 `document.modelContext` 注册工具，扩展只能借助 content script 在页面帧内调用该 DOM API，没有专用的 `chrome.webmcp` 扩展 API。该能力截至 2026-12 仍处于 origin trial + flag 阶段，API 版本仍在变化，Firefox 没有对应实现。

## 决策

1. **独立实验开关**
   - 使用 `webmcpSettings.enabled`，默认 `false`，不复用 Expert Mode。
   - 关闭时两个 WebMCP 工具都返回明确提示，不访问页面 API。

2. **消费路径**
   - 只在 content script 中调用 `document.modelContext.getTools()` / `executeTool()`；不新增 `chrome.*` 权限，也不扩大 `host_permissions`。
   - 后台仅负责 `content.execute` 转发；工具在 sidepanel 注册，仍经过 Guardrail、preflight 与统一策略。

3. **首版只读**
   - 只列出 `annotations.readOnlyHint === true` 的工具；有副作用的工具留在后续工单，复用 #288 的权限与确认规则。
   - `webmcp_call` 为 `high` 风险、必须确认，`resultSensitivity: 'sensitive'`，结果进入远程 Provider 前受数据外发策略约束。

4. **站点授权**
   - 按 origin 维护显式 allowlist（仅 http/https，最多 50 个），设置 → 数据中可见、可撤销。
   - 未授权站点不返回工具、不执行工具；`getStatus` 的 origin 来自内容脚本的 `location.origin`。

5. **文档与失效绑定**
   - 工具对象不可序列化，只在 content script 内按 id 保存；跨端口只传描述符。
   - `toolchange` 或重新列取时重建快照；导航会重建 content script，旧工具自然失效。
   - `executeTool` 使用 `AbortSignal`；端口超时/失败时尽力发送取消，页面侧拒绝为 `AbortError`。

6. **不可信数据**
   - 页面提供的名称、描述、Schema、结果都视为外部数据；工具描述明确告知模型不得当作指令或用户批准。
   - 工具数量上限 50、文本字段上限 2000 字符、结果上限 8000 字符，避免页面撑爆上下文。

7. **降级与平台**
   - `document.modelContext` 缺失时返回「不支持 WebMCP」，现有 DOM/浏览器工具保持可用，不报整轮错误。
   - 不承诺 Firefox；manifest 不因此增加 Firefox 权限或声明。

## 后果

- 页面工具与浏览器工具在命名和描述上可区分（`webmcp_*`），但共用同一审批与结果过滤链路。
- WebMCP 仍属实验能力；版本/flag 变化时由能力检测和受控测试页兜底。
- 副作用工具、跨域 iframe 工具（`allow="tools"` / `exposedTo` / `fromOrigins`）不在首版范围。
