import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbMock = {
  getConversation: vi.fn(),
  getMessagesByConversation: vi.fn(async () => []),
};

vi.mock('@/shared/db/database', () => ({
  Database: { getInstance: () => dbMock },
}));

vi.mock('@/shared/storage', () => ({
  ConfigStore: { getInstance: () => ({ get: vi.fn(), set: vi.fn() }) },
}));

const { exportConversationJson } = await import('../data-transfer');

/** 拦截 createObjectURL，拿到导出的 Blob 内容 */
async function captureExport(): Promise<string> {
  let captured: Blob | undefined;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = ((blob: Blob) => {
    captured = blob;
    return 'blob:mock';
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => undefined;
  try {
    await exportConversationJson('c1', '测试会话');
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
  if (!captured) throw new Error('未触发下载');
  return captured.text();
}

beforeEach(() => {
  dbMock.getConversation.mockReset();
  dbMock.getMessagesByConversation.mockReset();
  dbMock.getMessagesByConversation.mockResolvedValue([]);
});

describe('exportConversationJson', () => {
  it('单会话 JSON 不含未发送草稿与阅读位置', async () => {
    dbMock.getConversation.mockResolvedValue({
      id: 'c1',
      title: '测试会话',
      titleGenerated: true,
      createdAt: 1,
      updatedAt: 2,
      summary: null,
      summaryUpToIndex: 0,
      draft: '粘贴的私密凭据',
      readPosition: { scrollTop: 88, atBottom: false },
    });

    const text = await captureExport();
    const payload = JSON.parse(text);

    expect(text).not.toContain('粘贴的私密凭据');
    expect(payload.conversation).not.toHaveProperty('draft');
    expect(payload.conversation).not.toHaveProperty('readPosition');
    expect(payload.conversation).toMatchObject({ id: 'c1', title: '测试会话' });
  });

  it('会话不存在时抛错且不下载', async () => {
    dbMock.getConversation.mockResolvedValue(undefined);
    await expect(exportConversationJson('missing', 'x')).rejects.toThrow('会话不存在');
  });
});
