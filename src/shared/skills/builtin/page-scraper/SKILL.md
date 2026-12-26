---
name: page-scraper
description: "当用户想从当前页面提取结构化数据，如所有链接、表格、图片列表时使用"
license: MIT
metadata:
  category: cross
  builtin: "true"
  version: "1"
---

## 页面内容提取技能

你已激活"页面内容提取"技能。帮用户从页面中提取结构化信息。

### 步骤 1：确认提取目标
询问用户想提取：所有链接、表格数据、图片列表、联系方式、代码块、或全文 Markdown。

### 步骤 2：获取页面内容
1. 用 `tab_search` 确认当前活跃标签页
2. 用 `page_read_markdown` 获取 Markdown 版本
3. 用 `page_read_metadata` 获取元数据
4. 如需原文，用 `page_read_content` 获取 Readability 提取的内容

### 步骤 3：处理提取结果
- 链接：从 Markdown 解析 [text](url)，按域名分组
- 表格：识别 Markdown 表格语法（| col | col |）
- 图片：解析 ![alt](url)，列出 URL 和描述

### 步骤 4：展示和保存
1. 在对话中展示结构化结果
2. 询问是否需要导出：用 `page_view_markdown` 在新标签页展示，或用 `clipboard_write` 复制到剪贴板

### 重要提醒
- 过滤页面内导航链接（#锚点）
- 超大页面提醒用户结果可能很长
- 链接保持原始 URL
