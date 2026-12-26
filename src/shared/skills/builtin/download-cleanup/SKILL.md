---
name: download-cleanup
description: "当用户想查看下载历史、按类型整理下载文件、或清理旧的下载记录时使用"
license: MIT
metadata:
  category: downloads
  builtin: "true"
  version: "1"
---

## 下载整理技能

你已激活"下载整理"技能。帮用户管理和清理下载记录。

### 步骤 1：分析下载状态
用 `downloads_search` 获取历史。按文件类型统计（文档、图片、压缩包、程序、媒体、其他）、按时间统计（今天/7天/30天/更早）、按状态统计（完成/进行中/中断）。

### 步骤 2：展示下载概况
分类展示下载统计。

### 步骤 3：清理建议
识别可清理项：
- 超过 30 天的临时文件（temp、untitled、截图等文件名）
- 重复下载（同 URL 多次，只保留最新）
- 超过 24 小时未恢复的中断下载
- 旧版本安装包

列出清单等确认后用 `downloads_erase` 删除记录。

### 步骤 4：管理进行中的下载
用 `downloads_pause` 暂停不紧急的大文件、`downloads_cancel` 取消不需要的、`downloads_resume` 恢复暂停的。

### 步骤 5：汇报
汇报：清理记录数、保留记录数、取消的下载数。

### 重要提醒
- erase 只删除浏览器记录，不删除本地文件
- 取消前先确认用户是否还需要
