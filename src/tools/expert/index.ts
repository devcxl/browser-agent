import type { IJsonRpcClient, ToolDefinition } from '@/shared/types';
import type { BrowserType } from '@/shared/capabilities';
import type { ExpertApiDomain } from '@/shared/types/storage';
import { isExpertDomainSupported } from '@/shared/capabilities';
import { createManagementListTool, createManagementSetTool } from './management-tools';
import { createPrivacyReadTool, createPrivacySetTool } from './privacy-tools';
import { createProxyReadTool, createProxySetTool, createProxyClearTool } from './proxy-tools';
import {
  createDebuggerListTool,
  createDebuggerAttachTool,
  createDebuggerDetachTool,
} from './debugger-tools';
import { createDnrListTool, createDnrAddTool, createDnrRemoveTool } from './dnr-tools';

/**
 * 创建 Expert 工具；按浏览器能力过滤不支持的域。
 * 未注册的工具不会出现在模型工具列表中，设置页也不应展示对应开关。
 */
export function createExpertTools(
  rpc: IJsonRpcClient,
  browserType: BrowserType = 'chrome',
): ToolDefinition[] {
  const tools = [
    // Management
    createManagementListTool(rpc),
    createManagementSetTool(rpc),

    // Privacy
    createPrivacyReadTool(rpc),
    createPrivacySetTool(rpc),

    // Proxy
    createProxyReadTool(rpc),
    createProxySetTool(rpc),
    createProxyClearTool(rpc),

    // Debugger
    createDebuggerListTool(rpc),
    createDebuggerAttachTool(rpc),
    createDebuggerDetachTool(rpc),

    // DeclarativeNetRequest
    createDnrListTool(rpc),
    createDnrAddTool(rpc),
    createDnrRemoveTool(rpc),
  ];

  return tools.filter(
    (tool) =>
      !tool.expertSwitch ||
      isExpertDomainSupported(tool.expertSwitch as ExpertApiDomain, browserType),
  );
}
