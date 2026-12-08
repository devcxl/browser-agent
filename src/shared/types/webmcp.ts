/** WebMCP 实验功能设置（独立于 Expert Mode） */
export interface WebMcpSettings {
  enabled: boolean;
  /** 允许消费页面工具的站点 origin（http/https） */
  allowedOrigins: string[];
}

export interface WebMcpToolDescriptor {
  id: string;
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, unknown>;
  origin: string;
  frame: 'top';
}

export interface WebMcpListResult {
  available: boolean;
  origin: string;
  tools: WebMcpToolDescriptor[];
  error?: string;
}

export interface WebMcpCallResult {
  result: string;
}

export interface WebMcpStatus {
  available: boolean;
  origin: string;
}
