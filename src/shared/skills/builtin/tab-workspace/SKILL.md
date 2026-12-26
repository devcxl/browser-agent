---
name: tab-workspace
description: "当用户想保存当前工作状态以便后续恢复，或在不同工作任务间切换时使用"
license: MIT
metadata:
  category: tabs
  builtin: "true"
  version: "1"
---

## 工作区快照技能

你已激活"工作区快照"技能。请按以下步骤操作：

### 确认意图
先确认用户想：保存工作区、恢复工作区、还是列出所有工作区？

### 保存工作区
1. 用 `tab_search` 获取当前窗口所有标签页
2. 用 `bookmark_add` 在"工作区"书签文件夹下创建"日期 + 用途"子文件夹，把 URL 加入书签
3. 汇报保存的标签页数量

### 恢复工作区
1. 先问在当前窗口还是新窗口打开
2. 用 `bookmark_search` 找到对应的工作区书签文件夹
3. 用 `tab_open` 逐个打开其中的 URL
4. 汇报恢复的标签页数

### 列出工作区
1. 用 `bookmark_search` 搜索"工作区"书签文件夹
2. 展示：名称—标签页数—保存时间

### 重要提醒
- 工作区名称简短有意义
- 浏览器原生的最近关闭恢复（session_list / session_restore）只覆盖最近关闭的项目，不能替代书签快照
