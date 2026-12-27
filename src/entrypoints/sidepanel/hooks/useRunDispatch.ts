import { useCallback, useEffect, useRef, useState } from 'react';
import type { PageTargetBinding } from '@/shared/types/page-target';
import { logger } from '@/shared/logger';

interface Options {
  /** 运行前解析并核验目标；返回 null 表示按无目标纯聊天继续。 */
  resolvePageTarget: (conversationId: string) => Promise<PageTargetBinding | null>;
  /** 核验超时：按无目标继续，并让调用方给出可观察提示。 */
  onTargetTimeout?: (conversationId: string) => void;
  timeoutMs?: number;
}

type ResolutionOutcome =
  | { kind: 'target'; target: PageTargetBinding | null }
  | { kind: 'error'; error: unknown }
  | { kind: 'timeout' };

/**
 * 串行化「运行前目标核验 → 启动运行」。
 *
 * - locked 期间调用方应把新消息入队，而不是静默丢弃；
 * - 核验有超时，后台通道挂起时仍以无目标纯聊天继续；
 * - dispatching 覆盖整个运行生命周期，队列在它结束后再派发。
 */
export function useRunDispatch({ resolvePageTarget, onTargetTimeout, timeoutMs = 3000 }: Options) {
  const [preparing, setPreparing] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const lockedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    // StrictMode 会 mount → cleanup → mount；每次 effect setup 都必须恢复 true，
    // 否则第二次挂载后永远无法复位 dispatching。
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isDispatching = useCallback(() => lockedRef.current, []);

  const dispatch = useCallback(
    async (
      conversationId: string,
      run: (conversationId: string, target: PageTargetBinding | null) => Promise<void> | void,
    ): Promise<boolean> => {
      if (lockedRef.current) return false;
      lockedRef.current = true;
      setDispatching(true);
      setPreparing(true);

      let target: PageTargetBinding | null = null;
      const resolution: Promise<ResolutionOutcome> = resolvePageTarget(conversationId)
        .then((value) => ({ kind: 'target', target: value }) as const)
        .catch((error) => ({ kind: 'error', error }) as const);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<ResolutionOutcome>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs);
      });

      try {
        const outcome = await Promise.race([resolution, timeout]);
        if (outcome.kind === 'target') {
          target = outcome.target;
        } else if (outcome.kind === 'timeout') {
          onTargetTimeout?.(conversationId);
        } else {
          logger.warn('[RunDispatch] 运行前核验页面目标失败，按无目标继续', outcome.error);
        }
      } finally {
        if (timer) clearTimeout(timer);
        if (mountedRef.current) setPreparing(false);
      }

      try {
        await run(conversationId, target);
        return true;
      } catch (error) {
        logger.warn('[RunDispatch] 启动运行失败', error);
        return false;
      } finally {
        lockedRef.current = false;
        if (mountedRef.current) setDispatching(false);
      }
    },
    [onTargetTimeout, resolvePageTarget, timeoutMs],
  );

  return { preparing, dispatching, isDispatching, dispatch };
}
