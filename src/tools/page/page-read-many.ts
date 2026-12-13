import type { IJsonRpcClient, ToolDefinition, ToolResult } from '../../shared/types';

/** 多标签读取的硬预算：在工具层执行，不依赖模型自觉。 */
export const PAGE_READ_MANY_LIMITS = {
  maxTabs: 5,
  contentTotalChars: 8_000,
  contentPerTabChars: 2_000,
  metadataTotalChars: 4_000,
  metadataPerTabChars: 1_200,
  maxTitleChars: 200,
  maxUrlChars: 500,
} as const;

export const PAGE_READ_MANY_MODES = ['content', 'markdown', 'metadata'] as const;

export type PageReadManyMode = (typeof PAGE_READ_MANY_MODES)[number];

const MODE_METHODS: Record<PageReadManyMode, string> = {
  content: 'page.getContent',
  markdown: 'page.getMarkdown',
  metadata: 'page.getMetadata',
};

interface RpcTabInfo {
  id?: number;
  title?: string;
  url?: string;
}

/** 单个标签的读取结果；每项都带独立来源，供模型区分多站点内容。 */
export interface PageReadManyItem {
  tabId: number;
  ok: boolean;
  title: string;
  url: string;
  content: string;
  source: { url: string; title?: string; tabId: number; fetchedAt: number };
  truncated?: boolean;
  originalLength?: number;
  error?: string;
}

function normalizeMode(value: unknown): PageReadManyMode | undefined {
  if (value === undefined) return 'content';
  return PAGE_READ_MANY_MODES.includes(value as PageReadManyMode)
    ? (value as PageReadManyMode)
    : undefined;
}

/** 去重并保留输入顺序；非整数/非数字项丢弃。 */
export function normalizeReadManyTabIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id >= 0,
  );
  return [...new Set(ids)];
}

function capText(value: string | undefined, max: number): string {
  if (!value) return '';
  return value.length > max ? value.slice(0, max) : value;
}

/** 从页面提取结果中取正文文本；不同 mode 的 data 形状不同。 */
function extractText(mode: PageReadManyMode, data: unknown): string {
  if (typeof data === 'string') return data;
  if (data === undefined || data === null) return '';
  if (typeof data !== 'object') return String(data);
  const record = data as Record<string, unknown>;
  if (mode === 'content' && typeof record.textContent === 'string') {
    return record.textContent;
  }
  return JSON.stringify(record);
}

function extractField(data: unknown, field: 'title' | 'url'): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const value = (data as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

interface TruncatedText {
  content: string;
  truncated: boolean;
  originalLength: number;
}

/** 按剩余配额截断正文；截断时附明确标记，正文长度不超过配额。 */
function truncateToBudget(text: string, cap: number): TruncatedText {
  if (text.length <= cap) {
    return { content: text, truncated: false, originalLength: text.length };
  }
  const kept = cap > 0 ? text.slice(0, cap) : '';
  return {
    content: `${kept}\n…[已截断，原始长度 ${text.length} 字符]`,
    truncated: true,
    originalLength: text.length,
  };
}

function makeFailure(
  tabId: number,
  info: RpcTabInfo | undefined,
  error: string,
  fetchedAt: number,
): PageReadManyItem {
  const title = capText(info?.title, PAGE_READ_MANY_LIMITS.maxTitleChars);
  const url = capText(info?.url, PAGE_READ_MANY_LIMITS.maxUrlChars);
  return {
    tabId,
    ok: false,
    title,
    url,
    content: '',
    source: { url, ...(title ? { title } : {}), tabId, fetchedAt },
    error,
  };
}

/**
 * page_read_many：一次读取 1–5 个标签页的正文 / Markdown / 元数据。
 *
 * 预算在工具层硬执行：正文合计 8,000 字符、单标签 2,000 字符；
 * metadata 单独使用 4,000 / 1,200 的限额（结构化字段更长）。超出部分截断并标注。
 * 任一标签失败只影响该项，其余标签正常返回。
 */
export function createPageReadManyTool(
  executeFn: (params: Record<string, unknown>) => Promise<ToolResult>,
  rpc?: IJsonRpcClient,
): ToolDefinition {
  const fetchTabInfo = async (tabId: number): Promise<RpcTabInfo | undefined> => {
    if (!rpc) return undefined;
    try {
      return (await rpc.request('tabs.get', { tabId })) as RpcTabInfo;
    } catch {
      return undefined;
    }
  };

  return {
    name: 'page_read_many',
    description:
      '一次读取 1–5 个标签页的页面内容。tabIds 会自动去重，超过 5 个或为空会被拒绝。' +
      'mode=content 提取正文（默认），markdown 转换为 Markdown，metadata 返回标题/URL/描述等元数据。' +
      '预算：content/markdown 合计最多 8000 字符、单标签最多 2000 字符；metadata 合计最多 4000 字符、单标签最多 1200 字符。' +
      '超出预算会截断并标注 truncated。返回数组，每项包含 tabId、title、url、content 与 source；单个标签失败只影响该项。',
    schema: {
      type: 'object',
      properties: {
        tabIds: {
          type: 'array',
          items: { type: 'number' },
          description: '目标标签页 ID 列表（去重后 1–5 个）',
        },
        mode: {
          type: 'string',
          enum: [...PAGE_READ_MANY_MODES],
          description: '读取模式：content（正文，默认）/ markdown / metadata',
        },
      },
      required: ['tabIds'],
    },
    category: 'page',
    riskLevel: 'high',
    sideEffect: 'none',
    siteScoped: true,
    confirmationRequired: true,
    resultSensitivity: 'sensitive',
    requireContentScript: true,
    // 工具自身已按正文预算截断；多标签来源元数据需要更大的信封上限，
    // 避免全局 8000 字符截断把结构化数组退化成字符串。
    maxResultChars: 20_000,
    preflight: async (params) => {
      const tabIds = normalizeReadManyTabIds(params.tabIds).slice(0, PAGE_READ_MANY_LIMITS.maxTabs);
      const mode = normalizeMode(params.mode) ?? 'content';
      // fetchTabInfo 已吞掉查询失败（返回 undefined），这里无需再包一层 settle。
      const infos = await Promise.all(tabIds.map((tabId) => fetchTabInfo(tabId)));
      const affectedObjects = tabIds.map((tabId, index) => {
        const info = infos[index];
        return {
          type: 'page' as const,
          id: String(info?.id ?? tabId),
          ...(info?.title ? { title: info.title } : {}),
          ...(info?.url ? { url: info.url } : {}),
          reason: `读取标签页（${mode}）`,
        };
      });
      const warnings = ['页面内容可能包含敏感信息'];
      if (normalizeReadManyTabIds(params.tabIds).length > PAGE_READ_MANY_LIMITS.maxTabs) {
        warnings.push(`一次最多读取 ${PAGE_READ_MANY_LIMITS.maxTabs} 个标签页，超出的目标会被拒绝`);
      }
      return { affectedObjects, warnings };
    },
    execute: async (params) => {
      const tabIds = normalizeReadManyTabIds(params.tabIds);
      if (tabIds.length === 0) {
        return { success: false, error: 'page_read_many 需要至少 1 个有效的 tabId' };
      }
      if (tabIds.length > PAGE_READ_MANY_LIMITS.maxTabs) {
        return {
          success: false,
          error: `page_read_many 一次最多读取 ${PAGE_READ_MANY_LIMITS.maxTabs} 个标签页（去重后 ${tabIds.length} 个）`,
        };
      }
      const mode = normalizeMode(params.mode);
      if (!mode) {
        return { success: false, error: `不支持的读取模式：${String(params.mode)}` };
      }

      const isMetadata = mode === 'metadata';
      const perTabCap = isMetadata
        ? PAGE_READ_MANY_LIMITS.metadataPerTabChars
        : PAGE_READ_MANY_LIMITS.contentPerTabChars;
      let remainingTotal = isMetadata
        ? PAGE_READ_MANY_LIMITS.metadataTotalChars
        : PAGE_READ_MANY_LIMITS.contentTotalChars;

      const items: PageReadManyItem[] = [];
      for (const tabId of tabIds) {
        const fetchedAt = Date.now();
        const info = await fetchTabInfo(tabId);
        let raw: ToolResult;
        try {
          raw = await executeFn({ tabId, method: MODE_METHODS[mode], params: {} });
        } catch (err) {
          items.push(
            makeFailure(
              tabId,
              info,
              err instanceof Error ? err.message : '页面脚本不可达',
              fetchedAt,
            ),
          );
          continue;
        }

        if (!raw?.success) {
          items.push(makeFailure(tabId, info, raw?.error ?? '读取失败', fetchedAt));
          continue;
        }

        const text = extractText(mode, raw.data);
        const cap = Math.max(0, Math.min(perTabCap, remainingTotal));
        const truncated = truncateToBudget(text, cap);
        remainingTotal -= Math.min(text.length, cap);

        const title = capText(
          info?.title ?? extractField(raw.data, 'title'),
          PAGE_READ_MANY_LIMITS.maxTitleChars,
        );
        const url = capText(
          info?.url ?? extractField(raw.data, 'url'),
          PAGE_READ_MANY_LIMITS.maxUrlChars,
        );
        items.push({
          tabId,
          ok: true,
          title,
          url,
          content: truncated.content,
          source: { url, ...(title ? { title } : {}), tabId, fetchedAt },
          ...(truncated.truncated
            ? { truncated: true, originalLength: truncated.originalLength }
            : {}),
        });
      }

      const succeeded = items.filter((item) => item.ok).length;
      if (succeeded === 0) {
        return {
          success: false,
          error: `所选 ${items.length} 个标签页均读取失败，请检查页面是否可访问`,
        };
      }
      return { success: true, data: items };
    },
  };
}
