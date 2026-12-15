import { describe, it, expect, vi } from 'vitest';
import {
  PROVIDER_PRESETS,
  createProviderFromPreset,
  discoverModelIds,
  findPresetForProvider,
  mergeDiscoveredModels,
  parseModelIds,
} from '../presets';

describe('PROVIDER_PRESETS', () => {
  it('每个预设都包含合法的推荐模型与端点', () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.api).toMatch(/^https?:\/\//);
      expect(preset.name.length).toBeGreaterThan(0);
      for (const model of preset.models) {
        // 与 provider-readiness 的有效模型规则一致：context > output > 0
        expect(model.limit?.context ?? 0).toBeGreaterThan(model.limit?.output ?? 0);
        expect(model.limit?.output ?? 0).toBeGreaterThan(0);
        expect(model.defaults?.maxOutputTokens ?? 0).toBeGreaterThan(0);
        expect(model.defaults?.maxOutputTokens ?? 0).toBeLessThanOrEqual(model.limit?.output ?? 0);
        expect(model.tool_call).toBe(true);
      }
      if (preset.models.length > 0) {
        expect(preset.models.some((model) => model.id === preset.defaultModelId)).toBe(true);
      }
    }
  });

  it('Ollama 本地预设不需要 Key，也没有内置模型', () => {
    const ollama = PROVIDER_PRESETS.find((preset) => preset.id === 'ollama');
    expect(ollama).toMatchObject({
      requiresKey: false,
      local: true,
      api: 'http://localhost:11434/v1',
    });
    expect(ollama?.models).toEqual([]);
  });

  it('从预设创建 Provider 快照并标记 presetId', () => {
    const preset = PROVIDER_PRESETS.find((item) => item.id === 'deepseek')!;
    const provider = createProviderFromPreset(preset, 'sk-test');

    expect(provider).toMatchObject({
      name: 'DeepSeek',
      presetId: 'deepseek',
      sourceProviderId: 'deepseek',
      api: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      isLocal: false,
      defaultModelId: 'deepseek-v4-flash',
    });
    expect(Object.keys(provider.models ?? {})).toHaveLength(preset.models.length);
    // 快照必须深拷贝（含嵌套 limit/defaults），避免运行时修改污染预设
    const source = preset.models.find((item) => item.id === 'deepseek-v4-flash')!;
    const cloned = provider.models!['deepseek-v4-flash']!;
    expect(cloned).not.toBe(source);
    expect(cloned.limit).not.toBe(source.limit);
    expect(cloned.defaults).not.toBe(source.defaults);
  });

  it('克隆模型时容忍缺失 limit/defaults 的第三方模型', () => {
    const provider = createProviderFromPreset(
      {
        id: 'synthetic',
        name: 'Synthetic',
        api: 'https://api.example.com/v1',
        npm: '@ai-sdk/openai-compatible',
        docsUrl: 'https://example.com/docs',
        requiresKey: false,
        defaultModelId: 'basic',
        models: [{ id: 'basic', name: 'Basic' }],
      },
      '',
    );

    expect(provider.models?.basic).toEqual({ id: 'basic', name: 'Basic' });
    expect(provider.defaultModelId).toBe('basic');
  });

  it('按 presetId 或 models.dev 目录 id 找到预设', () => {
    expect(
      findPresetForProvider({ id: 'x', name: 'x', apiKey: '', isLocal: false, presetId: 'qwen' })
        ?.id,
    ).toBe('qwen');
    expect(
      findPresetForProvider({
        id: 'x',
        name: 'x',
        apiKey: '',
        isLocal: false,
        sourceProviderId: 'moonshotai-cn',
      })?.id,
    ).toBe('kimi');
    expect(
      findPresetForProvider({ id: 'x', name: 'x', apiKey: '', isLocal: false }),
    ).toBeUndefined();
  });
});

describe('parseModelIds', () => {
  it('解析 OpenAI 兼容的 data[].id', () => {
    expect(parseModelIds({ data: [{ id: 'a' }, { id: ' b ' }, {}, { id: '' }] })).toEqual([
      'a',
      'b',
    ]);
  });

  it('忽略非法结构', () => {
    expect(parseModelIds(null)).toEqual([]);
    expect(parseModelIds({ data: 'nope' })).toEqual([]);
    expect(parseModelIds([])).toEqual([]);
    expect(parseModelIds({ data: [null, 'x', { id: 1 }] })).toEqual([]);
  });
});

describe('mergeDiscoveredModels', () => {
  it('保留已存在的模型能力，新模型使用保守默认值', () => {
    const existing = {
      a: {
        id: 'a',
        name: 'A',
        limit: { context: 100_000, output: 8_192 },
        tool_call: true,
      },
    };
    const merged = mergeDiscoveredModels(existing, ['a', 'b', ' ', 'a']);

    expect(merged.a).toBe(existing.a);
    expect(merged.b).toMatchObject({
      id: 'b',
      name: 'b',
      tool_call: true,
      reasoning: false,
      limit: { context: 32_768, output: 8_192 },
      defaults: { maxOutputTokens: 4_096 },
    });
  });
});

describe('discoverModelIds', () => {
  it('请求 /models 并携带 Bearer，去掉端点尾斜杠', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: 'a' }, { id: 'b' }] }), { status: 200 }),
      );

    await expect(
      discoverModelIds(
        { api: 'https://api.test/v1///', apiKey: 'sk-test' },
        fetchImpl as unknown as typeof fetch,
      ),
    ).resolves.toEqual(['a', 'b']);

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.test/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer sk-test' }),
      }),
    );
  });

  it('请求 /models 时携带 x-session-id 并拒绝覆盖变体', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));

    await discoverModelIds(
      {
        api: 'https://api.test/v1',
        extraHeaders: { 'X-Session-Id': 'spoofed', 'X-Custom': '1' },
      },
      fetchImpl as unknown as typeof fetch,
      'conv-discovery-1',
    );

    const headers = (fetchImpl.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['x-session-id']).toBe('conv-discovery-1');
    expect(headers['X-Custom']).toBe('1');
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'x-session-id')).toHaveLength(1);
  });

  it('没有 api 时回退到 endpoint 字段', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'x' }] }), { status: 200 }));

    await expect(
      discoverModelIds(
        { endpoint: 'https://fallback.test/v1' },
        fetchImpl as unknown as typeof fetch,
      ),
    ).resolves.toEqual(['x']);
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://fallback.test/v1/models');
  });

  it('透传额外 headers，未填 Key 时不带 Authorization', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: [] }), { status: 200 }));

    await discoverModelIds(
      { api: 'https://api.test/v1', extraHeaders: { 'X-Custom': '1' } },
      fetchImpl as unknown as typeof fetch,
    );

    const headers = (fetchImpl.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['X-Custom']).toBe('1');
    expect(headers.Authorization).toBeUndefined();
  });

  it('非 2xx / 缺端点时抛错', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));

    await expect(
      discoverModelIds({ api: 'https://api.test/v1' }, fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow('HTTP 401');
    await expect(discoverModelIds({ api: '' })).rejects.toThrow('missing endpoint');
  });
});
