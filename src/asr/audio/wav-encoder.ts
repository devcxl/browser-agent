/** 16-bit PCM 单声道 WAV 编码器（DeepSeek ASR 接受的格式之一）。 */

const HEADER_BYTES = 44;
const PCM_BITS = 16;
const PCM_CHANNELS = 1;

function clampSample(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value >= 1) return 32767;
  if (value <= -1) return -32768;
  return Math.round(value < 0 ? value * 32768 : value * 32767);
}

/**
 * 将 [-1, 1] 的浮点采样编码为 16-bit PCM 单声道 WAV。
 * 采样率由调用方提供（DeepSeek 支持 8000–48000 Hz）。
 */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error('无效的采样率');
  }

  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, PCM_CHANNELS, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * PCM_CHANNELS * (PCM_BITS / 8), true); // byte rate
  view.setUint16(32, PCM_CHANNELS * (PCM_BITS / 8), true); // block align
  view.setUint16(34, PCM_BITS, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = HEADER_BYTES;
  for (let index = 0; index < samples.length; index += 1) {
    view.setInt16(offset, clampSample(samples[index] ?? 0), true);
    offset += 2;
  }

  return buffer;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}
