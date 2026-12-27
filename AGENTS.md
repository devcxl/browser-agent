# AGENTS.md

本文件为在本仓库中工作的编码代理（pi / Claude Code / OpenCode 等）提供指引。

浏览器扩展（WXT + React 19 + TypeScript，MV3），Chrome 与 Firefox 双目标。代码注释与文档以中文为主，新增注释沿用中文。

## 常用命令

```bash
npm install                 # 首次准备
npm run dev:chrome          # WXT 开发模式（启动浏览器 + HMR）
npm run dev:firefox         # Firefox MV3
npm run build:chrome        # -> dist/chrome-mv3/
npm run build:firefox       # -> dist/firefox-mv3/
npm run lint                # eslint src/ --max-warnings 0（0 error / 0 warning）
npm run lint:fix
npm run format              # prettier，仅 src/**/*.{ts,tsx,css,json}
npm run typecheck           # 会自动先跑 pretypecheck = wxt prepare
npm run test:run            # 全量 vitest，约 1–2 分钟，252+ 文件 / 3480+ 用例
npm run test:manifest       # verify-manifest.sh 的 shell 回归测试
npm run test:firefox-smoke  # web-ext + headless Firefox 最小加载 smoke（需 Firefox）
npm run test:firefox-acceptance # Firefox 真实扩展验收（需 build:firefox 与 Firefox）
npm run test                # vitest watch
npm run test:changed        # 仅跑受未提交改动影响的测试（小改动优先）
npm run test:e2e            # playwright（需前置构建，见下）
```

只跑一个文件 / 一个包 / 一个用例：

```bash
npx vitest run src/tools/tabs
npx vitest run src/agent/__tests__/circuit-breaker.test.ts
npx vitest run -t "将点号 key 映射为下划线 message name"
```

小改动测试策略（避免每次小改动都跑全量）：

- 只改局部模块时，先跑相关路径的聚焦测试（例如 `npx vitest run src/entrypoints/sidepanel`）或 `npm run test:changed`（默认对比 `HEAD` 的未提交改动；分支上可跑 `npx vitest run --changed origin/master`）。聚焦测试**不要加** `--coverage`。
- 只有改动跨模块契约、共享层/存储结构、设置与权限策略，或准备合并/发布前，才跑全量 `npm run test:run`、`npx vitest run --coverage` 以及对应构建/e2e/manifest。CI 仍会执行全量门禁。

发布前本地等价门禁：`npm run pre-release`（= `test:run` → `test:manifest` → `build:all` → `check:size` → `verify:manifest`）。
Node 版本要求 >= 22（WXT 0.21 的 engines）；CI 使用 Node 24。

## 强制顺序与前置条件

- `npm run typecheck` 依赖 `.wxt/types`（gitignored 的生成产物）。干净 clone 直接跑 `npx tsc --noEmit` 会报大量 `Cannot find name 'browser'`；必须走 `npm run typecheck`，由 `pretypecheck` 钩子执行 `wxt prepare` 重建。
- e2e 必须先在 `dist/chrome-mv3/` 有构建产物（`npm run build:chrome`），且需要完整 Chromium（`npx playwright install --with-deps chromium`）；`playwright.config.ts` 固定 `channel: 'chromium'`，headless shell 不支持 `--load-extension`。
- Firefox 验收需要先 `npm run build:firefox`；`scripts/firefox-acceptance.mjs` 会按 `FIREFOX_BIN` → PATH 中 `firefox` → Playwright Firefox 缓存路径自动探测可执行文件。
- e2e 串行执行（`fullyParallel: false, workers: 1`）：扩展共享持久化 context 与 `chrome.storage`，并行 worker 会互相污染。`e2e/tests/floating-widget*.spec.ts` 按主题拆分，便于后续均衡分片。
- CI（`.github/workflows/ci.yml`）的必过聚合 job 是 `ci`，它聚合 `lint` / `typecheck` / `test` / `e2e` / `firefox` / `action-contract`。`test` 先跑 `test:run`、`test:manifest`，再跑 `npx vitest run --coverage`；`e2e` 串行运行并缓存 Playwright 浏览器，结束后上传 HTML 报告、JUnit 与失败 trace/截图 artifact；`firefox` 运行 smoke 与完整验收并上传失败日志。
- 真实模型冒烟默认不在 PR CI 触发：仅手动运行 `.github/workflows/real-llm-smoke.yml` 或本地设置 `REAL_LLM_E2E=1` + `REAL_LLM_ENDPOINT` / `REAL_LLM_API_KEY` / `REAL_LLM_MODEL`，密钥只从环境或 Secrets 读取。

## 覆盖率陷阱

`vitest.config.ts` 设了全局 95% 阈值（lines/functions/branches/statements），且阈值在**部分**运行时同样生效。因此：

- `npx vitest run src/tools/tabs` → 通过。
- `npx vitest run --coverage src/tools/tabs` → **失败**（退出码非 0，只统计了被跑到的文件）。做聚焦验证时不要加 `--coverage`；只有全量 `npx vitest run --coverage` 才是绿的（当前约 99%）。

## 架构：一次对话怎么跑起来

```
sidepanel (React, 扩展页面)          background (service worker)        content script
  ToolLoopAdapter + ToolRegistry  --JSON-RPC(port "chat-agent")-->  JsonRpcRouter --> *-proxy --> browser.* API
  Guardrail + LlmClient                                               ContentBridge --(port "content-script-bridge")--> 页面提取/点击/滚动/eval
```

关键事实：

- **工具在 sidepanel 页面内组装**，不在 background。组装点是 `src/entrypoints/sidepanel/hooks/useAgent.ts`（动态 `import()` + `registry.registerAll`）；`src/tools/index.ts` 不存在，`src/tools/phase2-register.ts` 只承载第二批（bookmarks/history/downloads/cookies/sessions/misc/expert）。
- `src/entrypoints/background.ts` 只做 `initBackground()` + action 点击开面板；`src/background/index.ts` 是 RPC 注册总表，新增浏览器 API 能力要同时改 `*-proxy`、`src/background/index.ts` 的 `router.register`，以及 tools 层。
- Code Mode 的 QuickJS 在 Worker 中执行：Chrome 后台 Service Worker 没有 `Worker`，通过 `src/entrypoints/code-mode-runner/` offscreen document 承载（`CodeModeOffscreenExecutor` 转发执行与 `host-call` 桥接）；Firefox 后台页直接使用 `CodeModeWorkerExecutor`。
- 浏览器差异集中在 `src/adapters/`（`getAdapter()` 按 UA 选 Chrome/Firefox，测试用 `resetAdapter()`），不要在工具层写 `if (isFirefox)`。
- 数据面：IndexedDB（`idb`，`src/shared/db/schema.ts`）存会话/消息/技能内容；`chrome.storage.local` 经 `src/shared/storage/config-store.ts` 存配置（单例，测试需 `resetInstance()`）。
- 面板复用：`sidepanel.html?embedded=1` 被 content script 以 iframe 内嵌进页面（`src/content/floating-widget/panel.ts`），外层与 iframe 用 `src/shared/widget-protocol.ts` 的 postMessage 协议通信；`App.tsx` 依据 `embedded` 查询参数切换形态。

## 关键约定

- **Manifest 唯一来源是 `wxt.config.ts`**，仓库里没有手写的 `manifest.json`。权限按浏览器分支生成：Firefox 需要 `tabGroups`、且不能有 `windows` / `offscreen`；Chrome 额外有 `sidePanel` / `declarativeNetRequest` / `offscreen`（Code Mode offscreen Worker 承载页）。`sidepanel.html` 列在 `web_accessible_resources` 里，供 content script 的 iframe 加载，改动该列表会直接打断浮动面板。
- **工具命名是「动词型复合名」**（`tab_search`、`tab_open`、`bookmark_add`、`page_read_markdown`），不是 `tabs.query` 风格；RPC method 才是点号风格（`tabs.query`）。`ToolDefinition` 必填字段见 `src/shared/types/tool.ts`：`riskLevel`、`sideEffect`（`none` / `navigation` / `write` / `destructive`）、`confirmationRequired`、`resultSensitivity`；按类型注释的约定，`high`/`critical` 应提供 `preflight`——`tool-loop-adapter` 用它算出确认弹窗里的「受影响对象」清单；缺失时不报错，但用户确认时看不到影响范围。
- 工具结果进 LLM 上下文前会被裁剪（`src/tools/tab-sanitize.ts` 去掉 `favIconUrl` 等重量级字段）与敏感度过滤（`src/guardrail/guardrail.ts` 的 `filterResultForRemote`）。新增返回页面的工具要声明 `resultSensitivity`，否则敏感数据可能流向远程 Provider。
- **i18n 是浏览器标准 `_locales`**：文案在 `public/_locales/{en,zh_CN}/messages.json`，代码里点号 key 映射为下划线 message name（`settings.tabs.appearance` → `settings_tabs_appearance`）。新增 UI 文案必须同时改**两个**语言包，`src/entrypoints/sidepanel/__tests__/i18n.test.tsx` 会断言 key 集合完全一致。测试环境由 `src/test/i18n-mock.ts` 直接 import 这两个 JSON，绕过 `browser.i18n`。
- 数据库版本号在 `src/shared/types/storage.ts`（`DB_VERSION`），升级处理在 `src/shared/db/schema.ts` 的 `upgrade()` 里按 `oldVersion < N` 累积；改结构要同时动这两处。

## 仓库陷阱（会让人改错文件）

- `src/content/floating-widget/grokbot/` 是 vendored 第三方源码（BSD-3-Clause，上游 `616c1dd`，见 `THIRD_PARTY_NOTICES.md`），**已被 tsconfig 与覆盖率排除，文件带 `@ts-nocheck`**。不要为「修类型」改动它，也不要把新逻辑塞进去。
- 根目录 `skills/`（tabs/bookmarks/...）是历史上「内置技能设计草案」，**没有任何代码 import 它**，其中工具名（`tabs_query`）已过时。真正生效的内置技能是 `src/shared/skills/builtin-skills.ts` 里的 prompt 定义。改技能行为请改后者。
- `src/chat/components/`、`src/chat/hooks/`、`src/tools/tabGroups/` 等空占位目录已移除；不要重新创建大小写不同的 `tabGroups` 目录，真实代码在 `src/tools/tabgroups/`。
- 全局测试前置是 `vitest.setup.ts`（`fake-indexeddb/auto` + jest-dom + `browser.i18n` 兜底 stub）；加全局 stub 请加到 `vitest.setup.ts`。
- `scripts/verify-manifest.sh` 现在按平台核对预期字段并以非零退出：Chrome 要求 `tabGroups`/`windows`/side panel，Firefox 要求 `tabGroups`、禁止 `windows`、`strict_min_version >= 140`，并校验 `data_collection_permissions` 不为 `none`。不要为了通过校验而删掉 Firefox 的 `tabGroups` 或退回 `none`；两者都是 `wxt.config.ts` 的有意声明。
- `e2e/` 不在 `tsconfig` 的 include 内（`include` 只有 `src/**` 与 `.wxt/types`），e2e 代码不参与 typecheck。

## 测试约定

- 单测与源码同目录：`**/__tests__/*.test.ts(x)`（vitest `include: ['src/**/*.test.{ts,tsx}']`）。
- 环境是 jsdom + `fake-indexeddb`，**没有真实浏览器 API**。需要 `browser.storage` 的测试用 `src/entrypoints/sidepanel/__tests__/test-utils.ts` 的 `mockBrowserStorage()`（内置 i18n mock 与 `ConfigStore.resetInstance()`），floating widget 用 `src/content/floating-widget/__tests__/helpers/widget-harness.ts`。
- 入口测试靠 stub WXT 的全局函数（`globalThis.defineContentScript` / `defineBackground`），参考 `src/entrypoints/__tests__/`。
- e2e 不 mock 网络栈以外的东西：真实构建产物 + `context.route()` 拦截 LLM 请求。LLM 必须返回 **SSE `text/event-stream`**（AI SDK 的 `openai-compatible` 要求），普通 JSON 会导致回复为空——参考 `e2e/helpers/mock-llm.ts`；扩展夹具与 storage/动态 mock 辅助见 `e2e/helpers/extension.ts`。seed 的 provider 必须通过 `getProviderReadiness`（endpoint + 至少一个合法 model），否则侧边栏渲染引导页、输入框消失。
- 运行时日志统一走 `src/shared/logger.ts`（`debug` 默认关闭，测试环境开启；`info/warn/error` 转发 console），不要在 `src/` 运行时直接写 `console.*`（ESLint 已设为 error）。
- 变异测试可选：`npx stryker run`（`stryker.conf.json`，`break: null` 不阻断，`maxConcurrentTestRunners: 2`，很慢）。

## 协作流程

- `master` 已启用分支保护：**只能通过 PR 合并**。改动请走分支 → PR，不要直接 push `master`。
- 提交信息用 conventional commits + 作用域，中文描述，例如 `fix(settings): ...`、`ci(types): ...`、`build(deps): ...`；合并后带 `(#PR号)`。历史上有 merge commit，近期以 squash 为主。
- 依赖升级由 dependabot 每周处理（npm + github-actions）：npm 按 `ai-sdk` 与 `dev-tools-minor-patch` 分组，major 版本自动忽略需人工建迁移 issue/PR；`package.json` 的 `overrides` 锁住了 `publish-browser-extension@^6.2.0`（发布用 `wxt submit` 依赖它），不要随手移除。
- 发布流程靠 tag 驱动：tag 必须与 `package.json` 版本一致；`release.yml` 出草稿 release，`publish-stores.yml` 在 release published 后提交商店。产物校验要求恰好 1 个 `*-chrome.zip`、1 个 `*-firefox.zip`、1 个 `*-sources.zip`，单包上限见 `scripts/check-size.sh`（当前 2496KB）。

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `devcxl/browser-agent`, driven by the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` at the repo root (created lazily) plus `docs/adr/`. See `docs/agents/domain.md`. 领域词汇以 `CONTEXT.md` 为准（如「工具类别」「工具路由」「Jev 决策」「候选类别」「整理预览」）；`docs/adr/` 按日期前缀命名，改动相关领域前先读对应 ADR，与之冲突要显式说明而不是静默覆盖。

### PR review

Pull requests are reviewed by `devcxl/agentic-action/pr-review` (`.github/workflows/pr-review.yml`). The review is advisory by default: it posts a `<!-- pi-review:begin -->` comment and does not block merges. See `docs/agents/pr-review.md`. 该工作流在 CI 中有 `action-contract` job 校验上游 action 的输入与安全语义——改 `pr-review.yml` 时不要放宽 `tools:` 白名单（含 `bash`/`sh` 等可执行工具会让校验失败）。
