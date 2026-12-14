import { MessageInput } from './MessageInput';
import type { MessageInputProps } from './MessageInput';
import { useConversationDraft } from '../hooks/useConversationDraft';

type Props = Omit<MessageInputProps, 'draft' | 'onDraftChange' | 'draftScope'> & {
  /** 草稿归属的会话；null 表示尚未创建会话（草稿只保留在内存） */
  conversationId: string | null;
};

/**
 * 绑定会话级草稿的输入框。
 *
 * 草稿按会话隔离：切换会话恢复对应文本，发送后只清除该会话的草稿；
 * 草稿本身永远不会进入消息历史或模型请求。
 */
export function ConversationMessageInput({ conversationId, ...inputProps }: Props) {
  const { draft, setDraft } = useConversationDraft(conversationId);
  return (
    <MessageInput
      {...inputProps}
      draft={draft}
      onDraftChange={setDraft}
      draftScope={conversationId}
    />
  );
}
