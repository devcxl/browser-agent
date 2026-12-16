import type { IJsonRpcClient } from '@/shared/types/jsonrpc';
import type { ToolDefinition, ToolResult } from '../../shared/types';
import { createPageGetContentTool } from './page-get-content';
import { createPageGetSelectionTool } from './page-get-selection';
import { createPageGetMetadataTool } from './page-get-metadata';
import { createPageGetMarkdownTool } from './page-get-markdown';
import { createPageReadManyTool } from './page-read-many';
import { createPageViewMarkdownTool } from './page-view-markdown';
import { createPageGetScreenshotTool } from './page-get-screenshot';
import { createPageSimulateClickTool } from './page-simulate-click';
import { createPageSnapshotTool } from './page-snapshot';
import { createPageScrollTool } from './page-scroll';
import { createPageTypeTool } from './page-type';
import { createPageSelectTool } from './page-select';
import { createPagePressKeyTool } from './page-press-key';
import { createPageHoverTool } from './page-hover';
import { createPageWaitTool } from './page-wait';
import { createPageNavigateTool, createPageHistoryTool } from './page-navigation';

export function createPageTools(
  executeFn: (params: Record<string, unknown>) => Promise<ToolResult>,
  rpc?: IJsonRpcClient,
): ToolDefinition[] {
  return [
    createPageGetContentTool(executeFn),
    createPageGetSelectionTool(executeFn),
    createPageGetMetadataTool(executeFn),
    createPageGetMarkdownTool(executeFn),
    createPageReadManyTool(executeFn, rpc),
    createPageSnapshotTool(executeFn),
    createPageSimulateClickTool(executeFn),
    createPageScrollTool(executeFn),
    createPageTypeTool(executeFn),
    createPageSelectTool(executeFn),
    createPagePressKeyTool(executeFn),
    createPageHoverTool(executeFn),
    createPageWaitTool(executeFn),
    createPageNavigateTool(executeFn, rpc),
    createPageHistoryTool(executeFn, rpc),
    ...(rpc ? [createPageViewMarkdownTool(rpc), createPageGetScreenshotTool(rpc)] : []),
  ];
}
