import type { PageTargetStatus } from '@/shared/types/page-target';

export type InvalidPageTargetStatus = Exclude<PageTargetStatus, 'valid'>;

/** 页面目标失效原因（模型/审批可读，UI 另有本地化文案）。 */
export function describePageTargetIssue(status: InvalidPageTargetStatus): string {
  switch (status) {
    case 'missing':
      return '目标标签已关闭';
    case 'moved':
      return '目标已移到其他窗口';
    case 'restricted':
      return '目标页面不可操作';
  }
}
