import type { CodePreview } from '@/shared/types/ui';
import type { RiskLevel } from '@/shared/types/tool';

/** 站点 ask 时随审批请求一起展示的站点信息。 */
export interface ToolApprovalSite {
  /** 策略键（eTLD+1 或精确 origin）；无法解析目标站点时为 null */
  key: string | null;
  host?: string;
  axis: 'read' | 'act';
  /** 敏感站点不提供「始终允许」 */
  sensitive?: boolean;
}

/** toolApproval 回调请求参数 */
export interface ToolApprovalRequest {
  toolName: string;
  params: Record<string, unknown>;
  reason: string;
  riskLevel: RiskLevel;
  affectedObjects?: Array<{
    type: string;
    id?: string;
    title?: string;
    url?: string;
    reason?: string;
  }>;
  /** 站点策略为 ask 时携带；存在时必须由用户给出站点级决定 */
  site?: ToolApprovalSite;
  /**
   * 多目标工具的全部目标站点；ask 合并为一次确认时展示，决定同时作用于所有站点。
   * 与单站点字段互斥：存在 `sites` 时不再提供 `site` / `siteKey`（不把多站点伪装成单站点票据）。
   */
  sites?: ToolApprovalSite[];
  /**
   * siteScoped 工具的目标站点键；即使站点策略为 allow 也会携带，
   * 用于高风险动作的审批票据绑定（后台校验目标站点一致）。
   */
  siteKey?: string;
  /** 页面可疑内容导致本次变更必须确认 */
  suspiciousContent?: boolean;
  /** code_run 的代码预览与可调用工具清单 */
  codePreview?: CodePreview;
}

/**
 * 用户决定：
 * - approve/deny：常规风险确认；
 * - allow-once：本次允许（站点 ask，不持久化）；
 * - allow-always：本站点始终允许（写入对应轴 allow）；
 * - block：阻止并记住（写入对应轴 block）。
 */
export type ToolApprovalResponse = 'approve' | 'deny' | 'allow-once' | 'allow-always' | 'block';

/** toolApproval 用户确认回调签名 */
export type OnRequestApproval = (request: ToolApprovalRequest) => Promise<ToolApprovalResponse>;
