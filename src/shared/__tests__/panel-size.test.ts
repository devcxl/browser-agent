import { describe, it, expect } from 'vitest';
import {
  PANEL_DEFAULT_HEIGHT,
  PANEL_DEFAULT_SIZE,
  PANEL_DEFAULT_WIDTH,
  PANEL_MIN_HEIGHT,
  PANEL_MIN_WIDTH,
  clampResizedPanelSize,
  normalizePanelSize,
  resolvePanelSize,
} from '../panel-size';

describe('panel-size', () => {
  it('默认尺寸为 380×640', () => {
    expect(PANEL_DEFAULT_SIZE).toEqual({ width: 380, height: 640 });
    expect(PANEL_DEFAULT_WIDTH).toBe(380);
    expect(PANEL_DEFAULT_HEIGHT).toBe(640);
  });

  it('normalizePanelSize 限制宽 340–560、高不低于 420，并取整', () => {
    expect(normalizePanelSize({ width: 100, height: 100 })).toEqual({ width: 340, height: 420 });
    expect(normalizePanelSize({ width: 999, height: 900.6 })).toEqual({ width: 560, height: 901 });
    expect(normalizePanelSize({ width: 400.4, height: 500.6 })).toEqual({ width: 400, height: 501 });
  });

  it('normalizePanelSize 拒绝非法输入', () => {
    expect(normalizePanelSize(undefined)).toBeUndefined();
    expect(normalizePanelSize(null)).toBeUndefined();
    expect(normalizePanelSize('bad')).toBeUndefined();
    expect(normalizePanelSize({ width: Number.NaN, height: 500 })).toBeUndefined();
    expect(normalizePanelSize({ width: 400, height: Number.POSITIVE_INFINITY })).toBeUndefined();
  });

  it('resolvePanelSize 按视口减去两侧 12px 边距收敛；视口上限优先', () => {
    expect(resolvePanelSize(undefined, 1024, 768)).toEqual({ width: 380, height: 640 });
    expect(resolvePanelSize({ width: 560, height: 900 }, 500, 700)).toEqual({
      width: 476,
      height: 676,
    });
    // 窄视口可用宽度小于 340 时仍按视口收敛，不溢出
    expect(resolvePanelSize({ width: 560, height: 800 }, 360, 480)).toEqual({
      width: 336,
      height: 456,
    });
  });

  it('clampResizedPanelSize 在动态上限内遵守最小尺寸；视口不足时上限优先', () => {
    expect(clampResizedPanelSize({ width: 1000, height: 1000 }, 500, 600)).toEqual({
      width: 500,
      height: 600,
    });
    expect(clampResizedPanelSize({ width: 100, height: 100 }, 500, 600)).toEqual({
      width: PANEL_MIN_WIDTH,
      height: PANEL_MIN_HEIGHT,
    });
    expect(clampResizedPanelSize({ width: 500, height: 500 }, 300, 200)).toEqual({
      width: 300,
      height: 200,
    });
    expect(
      clampResizedPanelSize({ width: Number.NaN, height: Number.NaN }, 1000, 500),
    ).toEqual({ width: PANEL_MIN_WIDTH, height: PANEL_MIN_HEIGHT });
  });
});
