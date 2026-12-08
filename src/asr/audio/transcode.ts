import { encodeWavPcm16 } from './wav-encoder';

/** 转码后可用的 AudioBuffer 最小子集，便于测试注入。 */
export interface DecodedAudioLike {
  sampleRate: number;
  length: number;
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export type AudioDecoder = (blob: Blob) => Promise<DecodedAudioLike>;

export interface TranscodeResult {
  blob: Blob;
  durationSeconds: number;
  sampleRate: number;
}

export interface TranscodeDeps {
  decode?: AudioDecoder;
  /** 目标采样率；默认 16000，保证 120 秒 WAV 低于 DeepSeek 8 MiB 限制。 */
  sampleRate?: number;
}

const DEFAULT_TARGET_SAMPLE_RATE = 16_000;

function getAudioContextConstructor():
  | (new () => {
      decodeAudioData(data: ArrayBuffer): Promise<DecodedAudioLike>;
      close?: () => Promise<void>;
    })
  | undefined {
  const scope = globalThis as unknown as {
    AudioContext?: new () => {
      decodeAudioData(data: ArrayBuffer): Promise<DecodedAudioLike>;
      close?: () => Promise<void>;
    };
    webkitAudioContext?: new () => {
      decodeAudioData(data: ArrayBuffer): Promise<DecodedAudioLike>;
      close?: () => Promise<void>;
    };
  };
  return scope.AudioContext ?? scope.webkitAudioContext;
}

async function defaultDecode(blob: Blob): Promise<DecodedAudioLike> {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    throw new Error('当前环境不支持音频转码（缺少 AudioContext）');
  }
  const context = new Ctor();
  try {
    return await context.decodeAudioData(await blob.arrayBuffer());
  } finally {
    await context.close?.();
  }
}

/**
 * 把录音/上传的音频解码为 16-bit PCM 单声道 WAV。
 *
 * DeepSeek 只接受 WAV PCM16 / Ogg Opus，而现有 MediaRecorder 产物通常是 WebM/Opus，
 * 因此统一解码后转 WAV；立体声只取左声道（与 DeepSeek 的识别声道一致）。
 */
export async function transcodeToWav(
  audio: Blob,
  deps: TranscodeDeps = {},
): Promise<TranscodeResult> {
  const decoded = await (deps.decode ?? defaultDecode)(audio);
  if (!Number.isFinite(decoded.sampleRate) || decoded.sampleRate <= 0) {
    throw new Error('音频采样率无效');
  }
  if (!Number.isFinite(decoded.length) || decoded.length <= 0) {
    throw new Error('音频为空');
  }

  const targetRate = deps.sampleRate ?? DEFAULT_TARGET_SAMPLE_RATE;
  if (!Number.isFinite(targetRate) || targetRate <= 0) {
    throw new Error('目标采样率无效');
  }
  const source = decoded.getChannelData(0);
  const samples =
    decoded.sampleRate === targetRate
      ? source
      : resampleLinear(source, decoded.sampleRate, targetRate);
  const buffer = encodeWavPcm16(samples, targetRate);
  return {
    blob: new Blob([buffer], { type: 'audio/wav' }),
    durationSeconds: decoded.length / decoded.sampleRate,
    sampleRate: targetRate,
  };
}

/** 线性重采样；语音转写只需可懂度，不做抗混叠滤波。 */
export function resampleLinear(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const output = new Float32Array(outputLength);
  const last = samples.length - 1;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const before = Math.min(Math.floor(position), last);
    const after = Math.min(before + 1, last);
    const fraction = position - before;
    output[index] = (samples[before] ?? 0) * (1 - fraction) + (samples[after] ?? 0) * fraction;
  }
  return output;
}
