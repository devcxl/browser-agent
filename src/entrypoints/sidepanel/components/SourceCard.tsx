import React, { useState } from 'react';
import type { CitationSource } from '@/shared/types/citation';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';

interface Props {
  sources: CitationSource[];
  /** 打开来源；返回 false 时展示降级提示。缺省时卡片只读。 */
  onOpen?: (source: CitationSource) => boolean | void | Promise<boolean | void>;
}

/**
 * 最终 assistant 消息末尾的来源卡。
 *
 * 只展示正文实际引用到的来源（由运行层写入消息 metadata），不进入模型上下文。
 * 点击优先切回来源标签页；标签失效时由 `openCitationSource` 回退到新标签打开 URL。
 */
export function SourceCard({ sources, onOpen }: Props) {
  const { t } = useI18n();
  const [failedRef, setFailedRef] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);

  if (sources.length === 0) return null;

  const visibleSources = showAll ? sources : sources.slice(0, 3);
  const hasMore = sources.length > 3;

  const handleOpen = async (source: CitationSource) => {
    if (!onOpen) return;
    setFailedRef(null);
    try {
      const opened = await onOpen(source);
      if (opened === false) setFailedRef(source.ref);
    } catch {
      setFailedRef(source.ref);
    }
  };

  return (
    <section
      data-testid="source-card"
      aria-label={t('sources.title')}
      className="mt-2 rounded-lg border border-hairline bg-surface-card overflow-hidden"
    >
      <header className="flex items-baseline gap-2 px-2.5 pt-2 pb-1">
        <span className="text-[11px] font-semibold text-ink">{t('sources.title')}</span>
        <span className="text-[10px] text-mute">{t('sources.hint')}</span>
      </header>
      <ol className="px-1.5 pb-1.5 space-y-0.5">
        {visibleSources.map((source) => {
          const label = source.title?.trim() || source.url;
          return (
            <li key={source.ref}>
              <button
                type="button"
                data-testid={`source-${source.ref}`}
                disabled={!onOpen}
                onClick={() => {
                  void handleOpen(source);
                }}
                className={cn(
                  'flex w-full items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-[11.5px]',
                  onOpen ? 'hover:bg-surface-soft' : 'cursor-default',
                )}
              >
                <span className="shrink-0 font-mono text-primary">[{source.ref}]</span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-ink">{label}</span>
                  {source.title?.trim() && (
                    <span className="block break-all text-[10.5px] text-mute">{source.url}</span>
                  )}
                  {source.tabId !== undefined && (
                    <span className="block text-[10px] text-mute">
                      {t('sources.tab', { tabId: source.tabId })}
                    </span>
                  )}
                </span>
              </button>
              {failedRef === source.ref && (
                <p
                  data-testid={`source-error-${source.ref}`}
                  role="alert"
                  className="px-1.5 pb-1 text-[10.5px] text-danger"
                >
                  {t('sources.openFailed')}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {hasMore && (
        <div className="border-t border-hairline px-2.5 py-1">
          <button
            type="button"
            data-testid="source-show-all"
            aria-expanded={showAll}
            onClick={() => setShowAll((value) => !value)}
            className="text-[11px] font-medium text-primary hover:underline"
          >
            {showAll ? t('sources.showLess') : t('sources.showAll', { count: sources.length })}
          </button>
        </div>
      )}
    </section>
  );
}
