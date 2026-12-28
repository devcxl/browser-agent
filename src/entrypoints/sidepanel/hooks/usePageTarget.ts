import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PageTargetBinding,
  PageTargetCandidatesResult,
  PageTargetFocusResult,
  PageTargetPageInfo,
  PageTargetVerification,
} from '@/shared/types/page-target';
import { PageTargetController } from '../page-target-controller';
import { getSharedRpc } from '@/shared/shared-rpc';
import { logger } from '@/shared/logger';

export interface PageTargetControllerLike {
  listCurrentWindow(): Promise<PageTargetCandidatesResult>;
  verify(binding: PageTargetBinding): Promise<PageTargetVerification>;
  focus(binding: PageTargetBinding): Promise<PageTargetFocusResult>;
  onStateChanged?(handler: () => void): () => void;
}

const EMPTY_VIEW: PageTargetCandidatesResult = {
  windowId: null,
  activePage: null,
  candidates: [],
};

/** 首页尚未创建会话时的固定目标暂存槽；首轮运行核验通过后迁移到新会话。 */
const DRAFT_TARGET_KEY = '__draft__';

export interface UsePageTargetResult {
  /** 当前会话固定的操作网页；null 表示跟随当前页。 */
  target: PageTargetBinding | null;
  /** 固定目标的最近核验结果，用于展示失效原因与禁用定位；跟随模式下为 null。 */
  verification: PageTargetVerification | null;
  /** 当前展示页（可能不可操作）；跟随模式下作为默认操作网页。 */
  currentPage: PageTargetPageInfo | null;
  candidates: PageTargetPageInfo[];
  loading: boolean;
  /** 正在核验用户刚固定的网页（独立于列表加载 loading） */
  verifying: boolean;
  /** i18n key；null 表示没有错误。 */
  errorKey: string | null;
  refresh: () => Promise<void>;
  /** 固定某个标签页为当前会话的操作网页（核验通过后生效）。 */
  pinTab: (tabId: number) => Promise<boolean>;
  /** 取消固定，回到跟随当前页。 */
  unpin: () => void;
  locate: () => Promise<boolean>;
  /** 运行启动前解析并核验操作网页：固定目标优先，否则跟随当前页；null 表示本轮无网页目标。 */
  resolveForRun: (conversationId: string) => Promise<PageTargetBinding | null>;
  /**
   * 显式采用一个已核验的页面目标（分屏交接时沿用原配对网页标签）。
   * 只设置该会话的固定目标，不自动填充其他会话，也不改变任何授权。
   */
  adoptTarget: (conversationId: string, binding: PageTargetBinding) => Promise<boolean>;
  /** 把错误显示在目标控件（例如运行前核验超时）。 */
  reportError: (key: string) => void;
  /** 首轮发送新建会话时，把首页暂存固定目标显式迁移到该新会话。 */
  promoteDraftTarget: (conversationId: string) => void;
}

/**
 * 按会话维护操作网页。
 *
 * - 默认跟随当前页：不保存固定目标，运行前读取当前活动网页并核验；
 * - 固定目标由用户显式选择，运行前/定位前由后台重新核验标签与窗口身份；
 * - 固定目标失效只影响页面操作，聊天仍可继续，绝不自动跳到其他页面。
 */
export function usePageTarget(
  conversationId: string | null,
  controllerOverride?: PageTargetControllerLike,
): UsePageTargetResult {
  const [targets, setTargets] = useState<Record<string, PageTargetBinding>>({});
  const [verifications, setVerifications] = useState<Record<string, PageTargetVerification>>({});
  const [view, setView] = useState<PageTargetCandidatesResult>(EMPTY_VIEW);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  /** 固定/核验请求序号：旧请求返回时不覆盖更新的选择结果 */
  const verifySeqRef = useRef(0);
  const conversationKey = conversationId ?? DRAFT_TARGET_KEY;

  const targetsRef = useRef(targets);
  const conversationRef = useRef(conversationId);
  const controllerRef = useRef<PageTargetControllerLike | null>(controllerOverride ?? null);
  const viewRef = useRef(view);

  useEffect(() => {
    conversationRef.current = conversationId;
  }, [conversationId]);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const setTargetFor = useCallback((conversation: string, binding: PageTargetBinding | null) => {
    const next = { ...targetsRef.current };
    if (binding) next[conversation] = binding;
    else delete next[conversation];
    // 先更新 ref，保证“选择后立即发送”的运行前核验能读到最新目标。
    targetsRef.current = next;
    setTargets(next);
  }, []);

  const setVerificationFor = useCallback(
    (conversation: string, verification: PageTargetVerification | null) => {
      setVerifications((prev) => {
        const next = { ...prev };
        if (verification) next[conversation] = verification;
        else delete next[conversation];
        return next;
      });
    },
    [],
  );

  const getController = useCallback(async (): Promise<PageTargetControllerLike> => {
    if (controllerRef.current) return controllerRef.current;
    const client = getSharedRpc();
    const controller = new PageTargetController(client);
    controllerRef.current = {
      listCurrentWindow: () => controller.listCurrentWindow(),
      verify: (binding) => controller.verify(binding),
      focus: (binding) => controller.focus(binding),
      onStateChanged: (handler) => {
        client.onNotification('browser.stateChanged', handler);
        return () => client.offNotification('browser.stateChanged');
      },
    };
    return controllerRef.current;
  }, []);

  const refresh = useCallback(async () => {
    let controller: PageTargetControllerLike;
    try {
      controller = await getController();
    } catch (err) {
      logger.warn('[PageTarget] 建立目标查询通道失败', err);
      setErrorKey('pageTarget.error.loadFailed');
      return;
    }

    setLoading(true);
    try {
      const result = await controller.listCurrentWindow();
      setView(result);
      setErrorKey(null);
    } catch (err) {
      logger.warn('[PageTarget] 读取当前窗口网页失败', err);
      setErrorKey('pageTarget.error.loadFailed');
    } finally {
      setLoading(false);
    }

    const conversation = conversationRef.current ?? DRAFT_TARGET_KEY;
    const binding =
      targetsRef.current[conversation] ??
      (conversationRef.current === null ? targetsRef.current[DRAFT_TARGET_KEY] : undefined);
    if (!binding) return;
    try {
      const verification = await controller.verify(binding);
      // 提交前确认目标与会话未变化：旧刷新核验不得覆盖更新选择的结果
      const latestConversation = conversationRef.current ?? DRAFT_TARGET_KEY;
      const latestBinding =
        targetsRef.current[latestConversation] ??
        (conversationRef.current === null ? targetsRef.current[DRAFT_TARGET_KEY] : undefined);
      if (latestConversation !== conversation || latestBinding !== binding) return;
      setVerificationFor(conversation, verification);
    } catch (err) {
      logger.warn('[PageTarget] 核验页面目标失败', err);
      if (conversationRef.current === conversation) {
        setErrorKey('pageTarget.error.verifyFailed');
      }
    }
  }, [getController, setVerificationFor]);

  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    verifySeqRef.current += 1;
    setVerifying(false);
    setErrorKey(null);
    void refresh();
  }, [conversationId, refresh]);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      try {
        const controller = await getController();
        if (disposed || !controller.onStateChanged) return;
        unsubscribe = controller.onStateChanged(() => {
          void refreshRef.current();
        });
      } catch {
        // 通知订阅只是实时性优化；失败时仍可在选择/运行前主动核验。
      }
    })();
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [getController]);

  const pinTab = useCallback(
    async (tabId: number): Promise<boolean> => {
      const conversation = conversationRef.current ?? DRAFT_TARGET_KEY;
      const page = viewRef.current.candidates.find((candidate) => candidate.tabId === tabId);
      if (!page) {
        setErrorKey('pageTarget.error.unavailable');
        return false;
      }

      let controller: PageTargetControllerLike;
      try {
        controller = await getController();
      } catch {
        setErrorKey('pageTarget.error.loadFailed');
        return false;
      }

      const binding: PageTargetBinding = {
        windowId: page.windowId,
        tabId: page.tabId,
        url: page.url,
        ...(page.title ? { title: page.title } : {}),
        boundAt: Date.now(),
      };
      const requestId = verifySeqRef.current + 1;
      verifySeqRef.current = requestId;
      setVerifying(true);
      try {
        const verification = await controller.verify(binding);
        // 核验期间用户又发起了更新的选择/取消固定/切会话：丢弃旧结果
        if (requestId !== verifySeqRef.current) return false;
        if (verification.status !== 'valid') {
          setErrorKey(`pageTarget.status.${verification.status}`);
          return false;
        }
        setTargetFor(conversation, verification.binding);
        if (conversation !== DRAFT_TARGET_KEY) setTargetFor(DRAFT_TARGET_KEY, null);
        setVerificationFor(conversation, verification);
        setErrorKey(null);
        return true;
      } catch (err) {
        if (requestId !== verifySeqRef.current) return false;
        logger.warn('[PageTarget] 固定操作网页失败', err);
        setErrorKey('pageTarget.error.selectionFailed');
        return false;
      } finally {
        if (requestId === verifySeqRef.current) setVerifying(false);
      }
    },
    [getController, setTargetFor, setVerificationFor],
  );

  const unpin = useCallback(() => {
    // 使进行中的核验请求失效，避免取消固定后被旧请求重新写回目标
    verifySeqRef.current += 1;
    setVerifying(false);
    const conversation = conversationRef.current ?? DRAFT_TARGET_KEY;
    const effective = targetsRef.current[conversation] ? conversation : DRAFT_TARGET_KEY;
    setTargetFor(effective, null);
    setVerificationFor(effective, null);
    setErrorKey(null);
  }, [setTargetFor, setVerificationFor]);

  const locate = useCallback(async (): Promise<boolean> => {
    const conversation = conversationRef.current ?? DRAFT_TARGET_KEY;
    const binding = targetsRef.current[conversation] ?? targetsRef.current[DRAFT_TARGET_KEY];
    if (!binding) return false;

    let controller: PageTargetControllerLike;
    try {
      controller = await getController();
    } catch {
      setErrorKey('pageTarget.error.loadFailed');
      return false;
    }

    try {
      const result = await controller.focus(binding);
      if (result.success) {
        setErrorKey(null);
        return true;
      }
      const verification = await controller.verify(binding);
      setVerificationFor(conversation, verification);
      return false;
    } catch (err) {
      logger.warn('[PageTarget] 定位网页失败', err);
      setErrorKey('pageTarget.error.focusFailed');
      return false;
    }
  }, [getController, setVerificationFor]);

  const resolveForRun = useCallback(
    async (conversation: string): Promise<PageTargetBinding | null> => {
      const explicit = targetsRef.current[conversation];
      // 首页暂存固定目标只允许首轮发送（当前视图仍在首页）迁移到新会话，
      // 不随切换到已有会话继承草稿目标。
      const draft =
        !explicit && conversationRef.current === null
          ? targetsRef.current[DRAFT_TARGET_KEY]
          : undefined;
      const binding = explicit ?? draft;

      let controller: PageTargetControllerLike;
      try {
        controller = await getController();
      } catch (err) {
        logger.warn('[PageTarget] 建立目标查询通道失败', err);
        if (conversationRef.current === conversation || conversationRef.current === null) {
          setErrorKey('pageTarget.error.verifyFailed');
        }
        return null;
      }

      if (binding) {
        try {
          const verification = await controller.verify(binding);
          if (verification.status === 'valid') {
            if (!explicit && draft) {
              // 首页暂存固定目标在首轮成功核验后迁移到新会话，避免下次运行重复采用旧草稿。
              setTargetFor(conversation, verification.binding);
            }
            if (draft) setTargetFor(DRAFT_TARGET_KEY, null);
            setVerificationFor(conversation, verification);
            return verification.binding;
          }
          setVerificationFor(conversation, verification);
          return null;
        } catch (err) {
          logger.warn('[PageTarget] 运行前核验页面目标失败', err);
          if (conversationRef.current === conversation || conversationRef.current === null) {
            setErrorKey('pageTarget.error.verifyFailed');
          }
          return null;
        }
      }

      // 跟随当前页：每次运行前读取最新活动网页并核验，运行中不改写本轮绑定。
      try {
        const result = await controller.listCurrentWindow();
        setView(result);
        const active = result.activePage;
        if (!active || !active.operable) return null;
        const followBinding: PageTargetBinding = {
          windowId: active.windowId,
          tabId: active.tabId,
          url: active.url,
          ...(active.title ? { title: active.title } : {}),
          boundAt: Date.now(),
        };
        const verification = await controller.verify(followBinding);
        return verification.status === 'valid' ? verification.binding : null;
      } catch (err) {
        logger.warn('[PageTarget] 运行前读取当前网页失败', err);
        if (conversationRef.current === conversation || conversationRef.current === null) {
          setErrorKey('pageTarget.error.verifyFailed');
        }
        return null;
      }
    },
    [getController, setTargetFor, setVerificationFor],
  );

  const adoptTarget = useCallback(
    async (conversation: string, binding: PageTargetBinding): Promise<boolean> => {
      let controller: PageTargetControllerLike;
      try {
        controller = await getController();
      } catch {
        return false;
      }
      try {
        const verification = await controller.verify(binding);
        if (verification.status !== 'valid') return false;
        setTargetFor(conversation, verification.binding);
        setVerificationFor(conversation, verification);
        setErrorKey(null);
        return true;
      } catch {
        return false;
      }
    },
    [getController, setTargetFor, setVerificationFor],
  );

  const reportError = useCallback((key: string) => {
    setErrorKey(key);
  }, []);

  /** 首轮发送新建会话时显式转移首页暂存固定目标，避免被已有会话误继承 */
  const promoteDraftTarget = useCallback(
    (conversation: string) => {
      const draft = targetsRef.current[DRAFT_TARGET_KEY];
      if (!draft) return;
      setTargetFor(conversation, draft);
      setTargetFor(DRAFT_TARGET_KEY, null);
      setErrorKey(null);
    },
    [setTargetFor],
  );

  const target =
    targets[conversationKey] ??
    (conversationId === null ? targets[DRAFT_TARGET_KEY] : null) ??
    null;
  const verification = target
    ? (verifications[conversationKey] ??
      (conversationId === null ? verifications[DRAFT_TARGET_KEY] : null) ??
      null)
    : null;

  return {
    target,
    verification,
    currentPage: view.activePage,
    candidates: view.candidates,
    loading,
    verifying,
    errorKey,
    refresh,
    pinTab,
    unpin,
    locate,
    resolveForRun,
    adoptTarget,
    reportError,
    promoteDraftTarget,
  };
}
