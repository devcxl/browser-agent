import { useCallback, useEffect, useRef, useState } from 'react';
import type { UserPreferences } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { logger } from '@/shared/logger';

/**
 * 读取并订阅「只读模式」偏好。
 * 设置页或输入框写入后通过 ConfigStore.onChange 实时同步；
 * 具体运行在 useAgent.run 里按 run 起点快照读取，不受运行中切换影响。
 */
export function useReadOnlyMode(): [boolean, (next: boolean) => Promise<void>] {
  const [readOnlyMode, setReadOnlyModeState] = useState(false);
  const previousRef = useRef(false);

  useEffect(() => {
    const store = ConfigStore.getInstance();
    let active = true;

    store
      .get<UserPreferences>('preferences')
      .then((prefs) => {
        if (active) {
          const next = prefs.readOnlyMode === true;
          previousRef.current = next;
          setReadOnlyModeState(next);
        }
      })
      .catch((error) => {
        logger.warn('[useReadOnlyMode] 读取只读模式失败，使用默认值', error);
      });

    const unsubscribe = store.onChange((changes) => {
      if (changes.preferences) {
        const next = changes.preferences.readOnlyMode === true;
        previousRef.current = next;
        setReadOnlyModeState(next);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const setReadOnlyMode = useCallback(async (next: boolean) => {
    const previous = previousRef.current;
    previousRef.current = next;
    setReadOnlyModeState(next);
    const store = ConfigStore.getInstance();
    try {
      const preferences = await store.get<UserPreferences>('preferences');
      await store.set('preferences', { ...preferences, readOnlyMode: next });
    } catch (error) {
      // 写入失败时回退到调用前的有效值，避免界面显示一个并未生效的开关
      previousRef.current = previous;
      setReadOnlyModeState(previous);
      throw error;
    }
  }, []);

  return [readOnlyMode, setReadOnlyMode];
}
