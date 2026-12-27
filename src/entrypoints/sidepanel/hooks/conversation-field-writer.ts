/**
 * 按会话串行、去抖写入单个字段。
 *
 * - 去抖：连续输入/滚动只落最后一次值；
 * - 串行：上一条写入完成前不发下一条，避免慢写入晚到后覆盖新值；
 * - 换会话 flush：旧会话的最后输入不会因为切换会话或卸载而丢失。
 *
 * 只负责调度；读取旧值、丢弃过期载入结果由调用方（会话草稿/阅读位置 hook）处理。
 */
import { logger } from '@/shared/logger';
export type ConversationFieldWrite<T> = (
  conversationId: string,
  value: T,
) => Promise<unknown> | void;

/** 当前存活的字段写入器：视图切换/往返前统一 flush，避免最后输入留在去抖定时器里 */
const activeWriters = new Set<{ flush: () => Promise<void> }>();

/** 把所有会话草稿/阅读位置的待写入值落盘，供视图交接前等待完成 */
export async function flushConversationFields(): Promise<void> {
  await Promise.allSettled([...activeWriters].map((writer) => writer.flush()));
}

export class ConversationFieldWriter<T> {
  private pending: { conversationId: string; value: T } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly write: ConversationFieldWrite<T>,
    private readonly delayMs: number,
  ) {
    activeWriters.add(this);
  }

  schedule(conversationId: string, value: T): void {
    // 换会话：先把上一会话的待写入值落盘，避免被新会话的输入覆盖
    if (this.pending && this.pending.conversationId !== conversationId) this.flush();
    this.pending = { conversationId, value };
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const pending = this.pending;
    this.pending = null;
    if (!pending) return this.chain;

    this.chain = this.chain
      .then(async () => {
        await this.write(pending.conversationId, pending.value);
      })
      .catch((error) => {
        // 保存失败只告警，本次值不重试；用户下一次输入（或下次切换会话 flush）会再写入最新值
        logger.warn('[ChatState] 保存会话草稿/阅读位置失败', error);
      });
    return this.chain;
  }

  /** 卸载时调用：把最后输入落盘，不丢草稿 */
  dispose(): void {
    this.flush();
    activeWriters.delete(this);
  }
}

/**
 * 页面被隐藏或即将离开时 flush。
 *
 * 跨站导航时 React 卸载回调不保证执行，只靠 `dispose()` 可能丢掉最后几个字符；
 * `pagehide` 与 `visibilitychange` 覆盖刷新、前进后退和切换标签。返回解绑函数。
 */
export function flushOnPageHide(writer: { flush: () => void }): () => void {
  const flush = () => writer.flush();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
