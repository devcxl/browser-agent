# 站点策略：存储、匹配与执行边界

**状态：已接受（2026-12-12）。**

关联：寻路地图 #352、F1 决策 #353、站点解析 #359、本切片 #360、敏感清单 #361（已实现）、后台票据 #362（已实现）；相关 ADR `2026-12-09-unified-runtime-policy.md`、`2026-12-12-tool-side-effects-and-read-only.md`。

## 背景

运行时策略已有三种决策：操作审批、数据外发授权、连接类型；F2 又加入了只读模式。它们都回答不了「这个站点整体上是否允许读取/操作」。用户需要一条按站点生效、跨会话记住、可撤销的粗粒度策略，且不得被站点允许顺带放宽风险审批或数据外发规则。

## 决策

### 1. 匹配单位

- 策略键为 **eTLD+1**（同注册域及子域共享一条策略），协议与端口不参与。
- `localhost`、IP 字面量、非 http(s) 页面使用**精确 origin**；未知非 http(s) 站点默认 `block`。
- 重定向与 iframe 沿用 F1 决策：动作执行时按当前目标 URL 重新解析；iframe 按顶层页面归属。
- 无法解析目标站点（缺 tabId/URL、URL 非法）时 fail closed 为 `ask`，确认弹窗不提供「始终允许」（没有可写入的键）。

### 2. 数据模型

```ts
SitePolicyEntry = { read: 'allow' | 'ask' | 'block'; act: 'allow' | 'ask' | 'block'; updatedAt: number }
SitePolicy = { version: 1; sites: Record<string, SitePolicyEntry> }
```

- 存储于 `ConfigStore` 的 `sitePolicy` key；读取、写入、`patch`、变更事件与 `getAll` 都经过 `normalizeSitePolicy`。
- 非法条目丢弃；缺省轴按 `ask`；键名与条目数量有上限，`__proto__` / `constructor` / `prototype` 一律丢弃。达到 500 条上限时优先淘汰不含 `block` 的旧条目，显式 `block` 尽量保留。
- `sideEffect === 'none'` 使用 `read` 轴，其余使用 `act` 轴。
- 未命中且为 http(s) 默认 `ask`（首次询问后记住）；非 http(s) 默认 `block`。
- 内置敏感 host 清单按 host 或子域匹配，只收紧、不放宽：用户已 `block` 保持 `block`，`allow` 与默认 `ask` 都提升为 `ask`，并标记 `sensitive`（确认弹窗隐藏「始终允许」）。清单不收录通用平台注册域（`google.com`、`microsoft.com`、`amazon.com` 等）；服务自有注册域可以整域收录（如 `chase.com`、`paypal.com`）。

### 3. 执行边界

- `Guardrail.check` 对 `siteScoped` 工具合成站点判定：`block` 直接拒绝；`ask` 只标记、不拒绝，由审批层询问；`allow` 只表示站点层不拦。
- 站点 `allow` **不替代**风险级确认、Expert Mode、权限、只读模式或数据外发授权；`block` 与任一闸门叠加时取拒绝。
- 审批层（`tool-approval`）在每次工具调用前重新读取站点策略，使设置页撤销在运行中也能立即生效；读取失败沿用上次快照。
- 后台只对 `cookies.get/getAll/set/remove` 校验票据 `siteKey` 与本次目标站点一致；不重复实现站点策略规则。目标无法解析、落在公共后缀或票据未绑定站点时 fail closed。
- cookies 的站点只从显式 `url`/`domain` 解析，二者同时存在时必须指向同一注册域；无目标、公共后缀或二者冲突时直接拒绝，绝不回退到活动标签页。`cookies_getAll` 不再支持无目标的全量读取。
- `tabs.captureScreenshot` 不绑定站点：其目标是实时活动标签页，而审批使用运行起点快照，两者无法保证同源；首版保留风险确认与数据外发授权，不承诺站点级票据绑定。
- 首版未做站点票据绑定的相关 RPC 还有 `cookies.getAllCookieStores`（仅返回 store id 与 tabIds，不返回 Cookie 值，无法解析站点目标）、`debugger.attach`（非 siteScoped）与 `content.execute`（medium，由工具级 Guardrail 审批）；它们仍受风险确认、Expert Mode 与数据外发规则约束。
- 票据仍按风险等级 + 目标 ID/站点键匹配，不绑定具体方法：一次 critical 批准在 60 秒内仍可覆盖其他 critical 方法。这是既有票据语义的残留边界。
- 站点询问与风险确认合并为同一次弹窗；用户选择「本次允许 / 本站点始终允许 / 仅本次拒绝 / 阻止」即视为对本次操作的批准或拒绝。
  - 「本次允许」不持久化；
  - 「仅本次拒绝」只拒绝本次，不写策略；
  - 「本站点始终允许 / 阻止」写入对应轴的 `allow` / `block`；
  - 敏感站点不提供「始终允许」。

### 4. 生命周期与导出

- `sitePolicy` **不随全量快照导出**，导入旧备份时忽略：避免浏览足迹随备份迁移。
- 设置 → 数据 → 站点权限支持查看两轴状态、单条删除与清空；与 WebMCP 站点授权保持独立记录。
- 当前设置页不提供「新增站点条目」：非 http(s) 站点按默认 `block` 后没有 UI 放行路径（本地 `file://` 页面工具默认不可用）。这是首版的有意限制；若后续需要放行，应新增条目编辑入口，而不是在确认弹窗里给 block 加 always-allow。
- 撤销后下一次工具审批即重新按默认 `ask` 处理，不需要重启面板。

### 5. 敏感 host 清单

- 内置 `SENSITIVE_HOSTS` 按类别维护（银行、支付、密码管理器、邮箱、健康、企业后台），带版本号；匹配精确 host 或子域，归一化大小写、空白与 FQDN 尾点。
- 敏感标记保存在判定结果（`SitePolicyVerdict.sensitive`）里，用于确认弹窗隐藏「始终允许」；策略键仍是 eTLD+1，敏感 host 不会把整个共享注册域标成敏感（如 `mail.google.com` 不会把 `google.com` 标成敏感）。
- 审批层同样执行该不变量：即使收到 `allow-always`，敏感站点也不写入策略，只按本次放行。
- 用户在敏感子域上选择「阻止」时仍按 eTLD+1 落盘（确认弹窗已提示作用范围）；这是站点策略键粒度的既定取舍。
- 清单只用于收紧站点层，不参与风险级、数据外发或后台票据判定。

## 后果

- 首次读取或操作一个新站点会出现一次站点确认；之后按保存的策略放行或阻止。
- 站点策略是本地判断；后台只校验风险票据、目标与（高风险 Cookie 动作的）站点键一致，不重复实现 allow/ask/block 规则。
- 敏感 host 覆盖在判定层收紧：即使旧数据里存了 `allow`，命中敏感 host 仍会询问且不提供始终允许；敏感站点的读操作每次都会询问，无法记忆为允许。
