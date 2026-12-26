# 调研：Agent Skills 开放标准的格式与兼容性

- 日期：2026-12-27
- 工单：devcxl/browser-agent#530
- 范围：Agent Skills 开放标准（`SKILL.md`、目录资源、渐进式披露、脚本约定、校验规则）、Claude Code / OpenCode 兼容性，以及与本仓库现有技能系统的迁移映射与差异。
- 证据标注：**事实** = 一手文档/源码/本仓库代码可直接核对；**推断** = 基于事实的判断；**建议** = 面向迁移的取舍建议。所有来源链接见文末。

## 1. 结论摘要

1. **标准本身很小**：一个技能就是一个目录，最少只需 `SKILL.md`；frontmatter 必填 `name` + `description`，可选 `license`、`compatibility`、`metadata`、`allowed-tools`。目录约定 `scripts/`、`references/`、`assets/`，路径相对技能根目录引用。
2. **渐进式披露是三层**：目录层（name + description，约 50–100 token/技能）→ 指令层（`SKILL.md` 正文，建议 <5000 token）→ 资源层（按需读取）。标准不规定技能存放位置，也不规定客户端必须用文件读取还是专用激活工具。
3. **生态实现有差异但互相兼容**：Claude Code 与 OpenCode 都能加载 `.claude/skills/`，OpenCode 还支持 `.agents/skills/`、`.opencode/skills/`；OpenCode 用**路径派生 ID** 作为技能标识，frontmatter `name` 只是显示名；Claude Code 允许大量扩展字段，但 claude.ai / Skills API 只接受标准 6 字段。跨客户端共享应坚持标准 6 字段 + 小写 kebab-case 目录名。
4. **本仓库已具备迁移基础**：元数据（`chrome.storage.local`）与正文/资源（IndexedDB `skillContents`）已经分离，正好对应「目录层」与「指令+资源层」；`skill` 伪工具已实现按名称激活。主要缺口是：**缺少目录层披露**（模型看不到启用技能清单）、**资源一次性全量返回**（无按需读取）、**frontmatter 解析过于简陋**、**无标准校验/可选字段**、**GitHub 同步只扫 `skills/` 且不做删除/重命名对账**、**内置技能有 `source` 却在设置页无法展示**。
5. **扩展环境没有 shell/VM**：标准里的 `scripts/` 假设 Agent 能执行代码（Claude Code 用 bash，Claude API 用沙箱容器）。浏览器扩展无法直接执行技能脚本，短期应把 `scripts/` 当普通只读资源（或明确标记不支持），不要把脚本执行纳入本次迁移。
6. **建议迁移顺序**：先做「标准 frontmatter 解析 + 校验（宽松模式）+ 字段扩展」→「目录层注入（name/description/location）+ 隐藏未启用技能」→「`skill` 工具改为返回正文 + 资源清单，新增按需读取资源工具」→「GitHub 同步对账（revision 去重、删除/重命名、多根目录）」→ 最后再考虑内置技能改写成 `SKILL.md` 资产。

## 2. Agent Skills 开放标准（事实）

### 2.1 目录结构与 `SKILL.md`

标准目录形态（来源：specification）：

```
skill-name/
├── SKILL.md          # 必需：frontmatter + Markdown 指令
├── scripts/          # 可选：可执行代码
├── references/       # 可选：按需阅读的文档
├── assets/           # 可选：模板、图片、数据等静态资源
└── ...               # 其他任意文件/目录
```

`SKILL.md` 必须以 YAML frontmatter 开头，后接 Markdown 正文。正文没有格式限制；建议拆分长内容到引用文件，主文件控制在 500 行以内。

### 2.2 Frontmatter 字段

| 字段            | 必需 | 约束（规范原文要点）                                                                               |
| --------------- | ---- | -------------------------------------------------------------------------------------------------- |
| `name`          | 是   | 1–64 字符；仅小写字母、数字、连字符；不能以 `-` 开头/结尾；不能有连续 `--`；**必须与父目录名一致** |
| `description`   | 是   | 1–1024 字符；非空；应同时说明「做什么」和「何时用」                                                |
| `license`       | 否   | 许可证名称或指向随包许可证文件的引用                                                               |
| `compatibility` | 否   | 最多 500 字符；环境要求（目标产品、系统包、网络等）；多数技能不需要                                |
| `metadata`      | 否   | 字符串键值映射；客户端可存放自定义属性，建议 key 加命名空间前缀                                    |
| `allowed-tools` | 否   | 空格分隔的预批准工具列表（实验性），如 `Bash(git:*) Bash(jq:*) Read`                               |

补充约束（来源：Claude 平台 overview、Claude Code skills 文档）：

- Claude API / claude.ai 上传与打包额外要求：`name` 不能包含 XML 标签，不能包含保留词 `anthropic`、`claude`；`description` 不能包含 XML 标签。
- 非 Claude Code 的规范路径（claude.ai 上传、Skills API、`package_skill.py`）只接受上述 6 个字段；出现额外字段会**硬报错**：
  `Unexpected key(s) in SKILL.md frontmatter: ... Allowed properties are: allowed-tools, compatibility, description, license, metadata, name`
- Claude Code 对 frontmatter 更宽容：所有字段可选、只推荐 `description`；不认识的字段静默忽略；`---` 必须是文件第一行才解析；YAML 解析失败时技能仍加载但元数据为空（`/name` 可用、无法按 description 匹配）。

### 2.3 资源引用

- 相对路径相对于**技能根目录**（`SKILL.md` 所在目录），例如 `references/REFERENCE.md`、`scripts/extract.py`。
- 建议引用保持从 `SKILL.md` 起一层深度，避免深层链式引用。

### 2.4 渐进式披露

| 层级    | 内容                                    | 加载时机                | 成本                 |
| ------- | --------------------------------------- | ----------------------- | -------------------- |
| 1. 目录 | `name` + `description`                  | 会话启动 / 每轮模型调用 | 约 50–100 token/技能 |
| 2. 指令 | `SKILL.md` 正文                         | 技能被激活时            | 建议 <5000 token     |
| 3. 资源 | `scripts/`、`references/`、`assets/` 等 | 指令引用时按需读取      | 读取前为零           |

客户端实现指南（agentskills.io）补充：

- 目录层可以放在 system prompt 或技能激活工具描述里；每个技能通常附带 `location`（`SKILL.md` 路径）以便解析相对路径。
- 被用户禁用、权限拒绝或声明不自动调用的技能应**从目录中彻底隐藏**，而不是列出后拦截。
- 没有任何可用技能时，应省略目录与说明，甚至不注册激活工具。
- 激活工具返回内容时，建议返回「正文（可去 frontmatter）+ 资源文件清单（只列路径、不预读内容）」，并包裹结构化标签便于上下文管理与压缩保护。
- 激活工具若用 `name` 参数，建议把可选值约束为合法技能名集合（如 enum），避免模型幻觉。
- 对畸形 YAML 建议宽松处理：能修复则修复，能加载则加载并记录诊断；但 `description` 缺失/为空、YAML 完全无法解析时应跳过该技能。
- 技能内容在上下文压缩时应免于裁剪，并考虑对同一技能重复激活去重。

### 2.5 `scripts/` 脚本约定

- 脚本应自包含或明确说明依赖；支持语言取决于客户端实现（常见 Python、Bash、JavaScript）。
- 运行环境是非交互 shell：**不能有交互式提示**，输入通过 CLI 参数、环境变量或 stdin。
- 提供 `--help`，写清用法、参数、示例；错误信息要说明错在哪、期望什么、下一步怎么做。
- 优先结构化输出（JSON/CSV/TSV）；数据走 stdout，诊断/进度走 stderr；输出大小可预期（多数 harness 会在 10–30K 字符截断）。
- 建议幂等、支持 `--dry-run`、有意义的退出码、破坏性操作要求显式确认参数。
- 依赖声明方式：Python PEP 723（`uv run` / `pipx run`）、Deno `npm:`/`jsr:`、Bun 自动安装、Ruby `bundler/inline`、或 `npx`/`uvx` 一次性命令并**固定版本**。

### 2.6 校验规则

参考实现 `skills-ref validate`（agentskills/agentskills `skills-ref` 源码）的实际校验项：

- 目录存在且是目录；存在 `SKILL.md`（也接受小写 `skill.md`）；内容以 `---` 开头且能解析为 YAML mapping。
- frontmatter 只允许 `name`、`description`、`license`、`allowed-tools`、`metadata`、`compatibility` 六个 key，多余 key 报错。
- `name`：非空字符串；NFKC 规范化；≤64 字符；必须全小写；不以 `-` 开头/结尾；不含 `--`；字符只能是字母/数字/连字符（实现用 `isalnum()`，因此接受 Unicode 字母，比规范文档的 `a-z0-9` 更宽）；**必须与目录名一致**。
- `description`：非空字符串；≤1024 字符。
- `compatibility`：若存在必须是字符串；≤500 字符。
- 只校验 frontmatter，不校验正文、资源引用是否存在、脚本内容或 `metadata` 内值类型（parser 会把 metadata 值转字符串）。

已知规则冲突/差异（事实 + 推断）：

- **事实**：规范文档要求 `name` 只含 `a-z0-9-`，但 `skills-ref` 接受 Unicode 字母；Claude API 额外禁止 `anthropic`/`claude` 与 XML 标签；OpenCode V2 明确不强制名称模式、目录名匹配或 description 长度。
- **推断**：如果目标是与 Claude 生态和主流客户端互通，应按更严格的一侧约束自己（小写 ASCII kebab-case、目录名一致、不含保留词与 XML 标签、只用标准 6 字段）；读取外部技能时采用宽松校验（警告不阻断）。

### 2.7 生态兼容性

**Claude Code**（`code.claude.com/docs/en/skills`）：

- 发现位置：企业托管目录、`~/.claude/skills/<name>/SKILL.md`、`.claude/skills/<name>/SKILL.md`（支持父目录、嵌套目录、`--add-dir` 目录）、插件 `<plugin>/skills/<name>/SKILL.md`、claude.ai 同步技能；`.claude/commands/*.md` 旧格式仍兼容。
- 扩展 frontmatter：`when_to_use`、`argument-hint`、`arguments`、`disable-model-invocation`、`user-invocable`、`allowed-tools`、`disallowed-tools`、`model`、`effort`、`context`（`fork` 子代理执行）、`agent`、`background`、`hooks`、`paths`、`shell`、`metadata`、`license`、`compatibility`。
- 正文特性：`$ARGUMENTS`/`$name` 字符串替换、`` !`command` `` 动态上下文注入、`${CLAUDE_SKILL_DIR}`/`${CLAUDE_PROJECT_DIR}` 变量、` ```! ` 代码块执行。
- 目录层预算：技能列表占模型上下文约 1%，超出时按使用频率丢弃 description；单条 `description` + `when_to_use` 截断到 1536 字符；`skillOverrides` 支持 `on`/`name-only`/`user-invocable-only`/`off`。
- 同名冲突优先级：企业 > 个人 > 项目；插件技能带插件前缀。
- 安全/权限：`Skill(name)` 权限规则、`allowed-tools` 临时预批准、技能可来自 MCP server。

**OpenCode**（`opencode.ai/docs/skills/`）：

- 发现位置：`~/.config/opencode/skills`、`~/.claude/skills`、`~/.agents/skills`、`.opencode/skills`、`.claude/skills`、`.agents/skills`；项目路径从当前目录向根目录逐级查找；支持配置 `skills` 数组（本地路径与 HTTP catalog）。
- 结构：源根下的 `*.md` 或嵌套的 `SKILL.md`；一个含 `SKILL.md` 的目录即一个技能，不再向内搜索；跳过隐藏目录与 `node_modules`，搜索深度最多 6 层。
- 标识：**ID 由路径派生**（`<source>/git-release/SKILL.md` → `git-release`），frontmatter `name` 仅显示名；推荐 `^[a-z0-9]+(-[a-z0-9]+)*$`、1–64 字符、与目录名对齐，但 V2 当前不强制。
- frontmatter：运行时全部可选；`description` 缺失则不会向模型广告；支持 `metadata.opencode/autoinvoke: false` 与 `disable-model-invocation: true` 隐藏自动调用；接受但不解释 `license`、`compatibility`。
- 激活：模型调用 `skill` 工具传 ID；返回**去掉 frontmatter 的正文** + 技能 base directory + 最多 10 个支持文件路径样本（不预读内容）。支持 `@skill-id` 显式提及。
- 权限：`skill` action 的 allow/ask/deny 规则；MCP 技能带 `<server>:<skill>` 与 `@sha256:` 版本。
- HTTP catalog：`index.json` 列出 `name`、`version`、`files`，更新时递增 `version` 触发缓存刷新。
- 优先级：后注册的源覆盖先注册的源（内置 < `.claude` < `.agents` < `~/.config/opencode` < 项目 `.opencode` < 显式配置）。

**跨客户端约定**：

- `.agents/skills/` 已成为事实上的跨客户端共享目录约定，但规范本身不规定存放位置。
- 标准没有定义分发/注册中心/版本字段；`metadata.version` 只是约定用法；OpenCode catalog 用外部 `version`，Claude Code 用插件/git，MCP 技能用内容哈希。

## 3. 本仓库现状（事实，基于当前 master `a538e7f`）

### 3.1 数据模型

`src/shared/types/skill.ts`：

- `SkillResource { path, content }`
- `Skill { id, name, description, prompt, resources, source?, enabled, createdAt, updatedAt }`
- `SkillSubscription { id, source, type: 'github', enabled, lastSyncedAt, lastSyncedRevision?, createdAt }`
- `ISkillStore`：`getAll` / `getEnabled` / `save` / `add` / `update` / `remove` / `onChange` / `getContent` / `loadReady`

### 3.2 存储与索引

`src/shared/storage/skill-store.ts`：

- `chrome.storage.local` 的 `skills` key 存**元数据**（`prompt` 置空、`resources` 置空）；正文与资源存 IndexedDB `skillContents`（`src/shared/db/schema.ts`，`DB_VERSION = 4`，`oldVersion < 3` 创建该 store）。
- `add` / `update` / `save` 自动拆写元数据与内容；`getAll`/`getEnabled` **只返回元数据**（`prompt=''`, `resources=[]`），`getContent`/`loadReady` 才从 IDB 读正文与资源。
- `update` 在只改内容时仍更新 `updatedAt`；内容补丁会与现有 IDB 内容合并。
- `SkillSubscriptionStore`（`src/shared/storage/skill-subscription-store.ts`）同样存 `chrome.storage.local` 的 `skillSubscriptions`。

### 3.3 内置技能

`src/shared/skills/builtin-skills.ts` 与 `src/shared/skills/builtin/*.ts`：

- 14 个技能以 TS 对象（`SkillDef`）硬编码，`source` 为 `builtin:tabs` / `builtin:bookmarks` / `builtin:windows` / `builtin:cross` / `builtin:downloads` 五类；**所有技能 `resources: []`**。
- 启动时 `registerBuiltinSkills()` 在 background 初始化中调用（`src/background/index.ts:666`）。
- 版本机制：全局 key `builtin_skills_version`，`CURRENT_VERSION = 1`；版本不匹配时按 `source + name` 匹配并更新 `description`/`prompt`/`resources`（保留 `enabled`）；新增技能以 `enabled: true` 插入；**不处理已删除的内置技能**。
- 设置页 `SkillsSettingsSection.tsx` 只渲染「有订阅的 `github:<source>` 技能」和「无 `source` 的本地技能」；内置技能带 `builtin:*` source 但无对应订阅卡片，因此**当前不会出现在设置页列表中**（事实；是否为缺陷可另行确认）。

### 3.4 GitHub 订阅与同步

`src/shared/github-skill-fetcher.ts`：

- `parseSource` 只解析 `owner/repo`（支持带 `https://`、`github.com/`、`.git` 后缀），**不支持子路径、分支、tag、ref、仓库内非 `skills/` 根**。
- `findSkillDirs` 固定从仓库 `skills` 目录递归查找 `SKILL.md`；发现某目录含 `SKILL.md` 就停止向下，不再搜索其子目录。
- `parseSkillMd` 是逐行正则 `^\s*(\w+)\s*:\s*(.+)$`，**不是 YAML 解析器**：不支持列表、多行/折叠字符串、值内冒号、引号处理、`allowed-tools` 等复杂结构；未知字段直接丢弃。
- `name` 取 `frontmatter.name || 目录名`；`description` 取 `frontmatter.description || ''`；无格式/长度/目录匹配校验。
- 资源收集：递归列出技能目录下所有文件（跳过 `SKILL.md`），**逐个下载完整内容**存入 `resources`；单文件读取失败降级为 warning；无文件数/大小/扩展名限制；所有文件（包括 `scripts/` 可执行文件、图片二进制）按 UTF-8 解码成字符串。
- revision：调用 `commits/HEAD` 取 SHA，失败降级为 warning。
- 同步端 `SkillsSettingsSection.tsx`：按 `name + source === github:${sub.source}` 匹配更新或新增；**不删除上游已移除的技能、不处理技能重命名（会新增并保留旧条目）**；不比较 `lastSyncedRevision` 跳过无变化同步；`enabled` 在更新时保留（patch 不含 `enabled`）；GITHUB_TOKEN 只存在组件 state，不持久化。
- 删除订阅时会删除该订阅下所有 `github:${sub.source}` 技能。

### 3.5 `skill` 工具与模型可见性

`src/tools/skill-tool.ts` + `src/agent/agent-run-engine.ts`：

- `skill` 伪工具：参数仅 `name`，从 `SkillStore.getEnabled()` 按 `name` 精确匹配；返回 `{ activated, instructions: prompt, resources: 全部资源内容 }`；风险低、无副作用、结果敏感度 `low`。
- 工具描述是固定文案，**不包含已启用技能清单**；`buildSystemMessageContent`（`src/agent/system-message.ts`）也不注入技能目录。因此模型在当前实现中拿不到「有哪些技能可用」的 name/description，除非用户在消息里点名或技能名出现在别处（事实）。
- `skill` 工具始终注册（即使没有启用技能）；`tool-selection.ts` 将 `skill` 视为核心工具始终保留。
- 激活结果没有特殊上下文压缩保护/去重/结构化标签。

## 4. 迁移映射与差异

| 维度       | Agent Skills 标准                                                 | 本仓库现状                                                                        | 差异与迁移要点                                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 名称       | `name` 必填，小写 kebab-case，≤64，必须等于目录名                 | `Skill.name` 任意字符串，来自 frontmatter 或目录名，无校验；内置技能为 kebab-case | 解析/同步时校验并规范化；保留内部 `id`，把 `name` 作为标准标识；重命名需对账旧记录                                                                                                  |
| 描述       | `description` 必填，≤1024，含「做什么 + 何时用」                  | `Skill.description` 可空字符串                                                    | 缺失/为空时同步应跳过或警告；长度截断/校验；目录层展示依赖它                                                                                                                        |
| 指令正文   | `SKILL.md` 正文（可含相对路径引用）                               | `Skill.prompt`（TS 字符串或 SKILL.md body）                                       | 字段直接映射；需保留原始正文用于资源路径解析与替换变量处理                                                                                                                          |
| 资源       | 目录内任意文件，`scripts/`/`references/`/`assets/` 约定；按需读取 | `SkillResource[] { path, content }`，**一次性全量返回**                           | 改为存「资源清单 + 按需内容」；`skill` 工具只返回正文 + 资源路径清单，新增资源读取能力（或 `skill` 增加 `path` 参数）                                                               |
| 可选字段   | `license`、`compatibility`、`metadata`、`allowed-tools`           | 无对应字段，解析时丢弃                                                            | `Skill` 增加可选字段；`metadata` 保留键值映射；`allowed-tools` 在本扩展中可映射为工具白名单提示或仅展示（无 Claude 权限系统）                                                       |
| 技能标识   | 生态用 name（Claude Code）或路径派生 ID（OpenCode）               | UUID `id` + `name` 查找                                                           | 保留 UUID 做内部主键，对外激活参数使用标准 `name`；注意跨源同名冲突需确定性优先级                                                                                                   |
| 存储/索引  | 目录为事实来源；客户端可自行索引                                  | `chrome.storage.local` 存元数据 + IDB 存正文/资源                                 | 现有拆分与渐进式披露天然契合：元数据即目录层，IDB 内容即指令/资源层；扩展字段后需同步修改 `pickMeta`/`CONTENT_FIELDS` 与 `ISkillStore`                                              |
| 目录层披露 | 启动时向模型提供 name + description（+ location）                 | 无目录层，仅固定工具描述                                                          | 新增技能目录注入（system prompt 或工具描述）；只列 `enabled` 技能；无技能时省略；注意 provider 前缀缓存（当前 system message 设计刻意保持静态前缀，动态目录宜放动态消息或工具描述） |
| 激活方式   | 专用工具或文件读取；用户显式调用                                  | `skill` 工具按 name 激活，无用户显式 `/skill` 入口                                | 工具可保留；参数可改为 enum（合法名称集合）；结果建议结构化包裹 + 资源清单；考虑去重与压缩保护                                                                                      |
| 启用/停用  | 非标准字段，由客户端过滤目录                                      | `Skill.enabled` 存在元数据，`getEnabled` 过滤                                     | 保留客户端偏好；被禁用技能从目录隐藏；可额外映射 `disable-model-invocation`（隐藏自动调用但允许用户显式调用）                                                                       |
| 来源/信任  | 规范不管分发；客户端需考虑信任                                    | `source` 字符串（`builtin:*` / `github:*` / 空=本地）                             | 保留并规范化来源；GitHub 远端技能属于不可信指令，需提示/隔离/审计；考虑首次同步确认                                                                                                 |
| 订阅同步   | 无标准；OpenCode 用 catalog `index.json` + version                | 仅 GitHub `skills/` 目录、无删除/重命名对账、无 revision 去重                     | 解析改为真正 YAML；支持可选仓库子路径/ref；校验 frontmatter；用 revision 短路；按订阅做全量对账（删除消失技能、处理重命名、保留 enabled）；限制文件数量与单文件大小                 |
| 版本更新   | 无标准字段；`metadata.version` 为约定                             | 内置全局版本号 + 订阅 commit SHA                                                  | 内置：按技能级 hash/版本或整体版本更新并清理废弃项；订阅：记录 revision 与每技能内容 hash；本地技能：文件修改即生效或手动刷新                                                       |
| 内置技能   | 目录形态 `SKILL.md`                                               | TS 模块定义，14 个、无资源                                                        | 可保持 TS 编译期定义并导出为 `SKILL.md` 形态，或改为随包静态资源；字段补齐 `license`/`metadata` 等；修复设置页不可见问题                                                            |
| 脚本       | `scripts/` 可执行，非交互、`--help`、结构化输出                   | 无脚本执行环境；资源仅文本存储                                                    | 明确非目标或降级：扩展内无 shell/VM，`scripts/` 仅作为可读文本/下载展示；若未来支持，需通过显式授权与沙箱，不走 `eval`                                                              |
| 校验       | `skills-ref` 严格校验；客户端建议宽松加载                         | 无校验                                                                            | 同步/导入时运行内置校验器（实现 6 字段白名单 + name/description/compatibility 规则 + 目录名匹配），错误阻断、警告展示；注意与 OpenCode 宽松行为兼容                                 |

### 4.1 建议的字段映射（`Skill` 类型）

- 保留：`id`、`name`、`description`、`prompt`、`resources`、`source`、`enabled`、`createdAt`、`updatedAt`。
- 新增可选：`license?`、`compatibility?`、`metadata?: Record<string, string>`、`allowedTools?: string`、`disableModelInvocation?: boolean`、`contentHash?: string`、`sourcePath?: string`（技能目录/`SKILL.md` 来源路径，用于冲突与资源相对路径解析）、`validationWarnings?: string[]`。
- 资源存储建议：元数据或 IDB 中保存资源**清单**（路径、大小、类型、hash），内容按需加载并缓存；避免把二进制按 UTF-8 字符串解码。

## 5. 风险与待验证事项

1. **脚本执行能力缺口（事实 + 推断）**：扩展没有 shell/文件系统/容器；标准中 `scripts/` 依赖执行环境。若要支持脚本，只能借助页面上下文或后端，安全边界复杂，不建议纳入首期迁移。
2. **YAML 解析与打包体积**：当前正则解析无法处理标准 frontmatter；引入 YAML 库需评估 `check-size.sh` 的 2048KB 单包限制与 tree-shaking。
3. **目录层注入与前缀缓存**：`system-message.ts` 明确为 provider 前缀缓存保持静态前缀；把技能目录加入 system prompt 会破坏缓存，需评估放在工具描述、动态 system message 或每轮上下文中的取舍（待实现阶段验证）。
4. **资源体积与 API 限流**：GitHub 无认证 60 次/小时；当前每资源一次 `contents` API 请求，技能多/文件多时易触发限流；改用 Git Trees API 或 raw URL 批量获取可降低请求数（待验证 raw 与私有仓库 token 行为）。
5. **安全**：远端技能正文与资源会进入模型上下文，属于不可信指令；现有 `SECURITY_BOUNDARIES` 与 guardrail 需覆盖技能内容；建议同步时展示来源与变更摘要，必要时要求用户确认。
6. **校验严格度冲突**：规范文档（ASCII）、`skills-ref`（Unicode 字母）、Claude API（保留词/XML 标签）、OpenCode（不强制）不一致；建议「写入/同步严格、加载宽松」。
7. **同名冲突与优先级**：标准未规定客户端多源冲突策略；Claude Code 企业>个人>项目，OpenCode 后注册覆盖先注册；本仓库需定义内置/订阅/本地技能冲突规则。
8. **标准演进**：`allowed-tools` 仍标注实验性；MCP skills、OpenCode catalog、Claude Code 扩展字段均在演进，需避免把客户端扩展字段写死进核心模型。
9. **待验证**：`skill` 工具结果是否受上下文压缩/裁剪逻辑影响；大量技能时目录 token 预算；IndexedDB 存大资源与 `chrome.storage.local` 配额边界。

## 6. 来源

- Agent Skills 规范：https://agentskills.io/specification
- 客户端实现指南：https://agentskills.io/client-implementation/adding-skills-support
- 在技能中使用脚本：https://agentskills.io/skill-creation/using-scripts
- 官方规范仓库与 `skills-ref` 校验器：https://github.com/agentskills/agentskills （`skills-ref/src/skills_ref/validator.py`、`parser.py`、`prompt.py`）
- Claude Code Skills 文档：https://code.claude.com/docs/en/skills
- Claude 平台 Agent Skills 概览：https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview
- OpenCode Skills 文档：https://opencode.ai/docs/skills/
- Anthropic 开源技能仓库：https://github.com/anthropics/skills
- 本仓库代码：`src/shared/types/skill.ts`、`src/shared/storage/skill-store.ts`、`src/shared/storage/skill-subscription-store.ts`、`src/shared/skills/builtin-skills.ts`、`src/shared/skills/builtin/*`、`src/shared/github-skill-fetcher.ts`、`src/tools/skill-tool.ts`、`src/agent/agent-run-engine.ts`、`src/agent/system-message.ts`、`src/entrypoints/sidepanel/components/settings/SkillsSettingsSection.tsx`、`src/shared/db/schema.ts`
