import { useCallback, useEffect, useRef, useState } from 'react';
import type { PageTargetBinding, PageTargetVerification } from '@/shared/types/page-target';
import type {
  SplitViewCapability,
  SplitViewExitResult,
  SplitViewExitStatus,
  SplitViewOpenResult,
  SplitViewOpenStatus,
  SplitViewPair,
  SplitReturnResult,
} from '@/shared/types/split-view';
import { flushConversationFields } from './conversation-field-writer';
import { SplitViewController } from '../split-view-controller';
import { getSharedRpc } from '@/shared/shared-rpc';

export interface SplitViewControllerLike {
  capability(): Promise<SplitViewCapability>;
  open(binding: PageTargetBinding): Promise<SplitViewOpenResult>;
  exit(pair: SplitViewPair): Promise<SplitViewExitResult>;
  returnToWidget?(params: {
    pair: SplitViewPair;
    conversationId: string | null;
  }): Promise<SplitReturnResult>;
}

/** 打开结果 → 界面提示文案 key；失败原因必须可理解且不泄露页面内容。 */
const OPEN_NOTICE: Record<SplitViewOpenStatus, string> = {
  created: 'splitView.status.created',
  paired: 'splitView.status.paired',
  occupied: 'splitView.status.occupied',
  unsupported: 'splitView.status.unsupported',
  missing: 'splitView.status.missing',
  moved: 'splitView.status.moved',
  navigated: 'splitView.status.navigated',
  restricted: 'splitView.status.restricted',
  untrustedWindow: 'splitView.status.untrustedWindow',
  failed: 'splitView.status.failed',
};

const EXIT_NOTICE: Record<SplitViewExitStatus, string> = {
  released: 'splitView.status.released',
  unproven: 'splitView.status.unproven',
  unsupported: 'splitView.status.unsupported',
  failed: 'splitView.status.exitFailed',
};

const RETURN_NOTICE: Record<Exclude<SplitReturnResult['status'], 'returned'>, string> = {
  unproven: 'splitView.status.unproven',
  unsupported: 'splitView.status.unsupported',
  failed: 'splitView.status.exitFailed',
};

export interface UseSplitViewResult {
  capability: SplitViewCapability | null;
  /** 最近一次操作的提示 key；null 表示没有提示。 */
  noticeKey: string | null;
  busy: boolean;
  /** 已创建或已确认的配对；退出按钮只在 canExit 时出现。 */
  pair: SplitViewPair | null;
  canOpen: boolean;
  canExit: boolean;
  open: () => Promise<void>;
  exit: () => Promise<void>;
  /** 显式返回悬浮聊天：只对可证明由本次创建且仍匹配的配对开放 */
  canReturnToWidget: boolean;
  returnBusy: boolean;
  returnNoticeKey: string | null;
  returnToWidget: () => Promise<boolean>;
  dismiss: () => void;
}

/**
 * 主界面的原生分屏入口状态。
 *
 * 能力探测只用于提前说明不支持；是否真正可创建仍由后台在点击时核验。
 * 只有后台确认「本次创建且仍匹配」的配对才允许退出，复用用户已有分屏不提供退出。
 */
export function useSplitView(
  target: PageTargetBinding | null,
  verification: PageTargetVerification | null,
  controllerOverride?: SplitViewControllerLike,
  activeConversationId?: string | null,
): UseSplitViewResult {
  const [capability, setCapability] = useState<SplitViewCapability | null>(null);
  const [noticeKey, setNoticeKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pair, setPair] = useState<SplitViewPair | null>(null);
  const [canExit, setCanExit] = useState(false);
  const [returnNoticeKey, setReturnNoticeKey] = useState<string | null>(null);
  const [returnBusy, setReturnBusy] = useState(false);
  const controllerRef = useRef<SplitViewControllerLike | null>(controllerOverride ?? null);

  const getController = useCallback(async (): Promise<SplitViewControllerLike> => {
    if (controllerRef.current) return controllerRef.current;
    const controller = new SplitViewController(getSharedRpc());
    controllerRef.current = controller;
    return controller;
  }, []);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const controller = await getController();
        const result = await controller.capability();
        if (!disposed) setCapability(result);
      } catch {
        // 能力探测失败不阻止尝试；后台打开时会再次判断并返回明确状态。
      }
    })();
    return () => {
      disposed = true;
    };
  }, [getController]);

  const open = useCallback(async () => {
    if (busy) return;
    // 不支持环境优先说明原因，不因“未选目标”掩盖能力限制。
    if (capability?.supported === false) {
      setNoticeKey('splitView.status.unsupported');
      return;
    }
    if (!target || verification?.status !== 'valid') {
      setNoticeKey('splitView.status.missing');
      return;
    }

    let controller: SplitViewControllerLike;
    try {
      controller = await getController();
    } catch {
      setNoticeKey('splitView.error.open');
      return;
    }

    setBusy(true);
    try {
      const result = await controller.open(target);
      setNoticeKey(OPEN_NOTICE[result.status]);
      if (result.status === 'created' || result.status === 'paired') {
        if (result.pair) setPair(result.pair);
        setCanExit(result.canExit === true);
      }
    } catch {
      setNoticeKey('splitView.error.open');
    } finally {
      setBusy(false);
    }
  }, [busy, capability, getController, target, verification]);

  const exit = useCallback(async () => {
    if (busy || !pair) return;

    let controller: SplitViewControllerLike;
    try {
      controller = await getController();
    } catch {
      setNoticeKey('splitView.error.exit');
      return;
    }

    setBusy(true);
    try {
      const result = await controller.exit(pair);
      setNoticeKey(EXIT_NOTICE[result.status]);
      if (result.status === 'released') {
        setPair(null);
        setCanExit(false);
      } else if (result.status === 'unproven' || result.status === 'unsupported') {
        // 无法证明或环境不支持时不再提供自动退出，避免重复无效操作。
        setCanExit(false);
      }
    } catch {
      setNoticeKey('splitView.error.exit');
    } finally {
      setBusy(false);
    }
  }, [busy, getController, pair]);

  const canReturnToWidget = canExit && pair !== null;

  const returnToWidget = useCallback(async (): Promise<boolean> => {
    if (busy || returnBusy || !pair || !canExit) return false;
    let controller: SplitViewControllerLike;
    try {
      controller = await getController();
    } catch {
      setReturnNoticeKey('splitView.error.exit');
      return false;
    }
    if (typeof controller.returnToWidget !== 'function') {
      setReturnNoticeKey('splitView.error.exit');
      return false;
    }
    setReturnBusy(true);
    try {
      await flushConversationFields();
      const result = await controller.returnToWidget({
        pair,
        conversationId: activeConversationId ?? null,
      });
      if (result.status === 'returned') {
        setReturnNoticeKey(null);
        setNoticeKey(null);
        setPair(null);
        setCanExit(false);
        return true;
      }
      setReturnNoticeKey(RETURN_NOTICE[result.status] ?? 'splitView.error.exit');
      return false;
    } catch {
      setReturnNoticeKey('splitView.error.exit');
      return false;
    } finally {
      setReturnBusy(false);
    }
  }, [activeConversationId, busy, canExit, getController, pair, returnBusy]);

  const dismiss = useCallback(() => {
    setNoticeKey(null);
    setReturnNoticeKey(null);
  }, []);

  return {
    capability,
    noticeKey,
    busy,
    pair,
    canOpen: target !== null && verification?.status === 'valid' && !busy,
    canExit: canExit && pair !== null,
    canReturnToWidget,
    returnBusy,
    returnNoticeKey,
    returnToWidget,
    open,
    exit,
    dismiss,
  };
}
