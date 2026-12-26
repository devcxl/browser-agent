# 浏览器内 Linux 沙箱在 MV3 扩展中的可行性调研

关联：GitHub issue #529（wayfinder 研究工单）。本文为桌面调研（一手文档、源码、发布产物与本地体积实测），未修改生产代码，未在真实扩展中跑通 PoC。

> 标记约定：**[文档]** = 官方文档、源码、发布产物或规范明确写出；**[实测]** = 本次在本地对官方产物做的测量；**[推断]** = 由已确认事实推导；**[需实验]** = 需最小 PoC 才能定论。

## 1. 执行摘要

- **建议**：**现阶段不把浏览器内 Linux 沙箱集成进扩展**，也不把 Skills 的 `scripts/` 交给它执行。
- **适用前提**：维持「Chrome/Firefox 双目标 MV3 + 侧边栏（含页面内嵌 iframe 形态）+ 单包 ≤ 2048KB」三项硬约束。
- **核心依据**：
  1. **包体硬约束**：当前 Chrome/Firefox 包已 1691KB；v86 最小运行时（`libv86.js` + `v86.wasm`）压缩后仍约 460KB，合入即约 2151KB，**超 2048KB**；且任何方案都还需要 5MB–2GB 级的 guest 镜像，无法进包。[实测][文档]
  2. **CSP/跨源隔离硬约束**：CheerpX/WebVM 依赖 `SharedArrayBuffer` 与跨源隔离，Firefox 扩展页不支持（Bug 1673477 仍未解决），Chrome 下本扩展的「页面内嵌侧边栏 iframe」也拿不到跨源隔离；CheerpX 的 npm 入口还使用 `new Function` 并从 `cxrtnc.leaningtech.com` 动态加载运行时，均被 MV3 `extension_pages` CSP 禁止。[文档]
  3. **许可证硬约束**：CheerpX 是闭源商业运行时，自托管/再分发/企业使用需商业授权；JSLinux 与 container2wasm 没有可用的扩展嵌入分发形态；v86 是唯一许可证与运行模型都合适（BSD-2-Clause、无需 SAB/COOP/COEP）的候选，但受包体与镜像体积所限。[文档]
- **主要代价**：若坚持做，必须接受「运行时与镜像放在扩展包外（远端托管或用户本地提供）」并放弃开箱离线；还需处理运行时供应链与执行不可信脚本的安全边界。
- **最大风险**：把 Linux VM 当「执行不可信 Skill 脚本」的安全沙箱，仍会扩大攻击面、增加内存与 CPU 占用，且 Chrome Web Store 对沙箱页/远程代码有专门审查规则。
- **下一步**：短期不为 `scripts/` 引入浏览器内 Linux VM；若确实要执行 Skill 脚本，先单独评估更轻的执行路径（如 Pyodide/MicroPython/WASM shell 或外部执行器）。若未来仍要做 Linux 沙箱，只保留 v86 方向，并先做「外部托管运行时 + 用户提供镜像」的 PoC 与商店合规确认。

## 2. 调研任务卡

### 背景

扩展正在规划三块内容之一：评估把浏览器内 Linux 内核方案作为「可选执行沙箱」融入扩展，可能用于执行 Agent Skills 的 `scripts/` 脚本资源（Python/shell）。

### 决策问题

是否把浏览器内 Linux 沙箱作为「可选执行沙箱」集成？若集成，选哪个方案、以什么形态交付？Skills 的 `scripts/` 是否由它执行？

### 业务场景

个人/小规模用户使用浏览器扩展（WXT + React 19 + TypeScript，MV3，Chrome 与 Firefox 140+ 双目标，侧边栏 UI，同时支持 `sidepanel.html?embedded=1` 以 iframe 嵌入普通网页）。技能资源当前模型为 `SkillResource { path, content }`（`src/shared/types/skill.ts`），尚无本地脚本执行器。

### 硬性约束

1. **单包 ≤ 2048KB**（`scripts/check-size.sh`，对 `dist/*.zip` 用 `du -k` 校验）。
2. **MV3 CSP 与权限以 `wxt.config.ts` 为唯一来源**；Chrome 与 Firefox 均受 MV3 CSP 限制（`script-src` 仅允许 `'self'` / `'wasm-unsafe-eval'`，不允许远程脚本与 `'unsafe-eval'`）。
3. **双浏览器目标**：Chrome 与 Firefox 140+ 都需可用。
4. **离线可用**：扩展核心能力不应依赖第三方 CDN 在线加载。
5. **能执行 Python/shell 脚本**（Skills `scripts/` 场景）。
6. **许可证允许开源/个人长期维护与分发**。

### 优先级

稳定性/安全边界 > 包体与资源占用 > 离线可用 > 功能完整度 > 性能 > 接入与维护成本。

### 成功标准

- 不改动既有 2048KB 硬约束，或有明确豁免决策。
- 在 Chrome/Firefox 扩展上下文（含内嵌 iframe 形态）可启动并运行一段 Python 或 shell 脚本。
- 许可证清晰，离线可启动，无远程代码执行违规。
- 给出可量化的内存/启动时间基线。

### 非目标

- 不实现具体沙箱集成代码。
- 不评估远程服务器/本地原生进程执行器（仅作基线对照）。
- 不评估 WebContainers/BrowserPod 等非 Linux 内核方案（仅列为后续可选方向）。

## 3. 假设与未知项

| 编号 | 内容                                                                    | 状态                   | 对结论的影响                         | 验证方式                |
| ---- | ----------------------------------------------------------------------- | ---------------------- | ------------------------------------ | ----------------------- |
| A-01 | 包体 2048KB 约束在引入沙箱时不会被放宽                                  | UNVERIFIED             | 若放宽，v86 可进包（但仍需镜像外置） | 与维护者确认            |
| A-02 | Skills `scripts/` 需要执行任意 Python/shell，而非仅少量纯 JS 逻辑       | UNVERIFIED             | 若只是简单脚本，无需 Linux VM        | 产品需求确认            |
| A-03 | Chrome Web Store 对「沙箱页加载外部 VM 运行时」的审查口径按公开政策执行 | UNVERIFIED             | 影响外部托管方案可行性               | 提交前预审/官方文档核对 |
| A-04 | Firefox AMO 对沙箱页远程代码同样禁止                                    | UNVERIFIED（倾向禁止） | 外部托管方案在 Firefox 不可行        | AMO 政策核对与提交测试  |

## 4. 候选方案与初筛

| 方案                           | 定位/原理                                                                                                                           | 硬性约束判定                                                                                                                                            | 初筛结果                             | 原因                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------- |
| **v86**（copy/v86）            | 全系统 x86 PC 模拟器（Pentium 4 级、32 位，无 64 位扩展），运行时把 x86 编译为 Wasm；可跑真实 Linux 内核；9p 虚拟文件系统按需取文件 | 包体不满足（运行时 460KB 压缩 + 镜像）；无需 SAB/COOP/COEP，CSP 仅需 `wasm-unsafe-eval`；BSD-2-Clause；支持 Python/shell（需含解释器的镜像）            | **保留（唯一候选，但只能包外交付）** | 开源、双浏览器扩展页可运行、可离线自托管；受包体与镜像体积限制 |
| **WebVM / CheerpX**            | WebVM 是 CheerpX 之上的 Debian 演示环境；CheerpX 是闭源 x86→Wasm JIT + Linux syscall 模拟（不跑完整内核），需 SAB + 跨源隔离        | 许可证不满足（商业授权）；CSP 不满足（npm 入口用 `new Function` + 远程 CDN）；Firefox 扩展页无跨源隔离；内嵌 iframe 无跨源隔离；镜像 600MB–2GB          | **淘汰**                             | 多项硬约束同时不满足                                           |
| **JSLinux**（Fabrice Bellard） | 基于 TinyEMU（C→Emscripten/Wasm），x86/x86_64/RISC-V 全系统模拟；Web 前端 + 远端 9p 文件系统（vfsync）                              | 无 npm/扩展分发形态、无扩展嵌入文档；镜像/内核托管在 bellard.org 与 vfsync.org；单维护者                                                                | **淘汰（作为独立产品形态不匹配）**   | 难以离线打包进扩展；无嵌入 API 与许可/分发说明                 |
| **container2wasm**             | 把容器镜像转换为单个 `.wasm`（内置 Bochs/TinyEMU/QEMU 模拟器 + Linux 内核 + runc），可在 WASI 运行时或浏览器运行                    | 产物 78–300MB（demo：Python 146MB、Debian 200MB、Vim 130MB），远超包体；README 自述 experimental；QEMU 浏览器模式需线程/SAB；产物含 GPL/LGPL 第三方组件 | **淘汰**                             | 体积、实验性、许可与线程要求均不满足                           |
| **基线：不引入 Linux VM**      | 不提供浏览器内 Linux 执行；Skills `scripts/` 暂不执行或改用更轻的 WASM 解释器/外部执行器                                            | 满足全部硬约束                                                                                                                                          | **保留（当前推荐）**                 | 无新增包体、CSP、许可证与离线风险                              |

## 5. 证据矩阵

| 编号  | 结论                                                                                                                                                                                                                                                                 | 状态                                | 证据内容                                                                                             | 来源                                                                                                                                                                                                   | 版本/日期               | 等级 | 置信度 | 备注                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ---- | ------ | --------------------------------------------------------------- |
| E-001 | 当前扩展包 Chrome 1,731,225 字节、Firefox 1,731,290 字节，距 2048KB 上限余量约 357KB                                                                                                                                                                                 | CONFIRMED                           | 本地 `dist/*.zip` 大小；`scripts/check-size.sh` `MAX_SIZE_KB=2048`                                   | 仓库文件                                                                                                                                                                                               | 2026-12-20 构建产物     | A    | 高     | 2026-12-27 实测                                                 |
| E-002 | v86 最新发布产物：`libv86.js` 359,293B、`v86.wasm` 1,963,535B、`v86-fallback.wasm` 1,996,397B、`v86-debug.wasm` 12,613,091B                                                                                                                                          | CONFIRMED                           | GitHub Release `latest`（2026-12-26）资产大小                                                        | https://github.com/copy/v86/releases                                                                                                                                                                   | 2026-12-26              | A    | 高     | 版本随 latest 滚动                                              |
| E-003 | v86 最小运行时（`libv86.js`+`v86.wasm`）deflate 压缩后 470,812B（约 460KiB）；含 fallback 为 855,696B（约 836KiB）；与当前包相加约 2151KiB，超过 2048KiB                                                                                                             | CONFIRMED                           | 本地下载官方产物后 zip(deflate, level 9) 测量                                                        | 本次实测                                                                                                                                                                                               | 2026-12-27              | A    | 高     | 未计 BIOS 与 guest 镜像                                         |
| E-004 | v86 许可证 BSD-2-Clause，仓库活跃（最近 push 2026-12-26）                                                                                                                                                                                                            | CONFIRMED                           | GitHub API 仓库元数据                                                                                | https://github.com/copy/v86                                                                                                                                                                            | 2026-12-26              | A    | 高     | —                                                               |
| E-005 | v86 不支持 64 位内核；Linux 支持到 32 位（Alpine/Buildroot/Arch Linux 32 等）；运行时代码中未见 `eval`/`new Function`，仅 `WebAssembly.instantiate/Module`                                                                                                           | CONFIRMED                           | README「Compatibility」；本地对 `libv86.js` 关键词检索                                               | https://github.com/copy/v86                                                                                                                                                                            | 2026-12-26              | A    | 高     | 仅静态检索，仍需 CSP 下实跑                                     |
| E-006 | v86 支持 9p 文件系统（HTTP 按需加载 JSON/文件、函数 handler、WebSocket proxy）与串口编程接口、状态保存                                                                                                                                                               | CONFIRMED                           | `docs/filesystem.md`、`v86.d.ts`（`serial0_send`、`save_state`、`wasm_fn`、`memory_size` 默认 64MB） | https://github.com/copy/v86/blob/master/docs/filesystem.md                                                                                                                                             | 2026-12-26              | A    | 高     | 适合扩展侧驱动命令与传文件                                      |
| E-007 | v86 可在无 COOP/COEP、`crossOriginIsolated=false`、无 `SharedArrayBuffer` 的页面运行；示例页 7 个静态文件约 25MB，Alpine 3.23 i386 内核与 rootfs 30–60MB 通过 9p 懒加载；实测浏览器内到 hello 退出约 75.9s                                                           | CONFIRMED（第三方独立实验，非官方） | SHarness「Linux in the browser」实测记录（v86 0.5.472，Chromium 153 headless）                       | https://sharness.ai/code/browser/index.html                                                                                                                                                            | 2026-10-25              | C    | 中     | 非项目自身环境；仅作数量级参考                                  |
| E-008 | CheerpX 需 `SharedArrayBuffer`，因此要求跨源隔离（COEP `require-corp` + COOP `same-origin`）                                                                                                                                                                         | CONFIRMED                           | CheerpX 官方文档 Quickstart / FAQ                                                                    | https://cheerpx.io/docs/getting-started 、https://cheerpx.io/docs/faq                                                                                                                                  | 2026                    | A    | 高     | 无 COI 时启动抛 DataCloneError                                  |
| E-009 | Firefox 扩展页不支持跨源隔离与 `SharedArrayBuffer` 线程共享；Bug 1673477 仍为 open，扩展页 `crossOriginIsolated === false`                                                                                                                                           | CONFIRMED                           | Bugzilla 1673477（含 2026 年使用 CheerpX 的扩展 peerd 报告）                                         | https://bugzilla.mozilla.org/show_bug.cgi?id=1673477                                                                                                                                                   | 更新至 2026             | A    | 高     | 维护者 Rob Wu 确认需进程级隔离，短期无解                        |
| E-010 | Chrome 跨源隔离的扩展页中，作为 web-accessible 资源嵌入普通网页的 iframe 不是跨源隔离上下文（Chromium 有专门测试断言 `EXPECT_FALSE(IsCrossOriginIsolated(extension_iframe))`）                                                                                       | CONFIRMED                           | Chrome 文档 Caution；Chromium `cross_origin_isolation_browsertest.cc`                                | https://developer.chrome.com/docs/extensions/develop/concepts/cross-origin-isolation                                                                                                                   | 文档 2021/测试长期存在  | A    | 高     | 直接命中本扩展 `sidepanel.html?embedded=1` 形态                 |
| E-011 | Chrome 扩展沙箱页（manifest `sandbox`）不获得跨源隔离，`SharedArrayBuffer` 不可用                                                                                                                                                                                    | CONFIRMED（社区验证与官方设计一致） | StackOverflow 69395161（Chrome 103 MV3 验证）；Chrome 文档说明 sandbox 页无扩展 API                  | https://stackoverflow.com/questions/69395161/                                                                                                                                                          | 2021 提问，后续回答     | B    | 中高   | 与 E-008/E-010 共同封死 CheerpX 路径                            |
| E-012 | `@leaningtech/cheerpx` npm 包入口 `index.js` 使用 `new Function("x", "return import(x)")` 并从 `https://cxrtnc.leaningtech.com/1.5.4/cx.esm.js` 动态加载运行时；包内不含运行时代码（仅 26KB 加载器）                                                                 | CONFIRMED                           | 本地下载 npm tarball 检查 `package/index.js`                                                         | https://registry.npmjs.org/@leaningtech/cheerpx                                                                                                                                                        | 1.5.4（2026）           | A    | 高     | `new Function` 与远程脚本均被 MV3 `extension_pages` CSP 禁止    |
| E-013 | MV3 扩展页 CSP 最低允许 `script-src 'self' 'wasm-unsafe-eval'`，禁止远程脚本与 `'unsafe-eval'`；Firefox 同样仅允许 `'self'`/`'wasm-unsafe-eval'`；两者均需显式声明 `wasm-unsafe-eval` 才能用 Wasm                                                                    | CONFIRMED                           | Chrome CSP 文档；MDN WebExtensions `content_security_policy`；Firefox 迁移指南                       | https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy 、https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy | 2024/2026 更新          | A    | 高     | 本仓库 `wxt.config.ts` 当前未声明 CSP，默认禁用 Wasm            |
| E-014 | Chrome Web Store MV3 政策要求扩展逻辑自包含，禁止远程脚本/远程代码解释执行；隔离于扩展 API 的 iframe 与 sandbox 页对远程代码有豁免，但仍需符合用户数据政策                                                                                                           | CONFIRMED                           | Chrome Web Store MV3 requirements                                                                    | https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements                                                                                                                           | 2026 访问               | A    | 高     | 外部托管 v86 只能放 sandbox 页/隔离 iframe，且 Firefox 政策更严 |
| E-015 | CheerpX 采用 Community License：个人/一人公司/FOSS/技术评估免费，但仅允许从 `cxrtnc.leaningtech.com` 加载；自托管、再分发、OEM 及企业使用需商业授权                                                                                                                  | CONFIRMED                           | CheerpX Licensing 文档                                                                               | https://cheerpx.io/docs/licensing                                                                                                                                                                      | 2026                    | A    | 高     | 与 2048KB 约束和离线要求直接冲突                                |
| E-016 | WebVM 仓库 Apache-2.0，但引擎为 CheerpX；当前默认配置指向远端 `wss://disks.webvm.io/debian_bookworm_10122026.ext2`（cloud 模式）；镜像 debian_mini 约 629MB、debian_large 约 2.0GB；工作流默认 600M、上限 950M                                                       | CONFIRMED                           | WebVM README、`config_public_terminal.js`、Mini.WebVM 博客、SourceForge 镜像、DeepWiki 摘要          | https://github.com/leaningtech/webvm 、https://labs.leaningtech.com/blog/mini-webvm-your-linux-box-from-dockerfile-via-wasm                                                                            | 2026-12-22 / 2023-05-22 | A/B  | 高     | 镜像体积远超包体                                                |
| E-017 | JSLinux 基于 TinyEMU（MIT），Web 前端 `jslinux.js` 带 MIT 许可头；配置使用远端 9p 根文件系统（`https://vfsync.org/u/os/alpine-x86_64`），x86_64 内核 `kernel-x86_64-new.bin` 约 21.2MB；无 npm 包与扩展嵌入文档；新闻显示 2026 年仍在更新（支持 x86_64/AVX-512/APX） | CONFIRMED                           | bellard.org/jslinux 页面、`alpine-x86_64.cfg`、`jslinux.js`、`news.html`、内核 HEAD                  | https://www.bellard.org/jslinux/                                                                                                                                                                       | 2026-03-09 新闻         | A    | 高     | Fedora RISC-V 镜像标注 4.2GiB 程序；Alpine 含 gcc/Python/Node   |
| E-018 | container2wasm 为 Apache-2.0 但自述 experimental；生成产物含 Bochs(LGPL-2.1)/TinyEMU(MIT)/GRUB(GPL-3)/Linux(GPL-2)/QEMU 等第三方；浏览器 demo 产物体积：Python 146MB、Vim 130MB、Debian 200MB；`c2w-net-proxy.wasm` 21.6MB                                           | CONFIRMED                           | README 及 license 段、demo 页、GitHub Release 资产                                                   | https://github.com/container2wasm/container2wasm 、https://ktock.github.io/container2wasm-demo/                                                                                                        | v0.8.5（2026-11-04）    | A    | 高     | 浏览器 WASI 路径产物即镜像体积                                  |
| E-019 | 性能：CheerpX 官方称平均 5–10× 慢于原生（优化好的 2–3×）；TabBench（Leaning Tech 维护，存在利益相关）测得 CheerpX CLI 约 3.6–8.9×、Node 32–58×；社区对比认为 v86 多数场景慢于 CheerpX                                                                                | CONFIRMED（基准数字）/ 倾向性       | CheerpX 1.0 博客、TabBench、HN 维护者回复                                                            | https://labs.leaningtech.com/blog/cx-10 、https://github.com/leaningtech/tabbench                                                                                                                      | 2024-12-04 / 2026-12-03 | B/C  | 中     | v86 无同口径官方基准；仅有 E-007 启动耗时参考                   |
| E-020 | 本仓库当前无 Linux 沙箱、无脚本执行器；`SkillResource` 仅 `{path, content}`；`wxt.config.ts` 未声明 `content_security_policy`、`cross_origin_*`，无 `unlimitedStorage` 权限                                                                                          | CONFIRMED                           | 仓库源码                                                                                             | `src/shared/types/skill.ts`、`wxt.config.ts`                                                                                                                                                           | 2026-12-27              | A    | 高     | 引入任何 VM 都需改 CSP/权限与资源模型                           |

## 6. 关键维度分析

### 6.1 原理、产物大小与 2048KB 约束

| 方案           | 运行时代码                                              | 运行时代码压缩体积                     | Guest 镜像/数据                                                                            | 能否进 2048KB 包               |
| -------------- | ------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------ |
| v86            | `libv86.js` + `v86.wasm`（可选 fallback/debug）         | 约 460KB（含 fallback 约 836KB）[实测] | BIOS + 内核 + rootfs：最小 ISO 5.7MB；Alpine 约 30–60MB（9p 懒加载）；可自建更小 Buildroot | **运行时已超余量；镜像必外置** |
| WebVM/CheerpX  | 闭源运行时由 CDN 加载，包内只有加载器（npm 包 26KB）    | 运行时体积未知（CDN 分发）[需实验]     | Debian ext2：600MB（mini）–2GB（large），远端按块流式加载                                  | **否**（且禁止自托管）         |
| JSLinux        | `jslinux.js`（约 20KB）+ term.js + 动态加载的 wasm/内核 | 前端很小；内核约 21MB [文档/实测 HEAD] | 远端 vfsync 9p 根文件系统（Alpine 含大量包；Fedora 标注 4.2GiB）                           | **否**                         |
| container2wasm | 单文件 `.wasm` 内嵌模拟器 + 内核 + 容器                 | 产物即全部：130–300MB（demo）          | 已包含在 `.wasm` 中                                                                        | **否**                         |

**结论**：

- 即使忽略镜像，v86 最小运行时压缩后约 460KB，当前余量约 357KB，**合入即超限**（E-001/E-003）。
- 任何能跑 Python/shell 的 guest 镜像都在数十 MB 到 GB 级，**不可能进扩展包**。因此所谓「集成」只能有两种形态：
  1. **外部托管**：从远端拉取运行时与镜像（破坏离线；扩展页 CSP 禁止远程脚本；只能放隔离 sandbox 页/iframe，并受商店政策与 Firefox AMO 约束）[推断]。
  2. **用户本地提供**：用户通过文件选择/拖拽提供镜像（以及可能的运行时 wasm）。镜像作为数据可行；运行时作为用户提供的可执行 Wasm 是否被商店接受，属 **[需实验]/UNVERIFIED**。
- 结论：**包体约束下不存在「开箱即用、离线、进包」的 Linux 沙箱方案。**

### 6.2 MV3 CSP / 权限 / 跨源隔离

- **MV3 CSP（双浏览器）**：`extension_pages` 的 `script-src` 仅允许 `'self'` 与 `'wasm-unsafe-eval'`；远程脚本与 `'unsafe-eval'` 均被禁止；MV3 默认不含 `wasm-unsafe-eval`，需在 `wxt.config.ts` 显式声明 `content_security_policy.extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"`（Firefox 140+ 与 Chrome 103+ 均支持）。[文档 E-013]
- **v86**：只依赖 `WebAssembly.Module/instantiate`（静态检索无 `eval`/`new Function`），可在普通扩展页运行；不需要 `SharedArrayBuffer`，因此不需要 COOP/COEP（E-007 独立实测 `crossOriginIsolated=false` 下可跑）。BIOS/内核/镜像可通过扩展内资源或用户文件以 ArrayBuffer 传入（`wasm_fn`/`bios`/`filesystem` 配置见 `v86.d.ts`）。[文档][推断]
- **CheerpX/WebVM**：
  - 需要 `SharedArrayBuffer` → 需要跨源隔离（E-008）。
  - Firefox 扩展页无跨源隔离（E-009）→ **Firefox 全路径不可行**。
  - Chrome 中本扩展的 `sidepanel.html?embedded=1` 是 web-accessible iframe，嵌入普通网页时不是跨源隔离上下文（E-010，Chromium 测试断言）→ **主 UI 形态不可行**；仅独立侧边栏/扩展标签页可能 COI。
  - 即便独立页面，CheerpX npm 入口用 `new Function` + 远程 CDN（E-012），违反 `extension_pages` CSP；放进 sandbox 页则无跨源隔离/SAB（E-011），且无扩展 API。
  - 自托管需商业授权（E-015）。
  - 因此 CheerpX/WebVM 在本项目是**多重硬约束不满足**，不是「加个权限就行」。
- **JSLinux**：无 npm/扩展打包与 CSP 说明；其前端从 bellard.org 动态加载资源并依赖远端 vfsync 文件系统，需要改造成本与额外分发评估；无现成 MV3 先例。[文档/推断]
- **container2wasm**：WASI-on-browser 路径用 `browser_wasi_shim`，理论可单线程运行，但产物 130–300MB；`--to-js` 的 QEMU 路径需 pthreads + `SharedArrayBuffer` + COOP/COEP（浏览器兼容与 Firefox 问题同 CheerpX）。[文档/推断]
- **权限**：这些方案本身不强制新增 `chrome.*` 权限；v86 若用扩展内资源无需新权限，但需 `wasm-unsafe-eval` CSP；若把镜像缓存进 IndexedDB 并期望大容量，可能需要 `unlimitedStorage`（当前未声明）。[推断]

### 6.3 离线可用性

- **v86**：运行时可随扩展或随用户提供的本地文件；镜像可由用户本地提供或自行托管在同源可访问位置；无需网络即可启动与执行。**可离线，但依赖外部/用户镜像。**
- **CheerpX/WebVM**：Community License 只允许从 `cxrtnc.leaningtech.com` 加载运行时，WebVM 默认镜像在远端 WebSocket 服务；离线与自托管均不满足。
- **JSLinux**：配置指向 vfsync 远端 9p 文件系统，内核在 bellard.org；离线需自行改配置并镜像整套 rootfs。
- **container2wasm**：产物是自包含 `.wasm`，离线可行，但需把百 MB 级文件放在扩展外，且浏览器运行需额外 JS 运行时。

### 6.4 能否运行 Python/shell

| 方案           | shell                                          | Python                                                                     | 说明                                                                  |
| -------------- | ---------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| v86            | 可（真实 Linux 内核 + BusyBox/Bash，串口交互） | 可（需镜像含 Python，如 Alpine `python3` 包；示例实测 Python 3.12 可运行） | 需自备/构建镜像；启动与执行明显慢于原生（E-007：到 hello 退出约 76s） |
| WebVM/CheerpX  | 可（Debian bash）                              | 可（Debian 镜像含 python）                                                 | 功能最完整，但约束不满足                                              |
| JSLinux        | 可（Alpine/Buildroot 终端）                    | 可（Alpine 含 Python 2.7/3.8 等）                                          | 依赖远端镜像                                                          |
| container2wasm | 可（容器 entrypoint/`sh`）                     | 可（`python:3.11-alpine` demo）                                            | 产物巨大、实验性                                                      |

### 6.5 性能与内存开销

- **v86**：默认 guest 内存 64MB + VGA 8MB（`v86.d.ts`），另加 JIT 生成的 Wasm 模块与 JS 堆开销；32 位 x86 全系统模拟，CPU 密集型 Python/shell 明显慢于原生。第三方实测浏览器内 Alpine 启动到简单命令退出约 75.9s（Chromium headless，含启动与 Python 脚本）[C 级，E-007]。JSLinux 技术说明给出 2017 年桌面 Firefox 约 100 MIPS 量级参考。[文档]
- **CheerpX**：官方称平均 5–10× 慢于原生（优化好的 2–3×）；TabBench（利益相关方维护）测得 CLI 3.6–8.9×、Node 32–58×。[B/C 级]
- **container2wasm**：Wasm 产物 78–300MB 需加载进内存/编译，启动与内存开销大（未实测具体峰值）。[推断]
- **内存峰值均未在扩展侧实测**，属待验证项；但可以确定「执行 Python/shell 脚本」在浏览器内 Linux VM 中是秒级到十秒级延迟，不适合交互式工具循环。

### 6.6 许可证与维护状态

| 方案           | 许可证                                               | 维护状态                        | 风险                                                        |
| -------------- | ---------------------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| v86            | BSD-2-Clause                                         | 活跃，2026-12-26 仍有提交与发布 | 低；但 API 版本随 latest 滚动，需锁版本                     |
| WebVM          | 仓库 Apache-2.0；引擎 CheerpX 闭源商业许可           | 活跃（2026-12-22）              | 高：自托管/商用/再分发需商业授权；供应商锁定                |
| JSLinux        | 前端 MIT（TinyEMU MIT）；镜像/分发无明确打包授权说明 | 单维护者，2026 年仍更新         | 中高：无嵌入生态、单点维护、镜像托管依赖 bellard.org/vfsync |
| container2wasm | 项目 Apache-2.0；产物含 GPL/LGPL 等第三方            | 活跃但自述 experimental         | 中高：合规审查复杂、实验性                                  |

### 6.7 安全边界

- 浏览器内 Linux VM 提供的是「浏览器进程内的软件隔离」，不等于系统级安全沙箱；它扩大了扩展的攻击面（Wasm JIT、模拟器漏洞、镜像供应链）。
- 若在 sandbox 页或外部 iframe 运行，Chrome Web Store 允许远程代码豁免，但必须可判定扩展完整功能并符合用户数据政策；Firefox AMO 长期政策禁止远程代码执行，实际可用性存疑。
- 若把用户提供的镜像/脚本直接喂给 VM，仍需限制其网络访问与对宿主扩展消息通道的权限（postMessage 边界、最小权限、结果脱敏），与仓库现有 `resultSensitivity` / guardrail 体系对齐。[推断]

### 6.8 迁移与退出成本

- v86：自托管运行时+镜像，API 相对简单；退出只需移除功能与 CSP 声明，锁定风险低。
- CheerpX：若依赖其 CDN 与商业授权，退出需替换引擎与镜像格式，锁定与成本最高。
- container2wasm：镜像构建产物与工具链绑定，替换成本中等但产物合规审查成本高。

## 7. PoC / Benchmark

本次未执行真实扩展内 PoC（桌面调研）。已执行的实测仅限本地产物体积测量（E-001、E-003）。若未来决定推进 v86 方向，最小 PoC 计划：

- **目标**：验证 v86 在 Chrome/Firefox MV3 扩展页（含 `sidepanel.html?embedded=1` iframe 形态）下，以 `wasm-unsafe-eval` CSP 启动，并运行一个用户本地提供的 Alpine 镜像中的 `sh -c 'python3 -c ...'`。
- **通过标准**：双浏览器均可启动；无 CSP/权限报错；记录冷启动时间、内存峰值、扩展包体积（仍 ≤2048KB，运行时/镜像外置）。
- **失败即否决**：任一端 CSP 拦截、无法在 iframe 形态运行、或商店审核不接受外部运行时。

## 8. 对比评分（初筛后仅保留项）

| 维度         | 权重 | v86（包外交付） | 依据                                                         | 不引入 Linux VM（基线） | 依据                                  |
| ------------ | ---: | --------------: | ------------------------------------------------------------ | ----------------------: | ------------------------------------- |
| 功能匹配     |  25% |               6 | 可跑真实 Linux + Python/shell，但镜像需外置且慢              |                       3 | 不提供 Linux 脚本执行；需另找轻量方案 |
| 稳定性与恢复 |  20% |               6 | 项目活跃、可用状态快照；但模拟器与镜像运维自担               |                       9 | 无新增运行时故障面                    |
| 性能与扩展   |  15% |               4 | 全系统模拟慢，启动数十秒量级                                 |                       9 | 无额外开销                            |
| 运维复杂度   |  15% |               4 | 需自建/分发镜像、处理 CSP 与商店合规                         |                       9 | 无                                    |
| 安全与合规   |  15% |               5 | BSD-2 许可友好；但执行不可信脚本的攻击面与远程代码政策需处理 |                       8 | 保持现有安全模型                      |
| 成本与退出   |  10% |               6 | 运行时开源、退出容易；开发与镜像维护成本中等                 |                       9 | 零新增成本                            |
| **加权**     | 100% |         **5.3** | —                                                            |                 **7.7** | —                                     |

评分仅用于辅助说明；决定性因素仍是包体、CSP/COI 与许可证硬约束（CheerpX/JSLinux/container2wasm 已先行淘汰，不参与评分）。

## 9. 风险清单

| 风险                                             | 概率                    | 影响 | 不确定性 | 优先级 | 缓解措施                                       | 触发条件                       |
| ------------------------------------------------ | ----------------------- | ---- | -------- | ------ | ---------------------------------------------- | ------------------------------ |
| 包体超 2048KB 被 CI/商店拒绝                     | 高                      | 高   | 低       | 高     | 不把运行时/镜像放进包；若必须，先改体积预算    | 尝试打包 v86 或镜像            |
| Chrome/Firefox CSP 或 COI 导致启动失败           | 高（CheerpX）/中（v86） | 高   | 低       | 高     | 选型避开 SAB/远程代码；PoC 双端验证            | 集成 CheerpX 或外部 CDN 运行时 |
| 许可证/商店政策否决                              | 高（CheerpX/外部托管）  | 高   | 中       | 高     | 仅用 BSD/MIT/Apache 且自包含；提前核对政策     | 上架审核或商业分发             |
| 性能/内存不可接受（启动数十秒、脚本慢）          | 中高                    | 中   | 中       | 中     | 仅作可选功能、后台懒启动；设资源上限           | 用户实际跑 Python/shell        |
| 镜像供应链与不可信脚本安全                       | 中                      | 高   | 中       | 中     | 镜像校验、默认禁网、最小消息通道、敏感结果过滤 | 执行外部 Skill `scripts/`      |
| 上游项目维护变化（JSLinux 单维护者、c2w 实验性） | 中                      | 中   | 中       | 低     | 优先 v86；锁定版本                             | 长期依赖                       |

## 10. TCO（定性）

| 成本项        | 估算                                                  | 说明                                |
| ------------- | ----------------------------------------------------- | ----------------------------------- |
| 软件与支持    | 0（v86）或商业授权费（CheerpX）                       | CheerpX 自托管/商用需付费，直接排除 |
| 基础设施      | 0（离线/用户本地）或对象存储/CDN（外部镜像托管）      | 外部托管破坏离线，且需长期带宽/存储 |
| 开发接入      | 中高：CSP 调整、镜像构建、串口/9p 桥接、UI 与权限模型 | 约数人周量级（未细化）              |
| 运维          | 中：镜像版本、体积控制、兼容性回归                    | 需持续跟踪 v86 latest 与浏览器 CSP  |
| 迁移与退出    | 低（v86）                                             | 移除功能与 CSP 即可                 |
| 培训/用户成本 | 中：用户需自备镜像、等待启动                          | 显著影响体验                        |

## 11. 推荐结论

### 推荐方案

**暂不集成浏览器内 Linux 沙箱；Skills 的 `scripts/` 不应由浏览器内 Linux VM 执行。** 保持现有扩展包与安全模型。若未来必须提供脚本执行能力，优先单独评估更轻的 WASM 执行路径或外部执行器，而不是在扩展内塞 Linux 虚拟机。

### 核心理由

1. 2048KB 包体约束下，v86 运行时已超余量，任何 Python/shell 镜像都在数十 MB 以上，只能外置，直接破坏离线与自包含。
2. CheerpX/WebVM 在许可证、CSP、跨源隔离（Firefox 扩展页与本项目内嵌侧边栏 iframe）三方面同时不满足硬约束。
3. JSLinux 无扩展分发/嵌入形态且依赖远端镜像；container2wasm 产物 130–300MB、实验性、含多类 GPL/LGPL 组件。
4. v86 是唯一可行候选，但在当前约束下只适合「可选、包外、用户自备镜像」的形态，投入产出比低，且性能/体验不佳。

### 不选择其他方案的原因

- **CheerpX/WebVM**：商业授权 + `new Function`/远程 CDN + SAB/COI 不可用，决定性淘汰。
- **JSLinux**：无打包/嵌入生态、镜像托管不可控，不满足离线与包体。
- **container2wasm**：产物体积与实验性/许可复杂度不满足。

### 已知风险与缓解措施

- 若产品仍需要脚本执行：不要把 `scripts/` 直接交给未隔离的 eval；先定义脚本能力边界（语言子集、超时、网络、文件访问），再选轻量运行时。
- 若坚持做 Linux VM：只保留 v86 方向，运行时/镜像外置，先做双浏览器 CSP/iframe PoC 与商店合规确认；锁定 v86 版本并校验镜像哈希。

### 适用边界

本结论适用于当前仓库形态（Chrome/Firefox MV3、侧边栏+内嵌 iframe、单包 ≤2048KB、个人/小规模维护）。若约束变化（放宽包体、仅 Chrome、接受商业授权、或改为外部原生执行器），需重新评估。

### 重新评估条件

- 包体上限放宽到可容纳 v86 运行时（约 +500KB 以上）。
- 产品明确接受「非离线、外部托管运行时/镜像」且仅 Chrome。
- 出现新的轻量开源 Linux-in-browser 引擎（运行时 + 最小 Python 镜像可压进数 MB 级）。
- Chrome/Firefox 扩展页跨源隔离或沙箱页 SAB 支持发生实质变化。
- Skills `scripts/` 需求明确只需极小脚本子集，可用非 Linux 方案满足。

## 12. 待验证事项

| 项目                                                                        | 优先级 | 负责人   | 验证方式                               | 完成标准                             |
| --------------------------------------------------------------------------- | ------ | -------- | -------------------------------------- | ------------------------------------ |
| v86 在 Chrome/Firefox MV3 扩展页 + 内嵌 iframe 下以 `wasm-unsafe-eval` 启动 | 中     | 后续 PoC | 最小扩展 PoC，用户本地提供 Alpine 镜像 | 双端启动并执行一条 Python/shell 命令 |
| 外部托管运行时在 Chrome 商店/Firefox AMO 的合规口径                         | 中     | 后续评估 | 核对政策并预审                         | 明确是否允许及所需 sandbox 形态      |
| v86 运行 Python/shell 的内存峰值与冷启动时间                                | 中     | 后续 PoC | Chrome/Firefox 性能面板采样            | 得到可对比基线                       |
| 更轻的脚本执行替代方案（Pyodide/MicroPython/WASM shell 等）                 | 高     | 另行调研 | 单独技术评估                           | 给出不引入 Linux VM 的脚本执行建议   |
| Skills `scripts/` 真实需求范围                                              | 高     | 产品确认 | 需求梳理                               | 明确语言、依赖、网络与时长           |

## 13. ADR

本次结论为「暂不集成」，尚未形成需要长期记录的架构变更；若后续决定引入 v86 或替代执行器，再新增 `docs/adr/` 记录。

## 14. 证据来源

| 编号 | 来源                                                                                                                                                             | 版本/日期               | 用途                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------- |
| S-01 | https://github.com/copy/v86 （README、releases、docs/filesystem.md、v86.d.ts）                                                                                   | latest，2026-12-26      | v86 原理、产物、能力、许可证           |
| S-02 | https://www.npmjs.com/package/v86                                                                                                                                | 0.5.524                 | 官方 npm 包信息                        |
| S-03 | 本地实测 `dist/browser-agent-extension-0.5.0-{chrome,firefox}.zip` 与 v86 release 资产 zip 压缩                                                                  | 2026-12-27              | 包体余量与 v86 压缩体积                |
| S-04 | https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy                                                                          | 2024-02-13              | MV3 CSP 最低策略与 `wasm-unsafe-eval`  |
| S-05 | https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy                                                     | 2026-08-06              | Firefox MV3 CSP 限制                   |
| S-06 | https://developer.chrome.com/docs/extensions/develop/concepts/cross-origin-isolation                                                                             | 2021-08-03              | 扩展 COI 与 web-accessible iframe 例外 |
| S-07 | Chromium `cross_origin_isolation_browsertest.cc`                                                                                                                 | 长期存在                | 断言 web-accessible iframe 非跨源隔离  |
| S-08 | https://bugzilla.mozilla.org/show_bug.cgi?id=1673477                                                                                                             | 更新至 2026             | Firefox 扩展页无 SAB/COI               |
| S-09 | https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements                                                                                     | 2026 访问               | 远程代码政策与 sandbox 豁免            |
| S-10 | https://cheerpx.io/docs/getting-started 、https://cheerpx.io/docs/faq 、https://cheerpx.io/docs/licensing                                                        | 2026                    | CheerpX COI/SAB 要求与许可             |
| S-11 | 本地检查 `@leaningtech/cheerpx@1.5.4` npm tarball `index.js`                                                                                                     | 2026                    | `new Function` + CDN 动态加载          |
| S-12 | https://github.com/leaningtech/webvm （README、config_public_terminal.js）、https://labs.leaningtech.com/blog/mini-webvm-your-linux-box-from-dockerfile-via-wasm | 2026-12-22 / 2023-05-22 | WebVM 镜像体积与远端依赖               |
| S-13 | https://www.bellard.org/jslinux/ （index、tech、faq、news、alpine-x86_64.cfg、jslinux.js）                                                                       | 2026-03-09 新闻         | JSLinux 原理、镜像、许可头、维护状态   |
| S-14 | https://github.com/container2wasm/container2wasm 、https://ktock.github.io/container2wasm-demo/                                                                  | v0.8.5，2026-11-04      | container2wasm 产物大小、许可、实验性  |
| S-15 | https://labs.leaningtech.com/blog/cx-10 、https://github.com/leaningtech/tabbench                                                                                | 2024-12-04 / 2026-12-03 | 性能基准（含利益相关披露）             |
| S-16 | https://sharness.ai/code/browser/index.html                                                                                                                      | 2026-10-25              | v86 无 SAB 可运行与启动耗时（第三方）  |
| S-17 | 仓库 `wxt.config.ts`、`scripts/check-size.sh`、`src/shared/types/skill.ts`                                                                                       | 2026-12-27              | 本扩展约束与现状                       |
