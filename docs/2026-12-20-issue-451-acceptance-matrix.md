# #451 双浏览器完整旅程与异常恢复验收矩阵

关联：#451、父规格 #438；后续修订决策 #491（悬浮聊天手机形态与球窗联动）。

## 验收环境

| 目标                     | 环境                                                                                | 说明                                                                                                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 桌面系统                 | Linux 6.18.68-1-MANJARO                                                             | Node v24.22.3                                                                                                                                                                                                                                                                                  |
| Chrome（正式渠道稳定版） | Google Chrome 159.0.8154.112（Linux 官方稳定版安装包，经 `CHROME_EXECUTABLE` 指定） | Chrome 137+ 正式版不再接受 `--load-extension`，验收脚本改用官方推荐的 CDP `Extensions.loadUnpacked` 装载真实构建产物 `dist/chrome-mv3`（需 `--enable-unsafe-extension-debugging` 并移除 Playwright 默认 `--disable-extensions`）；headless 下 `tabs.createSplit` / `tabs.unsplit` 原生分屏可用 |
| Chrome for Testing       | Google Chrome for Testing 159.0.8154.6（Playwright 1.65.2，`channel: 'chromium'`）  | 全量 E2E 套件与验收旅程均通过真实构建产物加载扩展执行，原生分屏 API 可用                                                                                                                                                                                                                       |
| Firefox                  | Mozilla Firefox 162.0.1（发布版）/`web-ext@10.9.0` 临时加载 `dist/firefox-mv3`      | 通过 WebDriver BiDi 驱动真实浏览器；验证不可用提示、浮窗与工具栏主界面路径                                                                                                                                                                                                                     |

## 自动化执行记录（2026-12-20）

| 命令                                                                                                                                                | 结果                                         | 覆盖                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run pre-release`                                                                                                                               | ✅ exit 0                                    | `test:run` 266 文件 / 3693 用例通过；`test:manifest` 通过；`build:all` 双目标构建通过；`check:size` 三包均 ≤ 2048KB（Chrome 1692KB / Firefox 1692KB / sources 1132KB）；`verify:manifest` 双目标全部通过 |
| `npm run lint`                                                                                                                                      | ✅ exit 0                                    | 0 error / 132 warning（既有 no-console 基线）                                                                                                                                                            |
| `npm run typecheck`                                                                                                                                 | ✅ exit 0                                    | 含 `wxt prepare` + `tsc --noEmit`                                                                                                                                                                        |
| `npx playwright test --reporter=line`                                                                                                               | ✅ 40 passed，1 flaky（重试后通过）          | 串行（`workers: 1`）真实扩展 E2E 共 41 条（既有 39 条 + 新增 2 条验收旅程）                                                                                                                              |
| `npx playwright test e2e/page-interaction.spec.ts --grep "动作可操作性自动等待" --retries=0`                                                        | ✅ 1 passed（3.5s）                          | 复验完整套件中唯一 flaky 用例单独无重试通过（首次波动来自并发负载）                                                                                                                                      |
| `npx playwright test e2e/acceptance.spec.ts --retries=0`（Chrome for Testing 159）                                                                  | ✅ 2 passed（35.1s）                         | 原生分屏完整旅程 + 已有用户分屏 occupied 场景                                                                                                                                                            |
| `CHROME_EXECUTABLE=<chrome-stable>/google-chrome npx playwright test e2e/acceptance.spec.ts --retries=0`（Google Chrome 159.0.8154.112 正式稳定版） | ✅ 2 passed（20.2s）                         | 正式渠道 Chrome 稳定版原生分屏、焦点、表单、设置与返回实测通过（CDP `Extensions.loadUnpacked` 装载真实构建产物）                                                                                         |
| `npm run test:firefox-acceptance`                                                                                                                   | ✅ exit 0，20 行 ✅（含安装步骤，19 项检查） | 真实 Firefox 162.0.1：工具栏主界面、不可用提示、浮窗 iframe、禁用展开原因、抽屉设置、原网页表单/文档保持                                                                                                 |

## 人工验收记录（2026-12-27）

- 环境：Firefox 桌面版（有头浏览器，临时加载 `dist/firefox-mv3`）
- 工具栏入口：点击浏览器工具栏原生扩展按钮打开主界面，入口行为正常
- 完整旅程：跨站任务、审批/确认与返回悬浮聊天流程通过，原网页与草稿保持
- 结论：此前保留的 Firefox 原生工具栏点击与 Firefox 完整旅程两项人工验收已通过

### 新增自动化资产

- `e2e/acceptance.spec.ts`：Chrome/Chromium 侧 #451 验收旅程
  - `完整旅程：浮窗草稿 → 原生分屏 → 宽窄布局/设置 → 切换会话 → 定位/返回悬浮聊天`
  - `已有用户分屏：展开返回 occupied，不拆用户布局且原浮窗仍可用`
- `scripts/firefox-acceptance.mjs`（`npm run test:firefox-acceptance`）：Firefox 侧 WebDriver BiDi 真实浏览器验收，不依赖加载冒烟替代交互验证。

## 父规格 46 条用户故事逐项证据

状态说明：

- ✅ E2E = 本次真实构建扩展浏览器实测通过
- ✅ 自动化 = 单元/组件测试通过（自动化依据，非浏览器端到端）
- ⚠️ = 与后续修订/当前实现冲突，不能按原故事标记通过

| #   | 用户故事（摘要）                                             | 结果                                       | 自动化依据（文件 / 用例）                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 点悬浮球才展开聊天，不挤压页面                               | ✅ E2E                                     | `e2e/tests/floating-widget.spec.ts`「点击浮动按钮展开浮窗，网页可用宽度不变且球变为收起入口」                                                                                                                                            |
| 2   | 拖动标题栏避开输入区域                                       | ⚠️ 规格冲突（被 #491 2026-12-18 修订覆盖） | #491 决策移除标题栏拖动，改为拖球移动浮窗；替代实测：`floating-widget.spec.ts`「悬浮球保留 12px 停靠边距，拖球时浮窗实时跟随并带 ±16px 迟滞换边」「拖球位移未超过 5px 阈值视为点击，不驱动浮窗移动」「左右两侧停靠时浮窗位于球的另一侧」 |
| 3   | 标题、双侧消息气泡与完整滚动历史                             | ✅ E2E                                     | `e2e/acceptance.spec.ts` 多轮消息 + `chat-scroll-container` 可滚动断言；`MessageBubble.test.tsx`、`ChatView.test.tsx`                                                                                                                    |
| 4   | 底部添加上下文、选模型、输入和发送                           | ✅ E2E                                     | `e2e/acceptance.spec.ts` 实际输入/发送/回复；`MessageInput.test.tsx`、`HomeContentPageTargetSelector.test.tsx`                                                                                                                           |
| 5   | 点关闭符号只收起，稍后继续编辑草稿                           | ✅ E2E                                     | `floating-widget.spec.ts`「再次点击按钮只收起，球恢复为打开入口」「收起再展开保留未发送草稿（iframe 常驻，不终止会话）」                                                                                                                 |
| 6   | 已收起后导航仍保持收起                                       | ✅ E2E                                     | `floating-widget.spec.ts` 跨站恢复用例内「主动收起后导航不自动弹出」                                                                                                                                                                     |
| 7   | 按最近对话找到任务                                           | ✅ E2E + 自动化                            | `e2e/acceptance.spec.ts` 两会话列表切换；`ConversationNav.test.tsx`「按更新时间分为今天与更早，保留传入顺序」「高亮当前会话」                                                                                                            |
| 8   | 显示相关站点图标，也能找到无图标旧会话                       | ✅ 自动化                                  | `ConversationNav.test.tsx`「展示站点线索徽标；没有线索的旧会话仍可选择」；`conversation-site-hints.test.ts`                                                                                                                              |
| 9   | 同站新建独立会话，消息与草稿不混                             | ✅ E2E                                     | `e2e/acceptance.spec.ts` 新会话草稿隔离；`floating-widget.spec.ts`「另开同站标签不继承其他标签的会话与草稿」                                                                                                                             |
| 10  | 跨站导航标题不变，当前网页提示更新                           | ✅ E2E                                     | `floating-widget.spec.ts`「嵌入头部展示会话标题与当前网页」+ 跨站恢复用例标题保持；`e2e/acceptance.spec.ts` 嵌入头部当前网页                                                                                                             |
| 11  | 查看上下文用量环及用量和上限                                 | ✅ 自动化（组件）                          | `ContextUsageRing.test.tsx`（0-100/clamp/hover 千位格式/阈值映射）                                                                                                                                                                       |
| 12  | 切到查航班会话只切聊天，不丢订单页、不直接操作订单           | ✅ E2E                                     | `e2e/acceptance.spec.ts` 新会话显示「操作目标 · 未选择」，订单页仍存在；切回原会话后目标恢复                                                                                                                                             |
| 13  | 明确选择「使用此页」或另选网页                               | ✅ E2E + 自动化                            | `floating-widget.spec.ts`「嵌入单页选择器：折叠态、底部弹层、当前页/候选互斥、选择与清除」；`PageTargetSelector.test.tsx`                                                                                                                |
| 14  | 选页只列当前窗口可用网页，不跨窗口误选                       | ✅ 自动化                                  | `page-targets.test.ts`「两个窗口有同域标签时只返回发起窗口候选，不跨窗口合并」「拒绝伪造未登记窗口跨窗选页」；`PageTargetSelector.test.tsx` 候选过滤                                                                                     |
| 15  | 目标关闭/移走显示失效与重新选页入口                          | ✅ 自动化                                  | `page-targets.test.ts`「目标关闭、移窗、受限或窗口未登记时给出可解释状态，不寻找同域替代页」；`PageTargetSelector.test.tsx`「目标失效时以警示态显示『目标失效 · 重新选择』」                                                             |
| 16  | 宽屏展开显示最近会话 + 聊天，原网页保留在原生分屏            | ✅ E2E                                     | `e2e/acceptance.spec.ts` 原生分屏真实配对（两标签同窗口、相同 `splitViewId`），1280 宽显示 `conversation-nav`，原订单页独立保留                                                                                                          |
| 17  | 窄屏导航自动折叠为抽屉，变宽恢复                             | ✅ E2E                                     | `e2e/acceptance.spec.ts` 420 宽显示 `drawer-toggle`，1280 宽恢复 `conversation-nav`；`e2e/settings.spec.ts` 宽/抽屉布局                                                                                                                  |
| 18  | 改变分屏宽度保留草稿、阅读位置、输入焦点                     | ✅ E2E                                     | `e2e/acceptance.spec.ts` 收窄/放宽前后断言草稿、`document.activeElement`、`chat-scroll-container` 滚动位置（允许一个消息行高重排偏差，不重置回顶部）                                                                                     |
| 19  | 展开/解除分屏不重新加载原文档，保留表单/登录态               | ✅ E2E                                     | `e2e/acceptance.spec.ts` 展开与返回后 `window.__docMarker`、`#order-note` 表单值均保持原样                                                                                                                                               |
| 20  | 点「定位网页」聚焦原标签，不误导航聊天标签                   | ✅ E2E                                     | `e2e/acceptance.spec.ts` `chat-header-locate` 使既有订单标签 `active=true`，订单标签仍为 1 个，无新建窗口/标签；扩展不自建地址栏                                                                                                         |
| 21  | 已有分屏时复用准确匹配组合，不拆其他分屏                     | ✅ E2E + 自动化                            | `e2e/acceptance.spec.ts`「已有用户分屏…occupied」保留用户配对且不新建标签；`widget-split.test.ts`「原网页已与其他标签分屏时报告 occupied，保持用户布局与浮窗」、`split-view.test.ts` paired/occupied                                     |
| 22  | 分屏中点网页悬浮球只定位主界面，不出现第二入口               | ✅ 自动化                                  | `widget-split.test.ts`「主界面存活时点球只聚焦聊天标签且重复点击幂等」「同会话跟随到另一承载标签后：点球/展开只定位已存在主界面」                                                                                                        |
| 23  | 点「返回悬浮聊天」带回现在看的会话                           | ✅ E2E                                     | `e2e/acceptance.spec.ts` 在「查航班任务」会话返回后浮窗标题与草稿均为该会话                                                                                                                                                              |
| 24  | 直接关闭分屏只留下悬浮球，不自动展开                         | ✅ 自动化                                  | `widget-split.test.ts`「直接关闭聊天标签后点球只打开原会话浮窗」「浏览器直接解除分屏（非应用返回）后点球回到浮窗并清理失效配对」                                                                                                         |
| 25  | 展开失败原界面仍可用并说明原因                               | ✅ E2E                                     | `e2e/acceptance.spec.ts` occupied 提示条展示 + 原浮窗草稿仍可编辑；`widget-split.test.ts` 创建失败/超时回退分支                                                                                                                          |
| 26  | 无法自动分屏时明确提示，仍可用浮窗和工具栏标签页             | ✅ E2E（Firefox）                          | `scripts/firefox-acceptance.mjs`：Firefox 主界面分屏按钮标注不支持原因、点击显示 `splitView.status.unsupported` 提示且不新建标签；浮窗嵌入头展开按钮禁用并展示原因；主界面与浮窗均可用                                                   |
| 27  | 受限页下工具栏能打开聊天和设置，并指出本页不可操作           | ✅ 自动化                                  | `background-entrypoint.test.ts` 工具栏入口复查/创建主界面标签；`page-targets.test.ts` 受限页不可操作；`PageTargetSelector.test.tsx`「当前页不可操作、URL 为空或已是目标时禁用『使用此页』并说明原因」                                    |
| 28  | 从导航底部进入设置，按四组九项找到原有功能                   | ✅ E2E                                     | `e2e/settings.spec.ts` 9 个分类 tab；`scripts/firefox-acceptance.mjs` Firefox 主界面设置 9 项与返回                                                                                                                                      |
| 29  | 窄屏用同样抽屉访问设置分类                                   | ✅ E2E                                     | `e2e/settings.spec.ts` drawer 布局；`floating-widget.spec.ts` 嵌入抽屉设置流程；Firefox 脚本浮窗抽屉设置                                                                                                                                 |
| 30  | 设置项保存（原描述为自动保存，已按 #464 修订为逐项手动保存） | ✅ 人工验收 + 自动化                       | 以 #464 逐项手动保存为准：`SettingsManualSave.test.tsx`「编辑只改草稿，点击 header 保存按钮后才提交」「保存失败保留草稿，可重试或放弃」；2026-12-27 人工验收通过                                                                         |
| 31  | 无效连接参数不覆盖可用配置                                   | ✅ 自动化                                  | `provider-draft.test.ts` 校验失败拒绝；`ProviderWizard.test.tsx`「保存时校验失败显示中文提示」「无效端点只提示，失焦不调用保存，也不泄露输入的地址」                                                                                     |
| 32  | 聊天模型与语音识别独立配置                                   | ✅ 自动化                                  | `ProviderWizard.test.tsx`「编辑已有 provider 时不再展示语音转写模型」；`AsrSettingsSection.test.tsx` 独立 Provider 增删改/密钥保留；`provider-readiness.test.ts`                                                                         |
| 33  | 保存失败显示错误项、保留输入、可重试或放弃                   | ✅ 自动化                                  | `SettingsManualSave.test.tsx`「保存失败保留草稿，可重试或放弃且错误不泄露底层信息」「失败时展示重试与放弃入口」                                                                                                                          |
| 34  | 删除、测试连接、授权等独立操作需明确触发                     | ✅ 自动化                                  | `DataSettingsSection.test.tsx` 清空授权/添加/撤销/删除；`SettingsPanel.test.tsx`、`SettingsControls.test.tsx` 测试连接与独立操作                                                                                                         |
| 35  | 返回聊天恢复会话/草稿/阅读位置，并保留设置期间的最新网页     | ✅ E2E + 自动化                            | `e2e/settings.spec.ts` 会话、草稿、滚动位置与返回；`SettingsJourney.test.tsx`、`ChatDraftPersistence.test.tsx`、`ChatReadPositionPersistence.test.tsx`；页面目标会话隔离见 `PageTargetSelector.test.tsx`                                 |
| 36  | 同标签跨站/刷新/前进后退恢复会话与未发送草稿，不重发         | ✅ E2E                                     | `floating-widget.spec.ts`「同一标签页跨站/刷新/前进后退恢复会话、消息与草稿，且不重发消息」+ mock 模型请求计数不变                                                                                                                       |
| 37  | 按计划到达商品页后安全继续只读步骤                           | ✅ E2E + 自动化                            | `e2e/page-interaction.spec.ts` 导航/旧 ref 失效/预期待确认；`tool-loop-adapter-cross-site.test.ts`「已选标签上的预期跨站导航可继续并更新 URL」「跨站成功后剩余步骤仅只读」；`run-continuation.test.ts`                                   |
| 38  | 改道/目标不明时暂停并显示最后进度                            | ✅ 自动化                                  | `run-continuation.test.ts`「目标缺失/移窗/受限/改道分别暂停并保留最后进度」；`agent-run-continuation.test.ts`「核验失败时暂停并展示原因与最后进度」；`PageTaskPauseNotice.test.tsx`                                                      |
| 39  | 接管请求等待明确完成，不误判已登录                           | ✅ E2E + 自动化                            | `e2e/page-interaction.spec.ts`「敏感字段硬拒绝与接管」；`tool-loop-adapter-handover.test.ts`、「用户完成后只返回 completed，不产生任何批准状态」；`HandoverCard.test.tsx`                                                                |
| 40  | 切换界面接续同一条流式回复，无法接回保留片段并标记中断       | ✅ 自动化                                  | `agent-run-host.test.ts`「界面重载后接续同一运行与同一条流式消息，不产生第二次模型请求」「执行者丢失时按已持久化记录标记中断」「流式草稿按 runId 持久化」；`MessageBubble.test.tsx` 中断标记                                             |
| 41  | 只有当前操作端能处理仍有效审批，不重复批准/带旧确认到新页    | ✅ 自动化                                  | `agent-run-host.test.ts`「只允许操作端审批/停止，过期端重复提交不生效」；`AppControlHandoff.test.tsx`；`widget-split.test.ts`「真实协调器 + 宿主控制权交接集成…」                                                                        |
| 42  | 提交结果不明先核对再决定，不盲目重试                         | ✅ 自动化                                  | `agent-run-continuation.test.ts`「写/破坏性结果未知不自动续跑，标记 resultUnknown 并保留核对提示」；`run-summary.test.ts` 未知状态统计；`MessageBubble.test.tsx` 未知状态提示                                                            |
| 43  | 助手打开前台商品页时聊天/草稿随任务迁移，原页只留球          | ✅ 自动化                                  | `widget-follow.test.ts`「任务前台新开且加载完成仍在前台：迁移会话与开合，原页只留球并保留可接回入口」                                                                                                                                    |
| 44  | 后台开页、手动开页、激活旧标签不自动搬会话                   | ✅ 自动化                                  | `widget-follow.test.ts`「后台开页不登记，之后手动激活也不补触发」「手动开页/仅激活旧标签没有待交接记录」                                                                                                                                 |
| 45  | 返回原标签可主动点球接回会话，不自动接管                     | ✅ 自动化                                  | `widget-follow.test.ts`「用户在原页主动点球接回：收起另一承载页，同会话同时只展开一处」「迁移后原页可再次主动接回并显示同一会话」                                                                                                        |
| 46  | 快速重复展开/返回/恢复缓存不重复发送、执行或审批             | ✅ E2E + 自动化                            | `floating-widget.spec.ts` 跨站恢复请求计数不变；`widget-split.test.ts`「重复展开相同网页不重复创建配对或运行」「并发展开共享同一次任务」；`agent-run-host.test.ts` 并发/过期端幂等测试                                                   |

## 异常恢复场景覆盖（#451 验收标准 3）

| 场景                      | 自动化依据                                                                                                                                                                    | 本次浏览器实测                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 交接中导航 / 跨站只读续跑 | `tool-loop-adapter-cross-site.test.ts`、`agent-run-continuation.test.ts`、`e2e/page-interaction.spec.ts` 导航用例                                                             | Chrome 侧 `e2e/acceptance.spec.ts` 分屏后定位原网页 |
| 用户改道 / 目标不明暂停   | `run-continuation.test.ts`「改道分别暂停并保留最后进度」、`PageTaskPauseNotice.test.tsx`                                                                                      | 单测/组件覆盖                                       |
| 后台标签不搬会话          | `widget-follow.test.ts`「后台开页不登记，之后手动激活也不补触发」                                                                                                             | 单测覆盖                                            |
| 受限页                    | `page-targets.test.ts`、`PageTargetSelector.test.tsx`、`background-entrypoint.test.ts`                                                                                        | 单测/组件覆盖（未单独在真实 `chrome://` 页复验）    |
| 已有用户分屏              | `e2e/acceptance.spec.ts`「已有用户分屏…occupied」、`widget-split.test.ts` occupied                                                                                            | ✅ 真实 Chrome for Testing 159 原生分屏实测         |
| 多窗口                    | `page-targets.test.ts`「两个连接各自固定窗口，A 不能验证/定位 B 的标签」「两个窗口有同域标签时只返回发起窗口候选」                                                            | 单测覆盖                                            |
| 目标移除 / 移窗           | `page-targets.test.ts`「目标关闭、移窗…」；`widget-split.test.ts`「移除原网页标签也清理交接记录」「返回前页面标签已缺失时保留配对」                                           | 单测覆盖                                            |
| 旧缓存 / 旧记录           | `agent-run-host.test.ts`「旧/损坏记录不猜测运行状态」；`ChatDraftPersistence.test.tsx` 旧会话无草稿兼容                                                                       | 单测覆盖                                            |
| 迟到审批 / 过期控制端     | `agent-run-host.test.ts`「过期端重复提交不生效」；`widget-split.test.ts`「等待期间解除分屏/超时后迟到 confirm 失败」                                                          | 单测覆盖                                            |
| 未知提交 / 结果未知       | `agent-run-continuation.test.ts`「写/破坏性结果未知不自动续跑，标记 resultUnknown」；`tool-loop-adapter.test.ts` 未知状态/失败区分                                            | 单测覆盖                                            |
| 真实请求与副作用计数      | `floating-widget.spec.ts` 跨站恢复 mock 模型请求计数不变；`e2e/acceptance.spec.ts` mock 请求记录 + 原页 DOM/表单标记校验；`page-interaction.spec.ts` 表单/滚动/按钮副作用断言 | ✅ Chrome 真实扩展 E2E；Firefox 真实扩展交互实测    |

## 修订记录与边界说明

1. **`#30` 保存策略已确认**：以 #464「所有设置改为逐项手动保存」为准，本矩阵已按手动保存口径更新并验收通过。
2. **`#2` 标题栏拖动**：已被 #491 2026-12-18 修订为拖球移动浮窗（标题栏拖动移除）；按后续修订验收并已实测替代行为，原故事字面不再成立。
3. **Firefox 工具栏按钮原生 chrome UI 点击**：headless BiDi 无法点击浏览器 chrome 工具栏按钮；2026-12-27 已通过有头 Firefox 人工验收补齐，`background-entrypoint.test.ts` 仍覆盖 `action.onClicked` 的复用/新建/并发逻辑。
4. **Firefox 完整聊天/审批/跨页恢复**：此前只在 Chrome 真实扩展 E2E 与双端共享单测中覆盖；2026-12-27 已通过 Firefox 真实浏览器人工验收补齐完整旅程。
5. **受限页/旧缓存/迟到审批等边界**：以单元/组件测试为自动化依据，未全部在真实浏览器 E2E 中单独复现；结论明确标注了依据类型，不将单测结果冒充真实浏览器实测。
6. **全量 E2E 与正式 Chrome 稳定版范围**：全量 41 条 E2E 套件运行于 Chrome for Testing 159；`e2e/acceptance.spec.ts` 的验收旅程额外在 Google Chrome 159.0.8154.112 正式稳定版实测通过，其余既有 39 条用例未在正式版渠道逐条重跑。

## 结论

- 真实构建扩展的双浏览器验收通过：Google Chrome 159.0.8154.112 正式稳定版与 Chrome for Testing 159 的原生分屏验收旅程各 2 条 E2E 通过；Firefox 162.0.1 WebDriver BiDi 验收 19 项检查通过；2026-12-27 Firefox 工具栏原生按钮点击与完整跨站/审批/返回浮窗旅程人工验收通过。
- 全量门禁（pre-release、lint、typecheck、双目标构建、清单/体积/安全策略回归）通过；全量 E2E 40 passed + 1 flaky（单独无重试复验通过）。
- 46 条用户故事逐项证据完整，`#30` 已按 #464 手动保存口径确认，Firefox 两项人工验收已补齐；#451 验收通过，可关闭本 issue 与父规格 #438。发布仍需按发布流程执行，不由本验收自动放行。
