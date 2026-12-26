import { useCallback, useEffect, useRef, useState } from 'react';
import { flushConversationFields } from './conversation-field-writer';
import { readWidgetSessionToken } from '@/shared/widget-session';
import type {
  SplitPendingInput,
  SplitViewCapability,
  SplitWidgetExpandResult,
  SplitWidgetExpandStatus,
} from '@/shared/types/split-view';
import { SplitViewController } from '../split-view-controller';
import { getSharedRpc } from '@/shared/shared-rpc';

export interface WidgetSplitControllerLike {
  capability(): Promise<SplitViewCapability>;
  expandWidget(params: {
    token?: string;
    conversationId: string | null;
    pendingInput?: SplitPendingInput;
  }): Promise<SplitWidgetExpandResult>;
}

const EXPAND_NOTICE: Record<Exclude<SplitWidgetExpandStatus, 'handedOff'>, string> = {
  occupied: 'splitView.status.occupied',
  unsupported: 'splitView.status.unsupported',
  missing: 'splitView.status.missing',
  moved: 'splitView.status.moved',
  navigated: 'splitView.status.navigated',
  restricted: 'splitView.status.restricted',
  untrustedWindow: 'splitView.status.untrustedWindow',
  failed: 'splitView.status.handoffFailed',
};

export interface UseWidgetSplitExpandResult {
  capability: SplitViewCapability | null;
  /** 展开成功返回 true；失败保持原浮窗可用并给出提示。 */
  expand: (conversationId: string | null, pendingInput?: SplitPendingInput) => Promise<boolean>;
  /** 用户显式展开；成功后由调用方暂停旧浮窗视图。 */
  noticeKey: string | null;
  busy: boolean;
  canExpand: boolean;
  dismiss: () => void;
}

/**
 * 内嵌浮窗的「展开到主界面」入口状态。
 *
 * 能力来自后台可信扩展通信（不是宿主页面可写的 host-info）；只有用户显式点击
 * 才触发，展开前先 flush 当前会话的草稿/阅读位置，失败不丢输入也不中断运行。
 */
export function useWidgetSplitExpand(
  isEmbedded: boolean,
  controllerOverride?: WidgetSplitControllerLike,
): UseWidgetSplitExpandResult {
  const [capability, setCapability] = useState<SplitViewCapability | null>(null);
  const [noticeKey, setNoticeKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const controllerRef = useRef<WidgetSplitControllerLike | null>(controllerOverride ?? null);
  const busyRef = useRef(false);

  const getController = useCallback(async (): Promise<WidgetSplitControllerLike> => {
    if (controllerRef.current) return controllerRef.current;
    const controller = new SplitViewController(getSharedRpc());
    controllerRef.current = controller;
    return controller;
  }, []);

  useEffect(() => {
    if (!isEmbedded) return;
    let disposed = false;
    void (async () => {
      try {
        const controller = await getController();
        const result = await controller.capability();
        if (!disposed) setCapability(result);
      } catch {
        // 能力探测失败按不可用处理：禁用展开并说明原因，浮窗仍完整可用。
        if (!disposed) setCapability({ supported: false, reason: 'unsupported' });
      }
    })();
    return () => {
      disposed = true;
    };
  }, [getController, isEmbedded]);

  const expand = useCallback(
    async (conversationId: string | null, pendingInput?: SplitPendingInput): Promise<boolean> => {
      if (!isEmbedded || busyRef.current) return false;
      if (capability?.supported === false) {
        setNoticeKey('splitView.status.unsupported');
        return false;
      }
      busyRef.current = true;
      setBusy(true);
      try {
        // 交接前先落盘草稿/阅读位置，避免主界面读到旧内容或丢最后几个字符。
        await flushConversationFields();
        const controller = await getController();
        const token = readWidgetSessionToken(window.location.search);
        const result = await controller.expandWidget({
          ...(token ? { token } : {}),
          conversationId,
          ...(pendingInput ? { pendingInput } : {}),
        });
        if (result.status === 'handedOff') {
          setNoticeKey(null);
          return true;
        }
        setNoticeKey(EXPAND_NOTICE[result.status] ?? 'splitView.status.handoffFailed');
        return false;
      } catch {
        setNoticeKey('splitView.error.expandFailed');
        return false;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [capability, getController, isEmbedded],
  );

  const dismiss = useCallback(() => setNoticeKey(null), []);

  return {
    capability,
    expand,
    noticeKey,
    busy,
    canExpand: capability?.supported === true,
    dismiss,
  };
}
