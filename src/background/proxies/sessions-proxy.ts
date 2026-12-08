import type { IBrowserAdapter } from '@/adapters/types';
import type { SessionFilter } from '@/shared/types';

/** 浏览器原生「最近关闭」能力：没有保存快照/手动删除 API，只提供查看与恢复。 */
export class SessionsProxy {
  constructor(private adapter: IBrowserAdapter) {}

  restore(params: { sessionId: string }) {
    return this.adapter.sessions.restore(params.sessionId);
  }

  list(params?: SessionFilter) {
    return this.adapter.sessions.getRecentlyClosed(params ?? { maxResults: 25 });
  }
}
