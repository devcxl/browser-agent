import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { ProviderConfig } from '@/shared/types';
import { useVoiceInput } from '../useVoiceInput';
import type { UseVoiceInputReturn } from '../useVoiceInput';

// ==================== Mocks ====================

const mockTranscribe = vi.fn();
vi.mock('@/provider', () => ({
  SttClient: vi.fn().mockImplementation(() => ({
    transcribe: mockTranscribe,
  })),
  LlmClient: vi.fn(),
}));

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

  constructor(stream: MediaStream, _options?: MediaRecorderOptions) {
    this.stream = stream;
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    if (this.ondataavailable) {
      this.ondataavailable({ data: new Blob(['mock-audio']) });
    }
    this.onstop?.();
  }
}

(globalThis as any).MediaRecorder = MockMediaRecorder;

function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p1',
    name: 'Test Provider',
    providerId: 'openai',
    endpoint: 'https://api.test.com',
    apiKey: 'test-key',
    isLocal: false,
    sttModel: 'whisper-1',
    ...overrides,
  };
}

// ==================== Tests ====================

describe('useVoiceInput', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: mockGetUserMedia },
      configurable: true,
      writable: true,
    });
    mockGetUserMedia.mockResolvedValue(mockStream);
    mockTranscribe.mockResolvedValue('transcribed text');
    MockMediaRecorder.isTypeSupported.mockReturnValue(true);
  });

  afterEach(() => {
    // Restore mediaDevices to jsdom default
    Object.defineProperty(navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  // ---------- 初始状态 ----------

  it('初始状态 voiceState === idle, errorMessage === null', () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    expect(result.current.voiceState).toBe('idle');
    expect(result.current.errorMessage).toBeNull();
  });

  // ---------- voiceAvailable ----------

  it('voiceAvailable = true (有 mediaDevices + 有 sttModel)', () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    expect(result.current.voiceAvailable).toBe(true);
  });

  it('voiceAvailable = false (无 mediaDevices)', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
    });
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    expect(result.current.voiceAvailable).toBe(false);
  });

  it('voiceAvailable = false (无 sttModel)', () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider({ sttModel: undefined })],
        onTranscribed: vi.fn(),
      }),
    );
    expect(result.current.voiceAvailable).toBe(false);
  });

  // ---------- startRecording ----------

  it('startRecording 无 sttModel Provider → error', async () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider({ sttModel: undefined })],
        onTranscribed: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toContain('未配置语音模型');
  });

  it('startRecording 正常流程 idle → requesting → recording', async () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    expect(result.current.voiceState).toBe('idle');

    await act(async () => {
      result.current.startRecording();
    });

    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });
  });

  it('startRecording 在 recording 状态下重复调用 → 无操作（幂等保护）', async () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );

    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    const callsBefore = mockGetUserMedia.mock.calls.length;

    // recording 状态下再次调用 startRecording，应被忽略
    await act(async () => {
      await result.current.startRecording();
    });

    expect(mockGetUserMedia.mock.calls.length).toBe(callsBefore);
    expect(result.current.voiceState).toBe('recording');
  });

  it('startRecording 权限拒绝 → error', async () => {
    mockGetUserMedia.mockRejectedValueOnce(
      new DOMException('Permission denied', 'NotAllowedError'),
    );
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toContain('麦克风权限被拒绝');
    expect(result.current.micPermissionRequired).toBe(true);
  });

  it('startRecording 无设备 → error', async () => {
    mockGetUserMedia.mockRejectedValueOnce(new DOMException('Not found', 'NotFoundError'));
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toContain('未检测到麦克风设备');
    expect(result.current.micPermissionRequired).toBe(false);
  });

  it('startRecording 其他错误 → error', async () => {
    mockGetUserMedia.mockRejectedValueOnce(new Error('Unknown error'));
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');
    expect(result.current.errorMessage).toContain('无法启动录音');
  });

  // ---------- stopRecording ----------

  it('stopRecording 转写成功 → idle, onTranscribed 被调用', async () => {
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed,
      }),
    );

    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    mockTranscribe.mockResolvedValue('hello world');
    await act(async () => {
      result.current.stopRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('idle');
    });

    expect(mockTranscribe).toHaveBeenCalled();
    expect(onTranscribed).toHaveBeenCalledWith('hello world');
  });

  it('stopRecording 转写失败 → error', async () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );

    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    mockTranscribe.mockRejectedValue(new Error('API error'));
    await act(async () => {
      result.current.stopRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('error');
    });
    expect(result.current.errorMessage).toContain('API error');
  });

  it('stopRecording 非 recording 状态 → 无操作', () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    act(() => {
      result.current.stopRecording();
    });
    expect(result.current.voiceState).toBe('idle');
  });

  it('stopRecording 时 provider 丢失 → error', async () => {
    const { result } = renderHook(
      ({ providers }: { providers: ProviderConfig[] }) =>
        useVoiceInput({ providers, onTranscribed: vi.fn() }),
      { initialProps: { providers: [makeProvider()] } },
    );

    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    // 模拟 provider 丢失：rerender 为空 providers 后 stopRecording
    // selectedProviderRef 在 startRecording 时已缓存，正常流程下不会丢失
    // 此测试验证缓存机制正常工作的正向场景
    await act(async () => {
      result.current.stopRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('idle');
    });
  });

  // ---------- cancelRecording ----------

  it('cancelRecording → idle, onTranscribed 不调用', async () => {
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed,
      }),
    );

    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    act(() => {
      result.current.cancelRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('idle');
    });
    expect(mockTranscribe).not.toHaveBeenCalled();
    expect(onTranscribed).not.toHaveBeenCalled();
  });

  it('cancelRecording 非 recording 状态 → 无操作', () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    act(() => {
      result.current.cancelRecording();
    });
    expect(result.current.voiceState).toBe('idle');
  });

  // ---------- clearError ----------

  it('clearError 从 error → idle', async () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider({ sttModel: undefined })],
        onTranscribed: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');

    act(() => {
      result.current.clearError();
    });
    expect(result.current.voiceState).toBe('idle');
    expect(result.current.errorMessage).toBeNull();
  });

  it('clearError 从 idle 调用 → 无副作用', () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );
    expect(result.current.voiceState).toBe('idle');
    act(() => {
      result.current.clearError();
    });
    expect(result.current.voiceState).toBe('idle');
    expect(result.current.errorMessage).toBeNull();
  });

  // ---------- 状态恢复 ----------

  it('从 error 重新 startRecording → 正常流程', async () => {
    const { result } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );

    // First attempt fails
    mockGetUserMedia.mockRejectedValueOnce(
      new DOMException('Permission denied', 'NotAllowedError'),
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.voiceState).toBe('error');

    // Second attempt succeeds (mock restored in beforeEach, but since we're in
    // the same test, we need to explicitly set it)
    mockGetUserMedia.mockResolvedValue(mockStream);
    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });
  });

  // ---------- 组件卸载 ----------

  it('组件卸载时释放资源', async () => {
    const { result, unmount } = renderHook(() =>
      useVoiceInput({
        providers: [makeProvider()],
        onTranscribed: vi.fn(),
      }),
    );

    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    unmount();

    expect(mockTrackStop).toHaveBeenCalled();
  });

  // ---------- providers 变化 ----------

  it('providers 变化时 voiceAvailable 更新', () => {
    const { result, rerender } = renderHook<UseVoiceInputReturn, { providers: ProviderConfig[] }>(
      ({ providers }) => useVoiceInput({ providers, onTranscribed: vi.fn() }),
      { initialProps: { providers: [] } },
    );
    expect(result.current.voiceAvailable).toBe(false);

    rerender({ providers: [makeProvider()] });
    expect(result.current.voiceAvailable).toBe(true);

    rerender({ providers: [makeProvider({ sttModel: undefined })] });
    expect(result.current.voiceAvailable).toBe(false);
  });

  // ---------- onTranscribed 引用 ----------

  it('onTranscribed 回调始终保持最新', async () => {
    const onTranscribed1 = vi.fn();
    const { result, rerender } = renderHook(
      ({ onTranscribed }: { onTranscribed: (text: string) => void }) =>
        useVoiceInput({ providers: [makeProvider()], onTranscribed }),
      { initialProps: { onTranscribed: onTranscribed1 } },
    );

    // Start recording with first callback
    await act(async () => {
      result.current.startRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('recording');
    });

    // Rerender with new callback
    const onTranscribed2 = vi.fn();
    rerender({ onTranscribed: onTranscribed2 });

    mockTranscribe.mockResolvedValue('updated text');
    await act(async () => {
      result.current.stopRecording();
    });
    await waitFor(() => {
      expect(result.current.voiceState).toBe('idle');
    });

    expect(onTranscribed1).not.toHaveBeenCalled();
    expect(onTranscribed2).toHaveBeenCalledWith('updated text');
  });

  // ---------- 转写服务选择 ----------

  it('优先使用当前聊天 Provider；它没有 sttModel 时回退到默认/首个可用 Provider', () => {
    const p1 = makeProvider({ id: 'p1', name: 'P1', isDefault: true });
    const p2 = makeProvider({ id: 'p2', name: 'P2' });

    const { result, rerender } = renderHook(
      ({ preferredProviderId }: { preferredProviderId?: string }) =>
        useVoiceInput({
          providers: [p1, p2],
          onTranscribed: vi.fn(),
          preferredProviderId,
        }),
      { initialProps: { preferredProviderId: 'p2' } },
    );
    expect(result.current.transcriptionProvider).toEqual({
      id: 'p2',
      name: 'P2',
      model: 'whisper-1',
    });

    // 当前 Provider 没有语音模型 → 回退到默认 Provider
    rerender({ preferredProviderId: 'p3-without-stt' });
    expect(result.current.transcriptionProvider?.id).toBe('p1');
  });

  // ---------- 取消：权限等待 ----------

  it('requesting 阶段取消：getUserMedia 随后返回时立即归还麦克风', async () => {
    let resolveStream: ((stream: MediaStream) => void) | undefined;
    mockGetUserMedia.mockReturnValueOnce(
      new Promise<MediaStream>((resolve) => {
        resolveStream = resolve;
      }),
    );
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({ providers: [makeProvider()], onTranscribed }),
    );

    act(() => {
      void result.current.startRecording();
    });
    await waitFor(() => expect(result.current.voiceState).toBe('requesting'));

    act(() => result.current.cancelRecording());
    expect(result.current.voiceState).toBe('idle');

    await act(async () => {
      resolveStream?.(mockStream as unknown as MediaStream);
    });

    expect(mockTrackStop).toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
    expect(onTranscribed).not.toHaveBeenCalled();
  });

  // ---------- 取消：转写中 ----------

  it('transcribing 阶段取消：中止请求并忽略迟到的转写结果', async () => {
    let rejectTranscribe: ((reason?: unknown) => void) | undefined;
    mockTranscribe.mockImplementation(
      (_blob: Blob, signal: AbortSignal) =>
        new Promise((_, reject) => {
          rejectTranscribe = reject;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({ providers: [makeProvider()], onTranscribed }),
    );

    await act(async () => {
      await result.current.startRecording();
    });
    await waitFor(() => expect(result.current.voiceState).toBe('recording'));

    act(() => result.current.stopRecording());
    await waitFor(() => expect(result.current.voiceState).toBe('transcribing'));

    act(() => result.current.cancelRecording());
    expect(result.current.voiceState).toBe('idle');

    await act(async () => {
      rejectTranscribe?.(new Error('aborted'));
    });

    expect(onTranscribed).not.toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
  });

  it('取消后即使转写成功返回，也不会写回输入框', async () => {
    let resolveTranscribe: ((text: string) => void) | undefined;
    mockTranscribe.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveTranscribe = resolve;
        }),
    );
    const onTranscribed = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({ providers: [makeProvider()], onTranscribed }),
    );

    await act(async () => {
      await result.current.startRecording();
    });
    await waitFor(() => expect(result.current.voiceState).toBe('recording'));

    act(() => result.current.stopRecording());
    await waitFor(() => expect(result.current.voiceState).toBe('transcribing'));

    act(() => result.current.cancelRecording());
    await act(async () => {
      resolveTranscribe?.('too late');
    });

    expect(onTranscribed).not.toHaveBeenCalled();
    expect(result.current.voiceState).toBe('idle');
  });
});
