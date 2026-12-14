import { describe, it, expect } from 'vitest';
import { describePageTargetIssue } from '../page-target-guard';

describe('describePageTargetIssue', () => {
  it('为目标关闭、移窗与受限提供可解释原因', () => {
    expect(describePageTargetIssue('missing')).toBe('目标标签已关闭');
    expect(describePageTargetIssue('moved')).toBe('目标已移到其他窗口');
    expect(describePageTargetIssue('restricted')).toBe('目标页面不可操作');
  });
});
