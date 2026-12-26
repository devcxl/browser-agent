import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuickJSWASMModule } from 'quickjs-emscripten-core';

const mocks = vi.hoisted(() => ({ createQuickJsModule: vi.fn() }));
vi.mock('../quickjs-module', () => ({
  createQuickJsModule: mocks.createQuickJsModule,
}));

async function loadFresh() {
  vi.resetModules();
  return import('../quickjs-module-browser');
}

beforeEach(() => {
  mocks.createQuickJsModule.mockReset();
});

describe('quickjs-module-browser', () => {
  it('使用打包后的 wasm 资源 URL 创建模块并缓存', async () => {
    const fakeModule = {} as QuickJSWASMModule;
    mocks.createQuickJsModule.mockResolvedValue(fakeModule);
    const { loadQuickJsModule } = await loadFresh();

    const first = await loadQuickJsModule();
    const second = await loadQuickJsModule();

    expect(first).toBe(fakeModule);
    expect(second).toBe(fakeModule);
    expect(mocks.createQuickJsModule).toHaveBeenCalledTimes(1);
    const options = mocks.createQuickJsModule.mock.calls[0]?.[0] as { wasmLocation?: string };
    expect(typeof options.wasmLocation).toBe('string');
    expect(options.wasmLocation).toContain('emscripten-module');
  });

  it('加载失败时清空缓存并允许重试', async () => {
    mocks.createQuickJsModule
      .mockRejectedValueOnce(new Error('load failed'))
      .mockResolvedValueOnce({} as QuickJSWASMModule);
    const { loadQuickJsModule } = await loadFresh();

    await expect(loadQuickJsModule()).rejects.toThrow('load failed');
    await expect(loadQuickJsModule()).resolves.toEqual({});
    expect(mocks.createQuickJsModule).toHaveBeenCalledTimes(2);
  });
});
