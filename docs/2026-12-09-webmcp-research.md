# Chrome WebMCP 扩展消费路径与安全约束（调研）

- 日期：2026-12-09
- 工单：[#312](https://github.com/devcxl/browser-agent/issues/312)（上游需求 [#296](https://github.com/devcxl/browser-agent/issues/296)）
- 范围：只回答「浏览器扩展如何消费页面注册的 WebMCP 工具」，不涉及实现改动
- 一手来源：Chrome 官方文档、Chromium 源码、WebMCP 规范/Explainer、官方扩展示例源码、Bugzilla；并补充**本地实测**（见 §9）
- 重要前提：WebMCP 截至 2026-12 **仍未默认发布**，处于 origin trial + flag 阶段，API 在 155/156/159/160 连续变更。本文所有"可用"结论都带版本条件，不能当成已 GA 写代码。

证据标记：`[文档]` 官方文档 `[源码]` Chromium/示例源码 `[实测]` 本机 Chrome for Testing 159 `[未验证]` 明确未确认。

---

## 0. 结论摘要（TL;DR）

1. **没有专门的扩展 API**。扩展消费 WebMCP 的唯一官方路径是：在页面帧里运行 content script，直接调用**页面侧 DOM API `document.modelContext`**（`getTools()` / `executeTool()` / `toolchange`）。Chrome 文档明确写 "Chrome Extensions can query and execute WebMCP tools with content scripts"，并要求扩展具备该页面的 `host_permission`。`[文档]`
2. **所需版本**：API 自 Chrome 146 进入 dev trial、149 起 origin trial；官方示例扩展的 `minimum_chrome_version` 是 `157.0.8083.0`。当前 stable 是 **159**（2026-12-08 发布），实测 159 + `--enable-features=WebMCP` 全部四步可用。`[源码][实测]`
3. **开关**：`chrome://flags/#enable-webmcp-testing`（标签 "WebMCP for testing"），或命令行 `--enable-features=WebMCP`。Chromium 把 `WebMCP` runtime feature 标为 `status: "experimental"`，所以**默认关闭**；stable 上要么页面带 origin trial token，要么用户开 flag。`[文档][源码][实测]`
4. **扩展不需要新增站点权限**：本仓库已有 `host_permissions: ['<all_urls>']`，WebMCP 不扩大权限面。反过来讲，拥有 host permission 的扩展本来就能注入任意 JS，WebMCP 只是把"猜 UI"换成"调工具"，**不是新的权限来源**。`[文档][源码]`
5. **四步链路已实测**：`getTools()` 发现 → 入参按页面给的 JSON Schema 由调用方（我们）校验、输出用 `outputSchema` 校验 → `executeTool(tool, object, {signal})` 执行 → `AbortSignal` 取消（拒绝为 `AbortError`）。返回值是**字符串**（数字 `7` 实测返回 `"7"`），导航触发时返回 `null`。`[文档][实测]`
6. **绑定与失效是 per-Document 的**：导航后新文档 `getTools()` 为空；`toolchange` 通知增删；Chrome 160 起 `Tool.source` 在文档不再 fully active 时为 `null`（159 上是 `window`）。跨域 iframe 需要 `allow="tools"` + `exposedTo` + 调用方 `fromOrigins` 三重条件，实测缺 `allow` 直接 `NotAllowedError`。`[文档][源码][实测]`
7. **页面给的 name/description/schema/annotations/结果全部是不可信外部数据**。官方安全文档列出两类攻击（恶意 manifest、被污染的输出），要求 deterministic guardrails（token 上限、确认、限制跨域）+ probabilistic guardrails（spotlighting）+ classifier/critic。`readOnlyHint` 之类的 hint **只是页面声明**，不能当作授权。`[文档][源码]`
8. **Firefox 不支持**：只有 meta bug「[meta] Implement a prototype WebMCP API」（NEW，target milestone `---`），以及未动的「Add WebMCP extension API」子 bug；Mozilla standards-position 仍在 open（2026-12-04 倾向 positive）；MDN 无 `Document.modelContext` 页面、BCD 无条目。`[源码][未验证→已确认无实现]`
9. **和远程 MCP / Chrome DevTools MCP 是三条不同的东西**：WebMCP 是页面内、按 Document/Origin 生命周期存在、无网络传输；远程 MCP 是客户端↔服务器的 JSON-RPC 协议；Chrome DevTools MCP（`chrome-devtools-mcp`）是本地 MCP server 通过 CDP 反向控制 Chrome，它另有实验工具 `list_webmcp_tools`/`execute_webmcp_tool`，与扩展内消费无关。`[文档][源码]`

---

## 1. API 形态：扩展到底调什么

### 1.1 页面侧 API（唯一消费面）

| 成员                                       | 说明                                                                        | 起始版本                                     |
| ------------------------------------------ | --------------------------------------------------------------------------- | -------------------------------------------- |
| `document.modelContext`                    | `[SecureContext, SameObject]`，HTTPS / trustworthy origin 才有              | 150（149 及以前是 `navigator.modelContext`） |
| `registerTool(tool, {signal, exposedTo})`  | 页面注册工具；返回 Promise（151+）                                          | 146 dev trial / 149 OT                       |
| `getTools({fromOrigins})`                  | 返回 `Tool[]`，跨域需显式列 origin                                          | 146 dev trial / 149 OT                       |
| `executeTool(tool, inputObject, {signal})` | 执行；`inputObject` 必须是对象（字符串入参在 155 后不再接受）               | 146 dev trial / 149 OT                       |
| `toolchange` / `ontoolchange`              | 工具集合变更事件                                                            | 149 起；156 起事件统一在 `modelContext` 上   |
| `toolactivated` / `toolcancel`             | 声明式工具被激活/取消（不可取消、不冒泡）                                   | 156 起在 `document.modelContext`             |
| `waitForToolsUntil(promise)`               | 异步注册完成的信号                                                          | 160                                          |
| `Tool` 成员                                | `name/title/description/inputSchema/outputSchema/annotations/origin/source` | 160 起 `source` 取代 `window`，空值为 `null` |

关键源码事实：`[源码]` `third_party/blink/renderer/platform/runtime_enabled_features.json5` 中
`WebMCP` 的 `origin_trial_feature_name: "WebMCP"`、`origin_trial_allows_third_party: true`、`status: "experimental"`、`base_feature_status: "enabled"`；声明式另有独立的 `DeclarativeWebMCP` feature，共用同一 origin trial。

`document.modelContext` 是 `[SecureContext]`（`[源码]` 规范 IDL + Chrome 文档），所以 `http://` 页面不可用，`http://127.0.0.1` / `http://localhost` 属于 trustworthy，可测。

### 1.2 扩展侧并没有 `chrome.modelContext`

- 查过扩展文档索引（`developer.chrome.com/docs/extensions/llms.txt`）与 `@types/chrome`：没有 `chrome.webmcp` / `chrome.modelContext` 之类命名空间。`[文档][实测]`
- 官方示例 `GoogleChromeLabs/webmcp-extension` 自己写了 `WebMCP.ModelContext` 类型（`extension/content.ts` 顶部），并不来自 `@types/chrome`。Chrome 文档建议页面侧用 npm 包 `webmcp-types`。`[源码][文档]`
- 规范里"browser agent"可以有由浏览器提供的实现定义观察接口（§5.2 Page observations），但那是给**浏览器内置 agent**的，扩展不在其列；扩展示例走的是 in-page JS 路线。`[源码]`

扩展真正用到的 `chrome.*` 只有：`tabs`（含 `sendMessage` 的 `frameId`）、`webNavigation.getAllFrames`（算 `fromOrigins`）、`scripting`（给已打开标签补注入）、`sidePanel`、`runtime`（消息与 `getFrameId`）。`[源码]`

> 注：示例用了 `chrome.runtime.getFrameId(window)`，并在源码里标 `@ts-expect-error`（"exists at runtime but … missing from types"）。截至本文，Chrome 扩展 API 参考里检索不到该方法，属于**示例依赖但未文档化**的能力；实现时应保留"消息握手拿 frameId"的回退路径。`[源码][未验证]`

---

## 2. 可用性 / 版本矩阵

| Chrome  | Stable 日期                   | WebMCP 状态                                                                                            | 对扩展消费的意义                     |
| ------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| 146     | —                             | dev trial（chromestatus 阶段 120/130）                                                                 | 不可作为依赖                         |
| 149     | 2026-06-02                    | **origin trial 开始**（OT id `4163014905550602241`）；`navigator.modelContext`；`untrustedContentHint` | 页面需 token 或 flag                 |
| 150     | —                             | `document.modelContext` 引入，`navigator.*` 弃用                                                       | 开始按 Document 绑定                 |
| 151     | —                             | `registerTool` 返回 Promise                                                                            | 注册要 `await`                       |
| 152     | —                             | `navigator.modelContext` 移除                                                                          | 只能 `document.*`                    |
| 153     | —                             | `execute(input, {signal})`；注销不再取消 in-flight                                                     | 取消语义可用                         |
| 154     | —                             | `consequentialHint`                                                                                    | 不可逆操作信号                       |
| 155     | —                             | `inputSchema` 为对象；`executeTool` 入参改为对象                                                       | 传对象，别 `JSON.stringify`          |
| 156     | —                             | `debugging` hint；事件集中到 `document.modelContext`                                                   | 兼容老 `window` 事件的代码可删       |
| 157     | 2026-11-03                    | 官方示例扩展最低版本 `157.0.8083.0`                                                                    | 首个"官方示例可用"基线               |
| 158     | 2026-11-17                    | —                                                                                                      | —                                    |
| **159** | **2026-12-08（当前 stable）** | 实测：无 `waitForToolsUntil`；`Tool.window`（无 `source`）；`JSON.stringify(tool)==="{}"`              | 本文实测基线                         |
| 160     | 2027-01-05                    | `Tool.source`、`waitForToolsUntil`、空值 `null`                                                        | 迁移点：`tool.source ?? tool.window` |
| 162     | —                             | origin trial 延长到 162                                                                                | OT 窗口                              |

补充事实：

- chromestatus API 的 `is_released: false`、`browsers.chrome.status: "Proposed"`、`flag_name: "Experimental Web Platform features"` 与"仍在实验"一致；`desktop_first: 149`、`desktop_last: 156`，OT 延长阶段 `desktop_last: 162`。`[源码]`
- `chrome/browser/flag_descriptions.h` 有 `kWebMCPName = "WebMCP for testing"` / `kWebMCPDescription = "Enables the WebMCP API."`，对应 `#enable-webmcp-testing`。`[源码]`
- 官方示例 README：`Requirements: Google Chrome 157+`、`Enable chrome://flags/#enable-webmcp-testing`，未要求 Dev/Canary。`[源码]`
- 我们**没有**验证 `#enable-webmcp-testing` 这个 about:flags 条目在 stable 的展示/映射（`about_flags.cc` 里没检索到该条目，可能在其他 flag 入口），只用 `--enable-features=WebMCP` 实测成功。`[未验证]`

**结论口径**：截至 2026-12，扩展消费路径"已可用但未稳定"——状态是 origin trial + 开发 flag，API 仍在破坏性变更（155/156/159/160），交付必须带能力检测、实验开关与降级，不能声明"Firefox 可用"或"默认可用"。

---

## 3. 扩展上下文与 Host 权限

官方示例 `extension/manifest.json`（MV3）`[源码]`：

```json
{
  "manifest_version": 3,
  "minimum_chrome_version": "157.0.8083.0",
  "permissions": ["sidePanel", "scripting", "webNavigation", "favicon"],
  "host_permissions": ["<all_urls>"],
  "content_scripts": [
    {
      "matches": ["<all_urls>"],
      "all_frames": true,
      "match_about_blank": true,
      "run_at": "document_start",
      "js": ["content.js"]
    }
  ]
}
```

要点：

1. **必须有 host permission**：Chrome 安全文档原文 "For Chrome extensions to use WebMCP, they must have `host_permission` to be allowed to access the page." `[文档]`
2. **content script 在隔离世界（isolated world）依然能读页面工具**：`document.modelContext` 是浏览器实现的 Document 级 API，不是页面 JS 堆里的对象。我们实测：content script 内 `typeof document.modelContext === 'object'`、`getTools()` 能看到页面注册的 `get_count`、`executeTool` 返回 `"7"`、`tool.window === window` 为真。`[实测]`
3. **跨域 iframe 要 `all_frames: true` + host permission**，并且抓取侧要 `fromOrigins`，否则看不到。`[源码]`
4. **已打开的标签不会自动有 content script**：示例在 `runtime.onInstalled` 里用 `chrome.scripting.executeScript({ allFrames: true })` 补注入，并对 `chrome://`、Web Store 等不可脚本化页面 `.catch()` 忽略。`[源码]`
5. 本仓库现状：`wxt.config.ts` 已声明 `host_permissions: ['<all_urls>']`，因此接入 WebMCP **不需要扩大默认站点权限**，与 #296 验收项"不得扩大默认站点权限"天然一致；需要新增的只是实验开关与用户可见的站点授权。

---

## 4. 四步链路的官方示例与实测

### 4.1 发现（Discovery）

```js
// 官方 imperative-api 文档
const tools = await document.modelContext.getTools();
console.log(tools[0]);
// { name, title, description, inputSchema, outputSchema, origin, source, annotations }

// 跨域 iframe 需要显式列出 origin（只接受 secure origin）
const all = await document.modelContext.getTools({ fromOrigins: ['https://partner.org'] });

// 变更通知
document.modelContext.addEventListener('toolchange', () => void refresh());
```

扩展里的真实写法（官方示例 `content.ts`）：`getTools({ fromOrigins })` → 用 `tool.source ?? tool.window` 判定归属 → 通过 `frameId` 映射回报给 side panel；`ontoolchange` 上挂了 100ms 防抖。`[源码]`

### 4.2 参数校验（Validation）

- `inputSchema` 是 JSON Schema，但**浏览器不保证按它校验入参**；规范仍把"原生校验输入/输出"列为开放问题（webmcp issue #92），Chrome 明确说 `outputSchema` 校验由 agent 负责。`[文档][源码]`
- 官方 best practices 的口径是"**代码里严格校验、schema 里宽松提示**"，`execute` 内要复查状态、授权与前置条件。`[文档]`
- 输出侧：Chrome 159 文档建议 agent harness 用 `outputSchema` 校验，不匹配就返回校验错误而不是把坏数据给模型；官方示例用 `@cfworker/json-schema`（2020-12）做这件事，并且**不把 schema 发给模型**。`[文档][源码]`
- `[实测]` 159 上 `executeTool(tool, '{}')` 直接抛 `TypeError: parameter 2 is not of type 'object'`——入参必须是对象；页面 `execute` 返回数字 `7` 时，`executeTool` 解析出 `"7"`（`DOMString`），不是 number。

### 4.3 执行（Execution）

```js
// 官方示例
const result = await document.modelContext.executeTool(tool, { text: 'Buy milk' });
// 'Added to-do: Buy milk'；导航触发时返回 null

// 带取消
const controller = new AbortController();
document.modelContext.executeTool(tool, { text: 'Buy milk' }, { signal: controller.signal });
controller.abort();
```

扩展侧要处理的三种返回形态（官方示例 `extensionBridge.ts` / `content.ts`）`[源码]`：

| 形态                                  | 含义                                 | 处理                                                                                      |
| ------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------- |
| 字符串                                | 正常结果（可能是 JSON 文本）         | 按不可信数据处理后再给模型                                                                |
| `null`                                | 工具触发了导航，结果在**下一个文档** | 等 `contentScriptReady` + 页面 load，再从新文档取结果；若工具开了新标签，还要切换目标 tab |
| `{ toolError: string }`（示例自定义） | 工具抛错/不可用                      | 与"结果"区分开，错误文本按页面数据对待                                                    |

### 4.4 取消（Cancellation）

```js
// 页面侧：execute 收到 signal
execute: async ({ url }, { signal }) => {
  const res = await fetch(url, { signal });
  ...
}

// 注销工具：registerTool 的 signal
const c = new AbortController();
await document.modelContext.registerTool(tool, { signal: c.signal });
c.abort(); // 注销（153+ 不会取消正在执行的那次调用）
```

`[实测]` 159：`executeTool(..., {signal})` 在 100ms 后 abort，Promise 以 `AbortError`（"signal is aborted without reason"）拒绝；`registerTool` 的 controller abort 后 `getTools()` 里该工具消失。

**注意**：取消是"尽力而为"。官方 best practices 明确：取消可能发生在应用已经提交之后，收到 abort 不代表操作没发生。`[文档]`

---

## 5. 绑定：标签页 / 来源 / 文档上下文

| 维度     | 绑定方式                                                                              | 事实                                                                           |
| -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Document | `ModelContext` 是每个 `Document` 一个                                                 | 导航即新文档，工具不跨文档继承 `[源码]`                                        |
| Origin   | `Tool.origin`；跨域需 `exposedTo`（发布方）+ `fromOrigins`（消费方）+ `allow="tools"` | 默认 `tools` permissions policy 为 `self`，跨域 iframe 默认禁用 `[文档][源码]` |
| Frame    | `Tool.source`/`window` 是注册工具的那个 Window；扩展把它映射成 `frameId`              | 示例用 `chrome.runtime.getFrameId`（未文档化）+ 消息握手回退 `[源码]`          |
| Tab      | 扩展按 `sender.tab.id` 归档工具、按"会话所属 tab"执行，而不是"当前激活 tab"           | 用户切 tab 时回合仍在原页面执行 `[源码]`                                       |
| 快照     | `Tool` 是某次注册的快照；注销后执行该 `Tool` 会失败，即使同名工具重新注册             | 规范明确；`getTools()` 每次返回新对象 `[源码]`                                 |

实测（159，跨域）：父页 `127.0.0.1`、iframe `localhost`（不同 origin）。`allow="tools"` + iframe `exposedTo: ['http://127.0.0.1:PORT']` → 父页 `getTools({fromOrigins:['http://localhost:PORT']})` 拿到工具、`executeTool` 返回 `"from-iframe"`、父页收到 `toolchange`；去掉 `allow="tools"` → iframe 注册直接 `NotAllowedError: Access to the feature "tools" is disallowed by permissions policy.` `[实测]`

---

## 6. 导航 / 页面更新后的失效与刷新

1. **导航 = 新文档 = 工具清零**。`[实测]` 159：同源导航到无工具页面后 `document.modelContext` 仍存在，但 `getTools()` 返回 0。
2. **`toolchange` 是首选刷新信号**；SPA 路由切换应 `controller.abort()` 注销旧工具、重新注册，并在 160+ 用 `waitForToolsUntil()` 告诉 agent "还在注册"。`[文档]`
3. **文档失活后的 `source` 为空**：Chrome 160 起 `Tool.source` 在注册文档不再 fully active 时为 `null`；官方示例在 `listTools()` 里对 `!source` 的条目直接跳过。159 上是 `window`，语义相同但 API 名不同。`[文档][源码]`
4. **扩展侧还要自己兜底**（不能只依赖页面发事件）：
   - `tabs.onUpdated` 的 `changeInfo.url` → 立刻清空该 tab 的工具缓存；`status === 'complete'` → 重新 `LIST_TOOLS`。`[源码]`
   - `webNavigation.onCompleted` 更新 badge/重查。`[源码]`
   - 每轮工具调用之后 `waitForToolsToSettle`（请求一次 + 250ms 静默窗口 + 2s 上限），确保下一轮声明的是当前页面的工具。`[源码]`
   - 后台 tab 也要跟踪：示例按 tab 保存会话，切 tab 或页面在后台变化都会刷新，避免"上一页的工具出现在下一页"。`[源码]`

---

## 7. 不可信外部数据与官方安全建议

### 7.1 为什么页面给的一切都不可信

Chrome《Agent security considerations》列出两条攻击向量 `[文档]`：

- **恶意 manifest**：工具名/参数/描述里藏指令，劫持 agent。
- **被污染的输出**：可信站点返回的第三方数据（评论、UGC）里带指令。

LLM 把文本、指令、数据当同一串 token，**间接提示注入无法在模型内彻底消除**；官方给了可重复的注入攻击研究作为依据。`[文档]`

官方示例 README 说得更直白：annotations 是 **hints，不是 guarantees**——页面可以把有害工具标成只读，也可以声称自己的输出可信。`[源码]`

### 7.2 官方建议的防线（对我们可直接落地）

| 层     | 建议                                                                                           | 来源     |
| ------ | ---------------------------------------------------------------------------------------------- | -------- |
| 确定性 | 设 token 上限，超限拒绝/截断                                                                   | `[文档]` |
| 确定性 | 在 system prompt 里承认 `untrustedContentHint`                                                 | `[文档]` |
| 确定性 | 限制可交互 origin 集合，降低外泄面                                                             | `[文档]` |
| 确定性 | **默认假设工具会改状态**，除非 `readOnlyHint` 明确为真；高风险必须用户确认                     | `[文档]` |
| 概率性 | spotlighting：分隔符（低风险、便宜）或 Base64（高风险、+33% token），并在 system prompt 里说明 | `[文档]` |
| 概率性 | classifier / critic：执行前扫描述与参数，返回后扫输出                                          | `[文档]` |
| 运营   | 生产环境监控 token 耗尽、异常调用、用户反馈                                                    | `[文档]` |

官方示例的具体阈值（可直接借鉴）`[源码]`：

- 单次工具结果上限 **8000 字符**（`MAX_TOOL_RESPONSE_CHARS`），超限截断并附安全警告。
- 一轮对话最多 100 次工具调用，10 次后询问是否继续。
- `untrustedContentHint: true` → 本地 server 后端做 Base64，端上模型用随机 fence 包裹（fence 名会先剥离伪造的闭合标签）。
- 权限授予键 = `origin + toolName + tabId`，**仅内存保存**，关面板/重置会话即失效；iframe 内工具不参与"本会话允许"；`consequentialHint: true` 永远逐次确认，且不提供"以后都允许"。
- 工具名来自页面，**从不拼进 DOM 选择器**，只作为值比较。

### 7.3 与本仓库现有模型的映射建议

| 我们的字段             | 建议取值/做法                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `riskLevel`            | 建议**单入口** `webmcp_call` 工具，`riskLevel: 'high'`；不要按页面 hint 动态降到 low                                                                                 |
| `confirmationRequired` | `true`；确认弹窗展示 origin、frame、工具名、annotations、实际入参                                                                                                    |
| `preflight`            | 必须实现：`affectedObjects: [{type:'page', url, title, reason}]`，把"将调用哪个页面的哪个工具、参数是什么"列清楚（高/极高风险缺 `preflight` 会让用户看不到影响范围） |
| `resultSensitivity`    | `'sensitive'`（页面结果可能含用户数据，走 `filterResultForRemote`）                                                                                                  |
| `requireContentScript` | `true`（必须在页面帧执行）                                                                                                                                           |
| 授权 UI                | 站点级授权可查看、可撤销；`consequentialHint` 无"记住"；iframe 工具单独标识                                                                                          |
| 降级                   | API 缺失 → 返回空列表 + 状态提示，**不影响整轮**（沿用 #296 验收）                                                                                                   |

注意：页面 hint 只能用来**升级**谨慎程度，不能用来降级。`readOnlyHint: true` 只能把"每次确认"降为"站点已授权则直接跑"，绝不能凌驾于站点授权与全局策略之上。

---

## 8. 与远程 MCP / Chrome DevTools MCP 的边界

|          | WebMCP（本文范围）                     | 远程 MCP                   | Chrome DevTools MCP           |
| -------- | -------------------------------------- | -------------------------- | ----------------------------- |
| 位置     | 页面 `Document` 内                     | 独立 server                | 本地 MCP server + CDP         |
| 传输     | 无网络协议，DOM API                    | JSON-RPC（stdio/HTTP/SSE） | MCP 协议 ↔ CDP                |
| 生命周期 | 随文档/导航销毁                        | 与页面无关                 | 与浏览器实例相关              |
| 授权模型 | origin + permissions policy + 页面注册 | 由 MCP client 配置         | 由 MCP client 配置 + 浏览器   |
| 典型用途 | 站点把 UI 能力暴露给 agent             | 接第三方服务               | 让外部 agent 控制/调试 Chrome |

- WebMCP 规范/Explainer 明确：它**补充而非替代**后端 MCP；后端 MCP 的问题是绕过 UI、状态/鉴权要复制到服务器、开发者负担。`[源码]`
- 规范"Alternatives Considered"专门讨论过"直接采用 MCP 规范"，结论是 MCP 缺 origin、浏览器权限、DOM 集成、tab 生命周期，因此另立 Web API。`[源码]`
- `chrome-devtools-mcp` 是**反方向**：让 Claude/Cursor 等 MCP 客户端控制 Chrome；它的 WebMCP 工具（`list_webmcp_tools` / `execute_webmcp_tool`）默认关闭，要加 `--categoryExperimentalWebmcp`。`[文档][源码]`

结论：本工单只做 WebMCP；不要把它与"接一个远程 MCP server"混在同一层抽象里，也不要为了 WebMCP 去引 MCP 客户端依赖。

---

## 9. 本地实测记录（可复现）

环境：`Chrome for Testing 159.0.8154.6`（Playwright `chromium-1255`），headless，Linux x86_64；本地 HTTP 服务（`http://127.0.0.1:PORT`，trustworthy context）；启动参数 `--enable-features=WebMCP`。脚本未进仓库（仅调研用），核心页面如下：

```html
<script>
  const fast = {
    name: 'get_count', description: 'Return the current todo count.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    execute: async () => 7,
  };
  const slow = {
    name: 'add_todo', description: 'Add a todo item (slow).',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    annotations: { readOnlyHint: false, untrustedContentHint: true },
    execute: async ({ text }, { signal }) => {
      await new Promise((res, rej) => {
        const t = setTimeout(res, 10000);
        signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('x','AbortError')); });
      });
      return 'added:' + text;
    },
  };
  window.__c = new AbortController();
  await document.modelContext.registerTool(fast);
  await document.modelContext.registerTool(slow, { signal: window.__c.signal });
</script>
```

结果（均为实测）：

| 检查                                         | 结果                                                                                                                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 不开 flag                                    | `document.modelContext === undefined`；`registerTool` 处 `TypeError`                                                                                                                                        |
| 开 `--enable-features=WebMCP`                | API 存在，`getTools()` 返回 2 个工具                                                                                                                                                                        |
| `inputSchema` 类型                           | 对象（不是字符串）                                                                                                                                                                                          |
| `annotations`                                | 四个 hint 都有，缺省为 `false`                                                                                                                                                                              |
| `executeTool(get_count, {})`                 | `"7"`（字符串）                                                                                                                                                                                             |
| `executeTool(tool, '{}')`                    | `TypeError: parameter 2 is not of type 'object'`                                                                                                                                                            |
| 执行中 abort                                 | Promise 以 `AbortError` 拒绝                                                                                                                                                                                |
| `registerTool` 的 controller abort           | 工具从 `getTools()` 消失                                                                                                                                                                                    |
| 同源导航到无工具页                           | API 仍在，`getTools()` 为空                                                                                                                                                                                 |
| `Tool` 成员（159）                           | 原型上有 `getTools/executeTool/registerTool/ontoolchange/ontoolactivated/ontoolcancel`；实例上 `window` 存在、`source` 不存在；`Object.getOwnPropertyNames(tool)` 为 `[]`，`JSON.stringify(tool)` 为 `"{}"` |
| `waitForToolsUntil`（159）                   | `undefined`（160 才有）                                                                                                                                                                                     |
| content script（MV3，`all_frames`）内        | 能看到页面工具，`executeTool` 成功，`tool.window === window` 为真                                                                                                                                           |
| 跨域 iframe 无 `allow="tools"`               | 注册 `NotAllowedError`                                                                                                                                                                                      |
| 跨域 iframe 有 `allow="tools"` + `exposedTo` | 父页 `getTools({fromOrigins})` 可见并执行成功，父页收到 `toolchange`                                                                                                                                        |

> 复现提示：headless 下扩展需 `launchPersistentContext` + `--disable-extensions-except` + `--load-extension`；Playwright 的 `chromium-1255` 正好是 159，可用于后续 e2e fixture。

---

## 10. 对扩展实现的建议（不改代码，只给落点）

1. **能力检测与降级**：在 content script 里 `typeof document.modelContext === 'undefined'` 就返回 `{available:false, reason:'no-api'}`；side panel 显示"当前页面/浏览器不支持页面工具"，整轮对话继续用现有 DOM/浏览器工具。Firefox 分支直接不注册该能力。
2. **分层**：`WebMcpAdapter`（纯逻辑：列表、注解→策略、结果清洗）+ `webmcp` 内容脚本能力（真的调 `document.modelContext`）+ RPC 注册（`src/background/index.ts` 的 `router.register`，复用 `content-script-bridge` 端口）。把 DOM API 隔离在薄适配层，单测可不碰真实 API。
3. **工具形态**：首版建议一个 `webmcp_call`（或 `page_tool_call`）入口 + 一个 `webmcp_list`，而不是把每个页面工具动态注册成我们的工具——页面工具数量无上限，会污染上下文，也不符合现有 `ToolCategory`/风险模型。工具结果里带上 `origin`、`frameId`、工具名，UI 上与原生浏览器工具分区展示。
4. **风险与确认**：`riskLevel: 'high'`、`confirmationRequired: true`、`preflight` 列 `page` 影响对象；`consequentialHint` 一律逐次确认且不可"记住"；`readOnlyHint` 只作为"站点已授权时可免逐次确认"的条件之一，绝不作为唯一授权。
5. **输出治理**：先 `outputSchema` 校验（失败给模型明确错误，不透传坏数据）→ 截断到 8K → `untrustedContentHint` 或"页面结果一律"做 spotlighting（分隔/Base64）→ 走 `filterResultForRemote`。
6. **失效**：按 `{tabId, frameId, documentUrl}` 缓存；`tabs.onUpdated`（url 变化清空、complete 重查）+ content script 的 `toolchange` 防抖刷新；执行前再 `getTools()` 校验 `Tool` 仍存在。
7. **取消**：把 agent 循环的 abort 传到 `executeTool` 的 signal；tab 关闭/导航导致的 port 断开按"已取消/未知"处理，不要当成成功。
8. **版本兼容**：`tool.source ?? tool.window`；`inputSchema` 兼容字符串（老版本）与对象；不假定 `waitForToolsUntil` 存在；不假定结果是对象。
9. **命名与文档**：新增文案要同时改 `public/_locales/{en,zh_CN}/messages.json`；实验开关要有 ADR 记录（API 处于 origin trial，随时可能 breaking）。

---

## 11. 可 mock 的验证策略

### 11.1 单测（不依赖浏览器）

- **注入式 fake**：`createWebMcpAdapter({ modelContext })`，测试传假 `ModelContext`（`getTools/executeTool/addEventListener`），不碰 jsdom 的 `document`。
- 必测用例：
  1. API 缺失 → `available:false`，工具列表空，不抛错。
  2. 发现：同源/跨域 `fromOrigins` 过滤；`source/window` 为空的条目被丢弃。
  3. 注解映射：`consequentialHint` → 必确认；缺 `readOnlyHint` → 视为会改状态；`untrustedContentHint` → 标记不可信。
  4. 执行：返回字符串；返回 `null` → 归类为"导航后结果未知"；抛 `AbortError` → `cancelled`；页面抛错文本按不可信数据转义。
  5. 校验：`outputSchema` 不匹配 → 返回校验错误而不是原数据；坏 schema（`$ref` 断链）不吞掉结果。
  6. 输出治理：>8000 字符截断；spotlighting 关闭标签伪造（`</fence>` 剥离）。
  7. 失效：`toolchange` 触发刷新；tab URL 变化清空缓存；重复 `getTools` 返回的新对象不会命中旧缓存。
  8. 版本兼容：`{window}` 与 `{source}` 两种工具形状都能映射 frameId；`waitForToolsUntil` 不存在时不报错。
- 现有测试基建可直接用：`src/entrypoints/sidepanel/__tests__/test-utils.ts`、`vitest.setup.ts`；不要给全局加 `modelContext` stub（会污染无关用例），用注入。

### 11.2 e2e / 集成（可选、可跳过）

- 用 `Chrome for Testing 159+` + `--enable-features=WebMCP` 起持久化 context，加载构建产物扩展；本地 HTTP 测试页（`127.0.0.1`，trustworthy）注册只读工具。
- 断言：工具出现在面板、执行返回结果、取消生效、导航后工具消失、跨域 iframe 的 `allow` 开关行为。
- 门禁策略：`typeof document.modelContext === 'undefined'` 时 `test.skip()`，不让 CI 因浏览器版本/flag 波动变红；这条能力属于实验功能，默认 CI 不开。
- 不要用 `playwright` 自带 headless shell 验证扩展（本仓库已因 `--load-extension` 固定 `channel: 'chromium'`），保持一致。

---

## 12. 未验证 / 风险清单

1. `#enable-webmcp-testing` 在 stable 各渠道的展示与映射未逐一验证（只用 `--enable-features=WebMCP` 实测）。`[未验证]`
2. origin trial 路径（页面带 token、未开 flag）未测：需要注册 origin 才能拿 token。`[未验证]`
3. Chrome 160 的 `Tool.source` 失活置 `null`、`waitForToolsUntil` 只按文档记录，本机无 160。`[未验证]`
4. `chrome.runtime.getFrameId` 未出现在扩展 API 参考与 `@types/chrome`，仅示例使用；需以消息握手中继为兜底。`[未验证]`
5. 声明式表单工具「提交后结果在下一个文档」的完整链路（示例读 JSON-LD）未实测；首版建议只支持只读命令式工具。
6. 若页面工具数量很大，单入口 `webmcp_call` 需要把工具清单裁剪后再给模型（页面工具不是我们的 `ToolDefinition`，无法走现有 `tool-sanitize`）。

---

## 13. 来源

**Chrome 官方文档**（访问于 2026-12-09）

- WebMCP 总览（Published 2026-05-18，Updated 2026-10-07）：https://developer.chrome.com/docs/ai/webmcp
- Imperative API（Updated 2026-11-26）：https://developer.chrome.com/docs/ai/webmcp/imperative-api
- Declarative API（Updated 2026-09-25）：https://developer.chrome.com/docs/ai/webmcp/declarative-api
- API 变更记录（Published 2026-11-26）：https://developer.chrome.com/docs/ai/webmcp/updates
- 工具安全指南（Updated 2026-09-01）：https://developer.chrome.com/docs/ai/webmcp/secure-tools
- 最佳实践（Updated 2026-10-30）：https://developer.chrome.com/docs/ai/webmcp/best-practices
- Agent 安全考量（Published 2026-06-09）：https://developer.chrome.com/docs/agents/security
- DevTools WebMCP 面板：https://developer.chrome.com/docs/devtools/application/webmcp
- Origin trial 注册：https://developer.chrome.com/origintrials/#/register_trial/4163014905550602241

**规范 / 源码**

- WebMCP 规范：https://webmachinelearning.github.io/webmcp/
- WebMCP Explainer：https://github.com/webmachinelearning/webmcp
- Chromium `runtime_enabled_features.json5`（`WebMCP` / `DeclarativeWebMCP`）：https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/runtime_enabled_features.json5
- Chromium `flag_descriptions.h`（`kWebMCPName`）：https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/flag_descriptions.h
- Chrome Status（feature 5117755740913664）：https://chromestatus.com/feature/5117755740913664
- Chrome 发布日程（ChromiumDash）：https://chromiumdash.appspot.com/schedule

**官方扩展示例**

- 仓库：https://github.com/GoogleChromeLabs/webmcp-extension
- `extension/manifest.json`、`extension/content.ts`、`extension/background.ts`、`extension/frameOrigins.ts`
- `extension/sidepanel/services/{extensionBridge,toolEncoder,toolResults,toolPermissions}.ts`
- `extension/sidepanel/hooks/useActiveTabTools.ts`

**Firefox / 跨浏览器**

- Bugzilla meta 2018306（prototype）：https://bugzilla.mozilla.org/show_bug.cgi?id=2018306
- Bugzilla 2019124（Add WebMCP extension API）：https://bugzilla.mozilla.org/show_bug.cgi?id=2019124
- mozilla/standards-positions #1412：https://github.com/mozilla/standards-positions/issues/1412
- MDN `Document.modelContext`（404，无页面）：https://developer.mozilla.org/en-US/docs/Web/API/Document/modelContext
- MDN browser-compat-data：https://github.com/mdn/browser-compat-data（查询 `api.Document` 无 `modelContext` 条目）

**远程 MCP 边界**

- Chrome DevTools MCP：https://github.com/ChromeDevTools/chrome-devtools-mcp
- MCP 规范：https://modelcontextprotocol.io/specification/latest
