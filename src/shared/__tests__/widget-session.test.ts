import { describe, expect, it, vi } from 'vitest';
import {
  WIDGET_TAB_SESSION_GET,
  WIDGET_TAB_SESSION_PATCH,
  isWidgetTabSessionGetRequest,
  isWidgetTabSessionMessage,
  isWidgetTabSessionPatchRequest,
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
