import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '../../utils';
import { useI18n } from '../../i18n/useI18n';

/**
 * 设置页自动保存的状态机：
 * - idle：没有待处理写入（初始 / 已放弃）
 * - saving：最新一次写入尚未完成
 * - saved：最新一次写入成功
 * - error：最新一次写入失败，改动尚未生效
 *
 * 只允许「最新」一次写入改写状态，避免慢响应把旧值标记成已保存。
 */
export type SettingsSaveState = 'idle' | 'saving' | 'saved' | 'error';

interface SettingsSaveRegistration {
  id: string;
  /** 提交待保存草稿并等待写入结束；返回是否已全部生效 */
  flush: () => Promise<boolean>;
}

export interface SettingsSaveRegistry {
  register: (registration: SettingsSaveRegistration) => () => void;
  /** 离开分类 / 关闭面板前调用；任一待保存项失败则返回 false */
  flushAll: () => Promise<boolean>;
}

const SettingsSaveContext = createContext<SettingsSaveRegistry | null>(null);

/** 创建一个设置页保存协调器（由 SettingsPanel 持有，跨分类切换调用 flushAll） */
export function createSettingsSaveRegistry(): SettingsSaveRegistry {
  const registrations = new Map<string, SettingsSaveRegistration>();
  let inFlight: Promise<boolean> | null = null;

  return {
    register(registration) {
      registrations.set(registration.id, registration);
      return () => {
        registrations.delete(registration.id);
      };
    },
    flushAll() {
      if (inFlight) return inFlight;
      const pending = Promise.all([...registrations.values()].map((item) => item.flush())).then(
        (results) => results.every(Boolean),
        () => false,
      );
      inFlight = pending;
      void pending.then(() => {
        inFlight = null;
      });
      return pending;
    },
  };
}

export function SettingsSaveProvider({
  registry,
  children,
}: {
  registry: SettingsSaveRegistry;
  children: React.ReactNode;
}) {
  return <SettingsSaveContext.Provider value={registry}>{children}</SettingsSaveContext.Provider>;
}

export interface SettingsSaveStatusProps {
  state: SettingsSaveState;
  error?: string | null;
  onRetry?: () => void;
  onDiscard?: () => void;
  testId?: string;
}

/** 保存状态提示：保存中 / 已保存 / 失败（附重试与放弃）。空闲时不占位。 */
export function SettingsSaveStatus({
  state,
  error,
  onRetry,
  onDiscard,
  testId = 'settings-save-status',
}: SettingsSaveStatusProps) {
  const { t } = useI18n();
  if (state === 'idle') return null;

  const isError = state === 'error';
  const message = isError
    ? (error ?? t('settings.save.failed'))
    : state === 'saving'
      ? t('settings.save.saving')
      : t('settings.save.saved');

  return (
    <div
      data-testid={testId}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={cn(
        'flex flex-wrap items-center gap-2 text-xs',
        isError ? 'text-danger' : 'text-mute',
      )}
    >
      <span>{message}</span>
      {isError && onRetry && (
        <button
          type="button"
          data-testid={`${testId}-retry`}
          onClick={onRetry}
          className="rounded-md border border-hairline px-2 py-0.5 text-[11px] text-ink hover:bg-surface-soft"
        >
          {t('settings.save.retry')}
        </button>
      )}
      {isError && onDiscard && (
        <button
          type="button"
          data-testid={`${testId}-discard`}
          onClick={onDiscard}
          className="rounded-md px-2 py-0.5 text-[11px] text-mute hover:bg-surface-soft"
        >
          {t('settings.save.discard')}
        </button>
      )}
    </div>
  );
}

export interface SettingSaveController {
  state: SettingsSaveState;
  /** 安全错误文案（不包含底层报文、URL 或密钥） */
  error: string | null;
  /** 排队写入；只有最新一次写入能改写状态 */
  save: (commit: () => Promise<void>) => Promise<boolean>;
  /** 校验失败：不写存储，直接展示错误并拒绝离开 */
  fail: (message: string) => void;
  /** 草稿开始变化：不再宣称「已保存」，但不打断/丢弃同分类在途写入 */
  markEditing: () => void;
  retry: () => Promise<boolean>;
  discard: () => void;
  flush: () => Promise<boolean>;
}

/**
 * 串行写入 + 版本守卫的保存控制器。
 * 写入排队执行，保证后提交的值不会被先提交的慢请求覆盖；
 * 状态只由最新版本的写入结果决定。
 */
export function useSettingSave(): SettingSaveController {
  const { t } = useI18n();
  const registry = useContext(SettingsSaveContext);
  const id = useId();
  const [state, setState] = useState<SettingsSaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const stateRef = useRef<SettingsSaveState>('idle');
  const versionRef = useRef(0);
  const pendingRef = useRef<(() => Promise<void>) | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const apply = useCallback((next: SettingsSaveState, message: string | null) => {
    stateRef.current = next;
    setState(next);
    setError(message);
  }, []);

  const save = useCallback(
    (commit: () => Promise<void>): Promise<boolean> => {
      const version = (versionRef.current += 1);
      pendingRef.current = commit;
      apply('saving', null);

      const run = queueRef.current.then(async () => {
        try {
          await commit();
          if (version === versionRef.current) apply('saved', null);
          return true;
        } catch {
          // 不把底层错误透给界面：存储报文可能包含地址、请求头或密钥片段
          if (version === versionRef.current) apply('error', t('settings.save.failed'));
          return false;
        }
      });
      queueRef.current = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    [apply, t],
  );

  const fail = useCallback(
    (message: string) => {
      versionRef.current += 1;
      pendingRef.current = null;
      apply('error', message);
    },
    [apply],
  );

  const retry = useCallback((): Promise<boolean> => {
    const commit = pendingRef.current;
    if (!commit) return Promise.resolve(stateRef.current !== 'error');
    return save(commit);
  }, [save]);

  const discard = useCallback(() => {
    versionRef.current += 1;
    pendingRef.current = null;
    apply('idle', null);
  }, [apply]);

  const markEditing = useCallback(() => {
    if (stateRef.current !== 'saved') return;
    apply('idle', null);
  }, [apply]);

  const flush = useCallback(async () => {
    await queueRef.current;
    return stateRef.current !== 'error';
  }, []);

  useEffect(() => {
    if (!registry) return;
    return registry.register({ id, flush });
  }, [registry, id, flush]);

  return useMemo(
    () => ({ state, error, save, fail, markEditing, retry, discard, flush }),
    [state, error, save, fail, markEditing, retry, discard, flush],
  );
}

export interface AutoSaveTextOptions {
  /** 最近一次已持久化的值（父级保存成功后回传） */
  value: string;
  commit: (value: string) => Promise<void>;
  /** 提交前归一化（如 trim、空值回退默认） */
  normalize?: (value: string) => string;
  /** 成组校验失败时返回展示文案；返回 null 表示通过 */
  validate?: (value: string) => string | null;
  debounceMs?: number;
  /** 变化时丢弃草稿并恢复为已保存值（例如面板重新打开） */
  resetKey?: unknown;
  /** 与同分类的开关/选择共享状态与写入队列 */
  saver: SettingSaveController;
}

export interface AutoSaveTextField {
  value: string;
  state: SettingsSaveState;
  error: string | null;
  setValue: (next: string) => void;
  commit: (options?: { force?: boolean }) => Promise<boolean>;
  /** 草稿有未保存内容时重新校验提交，否则重试同分类最近一次失败写入 */
  retry: () => Promise<boolean>;
  reset: () => void;
  flush: () => Promise<boolean>;
  inputProps: {
    value: string;
    onChange: React.ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement>;
    onBlur: React.FocusEventHandler<HTMLInputElement | HTMLTextAreaElement>;
    onCompositionStart: React.CompositionEventHandler<HTMLInputElement | HTMLTextAreaElement>;
    onCompositionEnd: React.CompositionEventHandler<HTMLInputElement | HTMLTextAreaElement>;
  };
}

/**
 * 文本类设置自动保存：
 * - 停止输入 debounce 后提交，失焦立即提交；
 * - 输入法组字期间不提交；
 * - 提交失败保留草稿，可重试或放弃。
 */
export function useAutoSaveText(options: AutoSaveTextOptions): AutoSaveTextField {
  const { value, commit, normalize, validate, debounceMs = 400, resetKey, saver } = options;
  const registry = useContext(SettingsSaveContext);
  const id = useId();

  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const savedRef = useRef(value);
  const valueRef = useRef(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composingRef = useRef(false);
  const commitRef = useRef(commit);
  const normalizeRef = useRef(normalize);
  const validateRef = useRef(validate);
  valueRef.current = value;
  commitRef.current = commit;
  normalizeRef.current = normalize;
  validateRef.current = validate;

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const commitDraft = useCallback(
    async (force = false): Promise<boolean> => {
      cancelTimer();
      if (composingRef.current) return true;

      const raw = draftRef.current;
      const next = normalizeRef.current ? normalizeRef.current(raw) : raw;
      if (!force && next === savedRef.current) {
        // 草稿已与上次保存值一致：没有待写内容。
        // 不清除 saver 的错误状态，避免把同分类里失败尚未处理的开关/选择悄悄丢弃。
        return true;
      }

      const problem = validateRef.current?.(next) ?? null;
      if (problem) {
        saver.fail(problem);
        return false;
      }

      return saver.save(async () => {
        await commitRef.current(next);
        savedRef.current = next;
      });
    },
    [cancelTimer, saver],
  );

  const commitDraftRef = useRef(commitDraft);
  commitDraftRef.current = commitDraft;

  const schedule = useCallback(() => {
    cancelTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void commitDraftRef.current();
    }, debounceMs);
  }, [cancelTimer, debounceMs]);

  // 父级保存成功后回传新值：草稿干净时跟随，正在编辑的草稿不被覆盖
  useEffect(() => {
    const next = value;
    const dirty = draftRef.current !== savedRef.current;
    savedRef.current = next;
    if (!dirty) {
      draftRef.current = next;
      setDraft(next);
    }
  }, [value]);

  // 重新打开设置 / 切换重置令牌：丢弃草稿，恢复已保存值
  useEffect(() => {
    cancelTimer();
    composingRef.current = false;
    const next = valueRef.current;
    savedRef.current = next;
    draftRef.current = next;
    setDraft(next);
    saver.discard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  useEffect(() => cancelTimer, [cancelTimer]);

  const setValue = useCallback(
    (next: string) => {
      cancelTimer();
      draftRef.current = next;
      setDraft(next);
      saver.discard();
    },
    [cancelTimer, saver],
  );

  const handleChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = event.target.value;
      draftRef.current = next;
      setDraft(next);
      // 草稿一变化就不再宣称「已保存」（不丢弃同分类在途写入的失败状态）
      saver.markEditing();
      if (composingRef.current) {
        cancelTimer();
        return;
      }
      schedule();
    },
    [cancelTimer, saver, schedule],
  );

  const handleBlur = useCallback(() => {
    void commitDraft();
  }, [commitDraft]);

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
    cancelTimer();
  }, [cancelTimer]);

  const handleCompositionEnd = useCallback(
    (event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      composingRef.current = false;
      const next = event.currentTarget.value;
      draftRef.current = next;
      setDraft(next);
      schedule();
    },
    [schedule],
  );

  const reset = useCallback(() => {
    cancelTimer();
    composingRef.current = false;
    const next = valueRef.current;
    savedRef.current = next;
    draftRef.current = next;
    setDraft(next);
    saver.discard();
  }, [cancelTimer, saver]);

  const flush = useCallback(async () => {
    if (composingRef.current) return false;
    const ok = await commitDraft();
    if (!ok) return false;
    return saver.flush();
  }, [commitDraft, saver]);

  const retry = useCallback(async () => {
    if (composingRef.current) return false;
    const raw = draftRef.current;
    const next = normalizeRef.current ? normalizeRef.current(raw) : raw;
    if (next !== savedRef.current) return commitDraft();
    return saver.retry();
  }, [commitDraft, saver]);

  useEffect(() => {
    if (!registry) return;
    return registry.register({ id: `${id}:text`, flush });
  }, [registry, id, flush]);

  return {
    value: draft,
    state: saver.state,
    error: saver.error,
    setValue,
    commit: (options) => commitDraft(options?.force ?? false),
    retry,
    reset,
    flush,
    inputProps: {
      value: draft,
      onChange: handleChange,
      onBlur: handleBlur,
      onCompositionStart: handleCompositionStart,
      onCompositionEnd: handleCompositionEnd,
    },
  };
}
