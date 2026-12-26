import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TAB_CLASSIFICATION_SETTINGS,
  TAB_CLASSIFICATION_COLORS,
  defaultTabClassificationSettings,
  normalizeTabClassificationSettings,
  validateTabClassificationCategories,
} from '../tab-classification-settings';

describe('默认候选类别', () => {
  it('默认 8 类及对应颜色', () => {
    expect(DEFAULT_TAB_CLASSIFICATION_SETTINGS.candidateCategories).toEqual([
      { name: '工作', color: 'blue' },
      { name: '学习', color: 'cyan' },
      { name: '开发', color: 'purple' },
      { name: '购物', color: 'orange' },
      { name: '娱乐', color: 'pink' },
      { name: '社交', color: 'green' },
      { name: '新闻', color: 'yellow' },
      { name: '其他', color: 'grey' },
    ]);
  });

  it('默认配置返回独立副本', () => {
    const a = defaultTabClassificationSettings();
    a.candidateCategories[0]!.name = '被修改';
    expect(defaultTabClassificationSettings().candidateCategories[0]!.name).toBe('工作');
  });
});

describe('validateTabClassificationCategories', () => {
  const valid = [{ name: '工作', color: 'blue' as const }];

  it('合法类别返回 null', () => {
    expect(validateTabClassificationCategories(valid)).toBeNull();
  });

  it('至少 1 个类别', () => {
    expect(validateTabClassificationCategories([])).toEqual({ code: 'empty' });
  });

  it('最多 30 个类别', () => {
    const list = Array.from({ length: 31 }, (_, index) => ({
      name: `类别${index}`,
      color: 'blue' as const,
    }));
    expect(validateTabClassificationCategories(list)).toEqual({ code: 'too-many' });
  });

  it('名称 trim 后非空', () => {
    expect(validateTabClassificationCategories([{ name: '   ', color: 'blue' }])).toEqual({
      code: 'empty-name',
      index: 0,
    });
  });

  it('名称不超过 20 字符（按 trim 后长度）', () => {
    const twenty = '一'.repeat(20);
    expect(validateTabClassificationCategories([{ name: twenty, color: 'blue' }])).toBeNull();
    expect(validateTabClassificationCategories([{ name: `${twenty}二`, color: 'blue' }])).toEqual({
      code: 'name-too-long',
      index: 0,
    });
  });

  it('名称 trim 后不重复', () => {
    expect(
      validateTabClassificationCategories([
        { name: '工作', color: 'blue' },
        { name: ' 工作 ', color: 'red' },
      ]),
    ).toEqual({ code: 'duplicate-name', index: 1 });
  });

  it('颜色必须是标签组颜色枚举', () => {
    expect(
      validateTabClassificationCategories([{ name: '工作', color: 'magenta' as never }]),
    ).toEqual({ code: 'invalid-color', index: 0 });
  });
});

describe('normalizeTabClassificationSettings', () => {
  it('缺失或非法结构回退默认 8 类', () => {
    expect(normalizeTabClassificationSettings(undefined)).toEqual(
      DEFAULT_TAB_CLASSIFICATION_SETTINGS,
    );
    expect(normalizeTabClassificationSettings(null)).toEqual(DEFAULT_TAB_CLASSIFICATION_SETTINGS);
    expect(normalizeTabClassificationSettings('bad')).toEqual(DEFAULT_TAB_CLASSIFICATION_SETTINGS);
    expect(normalizeTabClassificationSettings({ candidateCategories: 'bad' })).toEqual(
      DEFAULT_TAB_CLASSIFICATION_SETTINGS,
    );
    expect(normalizeTabClassificationSettings({ candidateCategories: [] })).toEqual(
      DEFAULT_TAB_CLASSIFICATION_SETTINGS,
    );
  });

  it('保留合法类别并 trim、去重、过滤非法项', () => {
    expect(
      normalizeTabClassificationSettings({
        candidateCategories: [
          { name: ' 工作 ', color: 'blue' },
          { name: '工作', color: 'red' },
          { name: '', color: 'red' },
          { name: '学习', color: 'not-a-color' },
          { name: '开发', color: 'purple' },
        ],
      }),
    ).toEqual({
      candidateCategories: [
        { name: '工作', color: 'blue' },
        { name: '开发', color: 'purple' },
      ],
    });
  });

  it('最多保留 30 个类别', () => {
    const raw = Array.from({ length: 35 }, (_, index) => ({
      name: `类别${index}`,
      color: TAB_CLASSIFICATION_COLORS[index % TAB_CLASSIFICATION_COLORS.length],
    }));
    expect(
      normalizeTabClassificationSettings({ candidateCategories: raw }).candidateCategories,
    ).toHaveLength(30);
  });
});
