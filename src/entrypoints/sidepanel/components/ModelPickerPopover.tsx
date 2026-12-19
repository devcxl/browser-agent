import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import type { ProviderConfig, ReasoningEffort } from '@/shared/types';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';

const REASONING_LABEL_KEYS: Record<ReasoningEffort, string> = {
  low: 'chat.reasoning.low',
  medium: 'chat.reasoning.medium',
  high: 'chat.reasoning.high',
  max: 'chat.reasoning.max',
};

export interface ModelPickerPopoverProps {
  providers: ProviderConfig[];
  selectedProviderId: string;
  selectedModelId: string;
  reasoningEffort?: ReasoningEffort;
  onSelectProvider: (providerId: string) => void;
  onSelectModel: (modelId: string) => void;
  onSelectProviderModel?: (providerId: string, modelId: string) => void;
  onReasoningEffortChange?: (effort: ReasoningEffort | undefined) => void;
  /** 外层其他弹层打开时递增，通知模型弹层关闭 */
  closeSignal?: number;
  /** 模型弹层打开时通知外层（用于与单页选择器互斥） */
  onOpen?: () => void;
  /** 嵌入浮窗：加大底部工具栏触控空间 */
  embedded?: boolean;
}

/**
 * 统一的模型与推理强度选择器：单个触发器显示「厂商 · 模型」，
 * 弹层内按厂商分组列模型，底部内嵌中文档位的推理强度分段器。
 */
export function ModelPickerPopover({
  providers,
  selectedProviderId,
  selectedModelId,
  reasoningEffort,
  onSelectProvider,
  onSelectModel,
  onSelectProviderModel,
  onReasoningEffortChange,
  closeSignal,
  onOpen,
  embedded = false,
}: ModelPickerPopoverProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const focusOnOpenRef = useRef(false);
  const closeSignalRef = useRef(closeSignal);

  const activeProvider =
    providers.find((provider) => provider.id === selectedProviderId) ?? providers[0] ?? null;
  const activeModel = activeProvider?.models?.[selectedModelId] ?? null;
  const activeProviderModels = Object.values(activeProvider?.models ?? {});
  const reasoningEfforts = activeModel?.reasoning ? (activeModel.reasoningEfforts ?? []) : [];

  useEffect(() => {
    if (closeSignal === undefined || closeSignal === closeSignalRef.current) return;
    closeSignalRef.current = closeSignal;
    setOpen(false);
  }, [closeSignal]);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const width = Math.min(300, Math.max(160, viewportWidth - 24));
    const margin = 12;
    const estimatedHeight =
      panelRef.current?.offsetHeight || (reasoningEfforts.length > 0 ? 300 : 220);
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    const flip = spaceBelow < estimatedHeight + margin && spaceAbove > spaceBelow;
    const availableHeight = Math.max(140, (flip ? spaceAbove : spaceBelow) - margin - 8);
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, viewportWidth - width - margin),
    );
    setMenuStyle({
      position: 'fixed',
      left,
      width,
      maxHeight: Math.min(availableHeight, 340),
      ...(flip
        ? { bottom: Math.max(margin, viewportHeight - rect.top + 6) }
        : { top: rect.bottom + 6 }),
    });
  }, [reasoningEfforts.length]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    if (focusOnOpenRef.current) {
      focusOnOpenRef.current = false;
      const selected = panelRef.current?.querySelector<HTMLButtonElement>(
        'button[aria-pressed="true"]',
      );
      const first = panelRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])');
      (selected ?? first)?.focus();
    }
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (
        event.key !== 'ArrowDown' &&
        event.key !== 'ArrowUp' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }
      const activeNode = document.activeElement;
      const inPanel = activeNode instanceof Node && panelRef.current?.contains(activeNode);
      const inTrigger = activeNode === triggerRef.current;
      if (!inPanel && !inTrigger) return;
      const buttons = Array.from(
        panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [],
      );
      if (buttons.length === 0) return;
      event.preventDefault();
      const currentIndex = buttons.indexOf(activeNode as HTMLButtonElement);
      let nextIndex: number;
      if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = buttons.length - 1;
      } else if (event.key === 'ArrowDown') {
        nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % buttons.length;
      } else {
        nextIndex =
          currentIndex < 0
            ? buttons.length - 1
            : (currentIndex - 1 + buttons.length) % buttons.length;
      }
      buttons[nextIndex]?.focus();
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (!activeProvider) return null;

  const triggerModelLabel = activeModel
    ? activeModel.name || activeModel.id
    : activeProviderModels.length === 0
      ? t('chat.configuration.noModels')
      : null;

  const handlePickModel = (providerId: string, modelId: string) => {
    const provider = providers.find((item) => item.id === providerId);
    const model = provider?.models?.[modelId];
    if (!provider || !model) return;
    if (provider.id === activeProvider.id) {
      onSelectModel(modelId);
    } else if (onSelectProviderModel) {
      onSelectProviderModel(providerId, modelId);
    } else {
      onSelectProvider(providerId);
      onSelectModel(modelId);
    }
    const hasReasoning = Boolean(model.reasoning && (model.reasoningEfforts?.length ?? 0) > 0);
    if (!hasReasoning) setOpen(false);
  };

  const reasoningLabel = reasoningEffort
    ? t(REASONING_LABEL_KEYS[reasoningEffort])
    : t('chat.configuration.reasoningOff');

  return (
    <div className="relative min-w-0">
      <button
        ref={triggerRef}
        type="button"
        data-testid="model-picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('chat.configuration.selectModel')}
        title={
          triggerModelLabel ? `${activeProvider.name} · ${triggerModelLabel}` : activeProvider.name
        }
        onClick={() => {
          const next = !open;
          if (next) onOpen?.();
          setOpen(next);
        }}
        onKeyDown={(event) => {
          if (open) return;
          if (
            event.key === 'ArrowDown' ||
            event.key === 'ArrowUp' ||
            event.key === 'Home' ||
            event.key === 'End'
          ) {
            event.preventDefault();
            focusOnOpenRef.current = true;
            onOpen?.();
            setOpen(true);
          }
        }}
        className={cn(
          'inline-flex min-w-0 max-w-[236px] items-center gap-1 rounded-lg',
          embedded ? 'min-h-[40px] px-2.5 py-2 text-[12px]' : 'px-1.5 py-1.5 text-[11px]',
          'leading-none text-body transition-colors',
          'hover:bg-surface-soft hover:text-ink',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25',
          open && 'bg-surface-soft text-ink',
        )}
      >
        {activeModel ? (
          <>
            <span data-testid="model-picker-provider" className="shrink-0 font-medium text-mute">
              {activeProvider.name}
            </span>
            <span aria-hidden="true" className="shrink-0 text-hairline-strong">
              ·
            </span>
            <span
              data-testid="model-picker-model"
              className="min-w-0 truncate font-medium text-ink"
            >
              {activeModel.name || activeModel.id}
            </span>
          </>
        ) : (
          <span className="min-w-0 truncate font-medium text-ink">
            {activeProvider.name}
            {triggerModelLabel ? ` · ${triggerModelLabel}` : ''}
          </span>
        )}
        <ChevronDown
          className={cn(
            'w-3 h-3 shrink-0 text-mute transition-transform duration-150',
            open && 'rotate-180',
          )}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            data-testid="model-picker-popover"
            aria-label={t('chat.configuration.selectModel')}
            style={menuStyle}
            className="z-[80] flex flex-col overflow-hidden rounded-[14px] border border-hairline-strong bg-surface-card shadow-xl"
          >
            <div data-testid="model-picker-list" className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {providers.map((provider) => {
                const providerModels = Object.values(provider.models ?? {});
                return (
                  <div key={provider.id}>
                    <div className="truncate px-2 pb-1 pt-1.5 text-[10.5px] font-semibold text-mute">
                      {provider.name}
                    </div>
                    {providerModels.length === 0 ? (
                      <div className="px-2 py-1.5 text-[11px] text-mute">
                        {t('chat.configuration.noModels')}
                      </div>
                    ) : (
                      providerModels.map((model) => {
                        const isSelected =
                          provider.id === activeProvider.id && model.id === selectedModelId;
                        return (
                          <button
                            key={`${provider.id}:${model.id}`}
                            type="button"
                            data-testid={`model-option-${provider.id}-${model.id}`}
                            aria-pressed={isSelected}
                            onClick={() => handlePickModel(provider.id, model.id)}
                            className={cn(
                              'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition-colors',
                              isSelected
                                ? 'bg-accent-soft font-medium text-ink'
                                : 'text-body hover:bg-surface-soft hover:text-ink',
                            )}
                          >
                            <span className="truncate">{model.name || model.id}</span>
                            {isSelected && (
                              <Check
                                className="w-3.5 h-3.5 shrink-0 text-primary"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                );
              })}
            </div>

            {reasoningEfforts.length > 0 && (
              <div
                data-testid="reasoning-picker-section"
                className="shrink-0 border-t border-hairline bg-canvas/60 p-2.5"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5 text-[10.5px] text-mute">
                  <span>{t('chat.configuration.reasoning')}</span>
                  <span data-testid="reasoning-current" className="font-medium text-ink">
                    {reasoningLabel}
                  </span>
                </div>
                <div
                  role="group"
                  aria-label={t('chat.configuration.reasoning')}
                  className="flex gap-0.5 rounded-lg border border-hairline bg-surface-soft p-0.5"
                >
                  <button
                    type="button"
                    data-testid="reasoning-option-off"
                    aria-pressed={!reasoningEffort}
                    onClick={() => onReasoningEffortChange?.(undefined)}
                    className={cn(
                      'flex-1 rounded-md px-1 py-1 text-[10.5px] transition-colors',
                      !reasoningEffort
                        ? 'bg-surface-card font-semibold text-ink shadow-sm'
                        : 'text-mute hover:text-ink',
                    )}
                  >
                    {t('chat.configuration.reasoningOff')}
                  </button>
                  {reasoningEfforts.map((effort) => {
                    const active = reasoningEffort === effort;
                    return (
                      <button
                        key={effort}
                        type="button"
                        data-testid={`reasoning-option-${effort}`}
                        aria-pressed={active}
                        onClick={() => onReasoningEffortChange?.(effort)}
                        className={cn(
                          'flex-1 rounded-md px-1 py-1 text-[10.5px] transition-colors',
                          active
                            ? 'bg-surface-card font-semibold text-ink shadow-sm'
                            : 'text-mute hover:text-ink',
                        )}
                      >
                        {t(REASONING_LABEL_KEYS[effort])}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
