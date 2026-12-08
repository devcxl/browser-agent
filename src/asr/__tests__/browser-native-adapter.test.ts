import { describe, it, expect, vi } from 'vitest';
import {
  BrowserSpeechAdapter,
  BrowserSpeechError,
  mapBrowserSpeechError,
  type BrowserSpeechAvailability,
  type BrowserSpeechRecognition,
  type BrowserSpeechRecognitionConstructor,
  type BrowserSpeechResultEvent,
} from '../adapters/browser-native';

type FakeInstance = BrowserSpeechRecognition & {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
};

class FakeSpeechRecognition {
  static instances: FakeInstance[] = [];
  static availability: BrowserSpeechAvailability = 'available';
  static installResult: boolean | Error = true;
  static available = vi.fn(
    async (_options: { langs: string[]; processLocally: boolean }) =>
      FakeSpeechRecognition.availability,
  );
  static install = vi.fn(async (_options: { langs: string[]; processLocally: boolean }) => {
    if (FakeSpeechRecognition.installResult instanceof Error) {
      throw FakeSpeechRecognition.installResult;
    }
    return FakeSpeechRecognition.installResult;
  });

  lang = '';
  continuous = false;
  interimResults = false;
  processLocally = false;
  onresult: ((event: BrowserSpeechResultEvent) => void) | null = null;
  onerror: ((event: { error: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());
  abort = vi.fn(() => this.onend?.());

  constructor() {
    FakeSpeechRecognition.instances.push(this as unknown as FakeInstance);
  }
}

const ctor = FakeSpeechRecognition as unknown as BrowserSpeechRecognitionConstructor;

function resetFake() {
  FakeSpeechRecognition.instances = [];
  FakeSpeechRecognition.availability = 'available';
  FakeSpeechRecognition.installResult = true;
  FakeSpeechRecognition.available.mockClear();
  FakeSpeechRecognition.install.mockClear();
}

function resultEvent(
  items: Array<{ text: string; final: boolean }>,
  resultIndex = 0,
): BrowserSpeechResultEvent {
  const results = items.map((item) => ({
    isFinal: item.final,
    length: 1,
    0: { transcript: item.text, confidence: 0.9 },
  })) as unknown as BrowserSpeechResultEvent['results'];
  results.length = items.length;
  return { resultIndex, results };
}

function makeAdapter(overrides: { processLocally?: boolean } = {}) {
  return new BrowserSpeechAdapter({
    language: 'zh-CN',
    getConstructor: () => ctor,
    ...overrides,
  });
}

describe('BrowserSpeechAdapter', () => {
  it('默认强制本机识别，并配置临时结果', async () => {
    resetFake();
    const adapter = makeAdapter();
    expect(adapter.supported).toBe(true);
    expect(adapter.isLocalOnly).toBe(true);

    await adapter.start();
    const recognition = FakeSpeechRecognition.instances[0]!;

    expect(recognition.lang).toBe('zh-CN');
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);
    expect(recognition.processLocally).toBe(true);
    expect(FakeSpeechRecognition.available).toHaveBeenCalledWith({
      langs: ['zh-CN'],
      processLocally: true,
    });
    expect(recognition.start).toHaveBeenCalled();
  });

  it('无构造器时不可用并报 unsupported', async () => {
    const adapter = new BrowserSpeechAdapter({ getConstructor: () => undefined });
    expect(adapter.supported).toBe(false);
    await expect(adapter.checkAvailability()).resolves.toBe('unavailable');
    await expect(adapter.start()).rejects.toMatchObject({ code: 'unsupported' });
    await expect(adapter.installLanguagePack()).resolves.toMatchObject({
      success: false,
      error: { code: 'unsupported' },
    });
  });

  it('语言包 downloadable 时拒绝启动并给出 availability', async () => {
    resetFake();
    FakeSpeechRecognition.availability = 'downloadable';
    const adapter = makeAdapter();

    await expect(adapter.start()).rejects.toMatchObject({
      code: 'language-pack-required',
      availability: 'downloadable',
    });
    expect(FakeSpeechRecognition.instances).toHaveLength(0);
  });

  it('语言包 downloading 与 unavailable 分别处理', async () => {
    resetFake();
    FakeSpeechRecognition.availability = 'downloading';
    await expect(makeAdapter().start()).rejects.toMatchObject({
      code: 'language-pack-required',
      availability: 'downloading',
    });

    FakeSpeechRecognition.availability = 'unavailable';
    await expect(makeAdapter().start()).rejects.toMatchObject({
      code: 'service-not-allowed',
      availability: 'unavailable',
    });
  });

  it('在线模式跳过本机语言包限制', async () => {
    resetFake();
    FakeSpeechRecognition.availability = 'downloadable';
    const adapter = makeAdapter({ processLocally: false });
    await adapter.start();

    const recognition = FakeSpeechRecognition.instances[0]!;
    expect(recognition.processLocally).toBe(false);
    expect(adapter.isLocalOnly).toBe(false);
  });

  it('没有 static available 时视为可用，检测异常时视为不可用', async () => {
    const withoutAvailable = class {
      constructor() {}
    } as unknown as BrowserSpeechRecognitionConstructor;
    const adapter = new BrowserSpeechAdapter({ getConstructor: () => withoutAvailable });
    await expect(adapter.checkAvailability()).resolves.toBe('available');

    const rejecting = {
      available: vi.fn(async () => {
        throw new Error('denied');
      }),
    } as unknown as BrowserSpeechRecognitionConstructor;
    const rejectingAdapter = new BrowserSpeechAdapter({ getConstructor: () => rejecting });
    await expect(rejectingAdapter.checkAvailability()).resolves.toBe('unavailable');
  });

  it('临时结果与最终结果分别回调，最终结果累计', async () => {
    resetFake();
    const onInterim = vi.fn();
    const onFinal = vi.fn();
    const adapter = makeAdapter();
    await adapter.start({ onInterim, onFinal });
    const recognition = FakeSpeechRecognition.instances[0]!;

    recognition.onresult?.(resultEvent([{ text: '你', final: false }]));
    expect(onInterim).toHaveBeenLastCalledWith('你');

    recognition.onresult?.(resultEvent([{ text: '你好', final: true }]));
    expect(onFinal).toHaveBeenCalledWith('你好');

    recognition.onresult?.(resultEvent([{ text: '世', final: false }]));
    expect(onInterim).toHaveBeenLastCalledWith('你好世');
  });

  it('错误码映射并忽略取消后的错误', async () => {
    resetFake();
    const onError = vi.fn();
    const adapter = makeAdapter();
    const session = await adapter.start({ onError });
    const recognition = FakeSpeechRecognition.instances[0]!;

    recognition.onerror?.({ error: 'not-allowed' });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'not-allowed' }));
    expect((onError.mock.calls[0]![0] as BrowserSpeechError).name).toBe('BrowserSpeechError');

    session.cancel();
    recognition.onerror?.({ error: 'network' });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('stop 触发 onend，cancel 只结束一次', async () => {
    resetFake();
    const onEnd = vi.fn();
    const adapter = makeAdapter();
    const session = await adapter.start({ onEnd });
    const recognition = FakeSpeechRecognition.instances[0]!;

    session.stop();
    expect(recognition.stop).toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);

    session.cancel();
    expect(recognition.abort).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('cancel 中止识别并只回调一次 onend', async () => {
    resetFake();
    const onEnd = vi.fn();
    const adapter = makeAdapter();
    const session = await adapter.start({ onEnd });

    session.cancel();
    expect(FakeSpeechRecognition.instances[0]!.abort).toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
    session.cancel();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('start 同步抛错映射为 start-failed', async () => {
    resetFake();
    FakeSpeechRecognition.instances = [];
    const throwing = class extends FakeSpeechRecognition {
      override start = vi.fn(() => {
        throw new DOMException('bad state', 'InvalidStateError');
      });
    } as unknown as BrowserSpeechRecognitionConstructor;
    const adapter = new BrowserSpeechAdapter({ getConstructor: () => throwing });

    await expect(adapter.start()).rejects.toMatchObject({ code: 'start-failed' });
  });

  it('安装语言包成功/失败/不支持/异常', async () => {
    resetFake();
    const adapter = makeAdapter();
    await expect(adapter.installLanguagePack()).resolves.toEqual({ success: true });

    FakeSpeechRecognition.installResult = false;
    await expect(adapter.installLanguagePack()).resolves.toMatchObject({
      success: false,
      error: { code: 'language-pack-required' },
    });

    FakeSpeechRecognition.install.mockRejectedValueOnce(
      new DOMException('denied', 'NotAllowedError'),
    );
    await expect(adapter.installLanguagePack()).resolves.toMatchObject({
      success: false,
      error: { code: 'not-allowed' },
    });

    const withoutInstall = class {
      constructor() {}
    } as unknown as BrowserSpeechRecognitionConstructor;
    await expect(
      new BrowserSpeechAdapter({ getConstructor: () => withoutInstall }).installLanguagePack(),
    ).resolves.toMatchObject({ success: false, error: { code: 'language-pack-required' } });
  });

  it('mapBrowserSpeechError 覆盖全部错误码', () => {
    expect(mapBrowserSpeechError('not-allowed').code).toBe('not-allowed');
    expect(mapBrowserSpeechError('service-not-allowed').code).toBe('service-not-allowed');
    expect(mapBrowserSpeechError('network').code).toBe('network');
    expect(mapBrowserSpeechError('no-speech').code).toBe('no-speech');
    expect(mapBrowserSpeechError('audio-capture').code).toBe('audio-capture');
    expect(mapBrowserSpeechError('language-not-supported').code).toBe('language-not-supported');
    expect(mapBrowserSpeechError('phrases-not-supported').code).toBe('language-not-supported');
    expect(mapBrowserSpeechError('aborted').code).toBe('aborted');
    expect(mapBrowserSpeechError('NotAllowedError').code).toBe('not-allowed');
    expect(mapBrowserSpeechError('weird', 'detail')).toMatchObject({
      code: 'unknown',
      message: 'detail',
    });
  });

  it('未注入构造器时从全局读取 SpeechRecognition / webkitSpeechRecognition', () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    const originalSpeech = scope.SpeechRecognition;
    const originalWebkit = scope.webkitSpeechRecognition;
    try {
      delete scope.SpeechRecognition;
      scope.webkitSpeechRecognition = ctor;
      expect(new BrowserSpeechAdapter({ language: 'en-US' }).supported).toBe(true);

      scope.SpeechRecognition = ctor;
      expect(new BrowserSpeechAdapter({ language: 'en-US' }).supported).toBe(true);
    } finally {
      if (originalSpeech === undefined) delete scope.SpeechRecognition;
      else scope.SpeechRecognition = originalSpeech;
      if (originalWebkit === undefined) delete scope.webkitSpeechRecognition;
      else scope.webkitSpeechRecognition = originalWebkit;
    }
  });

  it('在线模式且服务不可用时使用在线错误文案', async () => {
    resetFake();
    FakeSpeechRecognition.availability = 'unavailable';
    await expect(makeAdapter({ processLocally: false }).start()).rejects.toMatchObject({
      code: 'service-not-allowed',
      message: '浏览器语音识别不可用',
    });
  });

  it('取消后忽略结果事件，stop 在失败后不再调用识别器', async () => {
    resetFake();
    const onInterim = vi.fn();
    const onFinal = vi.fn();
    const onError = vi.fn();
    const adapter = makeAdapter();
    const session = await adapter.start({ onInterim, onFinal, onError });
    const recognition = FakeSpeechRecognition.instances[0]!;

    session.cancel();
    recognition.onresult?.(resultEvent([{ text: '不应出现', final: false }]));
    expect(onInterim).not.toHaveBeenCalled();
    expect(onFinal).not.toHaveBeenCalled();
    expect(recognition.stop).not.toHaveBeenCalled();
  });

  it('结果数组缺项或缺少 alternatives 时跳过', async () => {
    resetFake();
    const onInterim = vi.fn();
    const onFinal = vi.fn();
    const adapter = makeAdapter();
    await adapter.start({ onInterim, onFinal });
    const recognition = FakeSpeechRecognition.instances[0]!;

    const results = [
      undefined,
      { isFinal: true, length: 0 },
      { isFinal: false, length: 1, 0: { transcript: '好' } },
    ] as unknown as BrowserSpeechResultEvent['results'];
    results.length = 3;
    recognition.onresult?.({ resultIndex: 0, results });

    expect(onFinal).toHaveBeenCalledWith('');
    expect(onInterim).toHaveBeenCalledWith('好');
  });

  it('抛出的错误缺少字符串 name/message 时安全降级', async () => {
    resetFake();
    FakeSpeechRecognition.install.mockRejectedValueOnce({ name: 42, message: 42 });
    const adapter = makeAdapter();
    await expect(adapter.installLanguagePack()).resolves.toMatchObject({
      success: false,
      error: { code: 'unknown' },
    });
  });

  it('start 抛出的错误没有 message 时使用 String 兜底', async () => {
    resetFake();
    const throwing = class extends FakeSpeechRecognition {
      override start = vi.fn(() => {
        throw 'plain';
      });
    } as unknown as BrowserSpeechRecognitionConstructor;
    const adapter = new BrowserSpeechAdapter({ getConstructor: () => throwing });
    await expect(adapter.start()).rejects.toMatchObject({
      code: 'start-failed',
      message: 'plain',
    });
  });
});
