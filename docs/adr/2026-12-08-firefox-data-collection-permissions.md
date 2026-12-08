# Firefox 数据收集声明采用实际外发类别，而非 `none`

**状态：已接受（2026-12-08）。**

## 背景

Firefox 140+ 要求扩展在 `browser_specific_settings.gecko.data_collection_permissions`
中声明其收集/传输到扩展与本地浏览器之外的数据类别。Mozilla 的定义明确覆盖
「由扩展传输给用户自行配置的服务」：即使开发者不接收数据，只要数据离开扩展或
本地浏览器，就属于声明范围。

Browser Agent 的核心流程会把以下内容发送到用户配置的 OpenAI 兼容 Provider：

- 聊天消息与助手回复（`personalCommunications`）
- 标签页标题/URL、历史记录（`browsingActivity`）
- 书签标题/URL（`bookmarksInfo`）
- 页面正文、Markdown、元数据、截图（`websiteContent`）
- 用户配置的 API Key（`authenticationInfo`）

此前 manifest 声明 `required: ["none"]`，与上述实际行为不一致，也可能误导安装
提示与 `about:addons` 的数据说明。

## 决策

Firefox manifest 声明上述五个必需类别；不再使用 `none`。开发者仍然不运营服务器、
不接收这些数据，`PRIVACY.md` 继续区分「开发者不收集」与「第三方服务接收」。

可选的 Jev 路由只发送当前聊天消息（已包含在 `personalCommunications`）和模型名，
不额外扩大数据类别，因此不新增可选权限；启用 Jev 仍由用户显式操作。

## 影响

- Firefox 安装提示会展示数据外发说明；这是准确披露的预期结果。
- `scripts/verify-manifest.sh` 把该声明纳入发布门槛，防止回退到 `none`。
- 若未来新增外发类别（如位置、财务信息），必须同步更新 manifest、隐私政策与
  本 ADR；不得用提示词或设置页文案替代 manifest 声明。
- Chrome Web Store 的隐私披露仍以 `PRIVACY.md` 为准，本次不改变 Chrome 权限。

## 备选方案

- **保留 `none`**：与 Mozilla 定义冲突，且与实际外发行为不一致，不采用。
- **全部标为 optional 并在运行时请求**：会改变现有设置流程，且核心聊天功能本身
  依赖外发；对核心类别使用 required 更符合语义。Jev 属于可选功能，但其数据类别
  已被核心聊天覆盖，无需重复声明。
