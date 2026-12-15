import type { SensitiveDataGrants } from '../policy';
import type { RiskLevel, SensitivityLevel } from './tool';
import type { ToolResult } from './tool';
import type { SiteContext } from '../site';
import type { AgentPlan } from './plan';
import type { SitePolicy, SitePolicyVerdict } from './site-policy';

// ==================== Guardrail Context ====================

export interface GuardrailContext {
  /** 当前 Provider ID；数据授权按它查找 */
  providerId: string;
  /** 当前 Provider 端点是否为本机/私网 */
  isLocal: boolean;
  /** Expert Mode 是否开启 */
  expertModeEnabled: boolean;
  /** Expert Mode 子开关状态 */
  expertSwitches: Record<string, boolean>;
  /** 已授予的可选权限列表 */
  grantedPermissions: string[];
  /** 当前会话对各 Provider 的敏感数据外发授权 */
  sensitiveDataGrants: SensitiveDataGrants;
  /** 只读模式：只允许 sideEffect=none 的工具；缺省按 false */
  readOnlyMode?: boolean;
  /** 高风险 YOLO 模式：所有权限/审批/策略默认同意；缺省按 false */
  yoloMode?: boolean;
  /** 本次调用的站点上下文；siteScoped 工具由执行层解析后注入 */
  site?: SiteContext;
  /**
   * 多目标工具的站点上下文（如 page_read_many 的多个 tabIds）。
   * 存在时优先于 `site`：任一目标 block 即拒绝，任一 ask 合并为一次站点确认，
   * 计划必须覆盖全部目标才可免站点确认。无法解析的目标以 undefined 表示，fail closed 为 ask。
   */
  sites?: Array<SiteContext | undefined>;
  /** 站点策略快照；由运行起点加载，撤销后下一次运行生效 */
  sitePolicy?: SitePolicy;
  /** 本次运行是否已出现可疑页面内容；出现后 write/destructive 强制确认 */
  suspiciousContentSeen?: boolean;
  /** 本次运行已批准的计划；用于 medium 免确认与 run 级站点授权 */
  approvedPlan?: AgentPlan | null;
  /**
   * 本次运行发生过被取消/超时的接管请求；此后变更类工具一律拒绝，
   * 直到运行结束。接管完成不会置位，接管也从不构成操作批准。
   */
  handoverCancelled?: boolean;
  /**
   * 跨站只读续跑（#449）：恢复运行只允许执行尚未执行的只读步骤，
   * 不影响用户的只读模式设置，也不能借续跑重放导航/写入/破坏性动作。
   */
  runReadOnly?: boolean;
}

// ==================== Guardrail Check Result ====================

export interface GuardrailCheck {
  /** 是否允许执行 */
  allowed: boolean;
  /** 风险等级 */
  riskLevel: RiskLevel;
  /** 是否需要 preflight */
  requiresPreflight: boolean;
  /** 页面可疑内容导致必须用户确认；即使风险等级本不需要 */
  requiresConfirmation?: boolean;
  /** 已批准计划之外的变更动作：暂停并要求修订计划 */
  planDrift?: { type: 'tool' | 'site'; value: string };
  /** 缺少已批准计划：变更动作被硬门槛拦截 */
  requiresPlan?: boolean;
  /** 原因描述（用于 UI 展示） */
  reason: string;
  /** 数据敏感级别 */
  dataSensitivity: SensitivityLevel;
  /** 站点策略判定（多目标时为合并结果）；仅 siteScoped 工具产生 */
  sitePolicy?: SitePolicyVerdict;
  /** 多目标工具每个站点各自的判定；单目标工具不产生 */
  sitePolicies?: SitePolicyVerdict[];
}

// ==================== Guardrail 接口 ====================

export interface IGuardrail {
  /**
   * 检查工具调用是否允许执行
   * @param toolName 工具名称
   * @param params 调用参数
   * @param context 当前上下文
   */
  check(
    toolName: string,
    params: Record<string, unknown>,
    context: GuardrailContext,
  ): Promise<GuardrailCheck>;

  /**
   * 根据敏感级别和上下文过滤工具执行结果
   * @param tool 工具定义（只需 resultSensitivity 字段）
   * @param result 原始执行结果
   * @param context 当前上下文
   */
  filterResultForRemote(
    tool: { resultSensitivity: SensitivityLevel },
    result: ToolResult,
    context: GuardrailContext,
  ): ToolResult;
}
