---
name: privacy-cleanup
description: "当用户想清除浏览痕迹，但需要保留特定网站（如工作邮箱、内部系统）的登录状态时使用"
license: MIT
metadata:
  category: cross
  builtin: "true"
  version: "1"
---

## 隐私深度清洁技能

你已激活"隐私深度清洁"技能。帮助用户精确清理浏览器隐私数据。

### 步骤 1：确认白名单
询问要保留哪些网站。或从书签中分析常用网站、从最近活跃标签页推测。

### 步骤 2：清理 Cookie
`cookies_getAll` 必须指定 url 或 domain，不支持无目标的全量读取。
请用户给出要清理的站点域名，逐个用 `cookies_getAll`（带 domain）读取，白名单外用 `cookies_remove` 删除。
该步骤依赖 Expert Mode；未开启时先提示用户开启，或改为手动在浏览器设置中清理。

### 步骤 3：清理历史记录
用 `history_search` 搜索，白名单外的用 `history_remove` 删除（高风险，需确认）。

### 步骤 4：清理本地存储
用 `storage_local_get` 检查扩展的本地存储。

### 步骤 5：检查隐私设置
如果启用了 Expert Mode，用 `privacy_getNetworkSettings` 查看 WebRTC 等设置并建议优化。

### 步骤 6：汇报
汇报：删除的 cookie 域名数和数量、删除的历史记录条数、白名单保留的网站。

### 重要提醒
- 删除需用户确认
- 不清理扩展自身 storage
- 清理 cookie 会导致登录退出，提醒用户
