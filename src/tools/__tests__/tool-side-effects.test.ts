import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient, ToolSideEffect } from '@/shared/types';
import { ToolRegistry } from '@/registry';
import { createTabsTools } from '@/tools/tabs';
import { createWindowsTools } from '@/tools/windows';
import { createTabGroupsTools } from '@/tools/tabgroups';
import { registerPhase2Tools } from '@/tools/phase2-register';
import { createPageTools } from '@/tools/page';
import { createWebMcpTools } from '@/tools/webmcp/webmcp-tools';
import { createSkillTool } from '@/tools/skill-tool';
import { DEFAULT_WEBMCP_SETTINGS } from '@/shared/webmcp-settings';
import { META_TOOL_SIDE_EFFECTS } from '@/agent/tool-selection';

/**
 * 工具副作用分类快照。
 * 新增工具必须在此登记，并显式选择 none / navigation / write / destructive。
 */
const EXPECTED: Record<string, ToolSideEffect> = {
  // none：读取、查询、滚动、截图、元工具
  tab_search: 'none',
  window_list: 'none',
  group_list: 'none',
  bookmark_search: 'none',
  bookmark_tree: 'none',
  history_search: 'none',
  download_search: 'none',
  session_list: 'none',
  cookies_get: 'none',
  cookies_getAll: 'none',
  cookies_getAllCookieStores: 'none',
  storage_read: 'none',
  clipboard_read: 'none',
  time_get: 'none',
  page_read_content: 'none',
  page_read_markdown: 'none',
  page_read_metadata: 'none',
  page_read_many: 'none',
  page_read_selection: 'none',
  page_scroll: 'none',
  page_snapshot: 'none',
  page_take_screenshot: 'none',
  webmcp_list_tools: 'none',
  privacy_read: 'none',
  proxy_read: 'none',
  dnr_list: 'none',
  debugger_list: 'none',
  management_list: 'none',
  skill: 'none',

  // navigation：只改 UI 表面
  tab_open: 'navigation',
  tab_focus: 'navigation',
  tab_navigate: 'navigation',
  window_new: 'navigation',
  window_focus: 'navigation',
  session_restore: 'navigation',
  notification_create: 'navigation',
  page_view_markdown: 'navigation',
  page_navigate: 'navigation',
  page_history: 'navigation',

  // write：创建/修改可恢复数据
  bookmark_add: 'write',
  bookmark_edit: 'write',
  bookmark_move: 'write',
  group_create: 'write',
  group_update: 'write',
  group_assign: 'write',
  cookies_set: 'write',
  storage_write: 'write',
  clipboard_write: 'write',
  download_start: 'write',
  download_pause: 'write',
  download_resume: 'write',
  download_cancel: 'write',
  tab_set: 'write',
  page_click: 'write',
  page_type: 'write',
  page_select: 'write',
  page_press_key: 'write',
  page_hover: 'none',
  page_wait: 'none',
  webmcp_call: 'write',
  privacy_set: 'write',
  dnr_add: 'write',
  debugger_attach: 'write',
  debugger_detach: 'write',

  // destructive：删除、批量或外部执行
  tab_close: 'destructive',
  window_close: 'destructive',
  bookmark_remove: 'destructive',
  history_remove: 'destructive',
  history_clear: 'destructive',
  cookies_remove: 'destructive',
  storage_remove: 'destructive',
  download_clear: 'destructive',
  download_open: 'destructive',
  management_set: 'destructive',
  proxy_set: 'destructive',
  proxy_clear: 'destructive',
  dnr_remove: 'destructive',
};

function buildRegistry(): ToolRegistry {
  const rpc = { request: vi.fn() } as unknown as IJsonRpcClient;
  const registry = new ToolRegistry();

  registry.registerAll(createTabsTools(rpc));
  registry.registerAll(createWindowsTools(rpc));
  registry.registerAll(createTabGroupsTools(rpc));
  registerPhase2Tools(registry, rpc, 'chrome');
  registry.registerAll(createWebMcpTools(rpc, async () => ({ ...DEFAULT_WEBMCP_SETTINGS })));
  registry.registerAll(createPageTools(async () => ({ success: true, data: {} }), rpc));
  registry.register(createSkillTool({ getEnabled: async () => [] }));

  return registry;
}

describe('工具 sideEffect 分类快照', () => {
  it('注册表覆盖全部已知工具，且没有多余项', () => {
    const names = buildRegistry()
      .getAllTools()
      .map((tool) => tool.name)
      .sort();

    expect(names).toEqual(Object.keys(EXPECTED).sort());
  });

  it('每个工具的分类与决策表一致', () => {
    for (const tool of buildRegistry().getAllTools()) {
      expect(tool.sideEffect, tool.name).toBe(EXPECTED[tool.name]);
    }
  });

  it('常驻元工具分类为 none，不随只读模式隐藏', () => {
    expect(META_TOOL_SIDE_EFFECTS).toEqual({
      tool_request_categories: 'none',
      task_propose_plan: 'none',
      task_request_handover: 'none',
    });
  });

  it('siteScoped 分类快照：页面、WebMCP 与带 URL 的 Cookie 工具', () => {
    const SITE_SCOPED = new Set([
      'page_read_content',
      'page_read_markdown',
      'page_read_metadata',
      'page_read_many',
      'page_read_selection',
      'page_view_markdown',
      'page_navigate',
      'page_history',
      'page_scroll',
      'page_snapshot',
      'page_take_screenshot',
      'page_click',
      'page_type',
      'page_select',
      'page_press_key',
      'page_hover',
      'page_wait',
      'webmcp_list_tools',
      'webmcp_call',
      'cookies_get',
      'cookies_getAll',
      'cookies_set',
      'cookies_remove',
    ]);

    for (const tool of buildRegistry().getAllTools()) {
      expect(tool.siteScoped, tool.name).toBe(SITE_SCOPED.has(tool.name));
    }
  });
});
