import type { CitationSource } from '@/shared/types/citation';
import type { ToolResult, ToolResultSource } from '@/shared/types/tool';

/** 标题进入来源卡的截断长度；URL 保留原值以便打开。 */
const MAX_TITLE_CHARS = 200;

/**
 * 提取结果中的来源候选：
 * - 顶层 `ToolResult.source`（普通页面工具）；
 * - `data` 为数组时逐项 `source`（page_read_many 等多目标工具）。
 *
 * 空 URL 也保留为候选，由 `SourceRegistry` 跳过；这样调用方不需要重复判断。
 */
export function extractSourceCandidates(result: ToolResult | null | undefined): ToolResultSource[] {
  if (!result || typeof result !== 'object') return [];
  const candidates: ToolResultSource[] = [];
  if (isSourceLike(result.source)) candidates.push(result.source);
  if (Array.isArray(result.data)) {
    for (const item of result.data) {
      if (!item || typeof item !== 'object') continue;
      const source = (item as Record<string, unknown>).source;
      if (isSourceLike(source)) candidates.push(source);
    }
  }
  return candidates;
}

function isSourceLike(value: unknown): value is ToolResultSource {
  if (!value || typeof value !== 'object') return false;
  const source = value as Record<string, unknown>;
  return typeof source.url === 'string';
}

function capTitle(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_TITLE_CHARS ? trimmed.slice(0, MAX_TITLE_CHARS) : trimmed;
}

/**
 * 一次运行内的来源注册表。
 *
 * 每个唯一 URL 分配一个从 1 开始的 `[n]`；同一 URL 复用编号，后续结果可补齐
 * 缺失的 title/tabId。空 URL 不分配编号。注册表生命周期跟随一次 run，不跨轮复用。
 */
export class SourceRegistry {
  private readonly byUrl = new Map<string, CitationSource>();
  private readonly byRef = new Map<number, CitationSource>();
  private nextRef = 1;

  /** 注册一次工具结果中的全部来源（含多目标结果里的逐项来源）。 */
  registerResult(result: ToolResult | null | undefined): void {
    for (const source of extractSourceCandidates(result)) this.registerSource(source);
  }

  registerSource(source: ToolResultSource): void {
    const url = typeof source.url === 'string' ? source.url.trim() : '';
    if (!url) return;

    const existing = this.byUrl.get(url);
    if (existing) {
      const title = capTitle(source.title);
      if (existing.title === undefined && title !== undefined) existing.title = title;
      if (existing.tabId === undefined && typeof source.tabId === 'number') {
        existing.tabId = source.tabId;
      }
      return;
    }

    const ref = this.nextRef;
    this.nextRef += 1;
    const title = capTitle(source.title);
    const entry: CitationSource = {
      ref,
      url,
      ...(title !== undefined ? { title } : {}),
      ...(typeof source.tabId === 'number' ? { tabId: source.tabId } : {}),
    };
    this.byUrl.set(url, entry);
    this.byRef.set(ref, entry);
  }

  getByRef(ref: number): CitationSource | undefined {
    return this.byRef.get(ref);
  }

  /** 按编号顺序返回来源快照，避免调用方修改注册表内部对象。 */
  getSources(): CitationSource[] {
    return [...this.byRef.values()].sort((a, b) => a.ref - b.ref).map((source) => ({ ...source }));
  }

  get size(): number {
    return this.byRef.size;
  }

  reset(): void {
    this.byUrl.clear();
    this.byRef.clear();
    this.nextRef = 1;
  }
}

export interface CitationValidationResult {
  /** 校验后的正文：无效编号已降级为普通文本 */
  text: string;
  /** 被正文实际引用到的来源，按首次出现顺序去重 */
  cited: CitationSource[];
}

/**
 * 引用标记：`[n]`，但排除 Markdown 链接/图片的 `[n](...)` 形式。
 * 兼容中英文正文中的紧邻写法（如 `结论[1]`）。
 */
const CITATION_PATTERN = /[[［](\d{1,4})[\]］](?!\()/g;

/**
 * 校验最终 assistant 文本中的 `[n]`：
 * - 编号存在 → 保留，并记录来源；
 * - 编号不存在/越界 → 去掉方括号，降级为普通文本，避免指向伪造来源；
 * - 没有可信来源时不补引用，也不修改普通文本。
 */
export function validateCitations(
  text: string,
  registry: Pick<SourceRegistry, 'getByRef'>,
): CitationValidationResult {
  const cited: CitationSource[] = [];
  const citedRefs = new Set<number>();

  const validated = text.replace(CITATION_PATTERN, (match, digits: string) => {
    const ref = Number(digits);
    const source = registry.getByRef(ref);
    if (!source) return digits;
    if (!citedRefs.has(ref)) {
      citedRefs.add(ref);
      cited.push({ ...source });
    }
    return `[${ref}]`;
  });

  return { text: validated, cited };
}
