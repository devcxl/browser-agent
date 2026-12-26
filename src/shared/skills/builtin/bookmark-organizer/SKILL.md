---
name: bookmark-organizer
description: "当用户书签栏杂乱无章、没有分类，想按类别整理书签时使用"
license: MIT
metadata:
  category: bookmarks
  builtin: "true"
  version: "1"
---

## 书签分类整理技能

你已激活"书签分类整理"技能。请按以下步骤整理书签：

### 步骤 1：获取书签树
用 `bookmark_tree` 获取完整书签结构。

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
1. 用 `bookmark_add` 创建分类文件夹
2. 用 `bookmark_move` 移动书签到对应文件夹

### 步骤 5：汇报
汇报：创建的文件夹、每个文件夹的书签数、无法归类的书签。

### 重要提醒
- 不移动用户自定义命名的文件夹
- 同域名超过 20 个书签建议细分
- 移动前展示完整方案，确认后执行
