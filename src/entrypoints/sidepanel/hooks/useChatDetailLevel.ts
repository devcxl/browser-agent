import { useEffect, useState } from 'react';
import type { ChatDetailLevel, UserPreferences } from '@/shared/types';
import { DEFAULT_CHAT_DETAIL_LEVEL } from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import { logger } from '@/shared/logger';

/**
 * 读取并订阅「对话显示详细度」偏好。
 * 设置页写入后通过 ConfigStore.onChange 实时更新，无需重开会话。
 */
export function useChatDetailLevel(): ChatDetailLevel {
  const [detailLevel, setDetailLevel] = useState<ChatDetailLevel>(DEFAULT_CHAT_DETAIL_LEVEL);

  useEffect(() => {
    const store = ConfigStore.getInstance();
    let active = true;

    store
      .get<UserPreferences>('preferences')
      .then((prefs) => {
        if (active) {
          setDetailLevel(prefs.chatDetailLevel ?? DEFAULT_CHAT_DETAIL_LEVEL);
        }
      })
      .catch((error) => {
        logger.warn('[useChatDetailLevel] 读取显示详细度失败，使用默认值', error);
      });

    const unsubscribe = store.onChange((changes) => {
      const next = changes.preferences?.chatDetailLevel;
      if (next) {
        setDetailLevel(next);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return detailLevel;
}
