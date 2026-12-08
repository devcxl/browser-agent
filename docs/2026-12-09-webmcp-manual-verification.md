# WebMCP 受控测试页与手工验收

关联：#296、#313、#314；决策见 `docs/adr/2026-12-09-webmcp-readonly-integration.md`。

## 前置条件

- Chrome 159+（API 自 146 dev trial、149 origin trial，157+ 官方示例要求）。
- 以 `--enable-features=WebMCP` 启动，或打开 `chrome://flags/#enable-webmcp-testing` 后重启。
- 扩展已构建：`npm run build:chrome`，并在 Chrome 中加载 `dist/chrome-mv3/`。
- 页面必须是可信来源（HTTPS 或 `http://localhost`）。

## 启动受控页

```bash
cd e2e/fixtures
python3 -m http.server 8765
# 打开 http://localhost:8765/webmcp.html
```

页面会注册：

| 工具             | 类型   | 用途                                    |
| ---------------- | ------ | --------------------------------------- |
| `get_page_info`  | 只读   | 返回标题、URL、段落数                   |
| `count_words`    | 只读   | 入参 `{ text }`，返回词数               |
| `slow_read`      | 只读   | 5 秒延迟，用于验证 AbortSignal 取消     |
| `throw_error`    | 只读   | 立即抛错，用于验证异常结果              |
| `add_todo`       | 副作用 | `readOnlyHint: false`，扩展必须隐藏     |
| `get_extra_tool` | 只读   | 点击按钮动态注册，用于验证 `toolchange` |

## 验收步骤

1. **默认关闭**
   - 不开启「设置 → 数据 → WebMCP 实验功能」。
   - 让 Agent 调用 `webmcp_list_tools`，应返回「WebMCP 实验功能未启用」，且不读取页面。

2. **站点授权**
   - 开启开关但未添加 `http://localhost:8765`。
   - `webmcp_list_tools` 应返回 `authorized: false` 且 `tools: []`，提示未授权。
   - 添加该 origin 后重新调用，应只看到 4 个只读工具；`add_todo` 不出现。
   - 在设置中撤销 origin，再次调用恢复未授权。

3. **发现与执行**
   - `webmcp_list_tools` 返回 `get_page_info`、`count_words`、`slow_read`、`throw_error`。
   - `webmcp_call` 执行 `count_words`，入参 `{ "text": "a b c" }`，结果应为 `"3"`。
   - 确认弹窗展示页面目标与工具名；页面描述不得被当作批准。

4. **取消**
   - 执行 `slow_read` 后，在页面侧/扩展侧触发取消（关闭面板、切换运行或端口超时）。
   - 页面日志应出现开始但无完成；扩展返回「WebMCP 调用已取消」。

5. **异常结果**
   - 执行 `throw_error`，扩展应返回结构化失败（`success: false`），整轮对话不崩溃。

6. **动态工具与导航失效**
   - 点击「注册 get_extra_tool」，重新列取应包含该工具；点击「注销」后再次列取应消失。
   - 在已列取后刷新页面，再调用旧工具 id，应返回「页面工具已失效，请重新列出」，且不会执行新页面同名工具。

7. **无 API 降级**
   - 以不开启 flag 的 Chrome 打开同一页面，状态行应提示 `document.modelContext` 不存在。
   - 扩展页面工具应返回「当前页面不支持 WebMCP」，`page_read_*`、`tab_*` 等既有工具仍可用。

8. **Firefox**
   - 不承诺 WebMCP；Firefox 下仅保留既有工具，不出现 WebMCP 相关权限或报错。

## 自动化覆盖

| 场景                                                      | 测试                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| API 缺失、只读过滤、执行、取消、异常、结果截断、动态失效  | `src/content/__tests__/webmcp.test.ts`                                                              |
| 开关、站点授权、未授权拒绝、对象入参、取消兜底、preflight | `src/tools/webmcp/__tests__/webmcp-tools.test.ts`                                                   |
| origin 归一化、去重、设置读写                             | `src/shared/__tests__/webmcp-settings.test.ts`、`src/shared/storage/__tests__/config-store.test.ts` |
| 设置 UI 开关、添加/撤销/重复/非法 origin                  | `src/entrypoints/sidepanel/__tests__/DataSettingsSection.test.tsx`                                  |
| 开放式对象入参                                            | `src/shared/__tests__/json-schema-to-zod.test.ts`                                                   |
