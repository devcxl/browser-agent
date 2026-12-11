import { useCallback, useEffect, useState } from 'react';
import type { UserPreferences } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';

/**
 * 读取并订阅「只读模式」偏好。
 * 设置页或输入框写入后通过 ConfigStore.onChange 实时同步；
 * 具体运行在 useAgent.run 里按 run 起点快照读取，不受运行中切换影响。
 */
export function useReadOnlyMode(): [boolean, (next: boolean) => Promise<void>] {
  const [readOnlyMode, setReadOnlyModeState] = useState(false);

  useEffect(() => {
    const store = ConfigStore.getInstance();
    let active = true;

    store
      .get<UserPreferences>('preferences')
      .then((prefs) => {
        if (active) setReadOnlyModeState(prefs.readOnlyMode === true);
      })
      .catch((error) => {
        console.warn('[useReadOnlyMode] 读取只读模式失败，使用默认值', error);
      });

    const unsubscribe = store.onChange((changes) => {
      if (changes.preferences) {
        setReadOnlyModeState(changes.preferences.readOnlyMode === true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const setReadOnlyMode = useCallback(async (next: boolean) => {
    setReadOnlyModeState(next);
    const store = ConfigStore.getInstance();
    const preferences = await store.get<UserPreferences>('preferences');
    await store.set('preferences', { ...preferences, readOnlyMode: next });
  }, []);

  return [readOnlyMode, setReadOnlyMode];
}
