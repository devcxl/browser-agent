import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Conversation } from '@/shared/types/conversation';

const hoisted = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn() }));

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

import { DataSettingsSection } from '../components/settings/DataSettingsSection';

function conversation(
  id: string,
  grants?: Record<string, { grantedAt: number }>,
): Conversation {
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
});
