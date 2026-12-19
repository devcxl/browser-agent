import { describe, it, expect } from 'vitest';
import { isClick, resolveSide, clampTop, resolveDragSide } from '../drag';

describe('isClick', () => {
  it('当移动距离小于默认阈值(5px)时，返回 true', () => {
    expect(isClick(0)).toBe(true);
    expect(isClick(1)).toBe(true);
    expect(isClick(4)).toBe(true);
  });

  it('当移动距离等于默认阈值时，返回 false', () => {
    expect(isClick(5)).toBe(false);
  });

  it('当移动距离大于默认阈值时，返回 false', () => {
    expect(isClick(6)).toBe(false);
    expect(isClick(100)).toBe(false);
  });

  it('可接受自定义阈值', () => {
    expect(isClick(9, 10)).toBe(true);
    expect(isClick(10, 10)).toBe(false);
    expect(isClick(11, 10)).toBe(false);
  });

  it('阈值默认为 5', () => {
    expect(isClick(4)).toBe(true);
    expect(isClick(5)).toBe(false);
  });

  it('负值移动距离也正确判定', () => {
    expect(isClick(-1)).toBe(true);
    // Math.abs(-6) = 6 > 5
    expect(isClick(-6)).toBe(false);
  });
});

describe('resolveSide', () => {
  it('当 clientX 小于视口宽度一半时，返回 "left"', () => {
    expect(resolveSide(100, 500)).toBe('left');
    expect(resolveSide(0, 500)).toBe('left');
    expect(resolveSide(249, 500)).toBe('left');
  });

  it('当 clientX 等于或大于视口宽度一半时，返回 "right"', () => {
    expect(resolveSide(250, 500)).toBe('right');
    expect(resolveSide(400, 500)).toBe('right');
    expect(resolveSide(500, 500)).toBe('right');
  });

  it('边界值：中点判定', () => {
    expect(resolveSide(250, 500)).toBe('right');
    expect(resolveSide(249, 500)).toBe('left');
  });

  it('奇数值视口宽度时也能正确判定', () => {
    // vw = 375, 中点 = 187.5, clientX < 187.5 → left
    expect(resolveSide(187, 375)).toBe('left');
    expect(resolveSide(188, 375)).toBe('right');
  });
});

describe('clampTop', () => {
  it('当 pointerY 在有效范围内，返回原始值', () => {
    const result = clampTop(200, 48, 800);
    // vh - buttonSize - 12 = 800 - 48 - 12 = 740
    expect(result).toBe(200);
  });

  it('当 pointerY 小于下界(12px)时，clamp 到 12', () => {
    expect(clampTop(0, 48, 800)).toBe(12);
    expect(clampTop(-10, 48, 800)).toBe(12);
    expect(clampTop(11, 48, 800)).toBe(12);
  });

  it('当 pointerY 大于上界时，clamp 到 vh - buttonSize - 12', () => {
    // vh=800, buttonSize=48 → 800-48-12=740
    expect(clampTop(800, 48, 800)).toBe(740);
    expect(clampTop(1000, 48, 800)).toBe(740);
    expect(clampTop(741, 48, 800)).toBe(740);
  });

  it('上边界刚好等于 pointerY 时，返回 pointerY', () => {
    expect(clampTop(740, 48, 800)).toBe(740);
  });

  it('下边界刚好等于 pointerY 时，返回 pointerY', () => {
    expect(clampTop(12, 48, 800)).toBe(12);
  });

  it('不同 buttonSize 和 vh 的边界计算', () => {
    // vh=600, buttonSize=32 → 600-32-12=556
    expect(clampTop(0, 32, 600)).toBe(12);
    expect(clampTop(600, 32, 600)).toBe(556);
    expect(clampTop(300, 32, 600)).toBe(300);
  });
});

describe('resolveDragSide', () => {
  it('远离中线时正常换边', () => {
    expect(resolveDragSide(100, 1000, 'right')).toBe('left');
    expect(resolveDragSide(900, 1000, 'left')).toBe('right');
  });

  it('中线附近保留原侧（±16px 迟滞带）', () => {
    // 当前在左：center=515 尚未超过 500+16，保持左侧
    expect(resolveDragSide(515, 1000, 'left')).toBe('left');
    expect(resolveDragSide(516, 1000, 'left')).toBe('left');
    expect(resolveDragSide(517, 1000, 'left')).toBe('right');
    // 当前在右：center=485 尚未低于 500-16，保持右侧
    expect(resolveDragSide(485, 1000, 'right')).toBe('right');
    expect(resolveDragSide(484, 1000, 'right')).toBe('right');
    expect(resolveDragSide(483, 1000, 'right')).toBe('left');
  });

  it('支持自定义迟滞带宽度', () => {
    expect(resolveDragSide(510, 1000, 'left', 5)).toBe('right');
    expect(resolveDragSide(510, 1000, 'left', 20)).toBe('left');
  });
});
