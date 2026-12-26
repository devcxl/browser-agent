import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import type { AgentStatus, UIMessage, ConfirmRequest, ConfirmDecision, TokenUsage } from './types';
import type { AgentPlan } from '@/shared/types/plan';
import type { TabClassificationPreview } from '@/shared/types/tab-classification';
import type { CitationSource } from '@/shared/types/citation';
import type { DataGrantRequest, DataGrantScope } from '@/shared/types/agent';
import type { HandoverOutcome, HandoverRequest } from '@/shared/types/handover';
import type { AgentWorkspaceRecord } from '@/shared/types/workspace';
import { useConversations } from './hooks/useConversations';
import { useAgent } from './hooks/useAgent';
import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';
import { storedMessagesToUIMessages } from './utils';

const db = Database.getInstance();
const manager = new ConversationManager(db);

interface ChatContextValue {
  conversations: ReturnType<typeof useConversations>;
  agent: ReturnType<typeof useAgent>;
  messages: UIMessage[];
  /** 添加一条消息；`conversationId` 必填——归属不能靠“当前查看的会话”反推 */
  addMessage: (msg: UIMessage, conversationId: string) => void;
  messagesLoading: boolean;
  messagesError: string | null;
  tokenUsage: TokenUsage;
  confirmRequest: ConfirmRequest | null;
  resolveConfirm: (decision: ConfirmDecision) => void;
  dataGrantRequest: DataGrantRequest | null;
  resolveDataGrant: (scope: DataGrantScope) => void;
  /** 待处理的接管请求；非 null 时展示接管卡 */
  handoverRequest: HandoverRequest | null;
  resolveHandover: (outcome: HandoverOutcome) => void;
  /** 切换到接管目标标签页 */
  focusHandoverTab: (request: HandoverRequest) => Promise<boolean>;
  /** 当前会话最近一次运行的 Agent 工作区；null 表示没有可操作的 agent 标签 */
  workspace: AgentWorkspaceRecord | null;
  /** 关闭本运行记录的 agent 标签（调用方先完成二次确认）；返回是否成功完成清理 */
  closeWorkspaceTabs: () => Promise<boolean>;
  /** 收起本运行分组；不删除标签 */
  collapseWorkspaceGroup: () => Promise<boolean>;
  /** 打开来源卡中的来源；失败返回 false */
  openSource: (source: CitationSource) => Promise<boolean>;
  conversationStatuses: Record<string, AgentStatus>;
  /** 更新计划状态/步骤（内存 + 持久化） */
  updatePlan: (messageId: string, plan: AgentPlan) => void;
  /** 标记计划已被一次运行消费，避免跨 run 永久复用 */
  markPlanConsumed: (planId: string) => void;
  /** 派发下一轮前复核权威/持久化计划状态，不信任界面旧副本 */
  resolveUsableApprovedPlan: (conversationId: string) => Promise<AgentPlan | undefined>;
  /** 应用整理预览（运行宿主/后台批量分组） */
  applyTabClassification: (messageId: string) => Promise<void>;
  /** 取消整理预览（零变更，不可再应用） */
  dismissTabClassification: (messageId: string) => Promise<void>;
}

/** 一条消息及其归属会话 */
interface OwnedMessage {
  msg: UIMessage;
  owner: string;
  /** 该消息来自历史记录载入：整理预览卡片只读展示，不提供可执行按钮 */
  fromHistory?: boolean;
}

/**
 * 消息是否可能「尚未落库」，因此需要在历史之外额外保留。
 *
 * - 用户消息：落库后 id 不变（UI 生成、Agent 复用），载入历史时按 id 就能去掉；
 * - 助手/工具气泡：落库后 id 会变（Agent 侧另生成），只能靠状态判断还在输出。
 *   工具气泡的 status 来自 ToolCallDisplay，取值比 UIMessage.status 更宽（含 'running'）。
 */
function isNotYetPersisted(msg: UIMessage): boolean {
  if (msg.role === 'user') return true;
  const status: string | undefined = msg.status;
  return status === 'streaming' || status === 'running';
}

/** 消息与加载错误放在一起：载入结果的判定必须基于同一份最新状态 */
interface MessageState {
  entries: OwnedMessage[];
  error: string | null;
}

const ChatContext = createContext<ChatContextValue | null>(null);

export function ChatProvider({
  children,
  restoreActiveConversation = true,
}: {
  children: React.ReactNode;
  /**
   * 是否在初始化时恢复全局当前会话。
   *
   * 内嵌浮窗按标签记录恢复会话（见 useEmbeddedWidgetSession），不能继承
   * 其他标签写入的全局选择，也不能回退到“最近会话”。
   */
  restoreActiveConversation?: boolean;
}) {
  const conversations = useConversations({ restoreActive: restoreActiveConversation });
  const agent = useAgent();
  const [messageState, setMessageState] = useState<MessageState>({ entries: [], error: null });
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [dataGrantRequest, setDataGrantRequest] = useState<DataGrantRequest | null>(null);
  const [handoverRequest, setHandoverRequest] = useState<HandoverRequest | null>(null);
  const [workspace, setWorkspace] = useState<AgentWorkspaceRecord | null>(null);
  /** 每个会话最近一次工作区：切走再切回时无需重新读库 */
  const workspaceCacheRef = useRef<Record<string, AgentWorkspaceRecord | null>>({});
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [tokenUsage, setTokenUsage] = useState<TokenUsage>({ prompt: 0, completion: 0 });
  const prevActiveIdRef = useRef<string | null>(null);
  const prevHistoryRevisionRef = useRef<number>(0);
  const loadedHistoryRef = useRef<Set<string>>(new Set());
  const runningConversationIdRef = useRef<string | null>(null);
  const prevTokenResetIdRef = useRef<string | null>(null);
  /** 本次运行中通过计划卡批准的计划 ID；run 结束统一标记消费 */
  const runningPlanIdRef = useRef<string | null>(null);
  /** 本地/旧协议请求缺少宿主 id 时补齐本地身份（远端旧宿主仍会拒绝不匹配） */
  const localPendingSeqRef = useRef(0);
  /** 计划更新序号：迟到的后台响应不覆盖更新的计划操作 */
  const planUpdateSeqRef = useRef(0);
  const ensurePendingRequestId = <T extends { pendingRequestId?: string }>(
    request: T | null,
  ): T | null => {
    if (!request || request.pendingRequestId) return request;
    localPendingSeqRef.current += 1;
    return { ...request, pendingRequestId: `local-pending-${localPendingSeqRef.current}` };
  };
  const activeId = conversations.activeId;
  const runningConversationId = agent.runningConversationId;
  runningConversationIdRef.current = runningConversationId;
  const restoreWorkspace = agent.restoreWorkspace;
  const conversationStatuses: Record<string, AgentStatus> = agent.runningConversationId
    ? { [agent.runningConversationId]: agent.status }
    : {};

  const addMessage = useCallback((msg: UIMessage, conversationId: string) => {
    setMessageState((prev) => {
      const idx = prev.entries.findIndex((e) => e.msg.id === msg.id);
      // 新消息：归属就取 Agent 运行所在的会话
      if (idx < 0) return { ...prev, entries: [...prev.entries, { msg, owner: conversationId }] };
      // 同一条消息的流式更新：只换内容，不重算归属（否则归属会随查看会话漂移）
      return {
        ...prev,
        entries: prev.entries.map((e, i) => (i === idx ? { ...e, msg } : e)),
      };
    });
  }, []);

  agent.setCallbacks({
    onMessage: (msg, conversationId) => {
      // 归属用 Agent 运行所在的会话，而不是用户当前查看的会话
      addMessage(msg, conversationId);
    },
    onConfirm: (req) => {
      setConfirmRequest(ensurePendingRequestId(req));
    },
    onDataGrant: (req) => {
      setDataGrantRequest(ensurePendingRequestId(req));
    },
    onHandover: (req) => {
      // null 表示接管结束（完成/取消/超时/中止），卡片随之收起
      setHandoverRequest(ensurePendingRequestId(req));
    },
    onTokenUsage: setTokenUsage,
    onWorkspace: (record, conversationId) => {
      // 记录留在缓存里；只有当前查看会话才更新可见卡片。
      workspaceCacheRef.current[conversationId] = record;
      if (conversationId === activeId) setWorkspace(record);
    },
    onConversationTitle: () => {
      console.debug('[Title] UI 收到标题更新通知, 刷新会话列表');
      void conversations.refresh();
    },
  });

  // 界面重载或会话切换后附上后台运行：若原运行仍在执行，接续同一条流式消息；
  // 已丢失则由后台标记中断并递增 historyRevision 重新载入带标记的片段。
  const attachConversation = agent.attachConversation;
  useEffect(() => {
    attachConversation?.(conversations.activeId);
  }, [attachConversation, conversations.activeId]);

  // Reset tokenUsage on conversation switch
  useEffect(() => {
    if (conversations.activeId !== prevTokenResetIdRef.current) {
      prevTokenResetIdRef.current = conversations.activeId;
      setTokenUsage({ prompt: 0, completion: 0 });
    }
  }, [conversations.activeId]);

  const resolveConfirm = useCallback(
    (decision: ConfirmDecision) => {
      // 非操作端不能结算审批；等待后台广播或显式接管后再操作
      if (agent.hasControl === false) return;
      const pendingRequestId = confirmRequest?.pendingRequestId;
      if (!pendingRequestId) return;
      void Promise.resolve(agent.resolveConfirm(decision, pendingRequestId))
        .then((ok) => {
          if (ok === false) return;
          // 宿主清空广播会先到达；响应成功时按 id 兜底清理，避免误清已换成的新请求。
          setConfirmRequest((prev) => (prev?.pendingRequestId === pendingRequestId ? null : prev));
        })
        .catch((err) => console.warn('[Agent] 提交审批决定失败', err));
    },
    [agent, confirmRequest],
  );

  const resolveDataGrant = useCallback(
    (scope: DataGrantScope) => {
      if (agent.hasControl === false) return;
      const pendingRequestId = dataGrantRequest?.pendingRequestId;
      if (!pendingRequestId) return;
      void Promise.resolve(agent.resolveDataGrant(scope, pendingRequestId))
        .then((ok) => {
          if (ok === false) return;
          setDataGrantRequest((prev) =>
            prev?.pendingRequestId === pendingRequestId ? null : prev,
          );
        })
        .catch((err) => console.warn('[Agent] 提交数据授权决定失败', err));
    },
    [agent, dataGrantRequest],
  );

  const resolveHandover = useCallback(
    (outcome: HandoverOutcome) => {
      if (agent.hasControl === false) return;
      const pendingRequestId = handoverRequest?.pendingRequestId;
      if (!pendingRequestId) return;
      void Promise.resolve(agent.resolveHandover(outcome, pendingRequestId))
        .then((ok) => {
          if (ok === false) return;
          setHandoverRequest((prev) => (prev?.pendingRequestId === pendingRequestId ? null : prev));
        })
        .catch((err) => console.warn('[Agent] 提交接管决定失败', err));
    },
    [agent, handoverRequest],
  );

  const focusHandoverTab = useCallback(
    (req: HandoverRequest) => agent.focusHandoverTab(req),
    [agent],
  );

  const closeWorkspaceTabs = useCallback(async (): Promise<boolean> => {
    if (!activeId) return false;
    const result = await agent.closeWorkspaceTabs(activeId);
    if (!result) return false;
    const next = result.record.tabIds.length > 0 ? result.record : null;
    workspaceCacheRef.current[activeId] = next;
    setWorkspace(next);
    // 全部失效被剔除，或确实关闭了至少一个标签，都算清理完成。
    return result.closedTabIds.length > 0 || result.record.tabIds.length === 0;
  }, [agent, activeId]);

  const collapseWorkspaceGroup = useCallback(async (): Promise<boolean> => {
    if (!activeId) return false;
    const result = await agent.collapseWorkspaceGroup(activeId);
    if (!result) return false;
    workspaceCacheRef.current[activeId] = result.record;
    setWorkspace(result.record);
    return result.collapsed;
  }, [agent, activeId]);

  const applyPlanLocally = useCallback((messageId: string, owner: string, plan: AgentPlan) => {
    setMessageState((prev) => ({
      ...prev,
      entries: prev.entries.map((entry) =>
        entry.msg.id === messageId ? { ...entry, msg: { ...entry.msg, plan } } : entry,
      ),
    }));
    void manager.updateMessagePlan(owner, messageId, plan).catch((err) => {
      console.warn('[Plan] 保存计划状态失败', err);
    });
  }, []);

  const updatePlan = useCallback(
    (messageId: string, plan: AgentPlan) => {
      // 非操作端不能批准/修订计划，避免与操作端并发改同一计划
      if (agent.hasControl === false) return;
      const owner = messageState.entries.find((entry) => entry.msg.id === messageId)?.owner;
      if (owner === undefined) return;
      // 只有当前运行会话里的计划能进入 run 级授权；历史会话的计划卡只更新记录。
      if (owner === agent.runningConversationId) {
        const seq = (planUpdateSeqRef.current += 1);
        void Promise.resolve(agent.setApprovedPlan(plan))
          .then((ok) => {
            // 后台拒绝/失败时保持原计划状态，不落库为 approved，也不保留乐观批准。
            if (ok === false) return;
            if (planUpdateSeqRef.current !== seq) return;
            runningPlanIdRef.current = plan.status === 'approved' ? plan.id : null;
            applyPlanLocally(messageId, owner, plan);
          })
          .catch((err) => console.warn('[Plan] 同步计划状态失败', err));
        return;
      }
      applyPlanLocally(messageId, owner, plan);
    },
    [agent, messageState.entries, applyPlanLocally],
  );

  const resolveUsableApprovedPlan = useCallback(
    async (conversationId: string): Promise<AgentPlan | undefined> => {
      // 先读持久化权威状态：宿主消费计划后会更新 DB；旧界面副本的 approved 不可信。
      try {
        const conversation = await manager.get(conversationId);
        const persisted = [...(conversation?.messages ?? [])]
          .reverse()
          .find((message) => message.plan)?.plan;
        if (persisted) {
          return persisted.status === 'approved' && !persisted.consumedAt
            ? persisted
            : undefined;
        }
      } catch {
        // 读取失败时保守不再复用旧批准
        return undefined;
      }
      // 旧/测试数据可能尚未落库：仅在没有持久化计划时回退到本地消息状态。
      const local = [...messageState.entries]
        .filter((entry) => entry.owner === conversationId)
        .reverse()
        .find((entry) => entry.msg.plan)?.msg.plan;
      return local?.status === 'approved' && !local.consumedAt ? local : undefined;
    },
    [messageState.entries],
  );

  const markPlanConsumed = useCallback(
    (planId: string) => {
      const entry = messageState.entries.find((item) => item.msg.id === planId && item.msg.plan);
      if (!entry?.msg.plan || entry.msg.plan.consumedAt) return;
      const next = { ...entry.msg.plan, consumedAt: Date.now() };
      setMessageState((prev) => ({
        ...prev,
        entries: prev.entries.map((item) =>
          item.msg.id === planId ? { ...item, msg: { ...item.msg, plan: next } } : item,
        ),
      }));
      if (entry.owner) {
        void manager.updateMessagePlan(entry.owner, planId, next).catch((err) => {
          console.warn('[Plan] 标记计划已消费失败', err);
        });
      }
    },
    [messageState.entries],
  );
  useEffect(() => {
    if (agent.status !== 'idle') return;
    const planId = runningPlanIdRef.current;
    if (!planId) return;
    runningPlanIdRef.current = null;
    markPlanConsumed(planId);
  }, [agent.status, markPlanConsumed]);

  const setLocalTabClassification = useCallback(
    (messageId: string, preview: TabClassificationPreview) => {
      setMessageState((prev) => ({
        ...prev,
        entries: prev.entries.map((entry) =>
          entry.msg.id === messageId
            ? { ...entry, msg: { ...entry.msg, tabClassification: preview } }
            : entry,
        ),
      }));
    },
    [],
  );

  const persistTabClassificationLocally = useCallback(
    (messageId: string, preview: TabClassificationPreview) => {
      const owner = messageState.entries.find((entry) => entry.msg.id === messageId)?.owner;
      if (!owner) return;
      if (typeof manager.updateMessageTabClassification !== 'function') return;
      void manager.updateMessageTabClassification(owner, messageId, preview).catch((err) => {
        console.warn('[TabClassification] 保存整理预览状态失败', err);
      });
    },
    [messageState.entries],
  );

  const applyTabClassification = useCallback(
    async (messageId: string): Promise<void> => {
      if (agent.hasControl === false) return;
      const entry = messageState.entries.find(
        (item) => item.msg.id === messageId && item.msg.tabClassification,
      );
      if (!entry) return;
      const owner = entry.owner;
      try {
        const result = await agent.applyTabClassification?.(owner, messageId);
        if (!result) return;
        if (result.preview) {
          setLocalTabClassification(messageId, result.preview);
          return;
        }
        if (result.reason === 'read-only' && entry.msg.tabClassification) {
          setLocalTabClassification(messageId, {
            ...entry.msg.tabClassification,
            reason: 'read-only',
          });
        }
      } catch (err) {
        console.warn('[TabClassification] 应用整理预览失败', err);
      }
    },
    [agent, messageState.entries, setLocalTabClassification],
  );

  const dismissTabClassification = useCallback(
    async (messageId: string): Promise<void> => {
      if (agent.hasControl === false) return;
      const entry = messageState.entries.find(
        (item) => item.msg.id === messageId && item.msg.tabClassification,
      );
      if (!entry) return;
      const owner = entry.owner;
      try {
        const result = await agent.dismissTabClassification?.(owner, messageId);
        if (result?.preview) {
          setLocalTabClassification(messageId, result.preview);
          return;
        }
        if (result) return;
        // 本地模式/宿主不可达：取消是零变更操作，仍在本地与记录中标记为已取消
        const current = entry.msg.tabClassification;
        if (!current || current.status !== 'proposed') return;
        const next: TabClassificationPreview = {
          ...current,
          status: 'dismissed',
          updatedAt: Date.now(),
        };
        setLocalTabClassification(messageId, next);
        persistTabClassificationLocally(messageId, next);
      } catch (err) {
        console.warn('[TabClassification] 取消整理预览失败', err);
      }
    },
    [agent, messageState.entries, setLocalTabClassification, persistTabClassificationLocally],
  );

  const messages = useMemo(
    () =>
      messageState.entries
        .filter((e) => e.owner === activeId)
        .map((e) => (e.fromHistory ? { ...e.msg, fromHistory: true } : e.msg)),
    [messageState.entries, activeId],
  );

  // 内存里只保留「当前会话 + 运行中会话」的消息，其余以数据库为准。
  // 侧边栏是长期存活页面：留着副本会让流式更新的每次拷贝随累计历史增长；
  // 而且助手/工具气泡落库后 id 会变，旧副本与历史无法按 id 去重，
  // 只能靠离开时丢弃来避免「切走再切回就出现两份回复」。
  useEffect(() => {
    setMessageState((prev) => {
      const kept = prev.entries.filter(
        (e) => e.owner === activeId || e.owner === runningConversationId,
      );
      return kept.length === prev.entries.length ? prev : { ...prev, entries: kept };
    });
  }, [activeId, runningConversationId]);

  // 加载会话历史消息
  const historyRevision = agent.historyRevision ?? 0;
  useEffect(() => {
    const active = conversations.activeId;
    const sameActive = active === prevActiveIdRef.current;
    const sameRevision = historyRevision === prevHistoryRevisionRef.current;
    const revisionChanged = !sameRevision;
    if (sameActive && sameRevision) return;
    prevActiveIdRef.current = active;
    prevHistoryRevisionRef.current = historyRevision;

    if (!active) {
      setMessageState({ entries: [], error: null });
      setWorkspace(null);
      setMessagesLoading(false);
      return;
    }

    // 运行中的会话由内存持有（上面的清理会保留它）：已在本次界面生命周期内载入过
    // 历史就跳过，避免重载把正在输出的气泡复制一份。但界面刚重载时尚未载入过
    // 历史（loadedHistoryRef 没有记录），仍应载入旧消息并与后台快照合并。
    const running = runningConversationIdRef.current;
    if (active === running && loadedHistoryRef.current.has(active) && !revisionChanged) {
      setMessagesLoading(false);
      // 工作区可能已在本次运行中更新：优先用内存缓存，避免为了读工作区重复读库。
      setWorkspace(workspaceCacheRef.current[active] ?? null);
      return;
    }

    setMessagesLoading(true);
    setMessageState((prev) => ({ ...prev, error: null }));
    let cancelled = false;

    (async () => {
      try {
        const conv = await manager.get(active);
        if (cancelled) return;
        // 持久化记录先做分组/标签有效性校验；失效时恢复为 null，避免展示可误删的陈旧 tabIds。
        const nextWorkspace = conv?.agentWorkspace
          ? await restoreWorkspace(active, conv.agentWorkspace)
          : null;
        if (cancelled) return;
        workspaceCacheRef.current[active] = nextWorkspace;
        setWorkspace(nextWorkspace);
        const history = conv ? storedMessagesToUIMessages(conv.messages) : [];
        loadedHistoryRef.current.add(active);
        setMessageState((prev) => {
          // 载入期间到达、且不可能已在历史里的消息接在后面：
          // 否则新建会话的第一条消息会被空历史顶掉。
          // - 用户消息：落库后 id 不变（UI 生成、Agent 复用），在历史里就能按 id 去掉
          // - 还在输出的助手/工具气泡：落库后 id 会变，只能靠状态判定“尚未落库”；
          //   若同 id 已有运行草稿行，则以内存中的更新内容为准，避免重连后显示旧片段
          // 执行者丢失后历史里的同 ID 行已带 interrupted/resultUnknown 标记：
          // 此时中断片段必须覆盖内存里的旧流式气泡，不能让它继续显示为生成中。
          const terminatedIds = new Set(
            history
              .filter((msg) => msg.runStatus === 'interrupted' || msg.runStatus === 'resultUnknown')
              .map((msg) => msg.id),
          );
          const liveById = new Map<string, OwnedMessage>();
          for (const entry of prev.entries) {
            if (
              entry.owner === active &&
              isNotYetPersisted(entry.msg) &&
              !terminatedIds.has(entry.msg.id) &&
              !liveById.has(entry.msg.id)
            ) {
              liveById.set(entry.msg.id, entry);
            }
          }
          const liveIds = new Set(liveById.keys());
          // 运行中会话由内存持有：仅保留其他会话的条目，避免与当前会话 live 重复。
          const runningEntries = prev.entries.filter(
            (entry) => entry.owner === running && entry.owner !== active,
          );
          const seenIds = new Set<string>();
          const merged: OwnedMessage[] = [];
          for (const entry of runningEntries) {
            if (seenIds.has(entry.msg.id)) continue;
            seenIds.add(entry.msg.id);
            merged.push(entry);
          }
          for (const msg of history) {
            if (liveIds.has(msg.id) || seenIds.has(msg.id)) continue;
            seenIds.add(msg.id);
            merged.push({ msg, owner: active, fromHistory: true });
          }
          for (const entry of liveById.values()) {
            if (seenIds.has(entry.msg.id)) continue;
            seenIds.add(entry.msg.id);
            merged.push(entry);
          }
          return { entries: merged, error: null };
        });
      } catch (e) {
        if (cancelled) return;
        workspaceCacheRef.current[active] = null;
        setWorkspace(null);
        const errorMessage = (e as Error).message;
        setMessageState((prev) => {
          // 当前会话已有新消息：保留它们，不让加载错误打断正在进行的对话
          if (prev.entries.some((e) => e.owner === active)) return prev;
          return { entries: prev.entries, error: errorMessage };
        });
      } finally {
        if (!cancelled) setMessagesLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [conversations.activeId, restoreWorkspace, historyRevision]);

  return (
    <ChatContext.Provider
      value={{
        conversations,
        agent,
        messages,
        addMessage,
        messagesLoading,
        messagesError: messageState.error,
        tokenUsage,
        confirmRequest,
        resolveConfirm,
        dataGrantRequest,
        resolveDataGrant,
        handoverRequest,
        resolveHandover,
        focusHandoverTab,
        workspace,
        closeWorkspaceTabs,
        collapseWorkspaceGroup,
        openSource: agent.openSource,
        conversationStatuses,
        updatePlan,
        markPlanConsumed,
        resolveUsableApprovedPlan,
        applyTabClassification,
        dismissTabClassification,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used within ChatProvider');
  return ctx;
}
