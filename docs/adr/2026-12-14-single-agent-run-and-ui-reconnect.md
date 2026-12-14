# Agent 单一运行实例与界面重连

**状态：已接受（2026-12-14）。**

关联：#438（父规格）、#447（本切片）、#448（操作端交接）、#449（跨站只读续跑）。

## 背景

运行循环、待确认回调与流式消息原先都依附聊天界面。刷新侧栏、跨站重建浮窗或 bfcache 恢复会销毁旧视图，要么丢失正在生成的回复，要么让用户在“重新发送上一条消息”与“任务卡死”之间二选一。另一方面，Service Worker 可能被浏览器回收，不能通过把它当作永不退出进程来假装运行一直存在。

## 决策

### 1. 后台持有唯一运行身份与执行权

- 新增后台 `AgentRunHost`（`src/background/agent-run-host.ts`），按会话维护最多一个活动运行；重复或并发 `start` 复用同一 `runId`，不会启动第二次模型请求。
- 运行循环仍复用现有 `ToolLoopAdapter`、工具注册表、Guardrail、ConversationManager、站点策略与审批票据；只是把这些依赖从界面钩子抽到 `AgentRunEngine`，由后台通过进程内 RPC 调用同一个 router + `RpcPolicy` 边界。后台运行的目标会话按运行起点可信窗口创建，视图不能另传窗口授权。
- 界面通过 `agent-run` 端口附着运行：首次连接或接管后获得快照（当前状态、同一条流式消息、待确认请求、token 用量、工作区），随后接收增量事件。界面卸载只断开订阅，不是停止指令。

### 2. 单一操作端

- 每个活动运行只有一个控制器连接；控制器可发送、停止、审批与处理接管/数据授权。其他已连接视图只能观察，命令被后台拒绝。
- 控制器连接断开后，仍附着同一会话的视图自动接管；旧连接残留或重复提交不会再次结算请求。跨两个存活视图的主动交接与超时语义留给 #448，本切片只提供操作端身份与一次性结算基础。

### 3. 状态与恢复信息

- 可区分 `running` / `waitingConfirmation` / `waitingHandover` / `planReview` / `idle` / `aborted` / `interrupted` / `resultUnknown`（对外通过 `agent.runState` 与运行事件表达；既有 `AgentStatus` 保持界面兼容）。
- 持久化运行记录放入 `browser.storage.session`（键 `ba:agent-run:<conversationId>`），只含 `version/runId/conversationId/status/startedAt/updatedAt/pendingSideEffect`，不含消息正文、工具参数、提示词或凭据；无法解析或旧格式记录按不存在处理。
- 后台重启或执行者丢失时，通过残留的活动记录识别：若丢失时正在执行 `write` / `destructive` 工具，标记 `resultUnknown`（可能已提交，先核对）；其余标记 `interrupted`。不伪报仍在运行，也不自动重放步骤（由 #449 另行处理只读续跑）。
- 流式字幕片段持久化到既有会话消息表：在现有 `StoredMessage`/`DbMessage` 上增加可选 `runId` 与 `runStatus: 'streaming' | 'interrupted' | 'resultUnknown'`。不新增对象存储、不升 DB 版本；旧记录缺省字段按正常完成消息处理，旧代码读取新记录时也忽略未知字段。
- 最终 assistant 消息与流式气泡复用同一消息 ID（`getFinalAssistantMessageId`），交接期间完成时快照与最终事件落为同一条，不会出现两份结果。正常结束清理运行草稿行；执行者丢失则保留片段并显示中断/结果未知标记。
- 聊天界面在 `historyRevision` 递增（后台恢复出丢失运行）时重载该会话历史；同 ID 的中断片段覆盖内存中残留的旧流式气泡。旧记录没有 `runId/runStatus` 时行为不变。

### 4. 不改变授权边界

- 后台运行仍走既有审批回调、站点策略、只读模式、计划批准、接管请求、数据外发授权与只读页面目标核验；重连不会自动批准、自动结算或放宽任何权限。
- 重连快照会重新展示仍有效的待确认/接管/数据授权请求，但用户仍须在当前控制器界面明确操作；已处理或失效的请求不会恢复。

## 替代方案

- **继续把运行放在界面内，只持久化消息片段**：界面重载仍会杀死运行，无法接续同一条流式回复；不采用。
- **重发上一条用户消息伪造恢复**：会触发第二次模型请求与潜在重复工具副作用；不采用。
- **假设 Service Worker 永远存活，只在内存保留运行**：SW 被回收后会错误显示仍在运行；不采用。
- **在 storage.local 持久化完整运行快照**：可能把敏感正文/参数写入恢复摘要；不采用，改用最小 `storage.session` 记录 + 既有会话消息表草稿行。

## 影响

- 新增 `src/shared/agent-run.ts` 协议、`src/agent/agent-run-engine.ts` 引擎、`src/background/agent-run-host.ts` 宿主与本地 RPC 通道；`useAgent` 在扩展环境默认连接后台宿主，在无扩展 runtime 的测试/预览环境仍可用本地引擎。
- `ChatContext` 在会话切换或历史代次变化时附着后台运行并重载中断片段；`MessageBubble` 展示中断/结果未知提示（中英文文案同步）。
- 新增后台宿主、客户端连接、协议规范化、会话草稿与界面回归测试，覆盖单执行者、重载不重复请求、交接中完成只出现一次、执行者丢失中断/结果未知、StrictMode/多视图连接与旧记录兼容。
