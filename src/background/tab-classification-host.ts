/**
 * 整理预览命令协调器（#548）。
 *
 * 负责预览读取/持久化、应用策略 fail-closed、并发互斥、应用与取消；
 * 协议鉴权与响应发送仍由 AgentRunHost 负责。
 */

import type { IJsonRpcClient } from '@/shared/types';
import type {
  TabClassificationCommandResult,
  TabClassificationPreview,
} from '@/shared/types/tab-classification';
import {
  applyTabClassificationPlan,
  deriveTabClassificationStatus,
  errorMessage,
  failAllGroups,
} from './tab-classification-apply';

export interface TabClassificationHostPort {
  rpc?: IJsonRpcClient;
  now(): number;
  loadPolicy?: () => Promise<{ readOnly: boolean; yolo: boolean }>;
  getLivePreview(conversationId: string, messageId: string): TabClassificationPreview | undefined;
  loadStoredPreview(
    conversationId: string,
    messageId: string,
  ): Promise<TabClassificationPreview | null>;
  persistPreview(
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<void>;
}

export interface TabClassificationCommandTarget {
  live: boolean;
  conversationId: string;
  messageId: string;
}

type ExclusiveApplyOutcome =
  | { status: 'applied'; preview: TabClassificationPreview }
  | { status: 'settled'; preview: TabClassificationPreview }
  | { status: 'busy' }
  | { status: 'no-rpc' };

export class TabClassificationHost {
  private readonly applying = new Set<string>();

  constructor(private readonly port: TabClassificationHostPort) {}

  async getPolicy(): Promise<{ readOnly: boolean; yolo: boolean }> {
    try {
      return (await this.port.loadPolicy?.()) ?? { readOnly: false, yolo: false };
    } catch (err) {
      // 策略读取失败时 fail-closed：只读模式是整理预览应用唯一的强制点，不能因异常被绕过
      console.warn('[AgentRunHost] 读取整理预览应用策略失败，按只读模式处理', err);
      return { readOnly: true, yolo: false };
    }
  }

  async resolvePreview(
    live: boolean,
    conversationId: string,
    messageId: string,
  ): Promise<TabClassificationPreview | null> {
    if (live) {
      const preview = this.port.getLivePreview(conversationId, messageId);
      if (preview) return preview;
    }
    try {
      return (await this.port.loadStoredPreview(conversationId, messageId)) ?? null;
    } catch (err) {
      console.warn('[AgentRunHost] 读取整理预览失败', err);
      return null;
    }
  }

  private async executeApply(
    live: boolean,
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<TabClassificationPreview | null> {
    const rpc = this.port.rpc;
    if (!rpc) return null;
    let result;
    try {
      result = await applyTabClassificationPlan(rpc, preview.plan);
    } catch (err) {
      result = failAllGroups(preview.plan, errorMessage(err));
    }
    const status = deriveTabClassificationStatus(result);
    const next: TabClassificationPreview = {
      ...preview,
      status,
      result,
      updatedAt: this.port.now(),
    };
    await this.port.persistPreview(conversationId, messageId, next);
    return next;
  }

  private async runExclusiveApply(
    live: boolean,
    conversationId: string,
    messageId: string,
    preview: TabClassificationPreview,
  ): Promise<ExclusiveApplyOutcome> {
    const key = `${conversationId}:${messageId}`;
    if (this.applying.has(key)) return { status: 'busy' };
    this.applying.add(key);
    try {
      // 拿到锁后重新读取状态：等待期间可能已被并发的应用/取消结算，避免用过期快照重复应用
      const latest = await this.resolvePreview(live, conversationId, messageId);
      if (latest && latest.status !== 'proposed') {
        return { status: 'settled', preview: latest };
      }
      const applied = await this.executeApply(live, conversationId, messageId, latest ?? preview);
      return applied ? { status: 'applied', preview: applied } : { status: 'no-rpc' };
    } finally {
      this.applying.delete(key);
    }
  }

  /** YOLO 自动应用：只读模式优先于 YOLO；只对仍为 proposed 的预览执行。 */
  async autoApply(live: boolean, conversationId: string, messageId: string): Promise<void> {
    const policy = await this.getPolicy();
    if (policy.readOnly || !policy.yolo) return;
    const current = await this.resolvePreview(live, conversationId, messageId);
    if (!current || current.status !== 'proposed') return;
    await this.runExclusiveApply(live, conversationId, messageId, current);
  }

  async handleCommand(
    action: 'apply' | 'dismiss',
    target: TabClassificationCommandTarget,
  ): Promise<TabClassificationCommandResult> {
    const { live, conversationId, messageId } = target;
    const preview = await this.resolvePreview(live, conversationId, messageId);
    if (!preview) return { reason: 'not-found' };
    if (preview.status !== 'proposed') return { reason: 'already-settled', preview };
    if (action === 'dismiss') {
      const next: TabClassificationPreview = {
        ...preview,
        status: 'dismissed',
        updatedAt: this.port.now(),
      };
      await this.port.persistPreview(conversationId, messageId, next);
      return { preview: next };
    }
    const policy = await this.getPolicy();
    if (policy.readOnly) return { reason: 'read-only', preview };
    const outcome = await this.runExclusiveApply(live, conversationId, messageId, preview);
    if (outcome.status === 'busy') return { reason: 'already-settled', preview };
    if (outcome.status === 'settled') return { reason: 'already-settled', preview: outcome.preview };
    if (outcome.status === 'no-rpc') return { reason: 'no-rpc', preview };
    return { preview: outcome.preview };
  }
}
