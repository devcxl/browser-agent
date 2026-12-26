import { TAB_GROUP_COLORS, type TabGroupColor } from './types/browser';
import type { TabClassificationCategory, TabClassificationSettings } from './types/storage';

/** 候选类别可选颜色（沿用浏览器标签组颜色枚举，按色板顺序）。 */
export const TAB_CLASSIFICATION_COLORS: readonly TabGroupColor[] = TAB_GROUP_COLORS;

export const TAB_CLASSIFICATION_NAME_MAX_LENGTH = 20;
export const TAB_CLASSIFICATION_MIN_CATEGORIES = 1;
export const TAB_CLASSIFICATION_MAX_CATEGORIES = 30;

/** 默认 8 类候选类别（见规格 F2）。 */
const DEFAULT_TAB_CLASSIFICATION_SETTINGS: TabClassificationSettings = {
  candidateCategories: [
    { name: '工作', color: 'blue' },
    { name: '学习', color: 'cyan' },
    { name: '开发', color: 'purple' },
    { name: '购物', color: 'orange' },
    { name: '娱乐', color: 'pink' },
    { name: '社交', color: 'green' },
    { name: '新闻', color: 'yellow' },
    { name: '其他', color: 'grey' },
  ],
};

/** 返回默认配置的独立副本，避免调用方修改共享常量。 */
export function defaultTabClassificationSettings(): TabClassificationSettings {
  return {
    candidateCategories: DEFAULT_TAB_CLASSIFICATION_SETTINGS.candidateCategories.map((item) => ({
      ...item,
    })),
  };
}

/** 候选类别校验错误码；文案由调用方按当前语言映射。 */
export type TabClassificationValidationError =
  | { code: 'empty' }
  | { code: 'too-many' }
  | { code: 'empty-name'; index: number }
  | { code: 'name-too-long'; index: number }
  | { code: 'duplicate-name'; index: number }
  | { code: 'invalid-color'; index: number };

function isTabGroupColor(value: unknown): value is TabGroupColor {
  return typeof value === 'string' && TAB_CLASSIFICATION_COLORS.includes(value as TabGroupColor);
}

type CategoryNameCheck =
  { ok: true; name: string } | { ok: false; code: 'empty-name' | 'name-too-long' };

function checkCategoryName(raw: string): CategoryNameCheck {
  const name = raw.trim();
  if (!name) return { ok: false, code: 'empty-name' };
  if (name.length > TAB_CLASSIFICATION_NAME_MAX_LENGTH) return { ok: false, code: 'name-too-long' };
  return { ok: true, name };
}

/**
 * 校验候选类别：1–30 个，名称 trim 后非空、≤20 字符、不重复，颜色合法。
 * 返回首个错误，全部合法返回 null。
 */
export function validateTabClassificationCategories(
  categories: readonly TabClassificationCategory[],
): TabClassificationValidationError | null {
  if (categories.length < TAB_CLASSIFICATION_MIN_CATEGORIES) return { code: 'empty' };
  if (categories.length > TAB_CLASSIFICATION_MAX_CATEGORIES) return { code: 'too-many' };

  const seen = new Set<string>();
  for (let index = 0; index < categories.length; index++) {
    const category = categories[index]!;
    const checked = checkCategoryName(category.name);
    if (!checked.ok) return { code: checked.code, index };
    if (seen.has(checked.name)) return { code: 'duplicate-name', index };
    seen.add(checked.name);
    if (!isTabGroupColor(category.color)) return { code: 'invalid-color', index };
  }
  return null;
}

/**
 * 读取/写入共用的归一化：
 * 保留合法类别（trim 名称、去重、最多 30 个）；全部非法或缺失时回退默认 8 类。
 */
export function normalizeTabClassificationSettings(value: unknown): TabClassificationSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return defaultTabClassificationSettings();
  }
  const rawCategories = (value as { candidateCategories?: unknown }).candidateCategories;
  if (!Array.isArray(rawCategories)) return defaultTabClassificationSettings();

  const categories: TabClassificationCategory[] = [];
  const seen = new Set<string>();
  for (const entry of rawCategories) {
    if (categories.length >= TAB_CLASSIFICATION_MAX_CATEGORIES) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { name, color } = entry as { name?: unknown; color?: unknown };
    if (typeof name !== 'string') continue;
    const checked = checkCategoryName(name);
    if (!checked.ok) continue;
    if (!isTabGroupColor(color)) continue;
    if (seen.has(checked.name)) continue;
    seen.add(checked.name);
    categories.push({ name: checked.name, color });
  }

  if (categories.length === 0) return defaultTabClassificationSettings();
  return { candidateCategories: categories };
}
