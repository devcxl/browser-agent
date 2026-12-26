---
name: bookmark-validator
description: "当用户怀疑书签链接已失效、想检查哪些书签打不开时使用"
license: MIT
metadata:
  category: bookmarks
  builtin: "true"
  version: "1"
---

## 死链检测技能

你已激活"死链检测"技能。请按以下步骤检测书签有效性：

### 步骤 1：获取所有书签
用 `bookmark_search` 或 `bookmark_tree` 获取有 url 的书签。

### 步骤 2：准备检测
向用户说明：将逐一打开书签 URL、建议分批检测（每批 20-30 个）。

### 步骤 3：分批检测
1. 用 `tab_open({ url, active: false })` 在后台打开书签 URL
2. 等待几秒后，用 `tab_search`（传入 tabId）检查状态（title 不为空、不是错误页）
3. 用 `page_read_metadata` 辅助判断
4. 用 `tab_close` 关闭检测标签页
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
- 让用户选择只检测特定文件夹
