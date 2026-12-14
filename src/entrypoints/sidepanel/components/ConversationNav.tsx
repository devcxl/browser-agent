import React, { useState } from 'react';
import { motion } from 'motion/react';
import type { ConversationSummary } from '../types';
import { formatDateTime, cn } from '../utils';
import { useI18n } from '../i18n/useI18n';
import { drawerSlide, fadeFast } from '../motion';
import { siteHintBadgeText } from '@/shared/conversation-site-hints';
import type { NavMode } from '../hooks/useNavMode';

interface Props {
  conversations: ConversationSummary[];
  activeId: string | null;
  loading: boolean;
  error: string | null;
  /** persistent：常驻左栏；drawer：浮层导航，由 open 控制 */
  mode: NavMode;
  open: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
}

type DateGroupKey = 'today' | 'earlier';

const statusColors: Record<string, string> = {
  idle: 'bg-gray-400',
  running: 'bg-yellow-400 animate-dot-pulse',
  streaming: 'bg-green-400 animate-dot-pulse',
  waitingConfirmation: 'bg-orange-400',
  waitingHandover: 'bg-sky-400',
  planReview: 'bg-violet-400',
};

function startOfToday(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

/** 最近会话按本地日期分组；时间倒序由列表来源保证，空分组不返回。 */
export function groupConversationsByDate(
  conversations: ConversationSummary[],
  now: Date = new Date(),
): Array<{ key: DateGroupKey; items: ConversationSummary[] }> {
  const todayStart = startOfToday(now);
  const today: ConversationSummary[] = [];
  const earlier: ConversationSummary[] = [];
  for (const conversation of conversations) {
    if (conversation.updatedAt >= todayStart) today.push(conversation);
    else earlier.push(conversation);
  }
  const groups: Array<{ key: DateGroupKey; items: ConversationSummary[] }> = [];
  if (today.length > 0) groups.push({ key: 'today', items: today });
  if (earlier.length > 0) groups.push({ key: 'earlier', items: earlier });
  return groups;
}

/** 最近会话导航：宽屏常驻、窄屏抽屉；只切换聊天，不触发网页导航或目标选择。 */
export function ConversationNav({
  conversations,
  activeId,
  loading,
  error,
  mode,
  open,
  onClose,
  onSelect,
  onNew,
  onRename,
  onDelete,
  onOpenSettings,
}: Props) {
  const { t, locale } = useI18n();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const isDrawer = mode === 'drawer';
  const visible = !isDrawer || open;

  const startRename = (id: string, currentTitle: string) => {
    setEditingId(id);
    setEditTitle(currentTitle);
  };

  const confirmRename = () => {
    if (editingId && editTitle.trim()) onRename(editingId, editTitle.trim());
    setEditingId(null);
  };

  const groups = groupConversationsByDate(conversations);

  return (
    <>
      {isDrawer && (
        <motion.div
          data-testid="drawer-mask"
          onClick={onClose}
          className="absolute inset-0 z-[55] bg-black/25"
          initial={false}
          animate={{ opacity: open ? 1 : 0 }}
          transition={fadeFast}
          style={{ pointerEvents: open ? 'auto' : 'none' }}
        />
      )}

      <motion.aside
        data-testid="conversation-nav"
        data-mode={mode}
        aria-hidden={isDrawer && !open ? true : undefined}
        inert={isDrawer && !open ? true : undefined}
        aria-label={t('conversationNav.title')}
        className={cn(
          'shrink-0 flex flex-col bg-surface-soft',
          isDrawer
            ? 'absolute inset-y-0 left-0 z-[60] w-[280px] max-w-[86%] bg-surface-card shadow-xl'
            : 'w-[31%] min-w-[188px] max-w-[280px] border-r border-hairline',
        )}
        initial={false}
        animate={visible ? 'visible' : 'hidden'}
        variants={drawerSlide}
        style={{ pointerEvents: visible ? 'auto' : 'none' }}
      >
        {/* 品牌与抽屉收起 */}
        <div className="h-[60px] shrink-0 flex items-center gap-2.5 px-3">
          <img src="/logo-32.png" alt="" className="w-7 h-7 rounded-lg shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-tight text-ink">
            {t('app.title')}
          </span>
          {isDrawer && (
            <button
              type="button"
              data-testid="conversation-nav-close"
              onClick={onClose}
              aria-label={t('conversationNav.collapse')}
              title={t('conversationNav.collapse')}
              className="w-7 h-7 shrink-0 inline-flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>
          )}
        </div>

        {/* 新建会话 */}
        <div className="px-2 pb-1 shrink-0">
          <button
            type="button"
            data-testid="new-conversation-button"
            onClick={onNew}
            className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-surface-card px-3 py-2 text-[12.5px] font-medium text-ink shadow-sm hover:border-hairline-strong hover:bg-surface-soft transition-colors"
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
            </svg>
            {t('conversationNav.newChat')}
          </button>
        </div>

        {/* 最近会话 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
          <div className="px-2 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-mute">
            {t('conversationNav.title')}
          </div>

          {loading && (
            <div className="flex items-center justify-center py-6 text-mute text-xs">加载中...</div>
          )}

          {error && (
            <div className="mx-1 mt-1 rounded-lg bg-danger/10 px-2 py-1.5 text-xs text-danger">
              {error}
            </div>
          )}

          {!loading && conversations.length === 0 && (
            <div className="py-6 text-center text-mute text-xs">{t('sidebar.noConversations')}</div>
          )}

          {groups.map((group) => (
            <div key={group.key} className="mb-1">
              <div
                data-testid={`conversation-group-${group.key}`}
                className="px-2 pb-1 pt-2 text-[10.5px] font-medium text-mute"
              >
                {t(`conversationNav.group.${group.key}`)}
              </div>
              {group.items.map((conv) => (
                <div
                  key={conv.id}
                  data-testid="conversation-item"
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelect(conv.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelect(conv.id);
                    }
                  }}
                  className={cn(
                    'relative rounded-lg px-2.5 py-1.5 cursor-pointer group transition-colors',
                    activeId === conv.id
                      ? 'bg-accent-soft shadow-[inset_2px_0_0_var(--accent)]'
                      : 'hover:bg-surface-card',
                  )}
                >
                  {editingId === conv.id ? (
                    <input
                      autoFocus
                      value={editTitle}
                      onChange={(event) => setEditTitle(event.target.value)}
                      onBlur={confirmRename}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === 'Enter') confirmRename();
                        if (event.key === 'Escape') setEditingId(null);
                      }}
                      onClick={(event) => event.stopPropagation()}
                      className="w-full rounded-md border border-primary bg-surface-card px-1 py-0.5 text-xs text-ink"
                    />
                  ) : (
                    <>
                      <div className="flex min-w-0 items-center gap-1.5">
                        {conv.status && conv.status !== 'idle' && (
                          <span
                            className={cn(
                              'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
                              statusColors[conv.status] ?? '',
                            )}
                          />
                        )}
                        <span
                          className="min-w-0 flex-1 truncate text-[12.5px] text-ink"
                          title={conv.title}
                        >
                          {conv.title}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1">
                          {(conv.siteHints ?? []).slice(0, 3).map((hint) => (
                            <span
                              key={hint.host}
                              data-testid="conversation-site-hint"
                              title={t('conversationNav.siteHint', { host: hint.host })}
                              className="inline-grid h-4 w-4 shrink-0 place-items-center rounded-[4px] border border-hairline bg-surface-card text-[9px] font-semibold text-body"
                            >
                              {siteHintBadgeText(hint)}
                            </span>
                          ))}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="text-[10px] text-mute tabular-nums">
                            {conv.status && conv.status !== 'idle'
                              ? t(`sidebar.status.${conv.status}`)
                              : formatDateTime(conv.updatedAt, locale)}
                          </span>
                          <span className="flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                startRename(conv.id, conv.title);
                              }}
                              className="text-[10px] text-mute hover:text-primary"
                            >
                              {t('sidebar.rename')}
                            </button>
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                onDelete(conv.id);
                              }}
                              className="text-[10px] text-mute hover:text-danger"
                            >
                              {t('sidebar.delete')}
                            </button>
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* 底部设置入口 */}
        <div className="shrink-0 border-t border-hairline p-2">
          <button
            type="button"
            data-testid="settings-button"
            onClick={onOpenSettings}
            className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-body hover:bg-surface-card hover:text-ink transition-colors"
          >
            <svg
              className="w-4 h-4 shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.8}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c-.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573-1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c.94-1.543.826-3.31 2.37-2.37a1.724 1.724 0 002.573 1.066z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
              />
            </svg>
            <span className="truncate">{t('sidebar.settings')}</span>
          </button>
        </div>
      </motion.aside>
    </>
  );
}
