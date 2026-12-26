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
  items: ReadonlyArray<{ key: SettingsTabKey; Icon: CategoryIcon }>;
}

/**
 * 四组十项设置分类（#430 确认结论 + #543 标签页分类）。
 * 左栏按组展示，组内当前项高亮；分类只决定中栏内容，不承载业务配置本身。
 */
export const SETTINGS_CATEGORY_GROUPS: ReadonlyArray<SettingsCategoryGroup> = [
  {
    groupKey: 'settings.groups.interface',
    items: [
      { key: 'appearance', Icon: Contrast },
      { key: 'floatingButton', Icon: CircleDot },
    ],
  },
  {
    groupKey: 'settings.groups.models',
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
    items: [
      { key: 'agent', Icon: SlidersHorizontal },
      { key: 'expert', Icon: Shield },
    ],
  },
  {
    groupKey: 'settings.groups.dataPrivacy',
    items: [{ key: 'data', Icon: Database }],
  },
];

/** 打开设置时的默认分类（与原型一致）。 */
export const DEFAULT_SETTINGS_TAB: SettingsTabKey = 'appearance';
