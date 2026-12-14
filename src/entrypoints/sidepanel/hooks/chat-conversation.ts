import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';

let manager: ConversationManager | null = null;

/**
 * 会话级聊天状态（草稿/阅读位置）共用的会话管理器。
 *
 * 惰性创建，避免 import 时就打开数据库；两个 hook 复用同一实例。
 */
export function getChatConversationManager(): ConversationManager {
  if (!manager) manager = new ConversationManager(Database.getInstance());
  return manager;
}
