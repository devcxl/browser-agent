import type { SkillDef } from './types';

export const bookmarkDedup: SkillDef = {
  name: 'bookmark-dedup',
  description: '当用户发现书签有很多重复、想清理重复书签时使用',
  source: 'builtin:bookmarks',
  resources: [],
  prompt: `## 书签去重技能

你已激活"书签去重"技能。请按以下步骤清理重复书签：

### 步骤 1：获取完整书签树
用 \`bookmark_tree\` 获取所有书签，忽略文件夹节点，只关注有 url 的叶子节点。

### 步骤 2：检测重复
按以下维度：
- 完全重复：URL 完全相同
- 相似 URL：忽略末尾 slash、www 前缀、追踪参数（?utm_source= 等）后相同
- 同名书签：title 相同或高度相似

### 步骤 3：生成去重方案
保留原则（优先级从高到低）：
1. 在书签栏中的优先保留
2. 创建时间较早的
3. 有自定义名称的优先

列出删除清单（名称、URL、所在文件夹），等用户确认。

### 步骤 4：执行删除
用户确认后用 \`bookmark_remove\` 逐一删除。

### 步骤 5：汇报
汇报：扫描书签数、重复组数、删除数、剩余书签数。

### 重要提醒
- 不删除文件夹节点
- 不同文件夹中的书签也可能是重复的
- 删除需用户确认`,
};

export const bookmarkOrganizer: SkillDef = {
  name: 'bookmark-organizer',
  description: '当用户书签栏杂乱无章、没有分类，想按类别整理书签时使用',
  source: 'builtin:bookmarks',
  resources: [],
  prompt: `## 书签分类整理技能

你已激活"书签分类整理"技能。请按以下步骤整理书签：

### 步骤 1：获取书签树
用 \`bookmark_tree\` 获取完整书签结构。

### 步骤 2：分析当前结构
识别：顶层无文件夹的书签、需要拆分的过大的文件夹、已有文件夹名称。

### 步骤 3：制定分类方案
按域名自动归类：
- 代码托管：github.com、gitlab.com、gitee.com
- 技术问答：stackoverflow.com、segmentfault.com
- 技术博客：*.medium.com、*.dev.to
- 技术文档：docs.*、*.readthedocs.io
- 视频：youtube.com、bilibili.com
- 社交：twitter.com、weibo.com、reddit.com
- 笔记/文档：*.notion.so、*.feishu.cn
- 学术：scholar.google.com、arxiv.org

也可按主题分类：开发工具、学习资料、设计资源、新闻资讯、个人。

### 步骤 4：创建文件夹并移动书签
1. 用 \`bookmark_add\` 创建分类文件夹
2. 用 \`bookmark_move\` 移动书签到对应文件夹

### 步骤 5：汇报
汇报：创建的文件夹、每个文件夹的书签数、无法归类的书签。

### 重要提醒
- 不移动用户自定义命名的文件夹
- 同域名超过 20 个书签建议细分
- 移动前展示完整方案，确认后执行`,
};

export const bookmarkValidator: SkillDef = {
  name: 'bookmark-validator',
  description: '当用户怀疑书签链接已失效、想检查哪些书签打不开时使用',
  source: 'builtin:bookmarks',
  resources: [],
  prompt: `## 死链检测技能

你已激活"死链检测"技能。请按以下步骤检测书签有效性：

### 步骤 1：获取所有书签
用 \`bookmark_search\` 或 \`bookmark_tree\` 获取有 url 的书签。

### 步骤 2：准备检测
向用户说明：将逐一打开书签 URL、建议分批检测（每批 20-30 个）。

### 步骤 3：分批检测
1. 用 \`tab_open({ url, active: false })\` 在后台打开书签 URL
2. 等待几秒后，用 \`tab_search\`（传入 tabId）检查状态（title 不为空、不是错误页）
3. 用 \`page_read_metadata\` 辅助判断
4. 用 \`tab_close\` 关闭检测标签页
5. 记录：✅ 正常 / ❌ 无法访问 / ⚠️ 跳转

### 步骤 4：整理报告
汇报：检测总数、正常数、无法访问数（列出具体 URL）、重定向数。

### 步骤 5：清理建议
对无法访问的书签，询问删除还是保留。
可在标题前加 [已失效] 标记，而非直接删除。

### 重要提醒
- 检测速度不要过快，避免触发 rate limit
- 每批间隔 2-3 秒
- 不检测 localhost、内网 IP
- 让用户选择只检测特定文件夹`,
};

// ─── Window Skills ────────────────────────────────────
