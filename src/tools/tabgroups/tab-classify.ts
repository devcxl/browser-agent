import type { IJsonRpcClient, ToolDefinition, ToolResult } from '@/shared/types';
import type { JevSettings, TabClassificationSettings } from '@/shared/types/storage';
import type {
  TabClassificationFailed,
  TabClassificationFailureReason,
  TabClassificationGroup,
  TabClassificationPlan,
  TabClassificationSkipped,
  TabClassificationTab,
  TabClassificationUnclassified,
} from '@/shared/types/tab-classification';
import type { TabGroupColor } from '@/shared/types/browser';
import {
  normalizeTabClassificationSettings,
  TAB_CLASSIFICATION_COLORS,
  TAB_CLASSIFICATION_MAX_CATEGORIES,
} from '@/shared/tab-classification-settings';
import { ConfigStore } from '@/shared/storage';
import {
  JEV_POSITIVE_THRESHOLD,
  JevApiClient,
  JevApiError,
  type JevClassification,
  type JevNoulQuestion,
} from '@/agent/jev-api-client';

export const TAB_CLASSIFY_TOOL_NAME = 'tab_classify';
/** 并发请求数在规格建议的 4–8 区间内取 6。 */
export const TAB_CLASSIFY_CONCURRENCY = 6;

interface RpcTab {
  id?: number;
  windowId?: number;
  title?: string;
  url?: string;
  pinned?: boolean;
  groupId?: number;
  [key: string]: unknown;
}

interface ResolvedCategory {
  name: string;
  color: TabGroupColor;
}

export interface TabClassifyToolOptions {
  jevClient?: Pick<JevApiClient, 'classifyWithQuestions'>;
  getJevSettings?: () => Promise<JevSettings>;
  getTabClassificationSettings?: () => Promise<TabClassificationSettings>;
  getAbortSignal?: () => AbortSignal | undefined;
  concurrency?: number;
}

interface ParsedParams {
  windowId?: number;
  tabIds?: number[];
  categories?: string[];
}

function validationError(error: string): ToolResult {
  return { success: false, error };
}

function parseParams(params: Record<string, unknown>): ParsedParams | ToolResult {
  const hasWindowId = params.windowId !== undefined && params.windowId !== null;
  const hasTabIds = params.tabIds !== undefined && params.tabIds !== null;
  if (hasWindowId && hasTabIds) {
    return validationError('windowId 与 tabIds 不能同时提供');
  }

  let windowId: number | undefined;
  if (hasWindowId) {
    if (typeof params.windowId !== 'number' || !Number.isFinite(params.windowId)) {
      return validationError('windowId 必须是数字');
    }
    windowId = params.windowId;
  }

  let tabIds: number[] | undefined;
  if (hasTabIds) {
    if (
      !Array.isArray(params.tabIds)
      || params.tabIds.length === 0
      || params.tabIds.some((id) => typeof id !== 'number' || !Number.isFinite(id))
    ) {
      return validationError('tabIds 必须是非空数字数组');
    }
    tabIds = [];
    const seen = new Set<number>();
    for (const id of params.tabIds as number[]) {
      if (seen.has(id)) continue;
      seen.add(id);
      tabIds.push(id);
    }
  }

  let categories: string[] | undefined;
  if (params.categories !== undefined && params.categories !== null) {
    if (!Array.isArray(params.categories)) {
      return validationError('categories 必须是字符串数组');
    }
    const seen = new Set<string>();
    const resolved: string[] = [];
    for (const raw of params.categories) {
      if (typeof raw !== 'string') {
        return validationError('categories 只能包含字符串');
      }
      const name = raw.trim();
      if (!name) {
        return validationError('categories 不能包含空类别名');
      }
      if (seen.has(name)) continue;
      seen.add(name);
      resolved.push(name);
    }
    if (resolved.length === 0) {
      return validationError('categories 不能为空');
    }
    if (resolved.length > TAB_CLASSIFICATION_MAX_CATEGORIES) {
      return validationError(`categories 最多 ${TAB_CLASSIFICATION_MAX_CATEGORIES} 个`);
    }
    categories = resolved;
  }

  return { windowId, tabIds, categories };
}

function resolveCategories(
  settings: TabClassificationSettings,
  override?: string[],
): ResolvedCategory[] {
  const normalized = normalizeTabClassificationSettings(settings);
  if (!override) {
    return normalized.candidateCategories.map((item) => ({ ...item }));
  }
  const colorByName = new Map(
    normalized.candidateCategories.map((item) => [item.name, item.color] as const),
  );
  return override.map((name, index) => ({
    name,
    color:
      colorByName.get(name)
      ?? TAB_CLASSIFICATION_COLORS[index % TAB_CLASSIFICATION_COLORS.length]!,
  }));
}

function extractHostname(rawUrl: string | undefined): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return '';
  }
}

function buildQuestions(categories: ResolvedCategory[]): Record<string, JevNoulQuestion> {
  const questions: Record<string, JevNoulQuestion> = {};
  for (const { name } of categories) {
    questions[name] = {
      type: 'noul',
      instructions: `Does this browser tab belong to the category "${name}"?`,
      criteria: {
        true: `The tab's hostname and title indicate it belongs to the category "${name}".`,
        false: `The tab's hostname and title do not indicate it belongs to the category "${name}".`,
      },
    };
  }
  return questions;
}

function isFailureReason(value: unknown): value is TabClassificationFailureReason {
  return (
    value === 'configuration'
    || value === 'timeout'
    || value === 'cancelled'
    || value === 'http'
    || value === 'network'
    || value === 'invalid_response'
  );
}

function failureReasonOf(error: unknown): TabClassificationFailureReason {
  if (error instanceof JevApiError) return error.reason;
  if (error && typeof error === 'object' && 'reason' in error) {
    const reason = (error as { reason?: unknown }).reason;
    if (isFailureReason(reason)) return reason;
  }
  return 'network';
}

/** 取概率最高且 ≥ 0.8 的类别；并列时按候选类别顺序取第一个。 */
function pickCategory(
  probabilities: Record<string, number>,
  categories: ResolvedCategory[],
): ResolvedCategory | undefined {
  let best: ResolvedCategory | undefined;
  let bestProbability = Number.NEGATIVE_INFINITY;
  for (const category of categories) {
    const probability = probabilities[category.name];
    if (typeof probability !== 'number' || !Number.isFinite(probability)) continue;
    if (probability > bestProbability) {
      bestProbability = probability;
      best = category;
    }
  }
  if (!best || bestProbability < JEV_POSITIVE_THRESHOLD) return undefined;
  return best;
}

type TabOutcome =
  | { tab: TabClassificationTab; ok: true; decision: JevClassification }
  | { tab: TabClassificationTab; ok: false; reason: TabClassificationFailureReason };

async function classifyCandidates(
  candidates: TabClassificationTab[],
  questions: Record<string, JevNoulQuestion>,
  apiKey: string,
  jevClient: Pick<JevApiClient, 'classifyWithQuestions'>,
  concurrency: number,
  signal: AbortSignal | undefined,
): Promise<TabOutcome[]> {
  const outcomes: TabOutcome[] = new Array(candidates.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), candidates.length);

  const worker = async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= candidates.length) return;
      const tab = candidates[index]!;
      if (signal?.aborted) {
        outcomes[index] = { tab, ok: false, reason: 'cancelled' };
        continue;
      }
      const state = JSON.stringify({ hostname: tab.hostname, title: tab.title });
      try {
        const decision = await jevClient.classifyWithQuestions(state, questions, apiKey, {
          signal,
          maxRetries: 1,
        });
        outcomes[index] = { tab, ok: true, decision };
      } catch (error) {
        outcomes[index] = { tab, ok: false, reason: failureReasonOf(error) };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return outcomes;
}

export function createTabClassifyTool(
  rpc: IJsonRpcClient,
  options: TabClassifyToolOptions = {},
): ToolDefinition {
  const jevClient = options.jevClient ?? new JevApiClient();
  const getJevSettings =
    options.getJevSettings
    ?? (() => ConfigStore.getInstance().get<JevSettings>('jevSettings'));
  const getTabClassificationSettings =
    options.getTabClassificationSettings
    ?? (() =>
      ConfigStore.getInstance().get<TabClassificationSettings>('tabClassificationSettings'));
  const getAbortSignal = options.getAbortSignal;
  const concurrency = options.concurrency ?? TAB_CLASSIFY_CONCURRENCY;

  return {
    name: TAB_CLASSIFY_TOOL_NAME,
    description:
      '按候选类别对标签页进行分类，返回只读的整理预览方案（不修改浏览器）。默认分类最近聚焦窗口；可用 windowId 或 tabIds 限定范围，categories 临时覆盖候选类别。仅发送标签页 hostname 与标题给 Jev。',
    schema: {
      type: 'object',
      properties: {
        windowId: { type: 'number', description: '限定窗口；缺省使用最近聚焦窗口' },
        tabIds: {
          type: 'array',
          items: { type: 'number' },
          description: '限定标签页 ID 列表；与 windowId 互斥',
        },
        categories: {
          type: 'array',
          items: { type: 'string' },
          description: '临时覆盖候选类别名称（不影响设置）；最多 30 个',
        },
      },
    },
    category: 'tabGroups',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'sensitive',
    requireBackground: true,
    execute: async (params) => {
      const parsed = parseParams(params);
      if ('success' in parsed) return parsed;

      let jevSettings: JevSettings;
      try {
        jevSettings = await getJevSettings();
      } catch (err) {
        return {
          success: false,
          error: `读取 Jev 配置失败：${err instanceof Error ? err.message : 'Unknown error'}`,
          reason: 'configuration',
        };
      }
      if (!jevSettings?.enabled || !jevSettings.apiKey?.trim()) {
        return {
          success: false,
          error: 'Jev 未启用或未配置 API Key，无法分类标签页',
          reason: 'configuration',
        };
      }
      const apiKey = jevSettings.apiKey;

      let categories: ResolvedCategory[];
      try {
        categories = resolveCategories(await getTabClassificationSettings(), parsed.categories);
      } catch (err) {
        return {
          success: false,
          error: `读取候选类别失败：${err instanceof Error ? err.message : 'Unknown error'}`,
        };
      }

      let windowId = parsed.windowId;
      let rawTabs: RpcTab[] = [];
      let missing = 0;
      try {
        if (parsed.tabIds) {
          const allTabs = (await rpc.request('tabs.query', {
            queryInfo: {},
          })) as RpcTab[];
          const byId = new Map<number, RpcTab>();
          for (const tab of allTabs ?? []) {
            if (typeof tab.id === 'number') byId.set(tab.id, tab);
          }
          for (const id of parsed.tabIds) {
            const tab = byId.get(id);
            if (!tab) {
              missing += 1;
              continue;
            }
            rawTabs.push(tab);
          }
          if (windowId === undefined) {
            const firstWithWindow = rawTabs.find((tab) => typeof tab.windowId === 'number');
            if (firstWithWindow) windowId = firstWithWindow.windowId;
          }
        } else {
          if (windowId === undefined) {
            const focused = (await rpc.request('windows.getLastFocused', {})) as {
              id?: number;
            };
            if (typeof focused?.id !== 'number') {
              return { success: false, error: '无法确定最近聚焦窗口' };
            }
            windowId = focused.id;
          }
          rawTabs = (await rpc.request('tabs.query', {
            queryInfo: { windowId },
          })) as RpcTab[];
        }
      } catch (err) {
        return {
          success: false,
          error: `读取标签页失败：${err instanceof Error ? err.message : 'Unknown error'}`,
        };
      }

      const skipped: TabClassificationSkipped = {
        pinned: 0,
        grouped: 0,
        ...(missing > 0 ? { missing } : {}),
      };
      const candidates: TabClassificationTab[] = [];
      for (const tab of rawTabs ?? []) {
        if (typeof tab.id !== 'number') continue;
        if (tab.pinned === true) {
          skipped.pinned += 1;
          continue;
        }
        if (typeof tab.groupId === 'number' && tab.groupId !== -1) {
          skipped.grouped += 1;
          continue;
        }
        candidates.push({
          id: tab.id,
          title: typeof tab.title === 'string' ? tab.title : '',
          hostname: extractHostname(tab.url),
        });
      }

      if (candidates.length === 0) {
        return {
          success: true,
          data: {
            message: '没有可分类的标签页',
            skipped,
          },
        };
      }

      const questions = buildQuestions(categories);
      const outcomes = await classifyCandidates(
        candidates,
        questions,
        apiKey,
        jevClient,
        concurrency,
        getAbortSignal?.(),
      );

      const groupsByCategory = new Map<string, TabClassificationGroup>();
      const unclassified: TabClassificationUnclassified[] = [];
      const failed: TabClassificationFailed[] = [];
      for (const outcome of outcomes) {
        const { tab } = outcome;
        if (!outcome.ok) {
          failed.push({ id: tab.id, title: tab.title, hostname: tab.hostname, reason: outcome.reason });
          continue;
        }
        const chosen = pickCategory(outcome.decision.probabilities, categories);
        if (!chosen) {
          unclassified.push({ ...tab, reason: 'low-confidence' });
          continue;
        }
        let group = groupsByCategory.get(chosen.name);
        if (!group) {
          group = { category: chosen.name, color: chosen.color, tabIds: [], tabs: [] };
          groupsByCategory.set(chosen.name, group);
        }
        group.tabIds.push(tab.id);
        group.tabs.push(tab);
      }

      if (failed.length === candidates.length) {
        const firstReason = failed[0]?.reason;
        const uniform = failed.every((item) => item.reason === firstReason);
        const reason =
          uniform && (firstReason === 'configuration' || firstReason === 'cancelled')
            ? firstReason
            : 'all-failed';
        return {
          success: false,
          error: '所有标签页分类失败',
          reason,
          data: { failed, skipped },
        };
      }

      const plan: TabClassificationPlan = {
        windowId: windowId ?? -1,
        categories: categories.map((category) => category.name),
        groups: categories
          .map((category) => groupsByCategory.get(category.name))
          .filter((group): group is TabClassificationGroup => group !== undefined),
        unclassified,
        failed,
        skipped,
        sentFields: ['hostname', 'title'],
      };
      return { success: true, data: plan };
    },
  };
}
