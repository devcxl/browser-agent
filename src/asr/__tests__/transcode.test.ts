import { describe, it, expect, vi } from 'vitest';
import { resampleLinear, transcodeToWav, type DecodedAudioLike } from '../audio/transcode';

function decoded(overrides: Partial<DecodedAudioLike> = {}): DecodedAudioLike {
  const length = overrides.length ?? 16_000;
  const samples = overrides.getChannelData ? undefined : new Float32Array(length).fill(0.25);
  return {
    sampleRate: 16_000,
    length,
    numberOfChannels: 2,
    getChannelData: vi.fn(() => samples ?? new Float32Array(0)),
    ...overrides,
    ...(samples ? { getChannelData: vi.fn(() => samples) } : {}),
  };
}

describe('transcodeToWav', () => {
  it('解码后编码为单声道 WAV 并返回时长', async () => {
    const audio = decoded();
    const result = await transcodeToWav(new Blob(['input']), {
      decode: vi.fn(async () => audio),
    });

    expect(result.blob.type).toBe('audio/wav');
    expect(result.blob.size).toBe(44 + 16_000 * 2);
    expect(result.durationSeconds).toBe(1);
    expect(result.sampleRate).toBe(16_000);
    expect(audio.getChannelData).toHaveBeenCalledWith(0);
  });

  it('解码失败向上抛出', async () => {
    await expect(
      transcodeToWav(new Blob(['x']), {
        decode: async () => {
          throw new Error('decode failed');
        },
      }),
    ).rejects.toThrow('decode failed');
  });

  it('拒绝无效采样率与空音频', async () => {
    await expect(
      transcodeToWav(new Blob(['x']), {
        decode: async () => decoded({ sampleRate: 0 }),
      }),
    ).rejects.toThrow('音频采样率无效');
    await expect(
      transcodeToWav(new Blob(['x']), {
        decode: async () => decoded({ length: 0, getChannelData: () => new Float32Array(0) }),
      }),
    ).rejects.toThrow('音频为空');
    await expect(
      transcodeToWav(new Blob(['x']), {
        decode: async () => decoded({ sampleRate: Number.NaN }),
      }),
    ).rejects.toThrow('音频采样率无效');
    await expect(
      transcodeToWav(new Blob(['x']), {
        decode: async () => decoded({ length: Number.NaN }),
      }),
    ).rejects.toThrow('音频为空');
  });

  it('默认解码器在缺少 AudioContext 时给出明确错误', async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const original = scope.AudioContext;
    const originalWebkit = scope.webkitAudioContext;
    try {
      delete scope.AudioContext;
      delete scope.webkitAudioContext;
      await expect(transcodeToWav(new Blob(['x']))).rejects.toThrow('缺少 AudioContext');
    } finally {
      if (original !== undefined) scope.AudioContext = original;
      if (originalWebkit !== undefined) scope.webkitAudioContext = originalWebkit;
    }
  });

  it('默认解码器使用 AudioContext 并关闭上下文', async () => {
    const close = vi.fn(async () => {});
    const decodeAudioData = vi.fn(async () => decoded());
    class FakeAudioContext {
      decodeAudioData = decodeAudioData;
      close = close;
    }
    const scope = globalThis as unknown as Record<string, unknown>;
    const original = scope.AudioContext;
    try {
      scope.AudioContext = FakeAudioContext;
      const result = await transcodeToWav(new Blob(['x']));
      expect(decodeAudioData).toHaveBeenCalled();
      expect(close).toHaveBeenCalled();
      expect(result.blob.size).toBe(44 + 32_000);
    } finally {
      if (original === undefined) delete scope.AudioContext;
      else scope.AudioContext = original;
    }
  });

  it('重采样到 16k，120 秒音频仍低于 8 MiB', async () => {
    const length = 48_000 * 120;
    const audio = decoded({
      sampleRate: 48_000,
      length,
      number_of_channels: 2,
      getChannelData: () => new Float32Array(length),
    } as Partial<DecodedAudioLike>);
    const result = await transcodeToWav(new Blob(['x']), {
      decode: async () => audio,
    });

    expect(result.durationSeconds).toBe(120);
    expect(result.sampleRate).toBe(16_000);
    expect(result.blob.size).toBe(44 + 16_000 * 120 * 2);
    expect(result.blob.size).toBeLessThan(8 * 1024 * 1024);
  });

  it('可指定目标采样率并校验合法性', async () => {
    const result = await transcodeToWav(new Blob(['x']), {
      decode: async () => decoded(),
      sampleRate: 8_000,
    });
    expect(result.sampleRate).toBe(8_000);
    expect(result.blob.size).toBe(44 + 8_000 * 2);

    await expect(
      transcodeToWav(new Blob(['x']), {
        decode: async () => decoded(),
        sampleRate: 0,
      }),
    ).rejects.toThrow('目标采样率无效');
  });
});

describe('resampleLinear', () => {
  it('升采样与降采样保持端点', () => {
    const source = new Float32Array([0, 1, 0]);
    expect(Array.from(resampleLinear(source, 2, 4))).toEqual([0, 0.5, 1, 0.5, 0, 0]);
    expect(Array.from(resampleLinear(source, 4, 2))).toEqual([0, 0]);
  });

  it('空输入返回空数组', () => {
    expect(resampleLinear(new Float32Array(0), 48_000, 16_000)).toHaveLength(0);
  });
});
