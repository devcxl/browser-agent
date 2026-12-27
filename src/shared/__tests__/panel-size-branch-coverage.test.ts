import { describe, it, expect } from 'vitest';
import { resolvePanelSize } from '../panel-size';

describe('panel-size 分支补齐', () => {
  it('视口宽高缺失或非法时不做视口收敛', () => {
    const size = { width: 560, height: 900 };
    expect(resolvePanelSize(size)).toEqual({ width: 560, height: 900 });
    expect(resolvePanelSize(size, Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      width: 560,
      height: 900,
    });
    expect(resolvePanelSize(size, 0, 0)).toEqual({ width: 560, height: 900 });
    expect(resolvePanelSize(size, -10, -20)).toEqual({ width: 560, height: 900 });
  });
});
