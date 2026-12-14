import { useCallback, useEffect, useRef, useState } from 'react';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitHandoffClaimResult,
  SplitHandoffInfo,
  SplitReturnResult,
  SplitViewPair,
} from '@/shared/types/split-view';
import { flushConversationFields } from './conversation-field-writer';
import { SplitViewController, type SplitHandoffConfirmResult } from '../split-view-controller';
import { getSharedRpc } from '../shared-rpc';

export interface SplitHandoffControllerLike {
  claimHandoff(handoffId: string): Promise<SplitHandoffClaimResult>;
  confirmHandoff(params: {
    handoffId: string;
    ok: boolean;
    conversationId?: string | null;
  }): Promise<SplitHandoffConfirmResult>;
  syncSelection(params: { handoffId?: string; conversationId: string | null }): Promise<boolean>;
  returnToWidget(params: {
    pair: SplitViewPair;
    conversationId: string | null;
  }): Promise<SplitReturnResult>;
}

export interface SplitHandoffAgentState {
  status: string;
  runningConversationId: string | null;
  hasControl: boolean;
  takeControl: () => Promise<boolean>;
  /** undefined 表示尚未收到后台快照；null 表示已附着到无会话状态 */
  attachedConversationId?: string | null;
}

export interface UseSplitHandoffOptions {
  isEmbedded: boolean;
  handoffId: string | null;
  activeConversationId: string | null;
  existsConversation: (id: string) => Promise<boolean>;
  selectConversation: (id: string | null) => void;
  adoptPageTarget: (
    conversationId: string,
    binding: PageTargetBinding,
  ) => Promise<boolean> | boolean | void;
  agent: SplitHandoffAgentState;
  controllerOverride?: SplitHandoffControllerLike;
}

export interface UseSplitHandoffResult {
  handoff: SplitHandoffInfo | null;
  pair: SplitViewPair | null;
  canReturn: boolean;
  busy: boolean;
  /** 正按顺序准备交接（会话/目标/控制权/确认），期间主界面不应启动新运行 */
  pending: boolean;
  noticeKey: string | null;
  /** 显式「返回悬浮聊天」：只释放本次配对并在原网页展开当前选中会话 */
  returnToWidget: () => Promise<boolean>;
  dismiss: () => void;
}

type Phase =
  | 'idle'
  | 'claiming'
  | 'selecting'
  | 'target'
  | 'control'
  | 'confirming'
  | 'ready'
  | 'failed';

const RETURN_NOTICE: Record<Exclude<SplitReturnResult['status'], 'returned'>, string> = {
  unproven: 'splitView.status.unproven',
  unsupported: 'splitView.status.unsupported',
  failed: 'splitView.status.exitFailed',
};

/**
 * 分屏主界面的交接认领与返回悬浮聊天。
 *
 * 顺序固定：认领交接 → 切到原会话 → 采用原配对网页目标 → 等后台快照确认
 * 控制权（仍在运行时按 #448 显式协议调用 takeControl）→ 才确认交接成功。
 * 任何一步失败都通知后台回退并保留原浮窗，不自动批准或取消任何请求。
 */
export function useSplitHandoff(options: UseSplitHandoffOptions): UseSplitHandoffResult {
  const {
    isEmbedded,
    handoffId,
    activeConversationId,
    existsConversation,
    selectConversation,
    adoptPageTarget,
    agent,
  } = options;
  const [handoff, setHandoff] = useState<SplitHandoffInfo | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [noticeKey, setNoticeKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const controllerRef = useRef<SplitHandoffControllerLike | null>(
    options.controllerOverride ?? null,
  );
  const checkingConversationRef = useRef(false);
  const adoptedTargetRef = useRef(false);
  const takingControlRef = useRef(false);
  const confirmingRef = useRef(false);
  const failedRef = useRef(false);
  const lastSyncedRef = useRef<string | null | undefined>(undefined);

  const getController = useCallback(async (): Promise<SplitHandoffControllerLike> => {
    if (controllerRef.current) return controllerRef.current;
    const controller = new SplitViewController(getSharedRpc());
    controllerRef.current = controller;
    return controller;
  }, []);

  // 新交接：重置一次性状态，重置认领/确认守卫
  useEffect(() => {
    setHandoff(null);
    setNoticeKey(null);
    checkingConversationRef.current = false;
    adoptedTargetRef.current = false;
    takingControlRef.current = false;
    confirmingRef.current = false;
    failedRef.current = false;
    lastSyncedRef.current = undefined;
    if (isEmbedded || !handoffId) {
      setPhase('idle');
      return;
    }
    setPhase('claiming');
    let cancelled = false;
    void (async () => {
      try {
        const controller = await getController();
        const result = await controller.claimHandoff(handoffId);
        if (cancelled) return;
        if (result.status !== 'ok') {
          setNoticeKey('splitView.status.handoffFailed');
          setPhase('failed');
          return;
        }
        setHandoff(result.handoff);
        setPhase('selecting');
      } catch {
        if (cancelled) return;
        setNoticeKey('splitView.status.handoffFailed');
        setPhase('failed');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getController, handoffId, isEmbedded]);

  const failHandoff = useCallback(
    async (detail: string, target?: SplitHandoffInfo) => {
      if (failedRef.current) return;
      failedRef.current = true;
      setNoticeKey('splitView.status.handoffFailed');
      setPhase('failed');
      void detail;
      if (!target) return;
      try {
        const controller = await getController();
        await controller.confirmHandoff({
          handoffId: target.handoffId,
          ok: false,
          conversationId: target.conversationId,
        });
      } catch {
        // 回退失败由后台超时兜底清理，原浮窗仍保持操作端
      }
    },
    [getController],
  );

  // 1) 切到交接会话；会话已被删除时不猜测替代目标
  useEffect(() => {
    if (!handoff || phase !== 'selecting') return;
    const targetId = handoff.conversationId;
    if (activeConversationId === targetId) {
      setPhase('target');
      return;
    }
    if (targetId === null) {
      selectConversation(null);
      return;
    }
    if (checkingConversationRef.current) return;
    checkingConversationRef.current = true;
    let cancelled = false;
    void (async () => {
      const exists = await existsConversation(targetId);
      if (cancelled) return;
      if (!exists) {
        await failHandoff('conversation-missing', handoff);
        return;
      }
      selectConversation(targetId);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    activeConversationId,
    existsConversation,
    failHandoff,
    handoff,
    phase,
    selectConversation,
  ]);

  // 2) 采用原配对网页目标（只设置该会话，不自动接管其他会话页面目标）
  useEffect(() => {
    if (!handoff || phase !== 'target') return;
    if (adoptedTargetRef.current) return;
    adoptedTargetRef.current = true;
    let cancelled = false;
    void (async () => {
      if (handoff.conversationId !== null) {
        const adopted = await adoptPageTarget(
          handoff.conversationId,
          handoff.pageTarget,
        );
        if (cancelled) return;
        if (adopted === false) {
          await failHandoff('target-invalid', handoff);
          return;
        }
      }
      if (!cancelled) setPhase('control');
    })();
    return () => {
      cancelled = true;
    };
  }, [adoptPageTarget, failHandoff, handoff, phase]);

  // 3) 等待后台快照；仍在运行时按显式交接协议取得操作端后才确认
  const {
    status: agentStatus,
    runningConversationId,
    hasControl,
    takeControl,
    attachedConversationId,
  } = agent;
  useEffect(() => {
    if (!handoff || phase !== 'control') return;
    if (attachedConversationId === undefined) return;
    if (attachedConversationId !== handoff.conversationId) return;
    const activeForConversation =
      agentStatus !== 'idle' && runningConversationId === handoff.conversationId;
    if (activeForConversation && hasControl === false) {
      if (takingControlRef.current) return;
      takingControlRef.current = true;
      void Promise.resolve(takeControl())
        .then((ok) => {
          if (failedRef.current) return;
          if (!ok) {
            void failHandoff('control-failed', handoff);
            return;
          }
          setPhase('confirming');
        })
        .catch(() => {
          void failHandoff('control-failed', handoff);
        });
      return;
    }
    setPhase('confirming');
  }, [
    agentStatus,
    attachedConversationId,
    failHandoff,
    handoff,
    hasControl,
    phase,
    runningConversationId,
    takeControl,
  ]);

  // 4) 确认交接：后台据此收起原浮窗；失败则回退保留原浮窗
  useEffect(() => {
    if (!handoff || phase !== 'confirming') return;
    if (confirmingRef.current) return;
    confirmingRef.current = true;
    void (async () => {
      try {
        const controller = await getController();
        const result = await controller.confirmHandoff({
          handoffId: handoff.handoffId,
          ok: true,
          conversationId: activeConversationId,
        });
        if (!result.ok) {
          failedRef.current = true;
          setNoticeKey('splitView.status.handoffFailed');
          setPhase('failed');
          return;
        }
        setPhase('ready');
      } catch {
        failedRef.current = true;
        setNoticeKey('splitView.status.handoffFailed');
        setPhase('failed');
      }
    })();
  }, [activeConversationId, getController, handoff, phase]);

  // 主界面切换会话后同步给原网页标签记录（直接关闭聊天标签也能恢复最新会话）
  useEffect(() => {
    if (phase !== 'ready' || !handoff) return;
    if (lastSyncedRef.current === activeConversationId) return;
    lastSyncedRef.current = activeConversationId;
    void (async () => {
      try {
        const controller = await getController();
        await controller.syncSelection({
          handoffId: handoff.handoffId,
          conversationId: activeConversationId,
        });
      } catch {
        // 展示同步失败不影响当前聊天/运行；返回时仍会携带当前选中会话
      }
    })();
  }, [activeConversationId, getController, handoff, phase]);

  const returnToWidget = useCallback(async (): Promise<boolean> => {
    if (busyRef.current || !handoff) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      await flushConversationFields();
      const controller = await getController();
      const result = await controller.returnToWidget({
        pair: handoff.pair,
        conversationId: activeConversationId,
      });
      if (result.status === 'returned') {
        setNoticeKey(null);
        return true;
      }
      setNoticeKey(RETURN_NOTICE[result.status] ?? 'splitView.error.exit');
      return false;
    } catch {
      setNoticeKey('splitView.error.exit');
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [activeConversationId, getController, handoff]);

  const dismiss = useCallback(() => setNoticeKey(null), []);

  return {
    handoff,
    pair: handoff?.pair ?? null,
    canReturn: phase === 'ready' && handoff !== null && !busy,
    busy,
    pending:
      phase === 'claiming' ||
      phase === 'selecting' ||
      phase === 'target' ||
      phase === 'control' ||
      phase === 'confirming',
    noticeKey,
    returnToWidget,
    dismiss,
  };
}
