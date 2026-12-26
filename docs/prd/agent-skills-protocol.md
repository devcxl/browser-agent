# 规格：Agent Skills 标准技能协议迁移

**日期:** 2026-12-27
**状态:** Confirmed（经 wayfinder 决策票 #532 盘问确认）
**关联:** 寻路地图 #528、决策票 #532、调研 #530（Agent Skills 标准）、调研 #529（浏览器内 Linux 沙箱）、规格 #533（JS 受限脚本执行修订）、ADR `2026-12-27-agent-skills-protocol.md`、ADR `2026-12-27-script-execution-decision.md`、ADR `2026-12-09-untrusted-tool-results.md`

## 1. 概述

### 1.1 问题陈述

现有技能系统是自实现协议：内置技能是 TS 对象，`SKILL.md` frontmatter 用正则逐行解析，资源一次性全量返回，模型看不到可用技能目录（没有目录层披露），GitHub 订阅只扫描固定 `skills/` 目录且不做删除/重命名对账，内置技能在设置页不可见。需要统一迁移到 Agent Skills 开放标准（`SKILL.md` + 目录资源 + 渐进式披露），让内置、GitHub 订阅与本地导入技能走同一套解析、校验、存储、激活路径。

### 1.2 目标

- 所有技能（内置、GitHub 订阅、本地导入）遵循 Agent Skills 开放标准格式：`SKILL.md` + 标准 frontmatter + 目录资源。
- 渐进式披露三层落地：目录层（启用技能的 name + description 动态注入）→ 指令层（`skill` 工具激活返回正文 + 资源清单）→ 资源层（`skill` 工具 `path` 参数按需读取）。
- 写入/同步严格校验，加载宽松；外部技能逐次确认后才生效。
- 按脚本执行决定：不集成浏览器内 Linux 沙箱；`scripts/` 默认只读，已授权技能（内置或经逐次确认）的 `.js`/`.mjs` 按《规格：JS 受限脚本执行》（`docs/prd/skill-script-execution.md`）执行，其他语言不执行。
- 设置页统一展示与管理三种来源的技能，并修复内置技能不可见的问题。

### 1.3 非目标

- 不集成浏览器内 Linux 沙箱（见调研 #529/#535/#536）；脚本执行限定为《规格：JS 受限脚本执行》的 JS 纯计算沙箱。
- 不实现 Claude Code 的扩展 frontmatter 字段与正文变量/命令注入（`$ARGUMENTS`、`!`command``、hooks 等）。
- 不实现技能市场/注册中心/HTTP catalog。
- 不做 MCP 技能。
- 本规格不包含代码实现；实现另行开票。

## 2. 已定决策摘要

| 主题          | 决定                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 内置技能      | 14 个内置技能改为随包静态 `SKILL.md` 目录资源，与外部技能走同一标准解析/加载路径                                                           |
| 技能来源      | 内置 + GitHub 订阅 + 本地导入（目录多文件上传或单个 `SKILL.md`）                                                                           |
| 目录层        | 已启用生效技能的 name + description 动态注入每轮动态上下文（静态 system 前缀之后）；无技能时省略                                           |
| 激活与资源    | `skill` 工具加可选 `path` 参数：不传返回正文 + 资源清单；传 path 返回对应文本资源内容                                                      |
| 解析与校验    | 引入轻量 YAML 解析器；严格写入（6 字段白名单 + 规则校验）、宽松加载（跳过无 description/无法解析，记录警告）                               |
| GitHub 同步   | 完整对账：支持子路径 + ref、revision 去重、上游删除/重命名、保留 enabled；Trees API + raw 拉取                                             |
| scripts/      | 默认只读；已授权技能（内置或经逐次确认）的 `scripts/*.js`/`.mjs` 按《规格：JS 受限脚本执行》执行；其他语言只读不执行并标注                     |
| 信任边界      | 外部技能（订阅/本地导入）逐次确认：同步/导入展示待确认页（可逐个查看），确认后才写入；内容变化重新确认；未确认不写入不保留草稿；内置免确认 |
| 设置页        | 统一展示内置/订阅/本地（按来源分组），均可启停；内置不可删除；展示标准字段与校验警告                                                       |
| 同名冲突      | 来源优先级解析：本地 > 订阅 > 内置；保留各来源记录，设置页显示被覆盖提示                                                                   |
| skill 工具    | name 参数 enum 限定生效且已启用技能；无可用技能时不注册工具；结果结构化包裹、重复激活去重、压缩时保留                                      |
| allowed-tools | 解析并保留，仅展示，不改变工具权限/不预批准工具                                                                                            |
| 资源限制      | 不设应用层大小/数量上限；二进制只记清单不存内容；存储失败结构化报错                                                                        |
| 旧数据迁移    | 清空重建：升级时清空 `skills` + `skillContents` 并重新注册内置技能；保留 `skillSubscriptions` 订阅记录                                     |
| 文档产出      | 新增 ADR + CONTEXT.md 新增术语                                                                                                             |

## 3. 功能需求

### F1 标准格式与数据模型

- 技能目录形态：

```
<skill-name>/
├── SKILL.md          # 必需：YAML frontmatter + Markdown 正文
├── scripts/          # 可选：JS 可按授权执行（其他语言只读）
├── references/       # 可选：按需读取的文档
└── assets/           # 可选：静态资源（二进制只记清单）
```

- Frontmatter 标准 6 字段：`name`、`description` 必需；`license`、`compatibility`、`metadata`、`allowed-tools` 可选。
- `Skill` 类型扩展（全部可选，保持旧数据兼容）：
  - `license?: string`
  - `compatibility?: string`
  - `metadata?: Record<string, string>`
  - `allowedTools?: string`
  - `sourcePath?: string`（技能目录/`SKILL.md` 相对路径，用于对账与资源相对路径解析）
  - `contentHash?: string`（正文 + 资源内容摘要，用于变更检测与重新确认判定）
  - `validationWarnings?: string[]`
  - `resourceManifest?: SkillResourceManifest[]`，其中 `SkillResourceManifest { path: string; size: number; type: 'text' | 'binary'; readable: boolean }`
- 存储：
  - `chrome.storage.local` 的 `skills` key 存元数据（含 `resourceManifest`、标准字段、`sourcePath`、`contentHash`、`validationWarnings`）；
  - IndexedDB `skillContents` 存正文与文本资源内容（`SkillResource { path, content }`）；二进制资源不存内容，仅保留清单条目（`type: 'binary'`, `readable: false`）；
  - 不改变 IndexedDB store 结构，`DB_VERSION` 不变（除非实现阶段发现必须变更，则按既有累积迁移规则升级）。
- 资源路径统一相对技能根目录（`SKILL.md` 所在目录），使用 `/` 分隔，禁止 `..` 路径穿越。

### F2 解析与校验

- 引入轻量 YAML 解析器（优先 `yaml` 或 `js-yaml`，实测构建产物单包 ≤ 2048KB；若超限则退回受限解析并记录 ADR/规格偏差）。
- `SKILL.md` 必须以 `---` frontmatter 开头，后接 Markdown 正文；正文去掉 frontmatter 后作为指令内容。
- 严格写入校验（同步/导入时）：
  - 只允许 6 个标准字段，出现额外字段报错；
  - `name`：1–64 字符、仅小写 ASCII 字母/数字/连字符、不以 `-` 开头或结尾、不含 `--`、必须与技能目录名一致、不含保留词 `anthropic`/`claude`、不含 XML 标签；
  - `description`：1–1024 字符、非空、不含 XML 标签，应说明「做什么 + 何时用」；
  - `compatibility`：若存在必须为字符串且 ≤ 500 字符；
  - `metadata`：字符串键值映射（值统一按字符串保存）；
  - `allowed-tools`：字符串（仅保存与展示，不改变权限）。
- 错误阻断写入并展示错误列表；警告（如 `scripts/` 中非 JS 脚本不执行、二进制资源仅记清单）不阻断。
- 宽松加载（读取已有数据/内部注册时）：YAML 无法解析或 `description` 缺失/为空则跳过该技能（不注册、不进入目录）；其他问题加载并记录 `validationWarnings`。
- 内置技能随包资源同样经过标准解析（可视为可信，免逐次确认）。

### F3 内置技能迁移

- 14 个内置技能改写为随包 `SKILL.md` 文件（每个技能一个目录；构建期以 `?raw` 导入或等价静态资源方式打包），保留现有 `name`、`description`、正文指令内容；补齐标准 frontmatter（`license`、`metadata` 标注内置分类/版本）；`source` 保留现有 `builtin:<category>` 约定。
- 内置技能注册器按标准解析路径加载，与外部技能共用同一模型与校验器（内置错误应在构建/测试期暴露）。
- 设置页统一展示内置技能，可启停，不可删除。
- 旧数据迁移（清空重建）：
  - 版本升级时一次性清空 `skills` 与 `skillContents`，重新注册随包内置技能（默认启用）；
  - 保留 `skillSubscriptions` 订阅记录；订阅技能在用户下次同步时重建，并走逐次确认；
  - 用版本标记保证清空重建只执行一次；不改 `DB_VERSION`。

### F4 技能来源与本地导入

- 技能来源：内置（`source: 'builtin:<category>'`）、GitHub 订阅（`source: 'github:<source>'`）、本地导入（`source: 'local'`）。
- 本地导入：
  - 入口在设置页：目录上传（`<input type="file" webkitdirectory multiple>`，取所选目录作为单个技能目录）或单文件上传（仅 `SKILL.md`，资源为空）；
  - 一次上传对应一个技能；读取 `SKILL.md` 与目录内资源（二进制只记清单），校验后进入逐次确认页；
  - 确认后写入本地技能；支持删除与重新导入（同名本地技能重新导入视为更新，需确认）。
- 同名冲突：
  - 生效优先级：本地 > 订阅 > 内置；各来源记录均保留在存储中，设置页显示被覆盖提示；
  - 目录层注入与 `skill` 工具按优先级解析出唯一生效技能。

### F5 GitHub 订阅与同步

- 订阅地址支持 `owner/repo`（兼容现有写法），扩展为 `owner/repo[/子路径][@ref]`：子路径指定技能根目录（缺省 `skills/`），ref 支持分支/tag/commit；订阅记录保存解析后的子路径与 ref。
- 拉取方式：优先使用 Git Trees API 获取目录树 + raw 内容拉取以减少 API 请求；失败时降级逐文件获取；私有仓库沿用 `GITHUB_TOKEN`（仅组件 state，不持久化）。
- 完整对账：
  - 以 `sourcePath` 作为技能对账键；上游删除的技能进入待确认页的「删除」项，确认后删除；
  - 目录重命名/移动但 `name` 相同视为重命名：更新 `sourcePath` 并保留 `enabled`，内容变化需重新确认；
  - 新增技能进入待确认页「新增」项；
  - 内容变化（`contentHash` 不同）进入待确认页「更新」项并重新确认；
  - `lastSyncedRevision` 与目标 ref 解析出的 commit SHA 相同时跳过同步并提示「已是最新」；同步成功后更新 `lastSyncedRevision`；
  - 同步更新/删除时保留 `enabled` 与用户设置，未确认项不写入。
- 部分资源读取失败记录警告，不阻断已成功读取内容的技能解析（若 `SKILL.md` 本身失败则该技能不进入待确认页并报告错误）。

### F6 逐次确认流程

- 同步/导入后生成待确认页（设置页内），每个待确认技能展示：
  - 名称、来源、变更类型（新增/更新/删除）、`SKILL.md` 正文预览、资源清单（路径/大小/类型/是否可读）、校验错误/警告、`scripts/` 授权说明（仅 `.js`/`.mjs` 可按《规格：JS 受限脚本执行》执行，其他语言不执行）。
- 用户可逐个查看预览，然后整体确认或取消：
  - 确认：写入（或删除）本次待确认项并生效；
  - 取消：本次同步/导入不生效，不写入任何项，不保留待确认草稿（下次同步/导入重新出现）；
  - 未确认/拒绝的技能不写入存储，不可被激活。
- 内容变化的更新必须重新确认；内置技能免确认。
- 删除上游已移除技能同样需要确认。

### F7 目录层与 skill 工具

- 目录层：
  - 每轮运行的动态上下文（静态 system 前缀之后，保持 provider 前缀缓存）注入已启用且生效的技能清单，每条包含 `name` + `description`（可附来源/位置）；
  - 只列 `enabled` 技能；被禁用、未确认或被覆盖的技能不出现；
  - 没有任何可用技能时省略目录与说明；
  - 设置启停变更后，下一次运行生效（`skill` 工具执行时仍读取最新启用列表）。
- `skill` 工具：
  - `name` 参数在工具 schema 中约束为当前生效且已启用技能名的 enum；
  - 无可用技能时不注册 `skill` 工具；
  - 工具描述说明可按 `path` 按需读取资源；
  - 激活（无 `path`）：返回结构化包裹的结果（带技能名与来源标签），包含去掉 frontmatter 的正文 + 资源清单（路径/大小/类型/是否可读，不预读内容）；
  - 激活（带 `path`）：返回对应文本资源内容；路径不存在、路径穿越或二进制不可读时返回结构化错误；
  - 同一 run 内重复激活同一技能去重（不重复注入正文，提示已激活）；
  - 上下文压缩时保留已激活技能内容（免裁剪）。
- 激活结果仍标注技能来源；外部技能已经逐次确认，不再强制按不可信内容包裹。

### F8 scripts/ 与资源处理

- 按脚本执行决定（ADR `2026-12-27-script-execution-decision.md`）：不集成浏览器内 Linux 沙箱；`scripts/` 默认只读，已授权技能（内置或经逐次确认）的 `.js`/`.mjs` 按《规格：JS 受限脚本执行》（`docs/prd/skill-script-execution.md`）执行。
- 其他语言脚本与未授权技能的 `scripts/` 保持只读；在待确认页、设置页与激活结果中标注哪些脚本可执行（仅 `.js`/`.mjs`）与哪些不支持；技能声明依赖非 JS 脚本执行时给出不支持提示/警告。
- 资源不设应用层大小/数量上限：
  - 文本文件存 UTF-8 内容；
  - 二进制文件（按扩展名/内容检测）只记录清单（`path`/`size`/`type: 'binary'`/`readable: false`），不存内容，读取时返回不可读错误；
  - 存储失败（如 IndexedDB 配额）返回结构化错误，不静默截断。
- `allowed-tools` 字段解析并保留，仅设置页/详情展示，不改变工具权限、不预批准工具。

### F9 设置页

- 统一展示内置、GitHub 订阅、本地导入技能（按来源分组/标签），均可启停；内置技能不可删除；本地技能可删除/重新导入。
- 展示标准字段（`license`/`compatibility`/`metadata`/`allowed-tools` 只读）、校验警告、来源、同名覆盖提示、`scripts/` 授权与 JS 执行说明（仅 `.js`/`.mjs` 可执行，其他语言只读不执行）。
- 订阅管理：输入支持子路径与 ref 的订阅地址、同步按钮、revision/已是最新提示、待确认页入口。
- 本地导入入口（目录/单文件上传）与待确认页。
- 新增 UI 文案同时更新 `public/_locales/en/messages.json` 与 `public/_locales/zh_CN/messages.json`，保持 key 集合一致。

### F10 文档与术语

- 新增 ADR：`docs/adr/2026-12-27-agent-skills-protocol.md`。
- `CONTEXT.md` 新增术语「技能目录」「技能激活」；沿用「工具路由」等既有术语。

## 4. 验收标准

1. 内置技能以随包 `SKILL.md` 目录资源存在，经标准解析加载；设置页可见、可启停、不可删除。
2. 严格写入校验：额外 frontmatter 字段、非法 `name`/`description`/`compatibility`、目录名不一致均阻断并展示错误；`description` 缺失/为空或 YAML 无法解析的技能在宽松加载时被跳过。
3. `skill` 工具 `name` 参数为生效已启用技能名 enum；无可用技能时不注册工具且目录层省略。
4. 目录层仅包含已启用生效技能，动态注入在静态 system 前缀之后，不破坏前缀缓存；禁用的技能不出现在目录中。
5. 激活（无 `path`）返回正文 + 资源清单且不预读资源内容；激活（带 `path`）返回对应文本资源内容，非法路径/二进制返回结构化错误；同一 run 重复激活去重；压缩时保留已激活技能内容。
6. `scripts/` 默认只读；已授权技能的 `.js`/`.mjs` 可按《规格：JS 受限脚本执行》执行，其他语言与未授权技能标注不执行；二进制资源只记清单不可读。
7. GitHub 订阅支持 `owner/repo[/子路径][@ref]`；revision 未变跳过同步；上游删除/重命名对账正确；更新保留 `enabled`；内容变化重新确认。
8. 同步/导入进入待确认页，可逐个查看预览；确认后写入，取消不写入且不保留草稿；未确认技能不可激活。
9. 同名冲突按 本地 > 订阅 > 内置 解析，设置页显示被覆盖提示。
10. 旧数据迁移：升级时清空 `skills` + `skillContents` 并重新注册内置技能，保留 `skillSubscriptions`；只执行一次。
11. `allowed-tools` 仅展示不改变权限。
12. 中英文 i18n key 集合一致；新增单测覆盖 YAML 解析/校验、宽松加载、对账、待确认流程、目录层注入、skill 工具 enum/path/去重、同名优先级、内置迁移、设置页展示。

## 5. 风险与未决

- 引入 YAML 解析器的包体影响需实测（单包 ≤ 2048KB）。
- 资源不设应用层限制：GitHub 限流与 IndexedDB 配额压力依赖 Trees API/raw 批量拉取与结构化错误缓解，需实测。
- 清空重建会丢弃现有用户技能启停偏好与本地技能（订阅记录保留）——已确认接受。
- 外部技能内容经用户确认后进入模型上下文，仍可能存在提示注入；靠逐次确认预览 + 来源标注缓解。
- 上下文压缩保留已激活技能需要与现有压缩实现对齐。
- 目录层注入与 provider 前缀缓存、多技能 token 预算需在实现阶段验证。
