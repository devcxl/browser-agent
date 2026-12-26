# 不集成浏览器内 Linux 沙箱，改用 JS 受限脚本执行

**状态：已接受（2026-12-27）。**

关联：寻路地图 #528、规格 #533、调研 #529（Linux 沙箱）、调研 #535（blink）、调研 #536（受限脚本执行）、规格 #532（修订）、ADR `2026-12-27-agent-skills-protocol.md`。

## 背景

Agent Skills 的 `scripts/` 需要执行能力。三份调研结论：v86 运行时约 460KB 超出包体余量且镜像数十 MB；CheerpX/WebVM 在许可证、CSP、跨源隔离上均不满足；blink 运行时虽可进包，但 rootfs 只能用户自备、上游 WASM 无 fork（blink-wfork 线程 fork 需 SharedArrayBuffer/跨源隔离，Firefox 扩展页与内嵌 iframe 不可用）、无 JIT 解释执行很慢。sandbox 页 `eval` 需要 Firefox 154+（项目最低 140），外部执行器被用户排除。用户接受限定脚本语言为 JavaScript，可接受 `wasm-unsafe-eval` 与解释器包体。规格见 `docs/prd/skill-script-execution.md`。

## 决策

1. **不集成浏览器内 Linux 沙箱/模拟器**：不引入 v86、WebVM/CheerpX、JSLinux、container2wasm、blink；不引入 guest 镜像/rootfs、不依赖跨源隔离；blink 记为已复核的轻量替代候选，列入重新评估条件。
2. **JS-only + QuickJS WASM**：用 `quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`（MIT）在打包 Web Worker 中执行技能 `scripts/*.js|.mjs`；纯计算沙箱（无网络/文件系统/技能资源/扩展 API/模块解析）；CSP 仅新增 `wasm-unsafe-eval`，不引入 `'unsafe-eval'`、sandbox 页或新权限。
3. **授权与确认**：内置技能脚本免确认；订阅/本地导入技能在逐次确认页做技能级授权（展示脚本清单/大小/内容预览）；脚本内容变化须重新确认；其他语言 `scripts/` 只读不执行；未确认/被覆盖/禁用技能不可执行。
4. **`skill_run` 工具**：`system` 类别核心工具，`riskLevel: high`、`sideEffect: none`、`confirmationRequired: true`、`resultSensitivity: sensitive`；沿用操作审批（普通模式每次确认、计划批准不覆盖 `high`、YOLO 跳过确认、只读模式允许但仍每次确认）；结果按不可信内容包裹进入模型上下文。
5. **运行限制**：超时默认 10s（最大 60s）、stdout/stderr 各 256KB（截断标记）、内存 128MB、栈限制、args ≤ 32 个且总长 ≤ 4KB、stdin ≤ 64KB；错误结构化返回。
6. **包体**：构建后实测；若超 2048KB，按需放宽 `scripts/check-size.sh` 的 `MAX_SIZE_KB` 到最小可行值并在实现记录/ADR 注明。
7. **修订 532**：追加提交修订规格 #532 与 ADR `2026-12-27-agent-skills-protocol.md` 中 `scripts/` 只读不执行的条目。

## 考虑过的替代方案

- **v86 / CheerpX / blink**：包体、rootfs、CSP/跨源隔离、性能或许可证不满足，未选。
- **JS-Interpreter（ES5，26KB gzip，零 CSP 改动）**：不支持 ES6+，未选（保留为包体超限时的降级候选）。
- **sandbox 页 `eval`**：Firefox 需 154+（项目最低 140 不满足），商店/AMO 政策更复杂，未选。
- **外部执行器（native messaging / localhost）**：用户明确排除。
- **暂不执行 `scripts/`**：用户希望获得脚本执行能力，选择受限 JS 方案。
- **MicroPython WASM / Pyodide**：体积大或依赖 JSPI；仅当未来必须支持 Python 时再评估。

## 后果

- 新增 QuickJS WASM 依赖与 `wasm-unsafe-eval` CSP；包体余量降到约 100–120KB（必要时按需放宽上限并记录）。
- 新增 `skill_run` 工具、Worker 执行通道、授权校验与不可信结果包裹。
- 只支持 JS 单文件纯计算脚本；Python/shell 不执行。
- 修订 532 规格/ADR；实现期需 PoC 验证内嵌 iframe 中 Worker/WASM 与 Firefox CSP。

## 实现记录（#542）

- 构建包体实测（2026-12-27）：Chrome/Firefox zip 各 1936KB，sources.zip 1148KB；均低于 2048KB，`scripts/check-size.sh` 的 `MAX_SIZE_KB` 保持 2048KB 不变。
- CSP：`content_security_policy.extension_pages = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"`，Chrome/Firefox manifest 均由 `scripts/verify-manifest.sh` 校验（含禁止 `'unsafe-eval'` 与 sandbox 页）。
- 内嵌 iframe PoC：Chromium 中 `sidepanel.html?embedded=1` 内创建 Worker 并加载 QuickJS WASM 执行成功；不可用环境（无 Worker/WASM、Worker 创建/加载失败、WASM 初始化失败）返回结构化 `unsupported`（fail closed）。Firefox 侧待发布前人工复核。
- 栈限制使用 64KB：更大的 QuickJS 栈限制会先耗尽 WASM C 栈而触发宿主异常，64KB 下可稳定返回 QuickJS 结构化栈溢出（归类 `runtime`）。
