import { describe, it, expect } from 'vitest';
import type { ToolResult } from '@/shared/types/tool';
import {
  buildEgressPreview,
  buildToolEgressPreview,
  categoryForToolName,
  countCriticalFields,
  filterCriticalFields,
} from '@/shared/policy';

const RESULT: ToolResult = {
  success: true,
  data: {
    title: 'Secret Title',
    token: 'super-secret-token',
    body: 'hello',
  },
  sensitivityMap: {
    title: 'sensitive',
    token: 'critical',
    body: 'low',
  },
};

function previewForResult() {
  return buildToolEgressPreview({
    tool: { name: 'page_read_content', resultSensitivity: 'sensitive' },
    result: RESULT,
    sourceUrl: 'https://example.com/a',
    providerId: 'remote-provider',
    providerName: 'Remote Provider',
    isLocal: false,
  });
}

describe('外发预览', () => {
  it('按工具映射类别，并统计 critical 剥离数量', () => {
    const preview = previewForResult();

    expect(preview.items).toHaveLength(1);
    expect(preview.items[0]).toMatchObject({
      category: 'page-content',
      toolName: 'page_read_content',
      sourceUrl: 'https://example.com/a',
      sensitivity: 'critical',
      criticalStripped: 1,
    });
    expect(preview.totalSensitive).toBe(1);
    expect(preview.totalCriticalStripped).toBe(1);
  });

  it('预览不包含字段名或字段值', () => {
    const serialized = JSON.stringify(previewForResult());

    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain('Secret Title');
    expect(serialized).not.toContain('token');
    expect(serialized).not.toContain('title');
  });

  it('criticalStripped 与 filterCriticalFields 的实际剥离数量一致', () => {
    const filtered = filterCriticalFields(RESULT);
    const filteredCount = Object.values(filtered.data as Record<string, unknown>).filter(
      (value) => value === '[critical data filtered]',
    ).length;

    expect(previewForResult().totalCriticalStripped).toBe(filteredCount);
  });

  it('low 项不进入预览；类别与汇总正确', () => {
    const preview = buildEgressPreview({
      providerId: 'p1',
      providerName: 'P1',
      isLocal: false,
      purpose: 'chat',
      items: [
        {
          category: 'tabs',
          toolName: 'tab_search',
          sensitivity: 'low',
        },
        {
          category: 'history',
          toolName: 'history_search',
          sensitivity: 'sensitive',
        },
        {
          category: 'cookies',
          toolName: 'cookies_get',
          sensitivity: 'critical',
          criticalStripped: 2,
        },
      ],
    });

    expect(preview.items.map((item) => item.category)).toEqual(['history', 'cookies']);
    expect(preview.totalSensitive).toBe(2);
    expect(preview.totalCriticalStripped).toBe(2);
  });

  it('工具名映射到稳定的类别', () => {
    expect(categoryForToolName('page_read_selection')).toBe('page-selection');
    expect(categoryForToolName('page_read_metadata')).toBe('page-metadata');
    expect(categoryForToolName('webmcp_call')).toBe('webmcp');
    expect(categoryForToolName('cookies_get')).toBe('cookies');
    expect(categoryForToolName('unknown_tool')).toBe('other');
  });

  it('所有工具前缀都映射到对应类别', () => {
    expect(categoryForToolName('page_read_content')).toBe('page-content');
    expect(categoryForToolName('page_read_markdown')).toBe('page-content');
    expect(categoryForToolName('page_snapshot')).toBe('page-content');
    expect(categoryForToolName('tab_search')).toBe('tabs');
    expect(categoryForToolName('history_search')).toBe('history');
    expect(categoryForToolName('bookmark_search')).toBe('bookmarks');
    expect(categoryForToolName('download_search')).toBe('downloads');
    expect(categoryForToolName('clipboard_read')).toBe('clipboard');
    expect(categoryForToolName('storage_read')).toBe('storage');
  });

  it('无 data 的结果不产生 charCount', () => {
    const preview = buildToolEgressPreview({
      tool: { name: 'page_read_content', resultSensitivity: 'sensitive' },
      result: { success: true },
      providerId: 'p1',
      providerName: 'P1',
      isLocal: false,
    });

    expect(preview.items[0]?.charCount).toBeUndefined();
    expect(preview.items[0]?.sourceUrl).toBeUndefined();
    expect(preview.items[0]?.criticalStripped).toBe(0);
  });

  it('countCriticalFields 对缺失字段的结果返回 0', () => {
    expect(countCriticalFields({ success: false })).toBe(0);
    expect(countCriticalFields({ success: true, data: { a: 1 } })).toBe(0);
    expect(countCriticalFields({ success: true })).toBe(0);
  });
});
