# ADR: 会话级草稿与阅读位置保存在会话记录里

- **日期**: 2026-12-14
- **状态**: Proposed
- **相关**: [#439](https://github.com/devcxl/browser-agent/issues/439)、[#438](https://github.com/devcxl/browser-agent/issues/438)、`src/shared/types/conversation.ts`、`src/conversation/conversation-manager.ts`、`src/entrypoints/sidepanel/hooks/useConversationDraft.ts`、`src/entrypoints/sidepanel/hooks/useConversationReadPosition.ts`

---

## 背景

悬浮聊天与三栏主界面重构要求「切换会话时恢复未发送文本与阅读位置」，且同一站点上可能同时存在多个任务。
仅凭站点、标签或焦点区分会话会串文本；旧会话没有这些字段时也必须能继续使用。

现状：输入框文本与聊天区滚动位置只存在于组件内存里，切换会话（甚至只是组件重挂载）就丢失；
历史载入与用户输入/发送之间也没有针对「草稿」的竞争处理。

## 决策

1. **持久化位置**：草稿与阅读位置作为 `DbConversation` 的可选字段 `draft?: string`、`readPosition?: ChatReadPosition`，
   写在既有的 IndexedDB `conversations` 记录里。
   - 不新增对象存储、不改索引，因此 `DB_VERSION` 不变；旧记录没有字段时按「无草稿 / 无记录」处理。
   - 可选字段随会话一起删除，不会留下孤儿草稿。
2. **不把草稿算作对话活动**：新增 `Database.updateConversationChatState()` 与
   `ConversationManager.saveDraft()/saveReadPosition()`，只改这两个字段，**不改写 `updatedAt`**（最近会话排序不随输入漂移）。
   消息写入后的 `updatedAt` 维护改用单事务的 `Database.touchConversation()`，
   不再用可能过期的整条记录做 `put`，避免覆盖并发写入的草稿。
3. **草稿不进入消息链**：草稿只由输入框与会话记录持有；
   `agent.run()` 的入参仍只有显式发送的文本，草稿不进入消息历史、模型上下文、运行摘要，也不向宿主页面暴露。
   全量备份同样在导出时剔除草稿与阅读位置（它们只是本地临时 UI 状态），避免未发送文本进入用户可能分享的备份文件。
4. **归属只看会话**：草稿/阅读位置按 `conversationId` 读写，不使用站点、标签或焦点推断；
   尚未创建会话时草稿只留在内存，发送后随会话创建进入消息历史。
5. **读/写竞争**：
   - 载入在开始时记录该会话的本地修改版本号；期间一旦输入/滚动/发送清空，迟到的载入结果作废，
     以本地值（内存缓存）为准，避免「旧结果回填已清除文本」；
   - 写入用 `ConversationFieldWriter` 去抖 + 串行：上一条未完成前不发下一条，慢写入不能乱序覆盖新值；
     切换会话/卸载时 flush，避免最后输入丢失；
   - 切换会话后的首帧直接从内存缓存取草稿（渲染期同步到输入框），不显示上一会话的文本。
   - 发送可异步受理（`onSend` 返回 Promise）：首次发送需先创建会话时，输入框在受理成功前保留草稿与 @ 选择，
     失败时原样保留；受理成功也只在草稿仍是本次发送文本时清空，绝不覆盖等待期间的新输入。
6. **阅读位置**：`{ scrollTop, atBottom }`，`atBottom` 优先按底部恢复以容忍内容高度变化；
   恢复在 `useLayoutEffect` 中完成并临时关闭 `scroll-smooth`，先于绘制把「是否跟随新内容」改为 ref 判定；
   历史仍在载入或位置未就绪时不恢复、也不上报滚动；恢复动作自身产生的 scroll 事件按落点识别为程序化滚动，
   不回写阅读位置——只有就绪后的用户滚动才会写库。
7. **容错**：`getChatState()` 归一化损坏/旧格式的阅读位置（非有限 `scrollTop` → 视为无记录；
   负数取 0）；会话已被删除时写入返回 `false`，调用方不重建记录、不重试。

## 替代方案

### 方案 A：放在 `chrome.storage.local`（按会话 ID 的 map）

不采用。与消息/会话数据分处两个存储，删除会话时要额外清理；并发写入需要自己维护整张 map 的覆盖语义，
而 IndexedDB 的会话记录天然按会话隔离，且能随会话删除一起消失。

### 方案 B：新建对象存储或独立表

不采用。字段少、生命周期与会话完全一致，新建存储需要升级 `DB_VERSION` 与迁移逻辑，收益不足。

### 方案 C：只保留在内存（按会话 map）

不采用。扩展页面/内嵌 iframe 重新挂载就丢失；也无法覆盖「重新打开侧边栏后继续编辑草稿」的验收项。

### 方案 D：把草稿写进消息表或运行摘要

不采用。草稿不是对话内容，写入消息会污染历史与模型上下文，也违反「未发送内容不进入消息历史或发给模型」。

## 影响

- `DbConversation` / `Conversation` / `IConversationManager` 增加可选字段与三个方法；测试中的 manager mock 需补齐。
- 输入框新增可选的受控 `draft` / `onDraftChange` 与 `draftScope`；`onSend` 可返回 `false` 表示未被接受，此时保留草稿（不再静默清空）。
  草稿状态由 `HomeContent` 统一持有：首页与聊天两种输入位置共用一个 hook 实例，
  切换形态时不会重新读库、把刚发送的文本回填到输入框。
- `ChatView` 新增会话/阅读位置/history-loading 属性；自动滚动判定改用 ref，避免与恢复竞争。
- 每个会话最多多出一次较小 JSON 字段的写事务（去抖后），不影响消息写入路径。
- 宿主页面仍拿不到草稿：扩展页面隔离与既有的消息来源校验不变。
- 会话记录的更新统一走字段级单事务：`update()` 用 `Database.updateConversation()` 在事务内读-改-写，
  消息追加只用 `touchConversation()` 刷新 `updatedAt`；不再有「按过期快照整条 put」的路径，
  并发草稿写入不会被标题/摘要/工作区更新覆盖。
- 内存缓存（草稿/阅读位置）按访问过的会话累积、暂未设上限，只存小对象；后续视图接入时可按最近 N 个会话淘汰。

## 后续行动

1. 三栏主界面/设置（#440 起）复用同一组 hook，不要另建草稿状态。
2. 单一操作端与视图交接（#443/#444）在切换操作端时先 flush 草稿，并用同一版本号机制拒绝旧结果回填。
3. 若将来要在设置返回后恢复原会话的阅读位置，沿用 `getChatState()`；不要在设置期间主动导航时回退最新网页。
