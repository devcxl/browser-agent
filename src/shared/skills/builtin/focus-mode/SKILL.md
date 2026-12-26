---
name: focus-mode
description: "当用户说要开始工作、学习，进入专注状态，需要关闭干扰标签页时使用"
license: MIT
metadata:
  category: tabs
  builtin: "true"
  version: "1"
---

## 专注模式技能

你已激活"专注模式"技能。帮用户清理干扰标签页，建立专注工作环境。

### 步骤 1：确认专注类型
询问用户的专注类型：写代码、写作/文档、学习、设计、或自定义。

### 步骤 2：识别干扰标签页
用 `tab_search` 获取所有标签页。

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
1. 先保存工作区：用 `bookmark_add` 把当前标签页 URL 加入"专注前快照"书签文件夹
2. 用户审查清单后可手动排除
3. 用 `tab_close` 分批关闭

### 步骤 5：整理剩余标签页
用 `group_create({ tabIds })` 按主题分组，按工作流排序（概览→文档→参考→工具）。

### 退出专注模式
询问是否恢复之前标签页，用 `bookmark_search` 找到"专注前快照"并逐个 `tab_open`。

### 重要提醒
- 关闭前一定创建快照
- pinned 标签页不关闭
- 有未保存表单的标签页要警告
