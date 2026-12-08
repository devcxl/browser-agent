# 统一运行时策略：分离操作审批、数据外发授权与连接类型

**状态：已接受（2026-12-09）。**

关联：#288（设计）、#198、#235、#246；寻路地图 #299；盘问工单 #301。

## 背景

当前实现把三种不同决策混在 `ProviderConfig.isLocalTrusted` 一个布尔值上：

- 高风险工具调用自动放行（操作审批）；
- 关闭工具结果的敏感度过滤，连 critical 数据也允许发给该 Provider（数据外发）；
- UI 文案把它描述为「允许发送敏感数据」（数据授权）。

同时：

- 会话的 `sensitiveDataGranted` 从未读入运行时，`sessionGrants.sensitiveDataAllowed` 在 `ToolLoopAdapter` 中硬编码为 `false`；
- 工具结果只在执行时过滤一次，历史回放与摘要按原样发送；切换 Provider 后可复用旧 Provider 下的原始敏感结果；
- 后台 JSON-RPC 只按方法名路由，没有授权复核；`chat-agent` 端口也不校验发送方是否为扩展页面。

这使「本地」「可信」「允许外发敏感数据」「允许执行高风险动作」四个语义互相替代，无法回答「这条数据能不能发给这个目的地」和「这个动作是否经过用户确认」。

## 决策

### 1. 三个独立概念

- **操作审批**：某个工具调用是否允许执行，取决于风险等级、目标对象、权限与 Expert Mode。用户确认是唯一来源；连接类型或数据授权不得自动批准。
- **数据外发授权**：某类数据是否可以发送到某个目的地。按 `(conversationId, providerId)` 记录；远程目的地发送 sensitive 数据必须获得显式授权；critical 永远不发送到远程。
- **连接类型**：Provider 端点是本地（loopback/私网）还是远程。只参与数据规则，不参与操作审批。

`isLocalTrusted` 不再作为运行时概念；Provider 配置改为 `isLocal`，数据授权单独存放于会话。

### 2. 授权语义

- 授权 = 允许原始敏感数据发给该远程 Provider；不再对已授权字段做二次占位符替换。
- critical 工具与 critical 字段对远程永久禁止，即使已授权。
- 未知/缺失的敏感级别按 critical 处理（fail closed）。

### 3. 发送时执行

每次构建模型上下文（主对话、摘要生成、历史回放）都按**当前** Provider 执行同一策略：

- 工具结果保存 `sensitivityMap` 与计算出的敏感级；摘要保存 `summarySensitivity`（所含消息的最高级）。
- 无法分类的正文（用户/助手文本）按会话已有最高敏感级处理；会话一旦包含 sensitive 工具结果，正文也视为 sensitive。
- 远程且未授权：阻止本次发送并请求授权；critical：拒绝并说明原因。
- 切换 Provider 后按新 Provider 重新评估，不复用旧 Provider 的授权。

### 4. 执行点

- **Sidepanel**：工具审批、结果过滤、每条模型请求前的数据策略。这里是数据外发的唯一出口。
- **Background**：对高风险 RPC 方法执行前复核授权与目标；`chat-agent` 端口只接受扩展自身页面（拒绝带 `sender.tab` 的内容脚本）。高风险方法需要 sidepanel 在用户确认后换取的短期审批票据，票据绑定方法、参数摘要、目标 ID 与过期时间；后台校验并一次性消费。
- 两侧共享同一策略模块；后台不重复实现规则，只负责执行点与票据校验。

### 5. 迁移

- 旧 `isLocalTrusted=true`：若端点确为 loopback/私网，迁移为 `isLocal=true`；否则保留为一次性 `legacyTrusted` 提示，在该会话首次向该远程 Provider 发送敏感数据时请求一次显式授权，不静默扩大权限。
- 会话旧字段 `sensitiveDataGranted` 从未生效，不迁移为授权；新字段按 `(providerId, grantedAt)` 记录。
- 旧数据缺失敏感标记时按会话最高级处理；不重写旧摘要。

### 6. 失败语义

- 未知风险等级、未知敏感级、缺失策略上下文、票据不匹配：拒绝执行/拒绝发送。
- 后台复核失败不降级到「直接执行」。

## 影响

- Provider 设置 UI 从「本地可信」改为「本地连接」，并解释它只影响数据规则；敏感数据授权改为会话级、按 Provider 的一次性确认，可在数据设置中撤销。
- `PRIVACY.md` 与 i18n 需说明「授权后原始敏感数据会离开设备；critical 永不外发」。
- 现有 `sensitiveDataGranted`、`isLocalTrusted` 的测试与调用点需要迁移；工具审批不再因 Provider 自动放行。
- 新增回归：拒绝时不执行、切换 Provider 重新评估、历史回放/摘要不泄漏、后台拒绝伪造票据。

## 备选方案

- **保留单一 `isLocalTrusted`**：改动小，但继续把连接类型、数据授权与操作审批混在一起，不满足 #288。
- **会话绑定 Provider**：最安全，但切换 Provider 必须新建/清空会话，用户体验代价高。
- **只重过滤工具结果**：实现最小，但摘要与正文仍可能携带敏感内容。
- **字段级勾选授权**：粒度最细，但设置与发送策略复杂度最高；首版不做。

## 实施切片

1. [三概念策略模型、Provider 配置迁移与会话授权结构](https://github.com/devcxl/browser-agent/issues/302)。
2. [数据外发授权、来源标记与发送时策略](https://github.com/devcxl/browser-agent/issues/316)。
3. [后台 RPC 策略复核与审批票据](https://github.com/devcxl/browser-agent/issues/317)。
4. [隐私说明、授权撤销入口与统一策略回归矩阵](https://github.com/devcxl/browser-agent/issues/318)。
