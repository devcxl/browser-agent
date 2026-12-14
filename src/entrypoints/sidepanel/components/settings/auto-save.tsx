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
  /** 对外汇报最近一次写入状态（用于中栏固定保存提示） */
  getState?: () => SettingsSaveState;
  getError?: () => string | null;
  retry?: () => Promise<boolean>;
}

export interface SettingsSaveSnapshot {
  state: SettingsSaveState;
  error: string | null;
}

export interface SettingsSaveRegistry {
  register: (registration: SettingsSaveRegistration) => () => void;
  /** 离开分类 / 关闭面板前调用；任一待保存项失败则返回 false */
  flushAll: () => Promise<boolean>;
  /** 汇总当前分类内所有写入的状态：error > saving > saved > idle */
  snapshot: () => SettingsSaveSnapshot;
  /** 保存状态变化通知（订阅者自行读取 snapshot） */
  subscribe: (listener: () => void) => () => void;
  notify: () => void;
  /** 重试当前分类中失败的写入；没有失败项时返回 true */
  retryFailed: () => Promise<boolean>;
}

const SettingsSaveContext = createContext<SettingsSaveRegistry | null>(null);

/** 把一段自定义的待保存逻辑登记进当前设置面板的离开保护 */
export function useSettingsSaveRegistration(flush: () => Promise<boolean>): void {
  const registry = useContext(SettingsSaveContext);
  const id = useId();
  useEffect(() => {
    if (!registry) return;
    return registry.register({ id: `${id}:custom`, flush });
  }, [registry, id, flush]);
}

/** 创建一个设置页保存协调器（由设置内容持有，跨分类切换与返回会话时调用 flushAll） */
export function createSettingsSaveRegistry(): SettingsSaveRegistry {
  const registrations = new Map<string, SettingsSaveRegistration>();
  const listeners = new Set<() => void>();
  let inFlight: Promise<boolean> | null = null;

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  return {
    register(registration) {
      registrations.set(registration.id, registration);
      notify();
      return () => {
        registrations.delete(registration.id);
        notify();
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
    snapshot() {
      let state: SettingsSaveState = 'idle';
      let error: string | null = null;
      for (const registration of registrations.values()) {
        const current = registration.getState?.();
        if (!current || current === 'idle') continue;
        if (current === 'error') {
          state = 'error';
          error ??= registration.getError?.() ?? null;
        } else if (current === 'saving') {
          if (state !== 'error') state = 'saving';
        } else if (state === 'idle') {
          state = 'saved';
        }
      }
      return { state, error };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify,
    async retryFailed() {
      const failed = [...registrations.values()].filter(
        (item) => item.getState?.() === 'error' && item.retry,
      );
      if (failed.length === 0) return true;
      const results = await Promise.all(failed.map((item) => item.retry!().catch(() => false)));
      return results.every(Boolean);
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
      data-state={state}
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

/** 订阅设置保存协调器的汇总状态；状态未变化时不触发重渲染。 */
export function useSettingsSaveSnapshot(registry: SettingsSaveRegistry): SettingsSaveSnapshot {
  const [snapshot, setSnapshot] = useState<SettingsSaveSnapshot>(() => registry.snapshot());

  useEffect(() => {
    const update = () => {
      setSnapshot((previous) => {
        const next = registry.snapshot();
        return previous.state === next.state && previous.error === next.error ? previous : next;
      });
    };
    update();
    return registry.subscribe(update);
  }, [registry]);

  return snapshot;
}

/**
 * 中栏固定保存提示：只显示当前分类的最新写入状态。
 * 失败时可重试（先提交待保存草稿，再重试失败的写入）；
 * 明确放弃仍在对应设置项上完成，避免头部一键丢弃用户正在编辑的文本。
 */
export function SettingsSaveIndicator({
  registry,
  testId = 'settings-save-indicator',
}: {
  registry: SettingsSaveRegistry;
  testId?: string;
}) {
  const snapshot = useSettingsSaveSnapshot(registry);
  return (
    <SettingsSaveStatus
      state={snapshot.state}
      error={snapshot.error}
      onRetry={() => {
        void (async () => {
          await registry.flushAll();
          await registry.retryFailed();
        })();
      }}
      testId={testId}
    />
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
  const errorRef = useRef<string | null>(null);
  const versionRef = useRef(0);
  /** 放弃时递增，取消尚未开始执行的排队写入 */
  const cancelRef = useRef(0);
  const pendingRef = useRef<(() => Promise<void>) | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const apply = useCallback((next: SettingsSaveState, message: string | null) => {
    stateRef.current = next;
    errorRef.current = message;
    setState(next);
    setError(message);
  }, []);

  const save = useCallback(
    (commit: () => Promise<void>): Promise<boolean> => {
      const version = (versionRef.current += 1);
      const generation = cancelRef.current;
      pendingRef.current = commit;
      apply('saving', null);

      const run = queueRef.current.then(async () => {
        // 已被「放弃」取消的写入不再落盘
        if (generation !== cancelRef.current) return false;
        try {
          await commit();
          // 各设置写入都是完整快照而非增量 patch：更新版本的写入成功
          // 可以安全取代旧版本的失败；旧版本自身的失败不再单独提示。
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
    cancelRef.current += 1;
    versionRef.current += 1;
    pendingRef.current = null;
    apply('idle', null);
  }, [apply]);

  const markEditing = useCallback(() => {
    // 草稿已变化：让在途写入不得再把旧值标成「已保存」；
    // 已有的错误保持可见，直到新的写入或用户明确放弃。
    versionRef.current += 1;
    if (stateRef.current !== 'error') apply('idle', null);
  }, [apply]);

  const flush = useCallback(async () => {
    await queueRef.current;
    return stateRef.current !== 'error';
  }, []);

  useEffect(() => {
    if (!registry) return;
    return registry.register({
      id,
      flush,
      getState: () => stateRef.current,
      getError: () => errorRef.current,
      retry,
    });
  }, [registry, id, flush, retry]);

  // 状态变化后通知汇总提示；订阅者只在快照真正变化时重渲染
  useEffect(() => {
    registry?.notify();
  }, [registry, state, error]);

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
  /** 空草稿视为「未改动」：不清除已保存值，也不阻塞离开 */
  ignoreEmpty?: boolean;
  /** 只在失焦/离开时提交（密钥类输入避免半截值落盘） */
  blurOnly?: boolean;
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
  const {
    value,
    commit,
    normalize,
    validate,
    debounceMs = 400,
    resetKey,
    saver,
    ignoreEmpty,
    blurOnly,
  } = options;

  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const savedRef = useRef(value);
  const valueRef = useRef(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const composingRef = useRef(false);
  const commitRef = useRef(commit);
  const normalizeRef = useRef(normalize);
  const validateRef = useRef(validate);
  const ignoreEmptyRef = useRef(ignoreEmpty);
  const blurOnlyRef = useRef(blurOnly);
  valueRef.current = value;
  commitRef.current = commit;
  normalizeRef.current = normalize;
  validateRef.current = validate;
  ignoreEmptyRef.current = ignoreEmpty;
  blurOnlyRef.current = blurOnly;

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
      if (ignoreEmptyRef.current && next === '' && savedRef.current !== '') {
        // 空输入不覆盖已保存值（例如 Jev 密钥）；清空必须走显式的清除动作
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
      if (blurOnlyRef.current) {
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
      if (!blurOnlyRef.current) schedule();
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
    if (ignoreEmptyRef.current && next === '' && savedRef.current !== '') {
      // 空草稿本身无待提交内容：重试同分类里真正失败的动作（如清除密钥）
      return saver.retry();
    }
    if (next !== savedRef.current) return commitDraft();
    return saver.retry();
  }, [commitDraft, saver]);

  useSettingsSaveRegistration(flush);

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

export interface AutoSaveDraftOptions<T> {
  commit: (value: T) => Promise<void>;
  /** 成组校验：返回展示文案，null 表示可以写入 */
  validate: (value: T) => string | null;
  debounceMs?: number;
}

export interface AutoSaveDraftController<T> {
  state: SettingsSaveState;
  error: string | null;
  /** 草稿变化后延迟提交；同一时间只保留最新草稿 */
  schedule: (value: T) => void;
  /** 立即提交指定草稿（失焦 / 离开分类） */
  commit: (value: T) => Promise<boolean>;
  flush: () => Promise<boolean>;
  retry: () => Promise<boolean>;
  discard: () => void;
}

/**
 * 对象型草稿的自动保存（Provider 表单）：
 * - 停止编辑后延迟提交，失焦或离开分类时立即提交；
 * - 成组校验不通过就不写存储，避免用半成品覆盖有效配置；
 * - 与文本字段共享同一套状态机、重试与放弃语义。
 */
export function useAutoSaveDraft<T>({
  commit,
  validate,
  debounceMs = 500,
}: AutoSaveDraftOptions<T>): AutoSaveDraftController<T> {
  const saver = useSettingSave();
  const pendingRef = useRef<{ value: T } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftVersionRef = useRef(0);
  const commitRef = useRef(commit);
  const validateRef = useRef(validate);
  commitRef.current = commit;
  validateRef.current = validate;

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const commitPending = useCallback(async (): Promise<boolean> => {
    cancelTimer();
    const entry = pendingRef.current;
    if (!entry) return true;

    const problem = validateRef.current(entry.value);
    if (problem) {
      saver.fail(problem);
      return false;
    }

    const version = draftVersionRef.current;
    const ok = await saver.save(async () => {
      await commitRef.current(entry.value);
    });
    if (ok && version === draftVersionRef.current) {
      pendingRef.current = null;
    }
    return ok;
  }, [cancelTimer, saver]);

  const commitPendingRef = useRef(commitPending);
  commitPendingRef.current = commitPending;

  const schedule = useCallback(
    (value: T) => {
      draftVersionRef.current += 1;
      pendingRef.current = { value };
      saver.markEditing();
      cancelTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void commitPendingRef.current();
      }, debounceMs);
    },
    [cancelTimer, debounceMs, saver],
  );

  const commitNow = useCallback(
    (value: T): Promise<boolean> => {
      draftVersionRef.current += 1;
      pendingRef.current = { value };
      return commitPending();
    },
    [commitPending],
  );

  const flush = useCallback(async () => {
    const ok = await commitPending();
    if (!ok) return false;
    return saver.flush();
  }, [commitPending, saver]);

  const retry = useCallback(() => {
    if (pendingRef.current) return commitPending();
    return saver.retry();
  }, [commitPending, saver]);

  const discard = useCallback(() => {
    cancelTimer();
    draftVersionRef.current += 1;
    pendingRef.current = null;
    saver.discard();
  }, [cancelTimer, saver]);

  useEffect(() => cancelTimer, [cancelTimer]);
  useSettingsSaveRegistration(flush);

  return {
    state: saver.state,
    error: saver.error,
    schedule,
    commit: commitNow,
    flush,
    retry,
    discard,
  };
}
