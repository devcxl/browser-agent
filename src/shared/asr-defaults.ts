/**
 * 官方 ASR 服务的稳定默认值。
 *
 * 放在 shared 层，供设置迁移、预设与适配器共用，避免端点/模型在多处漂移。
 */

/** 火山方舟 OpenAI 兼容转写端点（base，适配器追加 /audio/transcriptions） */
export const DOUBAO_ASR_ENDPOINT = 'https://ark.cn-beijing.volces.com/api/v3';

/** 火山方舟豆包 Seed-ASR 模型；可在设置中改为控制台实际模型 ID */
export const DOUBAO_ASR_MODEL = 'doubao-seed-asr-1-0';

/** 阿里云百炼 OpenAI 兼容端点（base，Qwen 适配器追加 /chat/completions） */
export const QWEN_ASR_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

/** 百炼 Qwen3-ASR-Flash 模型 */
export const QWEN_ASR_MODEL = 'qwen3-asr-flash';
