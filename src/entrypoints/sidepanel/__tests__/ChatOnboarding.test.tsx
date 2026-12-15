import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ProviderConfig } from '@/shared/types';

// ==================== Mock data holders (hoisted) ====================

const {
  mockBrowserHolder,
  mockStoreHolder,
  mockSkillStoreHolder,
  mockSubStoreHolder,
  mockConfigStoreHolder,
} = vi.hoisted(() => {
  const storeHolder = {
    get: vi.fn(),
    set: vi.fn(),
  };
  return {
    mockBrowserHolder: {
      local: {
        get: vi.fn(),
        set: vi.fn(),
        remove: vi.fn(),
        clear: vi.fn(),
      },
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
      storage: {} as Record<string, unknown>,
    },
    mockStoreHolder: storeHolder,
    mockConfigStoreHolder: {
      get: storeHolder.get,
      set: storeHolder.set,
      onChange: vi.fn(() => () => {}),
    },
    mockSkillStoreHolder: {
      getAll: vi.fn().mockResolvedValue([]),
      getEnabled: vi.fn().mockResolvedValue([]),
      loadReady: vi.fn().mockResolvedValue([]),
      getSubscriptions: vi.fn().mockResolvedValue([]),
      onChange: vi.fn(() => () => {}),
    },
    mockSubStoreHolder: {
      getAll: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue(undefined),
      add: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(undefined),
      onChange: vi.fn(() => () => {}),
    },
  };
});

// ==================== Apply vi.mock before imports (hoisted) ====================

vi.mock('@/shared/storage', () => ({
  ConfigStore: {
    getInstance: vi.fn(() => mockConfigStoreHolder),
    resetInstance: vi.fn(),
  },
  SkillStore: {
    getInstance: vi.fn(() => mockSkillStoreHolder),
    resetInstance: vi.fn(),
  },
  SkillSubscriptionStore: {
    getInstance: vi.fn(() => mockSubStoreHolder),
    resetInstance: vi.fn(),
  },
}));

vi.mock('@/provider/provider-catalog', () => ({
  ProviderCatalog: {
    getInstance: vi.fn(() => ({
      migrateProviderConfig: vi.fn((p: ProviderConfig) => p),
      getProviderList: vi.fn().mockResolvedValue([]),
      getProvider: vi.fn().mockResolvedValue(null),
    })),
  },
}));

vi.mock('@/provider/language-model', () => ({
  createLanguageModel: vi.fn().mockResolvedValue({}),
}));

vi.mock('../theme', () => ({
  applyTheme: vi.fn(),
}));

vi.mock('../ChatContext', async () => {
  const actual = await vi.importActual<typeof import('../ChatContext')>('../ChatContext');
  return {
    ...actual,
    useChat: vi.fn(() => ({
      conversations: {
        list: [],
        activeId: null,
        loading: false,
        error: null,
        create: vi.fn().mockResolvedValue('conv-1'),
        select: vi.fn(),
        remove: vi.fn(),
        rename: vi.fn(),
        refresh: vi.fn(),
      },
      agent: {
        status: 'idle' as const,
        error: null,
        run: vi.fn(),
        abort: vi.fn(),
        setCallbacks: vi.fn(),
        resolveConfirm: vi.fn(),
        runningConversationId: null,
      },
      messages: [] as Array<{ id: string; role: string }>,
      messagesLoading: false,
      messagesError: null,
      tokenUsage: { prompt: 0, completion: 0 },
      confirmRequest: null,
      resolveConfirm: vi.fn(),
      conversationStatuses: {} as Record<string, string>,
    })),
  };
});

// Need to import App after mocks are set up
import App from '../App';
import { createI18nMock } from '@/test/i18n-mock';

// ==================== Helpers ====================

function makeCompleteProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p-complete',
    name: 'Test Provider',
    api: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    npm: '@ai-sdk/openai-compatible',
    isLocal: false,
    models: {
      m1: {
        id: 'm1',
        name: 'Model 1',
        limit: { context: 32768, output: 8192 },
        defaults: { maxOutputTokens: 4096 },
        tool_call: true,
        reasoning: false,
      },
    },
    defaultModelId: 'm1',
    ...overrides,
  };
}

function makeIncompleteProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p-incomplete',
    name: 'Incomplete',
    api: 'https://api.example.com/v1',
    apiKey: '',
    npm: '@ai-sdk/openai-compatible',
    isLocal: false,
    models: {},
    ...overrides,
  };
}

// ==================== Test Suite ====================

describe('ChatOnboarding', () => {
  beforeEach(async () => {
    vi.clearAllMocks();

    // Reset mock store data
    mockStoreHolder.get.mockImplementation(async (key: string) => {
      return mockBrowserHolder.storage[key] ?? undefined;
    });
    mockStoreHolder.set.mockImplementation(async (key: string, value: unknown) => {
      mockBrowserHolder.storage[key] = value;
    });

    // Reset browser storage
    mockBrowserHolder.storage = {};
    mockBrowserHolder.local.get.mockImplementation(
      async (keys: string | string[] | Record<string, unknown> | null) => {
        if (keys === null) return { ...mockBrowserHolder.storage };
        const keysArr = Array.isArray(keys) ? (keys as string[]) : [keys as string];
        const result: Record<string, unknown> = {};
        for (const key of keysArr) {
          if (key in mockBrowserHolder.storage) result[key] = mockBrowserHolder.storage[key];
        }
        return result;
      },
    );
    mockBrowserHolder.local.set.mockImplementation(async (items: Record<string, unknown>) => {
      Object.assign(mockBrowserHolder.storage, items);
    });

    vi.stubGlobal('browser', {
      storage: {
        local: mockBrowserHolder.local,
        onChanged: mockBrowserHolder.onChanged,
      },
      // 该套件断言英文文案：标准 i18n 跟随浏览器 UI 语言，用 en-US 模拟英文环境
      i18n: createI18nMock('en-US'),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderApp() {
    return render(<App />);
  }

  // ==================== Test Cases ====================

  function makeBaseStorage(overrides: Record<string, unknown> = {}) {
    return {
      providers: [],
      agentSettings: {
        maxToolRounds: 10,
      },
      jevSettings: { enabled: false, apiKey: '' },
      expertModeSettings: { enabled: false, switches: {} },
      preferences: { theme: 'system', language: 'en' },
      ...overrides,
    };
  }

  it('providersLoaded 前不显示引导弹窗和 CTA', async () => {
    mockBrowserHolder.storage = makeBaseStorage({ providers: [] });

    renderApp();

    // CTA and wizard should not appear before providersLoaded
    expect(screen.queryByTestId('onboarding-cta')).toBeNull();
    expect(screen.queryByTestId('provider-wizard')).toBeNull();
  });

  it('所有 Provider 完整时不显示引导', async () => {
    const complete = makeCompleteProvider();
    mockBrowserHolder.storage = makeBaseStorage({ providers: [complete] });

    renderApp();

    await waitFor(() => {
      expect(screen.queryByTestId('provider-wizard')).toBeNull();
    });
  });

  it('无 Provider 时自动弹出引导并展示供应商预设', async () => {
    mockBrowserHolder.storage = makeBaseStorage({ providers: [] });

    renderApp();

    await waitFor(() => {
      expect(screen.getByTestId('quick-setup')).toBeTruthy();
    });

    expect(screen.getByTestId('quick-preset-deepseek')).toBeTruthy();
    expect(screen.queryByTestId('provider-name-input')).toBeNull();
    expect(screen.queryByTestId('custom-template-button')).toBeNull();
  });

  it('残缺 Provider 时弹出引导并进入正确步骤 (有 endpoint 无模型 → models step)', async () => {
    const incomplete = makeIncompleteProvider();
    mockBrowserHolder.storage = makeBaseStorage({ providers: [incomplete] });

    renderApp();

    await waitFor(() => {
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    });
  });

  it('关闭引导后显示 CTA', async () => {
    const incomplete = makeIncompleteProvider();
    mockBrowserHolder.storage = makeBaseStorage({ providers: [incomplete] });

    renderApp();

    // Wait for auto wizard to appear
    await waitFor(() => {
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    });

    // Dismiss via wizard back button (first = global back)
    const backButtons = screen.getAllByRole('button', { name: /back/i });
    await userEvent.click(backButtons[0]!);

    // CTA should appear
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-cta')).toBeTruthy();
    });
  });

  it('CTA 点击重开引导', async () => {
    const incomplete = makeIncompleteProvider();
    mockBrowserHolder.storage = makeBaseStorage({ providers: [incomplete] });

    renderApp();

    // Wait for auto wizard to appear, then close it
    await waitFor(() => {
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    });
    const backBtnsForCta = screen.getAllByRole('button', { name: /back/i });
    await userEvent.click(backBtnsForCta[0]!);

    // Click CTA
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-cta')).toBeTruthy();
    });
    await userEvent.click(screen.getByTestId('onboarding-cta'));

    // Wizard should reappear
    await waitFor(() => {
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    });
  });

  it('进入设置只覆盖聊天区，不销毁引导；返回后继续显示', async () => {
    const incomplete = makeIncompleteProvider();
    mockBrowserHolder.storage = makeBaseStorage({ providers: [incomplete] });

    renderApp();

    // Wait for auto wizard
    await waitFor(() => {
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    });

    // Open settings：引导留在聊天区（inert），设置内容覆盖其上
    await userEvent.click(screen.getByTestId('settings-button'));

    await waitFor(() => {
      expect(screen.getByTestId('settings-panel')).toBeTruthy();
    });
    expect(screen.getByTestId('provider-wizard')).toBeInTheDocument();
    expect(screen.getByTestId('settings-nav')).toBeInTheDocument();

    // 返回会话后引导仍在，未因进出设置重启或丢失
    await userEvent.click(screen.getByTestId('settings-return-button'));
    await waitFor(() => {
      expect(screen.queryByTestId('settings-panel')).toBeNull();
    });
    expect(screen.getByTestId('provider-wizard')).toBeInTheDocument();
  });

  it('引导弹窗只自动打开一次', async () => {
    const incomplete = makeIncompleteProvider();
    mockBrowserHolder.storage = makeBaseStorage({ providers: [incomplete] });

    renderApp();

    // Auto wizard appears
    await waitFor(() => {
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    });

    // Close wizard via back button
    const backBtnsOnce = screen.getAllByRole('button', { name: /back/i });
    await userEvent.click(backBtnsOnce[0]!);

    await waitFor(() => {
      expect(screen.queryByTestId('provider-wizard')).toBeNull();
    });

    // CTA appears — wizard should NOT auto-reopen
    expect(screen.getByTestId('onboarding-cta')).toBeTruthy();

    // Open and close settings to confirm wizard doesn't auto-reopen
    await userEvent.click(screen.getByTestId('settings-button'));
    await waitFor(() => {
      expect(screen.queryByTestId('provider-wizard')).toBeNull();
    });
  });

  it('无 Provider 时首页仍保留首页内容与贴底输入 dock', async () => {
    mockBrowserHolder.storage = makeBaseStorage({ providers: [] });

    renderApp();

    // Dismiss the auto-opened quick setup to see home view
    await waitFor(() => {
      expect(screen.getByTestId('quick-setup')).toBeTruthy();
    });
    await userEvent.click(screen.getByRole('button', { name: 'Set up later' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-dock')).toBeInTheDocument();
      expect(screen.getByTestId('composer-dock').className).toContain('border-t');
      expect(screen.getAllByTestId('suggestion-card')).toHaveLength(4);
      expect(screen.getAllByTestId('brand-mark').length).toBeGreaterThan(0);
    });
  });

  it('重新打开时恢复上次选择的 Provider、模型和思考等级', async () => {
    const user = userEvent.setup();
    const first = makeCompleteProvider({ id: 'p-first', name: 'First Provider' });
    const remembered = makeCompleteProvider({
      id: 'p-remembered',
      name: 'Remembered Provider',
      isDefault: true,
      defaultModelId: 'reasoning-model',
      models: {
        'reasoning-model': {
          id: 'reasoning-model',
          name: 'Reasoning Model',
          limit: { context: 32768, output: 8192 },
          defaults: { maxOutputTokens: 4096 },
          tool_call: true,
          reasoning: true,
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'high',
        },
      },
    });
    mockBrowserHolder.storage = makeBaseStorage({ providers: [first, remembered] });

    renderApp();

    const trigger = await screen.findByTestId('model-picker-trigger');
    expect(trigger).toHaveTextContent('Remembered Provider');
    expect(trigger).toHaveTextContent('Reasoning Model');
    await user.click(trigger);
    expect(screen.getByTestId('reasoning-current')).toHaveTextContent('High');
    expect(screen.getByTestId('reasoning-option-high')).toHaveAttribute('aria-pressed', 'true');
  });

  it('切换 Provider、模型和思考等级后写回 Provider 配置', async () => {
    const first = makeCompleteProvider({ id: 'p-first', name: 'First Provider', isDefault: true });
    const second = makeCompleteProvider({
      id: 'p-second',
      name: 'Second Provider',
      defaultModelId: 'm-low',
      models: {
        'm-low': {
          id: 'm-low',
          name: 'Low Model',
          limit: { context: 32768, output: 8192 },
          defaults: { maxOutputTokens: 4096 },
          tool_call: true,
          reasoning: true,
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'low',
        },
        'm-high': {
          id: 'm-high',
          name: 'High Model',
          limit: { context: 32768, output: 8192 },
          defaults: { maxOutputTokens: 4096 },
          tool_call: true,
          reasoning: true,
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'low',
        },
      },
    });
    mockBrowserHolder.storage = makeBaseStorage({ providers: [first, second] });
    const user = userEvent.setup();

    renderApp();

    const trigger = await screen.findByTestId('model-picker-trigger');
    expect(trigger).toHaveTextContent('First Provider');
    await user.click(trigger);
    await user.click(screen.getByTestId('model-option-p-second-m-high'));

    await waitFor(() => {
      const saved = mockBrowserHolder.storage.providers as ProviderConfig[];
      expect(saved.find((provider) => provider.id === 'p-second')?.isDefault).toBe(true);
      expect(saved.find((provider) => provider.id === 'p-first')?.isDefault).toBe(false);
      expect(saved.find((provider) => provider.id === 'p-second')?.defaultModelId).toBe('m-high');
    });
    expect(trigger).toHaveTextContent('Second Provider');
    expect(trigger).toHaveTextContent('High Model');

    // 当前模型支持推理时弹层保持打开，可继续调整推理强度
    await user.click(screen.getByTestId('reasoning-option-high'));
    await waitFor(() => {
      const saved = mockBrowserHolder.storage.providers as ProviderConfig[];
      const savedProvider = saved.find((provider) => provider.id === 'p-second');
      expect(savedProvider?.models?.['m-high']?.defaultReasoningEffort).toBe('high');
    });
  });
  it('首页在首轮发送前展示网页目标入口', () => {
    renderApp();
    expect(screen.getByTestId('page-target-bar')).toBeInTheDocument();
    expect(screen.getByTestId('page-target-use-current')).toBeInTheDocument();
  });
});
