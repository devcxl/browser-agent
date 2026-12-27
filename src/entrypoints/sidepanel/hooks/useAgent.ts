import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfirmDecision } from '../types';
import type { AgentRunContinuationInput, DataGrantScope } from '@/shared/types/agent';
import type { ProviderConfig, ProviderModelConfig } from '@/shared/types';
import type { AgentPlan } from '@/shared/types/plan';
import type { TabClassificationCommandResult } from '@/shared/types/tab-classification';
import type { HandoverOutcome, HandoverRequest } from '@/shared/types/handover';
import type { CitationSource } from '@/shared/types/citation';
import type { PageTargetBinding } from '@/shared/types/page-target';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import type {
  CloseAgentWorkspaceResult,
  CollapseAgentWorkspaceResult,
} from '@/agent/agent-workspace';
import type { ReasoningEffort } from '@/shared/types';
import {
  AGENT_RUN_PORT,
  AGENT_RUN_PROTOCOL,
  isActiveRunState,
  isAgentRunHostMessage,
  type AgentRunClientCommand,
  type AgentRunClientCommandInput,
  type AgentRunControlResponse,
  type AgentRunHostMessage,
  type AgentRunResumeResponse,
  type AgentRunSnapshot,
  type AgentRunStartPayload,
  type AgentRunStartResponse,
} from '@/shared/agent-run';
import type { PageTaskPauseInfo } from '@/shared/run-continuity';
import {
  AgentRunEngine,
  type AgentCallbacks,
  type AgentEngineState,
} from '@/agent/agent-run-engine';
import { logger } from '@/shared/logger';

export type { AgentCallbacks };

const INITIAL_STATE: AgentEngineState = {
  status: 'idle',
  runState: 'idle',
  error: null,
  lastRunOutcome: null,
  runningConversationId: null,
  runPageTarget: null,
  pause: null,
};

export interface UseAgentResult extends AgentEngineState {
  run: (
    conversationId: string,
    userMessage: string,
    providerConfig: ProviderConfig,
    model: string,
    reasoningEffort?: ReasoningEffort,
    modelConfig?: ProviderModelConfig,
    approvedPlan?: AgentPlan,
    onPlanConsumed?: () => void,
    selectedTabs?: Array<{ id: number; windowId?: number; title?: string; url?: string }>,
    pageTarget?: PageTargetBinding,
    continuation?: AgentRunContinuationInput,
  ) => Promise<void>;
  abort: () => void;
  setCallbacks: (cb: AgentCallbacks) => void;
  resolveConfirm: (decision: ConfirmDecision, pendingRequestId?: string) => Promise<boolean>;
  resolveDataGrant: (scope: DataGrantScope, pendingRequestId?: string) => Promise<boolean>;
  resolveHandover: (outcome: HandoverOutcome, pendingRequestId?: string) => Promise<boolean>;
  focusHandoverTab: (request: HandoverRequest) => Promise<boolean>;
  openSource: (source: CitationSource) => Promise<boolean>;
  setApprovedPlan: (plan: AgentPlan | null) => Promise<boolean>;
  /** 应用整理预览（由运行宿主/后台批量分组）；返回结构化结果 */
  applyTabClassification: (
    conversationId: string,
    messageId: string,
  ) => Promise<TabClassificationCommandResult | null>;
  /** 取消整理预览（零变更） */
  dismissTabClassification: (
    conversationId: string,
    messageId: string,
  ) => Promise<TabClassificationCommandResult | null>;
  closeWorkspaceTabs: (conversationId: string) => Promise<CloseAgentWorkspaceResult | null>;
  collapseWorkspaceGroup: (conversationId: string) => Promise<CollapseAgentWorkspaceResult | null>;
  restoreWorkspace: (
    conversationId: string,
    stored?: AgentWorkspaceRecord | null,
  ) => Promise<AgentWorkspaceRecord | null>;
  /** 若界面重载后运行仍在后台可达，附上该会话的运行并恢复最新进度 */
  attachConversation: (conversationId: string | null) => void;
  /** 后台恢复出“执行者丢失”时递增，聊天上下文据此重新载入已标记的中断片段 */
  historyRevision: number;
  /** 当前界面是否是该运行的操作端（发送/停止/审批） */
  hasControl: boolean;
  /** 页面任务暂停原因与最后进度；null 表示无暂停 */
  pause: PageTaskPauseInfo | null;
  /** 用户手动「继续」：后台重新核验后才启动只读续跑，不直接执行旧步骤 */
  resumeTask: () => Promise<boolean>;
  /** 用户明确点击接管：请求后台把当前会话操作端切换到本视图；失败保持原控制端 */
  takeControl: () => Promise<boolean>;
  /**
   * 最近一次已收到后台快照的会话（undefined 表示尚未附着完成）。
   * 供分屏交接等待“会话已附着并取得最新控制权/运行状态”后再确认。
   */
  attachedConversationId?: string | null;
}

function runtimeAvailable(): boolean {
  try {
    return (
      typeof browser !== 'undefined' &&
      typeof (browser as unknown as { runtime?: { connect?: unknown } }).runtime?.connect ===
        'function'
    );
  } catch {
    return false;
  }
}

/** 本地运行引擎路径：仅在没有扩展 runtime 的环境（单测/独立预览）使用。 */
function useAgentLocal(): UseAgentResult {
  const [state, setState] = useState<AgentEngineState>(INITIAL_STATE);
  const callbacksRef = useRef<AgentCallbacks>({});
  const mountedRef = useRef(true);
  const engineRef = useRef<AgentRunEngine | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!engineRef.current) {
    engineRef.current = new AgentRunEngine({
      getCallbacks: () => callbacksRef.current,
      onState: (next) => {
        if (mountedRef.current) setState({ ...next });
      },
    });
  }
  const engine = engineRef.current;

  const setCallbacks = useCallback((cb: AgentCallbacks) => {
    callbacksRef.current = cb;
  }, []);

  const run = useCallback<UseAgentResult['run']>(
    async (...args) => {
      await engine.run(...args);
    },
    [engine],
  );
  const abort = useCallback(() => engine.abort(), [engine]);
  const resolveConfirm = useCallback(
    async (decision: ConfirmDecision, _pendingRequestId?: string) => {
      engine.resolveConfirm(decision);
      return true;
    },
    [engine],
  );
  const resolveDataGrant = useCallback(
    async (scope: DataGrantScope, _pendingRequestId?: string) => {
      engine.resolveDataGrant(scope);
      return true;
    },
    [engine],
  );
  const resolveHandover = useCallback(
    async (outcome: HandoverOutcome, _pendingRequestId?: string) => {
      engine.resolveHandover(outcome);
      return true;
    },
    [engine],
  );
  const focusHandoverTab = useCallback(
    (request: HandoverRequest) => engine.focusHandoverTab(request),
    [engine],
  );
  const openSource = useCallback((source: CitationSource) => engine.openSource(source), [engine]);
  const setApprovedPlan = useCallback(
    async (plan: AgentPlan | null) => {
      engine.setApprovedPlan(plan);
      return true;
    },
    [engine],
  );
  const applyTabClassification = useCallback(
    async (_conversationId: string, _messageId: string) =>
      null as TabClassificationCommandResult | null,
    [],
  );
  const dismissTabClassification = useCallback(
    async (_conversationId: string, _messageId: string) =>
      null as TabClassificationCommandResult | null,
    [],
  );
  const closeWorkspaceTabs = useCallback(
    (conversationId: string) => engine.closeWorkspaceTabs(conversationId),
    [engine],
  );
  const collapseWorkspaceGroup = useCallback(
    (conversationId: string) => engine.collapseWorkspaceGroup(conversationId),
    [engine],
  );
  const restoreWorkspace = useCallback(
    (conversationId: string, stored?: AgentWorkspaceRecord | null) =>
      engine.restoreWorkspace(conversationId, stored),
    [engine],
  );
  const attachConversation = useCallback((_conversationId: string | null) => {}, []);
  const resumeTask = useCallback(async () => false, []);
  const takeControl = useCallback(async () => true, []);

  return {
    ...state,
    pause: state.pause ?? null,
    run,
    abort,
    setCallbacks,
    resolveConfirm,
    resolveDataGrant,
    resolveHandover,
    focusHandoverTab,
    openSource,
    setApprovedPlan,
    applyTabClassification,
    dismissTabClassification,
    closeWorkspaceTabs,
    collapseWorkspaceGroup,
    restoreWorkspace,
    attachConversation,
    historyRevision: 0,
    hasControl: true,
    resumeTask,
    takeControl,
  };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface RunWaiter {
  conversationId: string;
  runId?: string;
  resolve: () => void;
}

/** 后台运行宿主客户端：界面重载后重新附着同一次运行，不重发消息。 */
function useAgentRemote(enabled: boolean): UseAgentResult {
  const [state, setState] = useState<AgentEngineState>(INITIAL_STATE);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [hasControl, setHasControl] = useState(true);
  const [attachedConversationId, setAttachedConversationId] = useState<string | null | undefined>(
    undefined,
  );
  const controlEpochRef = useRef(0);
  const callbacksRef = useRef<AgentCallbacks>({});
  const portRef = useRef<ReturnType<typeof browser.runtime.connect> | null>(null);
  const pendingRef = useRef(new Map<string, PendingRequest>());
  const runWaitersRef = useRef<Set<RunWaiter>>(new Set());
  const subscribedRef = useRef<string | null>(null);
  const runContextRef = useRef<{
    conversationId: string;
    runId: string;
  } | null>(null);
  /** 暂停/结果未知的记录仍保留原运行身份，供手动「继续」重新核验 */
  const pausedRunRef = useRef<{
    conversationId: string;
    runId: string;
  } | null>(null);
  const requestSeqRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nextRequestId = useCallback(() => {
    requestSeqRef.current += 1;
    return `req-${requestSeqRef.current}`;
  }, []);

  const resolveWaiters = useCallback((conversationId: string, runId?: string) => {
    const remaining = new Set<RunWaiter>();
    for (const waiter of runWaitersRef.current) {
      // 已知 runId 的终态只结算同一运行；尚未拿到 start 响应的新 waiter 不能被
      // 同会话旧运行的 finished 提前结算（否则会误触发计划消费并脱离新运行）。
      const match =
        waiter.conversationId === conversationId && (runId === undefined || waiter.runId === runId);
      if (match) waiter.resolve();
      else remaining.add(waiter);
    }
    runWaitersRef.current = remaining;
  }, []);

  const send = useCallback((message: AgentRunClientCommand): boolean => {
    const port = portRef.current;
    if (!port) return false;
    try {
      port.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }, []);

  const request = useCallback(
    (message: AgentRunClientCommandInput): Promise<unknown> => {
      const requestId = nextRequestId();
      const full = { ...message, requestId } as AgentRunClientCommand;
      return new Promise((resolve, reject) => {
        pendingRef.current.set(requestId, { resolve, reject });
        if (!send(full)) {
          pendingRef.current.delete(requestId);
          reject(new Error('后台运行通道未连接'));
        }
      });
    },
    [nextRequestId, send],
  );

  const applyRunState = useCallback((run: AgentRunSnapshot) => {
    runContextRef.current =
      run.runId && isActiveRunState(run.runState)
        ? { conversationId: run.conversationId, runId: run.runId }
        : null;
    pausedRunRef.current =
      run.runId &&
      !isActiveRunState(run.runState) &&
      (run.runState === 'interrupted' || run.runState === 'resultUnknown')
        ? { conversationId: run.conversationId, runId: run.runId }
        : null;
    controlEpochRef.current = run.controlEpoch ?? 0;
    setHasControl(run.control);
    setState({
      status: run.status,
      runState: run.runState,
      error: run.error,
      lastRunOutcome: run.lastRunOutcome,
      runningConversationId: run.runningConversationId,
      runPageTarget: run.runPageTarget,
      pause: run.pause ?? null,
    });
  }, []);

  const applySnapshot = useCallback(
    (run: AgentRunSnapshot | null, activeRun: AgentRunSnapshot | null, recovered?: string) => {
      if (run) {
        applyRunState(run);
        const cb = callbacksRef.current;
        for (const message of run.messages) cb.onMessage?.(message, run.conversationId);
        cb.onConfirm?.(run.confirmRequest);
        cb.onDataGrant?.(run.dataGrantRequest);
        cb.onHandover?.(run.handoverRequest);
        if (run.tokenUsage) cb.onTokenUsage?.(run.tokenUsage);
        if (run.workspace !== null && run.workspace !== undefined) {
          cb.onWorkspace?.(run.workspace, run.conversationId);
        }
        if (recovered) {
          setHistoryRevision((value) => value + 1);
          // 恢复出新的续跑 runId 时，原 runId 的派发等待者必须被结算，不能永久卡住。
          resolveWaiters(run.conversationId);
        } else if (run.runState === 'idle' && run.status === 'idle') {
          // 运行在断线期间已经完成：等待中的派发锁释放，历史消息由既有载入逻辑展示
          resolveWaiters(run.conversationId, run.runId ?? undefined);
        }
      } else if (activeRun) {
        // 其他会话仍在运行：只同步全局忙碌状态，不把它的交互上下文/待确认请求塞进当前视图。
        setState((prev) => ({
          ...prev,
          status: activeRun.status,
          runState: activeRun.runState,
          error: activeRun.error,
          lastRunOutcome: activeRun.lastRunOutcome,
          runningConversationId: activeRun.runningConversationId,
          runPageTarget: activeRun.runPageTarget,
        }));
        // 当前订阅会话本身没有活动运行：保持可发起新会话的资格，但不保留他会话运行上下文。
        controlEpochRef.current = 0;
        setHasControl(true);
        runContextRef.current = null;
      } else {
        runContextRef.current = null;
        pausedRunRef.current = null;
        controlEpochRef.current = 0;
        setState(INITIAL_STATE);
        setHasControl(true);
        if (subscribedRef.current) resolveWaiters(subscribedRef.current);
      }
    },
    [applyRunState, resolveWaiters],
  );

  const handleHostMessage = useCallback(
    (raw: unknown) => {
      if (!isAgentRunHostMessage(raw)) return;
      const msg: AgentRunHostMessage = raw;
      const matchesInteractiveRun = (conversationId: string, runId: string): boolean => {
        const ctx = runContextRef.current;
        if (ctx) return ctx.conversationId === conversationId && ctx.runId === runId;
        return subscribedRef.current === conversationId;
      };
      const withPendingRequestId = <T extends { pendingRequestId?: string }>(
        request: T | null,
        pendingRequestId?: string | null,
      ): T | null => {
        if (!request) return null;
        if (pendingRequestId && request.pendingRequestId !== pendingRequestId) {
          return { ...request, pendingRequestId };
        }
        return request;
      };
      switch (msg.type) {
        case 'hello':
          return;
        case 'response': {
          const pending = pendingRef.current.get(msg.requestId);
          if (!pending) return;
          pendingRef.current.delete(msg.requestId);
          if (msg.ok) pending.resolve(msg.result);
          else pending.reject(new Error(msg.error ?? '后台运行请求失败'));
          return;
        }
        case 'snapshot': {
          applySnapshot(msg.run, msg.activeRun, msg.recovered);
          if (subscribedRef.current === msg.conversationId) {
            setAttachedConversationId(msg.conversationId);
          }
          return;
        }
        case 'state': {
          // state 只更新全局忙碌状态；只有匹配当前订阅/当前运行的身份才改写交互上下文，
          // 避免他会话的 state 覆盖本视图的运行上下文。
          const matchesSubscription = subscribedRef.current === msg.conversationId;
          const matchesContext = runContextRef.current?.runId === msg.runId;
          if (msg.runId && (matchesContext || (matchesSubscription && !runContextRef.current))) {
            runContextRef.current = { conversationId: msg.conversationId, runId: msg.runId };
          }
          setState((prev) => {
            const next = { ...prev, ...msg.state };
            // 跨会话 state 只同步全局忙碌状态，不把其它会话的暂停信息带进当前视图。
            const belongsToView =
              msg.conversationId === subscribedRef.current ||
              runContextRef.current?.conversationId === msg.conversationId;
            if (!belongsToView) next.pause = prev.pause;
            return next;
          });
          return;
        }
        case 'control': {
          const matchesContext = runContextRef.current?.runId === msg.runId;
          const matchesSubscription =
            subscribedRef.current !== null && subscribedRef.current === msg.conversationId;
          if (matchesContext || matchesSubscription) {
            if (typeof msg.controlEpoch === 'number') {
              controlEpochRef.current = msg.controlEpoch;
            }
            setHasControl(msg.control);
          }
          return;
        }
        case 'message':
          callbacksRef.current.onMessage?.(msg.message, msg.conversationId);
          return;
        case 'confirm':
          if (!matchesInteractiveRun(msg.conversationId, msg.runId)) return;
          callbacksRef.current.onConfirm?.(withPendingRequestId(msg.request, msg.pendingRequestId));
          return;
        case 'dataGrant':
          if (!matchesInteractiveRun(msg.conversationId, msg.runId)) return;
          callbacksRef.current.onDataGrant?.(
            withPendingRequestId(msg.request, msg.pendingRequestId),
          );
          return;
        case 'handover':
          if (!matchesInteractiveRun(msg.conversationId, msg.runId)) return;
          callbacksRef.current.onHandover?.(
            withPendingRequestId(msg.request, msg.pendingRequestId),
          );
          return;
        case 'tokenUsage':
          callbacksRef.current.onTokenUsage?.(msg.usage);
          return;
        case 'workspace':
          callbacksRef.current.onWorkspace?.(msg.workspace, msg.conversationId);
          return;
        case 'title':
          callbacksRef.current.onConversationTitle?.(msg.conversationId, msg.title);
          return;
        case 'finished': {
          const ctx = runContextRef.current;
          const matchesCurrent = ctx
            ? ctx.conversationId === msg.conversationId && ctx.runId === msg.runId
            : subscribedRef.current === msg.conversationId;
          resolveWaiters(msg.conversationId, msg.runId);
          if (matchesCurrent) {
            // 终态清除运行级上下文/代次，恢复空闲态输入资格；过期终态不影响后续新运行。
            runContextRef.current = null;
            controlEpochRef.current = 0;
            if (msg.runState === 'interrupted' || msg.runState === 'resultUnknown') {
              // 实时暂停同样保留原运行身份，使「重新核验并继续」按钮可用。
              pausedRunRef.current = {
                conversationId: msg.conversationId,
                runId: msg.runId,
              };
            } else {
              pausedRunRef.current = null;
            }
            setHasControl(true);
            setState((prev) => ({
              ...prev,
              status: 'idle',
              runState: msg.runState,
              lastRunOutcome: msg.lastRunOutcome,
              runningConversationId: null,
              runPageTarget: null,
            }));
          }
          return;
        }
      }
    },
    [applySnapshot, resolveWaiters],
  );

  useEffect(() => {
    if (!enabled || !runtimeAvailable()) return;

    let disposed = false;
    let reconnectAttempts = 0;

    const connect = () => {
      if (disposed) return;
      let port: ReturnType<typeof browser.runtime.connect>;
      try {
        port = browser.runtime.connect({ name: AGENT_RUN_PORT });
      } catch {
        scheduleReconnect();
        return;
      }
      if (!port || typeof port.onMessage?.addListener !== 'function') {
        // 宿主端口不可用（非扩展环境/测试替身）：不盲目重试
        return;
      }
      portRef.current = port;
      reconnectAttempts = 0;

      const onMessage = (raw: unknown) => {
        if (disposed) return;
        handleHostMessage(raw);
      };
      const onDisconnect = () => {
        if (disposed) return;
        portRef.current = null;
        for (const [, pending] of pendingRef.current) {
          pending.reject(new Error('后台运行通道已断开'));
        }
        pendingRef.current.clear();
        scheduleReconnect();
      };
      port.onMessage.addListener(onMessage);
      port.onDisconnect.addListener(onDisconnect);

      // 重连后自动重新附着上次查看的会话，后台返回同一运行的快照
      if (subscribedRef.current !== null) {
        try {
          port.postMessage({
            protocol: AGENT_RUN_PROTOCOL,
            type: 'attach',
            requestId: nextRequestId(),
            conversationId: subscribedRef.current,
          } satisfies AgentRunClientCommand);
        } catch {
          // postMessage 失败由 onDisconnect 兜底
        }
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimerRef.current) return;
      if (reconnectAttempts >= 10) return;
      reconnectAttempts += 1;
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, 100);
    };

    connect();
    const pendingRequests = pendingRef.current;

    return () => {
      disposed = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const port = portRef.current;
      portRef.current = null;
      if (port) {
        try {
          port.disconnect?.();
        } catch {
          // ignore
        }
      }
      for (const [, pending] of pendingRequests) {
        pending.reject(new Error('界面已卸载'));
      }
      pendingRequests.clear();
    };
  }, [enabled, handleHostMessage, nextRequestId]);

  const setCallbacks = useCallback((cb: AgentCallbacks) => {
    callbacksRef.current = cb;
  }, []);

  const attachConversation = useCallback(
    (conversationId: string | null) => {
      subscribedRef.current = conversationId;
      setAttachedConversationId(undefined);
      if (!enabled) return;
      send({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'attach',
        requestId: nextRequestId(),
        conversationId,
      });
    },
    [enabled, nextRequestId, send],
  );

  const run = useCallback<UseAgentResult['run']>(
    async (
      conversationId,
      userMessage,
      providerConfig,
      model,
      reasoningEffort,
      modelConfig,
      approvedPlan,
      onPlanConsumed,
      selectedTabs,
      pageTarget,
      continuation,
    ) => {
      const payload: AgentRunStartPayload = {
        conversationId,
        userMessage,
        providerConfig,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(modelConfig ? { modelConfig } : {}),
        ...(approvedPlan ? { approvedPlan } : {}),
        ...(selectedTabs && selectedTabs.length > 0 ? { selectedTabs } : {}),
        ...(pageTarget ? { pageTarget } : {}),
        ...(pageTarget?.windowId !== undefined ? { trustedWindowId: pageTarget.windowId } : {}),
        ...(continuation ? { continuation } : {}),
      };
      // 先登记等待者，避免运行极快结束时 finished 事件先于响应到达
      let settled = false;
      const waiter: RunWaiter = {
        conversationId,
        resolve: () => {
          if (settled) return;
          settled = true;
          onPlanConsumed?.();
          resolveRun();
        },
      };
      let resolveRun: () => void = () => {};
      const runDone = new Promise<void>((resolve) => {
        resolveRun = resolve;
      });
      runWaitersRef.current.add(waiter);
      let response: AgentRunStartResponse | undefined;
      try {
        response = (await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'start',
          payload,
        } as AgentRunClientCommandInput)) as AgentRunStartResponse | undefined;
      } catch (err) {
        runWaitersRef.current.delete(waiter);
        throw err;
      }
      if (!response || !response.started) {
        runWaitersRef.current.delete(waiter);
        return;
      }
      waiter.runId = response.runId;
      // 若响应到达前该运行已经完成并结算过，settled 已置位不会漏掉
      await runDone;
    },
    [request],
  );

  const abort = useCallback(() => {
    const ctx = runContextRef.current;
    if (!ctx) return;
    void request({
      protocol: AGENT_RUN_PROTOCOL,
      type: 'abort',
      conversationId: ctx.conversationId,
      runId: ctx.runId,
    }).catch((err) => logger.warn('[Agent] 停止运行失败', err));
  }, [request]);

  const takeControl = useCallback(async (): Promise<boolean> => {
    const ctx = runContextRef.current;
    if (!ctx) return false;
    try {
      const result = (await request({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'takeControl',
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        expectedEpoch: controlEpochRef.current,
      } as AgentRunClientCommandInput)) as AgentRunControlResponse | undefined;
      if (!result?.granted) return false;
      controlEpochRef.current = result.controlEpoch;
      setHasControl(true);
      return true;
    } catch (err) {
      logger.warn('[Agent] 接管操作端失败', err);
      return false;
    }
  }, [request]);

  const resolveConfirm = useCallback(
    async (decision: ConfirmDecision, pendingRequestId?: string): Promise<boolean> => {
      const ctx = runContextRef.current;
      if (!ctx || !pendingRequestId) return false;
      try {
        await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'resolveConfirm',
          conversationId: ctx.conversationId,
          runId: ctx.runId,
          pendingRequestId,
          decision,
        });
        return true;
      } catch (err) {
        logger.warn('[Agent] 提交审批决定失败', err);
        return false;
      }
    },
    [request],
  );

  const resolveDataGrant = useCallback(
    async (scope: DataGrantScope, pendingRequestId?: string): Promise<boolean> => {
      const ctx = runContextRef.current;
      if (!ctx || !pendingRequestId) return false;
      try {
        await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'resolveDataGrant',
          conversationId: ctx.conversationId,
          runId: ctx.runId,
          pendingRequestId,
          scope,
        });
        return true;
      } catch (err) {
        logger.warn('[Agent] 提交数据授权决定失败', err);
        return false;
      }
    },
    [request],
  );

  const resolveHandover = useCallback(
    async (outcome: HandoverOutcome, pendingRequestId?: string): Promise<boolean> => {
      const ctx = runContextRef.current;
      if (!ctx || !pendingRequestId) return false;
      try {
        await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'resolveHandover',
          conversationId: ctx.conversationId,
          runId: ctx.runId,
          pendingRequestId,
          outcome,
        });
        return true;
      } catch (err) {
        logger.warn('[Agent] 提交接管决定失败', err);
        return false;
      }
    },
    [request],
  );

  const focusHandoverTab = useCallback(
    async (req: HandoverRequest): Promise<boolean> => {
      try {
        const result = await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'focusHandoverTab',
          request: req,
        } as AgentRunClientCommandInput);
        return result === true;
      } catch (err) {
        logger.warn('[Handover] 切换到目标标签页失败', err);
        return false;
      }
    },
    [request],
  );

  const openSource = useCallback(
    async (source: CitationSource): Promise<boolean> => {
      try {
        const result = await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'openSource',
          source,
        } as AgentRunClientCommandInput);
        return result === true;
      } catch (err) {
        logger.warn('[Sources] 打开来源失败', err);
        return false;
      }
    },
    [request],
  );

  const setApprovedPlan = useCallback(
    async (plan: AgentPlan | null): Promise<boolean> => {
      const ctx = runContextRef.current;
      if (!ctx) return false;
      try {
        await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'setApprovedPlan',
          conversationId: ctx.conversationId,
          runId: ctx.runId,
          plan,
        });
        return true;
      } catch (err) {
        logger.warn('[Plan] 同步计划状态失败', err);
        return false;
      }
    },
    [request],
  );

  const applyTabClassification = useCallback(
    async (
      conversationId: string,
      messageId: string,
    ): Promise<TabClassificationCommandResult | null> => {
      const ctx = runContextRef.current;
      const runId = ctx?.conversationId === conversationId ? ctx.runId : undefined;
      try {
        const result = await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'applyTabClassification',
          conversationId,
          messageId,
          ...(runId ? { runId } : {}),
        } as AgentRunClientCommandInput);
        return (result as TabClassificationCommandResult | undefined) ?? null;
      } catch (err) {
        logger.warn('[TabClassification] 应用整理预览失败', err);
        return null;
      }
    },
    [request],
  );

  const dismissTabClassification = useCallback(
    async (
      conversationId: string,
      messageId: string,
    ): Promise<TabClassificationCommandResult | null> => {
      const ctx = runContextRef.current;
      const runId = ctx?.conversationId === conversationId ? ctx.runId : undefined;
      try {
        const result = await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'dismissTabClassification',
          conversationId,
          messageId,
          ...(runId ? { runId } : {}),
        } as AgentRunClientCommandInput);
        return (result as TabClassificationCommandResult | undefined) ?? null;
      } catch (err) {
        logger.warn('[TabClassification] 取消整理预览失败', err);
        return null;
      }
    },
    [request],
  );

  const closeWorkspaceTabs = useCallback(
    async (conversationId: string): Promise<CloseAgentWorkspaceResult | null> => {
      try {
        return (await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'closeWorkspaceTabs',
          conversationId,
        })) as CloseAgentWorkspaceResult | null;
      } catch (err) {
        logger.warn('[Workspace] 关闭 agent 标签失败', err);
        return null;
      }
    },
    [request],
  );

  const collapseWorkspaceGroup = useCallback(
    async (conversationId: string): Promise<CollapseAgentWorkspaceResult | null> => {
      try {
        return (await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'collapseWorkspaceGroup',
          conversationId,
        })) as CollapseAgentWorkspaceResult | null;
      } catch (err) {
        logger.warn('[Workspace] 收起分组失败', err);
        return null;
      }
    },
    [request],
  );

  const restoreWorkspace = useCallback(
    async (
      conversationId: string,
      stored?: AgentWorkspaceRecord | null,
    ): Promise<AgentWorkspaceRecord | null> => {
      try {
        return (await request({
          protocol: AGENT_RUN_PROTOCOL,
          type: 'restoreWorkspace',
          conversationId,
          ...(stored !== undefined ? { stored } : {}),
        })) as AgentWorkspaceRecord | null;
      } catch (err) {
        logger.warn('[Workspace] 恢复工作区失败', err);
        return null;
      }
    },
    [request],
  );

  const resumeTask = useCallback(async (): Promise<boolean> => {
    const active = runContextRef.current;
    const paused = pausedRunRef.current;
    const target =
      active ?? (paused && paused.conversationId === subscribedRef.current ? paused : null);
    const conversationId = target?.conversationId ?? subscribedRef.current;
    const runId = target?.runId;
    if (!conversationId || !runId) return false;
    try {
      const response = (await request({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resumeTask',
        conversationId,
        runId,
      } as AgentRunClientCommandInput)) as AgentRunResumeResponse | undefined;
      if (!response) return false;
      if (response.resumed) {
        runContextRef.current = { conversationId, runId: response.runId };
        pausedRunRef.current = null;
        controlEpochRef.current = 1;
        setHasControl(true);
        setState((prev) => ({
          ...prev,
          status: 'running',
          runState: 'running',
          pause: null,
        }));
        return true;
      }
      pausedRunRef.current = { conversationId, runId };
      setState((prev) => ({ ...prev, pause: response.pause }));
      return false;
    } catch (err) {
      logger.warn('[Agent] 继续页面任务失败', err);
      return false;
    }
  }, [request]);

  return {
    ...state,
    pause: state.pause ?? null,
    run,
    abort,
    setCallbacks,
    resolveConfirm,
    resolveDataGrant,
    resolveHandover,
    focusHandoverTab,
    openSource,
    setApprovedPlan,
    applyTabClassification,
    dismissTabClassification,
    closeWorkspaceTabs,
    collapseWorkspaceGroup,
    restoreWorkspace,
    attachConversation,
    historyRevision,
    hasControl,
    attachedConversationId,
    resumeTask,
    takeControl,
  };
}

/**
 * Agent 运行入口。
 *
 * 扩展环境默认连到后台运行宿主（运行不随界面重载丢失）；没有扩展 runtime 的
 * 测试/预览环境退回本地引擎，保持既有单元测试与独立渲染可用。
 */
export function useAgent(options?: { mode?: 'local' | 'background' }): UseAgentResult {
  const mode = options?.mode ?? (runtimeAvailable() ? 'background' : 'local');
  const local = useAgentLocal();
  const remote = useAgentRemote(mode === 'background' && runtimeAvailable());
  return mode === 'background' && runtimeAvailable() ? remote : local;
}
