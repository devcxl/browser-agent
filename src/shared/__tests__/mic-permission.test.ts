import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MIC_PERMISSION_PAGE, openMicPermissionPage } from '../mic-permission';

const hoisted = vi.hoisted(() => ({
  create: vi.fn(),
  getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
}));

vi.stubGlobal('browser', {
  tabs: { create: hoisted.create },
  runtime: { getURL: hoisted.getURL },
});

describe('openMicPermissionPage', () => {
  beforeEach(() => {
    hoisted.create.mockReset();
    hoisted.getURL.mockClear();
  });

  it('打开完整扩展页面并返回 tab id', async () => {
    hoisted.create.mockResolvedValue({ id: 42 });

    await expect(openMicPermissionPage()).resolves.toBe(42);
    expect(hoisted.getURL).toHaveBeenCalledWith(MIC_PERMISSION_PAGE);
    expect(hoisted.create).toHaveBeenCalledWith({
      url: 'chrome-extension://test/mic-permission.html',
    });
  });

  it('新建标签页没有 id 时返回 undefined', async () => {
    hoisted.create.mockResolvedValue({});
    await expect(openMicPermissionPage()).resolves.toBeUndefined();
  });

  it('创建失败时向上抛出', async () => {
    hoisted.create.mockRejectedValue(new Error('blocked'));
    await expect(openMicPermissionPage()).rejects.toThrow('blocked');
  });
});
