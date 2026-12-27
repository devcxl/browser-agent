import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDebugEnabled, logger, setDebugEnabled } from '../logger';

describe('logger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setDebugEnabled(false);
  });

  it('debug 默认关闭，开启后转发到 console.debug', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    setDebugEnabled(false);
    expect(isDebugEnabled()).toBe(false);

    logger.debug('hidden', 1);
    expect(debugSpy).not.toHaveBeenCalled();

    setDebugEnabled(true);
    expect(isDebugEnabled()).toBe(true);
    logger.debug('shown', 2);
    expect(debugSpy).toHaveBeenCalledWith('shown', 2);
  });

  it('info/warn/error 始终转发到对应 console 方法', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    logger.info('[Tag] info', { a: 1 });
    logger.warn('[Tag] warn', new Error('warn'));
    logger.error('[Tag] error', new Error('error'));

    expect(infoSpy).toHaveBeenCalledWith('[Tag] info', { a: 1 });
    expect(warnSpy).toHaveBeenCalledWith('[Tag] warn', expect.any(Error));
    expect(errorSpy).toHaveBeenCalledWith('[Tag] error', expect.any(Error));
  });
});
