import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { Conversation } from '@/shared/types';

const { manager, store } = vi.hoisted(() => ({
  manager: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    addSiteHint: vi.fn(),
  },
  store: {
    get: vi.fn(),
    set: vi.fn(),
  },
}));

vi.mock('@/conversation', () => ({
  ConversationManager: vi.fn(function () {
    return manager;
  }),
}));

vi.mock('@/shared/db/database', () => ({
  Database: { getInstance: vi.fn(() => ({})) },
}));

vi.mock('@/shared/storage', () => ({
  ConfigStore: { getInstance: vi.fn(() => store) },
}));

import { useConversations } from '../useConversations';

function conversation(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: id,
    titleGenerated: true,
    createdAt: 1,
    updatedAt: 1,
    messages: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.get.mockResolvedValue('conv-a');
  store.set.mockResolvedValue(undefined);
  manager.list.mockResolvedValue([
    conversation('conv-a', {
      title: '挑选相机',
      updatedAt: 2,
      siteHints: [{ host: 'camera.example', title: '映像馆' }],
    }),
    conversation('conv-b', { title: '查航班', updatedAt: 1 }),
  ]);
  manager.get.mockResolvedValue(conversation('conv-a'));
  manager.addSiteHint.mockResolvedValue([
    { host: 'flight.example', title: '航班' },
    { host: 'camera.example', title: '映像馆' },
  ]);
});

describe('useConversations', () => {
  it('列表带出站点线索；旧会话没有时保持可选', async () => {
    const { result } = renderHook(() => useConversations());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.list).toEqual([
      expect.objectContaining({
        id: 'conv-a',
        title: '挑选相机',
        siteHints: [{ host: 'camera.example', title: '映像馆' }],
      }),
      expect.objectContaining({ id: 'conv-b' }),
    ]);
  });

  it('recordSiteHint 写入并就地更新列表，不触发整页刷新', async () => {
    const { result } = renderHook(() => useConversations());
    await waitFor(() => expect(result.current.list).toHaveLength(2));
    manager.list.mockClear();

    await act(async () => {
      await expect(
        result.current.recordSiteHint('conv-a', { host: 'flight.example', title: '航班' }),
      ).resolves.toBe(true);
    });

    expect(manager.addSiteHint).toHaveBeenCalledWith('conv-a', {
      host: 'flight.example',
      title: '航班',
    });
    expect(result.current.list[0]?.siteHints?.map((hint) => hint.host)).toEqual([
      'flight.example',
      'camera.example',
    ]);
    expect(manager.list).not.toHaveBeenCalled();
  });

  it('线索写入失败返回 false，不伪装成功', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    manager.addSiteHint.mockRejectedValueOnce(new Error('db down'));
    const { result } = renderHook(() => useConversations());
    await waitFor(() => expect(result.current.list).toHaveLength(2));

    await act(async () => {
      await expect(
        result.current.recordSiteHint('conv-a', { host: 'camera.example' }),
      ).resolves.toBe(false);
    });
    expect(result.current.list[0]?.siteHints).toEqual([
      { host: 'camera.example', title: '映像馆' },
    ]);
    warn.mockRestore();
  });
});
