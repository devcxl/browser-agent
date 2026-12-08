import { describe, it, expect } from 'vitest';
import { encodeWavPcm16 } from '../audio/wav-encoder';

function ascii(view: DataView, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(view.getUint8(offset + index));
  }
  return text;
}

describe('encodeWavPcm16', () => {
  it('写入标准 44 字节头与 PCM 数据', () => {
    const samples = new Float32Array([0, 0.5, -0.5]);
    const buffer = encodeWavPcm16(samples, 16_000);
    const view = new DataView(buffer);

    expect(buffer.byteLength).toBe(44 + samples.length * 2);
    expect(ascii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(ascii(view, 8, 4)).toBe('WAVE');
    expect(ascii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
  });

  it('浮点采样钳制并转为 int16', () => {
    const buffer = encodeWavPcm16(
      new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2, Number.NaN]),
      8_000,
    );
    const view = new DataView(buffer);
    const values = Array.from({ length: 8 }, (_, index) => view.getInt16(44 + index * 2, true));

    expect(values).toEqual([0, 16384, -16384, 32767, -32768, 32767, -32768, 0]);
  });

  it('空音频只写头', () => {
    const buffer = encodeWavPcm16(new Float32Array(0), 44_100);
    expect(buffer.byteLength).toBe(44);
    expect(new DataView(buffer).getUint32(40, true)).toBe(0);
  });

  it('拒绝无效采样率', () => {
    expect(() => encodeWavPcm16(new Float32Array(1), 0)).toThrow('无效的采样率');
    expect(() => encodeWavPcm16(new Float32Array(1), Number.NaN)).toThrow('无效的采样率');
  });
});
