import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import {
  createCookiesGetAllTool,
  createCookiesGetTool,
  createCookiesSetTool,
} from '../cookies-tools';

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

describe('Cookies 工具 preflight 缺省字段分支', () => {
  it('cookies_get 在参数缺省或类型非法时受影响对象字段为 undefined', async () => {
    const tool = createCookiesGetTool(createMockRpc());

    const missing = await tool.preflight!({});
    expect(missing.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      id: undefined,
      url: undefined,
    });

    const wrongType = await tool.preflight!({ name: 1, url: 2 });
    expect(wrongType.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      id: undefined,
      url: undefined,
    });
  });

  it('cookies_getAll 在参数缺省时 url/title 为 undefined，提供时正确展示', async () => {
    const tool = createCookiesGetAllTool(createMockRpc());

    const result = await tool.preflight!({});
    expect(result.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      url: undefined,
      title: undefined,
    });

    const wrongType = await tool.preflight!({ url: 1, domain: 2 });
    expect(wrongType.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      url: undefined,
      title: undefined,
    });

    const provided = await tool.preflight!({
      url: 'https://example.com',
      domain: '.example.com',
    });
    expect(provided.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      url: 'https://example.com',
      title: 'domain: .example.com',
    });
  });

  it('cookies_set 在参数缺省时 id/url 为 undefined，提供时正确展示', async () => {
    const tool = createCookiesSetTool(createMockRpc());

    const result = await tool.preflight!({});
    expect(result.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      id: undefined,
      url: undefined,
    });

    const provided = await tool.preflight!({
      url: 'https://example.com',
      name: 'session',
      value: 'v',
    });
    expect(provided.affectedObjects[0]).toMatchObject({
      type: 'cookie',
      id: 'session',
      url: 'https://example.com',
    });
  });
});
