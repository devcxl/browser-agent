import { describe, it, expect, vi } from 'vitest';
import type { IJsonRpcClient } from '@/shared/types';
import { createOpenAiRealtimeAdapter } from '../client-factory';

describe('createOpenAiRealtimeAdapter', () => {
  it('按 providerId 向后台请求短期凭证', async () => {
    const request = vi.fn(async () => ({ value: 'ek_1', expiresAt: 1, model: 'm' }));
    const rpc = { request } as unknown as IJsonRpcClient;
    let captured: Record<string, unknown> | undefined;
    const adapter = createOpenAiRealtimeAdapter(
      {
        id: 'oai',
        name: 'OpenAI',
        kind: 'streaming',
        type: 'openai-realtime',
        apiKey: 'sk-should-not-be-used',
      },
      rpc,
    );

    // 通过 startStreaming 触发；用假的 connector 截获 ephemeral key，避免真实 WebRTC
    const connect = vi.fn(async (options: Record<string, unknown>) => {
      captured = options;
      return { send: vi.fn(), close: vi.fn() };
    });
    const mutable = adapter as unknown as { connect: typeof connect };
    mutable.connect = connect;

    await adapter.startStreaming({});
    expect(request).toHaveBeenCalledWith('asr.openaiClientSecret', { providerId: 'oai' });
    expect(captured?.ephemeralKey).toBe('ek_1');
  });
});
