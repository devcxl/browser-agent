import type { SensitivityLevel } from './tool';

/** 外发预览的数据类别；只描述类别，不包含字段名或值。 */
export type EgressCategory =
  | 'page-content'
  | 'page-selection'
  | 'page-metadata'
  | 'tabs'
  | 'history'
  | 'bookmarks'
  | 'cookies'
  | 'downloads'
  | 'clipboard'
  | 'storage'
  | 'webmcp'
  | 'other';

export interface EgressPreviewItem {
  category: EgressCategory;
  toolName: string;
  sourceUrl?: string;
  sensitivity: SensitivityLevel;
  /** 结果文本长度（字符数），用于提示发送量；不包含内容本身 */
  charCount?: number;
  /** 被剥离的 critical 字段数量；不包含字段名或值 */
  criticalStripped?: number;
}

export interface EgressPreview {
  providerId: string;
  providerName: string;
  isLocal: boolean;
  purpose: 'chat' | 'summary' | 'tool';
  items: EgressPreviewItem[];
  /** sensitivity 为 sensitive/critical 的条目数 */
  totalSensitive: number;
  totalCriticalStripped: number;
}
