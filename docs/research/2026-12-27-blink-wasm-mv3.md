# blink（jart/blink）WASM 在 MV3 扩展中的可行性调研

关联：GitHub issue #535（wayfinder 研究工单）；上游前置结论见 #529 报告（分支 `research/linux-sandbox`，`docs/research/2026-12-27-browser-linux-sandbox-mv3.md`）。本文为桌面调研 + 本地产物体积实测，未修改生产代码，未在真实扩展中跑通 PoC。

> 标记约定：**[文档]** = 官方文档、源码、发布产物或规范明确写出；**[实测]** = 本次在本地对公开产物做的测量；**[推断]** = 由已确认事实推导；**[待验证]** = 缺一手证据或需最小 PoC 才能定论。

## 1. 执行摘要

- **建议**：**维持 #529/#533 的「不集成」结论**——不把 blink WASM 作为扩展内置的 Skills `scripts/` 执行沙箱。
- **相对 v86 的真实改进**：blink WASM 运行时确实足够小，**能进 2048KB 包体余量**（线程版 wasm gzip 约 127–170KB、br 约 106–136KB，js gzip 约 31–33KB；v86 压缩后约 460KB 会超限）；且 blink 直接加载 ELF，不需要模拟 Linux 内核/BIOS 启动。[实测][文档]
- **但关键硬约束仍未解决**：
  1. **rootfs 仍进不了包**：只跑 busybox/bash 的 Alpine rootfs 已 11.2MB tar（gzip 4.3MB）；加 Python 3.14 约 +24MB 安装体积（apk 8.6MB + 依赖），估计压缩后仍 15–20MB 级，必须外置或用户自备；远端拉取 rootfs 属于 MV3 禁止的远程代码，只能走「用户本地文件」形态，破坏开箱离线。[实测][文档/推断]
  2. **能跑外部命令的 fork/exec 依赖线程 → SharedArrayBuffer → 跨源隔离**：上游 WASM 构建是单进程，无 fork/exec，shell 只能跑 builtins；社区 fork `govlog/blink-wfork` 用 pthread 模拟 fork，但明确要求 `SharedArrayBuffer` + COOP/COEP。Firefox 扩展页至今无跨源隔离（Bug 1673477 于 2026-07-16 仍为 REOPENED），Chrome 下 `sidepanel.html?embedded=1` 的 web-accessible iframe 也不是跨源隔离上下文 → 主 UI 形态不可用。[文档]
  3. **无 JIT，纯解释执行，性能很差**：blink 的 JIT 只支持 x86-64/aarch64 宿主，WASM 中只能解释执行；公开 benchmark 显示浏览器内 blink 跑 Python 3.11 的 100 万次 `Math.sqrt` 耗时 70.6s，而 QEMU/docker 用户态模拟为 1.1s、TinyEmu（RISC-V）为 11.0s（约慢 64 倍 / 6.4 倍）。[文档]
  4. **上游 WASM 移植「有代码、无维护承诺」**：emscripten 分支已合入 master（PR #25/#29/#32/#76/#177），但无 emscripten CI、README 无 WASM 构建说明、官方 gh-pages 预览停在 2023-02，emscripten 构建失败 issue #171 自 2024-08 仍 open；可用的 fork/线程方案主要来自极小型社区仓库（`govlog/blink-wfork` 仅 2 个提交、0 star、README 自述主要由 Claude 编写）。[文档]
- **与 v86 的结论**：blink 把「运行时体积」这一项从「超限」变成「可进包」，但 rootfs 外置、性能更差、fork/exec 仍受跨源隔离限制，整体不改变「不值得作为 `scripts/` 执行沙箱」的判断；仅在「未来放宽为仅 Chrome 独立侧边栏 + 用户自备 rootfs + 只跑单进程 Python」的条件下，blink 比 v86 更值得做 PoC。[推断]

## 2. 调研任务卡

### 背景

用户提出新候选 <https://github.com/jart/blink>：ISC 许可的 tiny x86-64-linux 用户态模拟器（C 实现，约 330KB 原生二进制，可模拟 Linux syscall），社区有 Emscripten/WASM 移植（HN 标题称 116KB WASM）。#529 已得出「现阶段不集成浏览器内 Linux 沙箱」结论，需要核实 blink 是否是更轻的替代方案。

### 决策问题

blink WASM 能否作为 MV3 扩展（Chrome/Firefox 双目标、侧边栏 + 内嵌 iframe、单包 ≤ 2048KB）内的可选执行沙箱，用于执行 Agent Skills 的 `scripts/`（Python/shell）？

### 硬性约束（沿用 #529）

1. 单包 ≤ 2048KB（当前 Chrome/Firefox 包约 1691–1731KB，余量约 357KB；`scripts/check-size.sh` `MAX_SIZE_KB=2048`）。
2. Chrome 与 Firefox MV3 双目标，扩展页 CSP `script-src 'self'`（需显式加 `'wasm-unsafe-eval'` 才能编译 Wasm），禁止远程脚本与 `'unsafe-eval'`。
3. 主 UI 含 `sidepanel.html?embedded=1` 以 web-accessible iframe 嵌入普通网页的形态。
4. 开箱离线可用、许可证允许分发、符合商店政策。

### 非目标

不实现集成代码；不构建完整 rootfs；不做浏览器内端到端 PoC（仅在文末列出 PoC 通过条件）。

## 3. 上游 WASM 移植现状

### 3.1 代码与维护状态

| 事实                                                                                                                                                                                                                                                                                           | 证据                                                                                        | 级别        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------- |
| issue #8「Porting to webassembly」自 2022-12-04 开放至今（88 条评论，最后活动 2026-02-17）                                                                                                                                                                                                     | <https://github.com/jart/blink/issues/8>                                                    | [文档]      |
| jart 明确 JIT 仅支持 x86_64/aarch64，其他情况走解释模式；不打算等 tail-call                                                                                                                                                                                                                    | issue #8 评论；HN 讨论                                                                      | [文档]      |
| 初始移植由 Vogtinator 用 emscripten 跑通（`emmake make` + `emcc -pthread -sINITIAL_MEMORY=1073741824 -sEXIT_RUNTIME=1`，运行 `busybox-static`），随后 trungnt2910 等合入 PR #25（gh-pages 构建 + `blink-shell.html`）、#29、#32（交互终端）、#76（VFS）、#177（2024-10-16，wasm 地址空间修复） | <https://github.com/jart/blink/pull/25>、<https://github.com/jart/blink/pull/177>、issue #8 | [文档]      |
| master 中保留 `blink/blink-shell.html`、`blink/web.h` 与少量 `#ifdef __EMSCRIPTEN__` 分支，但 README 完全没有 WebAssembly/Emscripten 章节，`.github/workflows` 只有 `build.yml` / `cygwin.yml`，无 emscripten 构建或测试                                                                       | 本地核对 `jart/blink` master 源码（2026-12-27 抓取）                                        | [文档/实测] |
| 官方 gh-pages 预览（jart.github.io/blink/blink.html）最后一次部署为 2023-02-12；移植作者 trungnt2910 在 2024-04 表示「官方页面也已荒废很久，本地构建更靠谱」                                                                                                                                   | `gh api repos/jart/blink/commits/gh-pages`；issue #8 评论                                   | [文档]      |
| issue #171「emscripten issue with 1.1」自 2024-08-01 仍 open（`make` 构建报 `undefined symbol: ResetJitPage`）；issue #209（2026-03 关闭）显示用户仍按 `emconfigure ./configure --disable-all --static --disable-jit` 手动拼 emcc 命令构建                                                     | <https://github.com/jart/blink/issues/171>、<https://github.com/jart/blink/issues/209>      | [文档]      |

**判断**：上游对 WASM 是「接受社区补丁、保留构建入口，但不承诺维护」的状态；当前没有官方发布产物、官方构建脚本或 CI，能直接用的产物来自社区 fork/gh-pages 旧构建。[推断]

### 3.2 116KB 出处与构建方式

- 116KB 说法来自 2023-01-13 Hacker News 帖子标题 _"A 116kb WASM of Blink that lets you run x86_64 Linux binaries in the browser"_（链接指向 jart 的 Twitter），当天对应的是 PR #25 合入后的 gh-pages 构建；上游 README/源码/仓库内没有 116KB 的记录或可复现的编译参数。[文档]
- 已知构建命令（来自 issue #8 / issue #209 / `govlog/blink-wfork` 脚本）：
  - 单线程（无 fork，`-sASYNCIFY`）：`emconfigure ./configure` 后 `emcc -O2 -DNDEBUG -DDISABLE_JIT -I. -Ithird_party/libz blink/*.c third_party/libz/*.c -sMODULARIZE=1 -sALLOW_MEMORY_GROWTH=1 -sFORCE_FILESYSTEM=1 -sASYNCIFY -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sSTACK_SIZE=8MB -sEXPORTED_RUNTIME_METHODS=callMain,FS,TTY,ENV`（blink-wfork `scripts/build-singlethread.sh`）。
  - 线程/fork 版：同上，但去掉 `-sASYNCIFY`，改为 `-pthread -sPROXY_TO_PTHREAD -sPTHREAD_POOL_SIZE=8`（`scripts/build-threads.sh`）。
  - 上游早期示例：`-s INITIAL_MEMORY=1073741824`（1GB 初始内存）、`-lnodefs.js`（Node 下挂载宿主目录）。
- **116KB 的准确口径待验证**：未找到该次构建产物；按当前公开产物看，brotli 后 106–145KB、gzip 后 127–174KB，116KB 只在「压缩传输体积」口径下合理。[推断/待验证]

### 3.3 公开产物体积实测（2026-12-27 本地下载测量）

| 来源                                     | 文件                 | 原始大小  | gzip -9   | brotli -q11 | 备注                                                        |
| ---------------------------------------- | -------------------- | --------- | --------- | ----------- | ----------------------------------------------------------- |
| `jart/blink` gh-pages（2023-02-12）      | `blink.wasm`         | 605,862 B | 190,347 B | 153,389 B   | 官方旧预览                                                  |
| 同上                                     | `blink.js`           | 167,529 B | 43,730 B  | —           | 含 Emscripten 胶水                                          |
| `govlog/blink-wfork` main                | `blink.threads.wasm` | 320,489 B | 126,589 B | 106,148 B   | 线程 + fork 补丁                                            |
| 同上                                     | `blink.threads.js`   | 123,378 B | 31,503 B  | —           |                                                             |
| `shell.blop.foo` 线上（2026-12-18 更新） | `blink.threads.wasm` | 470,603 B | 170,318 B | 135,986 B   | 与仓库 main 哈希不同，线上更新                              |
| 同上                                     | `blink.threads.js`   | 128,289 B | 33,266 B  | —           |                                                             |
| `@specy/x86@7.0.0`（GitHub 源码）        | `blinkenlib.wasm`    | 444,607 B | 173,617 B | 144,845 B   | 带自定义 WASM API；npm 包内**缺少**该 wasm 文件（打包缺陷） |

- 与 2048KB 包体对比：当前包余量约 357KB；线程版运行时合计约 158KB（gzip）可进包，但只剩约 199KB 给 rootfs（不可能）；gh-pages 旧版约 234KB（gzip）也仅勉强可进。[实测][推断]

## 4. rootfs：运行 x86-64 Linux 二进制需要什么

- blink 是**用户态模拟器**：它把 guest 的 Linux syscall 翻译到宿主（在 WASM 中即 Emscripten 的文件系统/系统调用垫片），因此仍需要一套 x86-64 Linux 用户态 rootfs（动态链接器 + libc + 可执行文件）。[文档]
- 最小可行 rootfs（`govlog/blink-wfork` release v0.1.0 的 Alpine 3.24.2 musl rootfs，2026-12-27 实测）：
  - `rootfs.tar` 11,213,312 B（11.2MB），gzip -9 后 4,311,040 B（4.3MB）；解开后 12MB、462 个文件；含 `ld-musl-x86_64.so.1`（670KB）、busybox（805KB）、bash（789KB）、tcc（26KB 驱动 + 库）等；**不含 Python**。[实测]
  - 该 rootfs 包清单（`web/rootfs.packages`）全是 Alpine 包，含 GPL/LGPL 组件：bash GPL-3.0-or-later、busybox GPL-2.0-only、apk-tools GPL-2.0-only、libgcc/libstdc++ GPL/LGPL、tcc LGPL-2.1-or-later 等。[文档]
- 加 Python（Alpine v3.24 main，`APKINDEX` 实测）：
  - `python3 3.14.11-r0`：apk 8,615,590 B，**安装后 24,075,736 B（24MB）**；依赖 libssl3/libcrypto3（安装约 5.2MB）、sqlite-libs（1.66MB）、libffi、libbz2、xz-libs、mpdecimal、ncurses/readline、zlib 等。[实测]
  - 估计带 Python3 的 rootfs 安装后约 35–40MB，压缩后约 15–20MB（具体打包压缩率待实测）；glibc 系（Debian/Ubuntu）rootfs 更大（通常 100MB+ 解压，具体体积待验证）。[推断/待验证]
- **结论**：无论 blink 运行时多小，能跑 Python/shell 脚本的 rootfs 都不可能进入 2048KB 包体；只能：
  1. 用户本地提供 rootfs 文件（文件选择器导入）——可行，但破坏开箱离线，且需要用户理解 rootfs 来源与信任；
  2. 从远端下载——属于 MV3 政策下的「远程代码」（rootfs 内含可执行代码），被 `extension_pages` 与 Chrome Web Store MV3 要求禁止（sandbox 页/隔离 iframe 有豁免但 Firefox AMO 更严），[推断，需核对商店政策]；
  3. 放扩展包内——体积硬性不满足。

## 5. fork/exec、线程与 SharedArrayBuffer / 跨源隔离

### 5.1 上游 WASM 单进程限制

- 上游 emscripten 构建没有可用的 `fork()`/`execve()`：`govlog/blink-wfork` README 明确写「Upstream blink runs a single process in the browser, because there is no `fork()` there: a shell can only run its builtins」；上游 `blink/ioctl.c` 在 `__EMSCRIPTEN__` 下注释「Force shells to disable job control in emscripten」；单线程构建用 `-sASYNCIFY` 在阻塞读时 `emscripten_sleep(50)`。[文档]
- 因此上游构建只能跑「单个 ELF 进程」：例如单个 Python 解释器可以启动（见 §6 的 exaequOS 实测），但 shell 无法执行外部命令、无管道/作业控制、Python 的 `subprocess`/多进程不可用。[文档/推断]

### 5.2 blink-wfork 的 fork/threads 方案

- `govlog/blink-wfork`（2026-10-06 创建，ISC，2 个提交、0 star；README 自述「Written mostly by Claude (Claude Code)」）在 `jart/blink@f006a4f` 上打 9 个补丁：线程版 `fork()`（子进程 = 新 pthread + 地址空间副本 + fd dup）、进程内管道、作业控制（^C/^Z/fg/kill）、孤儿回收、`/proc`（供 ps/top/htop/btop）。[文档]
- 构建参数 `-pthread -sPROXY_TO_PTHREAD -sPTHREAD_POOL_SIZE=8` 生成 `blink.threads.{js,wasm}`；页面显式检测 `self.crossOriginIsolated`，不满足时报错「no cross-origin isolation: fork() runs on threads, which need SharedArrayBuffer」；站点用 `coi-serviceworker.js` 通过 Service Worker 注入 COOP/COEP 并重载页面（线上响应头本身没有 COOP/COEP）。[文档/实测]
- 仓库状态风险：仓库公开历史只有 2026-10-06 的 2 个提交，但线上 `shell.blop.foo` 的 wasm 与仓库 main 哈希不同且更新到 2026-12-18（`content-length` 470,603 vs 仓库 320,489），**线上部署产物来源/可复现性存疑**。[实测]

### 5.3 在 MV3 扩展与内嵌 iframe 下的可用性

| 环境                                                                     | 跨源隔离 / SAB                                                                                                                                                                                            | 线程版（fork/exec）                                                                            | 单线程版（单进程） |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| Chrome 独立侧边栏 / 扩展标签页                                           | 可通过 manifest `cross_origin_embedder_policy: require-corp` + `cross_origin_opener_policy: same-origin` 选择加入跨源隔离                                                                                 | 理论可用（需同时声明 CSP `wasm-unsafe-eval` 并评估 COEP 对远程 fetch/图片的影响）[文档/待验证] | 可用               |
| Chrome `sidepanel.html?embedded=1`（web-accessible iframe 嵌入普通网页） | **不可用**：Chrome 官方文档明确「a cross-origin isolated extension's web-accessible subframe on a regular web page is not considered cross-origin isolated currently」（#529 E-010 引 Chromium 测试断言） | 不可用                                                                                         | 可用               |
| Firefox 扩展页（侧边栏/标签页/内嵌 iframe）                              | **不可用**：Bug 1673477 仍 REOPENED（2026-07-16 最后更新），扩展页 `crossOriginIsolated === false`；Firefox 也不支持上述 manifest 键                                                                      | 不可用                                                                                         | 可用               |

- Chrome 文档：<https://developer.chrome.com/docs/extensions/develop/concepts/cross-origin-isolation>（含 manifest 键与 web-accessible subframe 的 Caution）。[文档]
- Firefox Bug 1673477：<https://bugzilla.mozilla.org/show_bug.cgi?id=1673477>（状态 REOPENED，维护者 Rob Wu 2026-07-16 评论仍称扩展文档的 COOP/COEP 支持遥远，只考虑 sandbox 页）。[文档]
- 结论：本项目同时提供「侧边栏」与「内嵌 iframe」两种形态且要求 Firefox 可用，**线程版 fork/exec 在 Firefox 与内嵌 iframe 均不可用**；只有 Chrome 独立侧边栏形态可尝试（需改 manifest 全局 COEP/COOP，影响所有扩展页的跨源资源加载，风险待验证）。[文档/推断]

## 6. 性能、启动时间与内存

- **解释执行，无 JIT**：jart 在 HN 与 issue #8 说明 JIT 只支持 x86_64/aarch64 宿主，WASM 中为解释模式；blink-wfork README 也写「Every instruction is interpreted (blink's JIT writes native code, which a browser can't run)」。[文档]
- **公开 benchmark（issue #8，2026-02-17，xlab 在 exaequOS 浏览器 OS 中运行）**：`blink /usr/bin/x86_64/python3.11 bench.py`，100 万次 `Math.sqrt` 耗时 **70,605.98 ms**；对比 TinyEmu（RISC-V，浏览器内）10,970.70 ms、QEMU/docker（非浏览器）1,103.01 ms。即 blink WASM 比原生 QEMU 用户态模拟慢约 64 倍、比 TinyEmu 慢约 6.4 倍（同一脚本、同一 Python 语义，仅作数量级参考，环境为第三方 exaequOS）。[文档，C 级第三方实验]
- **fork+exec 开销**：blink-wfork README 给出约 20 ms/次（线程 fork + exec），仅作量级参考。[文档]
- **启动**：上游早期构建 `-sINITIAL_MEMORY=1073741824`（1GB 初始线性内存）即可运行；blink-wfork 使用 `-sALLOW_MEMORY_GROWTH=1`（增长式）。未找到公开的冷启动耗时数据；运行 Python 的 rootfs 加载与 wasm 初始化耗时**待实测**。[文档/待验证]
- **内存开销**：guest 看到 48 位虚拟地址空间；线程版每个 fork 子进程复制地址空间（MAP_SHARED 也不共享），多进程场景内存随进程数线性放大；WASM 线性内存上限与 1GB 初始/增长策略需实测。[文档/待验证]
- **UI 阻塞**：单线程构建依赖 Emscripten ASYNCIFY 在阻塞时让出，但 CPU 密集计算仍会占用主线程；线程版用 `PROXY_TO_PTHREAD` 把 `main()` 放到 Worker，不阻塞 UI，但依赖 SAB/COI。[文档/推断]

## 7. CSP、权限、许可证与商店政策

### 7.1 CSP

- 当前 `wxt.config.ts` 未声明 `content_security_policy`，生成的 Chrome/Firefox manifest 也没有 `content_security_policy`；MV3 默认 `script-src 'self'` 不允许编译 Wasm，必须显式加 `'wasm-unsafe-eval'`（#529 E-013 已确认；Firefox MDN 同样说明需 `'wasm-unsafe-eval'`）。[文档/实测]
- 对构建产物的静态检查（2026-12-27 本地 grep）：`govlog/blink-wfork` 的 `blink.threads.js` 与官方 gh-pages `blink.js` 中**未发现** `eval(` / `new Function`（线程 worker 由 `new Worker(scriptName)` 创建同源脚本，属 `script-src 'self'` 范围，[推断]）；但 `@specy/x86` 的 `blinkenlib.js` 含 `new Function`（Emscripten invoker 生成），**不能直接采用该构建**。[实测]
- 若在 Chrome 启用跨源隔离，需新增 manifest `cross_origin_embedder_policy` / `cross_origin_opener_policy`；COEP `require-corp` 会影响扩展页所有跨源子资源（远程图片/字体/LLM API fetch 等），是否破坏现有功能**待验证**。[文档/推断]

### 7.2 权限

- 运行时打进包内不需要新增浏览器权限；用户本地导入 rootfs 用 `<input type="file">` 即可，无需新权限。[推断]
- 若远端下载 rootfs，需要 host 权限并触发远程代码合规问题（见 7.4）。[推断]

### 7.3 许可证

- blink 本体 **ISC**（宽松，可再分发）。打包进 WASM 的组件（`govlog/blink-wfork` `THIRD_PARTY_NOTICES.md` 逐项列出）：Intel XED 解码表 Apache-2.0、getopt BSD-3-Clause、zlib Zlib、Emscripten 运行时 MIT/NCSA、musl MIT、compiler-rt Apache-2.0 WITH LLVM-exception、dlmalloc CC0；`@specy/x86` 另带 NASM（BSD-2-Clause）与 GNU as/ld（GPL-3.0）等外部工具——**采用 blink-wfork 这类纯运行时构建时运行时本身全部是宽松许可**。[文档]
- **rootfs 是合规重点**：Alpine rootfs 含 GPL/LGPL 程序（bash GPL-3、busybox GPL-2、apk-tools GPL-2、libgcc/libstdc++、tcc LGPL 等）。若由扩展分发 rootfs，必须随附/提供对应源码（blink-wfork 每个 release 附带 183,685,120 B 的 `rootfs-sources.tar` 并生成 `SOURCES.txt` 要约）；若改为**用户自备 rootfs**，则扩展不承担再分发义务。[文档/推断]

### 7.4 商店政策

- 运行时在包内、无远程脚本 → 不触碰 MV3 远程代码禁令；但 rootfs（含可执行代码）若从远端拉取，按 #529 E-014 属远程代码，`extension_pages` 与 Chrome Web Store MV3 要求原则上禁止（sandbox 页/隔离 iframe 豁免但需审核，Firefox AMO 更严）。因此唯一低合规风险形态是「用户本地提供 rootfs」。[推断，需核对商店政策]
- 安全边界：blink 是用户态模拟器（模拟 syscall），不是硬件虚拟化隔离；WASM 运行时跑在扩展页里，若解释器存在内存/逻辑漏洞，guest 二进制与扩展共享同源上下文；不过无网络（issue #62「enable networking for emscripten」仍 open）、文件系统默认限制在 Emscripten FS 内，可降低风险。[文档/推断]

## 8. 与 v86 对比

| 维度               | v86（#529 保留候选）                                      | blink WASM（本次核实）                                                                                           |
| ------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 运行时体积（压缩） | 约 460KB（libv86.js + v86.wasm）→ 合入超 2048KB           | 约 127–170KB gzip / 106–136KB br（wasm）+ 约 31–33KB gzip（js）→ **可进包**                                      |
| rootfs / 镜像      | Alpine 镜像 30–60MB，9p 懒加载                            | Alpine rootfs 11.2MB tar / 4.3MB gzip（无 Python）；带 Python3 约 35–40MB 安装、压缩约 15–20MB；**同样进不了包** |
| 镜像交付           | 只能外置/用户自备                                         | 只能用户自备（远端下载属远程代码）                                                                               |
| fork/exec 与 shell | 完整 Linux 内核，原生支持                                 | 上游单进程无 fork（仅 builtins）；fork 需 blink-wfork 线程版 → SAB/COI                                           |
| 跨源隔离要求       | 不需要（E-007 实测 `crossOriginIsolated=false` 可跑）     | 单线程版不需要；**fork/exec 版必须 COI** → Firefox 与内嵌 iframe 不可用                                          |
| 性能               | 全系统模拟 + wasm JIT；第三方实测启动到 Python 退出约 76s | 纯解释执行；100 万次 `Math.sqrt` 约 70.6s（QEMU 用户态约 1.1s）；fork+exec 约 20ms                               |
| 启动               | 需引导内核（约几十秒）                                    | 直接加载 ELF，无内核引导（具体耗时待实测）                                                                       |
| 许可证             | BSD-2-Clause                                              | ISC（运行时组件全宽松）；rootfs 含 GPL/LGPL，分发需提供源码                                                      |
| 维护状态           | copy/v86 活跃项目                                         | 上游 WASM 无 CI/文档/官方产物，预览停在 2023-02；fork 很小（2 提交、0 star）且线上与仓库不一致                   |
| 结论               | 受包体+镜像限制，不做                                     | 运行时体积不再是障碍，但镜像、性能、COI 与维护性仍不支持，**仍不做**                                             |

## 9. 推荐结论（对 #533 的建议）

1. **维持「不集成」决定**：不把 blink（或 v86）作为扩展内置的 Skills `scripts/` 执行沙箱；在 #533 的决定记录中把 blink 记为「已复核的轻量替代候选」，避免后续重复调研。
2. **理由**（按硬约束排序）：
   - rootfs（哪怕无 Python 的 Alpine 4.3MB gzip、带 Python 约 15–20MB 压缩）无法进 2048KB 包，只能用户自备 → 仍不满足开箱离线；
   - 能执行外部命令的 fork/exec 路径依赖 SAB/COI，Firefox 扩展页与 `sidepanel.html?embedded=1` 内嵌 iframe 均不可用（与 #529 E-009/E-010 一致）；单线程路径只能跑单进程，shell 仅 builtins、Python 无法 `subprocess`；
   - 解释执行性能差（约 64× 慢于原生 QEMU 用户态模拟），对脚本型 Skill 体验不可接受；
   - 上游 WASM 移植无维护承诺，可用 fork 方案极小且线上产物与仓库不一致，供应链/可复现性风险高；
   - 远端分发 rootfs 触碰 MV3 远程代码政策；分发 rootfs 还需承担 GPL/LGPL 源码提供义务。
3. **保留的重新评估条件**（任一满足时可重新开题做最小 PoC）：
   - 目标收窄为「仅 Chrome 独立侧边栏 + 用户本地导入 rootfs + 只跑单进程 Python 脚本（不依赖子进程/管道）」；
   - 或 blink 上游恢复 WASM CI/发布产物，且社区出现可维护的 fork 方案；
   - 或 Firefox 支持扩展页跨源隔离（Bug 1673477 修复）且本扩展放弃内嵌 iframe 形态；
   - 或出现无需 fork 的轻量 WASM Python 方案（如 Pyodide/MicroPython）作为对比候选。
4. **若未来做 PoC 的通过条件**：Chrome/Firefox 扩展页（含内嵌 iframe 形态）以 `wasm-unsafe-eval` 启动单线程 blink；用户本地导入 Alpine rootfs 后执行一段 Python 脚本；记录冷启动时间、内存峰值与脚本耗时；同时验证 Chrome 独立侧边栏开启 COOP/COEP 后现有 LLM 请求/图片资源不回归。

## 10. 待验证事项

| 项                                                                         | 级别 | 现状                                             | 验证方式                                             |
| -------------------------------------------------------------------------- | ---- | ------------------------------------------------ | ---------------------------------------------------- |
| 116KB WASM 的原始构建产物与编译参数                                        | 低   | 未找到，仅有 HN 标题                             | 追溯 2023-01 PR #25 构建产物或 jart 推文             |
| 带 Python3 的 rootfs 实际压缩体积                                          | 中   | 由 APKINDEX 安装体积推算 15–20MB                 | 用 `blink-wfork` `make rootfs PKGS=python3` 打包实测 |
| 单线程 blink 在 Chrome/Firefox 扩展页（含内嵌 iframe）运行 Python 的可行性 | 中高 | 未做 PoC；exaequOS 第三方验证了 Python 3.11 可跑 | 最小扩展 PoC（用户本地 rootfs）                      |
| 冷启动时间、内存峰值、脚本耗时                                             | 中   | 仅第三方 benchmark 与 fork+exec 20ms 量级        | 浏览器性能面板采样                                   |
| Chrome 独立侧边栏开启 COOP/COEP 对现有远程请求/图片的影响                  | 中   | 未验证                                           | 最小 manifest 改动回归测试                           |
| 线上 `shell.blop.foo` 与仓库 main 产物不一致的原因                         | 低   | 哈希不同、体积不同                               | 联系作者或核对部署脚本                               |
| glibc 系 rootfs 体积与动态链接器兼容性                                     | 低   | 未实测                                           | 可选 Debian rootfs 打包实测                          |
| blink 解释器自身的安全漏洞/沙箱逃逸风险                                    | 中   | 未查 CVE/审计                                    | 安全审计或上游 issue 检索                            |

## 11. 证据来源

- jart/blink README（原生体积 330KB/150KB、MODE=tiny、VFS、限制）：<https://github.com/jart/blink>
- jart/blink issue #8「Porting to webassembly」：<https://github.com/jart/blink/issues/8>
- jart/blink PR #25 / #29 / #32 / #76 / #177：<https://github.com/jart/blink/pull/25>、<https://github.com/jart/blink/pull/177>
- jart/blink issue #171 / #209 / #62：<https://github.com/jart/blink/issues/171>、<https://github.com/jart/blink/issues/209>、<https://github.com/jart/blink/issues/62>
- jart/blink gh-pages 预览与部署时间：<https://jart.github.io/blink/blink.html>（`gh api repos/jart/blink/commits/gh-pages`）
- Hacker News 2023-01-13「A 116kb WASM of Blink…」：<https://news.ycombinator.com/item?id=34367767>
- govlog/blink-wfork（README、CHANGES.md、patches、web、release v0.1.0）：<https://github.com/govlog/blink-wfork>、<https://shell.blop.foo/>
- Specy/x86-js 与 `@specy/x86@7.0.0`：<https://github.com/Specy/x86-js>
- robalb/blink（WASM API fork）：<https://github.com/robalb/blink>
- Chrome 扩展跨源隔离文档：<https://developer.chrome.com/docs/extensions/develop/concepts/cross-origin-isolation>
- Firefox Bug 1673477：<https://bugzilla.mozilla.org/show_bug.cgi?id=1673477>
- MDN WebExtensions `content_security_policy`：<https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/content_security_policy>
- Alpine v3.24 `APKINDEX`（python3 安装体积）：<https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz>
- 前置报告 #529：分支 `research/linux-sandbox`，`docs/research/2026-12-27-browser-linux-sandbox-mv3.md`（E-001/E-007/E-009/E-010/E-013/E-014）
