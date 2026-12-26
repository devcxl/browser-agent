# 规格：JS 受限脚本执行（技能 scripts/）

**日期:** 2026-12-27
**状态:** Confirmed（经 wayfinder 决策票 #533 盘问确认）
**关联:** 寻路地图 #528、决策票 #533、调研 #529（Linux 沙箱）、调研 #535（blink）、调研 #536（受限脚本执行）、规格 #532（修订）、ADR `2026-12-27-script-execution-decision.md`

## 1. 概述

### 1.1 问题陈述

浏览器内 Linux 沙箱（v86、WebVM/CheerpX、JSLinux、container2wasm、blink）在当前硬约束下均不可行（包体、rootfs、CSP/跨源隔离、性能或许可证）。但 Agent Skills 的 `scripts/` 需要可执行能力。用户接受限定脚本语言为 JavaScript，并要求纯扩展内方案（不接受外部执行器）。

### 1.2 目标

- 在 Chrome/Firefox MV3 扩展内，以 QuickJS WASM（打包 Web Worker）运行技能 `scripts/` 下的 `.js`/`.mjs` 脚本。
- 纯计算沙箱：无网络、无文件系统、无技能资源访问、无扩展 API、无模块解析；带超时/输出/内存/栈限制与结构化错误。
- 仅内置技能或经用户逐次确认授权的技能脚本可执行；脚本内容变化需重新确认。
- 新增 `skill_run` 工具，沿用现有操作审批语义。

### 1.3 非目标

- 不集成任何浏览器内 Linux 沙箱或模拟器（v86、WebVM/CheerpX、JSLinux、container2wasm、blink 等）。
- 不支持 Python、shell 或其他语言脚本执行；这些 `scripts/` 资源保持只读。
- 不支持外部执行器（native messaging / 本地 localhost 服务）。
- 不采用 sandbox 页 `eval`（Firefox 需 154+，项目 `strict_min_version` 为 140）。
- 不支持 `import`/`require`/模块解析、网络、文件系统、技能资源读取、扩展 API、DOM。
- 不自动执行订阅技能脚本（须逐次确认授权）。
- 本规格不包含代码实现；实现另行开票。

## 2. 已定决策摘要

| 主题           | 决定                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 执行方案       | JS-only + QuickJS WASM（`quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`），打包在 Web Worker 内运行            |
| CSP/权限       | 仅新增 `wasm-unsafe-eval`（`extension_pages`）；不引入 `unsafe-eval`、sandbox 页、新 manifest 权限                               |
| 脚本来源与授权 | 内置技能免确认；订阅/本地导入技能在逐次确认页技能级授权（确认页展示脚本清单/内容预览）；脚本内容变化重新确认；其他语言只读不执行 |
| 执行入口       | 新增 `skill_run` 工具（`system` 类别核心工具；`high` / `none` / `confirmationRequired: true` / `sensitive`）                     |
| 审批语义       | 沿用操作审批：普通模式每次确认（计划批准不覆盖 `high`）；YOLO 跳过确认；只读模式允许执行但仍每次确认                             |
| 沙箱边界       | 纯计算：`args` + `stdin` → stdout/stderr；无网络/文件系统/技能资源/扩展 API/模块解析                                             |
| 运行限制       | 超时默认 10s（最大 60s）、stdout/stderr 各 256KB、内存 128MB、栈限制、args ≤32 个且总长 ≤4KB、stdin ≤64KB                        |
| 结果处理       | 输出按不可信外部内容包裹进入模型上下文；`resultSensitivity: 'sensitive'`                                                         |
| 包体           | 构建实测 ≤ 2048KB；若超限则按需放宽 `scripts/check-size.sh` 的 `MAX_SIZE_KB` 到最小可行值并记录                                  |
| 532 衔接       | 追加提交修订 532 规格/ADR 中 `scripts/` 只读不执行的条目                                                                         |

## 3. 功能需求

### F1 执行引擎与 CSP

- 依赖：`quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`（MIT，wasm gzip 约 225KB，加胶水约 235–250KB）。
- 运行位置：打包 Web Worker（`new Worker(new URL(...))`），Worker 内加载 QuickJS WASM 并执行脚本；主线程通过 `postMessage` 传脚本/参数/stdin，接收 stdout/stderr/结果；硬超时用 `worker.terminate()` 兜底。
- CSP：在 `wxt.config.ts` 显式声明 `content_security_policy.extension_pages`，包含 `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`（Chrome 103+ / Firefox 102+ 支持）。不引入 `'unsafe-eval'`、sandbox 页或新 manifest 权限；Firefox 是否需要保留 `upgrade-insecure-requests` 在实现期验证。
- 包体：构建后实测 zip ≤ 2048KB 并记录；若超限，调整 `scripts/check-size.sh` 的 `MAX_SIZE_KB` 到满足构建的最小可行值，并在实现记录/ADR 注明新值。
- 内嵌 iframe 形态（`sidepanel.html?embedded=1`）中 Worker/WASM 需实现期 PoC 验证（调研 #536 待验证项）；若不可用，在该形态下返回结构化 `unsupported` 错误（fail closed），不影响主侧边栏形态。

### F2 脚本来源与授权

- 可执行脚本：技能 `scripts/` 目录下的 `.js`/`.mjs` 文本资源，且满足：
  - 技能为内置技能（免确认）；或
  - 技能为订阅/本地导入技能，且已在逐次确认页（规格 #532 F6）完成技能级确认（确认页展示 scripts 清单、大小、内容预览与「仅 `.js`/`.mjs` 可执行」说明）；
  - 技能已启用且生效（同名优先级 本地 > 订阅 > 内置）；
  - 脚本内容 `contentHash` 与确认时一致（脚本内容变化后须重新确认）。
- 以下情况拒绝执行并返回结构化错误（`unauthorized`/`invalid-script`/`unsupported`）：
  - 技能未确认、被禁用、被覆盖或已删除；
  - 脚本路径不在 `scripts/` 下、非 `.js`/`.mjs`、含 `..`/绝对路径或不存在；
  - 其他语言脚本（如 `.py`/`.sh`）保持只读，不执行。
- 确认页与设置页同步标注：JS 脚本在授权后可执行，其他语言只读不执行。

### F3 `skill_run` 工具

- 工具定义：

| 字段                   | 值                                                                |
| ---------------------- | ----------------------------------------------------------------- |
| `name`                 | `skill_run`                                                       |
| `category`             | `system`（与 `skill` 同属技能核心工具，始终注册；不新增工具类别） |
| `riskLevel`            | `high`                                                            |
| `sideEffect`           | `none`                                                            |
| `confirmationRequired` | `true`                                                            |
| `siteScoped`           | `false`                                                           |
| `resultSensitivity`    | `sensitive`                                                       |

- 参数：

| 参数        | 类型             | 说明                                                      |
| ----------- | ---------------- | --------------------------------------------------------- |
| `skill`     | `string`（必需） | 生效且已启用的技能名                                      |
| `script`    | `string`（必需） | 相对技能根目录的 `scripts/...js` 或 `scripts/...mjs` 路径 |
| `args`      | `string[]?`      | 脚本参数；最多 32 个，总长 ≤ 4KB                          |
| `stdin`     | `string?`        | 标准输入文本；≤ 64KB                                      |
| `timeoutMs` | `number?`        | 超时；默认 10000，最大 60000                              |

- 审批语义：沿用现有操作审批：
  - 普通模式：每次调用需用户确认（`high` + `confirmationRequired`；计划批准不覆盖 `high`）；
  - YOLO 模式：跳过确认直接执行；
  - 只读模式：允许执行（`sideEffect: none`，不改变浏览器/用户数据），但仍需每次确认。
- 执行结果（返回模型并随消息记录持久化）：

```ts
interface SkillRunResult {
  ok: boolean;
  exitCode: number; // 0 成功；非 0 或 -1 表示失败/异常
  stdout: string;
  stderr: string;
  error?: {
    reason:
      | 'syntax'
      | 'runtime'
      | 'timeout'
      | 'memory'
      | 'output-limit'
      | 'invalid-script'
      | 'unauthorized'
      | 'unsupported';
    message: string;
  };
  truncated?: boolean;
  elapsedMs: number;
}
```

- stdout/stderr 各自上限 256KB；超限截断并置 `truncated: true`（不使整个执行失败，除非实现选择返回 `output-limit` 错误——规格定为截断并标记）。
- 结果进入模型上下文前按现有不可信内容机制包裹（来源标注技能名/脚本路径），`resultSensitivity: 'sensitive'`（远程 Provider 按现有 Guardrail 数据授权语义处理）。

### F4 纯计算沙箱边界

- 运行环境：QuickJS WASM（ES2023），单文件自包含脚本；不注入 `fetch`、`XMLHttpRequest`、`WebSocket`、`require`、`import`、`process`、文件系统、技能资源、扩展 API、DOM 或定时器。
- 可用全局：`console.log`/`console.warn`/`console.error` 映射到 stdout/stderr；`args: string[]` 与 `stdin: string` 只读注入。
- 模块语法：`.mjs` 中的 `import` 或 `require` 调用返回结构化错误（不支持模块解析）。
- 限制：
  - 超时：默认 10s，最大 60s（QuickJS 中断回调 + 主线程 `terminate()` 硬超时）；
  - 输出：stdout/stderr 各 ≤ 256KB；
  - 内存：QuickJS 内存上限 128MB（超出返回 `memory`）；
  - 栈：设置 QuickJS 栈限制（超出返回 `runtime`）；
  - 输入：`args` ≤ 32 个且总长 ≤ 4KB；`stdin` ≤ 64KB。
- 错误分类：`syntax`、`runtime`、`timeout`、`memory`、`output-limit`、`invalid-script`、`unauthorized`、`unsupported`。

### F5 设置页与文档

- 设置页展示 JS 脚本执行说明：受限环境（仅内置/已确认技能的 `scripts/*.js|.mjs`、纯计算、无网络/文件系统/扩展 API、超时/输出/内存限制、只读模式仍每次确认、YOLO 跳过确认）。
- 技能逐次确认页展示 scripts 清单、大小、内容预览与授权说明（衔接规格 #532 F6）。
- 新增 UI 文案同时更新 `public/_locales/en/messages.json` 与 `public/_locales/zh_CN/messages.json`，保持 key 集合一致。
- `CONTEXT.md` 新增「受限脚本执行」术语；新增 ADR `docs/adr/2026-12-27-script-execution-decision.md`；修订规格 #532 与 ADR `2026-12-27-agent-skills-protocol.md` 中 `scripts/` 只读不执行的表述。

## 4. 验收标准

1. QuickJS WASM 在打包 Web Worker 中执行 `scripts/*.js|.mjs`；Chrome/Firefox MV3 可用；CSP 仅新增 `wasm-unsafe-eval`；构建包体实测并记录（超限按需放宽并记录）。
2. `skill_run` 工具契约（参数、返回结构、`high`/`none`/`confirmationRequired`/`sensitive`）符合 F3；普通模式每次确认、计划批准不覆盖、YOLO 跳过确认、只读模式允许但仍确认。
3. 仅内置或已确认且生效的启用技能脚本可执行；脚本内容变化重新确认前拒绝；非 `scripts/`、非 `.js|.mjs`、其他语言、路径穿越均拒绝并返回结构化错误。
4. 沙箱无网络/文件系统/技能资源/扩展 API/模块解析；`console` 输出映射 stdout/stderr；`args`/`stdin` 注入生效。
5. 超时、输出截断、内存、栈限制生效并返回对应结构化错误/标记；结果按不可信内容包裹进入模型上下文。
6. 设置页说明、确认页脚本清单/内容预览完成；中英文 i18n key 集合一致。
7. 规格 #532 与 ADR 的 `scripts/` 条目已修订；新增 ADR 与 CONTEXT 术语完成。

## 5. 风险与未决

- QuickJS 合入后包体实测（估算约 1927–1942KB，余量约 100–120KB）；超限时按需放宽 `MAX_SIZE_KB` 并记录。
- 内嵌 iframe（`sidepanel.html?embedded=1`）中 Worker/WASM 行为待 PoC；不可用则 fail closed。
- Firefox CSP 是否需保留 `upgrade-insecure-requests` 待验证。
- CWS 政策边界：只执行内置或经逐次确认授权的脚本；商店审核对「用户本地导入脚本」的认定待确认。
- QuickJS 内存/栈限制与 Worker 硬超时的实际行为需实测。
