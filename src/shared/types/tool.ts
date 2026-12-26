// ==================== 枚举类型 ====================

/** 风险等级 */
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

/** 工具类别（22 个） */
export type ToolCategory =
  | 'tabs'
  | 'windows'
  | 'tabGroups'
  | 'bookmarks'
  | 'history'
  | 'downloads'
  | 'sessions'
  | 'page'
  | 'cookies'
  | 'storage'
  | 'clipboard'
  | 'notifications'
  | 'contextMenus'
  | 'sidePanel'
  | 'alarms'
  | 'system'
  | 'expert'
  | 'management'
  | 'privacy'
  | 'proxy'
  | 'debugger'
  | 'declarativeNetRequest';

/** 数据敏感级别 */
export type SensitivityLevel = 'low' | 'sensitive' | 'critical';

/**
 * 工具副作用级别：只读模式只放行 none。
 * - none：不改浏览器/用户数据（读取、查询、滚动、截图、元工具）
 * - navigation：只改变 UI 表面（新标签/切标签/新窗口/聚焦/恢复会话/通知）
 * - write：创建/修改可恢复数据
 * - destructive：删除、批量或外部执行
 */
export const TOOL_SIDE_EFFECTS = ['none', 'navigation', 'write', 'destructive'] as const;

export type ToolSideEffect = (typeof TOOL_SIDE_EFFECTS)[number];

export const DEFAULT_TOOL_SIDE_EFFECT: ToolSideEffect = 'destructive';

// ==================== 工具执行 ====================

/** Preflight 影响对象 */
export interface PreflightAffectedObject {
  type: 'tab' | 'window' | 'bookmark' | 'history' | 'download' | 'cookie' | 'page' | 'script';
  id?: string;
  title?: string;
  url?: string;
  reason?: string;
}

/** Preflight 结果 */
export interface PreflightResult {
  affectedObjects: PreflightAffectedObject[];
  warnings: string[];
}

/** 工具结果来源（不可信外部数据的出处） */
export interface ToolResultSource {
  /** 页面/资源 URL；无法解析时为空串，仍会进行不可信包裹 */
  url: string;
  title?: string;
  tabId?: number;
  /** 抓取时刻（epoch ms） */
  fetchedAt: number;
  /** 历史回放复用的分隔符 nonce；缺失时由包裹函数临时生成 */
  markerNonce?: string;
}

/** 分隔符 nonce：每次包裹独立生成，页面内容无法预测。 */
export function createMarkerNonce(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 10);
}

/** 工具执行结果 */
export interface ToolResult {
  success: boolean;
  data?: unknown;
  error?: string;
  /** 结构化失败原因（工具/内容脚本可返回，便于模型决定重新快照、接管或放弃） */
  reason?: string;
  /** 动作可操作性等待超时标记 */
  timeout?: boolean;
  /** 动作等待/执行耗时（毫秒） */
  elapsedMs?: number;
  /** 返回数据中每个字段的敏感级别，用于过滤外发给 LLM 的内容 */
  sensitivityMap?: Record<string, SensitivityLevel>;
  /** 结果的计算敏感级；用于历史回放与发送时策略 */
  sensitivity?: SensitivityLevel;
  /** 需要用户授权敏感数据外发；执行层据此触发授权流程 */
  requiresDataGrant?: boolean;
  /**
   * 不可信内容来源；页面/WebMCP 等工具填充，用于模型侧包裹与 UI 溯源。
   * 与 `data` 内可能出现的任何 `source` 字段无关，不得用作授权判定。
   */
  source?: ToolResultSource;
  /** 本地启发式命中的可疑指令规则；仅告警，不阻断执行 */
  suspicious?: { rules: string[] };
}

// ==================== 工具定义 ====================

/** Schema 属性定义（支持递归嵌套） */
export interface SchemaProperty {
  type: string;
  description?: string;
  enum?: string[];
  items?: SchemaProperty;
  properties?: Record<string, SchemaProperty>;
  required?: string[];
  /** 允许任意额外字段（用于页面工具的开放式入参对象） */
  additionalProperties?: boolean;
}

/** OpenAI Function Calling Schema - parameters 部分 */
export interface ToolParameterSchema {
  type: 'object';
  properties: Record<string, SchemaProperty>;
  required?: string[];
}

/** 工具定义 */
export interface ToolDefinition {
  /** 唯一名称，如 "tab_search", "tab_close" */
  name: string;
  /** 人类可读描述，注入 LLM system prompt */
  description: string;
  /** OpenAI Function Calling Schema（parameters 部分） */
  schema: ToolParameterSchema;
  /** 所属能力域 */
  category: ToolCategory;
  /** 风险等级 */
  riskLevel: RiskLevel;
  /** 工具副作用级别；只读模式只放行 none，缺失时运行时按 destructive fail closed */
  sideEffect: ToolSideEffect;
  /** 是否按站点作用：page_*、webmcp_*、带 URL 的 cookies_* 为 true；解析目标站点失败时由上层 fail closed */
  siteScoped: boolean;
  /** 是否需要用户确认（high/critical 必须为 true） */
  confirmationRequired: boolean;
  /** 返回数据的默认敏感级别 */
  resultSensitivity: SensitivityLevel;
  /** Expert Mode 专用标记 */
  expertOnly?: boolean;
  /** Expert API 域，标识此工具对应哪个 Expert 开关（expertOnly 时必填） */
  expertSwitch?: string;
  /** 执行函数 */
  execute: (params: Record<string, unknown>) => Promise<ToolResult>;
  /** Preflight 函数（高风险工具必须实现） */
  preflight?: (params: Record<string, unknown>) => Promise<PreflightResult>;
  /** 可选：按单次调用参数升级风险等级（只能提高，不能低于工具默认等级） */
  resolveRiskLevel?: (params: Record<string, unknown>) => RiskLevel | undefined;
  /** 是否需要 Background 代理执行 */
  requireBackground?: boolean;
  /** 是否需要 Content Script 代理执行 */
  requireContentScript?: boolean;
  /**
   * 单次结果进入上下文的 JSON 长度上限；缺省使用全局上限。
   * 仅用于工具自己已按内容预算截断、但结果信封（多目标元数据）会超过全局上限的场景，
   * 避免全局截断把结构化结果整体退化成字符串。
   */
  maxResultChars?: number;
}

// ==================== Tool Registry 接口 ====================

export interface IToolRegistry {
  /** 注册工具 */
  register(tool: ToolDefinition): void;
  /** 注册或替换同名工具（按运行更新动态 schema，如 skill 工具） */
  setTool?(tool: ToolDefinition): void;
  /** 按名称移除工具 */
  removeTool?(name: string): void;
  /** 批量注册 */
  registerAll(tools: ToolDefinition[]): void;
  /** 获取所有工具 */
  getAllTools(): ToolDefinition[];
  /** 按名称查找 */
  getTool(name: string): ToolDefinition | undefined;
  /** 按类别过滤 */
  getToolsByCategory(category: ToolCategory): ToolDefinition[];
  /** 卸载某类别的所有工具 */
  unregisterCategory(category: ToolCategory): void;
  /** 已注册工具数量 */
  readonly size: number;
}
