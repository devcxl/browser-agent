import { useCallback, useEffect, useRef, useState } from 'react';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type {
  SplitHandoffClaimResult,
  SplitHandoffInfo,
  SplitPendingInput,
  SplitReturnResult,
  SplitViewPair,
} from '@/shared/types/split-view';
import { flushConversationFields } from './conversation-field-writer';
import { SplitViewController, type SplitHandoffConfirmResult } from '../split-view-controller';
import { getSharedRpc } from '../shared-rpc';

export interface SplitHandoffControllerLike {
  claimHandoff(handoffId?: string): Promise<SplitHandoffClaimResult>;
  confirmHandoff(params: {
    handoffId: string;
    ok: boolean;
    conversationId?: string | null;
  }): Promise<SplitHandoffConfirmResult>;
  syncSelection(params: { handoffId?: string; conversationId: string | null }): Promise<boolean>;
  takePendingInput(handoffId: string): Promise<SplitPendingInput | null>;
  returnToWidget(params: {
    pair: SplitViewPair;
    conversationId: string | null;
  }): Promise<SplitReturnResult>;
}

export interface SplitHandoffAgentState {
  status: string;
  runningConversationId: string | null;
  hasControl: boolean;
  takeControl?: () => Promise<boolean>;
  /** undefined 表示尚未收到后台快照；null 表示已附着到无会话状态 */
  attachedConversationId?: string | null;
}

export interface UseSplitHandoffOptions {
  isEmbedded: boolean;
  /** 是否为 split=1 的主界面标签（无 handoff 参数时也尝试按发送标签恢复已消费交接） */
  isSplitMain?: boolean;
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
  /** 仅原配对由本次创建且仍可证明时开放返回悬浮聊天 */
  canReturn: boolean;
  busy: boolean;
  /** 正按顺序准备交接（会话/目标/快照/确认），期间主界面不应启动新运行 */
  pending: boolean;
  noticeKey: string | null;
  /** 一次性取回的临时输入（首页草稿/排队消息）；恢复态刷新时为空 */
  pendingInput: SplitPendingInput | null;
  /** 显式「返回悬浮聊天」：只释放本次配对并在原网页展开当前选中会话 */
  returnToWidget: () => Promise<boolean>;
  dismiss: () => void;
}

type Phase =
  | 'idle'
  | 'claiming'
  | 'selecting'
  | 'restoring'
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

function clearHandoffQueryParam(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('handoff')) return;
    url.searchParams.delete('handoff');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // 地址清理失败不影响交接完成
  }
}

/**
 * 分屏主界面的交接认领与返回悬浮聊天。
 *
 * 首次认领（ok）：切到原会话 → 采用原配对网页目标 → 等后台快照附着 →
 * 确认交接（后台原子核验配对并把控制权交给本聊天标签；失败则保留原控制端）。
 * 已消费后的刷新（restored）：只恢复当前展示会话/配对/返回入口，不重放目标采用、
 * 控制权接管或确认。任何失败都通知后台回退并保留原浮窗。
 */
export function useSplitHandoff(options: UseSplitHandoffOptions): UseSplitHandoffResult {
  const {
    isEmbedded,
    isSplitMain = false,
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
  const [pendingInput, setPendingInput] = useState<SplitPendingInput | null>(null);
  const busyRef = useRef(false);
  const controllerRef = useRef<SplitHandoffControllerLike | null>(
    options.controllerOverride ?? null,
  );
  const checkingConversationRef = useRef(false);
  const adoptedTargetRef = useRef(false);
  const confirmingRef = useRef(false);
  const failedRef = useRef(false);
  const restoredRef = useRef(false);
  const takenInputRef = useRef(false);
  const lastSyncedRef = useRef<string | null | undefined>(undefined);

  const getController = useCallback(async (): Promise<SplitHandoffControllerLike> => {
    if (controllerRef.current) return controllerRef.current;
    const controller = new SplitViewController(getSharedRpc());
    controllerRef.current = controller;
    return controller;
  }, []);

  // 新交接：重置一次性状态与守卫
  useEffect(() => {
    setHandoff(null);
    setNoticeKey(null);
    setPendingInput(null);
    checkingConversationRef.current = false;
    adoptedTargetRef.current = false;
    confirmingRef.current = false;
    failedRef.current = false;
    restoredRef.current = false;
    takenInputRef.current = false;
    lastSyncedRef.current = undefined;
    if (isEmbedded || (handoffId === null && !isSplitMain)) {
      setPhase('idle');
      return;
    }
    setPhase('claiming');
    let cancelled = false;
    void (async () => {
      try {
        const controller = await getController();
        const result = await controller.claimHandoff(handoffId ?? undefined);
        if (cancelled) return;
        if (result.status === 'ok') {
          setHandoff(result.handoff);
          setPhase('selecting');
          return;
        }
        if (result.status === 'restored') {
          restoredRef.current = true;
          setHandoff(result.handoff);
          setPhase('restoring');
          return;
        }
        // 普通 split=1 主界面（非交接）没有记录时不提示失败。
        if (handoffId === null && isSplitMain) {
          setPhase('idle');
          return;
        }
        setNoticeKey('splitView.status.handoffFailed');
        setPhase('failed');
      } catch {
        if (cancelled) return;
        if (handoffId === null && isSplitMain) {
          setPhase('idle');
          return;
        }
        setNoticeKey('splitView.status.handoffFailed');
        setPhase('failed');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getController, handoffId, isEmbedded, isSplitMain]);

  const failHandoff = useCallback(
    async (target?: SplitHandoffInfo) => {
      if (failedRef.current) return;
      failedRef.current = true;
      setNoticeKey('splitView.status.handoffFailed');
      setPhase('failed');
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

  // 1) 首次交接切到原会话；恢复态只切回当前展示会话
  useEffect(() => {
    if (!handoff || (phase !== 'selecting' && phase !== 'restoring')) return;
    const targetId =
      phase === 'restoring' ? handoff.currentConversationId : handoff.conversationId;
    if (activeConversationId === targetId) {
      setPhase(phase === 'restoring' ? 'ready' : 'target');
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
        if (phase === 'restoring') {
          selectConversation(null);
          return;
        }
        await failHandoff(handoff);
        return;
      }
      selectConversation(targetId);
    })();
    return () => {
      cancelled = true;
      checkingConversationRef.current = false;
    };
  }, [
    activeConversationId,
    existsConversation,
    failHandoff,
    handoff,
    phase,
    selectConversation,
  ]);

  // 2) 仅首次交接采用原配对网页目标（恢复态刷新不重放页面目标 adopt）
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
          await failHandoff(handoff);
          return;
        }
      }
      if (!cancelled) setPhase('control');
    })();
    return () => {
      cancelled = true;
    };
  }, [adoptPageTarget, failHandoff, handoff, phase]);

  // 3) 等待后台快照附着；不提前调用 takeControl，控制权由后台确认交接时原子移交
  useEffect(() => {
    if (!handoff || phase !== 'control') return;
    const attached = agent.attachedConversationId;
    if (attached === undefined) return;
    if (attached !== handoff.conversationId) return;
    setPhase('confirming');
  }, [agent.attachedConversationId, handoff, phase]);

  // 4) 确认交接：后台同一提交协议核验配对、收起原页并原子移交控制权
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
          await failHandoff(handoff);
          return;
        }
        clearHandoffQueryParam();
        setPhase('ready');
      } catch {
        await failHandoff(handoff);
      }
    })();
  }, [activeConversationId, failHandoff, getController, handoff, phase]);

  // 5) 首次交接完成后一次性取回首页草稿/排队消息；恢复态不重放
  useEffect(() => {
    if (phase !== 'ready' || !handoff || restoredRef.current || takenInputRef.current) return;
    takenInputRef.current = true;
    void (async () => {
      try {
        const controller = await getController();
        const input = await controller.takePendingInput(handoff.handoffId);
        if (input) setPendingInput(input);
      } catch {
        // 临时输入取回失败不阻断交接，至少不静默重复发送
      }
    })();
  }, [getController, handoff, phase]);

  // 恢复态刷新也清理地址栏 handoff 参数（一次性凭据不再重放）
  useEffect(() => {
    if (phase === 'ready' && restoredRef.current) clearHandoffQueryParam();
  }, [phase]);

  // 主界面切换会话后同步给原网页标签记录（直接关闭聊天标签也能恢复最新会话）
  useEffect(() => {
    if (phase !== 'ready' || !handoff) return;
    if (restoredRef.current && lastSyncedRef.current === undefined) {
      lastSyncedRef.current = activeConversationId;
      return;
    }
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
    if (busyRef.current || !handoff || !handoff.canExit) return false;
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
    canReturn: phase === 'ready' && handoff !== null && handoff.canExit && !busy,
    busy,
    pending:
      phase === 'claiming' ||
      phase === 'selecting' ||
      phase === 'restoring' ||
      phase === 'target' ||
      phase === 'control' ||
      phase === 'confirming',
    noticeKey,
    pendingInput,
    returnToWidget,
    dismiss,
  };
}
