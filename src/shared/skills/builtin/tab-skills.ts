import type { SkillDef } from './types';

export const tabCleanup: SkillDef = {
  name: 'tab-cleanup',
  description: '当用户抱怨标签页太多、太乱，或想清理重复和长时间未使用的标签页时使用',
  source: 'builtin:tabs',
  resources: [],
  prompt: `## 标签页大扫除技能

你已激活"标签页大扫除"技能。请按以下步骤整理用户的标签页：

### 步骤 1：获取全部标签页
使用 \`tab_search\` 获取所有打开的标签页，关注字段：url、title、id、lastAccessed。

### 步骤 2：查找重复标签页
找出所有 URL 重复的标签页，每组只保留一个（优先保留最早打开或正活跃的），其余标记为可关闭。

### 步骤 3：识别闲置标签页
找出 lastAccessed 超过 24 小时的标签页。

### 步骤 4：归档闲置标签页
先用 \`bookmark_add\` 将其加入书签（建议放在"归档标签页"文件夹下），再用 \`tab_close\` 关闭。

### 步骤 5：关闭重复标签页
使用 \`tab_close\` 分批关闭重复标签页，每步需用户确认。

### 步骤 6：汇报结果
汇报：扫描总数、关闭的重复数、归档的闲置数、剩余标签页数。

### 重要提醒
- 不关闭 pinned 标签页
- 不关闭有未保存表单的标签页
- 先列出操作清单，用户确认后再执行`,
};

export const tabSorter: SkillDef = {
  name: 'tab-sorter',
  description: '当用户想把标签页按网站分类整理、创建标签组时使用',
  source: 'builtin:tabs',
  resources: [],
  prompt: `## 智能标签分组技能

你已激活"智能标签分组"技能。请按以下步骤整理标签页分组：

### 步骤 1：获取全部标签页
使用 \`tab_search\` 获取当前窗口中所有标签页。

### 步骤 2：分析域名分布
从每个标签页的 url 中提取域名（hostname），统计每个域名下的标签页数量。

### 步骤 3：决策分组策略
- 单域名 ≥ 3 个：独立成组
- 单域名 1-2 个：归入对应大类（AI 工具、社交媒体、开发工具、视频等），否则归入"其他"
- 同产品线（如 github.com + github.io）合并为一个分组

### 步骤 4：创建标签组
使用 \`group_create({ tabIds })\` 为每组创建标签组，设置有意义的标题和不同颜色。

### 步骤 5：汇报
汇报：标签页总数、创建的标签组数、每组包含的网站、未分组标签页。

### 重要提醒
- 标签组名称简短有意义
- 不重新分组已分组的标签页（检查 groupId）
- 无 url 的标签页放入"空白页"分组`,
};

export const tabWorkspace: SkillDef = {
  name: 'tab-workspace',
  description: '当用户想保存当前工作状态以便后续恢复，或在不同工作任务间切换时使用',
  source: 'builtin:tabs',
  resources: [],
  prompt: `## 工作区快照技能

你已激活"工作区快照"技能。请按以下步骤操作：

### 确认意图
先确认用户想：保存工作区、恢复工作区、还是列出所有工作区？

### 保存工作区
1. 用 \`tab_search\` 获取当前窗口所有标签页
2. 用 \`bookmark_add\` 在"工作区"书签文件夹下创建"日期 + 用途"子文件夹，把 URL 加入书签
3. 汇报保存的标签页数量

### 恢复工作区
1. 先问在当前窗口还是新窗口打开
2. 用 \`bookmark_search\` 找到对应的工作区书签文件夹
3. 用 \`tab_open\` 逐个打开其中的 URL
4. 汇报恢复的标签页数

### 列出工作区
1. 用 \`bookmark_search\` 搜索"工作区"书签文件夹
2. 展示：名称—标签页数—保存时间

### 重要提醒
- 工作区名称简短有意义
- 浏览器原生的最近关闭恢复（session_list / session_restore）只覆盖最近关闭的项目，不能替代书签快照`,
};

export const tabRescue: SkillDef = {
  name: 'tab-rescue',
  description: '当用户打开标签页过多（超过40个）、浏览器变得混乱难以管理时使用',
  source: 'builtin:tabs',
  resources: [],
  prompt: `## 标签页过载救援技能

你已激活"标签页过载救援"技能。按优先级抢救：

### 步骤 1：全局扫描
用 \`tab_search\` 获取所有标签页，统计总数、各窗口分布、pinned 数和重复 URL 数。

### 步骤 2：去重（最高优先级）
找出所有 URL 重复的标签页，每组保留 1 个（优先保留活跃窗口中、最近访问的、有表单状态的）。用 \`tab_close\` 关闭其余。

### 步骤 3：休眠闲置标签页（中等优先级）
对 lastAccessed 超过 12 小时的标签页：
1. 用 \`bookmark_add\` 保存到"休眠标签页"书签文件夹
2. 用 \`tab_close\` 关闭
分批处理，每批不超过 20 个。

### 步骤 4：分组整理剩余标签页（低优先级）
用 \`group_create({ tabIds })\` 按域名分组。

### 步骤 5：汇报
汇报：原始数、关闭的重复数、归档的闲置数、剩余活跃数、创建的标签组数。

### 重要提醒
- pinned 标签页不操作
- 有播放中媒体的标签页不关闭
- 每步需用户确认`,
};

export const focusMode: SkillDef = {
  name: 'focus-mode',
  description: '当用户说要开始工作、学习，进入专注状态，需要关闭干扰标签页时使用',
  source: 'builtin:tabs',
  resources: [],
  prompt: `## 专注模式技能

你已激活"专注模式"技能。帮用户清理干扰标签页，建立专注工作环境。

### 步骤 1：确认专注类型
询问用户的专注类型：写代码、写作/文档、学习、设计、或自定义。

### 步骤 2：识别干扰标签页
用 \`tab_search\` 获取所有标签页。

默认干扰源（除非用户明确保留）：
- 社交媒体：twitter.com、reddit.com、weibo.com
- 视频娱乐：youtube.com、bilibili.com、netflix.com
- 短视频：tiktok.com、douyin.com
- 新闻/购物：news.ycombinator.com、amazon.com、taobao.com

默认保留：
- 开发：github.com、stackoverflow.com、localhost
- 文档：docs.*、developer.mozilla.org
- 工作工具：notion.so、feishu.cn、linear.app
- 邮件：mail.google.com、outlook.com

### 步骤 3：生成关闭清单
按类别分组展示将被关闭的标签页。

### 步骤 4：确认并关闭
1. 先保存工作区：用 \`bookmark_add\` 把当前标签页 URL 加入"专注前快照"书签文件夹
2. 用户审查清单后可手动排除
3. 用 \`tab_close\` 分批关闭

### 步骤 5：整理剩余标签页
用 \`group_create({ tabIds })\` 按主题分组，按工作流排序（概览→文档→参考→工具）。

### 退出专注模式
询问是否恢复之前标签页，用 \`bookmark_search\` 找到"专注前快照"并逐个 \`tab_open\`。

### 重要提醒
- 关闭前一定创建快照
- pinned 标签页不关闭
- 有未保存表单的标签页要警告`,
};

// ─── Bookmark Skills ──────────────────────────────────
