import type { ComponentType } from 'react';
import {
  CircleDot,
  Contrast,
  Cpu,
  Database,
  GitBranch,
  Layers,
  Mic,
  Shield,
  SlidersHorizontal,
  Tags,
} from 'lucide-react';

/** 设置分类键：与中栏内容、保存策略一一对应。 */
export type SettingsTabKey =
  | 'appearance'
  | 'floatingButton'
  | 'provider'
  | 'asr'
  | 'jev'
  | 'tabClassification'
  | 'skills'
  | 'agent'
  | 'expert'
  | 'data';

type CategoryIcon = ComponentType<{
  className?: string;
  strokeWidth?: number;
  'aria-hidden'?: boolean;
}>;

export interface SettingsCategoryGroup {
  groupKey: string;
  /** 分组生效范围说明的 i18n key（#577） */
  scopeKey: string;
  items: ReadonlyArray<{ key: SettingsTabKey; Icon: CategoryIcon }>;
}

/**
 * 四组十项设置分类（#430 确认结论 + #543 标签页分类）。
 * 左栏按组展示，组内当前项高亮；分类只决定中栏内容，不承载业务配置本身。
 */
export const SETTINGS_CATEGORY_GROUPS: ReadonlyArray<SettingsCategoryGroup> = [
  {
    groupKey: 'settings.groups.interface',
    scopeKey: 'settings.groups.interface.scope',
    items: [
      { key: 'appearance', Icon: Contrast },
      { key: 'floatingButton', Icon: CircleDot },
    ],
  },
  {
    groupKey: 'settings.groups.models',
    scopeKey: 'settings.groups.models.scope',
    items: [
      { key: 'provider', Icon: Cpu },
      { key: 'asr', Icon: Mic },
      { key: 'jev', Icon: GitBranch },
      { key: 'tabClassification', Icon: Tags },
      { key: 'skills', Icon: Layers },
    ],
  },
  {
    groupKey: 'settings.groups.agentSecurity',
    scopeKey: 'settings.groups.agentSecurity.scope',
    items: [
      { key: 'agent', Icon: SlidersHorizontal },
      { key: 'expert', Icon: Shield },
    ],
  },
  {
    groupKey: 'settings.groups.dataPrivacy',
    scopeKey: 'settings.groups.dataPrivacy.scope',
    items: [{ key: 'data', Icon: Database }],
  },
];

/** 按分类键找到其所属分组（用于展示分组生效范围说明）。 */
export function getSettingsGroupForTab(tab: SettingsTabKey): SettingsCategoryGroup | undefined {
  return SETTINGS_CATEGORY_GROUPS.find((group) => group.items.some((item) => item.key === tab));
}

/** 打开设置时的默认分类（与原型一致）。 */
export const DEFAULT_SETTINGS_TAB: SettingsTabKey = 'appearance';
