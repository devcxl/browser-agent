import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadWidgetTabSession,
  requestWidgetOpenIntent,
  updateWidgetTabSession,
} from '../widget-session-client';
import {
  WIDGET_TAB_SESSION_GET,
  WIDGET_TAB_SESSION_OPEN_INTENT,
  WIDGET_TAB_SESSION_PATCH,
} from '../widget-session';

/** 只暴露 sendMessage 的运行时替身；返回给定响应或抛出给定错误 */
function stubRuntime(
  sendMessage: (message: unknown) => Promise<unknown>,
): ReturnType<typeof vi.fn> {
  const spy = vi.fn(sendMessage);
  vi.stubGlobal('browser', { runtime: { sendMessage: spy } });
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('浮窗标签会话客户端', () => {
  it('运行时不可用时直接返回 null，不发送消息', async () => {
    vi.stubGlobal('browser', { runtime: {} });

    await expect(loadWidgetTabSession('t')).resolves.toBeNull();
    await expect(updateWidgetTabSession({ open: true })).resolves.toBeNull();
    await expect(requestWidgetOpenIntent('t')).resolves.toBeNull();
  });

  it('没有 browser 全局时也按不可用处理', async () => {
    vi.stubGlobal('browser', undefined);

    await expect(loadWidgetTabSession()).resolves.toBeNull();
    await expect(updateWidgetTabSession({ open: false })).resolves.toBeNull();
  });

  it('带令牌读取时发送 get 请求并返回规范化快照', async () => {
    const spy = stubRuntime(async () => ({
      session: { token: 't1', open: true, conversationId: 'c1' },
    }));

    await expect(loadWidgetTabSession('t1')).resolves.toEqual({
      token: 't1',
      open: true,
      conversationId: 'c1',
    });
    expect(spy).toHaveBeenCalledWith({ type: WIDGET_TAB_SESSION_GET, token: 't1' });
  });

  it('不带令牌读取时按发送标签请求，响应损坏按 null 处理', async () => {
    const spy = stubRuntime(async () => ({ session: { token: '', open: true } }));

    await expect(loadWidgetTabSession()).resolves.toBeNull();
    expect(spy).toHaveBeenCalledWith({ type: WIDGET_TAB_SESSION_GET });
  });

  it('后台返回错误或拒绝时读取返回 null', async () => {
    stubRuntime(async () => ({ error: '后台未就绪' }));
    await expect(loadWidgetTabSession('t')).resolves.toBeNull();

    stubRuntime(async () => {
      throw new Error('no receiver');
    });
    await expect(loadWidgetTabSession('t')).resolves.toBeNull();
  });

  it('上报开合与会话时发送 patch 请求，并返回后台确认的最新快照', async () => {
    const spy = stubRuntime(async () => ({
      session: { token: 't2', open: false, conversationId: null },
    }));

    await expect(updateWidgetTabSession({ token: 't1', open: false })).resolves.toEqual({
      token: 't2',
      open: false,
      conversationId: null,
    });
    expect(spy).toHaveBeenCalledWith({
      type: WIDGET_TAB_SESSION_PATCH,
      token: 't1',
      open: false,
    });
  });

  it('上报失败（拒绝或后台报错）均返回 null，不影响界面', async () => {
    stubRuntime(async () => {
      throw new Error('no receiver');
    });
    await expect(updateWidgetTabSession({ conversationId: 'c1' })).resolves.toBeNull();

    stubRuntime(async () => ({ error: '来源不是本扩展' }));
    await expect(updateWidgetTabSession({ open: true })).resolves.toBeNull();
  });

  it('点球打开意图：焦点主界面与打开浮窗均按协议返回，失败降级 null', async () => {
    const spy = stubRuntime(async () => ({ action: 'focus-main' }));
    await expect(requestWidgetOpenIntent('t1')).resolves.toEqual({ action: 'focus-main' });
    expect(spy).toHaveBeenCalledWith({ type: WIDGET_TAB_SESSION_OPEN_INTENT, token: 't1' });

    stubRuntime(async () => ({
      action: 'open',
      session: { token: 't1', open: false, conversationId: 'c1' },
    }));
    await expect(requestWidgetOpenIntent()).resolves.toEqual({
      action: 'open',
      session: { token: 't1', open: false, conversationId: 'c1' },
    });

    // 会话快照损坏时仍按“打开”处理但不携带损坏会话
    stubRuntime(async () => ({ action: 'open', session: { token: '', open: true } }));
    await expect(requestWidgetOpenIntent('t')).resolves.toEqual({ action: 'open' });

    stubRuntime(async () => ({ error: '来源不是本扩展' }));
    await expect(requestWidgetOpenIntent('t')).resolves.toEqual({ error: '来源不是本扩展' });

    stubRuntime(async () => ({ action: 'unknown' }));
    await expect(requestWidgetOpenIntent('t')).resolves.toBeNull();

    stubRuntime(async () => {
      throw new Error('no receiver');
    });
    await expect(requestWidgetOpenIntent('t')).resolves.toBeNull();
  });
});
