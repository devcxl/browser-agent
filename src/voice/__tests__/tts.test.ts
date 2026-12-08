import { describe, it, expect, vi } from 'vitest';
import { BrowserTts, shouldAutoSpeak, type TtsEngine } from '../tts';

interface FakeUtterance {
  text: string;
  lang: string;
  rate: number;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
}

function makeSynthesis() {
  return {
    speak: vi.fn(),
    cancel: vi.fn(),
    speaking: false,
  };
}

function makeUtterance(text: string): FakeUtterance {
  return { text, lang: '', rate: 0, onend: null, onerror: null };
}

describe('BrowserTts', () => {
  it('朗读文本并带上语言/语速', () => {
    const synthesis = makeSynthesis();
    const utterances: FakeUtterance[] = [];
    const tts = new BrowserTts({
      synthesis,
      lang: 'zh-CN',
      rate: 1.2,
      createUtterance: (text) => {
        const utterance = makeUtterance(text);
        utterances.push(utterance);
        return utterance;
      },
    });

    const onEnd = vi.fn();
    tts.speak('  你好  ', { onEnd });

    expect(utterances[0]).toMatchObject({ text: '你好', lang: 'zh-CN', rate: 1.2 });
    expect(synthesis.speak).toHaveBeenCalledWith(utterances[0]);
    expect(tts.speaking).toBe(true);

    utterances[0]!.onend?.();
    expect(onEnd).toHaveBeenCalled();
    expect(tts.speaking).toBe(false);
  });

  it('空文本不朗读；新朗读取消旧朗读', () => {
    const synthesis = makeSynthesis();
    const tts = new BrowserTts({ synthesis, createUtterance: makeUtterance });
    tts.speak('   ');
    expect(synthesis.speak).not.toHaveBeenCalled();

    tts.speak('第一条');
    expect(synthesis.cancel).toHaveBeenCalled();
  });

  it('超长文本截断到 4000 字符', () => {
    const synthesis = makeSynthesis();
    const utterances: FakeUtterance[] = [];
    const tts = new BrowserTts({
      synthesis,
      createUtterance: (text) => {
        const utterance = makeUtterance(text);
        utterances.push(utterance);
        return utterance;
      },
    });
    tts.speak('a'.repeat(5_000));
    expect(utterances[0]!.text).toHaveLength(4_000);
  });

  it('朗读错误回调', () => {
    const synthesis = makeSynthesis();
    const utterances: FakeUtterance[] = [];
    const tts = new BrowserTts({
      synthesis,
      createUtterance: (text) => {
        const utterance = makeUtterance(text);
        utterances.push(utterance);
        return utterance;
      },
    });
    const onError = vi.fn();
    tts.speak('x', { onError });
    utterances[0]!.onerror?.({ error: 'synthesis-failed' });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'synthesis-failed' }));
  });

  it('cancel 静默失败并复位状态', () => {
    const synthesis = makeSynthesis();
    synthesis.cancel.mockImplementation(() => {
      throw new Error('not supported');
    });
    const tts = new BrowserTts({ synthesis, createUtterance: makeUtterance });
    tts.speak('x');
    expect(() => tts.cancel()).not.toThrow();
    expect(tts.speaking).toBe(false);
  });

  it('缺少 SpeechSynthesis 或 Utterance 时明确报错', () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const originalSpeech = scope.speechSynthesis;
    const originalUtterance = scope.SpeechSynthesisUtterance;
    try {
      delete scope.speechSynthesis;
      expect(() => new BrowserTts()).toThrow('不支持语音朗读');
    } finally {
      if (originalSpeech !== undefined) scope.speechSynthesis = originalSpeech;
    }

    try {
      delete scope.SpeechSynthesisUtterance;
      const synthesis = makeSynthesis();
      const tts = new BrowserTts({ synthesis });
      expect(() => tts.speak('x')).toThrow('不支持语音朗读');
    } finally {
      if (originalUtterance !== undefined) scope.SpeechSynthesisUtterance = originalUtterance;
    }
  });

  it('TtsEngine 接口可注入假实现', () => {
    const fake: TtsEngine = {
      speak: vi.fn(),
      cancel: vi.fn(),
      speaking: false,
    };
    fake.speak('x');
    expect(fake.speak).toHaveBeenCalledWith('x');
  });

  it('敏感/关键内容不自动朗读', () => {
    expect(shouldAutoSpeak(undefined)).toBe(true);
    expect(shouldAutoSpeak('low')).toBe(true);
    expect(shouldAutoSpeak('sensitive')).toBe(false);
    expect(shouldAutoSpeak('critical')).toBe(false);
  });
});
