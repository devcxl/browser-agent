# 统一运行时策略回归矩阵

关联：#288、#301、#302、#316、#317、#318；寻路地图 #299；相关 PR：#320、#321、#333。

## 目标

把 #288 的三条验收映射到可执行测试与人工检查，作为策略变更的固定回归清单。

## 自动回归

| 场景                         | 期望                                                                               | 覆盖位置                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 高风险动作无用户确认         | 不执行                                                                             | `src/agent/__tests__/tool-loop-adapter.test.ts`（toolApproval 风险映射）                      |
| 本地连接不自动批准高风险     | 仍要求确认                                                                         | 同一文件的 high + 本地连接用例                                                                |
| 用户拒绝审批                 | 不执行                                                                             | 同一文件的 denied 用例                                                                        |
| 远程 sensitive 无授权        | 不发送模型请求                                                                     | 同一文件「数据外发发送时策略」                                                                |
| 授权后发送                   | 原始 sensitive 允许，critical 字段仍剥离                                           | `src/guardrail/__tests__/guardrail.test.ts` + `policy.test.ts`                                |
| critical 远程                | 始终拒绝（即使有授权）                                                             | 同一组测试                                                                                    |
| 切换 Provider                | 旧授权不复用，重新请求                                                             | `tool-loop-adapter.test.ts` 其他 Provider 授权用例                                            |
| 历史回放/摘要                | 按当前 Provider 的会话敏感级重新评估                                               | `src/agent/__tests__/data-egress.test.ts` + adapter 数据外发用例                              |
| 后台票据缺失/过期/目标不匹配 | `POLICY_DENIED`，动作不执行                                                        | `src/background/__tests__/rpc-policy.test.ts`                                                 |
| 后台票据站点与目标不一致     | `POLICY_DENIED`，动作不执行；无目标/公共后缀/url-domain 冲突的 Cookie 读取直接拒绝 | `src/background/__tests__/rpc-policy.test.ts`（cookies 站点用例）                             |
| 内容脚本连接 chat-agent      | 拒绝，不注册消息处理器                                                             | `src/background/__tests__/background-init.test.ts`                                            |
| 后台方法覆盖                 | 所有注册 RPC 方法都有策略                                                          | `background-init.test.ts` 策略覆盖用例                                                        |
| 旧 Provider 配置             | `isLocalTrusted` → `isLocal`/legacy 提示；sttModel → ASR Provider                  | `src/provider/__tests__/provider-config.test.ts`、`src/shared/__tests__/asr-settings.test.ts` |
| 全量快照                     | 不含 providers/Jev/ASR 密钥；保留会话敏感授权与敏感级                              | `src/shared/__tests__/data-transfer-snapshot.test.ts`                                         |
| i18n                         | 中英 key 集合一致                                                                  | `src/entrypoints/sidepanel/__tests__/i18n.test.tsx`                                           |
| 全量门禁                     | typecheck / lint / test / coverage / pre-release                                   | `npm run pre-release`                                                                         |

## 人工检查

- 真实 Provider 切换后首次发送：必须出现会话级授权弹窗；批准后再次发送不再弹。
- 在设置 → 数据中撤销授权后，再次发送必须重新弹授权。
- 后台缺少票据、票据过期或目标 ID 不匹配时，工具必须失败而不是执行。
- 在站点 A 批准的 cookies 票据不能在站点 B 复用，必须被拒绝；Cookie 读取缺少 `url`/`domain`、目标是公共后缀或 url/domain 冲突时必须拒绝。
- `page_take_screenshot` 首版不做站点票据绑定，仍依赖风险确认与数据外发授权（见 `docs/adr/2026-12-12-site-policy.md`）。
- Chrome/Firefox manifest 不因本切片新增数据类别；ASR 音频外发在 #329 单独复审 Firefox `data_collection_permissions` 与 #246 ADR。
- 公开说明（`PRIVACY.md`、Provider 设置、授权弹窗）与实际外发规则一致。

## 已知边界

- 旧摘要/旧工具结果缺少敏感标记时按 sensitive 处理（#235 限制，不重写旧摘要）。
- 高风险动作的最终用户确认仍在 sidepanel；后台票据是执行侧的第二道闸门，不替代 UI 确认。
- 后台方法策略以「使用该方法的最高风险工具」为准；`content.execute` 等共享方法保持 medium，由 sidepanel 的 Guardrail 做工具级审批。
- 审批票据按风险等级、目标 ID 与（Cookie 动作的）站点键匹配，不绑定具体方法；一次批准在 60 秒 TTL 内可覆盖同风险的其他方法（已知边界，后续可加方法/副作用轴绑定）。
