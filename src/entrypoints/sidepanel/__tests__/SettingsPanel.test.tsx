import React from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SettingsPanel } from '../components/SettingsPanel';
import type { ProviderConfig } from '@/shared/types';
import type { ConnectionTestResult } from '@/provider/connection-test';
import { ConfigStore, SkillStore } from '@/shared/storage';
import { DEFAULT_SYSTEM_PROMPT } from '@/shared/types/storage';
import { exportFullSnapshot, importFullSnapshot } from '@/shared/data-transfer';
import { createI18nMock } from '@/test/i18n-mock';

// Mock browser.storage（ConfigStore 依赖）
function createMockBrowser() {
  const storage: Record<string, unknown> = {};
  const listeners: Array<(changes: Record<string, chrome.storage.StorageChange>) => void> = [];

  const local = {
    get: vi.fn(async (keys: string | string[] | Record<string, unknown> | null) => {
      if (keys === null) return { ...storage };
      const keysArr = Array.isArray(keys) ? (keys as string[]) : [keys as string];
      const result: Record<string, unknown> = {};
      for (const key of keysArr) {
        if (key in storage) result[key] = storage[key];
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(storage, items);
    }),
    remove: vi.fn(),
    clear: vi.fn(),
  };

  const onChanged = {
    addListener: vi.fn((listener: (typeof listeners)[0]) => {
      listeners.push(listener);
    }),
    removeListener: vi.fn((listener: (typeof listeners)[0]) => {
      const idx = listeners.indexOf(listener);
      if (idx >= 0) listeners.splice(idx, 1);
    }),
  };

  return { local, onChanged, storage, listeners };
}

let mockBrowser: ReturnType<typeof createMockBrowser>;

beforeEach(() => {
  mockBrowser = createMockBrowser();
  vi.stubGlobal('browser', {
    storage: {
      local: mockBrowser.local,
      onChanged: mockBrowser.onChanged,
    },
    i18n: createI18nMock(),
  });
  ConfigStore.resetInstance();
  // 数据导入导出的 mock 会留下调用记录与 mockResolvedValue，逐条清除以免跨用例泄漏
  vi.mocked(exportFullSnapshot).mockClear();
  vi.mocked(importFullSnapshot).mockReset();
});

afterEach(() => {
  ConfigStore.resetInstance();
});

// Mock stores used internally by SettingsPanel (skills tab)
vi.mock('@/shared/github-skill-fetcher', () => ({
  fetchSkillsFromGitHub: vi.fn().mockResolvedValue([]),
}));
// 数据导入导出走真实实现会碰 IndexedDB / 下载链接，这里只验证调用接线
vi.mock('@/shared/data-transfer', () => ({
  exportFullSnapshot: vi.fn().mockResolvedValue(undefined),
  importFullSnapshot: vi.fn(),
}));
vi.mock('@/shared/storage', async () => {
  const actual = await vi.importActual('@/shared/storage');
  const mockSkillStore = {
    getAll: vi.fn().mockResolvedValue([]),
    getEnabled: vi.fn().mockResolvedValue([]),
    add: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    loadReady: vi.fn().mockResolvedValue([]),
    onChange: vi.fn().mockReturnValue(() => {}),
  };
  const mockSubStore = {
    getAll: vi.fn().mockResolvedValue([]),
    add: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    onChange: vi.fn().mockReturnValue(() => {}),
  };
  return {
    ...actual,
    SkillStore: { getInstance: vi.fn().mockReturnValue(mockSkillStore) },
    SkillSubscriptionStore: { getInstance: vi.fn().mockReturnValue(mockSubStore) },
  };
});

// ==================== 测试辅助 ====================

function makeProps(overrides: Partial<React.ComponentProps<typeof SettingsPanel>> = {}) {
  return {
    providers: [],
    agentSettings: {
      maxToolRounds: 10,
      contextWindowTokens: 128000,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
    },
    expertMode: { enabled: false, switches: {} },
    onSaveProviders: vi.fn(),
    onSaveAgentSettings: vi.fn(),
    onSaveExpertMode: vi.fn(),
    onTestConnection: vi.fn().mockResolvedValue({ ok: true }),
    onClose: vi.fn(),
    open: true,
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'p1',
    name: 'Test Provider',
    providerId: 'openai',
    endpoint: 'https://api.test.com/v1',
    apiKey: 'sk-test',
    isLocal: false,
    ...overrides,
  };
}

function renderWithI18n(ui: React.ReactElement) {
  return render(ui);
}

/**
 * jsdom 没有 matchMedia，设置中心会回退到宽屏双栏。
 * 这里用可控的 MediaQueryList 模拟 ≥640px 断点，便于分别验证宽屏与窄屏（浮窗/侧边栏）形态。
 */
function stubViewport(initiallyWide: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql = {
    matches: initiallyWide,
    media: '(min-width: 640px)',
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    addListener: (listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeListener: (listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    dispatchEvent: () => false,
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => mql),
  );

  return {
    /** 触发断点变化，模拟窗口缩放 */
    resize(nextWide: boolean) {
      mql.matches = nextWide;
      const event = { matches: nextWide, media: mql.media } as MediaQueryListEvent;
      for (const listener of [...listeners]) listener(event);
    },
  };
}

async function openProviderSettings() {
  await userEvent.click(screen.getByTestId('settings-provider-tab'));
}

// ==================== 测试用例 ====================

describe('SettingsPanel', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await mockBrowser.local.set({ preferences: { language: 'zh-CN' } });
  });

  it('不再渲染顶部横向 Tab 栏，9 个设置项收在分组导航里', async () => {
    const props = makeProps();
    renderWithI18n(<SettingsPanel {...props} />);

    const nav = screen.getByTestId('settings-nav');
    // 全部入口都在导航里，顶部不再有横向 Tab 栏
    expect(within(nav).getAllByTestId(/^settings-.*-tab$/)).toHaveLength(9);
    expect(screen.getAllByTestId(/^settings-.*-tab$/)).toHaveLength(9);

    // 默认停留在外观设置
    expect(screen.getByTestId('settings-appearance-tab')).toHaveAttribute('aria-current', 'page');
    const themeSelect = screen.getByRole('combobox', { name: '主题' });
    expect(themeSelect).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: '界面语言' })).toBeNull();
    expect(screen.queryByTestId('add-provider-button')).toBeNull();

    await userEvent.click(themeSelect);
    expect(screen.getByRole('listbox', { name: '主题' })).toBeTruthy();
  });

  it('宽屏（≥640px）展示左侧分组导航与右侧详情的双栏布局', async () => {
    const originalMatchMedia = window.matchMedia;
    stubViewport(true);
    try {
      renderWithI18n(<SettingsPanel {...makeProps()} />);

      const nav = screen.getByTestId('settings-nav');
      expect(nav).toHaveAttribute('aria-label', '设置');
      const detail = screen.getByTestId('settings-detail');

      // 4 个分组 + 9 个入口
      for (const group of ['界面与入口', '模型与能力', '代理与安全', '数据与隐私']) {
        expect(within(nav).getByText(group)).toBeTruthy();
      }
      expect(within(nav).getAllByTestId(/^settings-.*-tab$/)).toHaveLength(9);

      // 双栏：导航与详情同时可见
      expect(within(nav).getByTestId('settings-appearance-tab')).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(within(detail).getByTestId('accent-color-value')).toBeTruthy();

      // 切换分组条目后详情更新，导航仍保留
      await userEvent.click(within(nav).getByTestId('settings-data-tab'));
      expect(screen.getByTestId('settings-nav')).toBeTruthy();
      expect(screen.getByTestId('settings-data-tab')).toHaveAttribute('aria-current', 'page');
      expect(
        within(screen.getByTestId('settings-detail')).getByTestId('export-all-button'),
      ).toBeTruthy();
      expect(screen.queryByTestId('accent-color-value')).toBeNull();
    } finally {
      vi.stubGlobal('matchMedia', originalMatchMedia);
    }
  });

  it('4 组 9 项设置都能通过分组导航进入对应详情', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    const cases: Array<{ tab: string; expectDetail: () => void }> = [
      {
        tab: 'appearance',
        expectDetail: () => expect(screen.getByTestId('accent-color-value')).toBeTruthy(),
      },
      {
        tab: 'floatingButton',
        expectDetail: () => expect(screen.getByTestId('floating-button-section')).toBeTruthy(),
      },
      {
        tab: 'provider',
        expectDetail: () => expect(screen.getByTestId('add-provider-button')).toBeTruthy(),
      },
      {
        tab: 'asr',
        expectDetail: () => expect(screen.getByTestId('asr-engine')).toBeTruthy(),
      },
      {
        tab: 'jev',
        expectDetail: () => expect(screen.getByTestId('jev-api-key-input')).toBeTruthy(),
      },
      {
        tab: 'skills',
        expectDetail: () =>
          expect(screen.getByPlaceholderText('输入 GitHub 仓库，如 owner/repo')).toBeTruthy(),
      },
      {
        tab: 'agent',
        expectDetail: () => expect(screen.getByTestId('agent-system-prompt-input')).toBeTruthy(),
      },
      {
        tab: 'expert',
        expectDetail: () =>
          expect(
            within(screen.getByTestId('settings-detail')).getByText('Expert Mode'),
          ).toBeTruthy(),
      },
      {
        tab: 'data',
        expectDetail: () => expect(screen.getByTestId('export-all-button')).toBeTruthy(),
      },
    ];

    for (const { tab, expectDetail } of cases) {
      const entry = screen.getByTestId(`settings-${tab}-tab`);
      await userEvent.click(entry);
      expect(entry).toHaveAttribute('aria-current', 'page');
      expect(screen.getByTestId('settings-detail')).toBeTruthy();
      expectDetail();
    }
  });

  it('Agent 设置继续收到只读模式状态并可回写', async () => {
    const onSaveReadOnlyMode = vi.fn();
    renderWithI18n(<SettingsPanel {...makeProps({ readOnlyMode: true, onSaveReadOnlyMode })} />);

    await userEvent.click(screen.getByTestId('settings-agent-tab'));
    const readOnlySwitch = screen.getByTestId('read-only-mode-switch');
    expect(readOnlySwitch).toBeChecked();

    await userEvent.click(readOnlySwitch);
    expect(onSaveReadOnlyMode).toHaveBeenCalledWith(false);
  });

  it('系统提示词失焦后自动保存，不再渲染统一保存按钮', async () => {
    const props = makeProps();
    renderWithI18n(<SettingsPanel {...props} />);

    await userEvent.click(screen.getByRole('button', { name: 'Agent' }));

    expect(screen.queryByTestId('agent-system-prompt-save')).toBeNull();
    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '自定义提示词' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(props.onSaveAgentSettings).toHaveBeenCalledTimes(1);
    });
    expect(props.onSaveAgentSettings).toHaveBeenCalledWith(
      expect.objectContaining({ systemPrompt: '自定义提示词' }),
    );
  });

  it('恢复默认系统提示词会写回默认值', async () => {
    const props = makeProps();
    renderWithI18n(<SettingsPanel {...props} />);

    await userEvent.click(screen.getByRole('button', { name: 'Agent' }));

    // 先改成别的值，再复位：断言 textarea 真的回到默认值（受控输入 + 回写路径）
    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '临时提示词' } });
    expect(input.value).toBe('临时提示词');

    await userEvent.click(screen.getByTestId('agent-system-prompt-reset'));

    expect(input.value).toBe(DEFAULT_SYSTEM_PROMPT);
    await waitFor(() => {
      expect(props.onSaveAgentSettings).toHaveBeenCalledTimes(1);
    });
    expect(props.onSaveAgentSettings).toHaveBeenCalledWith(
      expect.objectContaining({ systemPrompt: DEFAULT_SYSTEM_PROMPT }),
    );
  });

  it('导出全部数据会调用 exportFullSnapshot（曾因漏 import 而抛 ReferenceError）', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await userEvent.click(screen.getByRole('button', { name: '数据' }));
    await userEvent.click(screen.getByTestId('export-all-button'));

    await waitFor(() => {
      expect(exportFullSnapshot).toHaveBeenCalledTimes(1);
    });
  });

  it('导入快照会调用 importFullSnapshot 并按其返回值渲染结果（曾把 ImportResult 塞进 string state）', async () => {
    vi.mocked(importFullSnapshot).mockResolvedValue({
      conversations: 2,
      messages: 5,
      settingsKeys: ['theme', 'accentColor'],
    });
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await userEvent.click(screen.getByRole('button', { name: '数据' }));
    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement;
    const file = new File(['{}'], 'snapshot.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [file] } });
    });

    await waitFor(() => {
      expect(importFullSnapshot).toHaveBeenCalledTimes(1);
    });
    // 结果对象按 { conversations, messages, settingsKeys } 渲染，而不是 "[object Object]"
    const result = screen.getByTestId('import-result').textContent ?? '';
    expect(result).not.toContain('[object Object]');
    expect(result).toContain('2');
    expect(result).toContain('5');
  });

  it('导出失败展示在导出区块（不得误报为导入失败）', async () => {
    vi.mocked(exportFullSnapshot).mockRejectedValue(new Error('下载被拦截'));
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await userEvent.click(screen.getByRole('button', { name: '数据' }));
    await userEvent.click(screen.getByTestId('export-all-button'));

    await waitFor(() => {
      expect(screen.getByTestId('export-error').textContent).toContain('下载被拦截');
    });
    // 导入区块不应出现任何错误
    expect(screen.queryByTestId('import-error')).toBeNull();
  });

  it('保存后「已保存」提示保持可见（父组件更新 agentSettings 不得清掉它）', async () => {
    const props = makeProps();
    const { rerender } = renderWithI18n(<SettingsPanel {...props} />);

    await userEvent.click(screen.getByRole('button', { name: 'Agent' }));
    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '新的提示词' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(screen.getByTestId('agent-settings-save-status').textContent).toContain('已保存');
    });

    // 父组件收到 onSaveAgentSettings 后回传新的 agentSettings（真实 App.tsx 的行为）
    rerender(
      <SettingsPanel
        {...props}
        agentSettings={{ ...props.agentSettings, systemPrompt: '新的提示词' }}
      />,
    );

    // 提示仍在，草稿也不被回退
    expect(screen.getByTestId('agent-settings-save-status').textContent).toContain('已保存');
    expect((screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement).value).toBe(
      '新的提示词',
    );
  });

  it('导出以非 Error 值拒绝时也有错误反馈（不得静默）', async () => {
    vi.mocked(exportFullSnapshot).mockRejectedValue('boom');
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await userEvent.click(screen.getByRole('button', { name: '数据' }));
    await userEvent.click(screen.getByTestId('export-all-button'));

    await waitFor(() => {
      expect(screen.getByTestId('export-error').textContent).toContain('boom');
    });
  });

  it('关闭后重新打开会丢弃未保存的草稿，显示已保存值', async () => {
    const props = makeProps();
    const { rerender } = renderWithI18n(<SettingsPanel {...props} />);

    await userEvent.click(screen.getByRole('button', { name: 'Agent' }));
    const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '未保存的草稿' } });
    expect(input.value).toBe('未保存的草稿');

    // 关闭再打开
    rerender(<SettingsPanel {...props} open={false} />);
    rerender(<SettingsPanel {...props} open />);

    expect((screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement).value).toBe(
      DEFAULT_SYSTEM_PROMPT,
    );
  });

  it('导入失败时展示错误而不是结果', async () => {
    vi.mocked(importFullSnapshot).mockRejectedValue(new Error('快照格式非法'));
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await userEvent.click(screen.getByRole('button', { name: '数据' }));
    const fileInput = screen.getByTestId('import-file-input') as HTMLInputElement;
    const file = new File(['{bad json'], 'broken.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [file] } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('import-error').textContent).toContain('快照格式非法');
    });
    // 失败路径不得留下成功结果
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('数据 tab 可进入并展示导出与导入入口', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await userEvent.click(screen.getByRole('button', { name: '数据' }));

    expect(screen.getByTestId('export-all-button')).toBeTruthy();
    expect(screen.getByTestId('import-label')).toBeTruthy();
    // F2 的站点策略仍挂在数据分组下
    expect(screen.getByText('站点权限')).toBeTruthy();
  });

  it('Agent 设置展示智能执行保护且不再暴露固定步数输入', async () => {
    const props = makeProps();
    renderWithI18n(<SettingsPanel {...props} />);

    await userEvent.click(screen.getByRole('button', { name: 'Agent' }));

    // 展示熔断保护说明
    expect(screen.getByText('智能执行保护')).toBeTruthy();
    expect(
      screen.getByText('已启用任务死循环与连续失败自动熔断保护，长任务不再受固定步数上限限制。'),
    ).toBeTruthy();
    expect(screen.getByTestId('agent-circuit-breaker-info')).toBeTruthy();

    // 不再渲染 maxToolRounds 数字输入，也不再有旧的消息数上限
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.queryByText('单次任务最大执行步数')).toBeNull();
    expect(screen.queryByText('上下文最大消息数')).toBeNull();
  });

  it('点击 Add Provider 按钮应打开供应商快速配置', async () => {
    const props = makeProps();
    renderWithI18n(<SettingsPanel {...props} />);
    await openProviderSettings();

    await userEvent.click(screen.getByTestId('add-provider-button'));

    expect(screen.getByTestId('quick-setup')).toBeTruthy();
    expect(screen.getByTestId('quick-preset-deepseek')).toBeTruthy();
    expect(screen.queryByTestId('provider-wizard')).toBeNull();
  });

  it('从快速配置进入更多供应商后显示完整模板列表', async () => {
    const props = makeProps();
    renderWithI18n(<SettingsPanel {...props} />);
    await openProviderSettings();

    await userEvent.click(screen.getByTestId('add-provider-button'));
    await userEvent.click(screen.getByTestId('quick-more'));

    expect(screen.getByTestId('provider-wizard')).toBeTruthy();
    expect(screen.getByPlaceholderText('搜索 models.dev provider...')).toBeTruthy();
    expect(screen.getByTestId('custom-template-button')).toBeTruthy();
  });

  it('已有 provider 时应显示默认模型与模型数量', async () => {
    const provider = makeProvider({
      models: {
        'gpt-test': { id: 'gpt-test', name: 'GPT Test', limit: { context: 32768, output: 8192 } },
      },
      defaultModelId: 'gpt-test',
    });
    const props = makeProps({ providers: [provider] });
    renderWithI18n(<SettingsPanel {...props} />);
    await openProviderSettings();

    expect(screen.getByText('Test Provider')).toBeTruthy();
    expect(screen.getByText(/默认：GPT Test/)).toBeTruthy();
  });

  it('可删除已有 provider', async () => {
    const onSave = vi.fn();
    const provider = makeProvider();
    const props = makeProps({ providers: [provider], onSaveProviders: onSave });
    renderWithI18n(<SettingsPanel {...props} />);
    await openProviderSettings();

    await userEvent.click(screen.getByText('删除'));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0]).toHaveLength(0);
  });

  it('可保存无 API Key 的自定义 OpenAI-compatible Provider 与模型快照', async () => {
    const onSave = vi.fn();
    const props = makeProps({ onSaveProviders: onSave });
    renderWithI18n(<SettingsPanel {...props} />);
    await openProviderSettings();

    await userEvent.click(screen.getByTestId('add-provider-button'));
    await userEvent.click(screen.getByTestId('quick-custom'));
    await userEvent.type(screen.getByTestId('provider-name-input'), 'My Gateway');
    await userEvent.type(
      screen.getByTestId('provider-api-input'),
      'https://gateway.example.com/v1',
    );
    await userEvent.click(screen.getByTestId('provider-connection-next'));
    await userEvent.click(screen.getByTestId('add-model-button'));
    await userEvent.type(screen.getByPlaceholderText('Model ID'), 'qwen3-32b');
    await userEvent.type(screen.getByPlaceholderText('显示名称'), 'Qwen3 32B');
    await userEvent.click(screen.getByTestId('save-provider-button'));

    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        name: 'My Gateway',
        api: 'https://gateway.example.com/v1',
        npm: '@ai-sdk/openai-compatible',
        models: expect.objectContaining({
          'qwen3-32b': expect.objectContaining({ id: 'qwen3-32b', name: 'Qwen3 32B' }),
        }),
      }),
    ]);
  });

  // ==================== 主色 ====================

  it('外观 tab 默认展示暖橙主色与预设色板', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('accent-color-value').textContent).toBe('#c2410c');
    });
    expect(screen.getByTestId('accent-color-input')).toHaveValue('#c2410c');
    expect(screen.getAllByTestId(/^accent-preset-/)).toHaveLength(6);
  });

  it('点击预设色立即应用并持久化', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);
    await waitFor(() => expect(screen.getByTestId('accent-color-value')).toBeTruthy());

    await userEvent.click(screen.getByTestId('accent-preset-2563eb'));

    await waitFor(() => {
      expect(screen.getByTestId('accent-color-value').textContent).toBe('#2563eb');
    });
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#2563eb');
    expect(document.documentElement.style.getPropertyValue('--on-accent')).toMatch(
      /^#[0-9a-f]{6}$/,
    );
    await waitFor(() => {
      expect(mockBrowser.local.set).toHaveBeenCalledWith({
        preferences: expect.objectContaining({ accentColor: '#2563eb' }),
      });
    });
  });

  it('自定义颜色输入立即应用并写入偏好', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);
    await waitFor(() => expect(screen.getByTestId('accent-color-value')).toBeTruthy());

    fireEvent.change(screen.getByTestId('accent-color-input'), { target: { value: '#7c3aed' } });

    await waitFor(() => {
      expect(screen.getByTestId('accent-color-value').textContent).toBe('#7c3aed');
    });
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#7c3aed');
    await waitFor(() => {
      expect(mockBrowser.local.set).toHaveBeenCalledWith({
        preferences: expect.objectContaining({ accentColor: '#7c3aed' }),
      });
    });
  });

  it('切换主题时保留已选主色并按深色重新派生', async () => {
    renderWithI18n(<SettingsPanel {...makeProps()} />);
    await waitFor(() => expect(screen.getByTestId('accent-color-value')).toBeTruthy());

    await userEvent.click(screen.getByTestId('accent-preset-2563eb'));
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#2563eb');
    });

    await userEvent.click(screen.getByRole('combobox', { name: '主题' }));
    await userEvent.click(screen.getByRole('option', { name: '深色' }));

    await waitFor(() => {
      // 深色下主色被提亮，不再是浅色原值，但仍是同一色相来源
      expect(document.documentElement.style.getPropertyValue('--accent')).not.toBe('#2563eb');
    });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await waitFor(() => {
      expect(mockBrowser.local.set).toHaveBeenCalledWith({
        preferences: expect.objectContaining({ theme: 'dark', accentColor: '#2563eb' }),
      });
    });
  });

  // ==================== 连通性测试 ====================

  describe('连通性测试 (Connection Test)', () => {
    it('正确区分 ConnectionTestResult 失败，绝不将 failure 对象误判为通过', async () => {
      const provider = makeProvider({ id: 'p1', name: 'OpenAI Provider' });
      const onTestConnection = vi
        .fn<(provider: ProviderConfig) => Promise<ConnectionTestResult>>()
        .mockResolvedValue({
          ok: false,
          reason: 'request-failed',
        });
      const props = makeProps({
        providers: [provider],
        onTestConnection,
      });

      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      const testBtn = screen.getByRole('button', { name: /测试|test/i });
      await userEvent.click(testBtn);

      await waitFor(() => {
        expect(onTestConnection).toHaveBeenCalledWith(provider);
      });

      // 绝不能显示通过
      expect(screen.queryByText(/连接验证成功|Connection verified/)).toBeNull();

      // 必须显示失败并包含针对 request-failed 的排查提示（如 Base URL / /v1）
      const errorEl = await screen.findByRole('alert');
      expect(errorEl).toBeTruthy();
      expect(errorEl.textContent).toMatch(/连接失败|Connection failed/);
      expect(errorEl.textContent).toMatch(/Base URL|\/v1/);
    });

    it('连通性测试通过时显示成功状态与无障碍 live 属性', async () => {
      const provider = makeProvider({ id: 'p1', name: 'OpenAI Provider' });
      const onTestConnection = vi
        .fn<(provider: ProviderConfig) => Promise<ConnectionTestResult>>()
        .mockResolvedValue({ ok: true });
      const props = makeProps({
        providers: [provider],
        onTestConnection,
      });

      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      const testBtn = screen.getByRole('button', { name: /测试|test/i });
      await userEvent.click(testBtn);

      const statusEl = await screen.findByRole('status');
      expect(statusEl).toBeTruthy();
      expect(statusEl.textContent).toMatch(/连接验证成功|Connection verified/);
    });

    it('测试状态按 provider.id 索引，删除前面的 provider 不导致状态错位', async () => {
      const p1 = makeProvider({ id: 'p1', name: 'Provider 1' });
      const p2 = makeProvider({ id: 'p2', name: 'Provider 2' });
      const onSaveProviders = vi.fn();
      const onTestConnection = vi.fn(async (p: ProviderConfig): Promise<ConnectionTestResult> => {
        if (p.id === 'p2') return { ok: true };
        return { ok: false, reason: 'auth' };
      });

      const { rerender } = renderWithI18n(
        <SettingsPanel
          {...makeProps({
            providers: [p1, p2],
            onSaveProviders,
            onTestConnection,
          })}
        />,
      );
      await openProviderSettings();

      const testButtons = screen.getAllByRole('button', { name: /测试|test/i });
      // 测试第二个 provider (p2)
      await userEvent.click(testButtons[1]!);

      await screen.findByText(/连接验证成功|Connection verified/);

      // 删除第一个 provider (p1)
      const deleteButtons = screen.getAllByRole('button', { name: '删除' });
      await userEvent.click(deleteButtons[0]!);

      expect(onSaveProviders).toHaveBeenCalledWith([p2]);

      // 重新渲染为仅剩 p2
      rerender(
        <SettingsPanel
          {...makeProps({
            providers: [p2],
            onSaveProviders,
            onTestConnection,
          })}
        />,
      );

      // p2 仍应保留其通过状态，不会因为下标由 1 变成 0 导致丢失或错位
      expect(screen.getByText(/连接验证成功|Connection verified/)).toBeTruthy();
    });

    it('provider endpoint 变更后丢弃在途的过期测试结果', async () => {
      let resolveTest!: (result: ConnectionTestResult) => void;
      const testPromise = new Promise<ConnectionTestResult>((resolve) => {
        resolveTest = resolve;
      });
      const onTestConnection = vi
        .fn<(provider: ProviderConfig) => Promise<ConnectionTestResult>>()
        .mockReturnValue(testPromise);
      const onSaveProviders = vi.fn();
      const p1 = makeProvider({
        id: 'p1',
        name: 'Provider 1',
        endpoint: 'https://old.endpoint/v1',
      });

      const { rerender } = renderWithI18n(
        <SettingsPanel
          {...makeProps({
            providers: [p1],
            onSaveProviders,
            onTestConnection,
          })}
        />,
      );
      await openProviderSettings();

      const testBtn = screen.getByRole('button', { name: /测试|test/i });
      await userEvent.click(testBtn);

      // 在测试还在 in-flight 时，provider endpoint 发生更新
      const updatedP1 = { ...p1, endpoint: 'https://new.endpoint/v1' };
      rerender(
        <SettingsPanel
          {...makeProps({
            providers: [updatedP1],
            onSaveProviders,
            onTestConnection,
          })}
        />,
      );

      // 慢请求返回（针对旧 endpoint 的测试成功）
      await act(async () => {
        resolveTest({ ok: true });
      });

      // 绝不能将旧配置的通过结果展示到更新后的 provider 上
      await waitFor(() => {
        expect(screen.queryByText(/连接验证成功|Connection verified/)).toBeNull();
      });
    });

    it('provider defaultModelId 或 models 变更后丢弃在途的过期测试结果', async () => {
      let resolveTest!: (result: ConnectionTestResult) => void;
      const testPromise = new Promise<ConnectionTestResult>((resolve) => {
        resolveTest = resolve;
      });
      const onTestConnection = vi
        .fn<(provider: ProviderConfig) => Promise<ConnectionTestResult>>()
        .mockReturnValue(testPromise);
      const onSaveProviders = vi.fn();
      const p1 = makeProvider({
        id: 'p1',
        name: 'Provider 1',
        defaultModelId: 'gpt-old',
        models: {
          'gpt-old': { id: 'gpt-old', name: 'GPT Old' },
        },
      });

      const { rerender } = renderWithI18n(
        <SettingsPanel
          {...makeProps({
            providers: [p1],
            onSaveProviders,
            onTestConnection,
          })}
        />,
      );
      await openProviderSettings();

      const testBtn = screen.getByRole('button', { name: /测试|test/i });
      await userEvent.click(testBtn);

      // 在测试还在 in-flight 时，修改默认模型与模型列表
      const updatedP1 = {
        ...p1,
        defaultModelId: 'gpt-new',
        models: {
          'gpt-new': { id: 'gpt-new', name: 'GPT New' },
        },
      };
      rerender(
        <SettingsPanel
          {...makeProps({
            providers: [updatedP1],
            onSaveProviders,
            onTestConnection,
          })}
        />,
      );

      // 慢请求返回（针对旧模型的测试成功）
      await act(async () => {
        resolveTest({ ok: true });
      });

      // 绝不能将旧模型配置的通过结果展示到更新后的 provider 上
      await waitFor(() => {
        expect(screen.queryByText(/连接验证成功|Connection verified/)).toBeNull();
      });
    });

    it('测试过程中按钮具有 loading 态与 aria-busy 属性', async () => {
      let resolveTest!: (result: ConnectionTestResult) => void;
      const testPromise = new Promise<ConnectionTestResult>((resolve) => {
        resolveTest = resolve;
      });
      const p1 = makeProvider({ id: 'p1', name: 'Provider 1' });
      const onTestConnection = vi
        .fn<(provider: ProviderConfig) => Promise<ConnectionTestResult>>()
        .mockReturnValue(testPromise);

      renderWithI18n(
        <SettingsPanel
          {...makeProps({
            providers: [p1],
            onTestConnection,
          })}
        />,
      );
      await openProviderSettings();

      const testBtn = screen.getByRole('button', { name: /测试|test/i });
      await userEvent.click(testBtn);

      // 测试中：禁用且 aria-busy 为 true，文案为测试中
      expect(testBtn).toBeDisabled();
      expect(testBtn).toHaveAttribute('aria-busy', 'true');
      expect(testBtn.textContent).toMatch(/测试中|Testing/);

      // 完成后恢复
      await act(async () => {
        resolveTest({ ok: true });
      });
      await waitFor(() => {
        expect(testBtn).not.toBeDisabled();
        expect(testBtn).toHaveAttribute('aria-busy', 'false');
      });
    });
  });

  it('窄屏（<640px，浮窗/侧栏）展示分组列表并支持 Push 导航与返回', async () => {
    const originalMatchMedia = window.matchMedia;
    stubViewport(false);
    try {
      renderWithI18n(<SettingsPanel {...makeProps()} />);

      const nav = screen.getByTestId('settings-nav');
      expect(nav).toHaveAttribute('aria-label', '设置');
      expect(within(nav).getAllByTestId(/^settings-.*-tab$/)).toHaveLength(9);
      // Push 导航：初始只有分组列表，没有二级详情与返回按钮
      expect(screen.queryByTestId('settings-detail')).toBeNull();
      expect(screen.queryByTestId('settings-back-button')).toBeNull();
      expect(screen.queryByTestId('add-provider-button')).toBeNull();

      // 选择具体设置项后进入二级详情页，标题跟随当前项
      await userEvent.click(screen.getByTestId('settings-provider-tab'));
      expect(screen.queryByTestId('settings-nav')).toBeNull();
      expect(screen.getByTestId('settings-detail')).toBeTruthy();
      expect(screen.getByTestId('add-provider-button')).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Provider' })).toBeTruthy();
      const backButton = screen.getByTestId('settings-back-button');
      expect(backButton).toHaveAttribute('aria-label', '返回设置');

      // 返回后恢复分组列表
      await userEvent.click(backButton);
      expect(screen.getByTestId('settings-nav')).toBeTruthy();
      expect(screen.queryByTestId('settings-detail')).toBeNull();
      expect(screen.queryByTestId('add-provider-button')).toBeNull();
    } finally {
      vi.stubGlobal('matchMedia', originalMatchMedia);
    }
  });

  it('窗口从宽屏缩到窄屏时回到分组列表，不残留双栏', async () => {
    const originalMatchMedia = window.matchMedia;
    const viewport = stubViewport(true);
    try {
      renderWithI18n(<SettingsPanel {...makeProps()} />);
      expect(screen.getByTestId('settings-nav')).toBeTruthy();
      expect(screen.getByTestId('settings-detail')).toBeTruthy();

      await act(async () => {
        viewport.resize(false);
      });

      expect(screen.getByTestId('settings-nav')).toBeTruthy();
      expect(screen.queryByTestId('settings-detail')).toBeNull();
    } finally {
      vi.stubGlobal('matchMedia', originalMatchMedia);
    }
  });

  describe('自动保存与离开分类', () => {
    it('切换分类前提交防抖中的文本，成功直接离开', async () => {
      const props = makeProps();
      renderWithI18n(<SettingsPanel {...props} />);

      await userEvent.click(screen.getByTestId('settings-agent-tab'));
      const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: '切换前未失焦的草稿' } });

      await userEvent.click(screen.getByTestId('settings-data-tab'));

      await waitFor(() => {
        expect(props.onSaveAgentSettings).toHaveBeenCalledWith(
          expect.objectContaining({ systemPrompt: '切换前未失焦的草稿' }),
        );
      });
      await waitFor(() => {
        expect(screen.getByTestId('settings-data-tab')).toHaveAttribute('aria-current', 'page');
      });
      expect(screen.getByTestId('export-all-button')).toBeTruthy();
    });

    it('保存失败时停留在当前分类，保留输入并可重试或放弃', async () => {
      const onSaveAgentSettings = vi.fn().mockRejectedValue(new Error('storage down'));
      const props = makeProps({ onSaveAgentSettings });
      renderWithI18n(<SettingsPanel {...props} />);

      await userEvent.click(screen.getByTestId('settings-agent-tab'));
      const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: '无法保存的提示词' } });
      fireEvent.blur(input);

      await screen.findByTestId('agent-settings-save-status');
      await userEvent.click(screen.getByTestId('settings-data-tab'));

      // 未保存成功：不切换分类，草稿仍在，并解释停留原因
      expect(screen.getByTestId('settings-agent-tab')).toHaveAttribute('aria-current', 'page');
      expect(screen.queryByTestId('export-all-button')).toBeNull();
      expect((screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement).value).toBe(
        '无法保存的提示词',
      );
      expect(screen.getByTestId('settings-leave-blocked')).toBeTruthy();
      expect(screen.getByTestId('agent-settings-save-status-retry')).toBeTruthy();
      expect(screen.getByTestId('agent-settings-save-status-discard')).toBeTruthy();
    });

    it('自动保存不触发连接测试、导出或删除等独立操作', async () => {
      const provider = makeProvider();
      const onSaveProviders = vi.fn();
      const onTestConnection = vi.fn().mockResolvedValue({ ok: true });
      const props = makeProps({ providers: [provider], onSaveProviders, onTestConnection });
      renderWithI18n(<SettingsPanel {...props} />);

      await userEvent.click(screen.getByRole('button', { name: 'Agent' }));
      const input = screen.getByTestId('agent-system-prompt-input') as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: '自动保存的提示词' } });
      fireEvent.blur(input);
      await waitFor(() => expect(props.onSaveAgentSettings).toHaveBeenCalled());

      expect(onTestConnection).not.toHaveBeenCalled();
      expect(onSaveProviders).not.toHaveBeenCalled();
      expect(exportFullSnapshot).not.toHaveBeenCalled();
      expect(importFullSnapshot).not.toHaveBeenCalled();
    });

    it('开关写入失败时不得被待提交文本的一键离开悄悄丢弃', async () => {
      const onSaveReadOnlyMode = vi
        .fn()
        .mockRejectedValueOnce(new Error('write failed'))
        .mockResolvedValueOnce(undefined);
      const props = makeProps({ onSaveReadOnlyMode });
      renderWithI18n(<SettingsPanel {...props} />);

      await userEvent.click(screen.getByTestId('settings-agent-tab'));
      await userEvent.click(screen.getByTestId('read-only-mode-switch'));

      const status = await screen.findByTestId('agent-settings-save-status');
      expect(status.getAttribute('role')).toBe('alert');

      // 分类切换会先刷新待保存项：开关仍失败时不得离开
      await userEvent.click(screen.getByTestId('settings-data-tab'));
      expect(screen.getByTestId('settings-agent-tab')).toHaveAttribute('aria-current', 'page');
      expect(screen.getByTestId('settings-leave-blocked')).toBeTruthy();

      // 明确重试成功后才允许离开
      await userEvent.click(screen.getByTestId('agent-settings-save-status-retry'));
      await waitFor(() =>
        expect(screen.getByTestId('agent-settings-save-status').textContent).toContain('已保存'),
      );
      await userEvent.click(screen.getByTestId('settings-data-tab'));
      await waitFor(() =>
        expect(screen.getByTestId('settings-data-tab')).toHaveAttribute('aria-current', 'page'),
      );
    });

    it('Provider 写入失败时保留编辑表单并提示错误', async () => {
      const onSaveProviders = vi.fn().mockRejectedValue(new Error('quota'));
      const props = makeProps({ onSaveProviders });
      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      await userEvent.click(screen.getByTestId('add-provider-button'));
      await userEvent.click(screen.getByTestId('quick-custom'));
      await userEvent.type(screen.getByTestId('provider-name-input'), 'My Gateway');
      await userEvent.type(
        screen.getByTestId('provider-api-input'),
        'https://gateway.example.com/v1',
      );
      await userEvent.click(screen.getByTestId('provider-connection-next'));
      await userEvent.click(screen.getByTestId('add-model-button'));
      await userEvent.type(screen.getByPlaceholderText('Model ID'), 'qwen3-32b');
      await userEvent.type(screen.getByPlaceholderText('显示名称'), 'Qwen3 32B');
      await userEvent.click(screen.getByTestId('save-provider-button'));

      const error = await screen.findByTestId('provider-save-status');
      expect(error.getAttribute('role')).toBe('alert');
      // 失败不丢失刚填写的配置
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
      expect(screen.queryByTestId('add-provider-button')).toBeNull();
    });

    it('新建 Provider 未保存时阻止离开，可关闭表单后显式放弃', async () => {
      const props = makeProps();
      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      await userEvent.click(screen.getByTestId('add-provider-button'));
      await userEvent.click(screen.getByTestId('quick-custom'));
      await userEvent.type(screen.getByTestId('provider-name-input'), '未保存的 Provider');

      await userEvent.click(screen.getByTestId('settings-data-tab'));

      // 不静默丢弃表单：停留并说明原因
      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
      expect(screen.getByTestId('settings-leave-blocked').textContent).toContain(
        '未完成的 Provider 配置',
      );

      // 关闭表单 = 明确放弃
      await userEvent.click(
        within(screen.getByTestId('provider-wizard')).getByRole('button', { name: /返回/ }),
      );
      await userEvent.click(
        within(screen.getByTestId('quick-setup')).getByRole('button', { name: '稍后配置' }),
      );
      await userEvent.click(screen.getByTestId('settings-data-tab'));
      await waitFor(() =>
        expect(screen.getByTestId('settings-data-tab')).toHaveAttribute('aria-current', 'page'),
      );
    });

    it('已有 Provider 无效端点不保存且阻止离开，也不触发连接测试', async () => {
      const provider = makeProvider();
      const onSaveProviders = vi.fn();
      const onTestConnection = vi.fn().mockResolvedValue({ ok: true });
      const props = makeProps({ providers: [provider], onSaveProviders, onTestConnection });
      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      await userEvent.click(screen.getByRole('button', { name: '管理' }));
      const apiInput = screen.getByTestId('provider-api-input');
      await userEvent.clear(apiInput);
      await userEvent.type(apiInput, 'ftp://invalid.example/v1');
      fireEvent.blur(apiInput);

      await screen.findByTestId('provider-endpoint-error');
      await userEvent.click(screen.getByTestId('settings-data-tab'));

      expect(screen.getByTestId('provider-wizard')).toBeTruthy();
      expect(screen.getByTestId('settings-leave-blocked')).toBeTruthy();
      expect(onSaveProviders).not.toHaveBeenCalled();
      expect(onTestConnection).not.toHaveBeenCalled();
    });

    it('已有 Provider 有效端点自动保存，切换分类前完成写入并可直接离开', async () => {
      const provider = makeProvider({
        models: {
          'gpt-test': {
            id: 'gpt-test',
            name: 'GPT Test',
            limit: { context: 32768, output: 8192 },
            defaults: { maxOutputTokens: 4096 },
          },
        },
        defaultModelId: 'gpt-test',
      });
      const onSaveProviders = vi.fn().mockResolvedValue(undefined);
      const onTestConnection = vi.fn().mockResolvedValue({ ok: true });
      const props = makeProps({ providers: [provider], onSaveProviders, onTestConnection });
      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      await userEvent.click(screen.getByRole('button', { name: '管理' }));
      const apiInput = screen.getByTestId('provider-api-input');
      await userEvent.clear(apiInput);
      await userEvent.type(apiInput, 'http://localhost:8000/v1/new');
      fireEvent.blur(apiInput);

      await waitFor(() => expect(onSaveProviders).toHaveBeenCalled());
      const savedList = onSaveProviders.mock.calls.at(-1)?.[0] as ProviderConfig[];
      expect(savedList[0]?.api).toBe('http://localhost:8000/v1/new');
      expect(onTestConnection).not.toHaveBeenCalled();

      await userEvent.click(screen.getByTestId('settings-data-tab'));
      await waitFor(() =>
        expect(screen.getByTestId('settings-data-tab')).toHaveAttribute('aria-current', 'page'),
      );
    });

    it('已有 Provider 自动保存失败保留输入，放弃后恢复上次有效值', async () => {
      const provider = makeProvider({
        models: {
          'gpt-test': {
            id: 'gpt-test',
            name: 'GPT Test',
            limit: { context: 32768, output: 8192 },
            defaults: { maxOutputTokens: 4096 },
          },
        },
        defaultModelId: 'gpt-test',
      });
      const onSaveProviders = vi.fn().mockRejectedValue(new Error('storage denied'));
      const props = makeProps({ providers: [provider], onSaveProviders });
      renderWithI18n(<SettingsPanel {...props} />);
      await openProviderSettings();

      await userEvent.click(screen.getByRole('button', { name: '管理' }));
      const apiInput = screen.getByTestId('provider-api-input') as HTMLInputElement;
      await userEvent.clear(apiInput);
      await userEvent.type(apiInput, 'https://api.changed.example/v1');
      fireEvent.blur(apiInput);

      const status = await screen.findByTestId('provider-wizard-save-status');
      expect(status.getAttribute('role')).toBe('alert');
      expect(apiInput.value).toBe('https://api.changed.example/v1');

      fireEvent.click(screen.getByTestId('provider-wizard-save-status-discard'));
      await waitFor(() => expect(apiInput.value).toBe('https://api.test.com/v1'));
    });

    it('未保存的语音 Provider 草稿阻止离开，取消后可继续', async () => {
      renderWithI18n(<SettingsPanel {...makeProps()} />);

      await userEvent.click(screen.getByTestId('settings-asr-tab'));
      await userEvent.click(screen.getByTestId('asr-add-provider'));
      await userEvent.click(screen.getByTestId('asr-preset-deepseek-file'));
      await userEvent.type(screen.getByTestId('asr-draft-name'), ' 草稿');

      await userEvent.click(screen.getByTestId('settings-appearance-tab'));

      expect(screen.getByTestId('asr-engine')).toBeTruthy();
      expect(screen.getByTestId('settings-leave-blocked')).toBeTruthy();
      expect(screen.getByTestId('asr-draft-unsaved')).toBeTruthy();

      await userEvent.click(screen.getByTestId('asr-draft-cancel'));
      await userEvent.click(screen.getByTestId('settings-appearance-tab'));
      await waitFor(() =>
        expect(screen.getByTestId('settings-appearance-tab')).toHaveAttribute(
          'aria-current',
          'page',
        ),
      );
    });

    it('技能开关写入失败时显示错误，不产生未处理 rejection', async () => {
      const skillStore = SkillStore.getInstance() as unknown as {
        getAll: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
      };
      skillStore.getAll.mockResolvedValue([
        {
          id: 's1',
          name: 'Fail Skill',
          description: '',
          prompt: '',
          enabled: true,
          createdAt: 0,
          updatedAt: 0,
        },
      ]);
      skillStore.update.mockRejectedValueOnce(new Error('idb failed'));

      renderWithI18n(<SettingsPanel {...makeProps()} />);
      await userEvent.click(screen.getByTestId('settings-skills-tab'));

      const toggle = await screen.findByRole('switch', { name: 'Fail Skill' });
      fireEvent.click(toggle);

      await waitFor(() => expect(screen.getByText('更新技能失败，请重试。')).toBeTruthy());
    });
  });
});
