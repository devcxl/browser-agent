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
 * 设置页手动保存的状态机：
 * - idle：没有待处理写入（初始 / 已放弃）
 * - saving：正在写入
 * - saved：最近一次手动保存成功
 * - error：最近一次保存失败，改动尚未生效
 *
 * 所有设置项只在用户点击「保存」后写入存储；离开分类前若仍有未保存草稿会停留。
 */
export type SettingsSaveState = 'idle' | 'saving' | 'saved' | 'error';

export function isEqualSettingValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => isEqualSettingValue(item, b[index]));
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(bRecord, key) &&
      isEqualSettingValue(aRecord[key], bRecord[key]),
  );
}

interface SettingsSaveRegistration {
  id: string;
  /** 离开分类 / 关闭面板前调用；返回是否已全部保存且无错误 */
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
  /** 离开分类 / 关闭面板前调用；存在未保存草稿或失败项则返回 false */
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

/** 把一段自定义的待保存/离开保护逻辑登记进当前设置面板 */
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
 * 失败时可重试；明确放弃仍在对应设置项上完成，避免头部一键丢弃用户正在编辑的内容。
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
        void registry.retryFailed();
      }}
      testId={testId}
    />
  );
}

export interface ManualSettingOptions<T> {
  /** 最近一次已持久化的值 */
  value: T;
  /** 仅在用户点击保存时执行 */
  commit: (value: T) => Promise<void> | void;
  /** 保存前归一化 */
  normalize?: (value: T) => T;
  /** 保存前校验；返回错误文案，null 表示通过 */
  validate?: (value: T) => string | null;
  /** 文本留空视为未改动（不清除已保存值） */
  ignoreEmpty?: boolean;
  equals?: (a: T, b: T) => boolean;
  /** 外部要求丢弃草稿并恢复已保存值时变化（如重新打开面板） */
  resetKey?: unknown;
}

export interface ManualSettingController<T> {
  /** 当前草稿 */
  value: T;
  dirty: boolean;
  state: SettingsSaveState;
  error: string | null;
  setValue: (next: T | ((previous: T) => T)) => void;
  save: () => Promise<boolean>;
  retry: () => Promise<boolean>;
  discard: () => void;
}

/**
 * 单个设置项的手动保存控制器：
 * 编辑只改本地草稿，不写存储；点击保存才校验并写入。
 * 保存失败保留草稿，可重试或放弃；未保存时通过注册表阻止离开分类。
 */
export function useManualSetting<T>(options: ManualSettingOptions<T>): ManualSettingController<T> {
  const { t } = useI18n();
  const registry = useContext(SettingsSaveContext);
  const id = useId();
  const { value, commit, normalize, validate, ignoreEmpty, equals, resetKey } = options;
  const normalizeRef = useRef(normalize);
  const commitRef = useRef(commit);
  const validateRef = useRef(validate);
  const ignoreEmptyRef = useRef(ignoreEmpty);
  const equalsRef = useRef(equals ?? isEqualSettingValue);
  normalizeRef.current = normalize;
  commitRef.current = commit;
  validateRef.current = validate;
  ignoreEmptyRef.current = ignoreEmpty;
  equalsRef.current = equals ?? isEqualSettingValue;

  const normalizeValue = useCallback(
    (raw: T) => (normalizeRef.current ? normalizeRef.current(raw) : raw),
    [],
  );

  const [base, setBase] = useState<T>(() => normalizeValue(value));
  const [draft, setDraft] = useState<T>(() => normalizeValue(value));
  const baseRef = useRef(base);
  const draftRef = useRef(draft);
  const valueRef = useRef(value);
  const [state, setState] = useState<SettingsSaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const stateRef = useRef(state);
  const errorRef = useRef(error);
  const inflightRef = useRef<Promise<boolean> | null>(null);
  stateRef.current = state;
  errorRef.current = error;
  valueRef.current = value;

  const applyValue = useCallback(
    (next: T) => {
      const normalized = normalizeValue(next);
      baseRef.current = normalized;
      draftRef.current = normalized;
      setBase(normalized);
      setDraft(normalized);
    },
    [normalizeValue],
  );

  // 外部持久化值变化时同步基准；正在编辑的草稿不被覆盖
  useEffect(() => {
    const incoming = normalizeValue(value);
    if (equalsRef.current(incoming, baseRef.current)) return;
    const wasDirty = !equalsRef.current(normalizeValue(draftRef.current), baseRef.current);
    baseRef.current = incoming;
    setBase(incoming);
    if (!wasDirty) {
      draftRef.current = incoming;
      setDraft(incoming);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // 重新打开设置时丢弃草稿，恢复已保存值
  useEffect(() => {
    if (resetKey === undefined) return;
    applyValue(valueRef.current);
    setState('idle');
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const normalizedDraft = normalizeValue(draft);
  const normalizedBase = normalizeValue(base);
  const emptyAsUnchanged =
    Boolean(ignoreEmptyRef.current) &&
    typeof normalizedDraft === 'string' &&
    normalizedDraft === '' &&
    typeof normalizedBase === 'string' &&
    normalizedBase !== '';
  const dirty = !emptyAsUnchanged && !equalsRef.current(normalizedDraft, normalizedBase);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const setValue = useCallback((next: T | ((previous: T) => T)) => {
    const resolved =
      typeof next === 'function' ? (next as (previous: T) => T)(draftRef.current) : next;
    draftRef.current = resolved;
    setDraft(resolved);
    setState((previous) => (previous === 'error' ? previous : 'idle'));
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (inflightRef.current) return inflightRef.current;
    const next = normalizeValue(draftRef.current);
    const currentBase = baseRef.current;
    if (
      ignoreEmptyRef.current &&
      typeof next === 'string' &&
      next === '' &&
      typeof currentBase === 'string' &&
      currentBase !== ''
    ) {
      draftRef.current = currentBase;
      setDraft(currentBase);
      return true;
    }
    const problem = validateRef.current?.(next) ?? null;
    if (problem) {
      setState('error');
      setError(problem);
      return false;
    }
    setState('saving');
    setError(null);
    const run = (async () => {
      try {
        await commitRef.current(next);
        baseRef.current = next;
        draftRef.current = next;
        setBase(next);
        setDraft(next);
        setState('saved');
        setError(null);
        return true;
      } catch {
        setState('error');
        setError(t('settings.save.failed'));
        return false;
      } finally {
        inflightRef.current = null;
      }
    })();
    inflightRef.current = run;
    return run;
  }, [normalizeValue, t]);

  const retry = useCallback(() => save(), [save]);

  const discard = useCallback(() => {
    const current = baseRef.current;
    draftRef.current = current;
    setDraft(current);
    setState('idle');
    setError(null);
  }, []);

  useEffect(() => {
    if (!registry) return;
    return registry.register({
      id,
      flush: async () => {
        if (inflightRef.current) await inflightRef.current;
        return !dirtyRef.current && stateRef.current !== 'error';
      },
      getState: () => stateRef.current,
      getError: () => errorRef.current,
      retry,
    });
  }, [registry, id, retry]);

  useEffect(() => {
    registry?.notify();
  }, [registry, state, error, dirty]);

  return useMemo(
    () => ({ value: draft, dirty, state, error, setValue, save, retry, discard }),
    [draft, dirty, state, error, setValue, save, retry, discard],
  );
}

export interface SettingsItemSaveActionsProps {
  controller: Pick<
    ManualSettingController<unknown>,
    'dirty' | 'state' | 'error' | 'save' | 'retry' | 'discard'
  >;
  testId: string;
  className?: string;
}

/** 设置项的手动保存按钮与状态提示（未保存 / 保存中 / 已保存 / 失败重试与放弃）。 */
export function SettingsItemSaveActions({
  controller,
  testId,
  className,
}: SettingsItemSaveActionsProps) {
  const { t } = useI18n();
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      {controller.dirty && controller.state === 'idle' && (
        <span data-testid={`${testId}-unsaved`} className="text-xs text-mute">
          {t('settings.save.unsaved')}
        </span>
      )}
      <button
        type="button"
        data-testid={`${testId}-save`}
        onClick={() => void controller.save()}
        disabled={!controller.dirty || controller.state === 'saving'}
        className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-on-primary hover:bg-primary-active disabled:cursor-not-allowed disabled:bg-hairline-soft disabled:text-mute"
      >
        {controller.state === 'saving' ? t('settings.save.saving') : t('common.save')}
      </button>
      <SettingsSaveStatus
        state={controller.state}
        error={controller.error}
        onRetry={() => void controller.retry()}
        onDiscard={() => controller.discard()}
        testId={`${testId}-status`}
      />
    </div>
  );
}
