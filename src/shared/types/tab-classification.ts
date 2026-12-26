import type { TabGroupColor } from './browser';

export type TabClassificationFailureReason =
  | 'configuration'
  | 'timeout'
  | 'cancelled'
  | 'http'
  | 'network'
  | 'invalid_response';

export interface TabClassificationTab {
  id: number;
  title: string;
  hostname: string;
}

export interface TabClassificationGroup {
  category: string;
  color: TabGroupColor;
  tabIds: number[];
  tabs: TabClassificationTab[];
}

export interface TabClassificationUnclassified extends TabClassificationTab {
  reason: 'low-confidence';
}

export interface TabClassificationFailed {
  id: number;
  title?: string;
  hostname?: string;
  reason: TabClassificationFailureReason;
}

export interface TabClassificationSkipped {
  pinned: number;
  grouped: number;
  /** 显式 tabIds 中不存在的 ID 数量（仅在存在时出现）。 */
  missing?: number;
}

export interface TabClassificationPlan {
  windowId: number;
  categories: string[];
  groups: TabClassificationGroup[];
  unclassified: TabClassificationUnclassified[];
  failed: TabClassificationFailed[];
  skipped: TabClassificationSkipped;
  sentFields: ['hostname', 'title'];
}
