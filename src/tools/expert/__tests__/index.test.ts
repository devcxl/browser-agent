import { describe, expect, it, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import { createExpertTools } from '../index';

function createMockRpc(): IJsonRpcClient {
  return {
    request: vi.fn(),
    notify: vi.fn(),
    onRequest: vi.fn(),
    onNotification: vi.fn(),
    offRequest: vi.fn(),
    offNotification: vi.fn(),
    disconnect: vi.fn(),
    connected: true,
  };
}

describe('createExpertTools', () => {
  it('Chrome 注册 debugger 与 dnr 工具', () => {
    const tools = createExpertTools(createMockRpc(), 'chrome');
    expect(tools.some((tool) => tool.expertSwitch === 'debugger')).toBe(true);
    expect(tools.some((tool) => tool.expertSwitch === 'declarativeNetRequest')).toBe(true);
    expect(tools).toHaveLength(13);
  });

  it('Firefox 不注册 debugger 与 dnr 工具', () => {
    const tools = createExpertTools(createMockRpc(), 'firefox');
    expect(tools.some((tool) => tool.expertSwitch === 'debugger')).toBe(false);
    expect(tools.some((tool) => tool.expertSwitch === 'declarativeNetRequest')).toBe(false);
    expect(tools).toHaveLength(7);
  });
});
