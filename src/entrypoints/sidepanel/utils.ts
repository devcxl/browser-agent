import type { RiskLevel, StoredMessage } from '@/shared/types';
import { reconstructToolProtocol } from '@/shared/tool-protocol';
import type { UIMessage, ToolCallDisplay } from './types';

/** 安全转义文本（用于 textContent 设置时的二次确认） */
export function sanitizeText(text: string): string {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

/** 格式化时间戳为 HH:mm */
export function formatTime(ts: number, locale: string = 'zh-CN'): string {
  const d = new Date(ts);
  return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** 格式化日期时间 */
export function formatDateTime(ts: number, locale: string = 'zh-CN'): string {
  const d = new Date(ts);
  return d.toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 格式化数字（千位分隔） */
export function formatNum(n: number, locale: string = 'zh-CN'): string {
  return n.toLocaleString(locale);
}

/**
 * 毫秒 → 紧凑时长：<1s 保留毫秒，<60s 显示一位小数秒，更长显示分秒。
 * 用于运行摘要卡与工具时间线，避免长数字挤占空间。
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

/** 条件 class 合并 */
export function cn(...classes: (string | false | undefined | null)[]): string {
  return classes.filter(Boolean).join(' ');
}

/** 风险等级 → 语义 token 映射（统一走主题色，避免硬编码 Tailwind 调色板） */
export function riskColor(level: RiskLevel): string {
  switch (level) {
    case 'low':
      return 'text-success border-success/40';
    case 'medium':
      return 'text-warning border-warning/40';
    case 'high':
      return 'text-primary border-primary/40';
    case 'critical':
      return 'text-danger-ink border-danger-line';
    default:
      return 'text-body border-hairline-strong';
  }
}

/** 截断文本到指定长度 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '…';
}

/** 生成唯一 ID */
export function uid(): string {
  return crypto.randomUUID();
}

/**
 * 单次工具调用的稳定 UI ID。
 *
 * 以 assistant 消息 ID + 调用下标为基准：provider toolCallId 在同一会话里
 * 可以重复出现，用它在 React key 或 DOM id 上会导致重复气泡被合并。
 */
export function toolOccurrenceId(messageId: string, callIndex: number): string {
  return `${messageId}_tool_${callIndex}`;
}

/**
 * 将 DB 中的 StoredMessage[] 转换为 UI 层的 UIMessage[]
 *
 * 核心转换规则：
 * - user 消息 → 原样通过
 * - assistant(tool_calls) 消息 → 拆分：文本内容（如有）独立气泡，每个 tool_call 独立 tool 气泡
 * - assistant(纯文本) 消息 → 原样通过
 * - tool 消息 → 跳过（结果已配对到对应的 tool call 中）
 *
 * 配对走 #230 的 reconstructToolProtocol：那里已按「所属 assistant 行 + toolCallId」
 * 重排过消息，重复 toolCallId 的每次出现都各自带一行结果（真实结果或合成占位）。
 * 这里按出现顺序逐条消费，不再用 toolCallId 去 Map 里覆盖式匹配。
 *
 * 状态未知的占位结果只保留 result === undefined，并把 status 显式标为 unknown：
 * 不臆测成功/失败（合成占位的内容不是真实工具输出，不能解析成 error 结论）。
 */
export function storedMessagesToUIMessages(messages: StoredMessage[]): UIMessage[] {
  const { messages: ordered, syntheticUnknown } = reconstructToolProtocol(messages);
  const result: UIMessage[] = [];

  let index = 0;
  while (index < ordered.length) {
    const msg = ordered[index]!;
    index += 1;

    // 工具结果只跟随其调用渲染；计划行由后续补扫兜底
    if (msg.role === 'tool') continue;

    if (msg.role === 'user') {
      result.push({
        id: msg.id,
        role: msg.role,
        content: msg.content,
        timestamp: msg.timestamp,
        status: 'complete',
      });
      continue;
    }

    const toolCalls = msg.toolCalls ?? [];

    // assistant(纯文本)
    if (toolCalls.length === 0) {
      if (msg.content || msg.runSummary) {
        result.push({
          id: msg.id,
          role: msg.role,
          content: msg.content,
          reasoningContent: msg.reasoningContent,
          ...(msg.sources?.length ? { sources: msg.sources } : {}),
          runSummary: msg.runSummary,
          ...(msg.runStatus ? { runStatus: msg.runStatus } : {}),
          timestamp: msg.timestamp,
          status: msg.runStatus === 'streaming' ? 'streaming' : 'complete',
        });
      }
      continue;
    }

    // 如有文本内容，先输出纯文本气泡
    if (msg.content) {
      result.push({
        id: msg.id + '_text',
        role: 'assistant',
        content: msg.content,
        reasoningContent: msg.reasoningContent,
        ...(msg.sources?.length ? { sources: msg.sources } : {}),
        runSummary: msg.runSummary,
        timestamp: msg.timestamp,
        status: 'complete',
      });
    }

    // 重建结果把每个调用的结果行紧跟在 assistant 行之后，按出现顺序消费
    const resultRows: StoredMessage[] = [];
    while (ordered[index + resultRows.length]?.role === 'tool') {
      resultRows.push(ordered[index + resultRows.length]!);
    }
    index += resultRows.length;

    toolCalls.forEach((toolCall, callIndex) => {
      const row = resultRows[callIndex];
      // 计划卡/整理预览复用稳定 ID，与 UI/落库更新保持一致；普通工具沿用调用发生次序号
      const id =
        row?.plan?.id ??
        row?.tabClassification?.id ??
        toolOccurrenceId(msg.id, callIndex);
      const isSyntheticUnknown = !row || syntheticUnknown.has(row.id);

      let parsedResult: ToolCallDisplay['result'];
      // 合成占位不是真实结果，解析它等于把「状态未知」伪装成失败结论
      if (row && !syntheticUnknown.has(row.id)) {
        try {
          parsedResult = JSON.parse(row.content);
        } catch {
          parsedResult = { success: false, error: row.content };
        }
      }

      result.push({
        id,
        role: 'tool',
        content: toolCall.name,
        toolCallDisplay: {
          id,
          name: toolCall.name,
          params: toolCall.params,
          result: parsedResult,
          status: isSyntheticUnknown ? 'unknown' : parsedResult?.success ? 'success' : 'error',
          riskLevel: 'low' as RiskLevel,
          confirmed: true,
        },
        plan: row?.plan,
        ...(row?.tabClassification ? { tabClassification: row.tabClassification } : {}),
        timestamp: msg.timestamp,
        status: 'complete',
      });
    });
  }

  // 计划/整理预览行可能因运行中断而没有配对调用；保留卡片，避免批准/应用后刷新消失
  const renderedPlanIds = new Set(
    result.filter((message) => message.plan).map((message) => message.plan!.id),
  );
  for (const message of messages) {
    if (message.role !== 'tool' || !message.plan || renderedPlanIds.has(message.plan.id)) continue;
    result.push({
      id: message.plan.id,
      role: 'tool',
      content: 'task_propose_plan',
      plan: message.plan,
      timestamp: message.timestamp,
      status: 'complete',
    });
  }
  const renderedPreviewIds = new Set(
    result
      .filter((message) => message.tabClassification)
      .map((message) => message.tabClassification!.id),
  );
  for (const message of messages) {
    if (
      message.role !== 'tool' ||
      !message.tabClassification ||
      renderedPreviewIds.has(message.tabClassification.id)
    ) {
      continue;
    }
    result.push({
      id: message.tabClassification.id,
      role: 'tool',
      content: 'tab_classify',
      tabClassification: message.tabClassification,
      timestamp: message.timestamp,
      status: 'complete',
    });
  }

  return result;
}
