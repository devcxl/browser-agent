import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConfigStore } from '@/shared/storage';
import { createI18nMock } from '@/test/i18n-mock';

// ── browser.storage mock ────────────────────────────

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
});

afterEach(() => {
  ConfigStore.resetInstance();
});

function TestWrapper({ children }: { children: React.ReactNode }) {
  return children;
}

describe('ConfirmDialog', () => {
  const baseRequest = {
    affectedObjects: [
      { type: 'tab', title: 'Example', url: 'https://example.com', reason: '关闭标签页' },
    ],
    warnings: ['此操作不可撤销'],
    toolName: 'tabs_remove',
    params: { tabId: 1 },
  };

  it('renders tool name', () => {
    render(<ConfirmDialog request={baseRequest} onConfirm={vi.fn()} onCancel={vi.fn()} />, {
      wrapper: TestWrapper,
    });

    expect(screen.getByTestId('confirm-dialog')).toBeDefined();
    expect(screen.getByText(/tabs_remove/)).toBeDefined();
  });

  it('renders affected objects', () => {
    render(<ConfirmDialog request={baseRequest} onConfirm={vi.fn()} onCancel={vi.fn()} />, {
      wrapper: TestWrapper,
    });

    const items = screen.getAllByTestId('affected-item');
    expect(items.length).toBe(1);
    expect(screen.getByText('Example')).toBeDefined();
  });

  it('renders warnings', () => {
    render(<ConfirmDialog request={baseRequest} onConfirm={vi.fn()} onCancel={vi.fn()} />, {
      wrapper: TestWrapper,
    });

    expect(screen.getByText(/不可撤销/)).toBeDefined();
  });

  it('calls onConfirm when confirm clicked', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog request={baseRequest} onConfirm={onConfirm} onCancel={vi.fn()} />, {
      wrapper: TestWrapper,
    });

    await userEvent.click(screen.getByTestId('confirm-button'));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('calls onCancel when cancel clicked', async () => {
    const onCancel = vi.fn();
    render(<ConfirmDialog request={baseRequest} onConfirm={vi.fn()} onCancel={onCancel} />, {
      wrapper: TestWrapper,
    });

    await userEvent.click(screen.getByTestId('cancel-button'));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('renders with no affected objects', () => {
    render(
      <ConfirmDialog
        request={{ ...baseRequest, affectedObjects: [], warnings: [] }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.getByTestId('confirm-dialog')).toBeDefined();
  });

  describe('站点策略 ask', () => {
    const siteRequest = {
      ...baseRequest,
      site: { key: 'example.com', host: 'www.example.com', axis: 'act' as const },
    };

    it('展示 eTLD+1、作用范围与三态按钮', () => {
      render(
        <ConfirmDialog
          request={siteRequest}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          onSiteDecision={vi.fn()}
        />,
        { wrapper: TestWrapper },
      );

      expect(screen.getByTestId('confirm-site-key').textContent).toBe('example.com');
      expect(screen.getByTestId('confirm-site-scope').textContent).toContain('example.com');
      expect(screen.getByTestId('site-allow-once')).toBeDefined();
      expect(screen.getByTestId('site-allow-always')).toBeDefined();
      expect(screen.getByTestId('site-block')).toBeDefined();
      expect(screen.getByTestId('site-deny-once')).toBeDefined();
      expect(screen.queryByTestId('confirm-button')).toBeNull();
    });

    it('本次允许 / 始终允许 / 阻止分别触发对应决定', async () => {
      const onSiteDecision = vi.fn();
      render(
        <ConfirmDialog
          request={siteRequest}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          onSiteDecision={onSiteDecision}
        />,
        { wrapper: TestWrapper },
      );

      await userEvent.click(screen.getByTestId('site-allow-once'));
      await userEvent.click(screen.getByTestId('site-allow-always'));
      await userEvent.click(screen.getByTestId('site-block'));

      expect(onSiteDecision).toHaveBeenNthCalledWith(1, 'allow-once');
      expect(onSiteDecision).toHaveBeenNthCalledWith(2, 'allow-always');
      expect(onSiteDecision).toHaveBeenNthCalledWith(3, 'block');
    });

    it('仅本次拒绝不写入策略，走取消回调', async () => {
      const onCancel = vi.fn();
      const onSiteDecision = vi.fn();
      render(
        <ConfirmDialog
          request={siteRequest}
          onConfirm={vi.fn()}
          onCancel={onCancel}
          onSiteDecision={onSiteDecision}
        />,
        { wrapper: TestWrapper },
      );

      await userEvent.click(screen.getByTestId('site-deny-once'));

      expect(onCancel).toHaveBeenCalledOnce();
      expect(onSiteDecision).not.toHaveBeenCalled();
    });

    it('站点已允许时只读展示目标站点与作用范围', () => {
      render(
        <ConfirmDialog
          request={{ ...baseRequest, siteKey: 'example.com' }}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />,
        { wrapper: TestWrapper },
      );

      expect(screen.getByTestId('confirm-site-target-key').textContent).toBe('example.com');
      expect(screen.getByTestId('confirm-site-target').textContent).toContain('本次审批有效');
      expect(screen.getByTestId('confirm-button')).toBeDefined();
      expect(screen.queryByTestId('site-allow-once')).toBeNull();
    });

    it('敏感站点不提供始终允许', () => {
      render(
        <ConfirmDialog
          request={{ ...siteRequest, site: { ...siteRequest.site, sensitive: true } }}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          onSiteDecision={vi.fn()}
        />,
        { wrapper: TestWrapper },
      );

      expect(screen.getByTestId('confirm-site-sensitive')).toBeDefined();
      expect(screen.queryByTestId('site-allow-always')).toBeNull();
      expect(screen.getByTestId('site-allow-once')).toBeDefined();
      expect(screen.getByTestId('site-block')).toBeDefined();
    });

    it('无法解析站点时只能本次允许或阻止', () => {
      render(
        <ConfirmDialog
          request={{ ...siteRequest, site: { key: null, axis: 'read' as const } }}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          onSiteDecision={vi.fn()}
        />,
        { wrapper: TestWrapper },
      );

      expect(screen.getByTestId('confirm-site-key').textContent).toContain('未知站点');
      expect(screen.queryByTestId('site-allow-always')).toBeNull();
      expect(screen.getByTestId('site-allow-once')).toBeDefined();
    });

    it('未提供 onSiteDecision 时回退为允许一次/拒绝', async () => {
      const onConfirm = vi.fn();
      const onCancel = vi.fn();
      const { rerender } = render(
        <ConfirmDialog request={siteRequest} onConfirm={onConfirm} onCancel={onCancel} />,
        { wrapper: TestWrapper },
      );
      await userEvent.click(screen.getByTestId('site-allow-once'));
      expect(onConfirm).toHaveBeenCalledOnce();

      rerender(<ConfirmDialog request={siteRequest} onConfirm={onConfirm} onCancel={onCancel} />);
      await userEvent.click(screen.getByTestId('site-block'));
      expect(onCancel).toHaveBeenCalledOnce();
    });
  });

  describe('多站点一次确认', () => {
    const multiRequest = {
      ...baseRequest,
      sites: [
        { key: 'a.com', host: 'a.com', axis: 'read' as const },
        { key: 'b.com', host: 'b.com', axis: 'read' as const, sensitive: true },
      ],
    };

    it('列出待确认站点并提示只记住这些站点', () => {
      render(
        <ConfirmDialog
          request={multiRequest}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          onSiteDecision={vi.fn()}
        />,
        { wrapper: TestWrapper },
      );

      expect(screen.getByTestId('confirm-sites')).toBeDefined();
      expect(screen.getByTestId('confirm-sites-scope').textContent).toContain('2');
      const keys = screen.getAllByTestId('confirm-site-key').map((node) => node.textContent);
      expect(keys).toEqual(['a.com', 'b.com']);
      expect(screen.getAllByTestId('confirm-site-row')).toHaveLength(2);
      // 任一站点敏感即不提供「始终允许」。
      expect(screen.getByTestId('confirm-site-sensitive')).toBeDefined();
      expect(screen.queryByTestId('site-allow-always')).toBeNull();
      expect(screen.getByTestId('site-allow-once')).toBeDefined();
      expect(screen.getByTestId('site-block')).toBeDefined();
    });

    it('全部站点非敏感时可始终允许，决定回调一次', async () => {
      const onSiteDecision = vi.fn();
      render(
        <ConfirmDialog
          request={{
            ...multiRequest,
            sites: [
              { key: 'a.com', host: 'a.com', axis: 'read' },
              { key: 'b.com', host: 'b.com', axis: 'read' },
            ],
          }}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
          onSiteDecision={onSiteDecision}
        />,
        { wrapper: TestWrapper },
      );

      await userEvent.click(screen.getByTestId('site-allow-always'));
      expect(onSiteDecision).toHaveBeenCalledWith('allow-always');
    });
  });

  it('独立的交接入口只触发交接，不批准/拒绝或关闭当前请求', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const onSiteDecision = vi.fn();
    const onHandoff = vi.fn();
    render(
      <ConfirmDialog
        request={baseRequest}
        onConfirm={onConfirm}
        onCancel={onCancel}
        onSiteDecision={onSiteDecision}
        handoffAction={{
          label: '展开到主界面',
          hint: '保留当前审批请求',
          testId: 'confirm-handoff-action',
          onClick: onHandoff,
        }}
      />,
      { wrapper: TestWrapper },
    );

    const button = screen.getByTestId('confirm-handoff-action');
    expect(button).toHaveAttribute('title', '保留当前审批请求');
    await userEvent.click(button);
    expect(onHandoff).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onSiteDecision).not.toHaveBeenCalled();
    expect(screen.getByTestId('confirm-dialog')).toBeDefined();
  });

  it('交接进行中禁用交接入口但请求仍保持可见', () => {
    render(
      <ConfirmDialog
        request={baseRequest}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        handoffAction={{ label: '返回悬浮聊天', busy: true, onClick: vi.fn() }}
      />,
      { wrapper: TestWrapper },
    );
    expect(screen.getByTestId('confirm-handoff-action')).toBeDisabled();
    expect(screen.getByTestId('confirm-dialog')).toBeDefined();
  });

  it('展示 code_run 代码预览、大小、超时与可调用工具', () => {
    render(
      <ConfirmDialog
        request={{
          ...baseRequest,
          toolName: 'code_run',
          params: { code: 'console.log(1)', timeoutMs: 30000 },
          codePreview: {
            code: 'console.log(1)',
            sizeBytes: 14,
            timeoutMs: 30000,
            tools: ['tab_search', 'page_snapshot'],
            truncated: false,
          },
        }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.getByTestId('confirm-code-preview')).toBeDefined();
    expect(screen.getByTestId('confirm-code-preview-code').textContent).toBe('console.log(1)');
    expect(screen.getByTestId('confirm-code-preview-size').textContent).toContain('14');
    expect(screen.getByTestId('confirm-code-preview-timeout').textContent).toContain('30000');
    expect(screen.getByText('tab_search')).toBeDefined();
    expect(screen.getByText('page_snapshot')).toBeDefined();
    expect(screen.queryByTestId('confirm-code-preview-truncated')).toBeNull();
  });

  it('代码预览截断时提示，且无工具时显示空状态', () => {
    render(
      <ConfirmDialog
        request={{
          ...baseRequest,
          toolName: 'code_run',
          params: { code: 'x' },
          codePreview: {
            code: 'x'.repeat(10),
            sizeBytes: 5000,
            timeoutMs: 60000,
            tools: [],
            truncated: true,
          },
        }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.getByTestId('confirm-code-preview-truncated')).toBeDefined();
    expect(screen.getByText('当前运行没有可调用的只读工具')).toBeDefined();
  });
});
