import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { AsrSettings } from '@/shared/types/asr';
import type {
  BrowserSpeechAdapter,
  BrowserSpeechSessionHandlers,
} from '@/asr/adapters/browser-native';
import { BrowserSpeechError } from '@/asr/adapters/browser-native';
import type { AsrAdapter } from '@/asr/types';
import { useVoiceInput } from '../useVoiceInput';

const mockGetUserMedia = vi.fn();
const mockTrackStop = vi.fn();
const mockStream = {
  getTracks: vi.fn().mockReturnValue([{ stop: mockTrackStop }]),
};
mockGetUserMedia.mockResolvedValue(mockStream);

class MockMediaRecorder {
  state: string = 'inactive';
  mimeType: string = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  stream: MediaStream;

  static isTypeSupported = vi.fn().mockReturnValue(true);

  constructor(stream: MediaStream) {
    this.stream = stream;
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['mock-audio']) });
    this.onstop?.();
  }
}

(globalThis as unknown as { MediaRecorder: typeof MockMediaRecorder }).MediaRecorder =
  MockMediaRecorder;

class FakeBrowserAdapter {
  supported = true;
  handlers: BrowserSpeechSessionHandlers | null = null;
  stop = vi.fn(() => this.handlers?.onEnd?.());
  cancel = vi.fn(() => this.handlers?.onEnd?.());
  start = vi.fn(async (handlers: BrowserSpeechSessionHandlers) => {
    this.handlers = handlers;
    return { stop: this.stop, cancel: this.cancel };
  });
}

function fakeFileAdapter(
  transcribeFile = vi.fn().mockResolvedValue({ text: 'hello' }),
): AsrAdapter {
  return {
    providerId: 'asr-1',
    kind: 'file',
    capabilities: { interimResults: false, streaming: false },
    transcribeFile,
  };
}

const browserSettings: AsrSettings = { defaultEngine: 'browser', providers: [] };

const providerSettings: AsrSettings = {
  defaultEngine: 'provider',
  providerId: 'asr-1',
  providers: [
    {
      id: 'asr-1',
      name: 'DeepSeek 转写',
      kind: 'file',
      type: 'openai-compatible',
      endpoint: 'https://api.test/v1',
      apiKey: 'sk-test',
      model: 'whisper-1',
    },
  ],
};

function renderVoice(overrides: Partial<Parameters<typeof useVoiceInput>[0]> = {}) {
  const onTranscribed = vi.fn();
  const browser = new FakeBrowserAdapter();
  const fileAdapter = fakeFileAdapter();
  const createFileAdapter = vi.fn(() => fileAdapter);
  const view = renderHook(() =>
    useVoiceInput({
      asrSettings: browserSettings,
      onTranscribed,
      createBrowserAdapter: () => browser as unknown as BrowserSpeechAdapter,
      createFileAdapter,
      ...overrides,
    }),
  );
  return { ...view, onTranscribed, browser, fileAdapter, createFileAdapter };
}

describe('useVoiceInput', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: mockGetUserMedia },
      configurable: true,
      writable: true,
    });
    mockGetUserMedia.mockResolvedValue(mockStream);
    MockMediaRecorder.isTypeSupported.mockReturnValue(true);
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  it('初始状态 idle 且无错误', () => {
    const { result } = renderVoice();
    expect(result.current.voiceState).toBe('idle');
    expect(result.current.errorMessage).toBeNull();
  });

  it('浏览器引擎可用时展示本机识别', () => {
    const { result } = renderVoice();
    expect(result.current.voiceAvailable).toBe(true);
    expect(result.current.transcriptionProvider).toMatchObject({
      id: 'browser',
      name: '浏览器识别（本机优先）',
    });
  });

  it('浏览器不支持识别时不可用，启动给出错误', async () => {
    const browser = new FakeBrowserAdapter();
    browser.supported = false;
    const { result } = renderVoice({
      createBrowserAdapter: () => browser as unknown as BrowserSpeechAdapter,
      t: (key) => key,
    });

    expect(result.current.voiceAvailable).toBe(false);
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toBe('asr.errors.unsupported');
  });

  it('浏览器识别正常流程：录制、最终文本、回到 idle', async () => {
    const { result, browser, onTranscribed } = renderVoice();

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('recording');

    act(() => {
      browser.handlers?.onFinal?.('你好');
      result.current.stopRecording();
    });

    await waitFor(() => expect(result.current.voiceState).toBe('idle'));
    expect(browser.stop).toHaveBeenCalled();
    expect(onTranscribed).toHaveBeenCalledWith('你好');
  });

  it('浏览器识别错误映射为本地化文案并保留权限标记', async () => {
    const { result, browser } = renderVoice({ t: (key) => key });

    await act(async () => {
      await result.current.startRecording();
    });
    act(() => {
      browser.handlers?.onError?.(new BrowserSpeechError('not-allowed', 'denied'));
    });

    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toBe('asr.errors.notAllowed');
    expect(result.current.micPermissionRequired).toBe(true);
  });

  it('取消浏览器识别会取消会话并回到 idle', async () => {
    const { result, browser, onTranscribed } = renderVoice();

    await act(async () => {
      await result.current.startRecording();
    });
    act(() => result.current.cancelRecording());

    expect(browser.cancel).toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
    expect(onTranscribed).not.toHaveBeenCalled();
  });

  it('重复启动有幂等保护', async () => {
    const { result, browser } = renderVoice();

    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      await result.current.startRecording();
    });

    expect(browser.start).toHaveBeenCalledTimes(1);
  });

  it('文件 Provider：录音后转写并回填', async () => {
    const { result, onTranscribed, fileAdapter } = renderVoice({
      asrSettings: providerSettings,
    });

    expect(result.current.transcriptionProvider).toMatchObject({
      id: 'asr-1',
      name: 'DeepSeek 转写',
      model: 'whisper-1',
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('recording');

    act(() => result.current.stopRecording());

    await waitFor(() => expect(result.current.voiceState).toBe('idle'));
    expect(fileAdapter.transcribeFile).toHaveBeenCalledTimes(1);
    expect(onTranscribed).toHaveBeenCalledWith('hello');
  });

  it('文件 Provider 转写失败映射错误码', async () => {
    const failing = fakeFileAdapter(
      vi.fn().mockRejectedValue(Object.assign(new Error('missing key'), { code: 'missing-key' })),
    );
    const { result } = renderVoice({
      asrSettings: providerSettings,
      createFileAdapter: () => failing,
      t: (key) => key,
    });

    await act(async () => {
      await result.current.startRecording();
    });
    act(() => result.current.stopRecording());

    await waitFor(() => expect(result.current.voiceState).toBe('error'));
    expect(result.current.errorMessage).toBe('asr.errors.missingKey');
  });

  it('麦克风权限被拒时标记权限引导', async () => {
    mockGetUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    );
    const { result } = renderVoice({ asrSettings: providerSettings, t: (key) => key });

    await act(async () => {
      await result.current.startRecording();
    });

    expect(result.current.voiceState).toBe('error');
    expect(result.current.micPermissionRequired).toBe(true);
  });

  it('没有麦克风设备时提示', async () => {
    mockGetUserMedia.mockRejectedValueOnce(
      Object.assign(new Error('no mic'), { name: 'NotFoundError' }),
    );
    const { result } = renderVoice({ asrSettings: providerSettings, t: (key) => key });

    await act(async () => {
      await result.current.startRecording();
    });

    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toBe('voice.noMic');
  });

  it('流式 Provider 不提供文件转写：不可用并提示改用语音模式', async () => {
    const streaming = {
      providerId: 'asr-1',
      kind: 'streaming',
      capabilities: { interimResults: true, streaming: true },
      startStreaming: vi.fn(),
    } as AsrAdapter;
    const { result } = renderVoice({
      asrSettings: providerSettings,
      createFileAdapter: () => streaming,
      t: (key) => key,
    });

    // 保留麦克风入口，点击时明确提示类型不支持听写，而不是静默消失
    expect(result.current.voiceAvailable).toBe(true);
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toBe('voice.asrProviderUnavailable');
  });

  it('没有 mediaDevices 时文件 Provider 不可用', () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    const { result } = renderVoice({ asrSettings: providerSettings });
    expect(result.current.voiceAvailable).toBe(false);
  });

  it('clearError 恢复 idle', async () => {
    const { result, browser } = renderVoice();
    await act(async () => {
      await result.current.startRecording();
    });
    act(() => {
      browser.handlers?.onError?.(new BrowserSpeechError('network', 'offline'));
    });
    act(() => result.current.clearError());
    expect(result.current.voiceState).toBe('idle');
    expect(result.current.errorMessage).toBeNull();
  });


  it('在线识别同意后，本机语言包缺失时回退浏览器在线识别', async () => {
    const local = new FakeBrowserAdapter();
    local.start.mockRejectedValueOnce(
      new BrowserSpeechError('language-pack-required', 'need pack'),
    );
    const online = new FakeBrowserAdapter();
    const createBrowserAdapter = vi.fn((options?: { processLocally?: boolean }) =>
      options?.processLocally === false ? online : local,
    );
    const { result } = renderVoice({
      asrSettings: { ...browserSettings, browserOnlineConsent: true },
      createBrowserAdapter: createBrowserAdapter as never,
    });

    await act(async () => {
      await result.current.startRecording();
    });

    expect(result.current.voiceState).toBe('recording');
    expect(online.start).toHaveBeenCalledTimes(1);
    expect(createBrowserAdapter).toHaveBeenCalledWith({ processLocally: false });
  });

  it('未同意在线识别时本机不可用直接报错，不静默降级', async () => {
    const local = new FakeBrowserAdapter();
    local.start.mockRejectedValueOnce(
      new BrowserSpeechError('language-pack-required', 'need pack'),
    );
    const createBrowserAdapter = vi.fn(() => local);
    const { result } = renderVoice({
      asrSettings: browserSettings,
      createBrowserAdapter: createBrowserAdapter as never,
      t: (key) => key,
    });

    await act(async () => {
      await result.current.startRecording();
    });

    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toBe('asr.errors.languagePackRequired');
    expect(createBrowserAdapter).not.toHaveBeenCalledWith({ processLocally: false });
  });

  it('请求麦克风期间取消会归还已获得的音频流', async () => {
    let resolveStream: ((stream: unknown) => void) | undefined;
    mockGetUserMedia.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStream = resolve;
      }),
    );
    const { result } = renderVoice({ asrSettings: providerSettings });

    let starting: Promise<void> | undefined;
    act(() => {
      starting = result.current.startRecording();
    });
    act(() => result.current.cancelRecording());
    resolveStream?.(mockStream);
    await act(async () => {
      await starting;
    });

    expect(mockTrackStop).toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
  });

  it('转写中取消会中止请求并忽略迟到的结果', async () => {
    let observedSignal: AbortSignal | undefined;
    const transcribeFile = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<{ text: string }>((_, reject) => {
          observedSignal = signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = fakeFileAdapter(transcribeFile);
    const { result, onTranscribed } = renderVoice({
      asrSettings: providerSettings,
      createFileAdapter: () => pending,
    });

    await act(async () => {
      await result.current.startRecording();
    });
    act(() => result.current.stopRecording());
    act(() => result.current.cancelRecording());

    expect(observedSignal?.aborted).toBe(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(onTranscribed).not.toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
  });

  it('取消后迟到的成功转写不会写回输入框', async () => {
    let resolveTranscribe: ((value: { text: string }) => void) | undefined;
    const transcribeFile = vi.fn(
      () =>
        new Promise<{ text: string }>((resolve) => {
          resolveTranscribe = resolve;
        }),
    );
    const pending = fakeFileAdapter(transcribeFile);
    const { result, onTranscribed } = renderVoice({
      asrSettings: providerSettings,
      createFileAdapter: () => pending,
    });

    await act(async () => {
      await result.current.startRecording();
    });
    act(() => result.current.stopRecording());
    act(() => result.current.cancelRecording());

    resolveTranscribe?.({ text: 'too late' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(onTranscribed).not.toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
  });

  it('卸载时取消识别并释放麦克风', async () => {
    const { result, browser, unmount } = renderVoice();
    await act(async () => {
      await result.current.startRecording();
    });
    unmount();
    expect(browser.cancel).toHaveBeenCalled();
  });
});
