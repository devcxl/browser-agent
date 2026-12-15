import { isLocalEndpoint } from '@/shared/policy';
import type { ProviderConfig, ProviderModelConfig } from '@/shared/types/llm';
import { buildProviderRequestHeaders, createRequestSessionId } from './request-headers';

/**
 * 内置供应商预设。
 *
 * 快照用于保证首次/离线引导可用：端点、推荐模型、上下文与输出上限全部随扩展打包。
 * 填好 API Key 后可以再请求 `/models` 合并真实可用列表，因此预设过期只影响初始列表，
 * 不影响后续刷新。
 */
export interface ProviderPreset {
  id: string;
  /** models.dev 的 provider id，用于运行时刷新模型目录 */
  catalogId?: string;
  name: string;
  api: string;
  npm: string;
  docsUrl: string;
  keyUrl?: string;
  /** 是否必须填写 API Key */
  requiresKey: boolean;
  /** 本机服务（Ollama 等）：不要求 Key */
  local?: boolean;
  /** 推荐模型；列表刷新后仍作为默认选中 */
  defaultModelId: string;
  models: readonly ProviderModelConfig[];
  /** 额外提示文案的 i18n key */
  noteKey?: string;
}

const MAX_OUTPUT_TOKENS = 131_072;

/**
 * `/models` 只返回 id，不提供上下文/输出能力。
 * 未知模型使用保守值，避免上下文预算按过大窗口计算导致服务端 400。
 */
export const DISCOVERED_MODEL_LIMITS = {
  context: 32_768,
  output: 8_192,
  maxOutputTokens: 4_096,
} as const;

export function createDiscoveredModel(id: string, name = id): ProviderModelConfig {
  return {
    id,
    name,
    limit: { context: DISCOVERED_MODEL_LIMITS.context, output: DISCOVERED_MODEL_LIMITS.output },
    defaults: { maxOutputTokens: DISCOVERED_MODEL_LIMITS.maxOutputTokens },
    tool_call: true,
    reasoning: false,
  };
}

function model(
  id: string,
  name: string,
  context: number,
  output: number,
  options: { reasoning?: boolean } = {},
): ProviderModelConfig {
  const maxOutput = Math.min(output, MAX_OUTPUT_TOKENS);
  return {
    id,
    name,
    limit: { context, output: maxOutput },
    defaults: { maxOutputTokens: Math.min(8192, maxOutput) },
    tool_call: true,
    reasoning: options.reasoning ?? false,
  };
}

export const PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    catalogId: 'deepseek',
    name: 'DeepSeek',
    api: 'https://api.deepseek.com',
    npm: '@ai-sdk/openai-compatible',
    docsUrl: 'https://api-docs.deepseek.com/',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    requiresKey: true,
    defaultModelId: 'deepseek-v4-flash',
    models: [
      model('deepseek-v4-flash', 'DeepSeek V4 Flash', 1_048_576, 393_216, { reasoning: true }),
      model('deepseek-v4-pro', 'DeepSeek V4 Pro', 1_048_576, 393_216, { reasoning: true }),
      model('deepseek-flash', 'DeepSeek V4.1 Flash 1017', 1_048_576, 393_216, {
        reasoning: true,
      }),
    ],
  },
  {
    id: 'qwen',
    catalogId: 'alibaba-cn',
    name: '阿里云百炼 Qwen',
    api: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    npm: '@ai-sdk/openai-compatible',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/',
    keyUrl: 'https://bailian.console.aliyun.com/',
    requiresKey: true,
    defaultModelId: 'qwen4-max',
    models: [
      model('qwen4-max', 'Qwen4 Max', 1_000_000, 262_144, { reasoning: true }),
      model('qwen4-35b-a3b', 'Qwen4 35B-A3B', 1_000_000, 262_144, { reasoning: true }),
      model('qwen3.8-max', 'Qwen3.8 Max', 1_000_000, 131_072, { reasoning: true }),
      model('qwen3.8-flash', 'Qwen3.8 Flash', 1_000_000, 131_072, { reasoning: true }),
    ],
  },
  {
    id: 'zhipu',
    catalogId: 'zhipuai',
    name: '智谱 GLM',
    api: 'https://open.bigmodel.cn/api/paas/v4',
    npm: '@ai-sdk/openai-compatible',
    docsUrl: 'https://docs.bigmodel.cn/',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    requiresKey: true,
    defaultModelId: 'glm-5.4',
    models: [
      model('glm-5.4', 'GLM-5.4', 1_000_000, 131_072, { reasoning: true }),
      model('glm-5.3-flashx', 'GLM-5.3-FlashX', 1_000_000, 131_072, { reasoning: true }),
      model('glm-5.3', 'GLM-5.3', 1_000_000, 131_072, { reasoning: true }),
      model('glm-4.7-flash', 'GLM-4.7-Flash', 202_752, 131_072, { reasoning: true }),
    ],
  },
  {
    id: 'kimi',
    catalogId: 'moonshotai-cn',
    name: '月之暗面 Kimi',
    api: 'https://api.moonshot.cn/v1',
    npm: '@ai-sdk/openai-compatible',
    docsUrl: 'https://platform.moonshot.cn/docs',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    requiresKey: true,
    defaultModelId: 'kimi-k3.1-pro',
    models: [
      model('kimi-k3.1-pro', 'Kimi K3.1 Pro', 1_048_576, 131_072, { reasoning: true }),
      model('kimi-k3', 'Kimi K3', 1_048_576, 131_072, { reasoning: true }),
      model('kimi-k2.7-code', 'Kimi K2.7 Code', 262_144, 131_072, { reasoning: true }),
      model('kimi-k3.1-pro-highspeed', 'Kimi K3.1 Pro Highspeed', 1_048_576, 131_072, {
        reasoning: true,
      }),
    ],
  },
  {
    id: 'siliconflow',
    catalogId: 'siliconflow-cn',
    name: '硅基流动 SiliconFlow',
    api: 'https://api.siliconflow.cn/v1',
    npm: '@ai-sdk/openai-compatible',
    docsUrl: 'https://docs.siliconflow.cn/',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    requiresKey: true,
    defaultModelId: 'deepseek-ai/DeepSeek-V4.1-Flash',
    models: [
      model('deepseek-ai/DeepSeek-V4.1-Flash', 'DeepSeek V4.1 Flash', 1_000_000, 384_000, {
        reasoning: true,
      }),
      model('zai-org/GLM-5.3', 'GLM-5.3', 1_048_576, 131_072, { reasoning: true }),
      model('Qwen/Qwen3.8-27B', 'Qwen3.8 27B', 262_144, 131_072, { reasoning: true }),
      model('moonshotai/Kimi-K2.7-Code', 'Kimi K2.7 Code', 262_144, 131_072, { reasoning: true }),
      model('deepseek-ai/DeepSeek-V4-Pro', 'DeepSeek V4 Pro', 1_049_000, 131_072, {
        reasoning: true,
      }),
    ],
  },
  {
    id: 'openrouter',
    catalogId: 'openrouter',
    name: 'OpenRouter',
    api: 'https://openrouter.ai/api/v1',
    npm: '@openrouter/ai-sdk-provider',
    docsUrl: 'https://openrouter.ai/docs',
    keyUrl: 'https://openrouter.ai/keys',
    requiresKey: true,
    defaultModelId: 'openai/gpt-6.2-astra',
    models: [
      model('openai/gpt-6.2-astra', 'GPT-6.2 Astra', 1_050_000, 128_000, { reasoning: true }),
      model('anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', 1_000_000, 128_000, {
        reasoning: true,
      }),
      model('google/gemini-4-neon', 'Gemini 4 Neon', 1_048_576, 65_536, { reasoning: true }),
      model('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 1_048_576, 131_072, {
        reasoning: true,
      }),
      model('qwen/qwen4-35b-a3b', 'Qwen4 35B-A3B', 1_048_576, 65_536, { reasoning: true }),
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    api: 'http://localhost:11434/v1',
    npm: '@ai-sdk/openai-compatible',
    docsUrl: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
    keyUrl: 'https://ollama.com/download',
    requiresKey: false,
    local: true,
    defaultModelId: '',
    models: [],
    noteKey: 'settings.provider.quick.ollamaNote',
  },
] as const satisfies readonly ProviderPreset[];

export function findProviderPreset(id: string | undefined): ProviderPreset | undefined {
  if (!id) return undefined;
  return PROVIDER_PRESETS.find((preset) => preset.id === id);
}

/** 已有 Provider 对应的预设：优先 presetId，其次 models.dev 目录 id。 */
export function findPresetForProvider(provider: ProviderConfig): ProviderPreset | undefined {
  const presets: readonly ProviderPreset[] = PROVIDER_PRESETS;
  return (
    findProviderPreset(provider.presetId) ??
    presets.find(
      (preset) => preset.catalogId !== undefined && preset.catalogId === provider.sourceProviderId,
    )
  );
}

function cloneModel(source: ProviderModelConfig): ProviderModelConfig {
  return {
    ...source,
    ...(source.limit ? { limit: { ...source.limit } } : {}),
    ...(source.defaults ? { defaults: { ...source.defaults } } : {}),
  };
}

/** 从预设创建可保存的 Provider 快照。 */
export function createProviderFromPreset(preset: ProviderPreset, apiKey: string): ProviderConfig {
  const models = Object.fromEntries(preset.models.map((item) => [item.id, cloneModel(item)]));
  return {
    id: crypto.randomUUID(),
    name: preset.name,
    presetId: preset.id,
    ...(preset.catalogId ? { sourceProviderId: preset.catalogId } : {}),
    npm: preset.npm,
    api: preset.api,
    models,
    ...(preset.defaultModelId ? { defaultModelId: preset.defaultModelId } : {}),
    apiKey,
    isLocal: preset.local ?? isLocalEndpoint(preset.api),
  };
}

/**
 * 合并 `/models` 返回的模型 id。
 * 已存在的模型保留预设能力；新模型使用保守默认值，避免要求用户逐个填写参数。
 */
export function mergeDiscoveredModels(
  existing: Record<string, ProviderModelConfig>,
  ids: string[],
): Record<string, ProviderModelConfig> {
  const next = { ...existing };
  for (const id of ids) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    next[trimmed] ??= createDiscoveredModel(trimmed);
  }
  return next;
}

const MODEL_FETCH_TIMEOUT_MS = 15_000;

/** 请求 OpenAI 兼容的 `/models` 端点并返回模型 id。 */
export async function discoverModelIds(
  provider: Partial<Pick<ProviderConfig, 'api' | 'endpoint' | 'apiKey' | 'extraHeaders'>>,
  fetchImpl: typeof fetch = fetch,
  sessionId?: string,
): Promise<string[]> {
  const api = (provider.api ?? provider.endpoint ?? '').trim().replace(/\/+$/, '');
  if (!api) throw new Error('missing endpoint');
  const requestSessionId = sessionId?.trim() || createRequestSessionId();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${api}/models`, {
      headers: {
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
        ...buildProviderRequestHeaders(provider.extraHeaders, requestSessionId),
      },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseModelIds(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

/** 从 OpenAI 兼容的 `/models` 响应中提取模型 id。 */
export function parseModelIds(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const id = (item as { id?: unknown }).id;
    return typeof id === 'string' && id.trim() ? [id.trim()] : [];
  });
}
