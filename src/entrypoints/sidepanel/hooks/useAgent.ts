import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfirmDecision } from '../types';
import type { DataGrantScope } from '@/shared/types/agent';
import type { ProviderConfig, ProviderModelConfig } from '@/shared/types';
import type { AgentPlan } from '@/shared/types/plan';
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
  isAgentRunHostMessage,
  type AgentRunClientCommand,
  type AgentRunClientCommandInput,
  type AgentRunControlResponse,
  type AgentRunHostMessage,
  type AgentRunSnapshot,
  type AgentRunStartPayload,
  type AgentRunStartResponse,
} from '@/shared/agent-run';
import {
  AgentRunEngine,
  type AgentCallbacks,
  type AgentEngineState,
} from '@/agent/agent-run-engine';

export type { AgentCallbacks };

const INITIAL_STATE: AgentEngineState = {
  status: 'idle',
  runState: 'idle',
  error: null,
  lastRunOutcome: null,
  runningConversationId: null,
  runPageTarget: null,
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
  ) => Promise<void>;
  abort: () => void;
  setCallbacks: (cb: AgentCallbacks) => void;
  resolveConfirm: (decision: ConfirmDecision) => void;
  resolveDataGrant: (scope: DataGrantScope) => void;
  resolveHandover: (outcome: HandoverOutcome) => void;
  focusHandoverTab: (request: HandoverRequest) => Promise<boolean>;
  openSource: (source: CitationSource) => Promise<boolean>;
  setApprovedPlan: (plan: AgentPlan | null) => void;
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
  /** 用户明确点击接管：请求后台把当前会话操作端切换到本视图；失败保持原控制端 */
  takeControl: () => Promise<boolean>;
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
    (decision: ConfirmDecision) => engine.resolveConfirm(decision),
    [engine],
  );
  const resolveDataGrant = useCallback(
    (scope: DataGrantScope) => engine.resolveDataGrant(scope),
    [engine],
  );
  const resolveHandover = useCallback(
    (outcome: HandoverOutcome) => engine.resolveHandover(outcome),
    [engine],
  );
  const focusHandoverTab = useCallback(
    (request: HandoverRequest) => engine.focusHandoverTab(request),
    [engine],
  );
  const openSource = useCallback((source: CitationSource) => engine.openSource(source), [engine]);
  const setApprovedPlan = useCallback(
    (plan: AgentPlan | null) => engine.setApprovedPlan(plan),
    [engine],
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
  const takeControl = useCallback(async () => true, []);

  return {
    ...state,
    run,
    abort,
    setCallbacks,
    resolveConfirm,
    resolveDataGrant,
    resolveHandover,
    focusHandoverTab,
    openSource,
    setApprovedPlan,
    closeWorkspaceTabs,
    collapseWorkspaceGroup,
    restoreWorkspace,
    attachConversation,
    historyRevision: 0,
    hasControl: true,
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
  const requestSeqRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nextRequestId = useCallback(() => {
    requestSeqRef.current += 1;
    return `req-${requestSeqRef.current}`;
  }, []);

  const resolveWaiters = useCallback((conversationId: string, runId?: string) => {
    const remaining = new Set<RunWaiter>();
    for (const waiter of runWaitersRef.current) {
      const match =
        waiter.conversationId === conversationId &&
        (waiter.runId === undefined || runId === undefined || waiter.runId === runId);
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
    runContextRef.current = run.runId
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
          resolveWaiters(run.conversationId, run.runId ?? undefined);
        } else if (run.runState === 'idle' && run.status === 'idle') {
          // 运行在断线期间已经完成：等待中的派发锁释放，历史消息由既有载入逻辑展示
          resolveWaiters(run.conversationId, run.runId ?? undefined);
        }
      } else if (activeRun) {
        // 其他会话仍在运行：同步全局运行状态，但不把它的消息塞进当前视图
        setState((prev) => ({
          ...prev,
          status: activeRun.status,
          runState: activeRun.runState,
          error: activeRun.error,
          lastRunOutcome: activeRun.lastRunOutcome,
          runningConversationId: activeRun.runningConversationId,
          runPageTarget: activeRun.runPageTarget,
        }));
        setHasControl(activeRun.control);
        // 当前视图附着的是别的会话：不保留旧运行上下文，避免命令发到不可见的运行
        runContextRef.current = null;
      } else {
        runContextRef.current = null;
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
        case 'snapshot':
          applySnapshot(msg.run, msg.activeRun, msg.recovered);
          return;
        case 'state': {
          if (msg.runId)
            runContextRef.current = { conversationId: msg.conversationId, runId: msg.runId };
          setState((prev) => ({
            ...prev,
            ...msg.state,
          }));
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
          callbacksRef.current.onConfirm?.(msg.request);
          return;
        case 'dataGrant':
          callbacksRef.current.onDataGrant?.(msg.request);
          return;
        case 'handover':
          callbacksRef.current.onHandover?.(msg.request);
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
        case 'finished':
          resolveWaiters(msg.conversationId, msg.runId);
          return;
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
      const pendingRequests = pendingRef.current;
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
    }).catch((err) => console.warn('[Agent] 停止运行失败', err));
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
      console.warn('[Agent] 接管操作端失败', err);
      return false;
    }
  }, [request]);

  const resolveConfirm = useCallback(
    (decision: ConfirmDecision) => {
      const ctx = runContextRef.current;
      if (!ctx) return;
      void request({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resolveConfirm',
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        decision,
      }).catch((err) => console.warn('[Agent] 提交审批决定失败', err));
    },
    [request],
  );

  const resolveDataGrant = useCallback(
    (scope: DataGrantScope) => {
      const ctx = runContextRef.current;
      if (!ctx) return;
      void request({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resolveDataGrant',
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        scope,
      }).catch((err) => console.warn('[Agent] 提交数据授权决定失败', err));
    },
    [request],
  );

  const resolveHandover = useCallback(
    (outcome: HandoverOutcome) => {
      const ctx = runContextRef.current;
      if (!ctx) return;
      void request({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'resolveHandover',
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        outcome,
      }).catch((err) => console.warn('[Agent] 提交接管决定失败', err));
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
        console.warn('[Handover] 切换到目标标签页失败', err);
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
        console.warn('[Sources] 打开来源失败', err);
        return false;
      }
    },
    [request],
  );

  const setApprovedPlan = useCallback(
    (plan: AgentPlan | null) => {
      const ctx = runContextRef.current;
      if (!ctx) return;
      void request({
        protocol: AGENT_RUN_PROTOCOL,
        type: 'setApprovedPlan',
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        plan,
      }).catch((err) => console.warn('[Plan] 同步计划状态失败', err));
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
        console.warn('[Workspace] 关闭 agent 标签失败', err);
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
        console.warn('[Workspace] 收起分组失败', err);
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
        console.warn('[Workspace] 恢复工作区失败', err);
        return null;
      }
    },
    [request],
  );

  return {
    ...state,
    run,
    abort,
    setCallbacks,
    resolveConfirm,
    resolveDataGrant,
    resolveHandover,
    focusHandoverTab,
    openSource,
    setApprovedPlan,
    closeWorkspaceTabs,
    collapseWorkspaceGroup,
    restoreWorkspace,
    attachConversation,
    historyRevision,
    hasControl,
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
