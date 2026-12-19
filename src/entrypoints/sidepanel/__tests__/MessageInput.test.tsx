import React from 'react';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageInput } from '../components/MessageInput';
import { mockBrowserStorage } from './test-utils';
import type { UseVoiceInputReturn } from '../hooks/useVoiceInput';
import type { ProviderConfig } from '@/shared/types';
import type { AsrSettings } from '@/shared/types/asr';
import { DEFAULT_ASR_SETTINGS } from '@/shared/asr-settings';

// ── Module-level mocks (vi.mock is hoisted above imports) ──

beforeEach(() => {
  mockBrowserStorage();
});

const mockUseVoiceInput = vi.fn();
const voiceOptionsHolder = vi.hoisted(() => ({
  current: null as { asrSettings: AsrSettings } | null,
}));
const mockOpenMicPermissionPage = vi.hoisted(() => vi.fn().mockResolvedValue(1));
vi.mock('@/shared/mic-permission', () => ({
  openMicPermissionPage: () => mockOpenMicPermissionPage(),
}));
vi.mock('../hooks/useVoiceInput', () => ({
  useVoiceInput: (options: { asrSettings: AsrSettings; onTranscribed: (text: string) => void }) => {
    voiceOptionsHolder.current = options;
    const result = mockUseVoiceInput();
    (result as UseVoiceInputReturn & { __onTranscribed: (text: string) => void }).__onTranscribed =
      options.onTranscribed;
    return result;
  },
}));

// ── Helpers ──

function defaultMock(): UseVoiceInputReturn {
  return {
    voiceState: 'idle',
    errorMessage: null,
    voiceAvailable: true,
    transcriptionProvider: { id: 'p1', name: 'Test Provider', model: 'whisper-1' },
    startRecording: vi.fn().mockResolvedValue(undefined),
    stopRecording: vi.fn(),
    cancelRecording: vi.fn(),
    clearError: vi.fn(),
  };
}

function getLatestMockReturn(): UseVoiceInputReturn & { __onTranscribed: (text: string) => void } {
  return mockUseVoiceInput.mock.results[mockUseVoiceInput.mock.results.length - 1]!.value;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const EMPTY_PROVIDERS: ProviderConfig[] = [];

/** 模型未配置 limit.context 的 Provider（用于模型选择与思考能力用例） */
const PROVIDER_NO_CONTEXT_LIMIT: ProviderConfig = {
  id: 'local',
  name: 'Local Gateway',
  apiKey: '',
  isLocal: true,
  models: {
    chat: { id: 'chat', name: 'Chat' },
  },
  defaultModelId: 'chat',
};

function wrappedRender(ui: React.ReactElement) {
  const utils = render(ui);
  return {
    ...utils,
    // rerender 会替换整个渲染树，需手动指定
    rerender: (nextUi: React.ReactElement) => utils.rerender(nextUi),
  };
}

describe('MessageInput', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseVoiceInput.mockReturnValue(defaultMock());
  });

  function renderInput(overrides: Partial<React.ComponentProps<typeof MessageInput>> = {}) {
    return wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        {...overrides}
      />,
    );
  }

  it('聊天输入框不再渲染只读开关或下次运行提示', () => {
    renderInput({ isRunning: true });
    expect(screen.queryByTestId('read-only-toggle')).toBeNull();
    expect(screen.queryByTestId('read-only-next-run')).toBeNull();
    expect(screen.queryByText('只读中')).toBeNull();
    expect(screen.queryByText('只读关')).toBeNull();
  });

  // ── 现有测试（适配 providers prop） ──

  it('sends text on button click', async () => {
    const onSend = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const input = screen.getByTestId('message-input');
    const sendBtn = screen.getByTestId('send-button');

    await userEvent.type(input, 'hello');
    await userEvent.click(sendBtn);

    expect(onSend).toHaveBeenCalledWith('hello');
  });

  it('sends text on Enter key', async () => {
    const onSend = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const input = screen.getByTestId('message-input');
    await userEvent.type(input, 'test message{Enter}');

    expect(onSend).toHaveBeenCalledWith('test message');
  });

  it('does not send empty input', async () => {
    const onSend = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const sendBtn = screen.getByTestId('send-button');
    await userEvent.click(sendBtn);

    expect(onSend).not.toHaveBeenCalled();
  });

  it('does not send whitespace-only input', async () => {
    const onSend = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const input = screen.getByTestId('message-input');
    await userEvent.type(input, '   ');
    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).not.toHaveBeenCalled();
  });

  it('shows abort button when running', () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={true}
        isRunning={true}
        providers={EMPTY_PROVIDERS}
      />,
    );

    expect(screen.getByTestId('abort-button')).toBeDefined();
    expect(screen.queryByTestId('send-button')).toBeNull();
  });

  it('calls onAbort when abort button clicked', async () => {
    const onAbort = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={onAbort}
        disabled={true}
        isRunning={true}
        providers={EMPTY_PROVIDERS}
      />,
    );

    await userEvent.click(screen.getByTestId('abort-button'));
    expect(onAbort).toHaveBeenCalledOnce();
  });

  it('clears input after sending', async () => {
    const onSend = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const input = screen.getByTestId('message-input') as HTMLTextAreaElement;
    await userEvent.type(input, 'hello{Enter}');

    expect(input.value).toBe('');
  });

  // ── 新增测试：voiceAvailable 相关 ──

  it('voiceAvailable === false 时不渲染麦克风按钮', () => {
    mockUseVoiceInput.mockReturnValue({ ...defaultMock(), voiceAvailable: false });
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    expect(screen.queryByTestId('mic-button')).toBeNull();
  });

  it('idle 状态显示麦克风按钮，点击调用 startRecording', async () => {
    const startRecording = vi.fn().mockResolvedValue(undefined);
    mockUseVoiceInput.mockReturnValue({ ...defaultMock(), startRecording });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const btn = screen.getByTestId('mic-button');
    expect(btn).toBeDefined();
    await userEvent.click(btn);
    expect(startRecording).toHaveBeenCalledOnce();
  });

  it('recording 状态显示红色指示，点击调用 stopRecording', async () => {
    const stopRecording = vi.fn();
    mockUseVoiceInput.mockReturnValue({ ...defaultMock(), voiceState: 'recording', stopRecording });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const btn = screen.getByTestId('mic-button');
    await userEvent.click(btn);
    expect(stopRecording).toHaveBeenCalledOnce();
  });

  it('transcribing 状态可取消转写', async () => {
    const cancelRecording = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'transcribing',
      cancelRecording,
    });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const btn = screen.getByTestId('mic-button');
    expect(btn.tagName).toBe('BUTTON');
    await userEvent.click(btn);
    expect(cancelRecording).toHaveBeenCalledOnce();
  });

  it('error 状态显示警告图标，点击调用 clearError', async () => {
    const clearError = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'error',
      errorMessage: '测试错误',
      clearError,
    });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const btn = screen.getByTestId('mic-button');
    expect(btn.getAttribute('title')).toContain('测试错误');
    await userEvent.click(btn);
    expect(clearError).toHaveBeenCalledOnce();
  });

  it('转写成功后文本追加到 textarea', async () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const input = screen.getByTestId('message-input') as HTMLTextAreaElement;
    await userEvent.type(input, 'hello');

    const mockReturn = getLatestMockReturn();
    act(() => {
      mockReturn.__onTranscribed('world');
    });

    expect(input.value).toBe('hello world');
  });

  it('disabled 为 true 时麦克风按钮也 disabled', () => {
    mockUseVoiceInput.mockReturnValue(defaultMock());

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={true}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const btn = screen.getByTestId('mic-button');
    expect(btn).toBeDisabled();
  });

  it('requesting 状态显示 spinner 且可取消权限等待', async () => {
    const cancelRecording = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'requesting',
      cancelRecording,
    });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const btn = screen.getByTestId('mic-button');
    expect(btn.tagName).toBe('BUTTON');
    await userEvent.click(btn);
    expect(cancelRecording).toHaveBeenCalledOnce();
  });

  it('进行中时明确展示转写服务，并可从状态条取消', async () => {
    const cancelRecording = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'recording',
      cancelRecording,
    });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const status = screen.getByTestId('voice-status');
    expect(status.textContent).toContain('Test Provider');
    expect(status.textContent).toContain('whisper-1');
    await userEvent.click(within(status).getByRole('button', { name: '取消语音输入' }));
    expect(cancelRecording).toHaveBeenCalledOnce();
  });

  it('语音失败时显示可见的错误提示并可关闭', async () => {
    const clearError = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'error',
      errorMessage: '转写失败：网络错误',
      clearError,
    });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const alert = screen.getByTestId('voice-error');
    expect(alert.textContent).toContain('转写失败：网络错误');
    await userEvent.click(within(alert).getByRole('button', { name: '关闭' }));
    expect(clearError).toHaveBeenCalledOnce();
  });

  it('麦克风权限被拒时提供权限引导入口', async () => {
    mockOpenMicPermissionPage.mockClear();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'error',
      errorMessage: '麦克风权限被拒绝',
      micPermissionRequired: true,
      clearError: vi.fn(),
    });

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    await userEvent.click(screen.getByTestId('voice-permission-guide'));
    expect(mockOpenMicPermissionPage).toHaveBeenCalledOnce();
  });

  it('录音中点击发送按钮仍可正常发送', async () => {
    const onSend = vi.fn();
    mockUseVoiceInput.mockReturnValue({ ...defaultMock(), voiceState: 'recording' });

    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    const input = screen.getByTestId('message-input');
    await userEvent.type(input, 'hello during recording');
    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('hello during recording');
  });

  it('按当前 Provider 的模型能力显示思考等级', async () => {
    const provider: ProviderConfig = {
      id: 'local',
      name: 'Local Gateway',
      apiKey: '',
      isLocal: true,
      models: {
        qwen: {
          id: 'qwen',
          name: 'Qwen',
          limit: { context: 32768, output: 8192 },
          reasoning: true,
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'high',
        },
      },
      defaultModelId: 'qwen',
    };
    const onReasoningEffortChange = vi.fn();

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[provider]}
        selectedProviderId="local"
        selectedModelId="qwen"
        reasoningEffort="high"
        onReasoningEffortChange={onReasoningEffortChange}
      />,
    );

    // 单触发器显示「厂商 · 模型」
    const trigger = screen.getByTestId('model-picker-trigger');
    expect(trigger).toHaveTextContent('Local Gateway');
    expect(trigger).toHaveTextContent('Qwen');
    expect(screen.queryByTestId('provider-select')).toBeNull();
    expect(screen.queryByTestId('model-select')).toBeNull();
    expect(screen.queryByTestId('reasoning-select')).toBeNull();
    expect(screen.queryByTestId('model-picker-popover')).toBeNull();

    await userEvent.click(trigger);
    expect(screen.getByTestId('model-picker-popover')).toBeInTheDocument();
    expect(screen.getByTestId('model-option-local-qwen')).toHaveTextContent('Qwen');

    // 推理强度在弹层底部，以中文人话档位展示
    expect(screen.getByTestId('reasoning-picker-section')).toBeInTheDocument();
    expect(screen.getByTestId('reasoning-current')).toHaveTextContent('高');
    expect(screen.getByTestId('reasoning-option-off')).toHaveTextContent('关闭');
    expect(screen.getByTestId('reasoning-option-low')).toHaveTextContent('低');
    expect(screen.getByTestId('reasoning-option-high')).toHaveTextContent('高');
    expect(screen.queryByTestId('reasoning-option-medium')).toBeNull();
    expect(screen.getByTestId('reasoning-option-high')).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByTestId('reasoning-option-low'));
    expect(onReasoningEffortChange).toHaveBeenCalledWith('low');
  });

  it('模型未配置思考等级时不显示推理强度区与旧占位标签', async () => {
    const provider: ProviderConfig = {
      id: 'local',
      name: 'Local Gateway',
      apiKey: '',
      isLocal: true,
      models: {
        chat: { id: 'chat', name: 'Chat', limit: { context: 32768, output: 8192 } },
      },
      defaultModelId: 'chat',
    };

    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[provider]}
        selectedProviderId="local"
        selectedModelId="chat"
        onReasoningEffortChange={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('reasoning-unsupported')).toBeNull();
    expect(screen.queryByText('Think: Unsupported')).toBeNull();

    await userEvent.click(screen.getByTestId('model-picker-trigger'));
    expect(screen.queryByTestId('reasoning-picker-section')).toBeNull();
    expect(screen.queryByTestId('reasoning-option-off')).toBeNull();
  });

  it('模型选择弹层按厂商分组并支持跨厂商切换', async () => {
    const onSelectProviderModel = vi.fn();
    const onSelectModel = vi.fn();
    const first: ProviderConfig = {
      id: 'p1',
      name: 'DeepSeek',
      apiKey: '',
      isLocal: false,
      models: { m1: { id: 'm1', name: 'DeepSeek V4' } },
      defaultModelId: 'm1',
    };
    const second: ProviderConfig = {
      id: 'p2',
      name: 'OpenAI',
      apiKey: '',
      isLocal: false,
      models: { m2: { id: 'm2', name: 'GPT-5' } },
      defaultModelId: 'm2',
    };
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[first, second]}
        selectedProviderId="p1"
        selectedModelId="m1"
        onSelectProvider={vi.fn()}
        onSelectModel={onSelectModel}
        onSelectProviderModel={onSelectProviderModel}
      />,
    );

    const trigger = screen.getByTestId('model-picker-trigger');
    expect(trigger).toHaveTextContent('DeepSeek');
    expect(trigger).toHaveTextContent('DeepSeek V4');
    expect(trigger).toHaveAttribute('title', 'DeepSeek · DeepSeek V4');

    await userEvent.click(trigger);
    expect(screen.getByTestId('model-picker-popover')).toHaveTextContent('OpenAI');
    await userEvent.click(screen.getByTestId('model-option-p2-m2'));
    expect(onSelectProviderModel).toHaveBeenCalledWith('p2', 'm2');
    expect(onSelectModel).not.toHaveBeenCalled();
    // 目标模型不支持推理：选择后关闭弹层
    expect(screen.queryByTestId('model-picker-popover')).toBeNull();

    await userEvent.click(trigger);
    await userEvent.click(screen.getByTestId('model-option-p1-m1'));
    expect(onSelectModel).toHaveBeenCalledWith('m1');

    // 点击外部与 Escape 关闭弹层
    await userEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('model-picker-popover')).toBeNull();
    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('model-picker-popover')).toBeNull();
  });

  it('模型选择弹层支持键盘上下/Home/End/Enter/Escape 操作', async () => {
    const onSelectModel = vi.fn();
    const provider: ProviderConfig = {
      id: 'p1',
      name: 'DeepSeek',
      apiKey: '',
      isLocal: false,
      models: {
        a: { id: 'a', name: 'Model A' },
        b: { id: 'b', name: 'Model B' },
      },
      defaultModelId: 'a',
    };
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[provider]}
        selectedProviderId="p1"
        selectedModelId="a"
        onSelectModel={onSelectModel}
      />,
    );

    const trigger = screen.getByTestId('model-picker-trigger');
    trigger.focus();
    await userEvent.keyboard('{ArrowDown}');
    const popover = screen.getByTestId('model-picker-popover');
    expect(popover).toBeInTheDocument();
    // 打开后聚焦当前选中模型；向下移动到下一个模型并回车选择
    expect(screen.getByTestId('model-option-p1-a')).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByTestId('model-option-p1-b')).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(screen.getByTestId('model-option-p1-b')).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(screen.getByTestId('model-option-p1-a')).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}');
    expect(screen.getByTestId('model-option-p1-b')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onSelectModel).toHaveBeenCalledWith('b');
    expect(screen.queryByTestId('model-picker-popover')).toBeNull();
  });

  it('没有可用模型时弹层展示未配置模型提示', async () => {
    const provider: ProviderConfig = {
      id: 'empty',
      name: 'Empty Provider',
      apiKey: '',
      isLocal: false,
      models: {},
    };
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[provider]}
        selectedProviderId="empty"
        selectedModelId=""
      />,
    );

    expect(screen.getByTestId('model-picker-trigger')).toHaveTextContent('Empty Provider');
    expect(screen.getByTestId('model-picker-trigger')).toHaveTextContent('未配置模型');
    await userEvent.click(screen.getByTestId('model-picker-trigger'));
    expect(screen.getByTestId('model-picker-popover')).toHaveTextContent('未配置模型');
  });

  // ── 单一语音入口（语音输入 + 语音对话菜单） ──

  it('点击主麦克风开始听写前通知关闭语音对话面板', async () => {
    const startRecording = vi.fn().mockResolvedValue(undefined);
    const onVoiceInputStart = vi.fn();
    mockUseVoiceInput.mockReturnValue({ ...defaultMock(), startRecording });
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        onVoiceInputStart={onVoiceInputStart}
      />,
    );

    await userEvent.click(screen.getByTestId('mic-button'));
    expect(onVoiceInputStart).toHaveBeenCalledOnce();
    expect(startRecording).toHaveBeenCalledOnce();
  });

  it('未提供语音对话时只渲染主麦克风，不显示下拉入口', () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );
    expect(screen.getByTestId('mic-button')).toBeInTheDocument();
    expect(screen.queryByTestId('voice-menu-button')).toBeNull();
  });

  it('小箭头菜单打开「语音对话」，选择时取消进行中的听写且不自动开始监听', async () => {
    const cancelRecording = vi.fn();
    const startRecording = vi.fn();
    const onOpenVoiceConversation = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'recording',
      cancelRecording,
      startRecording,
    });
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        onOpenVoiceConversation={onOpenVoiceConversation}
      />,
    );

    const menuButton = screen.getByTestId('voice-menu-button');
    expect(menuButton).toHaveAttribute('aria-label', '语音选项');
    await userEvent.click(menuButton);
    const menu = screen.getByTestId('voice-menu');
    expect(menu).toHaveTextContent('语音对话');
    expect(menu).toHaveTextContent('实时听与说，自动朗读回复');

    await userEvent.click(screen.getByTestId('voice-conversation-option'));
    expect(cancelRecording).toHaveBeenCalledOnce();
    expect(onOpenVoiceConversation).toHaveBeenCalledOnce();
    expect(startRecording).not.toHaveBeenCalled();
    expect(screen.queryByTestId('voice-menu')).toBeNull();
  });

  it('听写不可用但语音对话可用时保留降级入口', async () => {
    const onOpenVoiceConversation = vi.fn();
    mockUseVoiceInput.mockReturnValue({ ...defaultMock(), voiceAvailable: false });
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        onOpenVoiceConversation={onOpenVoiceConversation}
      />,
    );

    expect(screen.queryByTestId('mic-button')).toBeNull();
    const trigger = screen.getByTestId('voice-conversation-trigger');
    expect(trigger).toHaveAttribute('aria-label', '语音对话');
    await userEvent.click(trigger);
    await userEvent.click(screen.getByTestId('voice-conversation-option'));
    expect(onOpenVoiceConversation).toHaveBeenCalledOnce();
  });

  it('语音菜单支持点击外部与 Escape 关闭', async () => {
    const onOpenVoiceConversation = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        onOpenVoiceConversation={onOpenVoiceConversation}
      />,
    );

    await userEvent.click(screen.getByTestId('voice-menu-button'));
    expect(screen.getByTestId('voice-menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('voice-menu')).toBeNull();

    await userEvent.click(screen.getByTestId('voice-menu-button'));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('voice-menu')).toBeNull();
    expect(onOpenVoiceConversation).not.toHaveBeenCalled();
  });

  it('非操作端（canControl=false）时语音入口禁用，录制中仍可停止', async () => {
    const stopRecording = vi.fn();
    mockUseVoiceInput.mockReturnValue({
      ...defaultMock(),
      voiceState: 'recording',
      stopRecording,
    });
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        canControl={false}
        providers={EMPTY_PROVIDERS}
        onOpenVoiceConversation={vi.fn()}
      />,
    );
    // 录制中允许停止/取消，不再受控制权影响
    await userEvent.click(screen.getByTestId('mic-button'));
    expect(stopRecording).toHaveBeenCalledOnce();
    // 菜单入口在非操作端禁用
    expect(screen.getByTestId('voice-menu-button')).toBeDisabled();
  });

  it('disabled 时主麦克风与语音菜单入口禁用', () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        onOpenVoiceConversation={vi.fn()}
      />,
    );
    expect(screen.getByTestId('mic-button')).toBeDisabled();
    expect(screen.getByTestId('voice-menu-button')).toBeDisabled();
  });

  // ── 消息队列（运行中可输入，入队提示） ──

  it('运行中输入框可用且占位提示切换为排队文案', () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning
        providers={[PROVIDER_NO_CONTEXT_LIMIT]}
        selectedModelId="chat"
      />,
    );

    const input = screen.getByTestId('message-input') as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    // 排队占位（zh/en 视浏览器语言），不等于普通占位
    expect(
      input.placeholder === '回复生成中，新消息将排队发送…' || input.placeholder.includes('queued'),
    ).toBe(true);
  });

  it('queuedCount > 0 时显示排队提示条，为 0 时不显示', async () => {
    const { rerender } = wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning
        queuedCount={2}
        providers={[PROVIDER_NO_CONTEXT_LIMIT]}
        selectedModelId="chat"
      />,
    );
    expect(screen.getByTestId('queued-messages-chip')).toBeTruthy();

    rerender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning
        queuedCount={0}
        providers={[PROVIDER_NO_CONTEXT_LIMIT]}
        selectedModelId="chat"
      />,
    );
    await waitFor(() => expect(screen.queryByTestId('queued-messages-chip')).toBeNull());
  });

  it('查看其他会话（otherRunning）时禁用输入并提示稍后发送', () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled
        isRunning={false}
        otherRunning
        providers={[PROVIDER_NO_CONTEXT_LIMIT]}
        selectedModelId="chat"
      />,
    );

    const input = screen.getByTestId('message-input') as HTMLTextAreaElement;
    expect(input.disabled).toBe(true);
    expect(
      input.placeholder === '其他会话正在执行任务，完成后可在此发送' ||
        input.placeholder.includes('Another conversation is running'),
    ).toBe(true);
  });

  it('运行中发送消息正常回调（Enter 不再被禁用拦截）', async () => {
    const onSend = vi.fn();
    wrappedRender(
      <MessageInput
        onSend={onSend}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[PROVIDER_NO_CONTEXT_LIMIT]}
        selectedModelId="chat"
      />,
    );

    const input = screen.getByTestId('message-input');
    fireEvent.change(input, { target: { value: '排队消息' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onSend).toHaveBeenCalledWith('排队消息');
  });

  it('把 asrSettings 原样转发给 useVoiceInput', () => {
    const asrSettings: AsrSettings = {
      defaultEngine: 'provider',
      providerId: 'p1',
      providers: [{ id: 'p1', name: 'DeepSeek', kind: 'file', type: 'deepseek', apiKey: 'k' }],
    };
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        asrSettings={asrSettings}
      />,
    );

    expect(voiceOptionsHolder.current?.asrSettings).toBe(asrSettings);
  });

  it('未传 asrSettings 时回退到默认浏览器识别配置', () => {
    wrappedRender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
      />,
    );

    expect(voiceOptionsHolder.current?.asrSettings).toEqual(DEFAULT_ASR_SETTINGS);
  });
});

// ── @ 标签选择 ─────────────────────────────────────

describe('MessageInput @ 标签选择', () => {
  const TABS = [
    { id: 1, title: 'Tab One', url: 'https://one.test/' },
    { id: 2, title: 'Tab Two', url: 'https://two.test/' },
    { id: 3, title: 'Tab Three', url: 'https://three.test/' },
    { id: 4, title: 'Tab Four', url: 'https://four.test/' },
    { id: 5, title: 'Tab Five', url: 'https://five.test/' },
    { id: 6, title: 'Tab Six', url: 'https://six.test/' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseVoiceInput.mockReturnValue(defaultMock());
  });

  function renderMentionInput(overrides: Partial<React.ComponentProps<typeof MessageInput>> = {}) {
    return render(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        availableTabs={TABS}
        {...overrides}
      />,
    );
  }

  async function openPicker(onMentionOpen = vi.fn()) {
    renderMentionInput({ onMentionOpen });
    const input = screen.getByTestId('message-input');
    await userEvent.type(input, '@');
    return { input, onMentionOpen };
  }

  it('点击添加上下文按钮打开标签选择器并刷新列表', async () => {
    const onMentionOpen = vi.fn();
    renderMentionInput({ onMentionOpen });

    await userEvent.click(screen.getByTestId('add-context-button'));

    expect(onMentionOpen).toHaveBeenCalledOnce();
    expect(screen.getByTestId('mention-tab-picker')).toBeDefined();
    expect(screen.getAllByTestId('mention-tab-option')).toHaveLength(TABS.length);
  });

  it('输入 @ 打开当前窗口标签选择器并刷新列表', async () => {
    const onMentionOpen = vi.fn();
    renderMentionInput({ onMentionOpen });
    await userEvent.type(screen.getByTestId('message-input'), '@');

    expect(onMentionOpen).toHaveBeenCalledOnce();
    expect(screen.getByTestId('mention-tab-picker')).toBeDefined();
    expect(screen.getAllByTestId('mention-tab-option')).toHaveLength(TABS.length);
    expect(screen.getByText('Tab One')).toBeDefined();
  });

  it('选择标签后生成 chip，并从输入框移除触发用的 @', async () => {
    const { input } = await openPicker();
    await userEvent.click(screen.getAllByTestId('mention-tab-option')[0]!);

    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByTestId('mention-tab-chip').textContent).toContain('Tab One');
    expect(screen.queryByTestId('mention-tab-picker')).toBeNull();
  });

  it('发送时显式附带选中标签，发送后清空选择', async () => {
    const onSend = vi.fn();
    renderMentionInput({ onSend });
    const input = screen.getByTestId('message-input');

    await userEvent.type(input, '@');
    await userEvent.click(screen.getAllByTestId('mention-tab-option')[1]!);
    await userEvent.type(input, 'summarize');
    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('summarize', [TABS[1]]);
    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryAllByTestId('mention-tab-chip')).toHaveLength(0);
  });

  it('未选择标签时保持原有 onSend 语义（不附带第二个参数）', async () => {
    const onSend = vi.fn();
    renderMentionInput({ onSend });
    const input = screen.getByTestId('message-input');

    await userEvent.type(input, 'hello');
    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('hello');
    expect(onSend.mock.calls[0]).toHaveLength(1);
  });

  it('最多选择 5 个标签：达到上限后其余选项禁用并提示', async () => {
    const onSend = vi.fn();
    renderMentionInput({ onSend });
    const input = screen.getByTestId('message-input');

    for (let index = 0; index < 5; index += 1) {
      await userEvent.type(input, '@');
      await userEvent.click(screen.getAllByTestId('mention-tab-option')[index]!);
    }
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(5);

    await userEvent.type(input, '@');
    expect(screen.getByTestId('mention-limit')).toBeDefined();
    const remainingOption = screen.getAllByTestId('mention-tab-option')[0]!;
    expect((remainingOption as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(remainingOption);
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(5);
  });

  it('移除 chip 后发送不再包含该标签；全部移除后不保留隐式上下文', async () => {
    const onSend = vi.fn();
    renderMentionInput({ onSend });
    const input = screen.getByTestId('message-input');

    await userEvent.type(input, '@');
    await userEvent.click(screen.getAllByTestId('mention-tab-option')[0]!);
    await userEvent.type(input, '@');
    await userEvent.click(screen.getAllByTestId('mention-tab-option')[1]!);
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(2);

    await userEvent.click(screen.getAllByTestId('mention-tab-remove')[0]!);
    await userEvent.type(input, 'question');
    await userEvent.click(screen.getByTestId('send-button'));
    expect(onSend).toHaveBeenCalledWith('question', [TABS[1]]);

    // 发送会清空选择；重新选择一个再移除，验证「取消选择后不保留隐式上下文」。
    await userEvent.type(input, '@');
    await userEvent.click(screen.getAllByTestId('mention-tab-option')[0]!);
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);
    await userEvent.click(screen.getByTestId('mention-tab-remove'));
    await userEvent.type(input, 'again');
    await userEvent.click(screen.getByTestId('send-button'));
    expect(onSend).toHaveBeenLastCalledWith('again');
  });

  it('Escape 关闭选择器；没有标签时展示空状态', async () => {
    renderMentionInput({ availableTabs: [] });
    const input = screen.getByTestId('message-input');
    await userEvent.type(input, '@');

    expect(screen.getByTestId('mention-tabs-empty')).toBeDefined();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('mention-tab-picker')).toBeNull();
  });

  it('继续输入普通文本会收起选择器', async () => {
    const { input } = await openPicker();
    await userEvent.type(input, 'x');
    expect(screen.queryByTestId('mention-tab-picker')).toBeNull();
  });
});

// ── 会话级草稿（受控输入）────────────────────────────

describe('MessageInput 会话草稿', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseVoiceInput.mockReturnValue(defaultMock());
  });

  function renderDraftInput(overrides: Partial<React.ComponentProps<typeof MessageInput>> = {}) {
    return render(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        {...overrides}
      />,
    );
  }

  function inputValue(): string {
    return (screen.getByTestId('message-input') as HTMLTextAreaElement).value;
  }

  it('受控 draft 展示父组件提供的草稿', () => {
    renderDraftInput({ draft: '上次没发完' });
    expect(inputValue()).toBe('上次没发完');
  });

  it('draft 随会话切换变化时同步输入框', () => {
    const { rerender } = renderDraftInput({ draft: '甲的草稿' });
    expect(inputValue()).toBe('甲的草稿');

    rerender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        draft="乙的草稿"
      />,
    );
    expect(inputValue()).toBe('乙的草稿');
  });

  it('输入时通过 onDraftChange 上报最新文本', async () => {
    const onDraftChange = vi.fn();
    renderDraftInput({ draft: '', onDraftChange });

    await userEvent.type(screen.getByTestId('message-input'), 'abc');

    expect(onDraftChange).toHaveBeenLastCalledWith('abc');
  });

  it('发送成功后清空输入并上报空草稿', async () => {
    const onSend = vi.fn().mockReturnValue(true);
    const onDraftChange = vi.fn();
    renderDraftInput({ draft: '要发送的内容', onSend, onDraftChange });

    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('要发送的内容');
    expect(onDraftChange).toHaveBeenLastCalledWith('');
    expect(inputValue()).toBe('');
  });

  it('发送未被接受时保留草稿，不清空也不上报空串', async () => {
    const onSend = vi.fn().mockReturnValue(false);
    const onDraftChange = vi.fn();
    renderDraftInput({ draft: '未被接受', onSend, onDraftChange });

    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledOnce();
    expect(inputValue()).toBe('未被接受');
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it('语音转写追加到受控草稿并上报', async () => {
    const onDraftChange = vi.fn();
    renderDraftInput({ draft: 'hello', onDraftChange });

    act(() => {
      getLatestMockReturn().__onTranscribed('world');
    });

    expect(inputValue()).toBe('hello world');
    expect(onDraftChange).toHaveBeenLastCalledWith('hello world');
  });

  it('同一 tick 的连续转写结果依次追加，不互相覆盖', () => {
    const onDraftChange = vi.fn();
    renderDraftInput({ draft: '', onDraftChange });

    act(() => {
      const voice = getLatestMockReturn();
      voice.__onTranscribed('第一段');
      voice.__onTranscribed('第二段');
    });

    expect(inputValue()).toBe('第一段 第二段');
    expect(onDraftChange).toHaveBeenLastCalledWith('第一段 第二段');
  });

  it('draftScope 变化时清空 @ 标签选择', async () => {
    const availableTabs = [{ id: 1, title: '标签一', url: 'https://one.test/' }];
    const { rerender } = renderDraftInput({ draftScope: 'c1', availableTabs });

    await userEvent.type(screen.getByTestId('message-input'), '@');
    await userEvent.click(screen.getByTestId('mention-tab-option'));
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);

    rerender(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={EMPTY_PROVIDERS}
        draftScope="c2"
        availableTabs={availableTabs}
      />,
    );

    expect(screen.queryAllByTestId('mention-tab-chip')).toHaveLength(0);
  });

  it('发送未被接受时保留已选 @ 标签', async () => {
    const availableTabs = [{ id: 1, title: '标签一', url: 'https://one.test/' }];
    const onSend = vi.fn().mockReturnValue(false);
    renderDraftInput({ draftScope: 'c1', availableTabs, onSend });

    await userEvent.type(screen.getByTestId('message-input'), '@');
    await userEvent.click(screen.getByTestId('mention-tab-option'));
    await userEvent.type(screen.getByTestId('message-input'), '问题');
    await userEvent.click(screen.getByTestId('send-button'));

    expect(onSend).toHaveBeenCalledWith('问题', [availableTabs[0]]);
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);
  });

  it('异步受理期间保留草稿与 @，受理成功后才清空', async () => {
    const pending = deferred<boolean>();
    const availableTabs = [{ id: 1, title: '标签一', url: 'https://one.test/' }];
    const onSend = vi.fn().mockReturnValue(pending.promise);
    renderDraftInput({ draft: '', availableTabs, onSend });

    await userEvent.type(screen.getByTestId('message-input'), '@');
    await userEvent.click(screen.getByTestId('mention-tab-option'));
    await userEvent.type(screen.getByTestId('message-input'), '首条问题');
    await userEvent.click(screen.getByTestId('send-button'));

    // 尚未受理：草稿与 @ 都保留
    expect(inputValue()).toBe('首条问题');
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);

    await act(async () => {
      pending.resolve(true);
    });

    expect(inputValue()).toBe('');
    expect(screen.queryAllByTestId('mention-tab-chip')).toHaveLength(0);
  });

  it('异步发送失败时保留草稿与 @', async () => {
    const pending = deferred<boolean>();
    const availableTabs = [{ id: 1, title: '标签一', url: 'https://one.test/' }];
    renderDraftInput({
      draft: '',
      availableTabs,
      onSend: vi.fn().mockReturnValue(pending.promise),
    });

    await userEvent.type(screen.getByTestId('message-input'), '@');
    await userEvent.click(screen.getByTestId('mention-tab-option'));
    await userEvent.type(screen.getByTestId('message-input'), '首条问题');
    await userEvent.click(screen.getByTestId('send-button'));

    await act(async () => {
      pending.resolve(false);
    });

    expect(inputValue()).toBe('首条问题');
    expect(screen.getAllByTestId('mention-tab-chip')).toHaveLength(1);
  });

  it('异步发送失败不覆盖等待期间的新输入', async () => {
    const pending = deferred<boolean>();
    renderDraftInput({ draft: '', onSend: vi.fn().mockReturnValue(pending.promise) });

    await userEvent.type(screen.getByTestId('message-input'), '第一段');
    await userEvent.click(screen.getByTestId('send-button'));
    await userEvent.type(screen.getByTestId('message-input'), '补充');

    await act(async () => {
      pending.resolve(false);
    });

    expect(inputValue()).toBe('第一段补充');
  });

  it('异步受理成功但用户已继续输入时，不覆盖新输入', async () => {
    const pending = deferred<boolean>();
    renderDraftInput({ draft: '', onSend: vi.fn().mockReturnValue(pending.promise) });

    await userEvent.type(screen.getByTestId('message-input'), '第一段');
    await userEvent.click(screen.getByTestId('send-button'));
    await userEvent.type(screen.getByTestId('message-input'), '补充');

    await act(async () => {
      pending.resolve(true);
    });

    expect(inputValue()).toBe('第一段补充');
  });
});


// ── 与单页选择器互斥的 closeSignal / onMenuOpen ────────

describe('MessageInput 菜单互斥协调', () => {
  const TABS = [{ id: 1, title: 'Tab One', url: 'https://one.test/' }];

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseVoiceInput.mockReturnValue(defaultMock());
  });

  function renderCoordinated(
    overrides: Partial<React.ComponentProps<typeof MessageInput>> = {},
  ) {
    const base: React.ComponentProps<typeof MessageInput> = {
      onSend: vi.fn(),
      onAbort: vi.fn(),
      disabled: false,
      isRunning: false,
      providers: [PROVIDER_NO_CONTEXT_LIMIT],
      selectedProviderId: PROVIDER_NO_CONTEXT_LIMIT.id,
      selectedModelId: 'chat',
      availableTabs: TABS,
      onOpenVoiceConversation: vi.fn(),
      closeSignal: 0,
      ...overrides,
    };
    return { base, ...render(<MessageInput {...base} />) };
  }

  it('打开 @ 标签选择器时通知外层；closeSignal 递增时关闭选择器', async () => {
    const onMenuOpen = vi.fn();
    const { base, rerender } = renderCoordinated({ onMenuOpen });
    await userEvent.click(screen.getByTestId('add-context-button'));
    expect(onMenuOpen).toHaveBeenCalledOnce();
    expect(screen.getByTestId('mention-tab-picker')).toBeInTheDocument();

    rerender(<MessageInput {...base} onMenuOpen={onMenuOpen} closeSignal={1} />);
    expect(screen.queryByTestId('mention-tab-picker')).toBeNull();
  });

  it('打开模型菜单时通知外层；closeSignal 递增时关闭模型弹层', async () => {
    const onMenuOpen = vi.fn();
    const { base, rerender } = renderCoordinated({ onMenuOpen });
    await userEvent.click(screen.getByTestId('model-picker-trigger'));
    expect(screen.getByTestId('model-picker-popover')).toBeInTheDocument();
    expect(onMenuOpen).toHaveBeenCalledOnce();

    rerender(<MessageInput {...base} onMenuOpen={onMenuOpen} closeSignal={1} />);
    expect(screen.queryByTestId('model-picker-popover')).toBeNull();
  });

  it('打开语音菜单时通知外层；closeSignal 递增时关闭语音菜单', async () => {
    const onMenuOpen = vi.fn();
    const { base, rerender } = renderCoordinated({ onMenuOpen });
    await userEvent.click(screen.getByTestId('voice-menu-button'));
    expect(screen.getByTestId('voice-menu')).toBeInTheDocument();
    expect(onMenuOpen).toHaveBeenCalledOnce();

    rerender(<MessageInput {...base} onMenuOpen={onMenuOpen} closeSignal={1} />);
    expect(screen.queryByTestId('voice-menu')).toBeNull();
  });
});


// ── 嵌入浮窗输入区增高与触控空间 ───────────────────────

describe('MessageInput 嵌入浮窗尺寸', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseVoiceInput.mockReturnValue(defaultMock());
  });

  function renderSized(overrides: Partial<React.ComponentProps<typeof MessageInput>> = {}) {
    return render(
      <MessageInput
        onSend={vi.fn()}
        onAbort={vi.fn()}
        disabled={false}
        isRunning={false}
        providers={[PROVIDER_NO_CONTEXT_LIMIT]}
        selectedProviderId={PROVIDER_NO_CONTEXT_LIMIT.id}
        selectedModelId="chat"
        variant="chat"
        onOpenVoiceConversation={vi.fn()}
        {...overrides}
      />,
    );
  }

  it('嵌入浮窗：输入框最低两行并增大上下内边距，底部工具与发送按钮 ≥40px', () => {
    const { container } = renderSized({ embedded: true });
    const input = screen.getByTestId('message-input');
    expect(input).toHaveAttribute('rows', '2');
    expect(input.className).toContain('min-h-[54px]');
    expect(input.className).toContain('py-2');
    expect(input.className).not.toContain('pt-1');

    const add = screen.getByTestId('add-context-button');
    expect(add.className).toContain('w-10');
    expect(add.className).toContain('h-10');
    const send = screen.getByTestId('send-button');
    expect(send.className).toContain('w-10');
    expect(send.className).toContain('h-10');
    const mic = screen.getByTestId('mic-button');
    expect(mic.className).toContain('w-10');
    expect(mic.className).toContain('h-10');
    const model = screen.getByTestId('model-picker-trigger');
    expect(model.className).toContain('min-h-[40px]');

    // 底部工具栏顺序不变：+ 仍在左侧
    const toolbar = add.parentElement!;
    expect(toolbar.contains(add)).toBe(true);
    expect(toolbar.firstElementChild).toBe(add);
    expect(container).toBeDefined();
  });

  it('嵌入手运行中中止按钮同样 ≥40px', () => {
    renderSized({ embedded: true, isRunning: true, disabled: true });
    const abort = screen.getByTestId('abort-button');
    expect(abort.className).toContain('w-10');
    expect(abort.className).toContain('h-10');
  });

  it('非嵌入普通侧边栏/主界面保持现状：chat 一行、按钮 30/28px', () => {
    renderSized();
    const input = screen.getByTestId('message-input');
    expect(input).toHaveAttribute('rows', '1');
    expect(input.className).toContain('px-1.5');
    expect(screen.getByTestId('add-context-button').className).toContain('w-7');
    expect(screen.getByTestId('send-button').className).toContain('w-[30px]');
    expect(screen.getByTestId('model-picker-trigger').className).not.toContain('min-h-[40px]');
  });
});
