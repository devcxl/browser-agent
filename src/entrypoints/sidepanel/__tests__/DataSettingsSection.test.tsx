import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Conversation } from '@/shared/types/conversation';

const hoisted = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
  configGet: vi.fn(),
  configSet: vi.fn(),
}));

vi.mock('@/shared/db/database', () => ({
  Database: { getInstance: vi.fn(() => ({})) },
}));
vi.mock('@/conversation', () => ({
  ConversationManager: class {
    list = hoisted.list;
    update = hoisted.update;
  },
}));
vi.mock('@/shared/data-transfer', () => ({
  exportFullSnapshot: vi.fn(),
  importFullSnapshot: vi.fn(),
}));
vi.mock('@/shared/storage', () => ({
  ConfigStore: {
    getInstance: vi.fn(() => ({
      get: hoisted.configGet,
      set: hoisted.configSet,
    })),
  },
}));

import { DataSettingsSection } from '../components/settings/DataSettingsSection';

function conversation(id: string, grants?: Record<string, { grantedAt: number }>): Conversation {
  return {
    id,
    title: id,
    titleGenerated: true,
    createdAt: 1,
    updatedAt: 1,
    messages: [],
    ...(grants ? { sensitiveDataGrants: grants } : {}),
    sensitiveDataGranted: false,
  };
}

describe('DataSettingsSection 撤销敏感数据授权', () => {
  beforeEach(() => {
    hoisted.list.mockReset();
    hoisted.update.mockReset();
    hoisted.configGet.mockReset();
    hoisted.configSet.mockReset();
    hoisted.configGet.mockResolvedValue({ enabled: false, allowedOrigins: [] });
    hoisted.configSet.mockResolvedValue(undefined);
  });

  it('只清除有授权的会话并显示数量', async () => {
    hoisted.list.mockResolvedValue([
      conversation('c1', { p1: { grantedAt: 1 } }),
      conversation('c2'),
      conversation('c3', { p2: { grantedAt: 2 } }),
    ]);

    render(<DataSettingsSection />);
    await userEvent.click(screen.getByTestId('revoke-grants-button'));

    await waitFor(() => expect(hoisted.update).toHaveBeenCalledTimes(2));
    expect(hoisted.update).toHaveBeenCalledWith('c1', { sensitiveDataGrants: {} });
    expect(hoisted.update).toHaveBeenCalledWith('c3', { sensitiveDataGrants: {} });
    expect(screen.getByTestId('revoke-grants-result').textContent).toContain('2');
  });

  it('没有授权时不更新并给出说明', async () => {
    hoisted.list.mockResolvedValue([conversation('c1')]);

    render(<DataSettingsSection />);
    await userEvent.click(screen.getByTestId('revoke-grants-button'));

    await waitFor(() => expect(screen.getByTestId('revoke-grants-result')).toBeDefined());
    expect(hoisted.update).not.toHaveBeenCalled();
  });

  it('开启 WebMCP 并持久化设置', async () => {
    hoisted.list.mockResolvedValue([]);
    render(<DataSettingsSection />);
    const toggle = await screen.findByTestId('webmcp-enabled');
    await userEvent.click(toggle);

    await waitFor(() =>
      expect(hoisted.configSet).toHaveBeenCalledWith('webmcpSettings', {
        enabled: true,
        allowedOrigins: [],
      }),
    );
  });

  it('添加站点时归一化为 origin', async () => {
    hoisted.list.mockResolvedValue([]);
    render(<DataSettingsSection />);

    await userEvent.type(
      await screen.findByTestId('webmcp-origin-input'),
      'https://example.com/path',
    );
    await userEvent.click(screen.getByTestId('webmcp-origin-add'));

    await waitFor(() =>
      expect(hoisted.configSet).toHaveBeenCalledWith('webmcpSettings', {
        enabled: false,
        allowedOrigins: ['https://example.com'],
      }),
    );
  });

  it('重复添加已授权站点给出提示且不写入', async () => {
    hoisted.list.mockResolvedValue([]);
    hoisted.configGet.mockResolvedValue({
      enabled: true,
      allowedOrigins: ['https://example.com'],
    });
    render(<DataSettingsSection />);

    await userEvent.type(await screen.findByTestId('webmcp-origin-input'), 'https://example.com');
    await userEvent.click(screen.getByTestId('webmcp-origin-add'));

    await waitFor(() => expect(screen.getByTestId('webmcp-error').textContent).toContain('已授权'));
    expect(hoisted.configSet).not.toHaveBeenCalled();
  });

  it('撤销站点授权', async () => {
    hoisted.list.mockResolvedValue([]);
    hoisted.configGet.mockResolvedValue({
      enabled: true,
      allowedOrigins: ['https://example.com'],
    });
    render(<DataSettingsSection />);

    await userEvent.click(await screen.findByTestId('webmcp-remove-0'));

    await waitFor(() =>
      expect(hoisted.configSet).toHaveBeenCalledWith('webmcpSettings', {
        enabled: true,
        allowedOrigins: [],
      }),
    );
  });

  it('非法 origin 给出错误且不写入', async () => {
    hoisted.list.mockResolvedValue([]);
    render(<DataSettingsSection />);

    await userEvent.type(await screen.findByTestId('webmcp-origin-input'), 'not-a-url');
    await userEvent.click(screen.getByTestId('webmcp-origin-add'));

    await waitFor(() => expect(screen.getByTestId('webmcp-error').textContent).toContain('http'));
    expect(hoisted.configSet).not.toHaveBeenCalledWith(
      'webmcpSettings',
      expect.objectContaining({ allowedOrigins: ['not-a-url'] }),
    );
  });

  describe('站点权限列表', () => {
    function mockSitePolicy(sites: Record<string, unknown>) {
      hoisted.configGet.mockImplementation(async (key: string) => {
        if (key === 'webmcpSettings') return { enabled: false, allowedOrigins: [] };
        if (key === 'sitePolicy') return { version: 1, sites };
        return null;
      });
    }

    it('空列表给出说明并禁用清空按钮', async () => {
      hoisted.list.mockResolvedValue([]);
      mockSitePolicy({});
      render(<DataSettingsSection />);

      expect(await screen.findByTestId('site-policy-empty')).toBeDefined();
      expect((screen.getByTestId('site-policy-clear') as HTMLButtonElement).disabled).toBe(true);
    });

    it('展示站点两轴状态并可单条删除', async () => {
      hoisted.list.mockResolvedValue([]);
      mockSitePolicy({
        'example.com': { read: 'allow', act: 'ask', updatedAt: 1 },
        'bank.example': { read: 'ask', act: 'block', updatedAt: 2 },
      });
      render(<DataSettingsSection />);

      const first = await screen.findByTestId('site-policy-item-0');
      expect(first.textContent).toContain('example.com');
      expect(first.textContent).toContain('允许');
      expect(first.textContent).toContain('每次询问');
      expect(screen.getByTestId('site-policy-item-1').textContent).toContain('bank.example');

      await userEvent.click(screen.getByTestId('site-policy-remove-0'));
      await waitFor(() =>
        expect(hoisted.configSet).toHaveBeenCalledWith('sitePolicy', {
          version: 1,
          sites: { 'bank.example': { read: 'ask', act: 'block', updatedAt: 2 } },
        }),
      );
    });

    it('清空全部站点权限', async () => {
      hoisted.list.mockResolvedValue([]);
      mockSitePolicy({ 'example.com': { read: 'allow', act: 'allow', updatedAt: 1 } });
      render(<DataSettingsSection />);

      await screen.findByTestId('site-policy-item-0');
      await userEvent.click(screen.getByTestId('site-policy-clear'));

      await waitFor(() =>
        expect(hoisted.configSet).toHaveBeenCalledWith('sitePolicy', { version: 1, sites: {} }),
      );
    });
  });
});
