# 调研：浏览器扩展内受限脚本执行方案（JS 解释器 / WASM 解释器 / sandbox 页 / 外部执行器）

关联：GitHub issue #536（wayfinder 研究工单）、父地图 #528、前置调研 #529（Linux 沙箱）、#535（blink）、#530（Agent Skills 标准）、待决 #533（浏览器内 Linux 沙箱融入决定）。

> 证据标记：**[文档]** = 官方文档/规范/源码/仓库代码明确写出；**[实测]** = 本次在本地对官方 npm 产物做的体积测量（`gzip -9` / `brotli -q 11`）；**[推断]** = 由已确认事实推导；**[需实验]** = 需在真实 Chrome/Firefox 扩展中做最小 PoC 才能定论；**[待验证]** = 本轮未找到一手资料或未能实测。
> 本文为桌面调研，未修改生产代码，未在真实扩展中跑通 PoC。

## 0. 结论速览

| 方案                                                  | 能否在扩展内运行   | 包体增量（压缩后）                                                      | CSP / 权限                                                                                               | Chrome                                      | Firefox 140+                                               | 结论                                                              |
| ----------------------------------------------------- | ------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------- |
| **QuickJS WASM**（quickjs-emscripten `RELEASE_SYNC`） | 可行               | wasm 225KB gz（194KB br）+ 胶水/核心约 10–25KB gz，合计约 **235–255KB** | 需在 `content_security_policy.extension_pages` 加 `'wasm-unsafe-eval'`；无需 `unsafe-eval`、无需 sandbox | 支持                                        | **支持（140+ 即可）**                                      | **推荐作为「JS-only 脚本执行」首选**（若决定支持脚本）            |
| **JS-Interpreter**（纯 JS）                           | 可行               | min 91KB / **26KB gz**（22KB br）                                       | 无需改 CSP（不调用宿主 `eval`/`new Function`）                                                           | 支持                                        | 支持                                                       | ES5-only，适合作为超轻备选/无 CSP 改动方案                        |
| **sandbox 页 + `eval`**                               | 可行但受版本限制   | 约 1–2KB                                                                | 需 `sandbox.pages` + `content_security_policy.sandbox`（含 `'unsafe-eval'`，禁止 `allow-same-origin`）   | 支持（Chrome 21+）                          | **仅 Firefox 154+**（2026-08-18 发布）；**140–153 不支持** | 不推荐作为唯一机制；仅作 Chrome/FF154+ 增强或远程脚本的合规隔离区 |
| **Boa WASM**                                          | 体积超限           | wasm 20.31MB raw                                                        | `wasm-unsafe-eval`                                                                                       | —                                           | —                                                          | 不可行（远超 2048KB）                                             |
| **Javy**                                              | 不是浏览器内解释器 | 默认静态模块 ≥869KB                                                     | —                                                                                                        | —                                           | —                                                          | 构建期 JS→WASM 工具链，需 WASI 运行时，不适合                     |
| **MicroPython WASM**                                  | 可行               | wasm 186–197KB gz + mjs 约 30KB gz，合计约 **216–227KB**                | `wasm-unsafe-eval`                                                                                       | 支持（browser 变体需 JSPI，跨浏览器待验证） | 待验证                                                     | 仅当必须支持 Python 子集时再评估；兼容性/集成成本高               |
| **Pyodide**                                           | 体积超限           | wasm 3.46MB gz + stdlib 2.44MB gz，>6MB                                 | `wasm-unsafe-eval`                                                                                       | —                                           | —                                                          | 不可行（远超 2048KB）                                             |
| **native messaging / 本地 localhost 服务**            | 可行（需用户安装） | 扩展内近 0                                                              | 新增 `nativeMessaging` 权限 / 本地 host 权限；需用户装原生程序                                           | 支持                                        | 支持                                                       | 仅作为后续「可选外部执行器」；零安装/离线开箱/合规成本高          |

**总体建议**：

1. **不引入浏览器内 Linux 沙箱**的结论（#529/#535）继续维持。
2. 若产品决定支持执行 Skills `scripts/`：**限定为 JS（ES2023 级），用 QuickJS WASM（`quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`）在打包的 Web Worker 中运行**；只执行**随包内置或用户本地显式导入**的脚本，**不自动执行从 GitHub 等远程同步来的脚本**（商店政策风险，见 §10）。包体约增加 235–255KB gz，当前 zip 实测 1692KB（余量 356KB），落地后约 1930–1950KB，仅剩约 100–120KB 余量，需要实测构建后确认。
3. **sandbox 页 `eval` 方案不推荐作为跨浏览器主路径**：Firefox 140–153 不支持 manifest `sandbox`（BCD 标注 Firefox 154 才加入，2026-08-18 发布），而项目 `strict_min_version: 140.0`。除非决定把 Firefox 最低版本提到 154（或对旧版降级禁用脚本），否则无法双端一致。
4. 若不想改 CSP 或不能接受 235KB+ 包体：可退到 **JS-Interpreter（ES5-only，26KB gz，零 CSP 改动）**，或维持 #530 的「`scripts/` 只读不执行」。
5. 对 #533 的建议：在「浏览器内 Linux 沙箱融入决定」中记录「不集成」；把脚本执行从 Linux 沙箱拆成独立可选项——首期可维持只读，若要支持则按「JS-only + QuickJS + 本地/内置脚本 + 用户确认 + 敏感结果过滤」立规格；Python/shell 与外部执行器留作后续独立评估。

---

## 1. 项目硬约束与现状核对

| 约束              | 当前事实                                                                                                                                     | 来源                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 单包 ≤ 2048KB     | `scripts/check-size.sh` 用 `du -k` 校验 `dist/*.zip`；当前构建产物：Chrome/Firefox 各 **1692KB**（`du -k`），余量 **356KB**                  | [实测] 本地 `dist/browser-agent-extension-0.5.0-{chrome,firefox}.zip`；[文档] `scripts/check-size.sh` |
| Manifest 唯一来源 | `wxt.config.ts` 生成 manifest；**当前未声明 `content_security_policy`**，因此 Chrome/Firefox 均使用 MV3 默认 CSP：**WebAssembly 默认被禁用** | [文档] `wxt.config.ts`；[文档] MDN CSP                                                                |
| 双浏览器目标      | Chrome + Firefox `strict_min_version: 140.0`                                                                                                 | [文档] `wxt.config.ts`                                                                                |
| 侧边栏 + 内嵌形态 | `sidepanel.html?embedded=1` 由 content script 以 iframe 嵌入普通网页（`sidepanel.html` 在 `web_accessible_resources`）                       | [文档] `wxt.config.ts`、`src/content/floating-widget/panel.ts`                                        |
| 离线优先          | 不依赖 CDN/远端加载运行时；运行时与脚本应随包或本地提供                                                                                      | [文档] 工单背景                                                                                       |

> 结论：任何 WASM 解释器都必须在 `wxt.config.ts` 显式加入 `'wasm-unsafe-eval'`；任何 `eval`/`new Function` 路径都必须走 sandbox 页；任何 Worker 只能用打包在扩展内的脚本文件（`worker-src 'self'`）。

---

## 2. sandbox 页 / sandbox iframe

### 2.1 官方事实

- **Chrome MV3**：manifest `sandbox.pages` 声明沙箱页，加载于唯一 opaque origin；不能访问扩展 API 或非沙箱页，只能用 `postMessage()` 通信；沙箱页使用独立的 `content_security_policy.sandbox`，可 `eval()`/`new Function()`。自定义策略**必须包含 `sandbox` 指令且不能含 `allow-same-origin`**。Chrome 默认沙箱策略为 `sandbox allow-scripts allow-forms allow-popups allow-modals; script-src 'self' 'unsafe-inline' 'unsafe-eval'; child-src 'self';`。[文档：Chrome manifest sandbox](https://developer.chrome.com/docs/extensions/reference/manifest/sandbox)、[Chrome CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)、[Use eval in sandboxed iframes](https://developer.chrome.com/docs/extensions/how-to/security/sandboxing-eval)
- **Firefox MV3**：manifest `sandbox` 于 **Firefox 154** 落地（Bug 1685123，2026-07-07 合入，Firefox 154 于 2026-08-18 发布；MDN BCD 标注 `firefox: 154`）。沙箱页为 opaque origin，不能访问 `browser`/`chrome` 对象、不能访问其他扩展页，只能 `postMessage`。**Firefox 默认沙箱 CSP 是 `sandbox allow-scripts; script-src 'self';`，默认不允许 `eval()`**；要允许 `eval` 必须显式写 `content_security_policy.sandbox: "sandbox allow-scripts; script-src 'self' 'unsafe-eval';"`。同样禁止 `allow-same-origin`。[文档：MDN sandbox](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sandbox)、[Firefox 154 release notes](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/154)、[Bug 1685123](https://bugzilla.mozilla.org/show_bug.cgi?id=1685123)、[MDN BCD sandbox.json](https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/sandbox.json)
- **Firefox 140–153 不支持 manifest `sandbox`**：项目最低支持 Firefox 140，因此在 140–153 上该方案不可用；manifest 里的 `sandbox` 键在旧版是否被忽略/报 warning 未实测 [待验证]。Firefox 1901967（WONTFIX）明确说明此前没有沙箱 `eval` 的机制，普通扩展 iframe 会继承父文档 CSP。[文档：Bug 1901967](https://bugzilla.mozilla.org/show_bug.cgi?id=1901967)
- **postMessage 边界**：
  - 沙箱页无 `chrome.*`/`browser.*`、无 `chrome.storage`、无扩展页 DOM 访问；消息只能传可序列化数据。[文档：Chrome sandbox 文档]
  - 从沙箱页发出的消息 `event.origin` 为 `"null"`（opaque origin），扩展页**不能靠 origin 校验**，应比较 `event.source === iframe.contentWindow`；向沙箱页发送时无法指定具体 targetOrigin，只能用 `"*"`（Firefox MDN 明确说明；Chrome 社区测试同样只能 `"*"`）。[文档：MDN sandbox；社区：Chromium Extensions 线程](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/R1ugzP-0BXY)
  - 需校验消息结构/大小，避免把任意对象直接当指令执行。[文档：MDN sandbox best practices]
- **网络与 Web 平台能力**：沙箱页虽无扩展 API，但仍拥有部分 Web 平台能力。Chrome 默认沙箱 CSP 没有限制 `connect-src`、`img-src`、`form-action` 等，用户脚本可发起网络请求/表单提交/图片请求，存在数据外泄面；若要「无网络」，必须自定义沙箱 CSP（如 `connect-src 'none'; img-src 'none'; media-src 'none'; font-src 'none'; form-action 'none'; base-uri 'none'`）并去掉 `allow-forms`/`allow-popups`/`allow-modals`。[推断，基于 Chrome 默认沙箱 CSP 与 CSP 规范]
- **内嵌 iframe 形态**：现有 `sidepanel.html?embedded=1` 本身是被 `web_accessible_resources` 暴露的扩展页 iframe，再在其中嵌套扩展 sandbox iframe 是社区验证过的两层 iframe 模式（外层 WAR iframe 内再创建 `sandbox` iframe，用 `postMessage` 通信）。[文档/社区：StackOverflow 77231600](https://stackoverflow.com/questions/77231600/how-to-load-sandbox-html-in-chrome-extension-mv-3)；在 Firefox 154 + 内嵌形态下是否同样可用 [需实验]。
- **超时/中止**：sandbox 页 `eval` 没有内置中断机制；宿主只能通过移除 iframe 销毁执行环境。若用户脚本死循环，是否会卡住同进程的侧边栏/宿主页取决于浏览器进程隔离与调度，不能保证；需 PoC 验证。[推断/需实验]
- **性能与能力**：沙箱页内是浏览器原生 JS 引擎，性能最好、ES 能力与浏览器一致、可用 DOM（沙箱内空文档），但**无法直接使用扩展 API**，需要宿主经 `postMessage` 中转，异步开销与序列化成本明显；脚本若需要浏览器能力（读页面、调工具）必须由宿主代理，等于把能力重新暴露给不可信代码，需要额外权限/确认模型。

### 2.2 商店政策

- **Chrome Web Store MV3 政策**：禁止远程托管代码、禁止用 `eval` 执行远程字符串、**禁止构建解释器执行远程获取的复杂命令（即使是数据）**；例外是 Debugger API、User Scripts API；**「在隔离于扩展 API 的上下文（如 iframes 和 sandboxed pages）中运行的代码」豁免远程代码限制**，但仍须能判断扩展完整功能，并遵守用户数据政策/隐私政策。[文档：CWS MV3 Requirements](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements)、[Deal with remote hosted code](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)、[Troubleshooting](https://developer.chrome.com/docs/webstore/troubleshooting)
- **Firefox/AMO**：Add-on Policies 要求扩展「self-contained and not load remote code for execution」；第三方库须为发布版本、不得修改；`userScripts` API 仅允许用户脚本管理器使用，且用户须显式安装脚本。AMO 评审对通过 native messaging 传回代码并执行也明确按远程代码处理（Mozilla Discourse 2020）。Firefox 154 的 sandbox 页文档没有声明 AMO 对沙箱页远程代码的豁免；**不要假设 Firefox 允许在 sandbox 页执行远程脚本**。[文档：Add-on Policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)、[Discourse: addon disabled because of using eval](https://discourse.mozilla.org/t/addon-disabled-because-of-using-eval/66989)、[Discourse: policy changes June 2025](https://discourse.mozilla.org/t/add-ons-policies-changes-june-2025/144331)
- **Chrome 110+ 技术允许 sandbox 页加载远程脚本**，但本项目离线优先且供应链风险高，不建议；即便要跑远程技能脚本，也应随包/本地缓存并校验哈希。[文档/推断]

### 2.3 小结

sandbox 页 `eval` 是「运行时能力最全、包体最小」的路径，但受制于：**Firefox 140–153 不可用**、双端默认沙箱 CSP 不同、opaque origin postMessage 校验特殊、网络外泄需额外 CSP 收紧、死循环隔离不确定、内嵌 iframe 形态需实测。它更适合作为**可选增强**，而非唯一脚本执行方案。

---

## 3. WASM JS 解释器

### 3.1 QuickJS（quickjs-emscripten）

**事实**

- `quickjs-emscripten` 0.32.0（npm 包 MIT；QuickJS 本体 MIT，Bellard；仓库 2026-07-23 有推送，npm 2026-02-16 更新；QuickJS 上游 2026-12-26 仍有推送；QuickJS-NG 0.18.0 MIT 活跃）。[文档/实测：npm view、GitHub API、QuickJS LICENSE]
- 支持「most of ES2023」、ES Modules、可创建多个 runtime/context、可注入宿主函数、支持 CPU 中断与内存/栈限制（`runtime.setInterruptHandler` / `shouldInterrupt`、`memoryLimitBytes`、`setMaxStackSize`、`setModuleLoader`）。[文档：quickjs-emscripten README](https://github.com/justjake/quickjs-emscripten)
- 默认不向 QuickJS 暴露任何宿主能力（无 `fetch`/`XMLHttpRequest`/`WebSocket`/DOM/文件系统/扩展 API），只有显式 `newFunction` 注入的能力才可达；这天然满足「无网络/无文件系统/无扩展 API」。[文档：README]
- 提供多种构建变体，可按需只装一个：[文档/实测]

| 变体（npm 包，0.32.0）                    | wasm raw | wasm gzip -9 | wasm brotli -q11 | 说明                                     |
| ----------------------------------------- | -------- | ------------ | ---------------- | ---------------------------------------- |
| `@jitl/quickjs-wasmfile-release-sync`     | 491KB    | **225KB**    | 194KB            | 默认推荐，最快最小                       |
| `@jitl/quickjs-ng-wasmfile-release-sync`  | 516KB    | 241KB        | 207KB            | QuickJS-NG 变体（0.32.0 内置 NG 0.12.1） |
| `@jitl/quickjs-wasmfile-release-asyncify` | 1003KB   | 352KB        | 277KB            | 支持异步宿主调用，体积/性能代价大        |

- 胶水与核心：`emscripten-module.mjs` 9KB raw / 4KB gz；`quickjs-emscripten-core` 的 `index.js` 58KB raw / 13KB gz、chunk 44KB raw / 10KB gz（打包 tree-shake 后实际更小）。[实测]
- 合计体积估算：wasm 225KB gz + 胶水/核心约 10–25KB gz ≈ **235–250KB gzip**（brotli 约 205–220KB）。[实测/推断]
- 第三方 benchmark（djs 项目，2026-11-28 测量）：quickjs-emscripten（Bellard QuickJS 2025-09-13）wasm 503KB raw / 231KB gz / 199KB br，模块编译 1.15ms，新建 VM 0.24ms，空闲 VM 线性内存 16.0MiB（emscripten 构建初始内存较大；WASI 自编译 QuickJS 约 0.3–1.3MiB）；同一 benchmark 中 djs 自研引擎 499KB gz / 0.5MiB 空闲内存，说明 QuickJS WASM 并非最小/最省内存，但生态成熟。[文档：djs benchmarks](https://earendil-works.github.io/djs/benchmarks.html)
- 性能预期：WASM 内无 JIT，解释执行通常慢于浏览器原生 JS 引擎（尤其循环/大字符串），但技能脚本多为短小数据处理/格式化，预期可接受；需 PoC 实测 [推断/需实验]。

**CSP 与运行位置**

- 在普通扩展页（sidepanel / 内嵌 iframe / 扩展页 Worker）中加载 WASM 只需 `'wasm-unsafe-eval'`，**不需要 `unsafe-eval`、不需要 sandbox 页**；因此 **Chrome 与 Firefox 140+ 都可用**（Firefox 102+/Chrome 103+ 支持在扩展 CSP 中声明 `'wasm-unsafe-eval'`）。[文档：MDN CSP](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_Security_Policy)、[Bug 1766027](https://bugzilla.mozilla.org/show_bug.cgi?id=1766027)
- 需要修改 `wxt.config.ts`：当前未声明 `content_security_policy`，默认禁用 WASM；应加 `content_security_policy.extension_pages`（Chrome/Firefox 均支持；注意 Firefox MV3 默认 CSP 含 `upgrade-insecure-requests`，覆盖时是否保留需实测）。[文档/需实验]
- 推荐放在**打包的 Web Worker**（`new Worker(browser.runtime.getURL('...'))`，`worker-src 'self'`）里运行：避免同步 eval 卡住侧边栏 UI；超时可用 Worker `terminate()` 硬中止作为兜底；Worker 内同样需要 `'wasm-unsafe-eval'`（扩展页 CSP 适用于 page 与 worker 上下文）。[文档：Chrome CSP；推断/需实验：内嵌 iframe 中创建扩展 Worker 在 Chrome/Firefox 的行为]
- 商店政策：解释器本身是随包 WASM（非远程代码）；但**用它在特权扩展页里执行从远程（如 GitHub 技能订阅）拉取的脚本，可能被 CWS 认定为「构建解释器运行远程获取的复杂命令」**，违反 MV3 附加要求。若只执行随包脚本或用户本地导入脚本，风险显著降低；若需执行远程同步脚本，sandbox 页有 CWS 豁免（但仍受 AMO 限制），或必须改为显式本地安装。[文档：CWS MV3 Requirements；推断]

**许可证与维护**

- QuickJS：MIT；quickjs-emscripten：MIT（npm 元数据）；维护者自述「未审计，生产使用需谨慎」，版本 <1.0 可能有破坏性变更；但项目活跃（1.7k+ stars，2026-07 仍有提交）。[文档：README、npm]
- 供应链：WASM 二进制随 npm 包分发，需要固定版本并记录来源；建议构建时从 npm 打包进扩展（离线可用），不做运行时远程加载。

### 3.2 Boa（`@boa-dev/boa_wasm`）

- Rust 写的 ECMAScript 引擎，许可证 Unlicense OR MIT，0.22.0（2026-08-28），支持 >90% 最新规范（实验性）。[文档：npm/GitHub](https://github.com/boa-dev/boa)
- **wasm 体积 20.31MB raw**（`boa_wasm_bg.wasm`，jsDelivr 文件清单）→ 压缩后也远超 2048KB 包体上限，**不可行**。[文档：jsDelivr](https://cdn.jsdelivr.net/npm/@boa-dev/boa_wasm/)

### 3.3 Javy（Bytecode Alliance）

- Javy 是**构建期 JS→WASM 工具链**（Apache-2.0，v9.1.0，2026-07-30，活跃）：把 JS 编译成带内嵌 QuickJS 运行时的 WASM 模块；默认静态链接模块 **≥869KB**，动态链接 1–16KB（需配套运行时/动态链接机制）；生成的模块面向 WASI 运行时（如 Wasmtime），**不是浏览器内可复用的通用解释器**；浏览器内运行还需要 WASI shim/组件运行时，体积与集成成本更高。[文档：Javy README](https://github.com/bytecodealliance/javy)、[Releases](https://github.com/bytecodealliance/javy/releases)
- 对本项目：技能脚本是运行时从技能包读取的任意脚本，Javy 的「构建期编译」模型不匹配；排除。

### 3.4 其他 WASM JS 解释器

- **wasm-jseval（Duktape/QuickJS 封装）**：README 自述 Duktape 版约 348KB raw / **154KB gz**（ES5 + 部分 ES6/7），QuickJS 版约 484KB raw / 225KB gz（近 ES10）；Duktape MIT、wasm-jseval MIT；npm 版本 0.1.2，更新较旧，维护性弱于 quickjs-emscripten。[文档：wasm-jseval README](https://github.com/maple3142/wasm-jseval)
- **MicroQuickJS**（Bellard，2025-12-22 首发，MIT）：面向嵌入式，约 100KB ROM，支持类似 ES5 的子集（比 ES5 更严格），性能接近 QuickJS；**目前无官方浏览器/npm 发布**，仅有社区 WASM 构建（如 `mquickjs-wasm`、`wasm-mquickjs`，体积约 150–300KB 量级，质量/维护待观察）。[文档：mquickjs 仓库](https://github.com/bellard/mquickjs)、[Phoronix](https://www.phoronix.com/news/Micro-QuickJS)、[simonwillison 博客](https://simonwillison.net/2025/Dec/23/microquickjs/)。可作为未来轻量候选观察，不建议现在用于生产。
- **JerryScript**：轻量 C 引擎（ES5.1 完整、ES2025 约 70%），但无官方浏览器 WASM 发布，需自行 emscripten 构建并验证，超出本次范围 [待验证]。

---

## 4. 纯 JS 解释器：JS-Interpreter

**事实**

- Neil Fraser 的 JS-Interpreter：纯 JavaScript 实现的沙箱解释器，明确面向 **ES5**（README：Execute arbitrary ES5 JavaScript code line by line in isolation and safety）；许可证 Apache-2.0；上游仓库活跃（2026-12-11 仍有提交，2.1k+ stars）。[文档：GitHub](https://github.com/NeilFraser/JS-Interpreter)、[README](https://raw.githubusercontent.com/NeilFraser/JS-Interpreter/master/README.md)
- 官方 `interpreter.js` 约 171KB（未压缩）；npm 包 `js-interpreter@6.0.2`（社区打包自上游，Apache-2.0）提供 minified 版本：**91KB raw / 26KB gzip / 22KB brotli**。[实测：npm pack + gzip/brotli]
- 源码检查：不调用宿主 `eval`/`new Function`（仅注释中出现），内部自行解析与解释，因此**在扩展默认 CSP（无 `unsafe-eval`、无 `wasm-unsafe-eval`）下可直接运行**，不需要改 manifest CSP、不需要 sandbox 页、不需要 WASM。[实测：grep 源码；推断]
- 支持逐步执行（step/run），宿主可用步数/时间上限中断死循环；适合在 Worker 或分片调度中运行避免阻塞 UI。[文档/推断：JS-Interpreter 设计即 step-by-step]
- 限制：**ES5-only**，不支持 `let/const`、箭头函数、class、模板字符串、Promise/async/await、ES Modules、BigInt、Symbol、Map/Set（除非自行 polyfill）；解释执行明显慢于原生/WASM；无内存上限内建控制（需宿主约束步数/输出）。[文档/推断]
- 商店政策：与 QuickJS 相同，解释器本身不是远程代码，但执行远程拉取的脚本仍有 CWS 解释器条款风险。[推断]

**定位**：如果只需要运行简单 ES5 技能脚本、又不想动 CSP/增加 WASM，这是最小代价方案（+26KB gz，余量仍有 ~330KB）；若脚本需要现代 JS 能力，则 QuickJS 更合适。

---

## 5. 其他轻量解释器

### 5.1 MicroPython WASM

- 官方 WebAssembly 端口，MIT；npm 包：
  - `@micropython/micropython-webassembly-pyscript@1.29.0-6`：`micropython.wasm` 439KB raw / **193KB gz**，`micropython.mjs` 107KB raw / 30KB gz。[实测]
  - `@micropython/micropython-webassembly-browser@1.30.0-preview.323`：`micropython.wasm` 418KB raw / **186KB gz**（settrace 版 460KB / 197KB gz），unpacked 约 1.1MB；**browser 变体依赖 JSPI**（JavaScript Promise Integration，较新浏览器能力，Firefox 140 是否支持 [待验证]）。[实测/文档：端口 README](https://github.com/micropython/micropython/tree/master/ports/webassembly)]
- 合计约 **216–227KB gzip**，与 QuickJS 同量级；需 `wasm-unsafe-eval`；无网络/文件系统/扩展 API；Python 子集（无 pip、标准库大幅裁剪，与 CPython 脚本兼容性有限）；`pyscript` 变体面向 PyScript 集成，独立嵌入需额外适配；超时需依赖 Worker terminate（无 QuickJS 式中断回调）。[文档/推断]
- 结论：仅当明确要支持 Python 子集时值得做 PoC；否则 JS-only + QuickJS 更省心、兼容性更好。

### 5.2 Pyodide

- npm `pyodide@314.0.8`（MPL-2.0）：`pyodide.asm.wasm` 9372KB raw / **3459KB gz**，`python_stdlib.zip` 2485KB raw / **2443KB gz**，`pyodide.asm.mjs` 1220KB raw / 254KB gz；合计压缩后 >6MB。[实测：npm pack]
- **远超 2048KB 单包上限**，不可行（即使只打包最小子集也远超余量 356KB）。[实测/推断]

### 5.3 WASM shell / busybox / bash

- 未找到体积可进 2048KB 且可直接在 MV3 扩展页离线运行的通用 shell 发行版；bash/busybox 的 WASI 构建需要 WASI 运行时（约数百 KB 到 MB 级）且缺少完整进程/文件系统模型，执行外部命令仍需虚拟 FS/预置二进制，体积与复杂度都会超限；与 #535 的 blink/rootfs 结论一致。[推断/待验证]
- 不建议继续投入；若需要 shell/Python，外部执行器（§6）更现实。

---

## 6. 外部执行器（native messaging / 本地 localhost 服务）

### 6.1 native messaging

**事实**

- Chrome 与 Firefox 均支持；扩展需声明 `nativeMessaging` 权限（或 optional permission）；本地需安装 native host manifest 与可执行程序，浏览器启动独立进程并通过 stdin/stdout 交换长度前缀 JSON。[文档：Chrome Native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[MDN Native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)
- 安装位置因浏览器/OS 而异：Chrome Linux 用户级 `~/.config/google-chrome/NativeMessagingHosts/`，系统级 `/etc/opt/chrome/native-messaging-hosts/`；macOS `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`；Windows 需注册表 `HKCU\Software\Google\Chrome\NativeMessagingHosts\<name>`。Firefox 使用 `allowed_extensions`（Chrome 用 `allowed_origins`），路径/注册表不同（Windows `HKCU\Software\Mozilla\NativeMessagingHosts\<name>`）。[文档]
- 消息大小限制：Chrome host→扩展 1MB、扩展→host 64MiB；Firefox app→扩展 1MB、扩展→app 4GB。[文档]
- 能力：native host 可调用本地任意解释器（Python/Node/shell/容器），可访问本地文件系统/网络；等于把脚本执行完全移出浏览器沙箱，由用户本机环境负责隔离。[推断]
- 体验成本：每个 OS/浏览器需安装 host（安装脚本/安装包/注册表/签名），无法随扩展商店包自动安装；用户需信任并维护本地程序与更新；企业/多设备同步困难。[文档/推断]
- 合规：AMO 政策要求扩展自包含、不加载远程代码执行；Mozilla 曾明确将「native messaging 传回代码并执行」视为远程代码不允许。Chrome MV3 政策仅列出 Debugger API 与 User Scripts API 为允许的远程执行 API，native messaging 未列入；虽然本地 host 在浏览器外运行，但扩展发送脚本给 host 执行仍可能被审查质疑，需提前确认。[文档/推断：Add-on Policies；Mozilla Discourse；CWS MV3 Requirements]

### 6.2 本地 localhost 服务

- 用户在本地启动 HTTP/WebSocket 服务（如 `127.0.0.1:port`），扩展页 fetch/WebSocket 调用；扩展已声明 `host_permissions: ["<all_urls>"]`（涵盖 localhost），但若收窄权限需单独加 `http://127.0.0.1/*`、`http://localhost/*`。[文档/推断]
- Chrome 本地网络访问（LNA）：Chrome 142 起对网页到本地/回环地址引入权限提示；官方采纳指南（经第三方博客转述，官方原文待核对）称目前不计划对扩展应用 LNA，拥有 host permission 的扩展页可直接请求本地网络；content script 请求按页面源处理。Firefox 154 也引入 Local Network Access（发布说明提及），对扩展页的影响 [待验证]。[文档/二手：Chrome LNA 指南转述、Chrome 平台状态](https://chromestatus.com/feature/5152728072060928)、[Firefox 154 release notes](https://www.firefox.com/en-US/firefox/154.0/releasenotes/)
- Firefox MV3 默认 CSP 含 `upgrade-insecure-requests`，从扩展页请求 `http://127.0.0.1` 是否被升级/阻止需实测 [待验证]；必要时用 `ws://` 或本地 HTTPS/自定义 CSP。
- 安全与体验：需要用户启动/常驻服务（systemd/手动）、处理端口冲突/更新/权限；任何本地进程或其他页面可能访问该服务，需随机 token 鉴权、绑定回环地址、校验 Origin、避免任意命令代理；比 native messaging 更开放但安装更简单（一个二进制/脚本）。[推断]
- 结论：作为「可选外部执行器」可行，但不符合零安装/开箱离线体验；不应作为默认路径。若未来支持 Python/shell 技能，优先考虑 native messaging（浏览器托管进程、无监听端口）而非 localhost 服务。

---

## 7. 扩展页 CSP 硬约束与可行路径矩阵

**事实：MV3 扩展页 CSP**

- Chrome：`extension_pages` 的 `script-src`/`object-src`/`worker-src` 仅允许 `'self'`、`'none'`、`'wasm-unsafe-eval'`（未打包扩展另有 localhost 例外）；不允许 `'unsafe-eval'`、`'unsafe-inline'`、远程源、`blob:`、`data:`。默认策略为 `script-src 'self'; object-src 'self';`，**默认禁用 WASM**。要使用 WASM 必须显式加 `'wasm-unsafe-eval'`。[文档：Chrome CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)、[Chrome improve security](https://developer.chrome.com/docs/extensions/develop/migrate/improve-security)
- Firefox MV3：默认 `script-src 'self'; upgrade-insecure-requests;`；`script-src`/`worker-src` 允许值仅 `'self'`、`'none'`、`'wasm-unsafe-eval'`；默认禁用 WASM，需显式 `'wasm-unsafe-eval'`（Firefox 102+）。[文档：MDN CSP](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_Security_Policy)、[MDN content_security_policy](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy)
- 沙箱页 CSP：Chrome 默认允许 inline/`unsafe-eval`；Firefox 默认不允许 `eval`，需显式配置；两者都要求 `sandbox` 指令且禁止 `allow-same-origin`。[文档：Chrome sandbox、MDN sandbox]

**可行路径矩阵**

| 路径                                  | 普通扩展页（sidepanel / 内嵌 iframe / background） | sandbox 页（iframe）                                              | 说明                                                      |
| ------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------- |
| `eval` / `new Function`               | ❌ 被 CSP 阻止                                     | ✅ 需自定义 sandbox CSP 加 `'unsafe-eval'`                        | Firefox 140–153 无 sandbox；Chrome 可用                   |
| 内联 `<script>`                       | ❌                                                 | ✅（Chrome 默认允许；Firefox 需显式 `'unsafe-inline'`）           | 不推荐，脚本应外置便于校验                                |
| 远程脚本/远程 WASM                    | ❌ CSP 禁止 + 商店政策                             | ⚠️ 技术可行（Chrome 110+ / FF sandbox），但离线优先与商店政策风险 | 不建议                                                    |
| WebAssembly（QuickJS 等）             | ✅ 需在 `extension_pages` 加 `'wasm-unsafe-eval'`  | ✅ 需在 sandbox CSP 加 `'wasm-unsafe-eval'`                       | 双端 140+ 可用；推荐放 Worker                             |
| `new Worker('extension-file.js')`     | ✅ `worker-src 'self'`                             | ✅（需 sandbox CSP 允许）                                         | 推荐用于隔离/超时终止；Worker 内同样受 CSP 限制           |
| `new Worker(blob:)` / data URL worker | ❌（`blob:`/`data:` 不在允许源）                   | ⚠️ 需 sandbox CSP 显式允许 `blob:`；跨端行为 [需实验]             | 不推荐依赖                                                |
| 远程 iframe                           | ⚠️ 技术可能，但远程代码/离线/政策风险              | —                                                                 | 不建议                                                    |
| 扩展内 sandbox iframe                 | ✅（Chrome 21+；Firefox 154+）                     | —                                                                 | 嵌套在内嵌 `sidepanel.html?embedded=1` iframe 内 [需实验] |
| native messaging / 本地服务           | ✅（需权限/用户安装）                              | —                                                                 | 非扩展内执行，见 §6                                       |

---

## 8. 与 Agent Skills `scripts/` 对接的边界与安全模型

### 8.1 语言与脚本契约（建议）

- **语言限定 JS**：技能标准（#530）不强制脚本语言；可在技能 `compatibility`/`metadata` 中声明运行要求（例如 `metadata: { runtime: "js-es2023" }`），不满足时 `skill` 工具明确提示「本扩展仅支持 JS 脚本 / 不支持执行」。
- **入口约定**（建议二选一，倾向 A）：
  - A. 脚本为 ES Module 或 IIFE，导出/定义 `run(input)`（可 async 但首期建议同步），`input` 为 JSON 可序列化对象，返回值必须 JSON 可序列化；
  - B. 统一 `export default async function(input, ctx)`，`ctx` 仅提供 `console` 捕获与 `env`（技能元数据/只读配置），不提供网络/文件/浏览器 API。
- **输入/输出**：JSON-only；限制输入/输出大小（如输入 ≤256KB、输出 ≤1MB）；禁止函数/循环引用；宿主负责 schema/形状校验；错误返回结构化 `{ error: { message, stack? } }`（栈需裁剪，避免泄露扩展路径/内部信息）。
- **超时与资源限制**：默认超时 3–5s（可配置上限），QuickJS `shouldInterrupt`/`setInterruptHandler` 到点中断，`setMemoryLimit`（如 64MB）、`setMaxStackSize`，外加 Worker `terminate()` 硬兜底；限制输出大小与 console 日志条数/长度；禁止死循环拖垮侧边栏。[文档：QuickJS 限制 API]
- **能力边界**：**无网络、无文件系统、无扩展 API、无 DOM、无定时器/Worker/子 Worker**（QuickJS 内默认没有这些宿主对象；宿主不要注入 `fetch`/`browser`/`chrome`/文件读取）；脚本只能做纯计算/JSON 转换/文本处理。若将来需要脚本读页面或写浏览器状态，应走宿主代理工具 + 风险确认，而不是把扩展 API 注入解释器。
- **超时外的确定性**：不提供 `Math.random`/`Date.now` 的强确定性？QuickJS 默认提供标准内置对象（含 Date/Math），如需可复现可考虑覆盖，但会增加复杂度；首期可不做。[推断]

### 8.2 安全模型

- **信任边界**：技能脚本可能来自内置、用户本地导入、或 GitHub 订阅。建议分级：
  - 内置脚本（随包）→ 可默认允许执行（仍受解释器隔离）；
  - 用户本地导入脚本 → 执行前显示脚本来源/哈希/权限说明，需用户显式确认（非 YOLO 每次确认或按技能授权一次）；
  - 远程同步（GitHub 订阅）脚本 → **默认不执行**；如要执行，需用户逐个显式「安装并信任」并固定版本/哈希，且优先在 sandbox 页（CWS 豁免）或独立上下文运行；Firefox 需评估 AMO 合规。
- **结果敏感度**：脚本输出可能包含页面数据/用户数据，按不可信工具结果处理：`resultSensitivity` 设为 `sensitive`（或按输入来源动态判定），进入 LLM 上下文前走现有 `filterResultForRemote`/untrusted 包装；默认不回显脚本源码到远程模型（除非用户要求）；日志同样视为敏感。
- **工具定义建议**：新增类似 `skill_script_run` 的工具：`sideEffect: 'none'`（无外部副作用，若纯计算）、`riskLevel: 'medium'`（或对非内置脚本 `high` + `confirmationRequired` + `preflight` 列出技能名/脚本路径/哈希/超时）、`resultSensitivity: 'sensitive'`；非 YOLO 下默认确认；YOLO 下仍保留硬性限制（超时、无网络、输出过滤）。
- **资源与拒绝服务**：并发限制（同时最多 1 个脚本执行，队列化）、输入大小上限、超时、内存上限；失败/超时后销毁 runtime 与 Worker（不重用），防止状态泄漏。
- **供应链**：WASM 引擎随包、固定版本、构建可复现（npm lockfile + 记录来源/许可证）；脚本资源在 IndexedDB 中存储时保留内容哈希，执行前校验；不远程加载 WASM。

### 8.3 与现有架构的接缝（推断）

- 工具在 sidepanel 组装（`useAgent.ts`）；脚本执行器可放 sidepanel 侧（或共享 `src/shared/script-runtime/`）通过 Worker 运行；不经过 background RPC（无浏览器 API 需求），减少权限面。
- `sidepanel.html?embedded=1` 形态：Worker 由扩展页 URL 创建，预期在 Chrome/Firefox 均可用，但需实测内嵌 iframe 中 `new Worker(browser.runtime.getURL(...))` 与 WASM 实例化；若受限，可退回主扩展页/offscreen（Chrome）——但 Firefox 无 offscreen，需注意 [需实验]。
- `wxt.config.ts` 需新增 `content_security_policy.extension_pages`（Chrome/Firefox 分支可分别生成），并确认 `verify-manifest.sh` / 测试断言更新；WXT/Vite 需把 `.wasm` 作为静态资源打包到扩展目录并保证 `web_accessible_resources` 不需要（由扩展页/Worker 自取）。[需实验]

---

## 9. 商店政策风险汇总

| 场景                                   | Chrome Web Store                                                                                                   | Firefox AMO                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| 随包 WASM 解释器 + 随包内置 JS 脚本    | 低风险（代码在包内，可审查）                                                                                       | 低风险（自包含）                                          |
| 随包 WASM 解释器 + 用户本地导入脚本    | 需说明「用户脚本管理器/用户显式提供代码」，可能被审查质疑；不属 User Scripts API 豁免范围，建议显式用户操作 + 确认 | 政策较严，可能被要求说明/限制；不要自动执行               |
| 随包 WASM 解释器 + GitHub 远程同步脚本 | **高风险**：CWS 明确把「构建解释器运行远程获取的复杂命令（即使作为数据）」列为违规；AMO 禁止加载远程代码执行       | **高风险**                                                |
| sandbox 页 `eval` + 随包/本地脚本      | 沙箱页隔离上下文豁免远程代码限制（仍须可审查）；本地脚本风险较低                                                   | 沙箱页 154+ 技术可用，但 AMO 自包含政策未声明豁免；需保守 |
| sandbox 页 `eval` + 远程同步脚本       | 政策豁免（隔离上下文），但仍须完整功能可判断、隐私合规；离线优先不建议                                             | 仍可能违反 AMO 自包含/远程代码政策                        |
| native messaging 执行本地脚本          | 未被列入允许的远程执行 API；功能可审查，但需论证                                                                   | 历史上明确把 native messaging 执行代码视为远程代码不允许  |

> 建议：产品层面先把「可执行脚本」限制为**内置 + 用户本地显式导入/确认**；远程技能订阅只同步指令与资源，脚本默认只读展示，用户显式安装后才可执行。若后续必须支持远程脚本执行，优先在 sandbox 页运行（Chrome + FF154+），并先与商店政策/审核预期确认（[待验证]）。

---

## 10. 对 #533 的建议

1. **维持不集成浏览器内 Linux 沙箱**（#529/#535 结论）；blink/v86/CheerpX 等不再作为 `scripts/` 执行器。
2. 在 #533 的决定记录中把「Skills `scripts/` 执行」拆成独立选项：
   - **选项 A（最保守，零成本）**：`scripts/` 仅作为只读资源（与 #530 建议一致），不提供扩展内执行；需要执行时提示用户使用外部工具/自行运行。
   - **选项 B（推荐若要做）**：JS-only 可选执行器——QuickJS WASM `RELEASE_SYNC` + 打包 Worker + `wasm-unsafe-eval` CSP + 仅内置/本地显式导入脚本 + 用户确认/预检 + 敏感结果过滤；预计包体 +235–255KB gz（最终约 1930–1950KB / 2048KB），需先做 PoC 验证体积、CSP、内嵌 iframe Worker、Firefox 140 行为与超时。
   - **选项 C（不推荐作为主路径）**：sandbox 页 `eval`，需 Firefox ≥154 或旧版禁用；CSP/postMessage/网络外泄/超时隔离/合规均需额外工作。
   - **外部执行器**（native messaging / localhost）不纳入本期；如未来有 Python/shell 强需求，单独评估并默认关闭/用户自行安装。
3. 如果 #533 的目标只是「Linux 沙箱融入决定」，建议明确记录：「不集成 Linux 沙箱；脚本执行能力不在本轮范围，若需要按 #536 的选项 B 另立规格」；避免把「不支持 Linux 沙箱」误解为「永远不支持任何脚本」。

---

## 11. 待验证事项（PoC 清单）

1. **QuickJS 体积实测**：在 WXT/Vite 构建中加入 `quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync` + Worker 后，实际 Chrome/Firefox zip 增量是否 ≤255KB、是否仍 ≤2048KB；确认 `.wasm` 被正确打包且不被 sourcemap/重复副本放大。
2. **CSP 与双端加载**：在 `wxt.config.ts` 加入 `content_security_policy.extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"`（Firefox 是否需保留 `upgrade-insecure-requests`）后，Chrome 与 Firefox 140（或当前可用旧版）扩展页/Worker/内嵌 `sidepanel.html?embedded=1` iframe 中 WASM 实例化与 Worker 创建是否成功。
3. **超时/内存行为**：QuickJS `setInterruptHandler` + `memoryLimitBytes` 在 Worker 中能否可靠中止死循环/内存爆炸；Worker `terminate()` 后能否干净重启；16MiB 初始线性内存对低配设备的影响。
4. **sandbox 页（若考虑）**：Chrome 与 Firefox 154+ 下 `sandbox.pages` + `content_security_policy.sandbox` 在侧边栏/内嵌 iframe 中的加载、postMessage（opaque origin `event.source` 校验）、自定义 CSP 禁网、死循环是否影响宿主页；Firefox 140–153 遇到 manifest `sandbox` 键的行为（忽略/警告/报错）。
5. **政策确认**：就「随包解释器执行用户本地导入 JS 技能脚本」与「远程同步脚本不自动执行」的边界，确认 Chrome Web Store / AMO 审核预期（尤其 CWS 的解释器条款与 AMO 的自包含条款）。
6. **MicroPython**（若考虑 Python）：browser 变体 JSPI 在 Firefox 140 的可用性；pyscript 变体独立集成可行性；Python 子集兼容性。
7. **外部执行器**（若考虑）：Firefox MV3 `upgrade-insecure-requests` 对 `http://127.0.0.1` 的影响；Firefox 154 LNA 对扩展页请求本地服务的实际行为；native messaging 在商店审核中的合规表述。

---

## 12. 来源

**Chrome / Firefox 官方文档与规范**

- Chrome Manifest sandbox：https://developer.chrome.com/docs/extensions/reference/manifest/sandbox
- Chrome Manifest CSP：https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy
- Chrome Use eval in sandboxed iframes：https://developer.chrome.com/docs/extensions/how-to/security/sandboxing-eval
- Chrome Improve extension security：https://developer.chrome.com/docs/extensions/develop/migrate/improve-security
- Chrome Native messaging：https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- Chrome Web Store MV3 Requirements：https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements
- Chrome Remote hosted code：https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code
- Chrome Web Store troubleshooting：https://developer.chrome.com/docs/webstore/troubleshooting
- MDN sandbox manifest key：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/sandbox
- MDN content_security_policy：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy
- MDN Extension CSP：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Content_Security_Policy
- MDN Native messaging：https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging
- Firefox 154 release notes：https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/154
- Firefox 154.0 release notes：https://www.firefox.com/en-US/firefox/154.0/releasenotes/
- Firefox Add-on Policies：https://extensionworkshop.com/documentation/publish/add-on-policies/
- Bug 1685123（manifest sandbox）：https://bugzilla.mozilla.org/show_bug.cgi?id=1685123
- Bug 1901967（MV3 eval 限制）：https://bugzilla.mozilla.org/show_bug.cgi?id=1901967
- Bug 1766027（MV3 wasm-unsafe-eval 默认策略）：https://bugzilla.mozilla.org/show_bug.cgi?id=1766027
- MDN BCD sandbox：https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/sandbox.json
- w3c/webextensions #637（sandbox 页/iframe 讨论）：https://github.com/w3c/webextensions/issues/637

**解释器项目**

- quickjs-emscripten：https://github.com/justjake/quickjs-emscripten ；npm `quickjs-emscripten@0.32.0`、`quickjs-emscripten-core@0.32.0`、`@jitl/quickjs-wasmfile-release-sync@0.32.0`、`@jitl/quickjs-wasmfile-release-asyncify@0.32.0`、`@jitl/quickjs-ng-wasmfile-release-sync@0.32.0`
- QuickJS：https://github.com/bellard/quickjs ；QuickJS-NG：https://github.com/quickjs-ng/quickjs
- Boa：https://github.com/boa-dev/boa ；`@boa-dev/boa_wasm@0.22.0`（https://cdn.jsdelivr.net/npm/@boa-dev/boa_wasm/）
- Javy：https://github.com/bytecodealliance/javy
- JS-Interpreter：https://github.com/NeilFraser/JS-Interpreter ；npm `js-interpreter@6.0.2`
- wasm-jseval：https://github.com/maple3142/wasm-jseval
- MicroQuickJS：https://github.com/bellard/mquickjs
- MicroPython WebAssembly：https://github.com/micropython/micropython/tree/master/ports/webassembly ；npm `@micropython/micropython-webassembly-pyscript@1.29.0-6`、`@micropython/micropython-webassembly-browser@1.30.0-preview.323`
- Pyodide：https://pyodide.org/ ；npm `pyodide@314.0.8`
- djs benchmarks（第三方对比）：https://earendil-works.github.io/djs/benchmarks.html

**社区/政策讨论**

- StackOverflow：sandbox iframe in MV3 / sidepanel：https://stackoverflow.com/questions/77231600/how-to-load-sandbox-html-in-chrome-extension-mv-3 、https://stackoverflow.com/questions/77580530/chrome-extension-display-sandbox-page-in-sidepanel-and-send-receive-messages
- Chromium Extensions：sandbox pages with remote scripts：https://groups.google.com/a/chromium.org/g/chromium-extensions/c/R1ugzP-0BXY
- Mozilla Discourse：Addon disabled because of using eval：https://discourse.mozilla.org/t/addon-disabled-because-of-using-eval/66989
- Mozilla Discourse：Add-ons Policies Changes June 2025：https://discourse.mozilla.org/t/add-ons-policies-changes-june-2025/144331
- Chrome Local Network Access（平台状态）：https://chromestatus.com/feature/5152728072060928
- Chrome LNA 扩展影响（二手转述，官方原文待核对）：https://extensionlaunch.com/blog/chrome-local-network-access-extensions

**本仓库**

- `wxt.config.ts`（manifest 唯一来源、无 `content_security_policy`、Firefox strict_min_version 140.0）
- `scripts/check-size.sh`、`dist/*.zip`（1692KB）
- `docs/research/2026-12-27-browser-linux-sandbox-mv3.md`（#529 分支 `research/linux-sandbox`）
- `docs/research/2026-12-27-blink-wasm-mv3.md`（#535 分支 `research/blink`）
- `docs/research/2026-12-27-agent-skills-standard.md`（#530 分支 `research/agent-skills`）
