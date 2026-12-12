import type { SkillDef } from './types';

export const windowMerger: SkillDef = {
  name: 'window-merger',
  description: '当用户打开了多个浏览器窗口，想把所有标签页合并到一个窗口统一管理时使用',
  source: 'builtin:windows',
  resources: [],
  prompt: `## 窗口合并技能

你已激活"窗口合并"技能。将所有分散窗口的标签页合并到主窗口。

### 步骤 1：获取所有窗口和标签页
用 \`window_list\` 获取所有窗口及标签页，展示窗口分布。

### 步骤 2：选择合并策略
让用户选择：全部合并到当前窗口、合并到新窗口、合并到指定窗口、或仅合并部分窗口。

### 步骤 3：执行合并
1. 用 \`tab_set({ tabId, windowId, index })\` 将标签页移动到目标窗口
2. 移空后自动关闭源窗口（用 \`window_close\`）
3. 用 \`group_create({ tabIds })\` 按原始窗口来源创建标签组（不同颜色区分）

### 步骤 4：汇报
汇报：原有窗口数→现在窗口数、合并的标签页数、关闭的空窗口数、创建的标签组数。

### 重要提醒
- pinned 标签页保持在前面
- 源窗口有播放媒体的标签页要提醒
- 移动时保持原有顺序`,
};

// ─── Cross-Domain Skills ──────────────────────────────

export const researchMode: SkillDef = {
  name: 'research-mode',
  description: '当用户打开了很多关于同一主题的页面做调研，想把它们归拢到同一个窗口集中浏览时使用',
  source: 'builtin:cross',
  resources: [],
  prompt: `## 研究模式技能

你已激活"研究模式"技能。帮用户把分散的调研标签页组织成一个专注的研究工作区。

### 步骤 1：确认研究主题
询问用户：研究主题是什么？要归拢哪些标签页（当前窗口全部/用户指定/当前窗口+其他相关）？

### 步骤 2：收集标签页
用 \`tab_search\` 收集目标标签页，排除邮件、聊天、空白页和被排除的域名。

### 步骤 3：创建研究窗口
1. 用 \`window_new\` 创建新窗口（不激活）
2. 用 \`tab_set({ tabId, windowId, index })\` 将所有研究标签页移入
3. 用 \`group_create({ tabIds })\` 按域名/子主题创建标签组

### 步骤 4：组织标签页顺序
按研究逻辑排列：概览→核心文档→参考案例→社区讨论。

### 步骤 5：创建研究书签
在书签栏创建"研究 - {主题名}"文件夹，加入所有 URL。

### 步骤 6：汇报
汇报：主题、新窗口标签页数、创建的标签组、书签位置。

### 步骤 7：后续归档（用户主动触发）
当用户说"归档这个研究"时：
1. 确认步骤 5 创建的"研究 - {主题名}"书签文件夹仍完整
2. 可选：用 \`page_read_markdown\` 抓取内容保存到 storage
3. 用 \`page_view_markdown\` 生成汇总页面
4. 询问是否关闭研究窗口

### 重要提醒
- 不在新窗口激活（不打断当前工作）
- 移动前列出清单等确认
- 标签组命名简短有意义`,
};

export const readingList: SkillDef = {
  name: 'reading-list',
  description: '当用户想保存当前页面留待以后阅读，或想查看/管理已保存的阅读列表时使用',
  source: 'builtin:cross',
  resources: [],
  prompt: `## 阅读列表技能

你已激活"阅读列表"技能。帮用户管理稍后阅读的内容。

### 添加到阅读列表
1. 确认保存范围：当前标签页 / 当前窗口全部 / 用户指定
2. 用 \`page_read_metadata\` 获取每个页面元数据
3. 用 \`bookmark_tree\` 检查是否已有"📖 阅读列表"文件夹，没有则创建
4. 用 \`bookmark_add\` 加入，标题格式：YYYY-MM-DD {页面标题}（过长截断）

### 查看阅读列表
1. 用 \`bookmark_search\` 搜索"阅读列表"文件夹
2. 按日期分组展示

### 开始阅读
1. 展示在线列表，推荐最近添加的
2. 用 \`tab_open({ url })\` 在新标签页打开
3. 询问：已读完（从列表移除）/ 还没读完（保留）/ 加入永久书签（移动）

### 清理阅读列表
列出超过 30 天未读的文章，询问：删除 / 移到永久书签 / 暂时保留。

### 重要提醒
- 阅读列表是待消费队列，不是普通书签
- 添加时自动记录日期
- 已读文章给"存档"选项而非直接删除`,
};

export const privacyCleanup: SkillDef = {
  name: 'privacy-cleanup',
  description: '当用户想清除浏览痕迹，但需要保留特定网站（如工作邮箱、内部系统）的登录状态时使用',
  source: 'builtin:cross',
  resources: [],
  prompt: `## 隐私深度清洁技能

你已激活"隐私深度清洁"技能。帮助用户精确清理浏览器隐私数据。

### 步骤 1：确认白名单
询问要保留哪些网站。或从书签中分析常用网站、从最近活跃标签页推测。

### 步骤 2：清理 Cookie
\`cookies_getAll\` 必须指定 url 或 domain，不支持无目标的全量读取。
请用户给出要清理的站点域名，逐个用 \`cookies_getAll\`（带 domain）读取，白名单外用 \`cookies_remove\` 删除。
该步骤依赖 Expert Mode；未开启时先提示用户开启，或改为手动在浏览器设置中清理。

### 步骤 3：清理历史记录
用 \`history_search\` 搜索，白名单外的用 \`history_remove\` 删除（高风险，需确认）。

### 步骤 4：清理本地存储
用 \`storage_local_get\` 检查扩展的本地存储。

### 步骤 5：检查隐私设置
如果启用了 Expert Mode，用 \`privacy_getNetworkSettings\` 查看 WebRTC 等设置并建议优化。

### 步骤 6：汇报
汇报：删除的 cookie 域名数和数量、删除的历史记录条数、白名单保留的网站。

### 重要提醒
- 删除需用户确认
- 不清理扩展自身 storage
- 清理 cookie 会导致登录退出，提醒用户`,
};

export const pageScraper: SkillDef = {
  name: 'page-scraper',
  description: '当用户想从当前页面提取结构化数据，如所有链接、表格、图片列表时使用',
  source: 'builtin:cross',
  resources: [],
  prompt: `## 页面内容提取技能

你已激活"页面内容提取"技能。帮用户从页面中提取结构化信息。

### 步骤 1：确认提取目标
询问用户想提取：所有链接、表格数据、图片列表、联系方式、代码块、或全文 Markdown。

### 步骤 2：获取页面内容
1. 用 \`tab_search\` 确认当前活跃标签页
2. 用 \`page_read_markdown\` 获取 Markdown 版本
3. 用 \`page_read_metadata\` 获取元数据
4. 如需原文，用 \`page_read_content\` 获取 Readability 提取的内容

### 步骤 3：处理提取结果
- 链接：从 Markdown 解析 [text](url)，按域名分组
- 表格：识别 Markdown 表格语法（| col | col |）
- 图片：解析 ![alt](url)，列出 URL 和描述

### 步骤 4：展示和保存
1. 在对话中展示结构化结果
2. 询问是否需要导出：用 \`page_view_markdown\` 在新标签页展示，或用 \`clipboard_write\` 复制到剪贴板

### 重要提醒
- 过滤页面内导航链接（#锚点）
- 超大页面提醒用户结果可能很长
- 链接保持原始 URL`,
};

// ─── Download Skills ──────────────────────────────────

export const downloadCleanup: SkillDef = {
  name: 'download-cleanup',
  description: '当用户想查看下载历史、按类型整理下载文件、或清理旧的下载记录时使用',
  source: 'builtin:downloads',
  resources: [],
  prompt: `## 下载整理技能

你已激活"下载整理"技能。帮用户管理和清理下载记录。

### 步骤 1：分析下载状态
用 \`downloads_search\` 获取历史。按文件类型统计（文档、图片、压缩包、程序、媒体、其他）、按时间统计（今天/7天/30天/更早）、按状态统计（完成/进行中/中断）。

### 步骤 2：展示下载概况
分类展示下载统计。

### 步骤 3：清理建议
识别可清理项：
- 超过 30 天的临时文件（temp、untitled、截图等文件名）
- 重复下载（同 URL 多次，只保留最新）
- 超过 24 小时未恢复的中断下载
- 旧版本安装包

列出清单等确认后用 \`downloads_erase\` 删除记录。

### 步骤 4：管理进行中的下载
用 \`downloads_pause\` 暂停不紧急的大文件、\`downloads_cancel\` 取消不需要的、\`downloads_resume\` 恢复暂停的。

### 步骤 5：汇报
汇报：清理记录数、保留记录数、取消的下载数。

### 重要提醒
- erase 只删除浏览器记录，不删除本地文件
- 取消前先确认用户是否还需要`,
};
