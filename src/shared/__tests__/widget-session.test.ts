import { describe, expect, it, vi } from 'vitest';
import {
  WIDGET_TAB_SESSION_GET,
  WIDGET_TAB_SESSION_OPEN_INTENT,
  WIDGET_TAB_SESSION_PATCH,
  WIDGET_TAB_SESSION_PING,
  WIDGET_TAB_SESSION_SYNC,
  isWidgetOpenIntentRequest,
  isWidgetTabSessionGetRequest,
  isWidgetTabSessionSyncAck,
  isWidgetTabSessionMessage,
  isWidgetTabSessionPatchRequest,
  isWidgetTabSessionPingMessage,
  isWidgetTabSessionPingResponse,
  isWidgetTabSessionSyncMessage,
  normalizeWidgetOpenIntentResponse,
  normalizeWidgetTabSessionResponse,
  readWidgetSessionToken,
} from '../widget-session';

describe('浮窗标签会话协议', () => {
  it('只把两种已知类型识别为本协议消息', () => {
    expect(isWidgetTabSessionMessage({ type: WIDGET_TAB_SESSION_GET })).toBe(true);
    expect(isWidgetTabSessionMessage({ type: WIDGET_TAB_SESSION_PATCH, open: true })).toBe(true);
    expect(isWidgetTabSessionMessage({ type: 'other' })).toBe(false);
    expect(isWidgetTabSessionMessage(null)).toBe(false);
  });

  it('get 允许省略令牌，但拒绝非法令牌', () => {
    expect(isWidgetTabSessionGetRequest({ type: WIDGET_TAB_SESSION_GET })).toBe(true);
    expect(isWidgetTabSessionGetRequest({ type: WIDGET_TAB_SESSION_GET, token: 'abc' })).toBe(true);
    expect(isWidgetTabSessionGetRequest({ type: WIDGET_TAB_SESSION_GET, token: '' })).toBe(false);
    expect(isWidgetTabSessionGetRequest({ type: WIDGET_TAB_SESSION_GET, token: 1 })).toBe(false);
    expect(
      isWidgetTabSessionGetRequest({ type: WIDGET_TAB_SESSION_GET, token: 'x'.repeat(129) }),
    ).toBe(false);
  });

  it('patch 必须带至少一个有效字段，并允许清空会话 ID', () => {
    expect(isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH, open: false })).toBe(
      true,
    );
    expect(
      isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH, conversationId: null }),
    ).toBe(true);
    expect(
      isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH, conversationId: 'c1' }),
    ).toBe(true);
    expect(isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH })).toBe(false);
    expect(isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH, open: 'yes' })).toBe(
      false,
    );
    expect(
      isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH, conversationId: '' }),
    ).toBe(false);
    expect(isWidgetTabSessionPatchRequest({ type: 'other', open: true })).toBe(false);
    expect(
      isWidgetTabSessionPatchRequest({ type: WIDGET_TAB_SESSION_PATCH, token: '', open: true }),
    ).toBe(false);
  });

  it('规范化后台响应：损坏数据按无记录处理', () => {
    expect(
      normalizeWidgetTabSessionResponse({
        session: { token: 't1', open: true, conversationId: 'c1' },
      }),
    ).toEqual({ token: 't1', open: true, conversationId: 'c1' });
    expect(normalizeWidgetTabSessionResponse({ session: null })).toBeNull();
    expect(normalizeWidgetTabSessionResponse({ error: 'x' })).toBeNull();
    expect(normalizeWidgetTabSessionResponse({ session: { token: '', open: true } })).toBeNull();
    expect(
      normalizeWidgetTabSessionResponse({
        session: { token: 't', open: 'true', conversationId: null },
      }),
    ).toBeNull();
    expect(
      normalizeWidgetTabSessionResponse({
        session: { token: 't', open: true, conversationId: 7 },
      }),
    ).toBeNull();
    expect(normalizeWidgetTabSessionResponse(null)).toBeNull();
  });

  it('从 iframe 地址读取合法令牌', () => {
    expect(readWidgetSessionToken('?embedded=1&ws=abc-123')).toBe('abc-123');
    expect(readWidgetSessionToken('?embedded=1')).toBeUndefined();
    expect(readWidgetSessionToken('?embedded=1&ws=')).toBeUndefined();
    expect(readWidgetSessionToken('?embedded=1&ws=' + 'x'.repeat(129))).toBeUndefined();
  });

  it('地址解析失败时按无令牌处理，不抛错阻断浮窗', () => {
    const original = globalThis.URLSearchParams;
    vi.stubGlobal(
      'URLSearchParams',
      class {
        constructor() {
          throw new Error('bad search');
        }
      },
    );
    try {
      expect(readWidgetSessionToken('?ws=t')).toBeUndefined();
    } finally {
      vi.stubGlobal('URLSearchParams', original);
    }
  });
});

describe('浮窗同步 reload 与目标探测协议（#449 复审）', () => {
  it('同步消息允许可选 reload 布尔值，非法类型拒绝', () => {
    const session = { token: 't', open: false, conversationId: 'c' };
    expect(isWidgetTabSessionSyncMessage({ type: WIDGET_TAB_SESSION_SYNC, session })).toBe(true);
    expect(
      isWidgetTabSessionSyncMessage({ type: WIDGET_TAB_SESSION_SYNC, session, reload: true }),
    ).toBe(true);
    expect(
      isWidgetTabSessionSyncMessage({ type: WIDGET_TAB_SESSION_SYNC, session, reload: 'yes' }),
    ).toBe(false);
    expect(isWidgetTabSessionSyncMessage({ type: WIDGET_TAB_SESSION_SYNC, session: null })).toBe(
      false,
    );
    expect(isWidgetTabSessionSyncMessage(null)).toBe(false);
    expect(isWidgetTabSessionSyncMessage({ type: 'other' })).toBe(false);
  });

  it('ping 消息与 ok 响应识别', () => {
    expect(WIDGET_TAB_SESSION_PING).toBe('widget-tab-session:ping');
    expect(isWidgetTabSessionPingMessage({ type: WIDGET_TAB_SESSION_PING })).toBe(true);
    expect(isWidgetTabSessionPingMessage({ type: WIDGET_TAB_SESSION_SYNC })).toBe(false);
    expect(isWidgetTabSessionPingMessage(null)).toBe(false);
    expect(isWidgetTabSessionPingResponse({ ok: true })).toBe(true);
    expect(isWidgetTabSessionPingResponse({ ok: false })).toBe(false);
    expect(isWidgetTabSessionPingResponse(null)).toBe(false);
    expect(isWidgetTabSessionSyncAck({ ok: true })).toBe(true);
    expect(isWidgetTabSessionSyncAck({ ok: false })).toBe(false);
    expect(isWidgetTabSessionSyncAck(null)).toBe(false);
  });
});

describe('浮窗打开意图协议（#450）', () => {
  it('校验请求类型与可选令牌', () => {
    expect(isWidgetOpenIntentRequest({ type: WIDGET_TAB_SESSION_OPEN_INTENT })).toBe(true);
    expect(
      isWidgetOpenIntentRequest({ type: WIDGET_TAB_SESSION_OPEN_INTENT, token: 't1' }),
    ).toBe(true);
    expect(
      isWidgetOpenIntentRequest({ type: WIDGET_TAB_SESSION_OPEN_INTENT, token: '' }),
    ).toBe(false);
    expect(
      isWidgetOpenIntentRequest({ type: WIDGET_TAB_SESSION_OPEN_INTENT, token: 'x'.repeat(129) }),
    ).toBe(false);
    expect(isWidgetOpenIntentRequest({ type: WIDGET_TAB_SESSION_GET })).toBe(false);
    expect(isWidgetOpenIntentRequest(null)).toBe(false);
  });

  it('规范化打开意图响应：保留焦点/打开/错误并丢弃损坏会话', () => {
    expect(normalizeWidgetOpenIntentResponse({ action: 'focus-main' })).toEqual({
      action: 'focus-main',
    });
    expect(
      normalizeWidgetOpenIntentResponse({
        action: 'open',
        session: { token: 't', open: false, conversationId: 'c' },
      }),
    ).toEqual({
      action: 'open',
      session: { token: 't', open: false, conversationId: 'c' },
    });
    expect(
      normalizeWidgetOpenIntentResponse({ action: 'open', session: { token: '', open: true } }),
    ).toEqual({ action: 'open' });
    expect(normalizeWidgetOpenIntentResponse({ action: 'open' })).toEqual({ action: 'open' });
    expect(normalizeWidgetOpenIntentResponse({ action: 'open', session: null })).toEqual({
      action: 'open',
    });
    expect(normalizeWidgetOpenIntentResponse({ error: '来源不是本扩展' })).toEqual({
      error: '来源不是本扩展',
    });
    expect(normalizeWidgetOpenIntentResponse({ action: 'other' })).toBeNull();
    expect(normalizeWidgetOpenIntentResponse(null)).toBeNull();
  });
});
