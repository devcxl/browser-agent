import { describe, it, expect } from 'vitest';
import {
  DEFAULT_WEBMCP_SETTINGS,
  isWebMcpOriginAllowed,
  normalizeWebMcpOrigin,
  normalizeWebMcpSettings,
} from '../webmcp-settings';

describe('normalizeWebMcpOrigin', () => {
  it('接受 http/https 并归一化到 origin', () => {
    expect(normalizeWebMcpOrigin('https://example.com/path?q=1')).toBe('https://example.com');
    expect(normalizeWebMcpOrigin('http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000');
  });

  it('拒绝非 http/https 与无效值', () => {
    expect(normalizeWebMcpOrigin('ftp://example.com')).toBeUndefined();
    expect(normalizeWebMcpOrigin('not-a-url')).toBeUndefined();
    expect(normalizeWebMcpOrigin('')).toBeUndefined();
    expect(normalizeWebMcpOrigin(42)).toBeUndefined();
  });
});

describe('normalizeWebMcpSettings', () => {
  it('缺失/非法值返回默认设置', () => {
    expect(normalizeWebMcpSettings(undefined)).toEqual(DEFAULT_WEBMCP_SETTINGS);
    expect(normalizeWebMcpSettings('x')).toEqual(DEFAULT_WEBMCP_SETTINGS);
    expect(normalizeWebMcpSettings([])).toEqual(DEFAULT_WEBMCP_SETTINGS);
  });

  it('只保留合法 origin 并去重', () => {
    const settings = normalizeWebMcpSettings({
      enabled: true,
      allowedOrigins: [
        'https://example.com/path',
        'https://example.com',
        'ftp://nope.test',
        'not-a-url',
        'http://localhost:3000',
      ],
    });

    expect(settings).toEqual({
      enabled: true,
      allowedOrigins: ['https://example.com', 'http://localhost:3000'],
    });
  });

  it('enabled 只接受布尔 true', () => {
    expect(normalizeWebMcpSettings({ enabled: 'true' }).enabled).toBe(false);
    expect(normalizeWebMcpSettings({ enabled: true }).enabled).toBe(true);
  });
});

describe('isWebMcpOriginAllowed', () => {
  const settings = {
    enabled: true,
    allowedOrigins: ['https://example.com'],
  };

  it('匹配归一化后的 origin', () => {
    expect(isWebMcpOriginAllowed(settings, 'https://example.com/foo')).toBe(true);
    expect(isWebMcpOriginAllowed(settings, 'https://example.com:443')).toBe(true);
  });

  it('未授权与无效 origin 返回 false', () => {
    expect(isWebMcpOriginAllowed(settings, 'https://other.test')).toBe(false);
    expect(isWebMcpOriginAllowed(settings, undefined)).toBe(false);
    expect(isWebMcpOriginAllowed(settings, 'not-a-url')).toBe(false);
  });
});
