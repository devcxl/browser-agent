import { describe, expect, it } from 'vitest';
import {
  SENSITIVE_HOSTS,
  SENSITIVE_HOSTS_VERSION,
  SENSITIVE_HOST_CATEGORIES,
  matchSensitiveHost,
} from '../sensitive-hosts';

describe('SENSITIVE_HOSTS', () => {
  it('版本固定为 1，类别都在枚举内', () => {
    expect(SENSITIVE_HOSTS_VERSION).toBe(1);
    for (const rule of SENSITIVE_HOSTS) {
      expect(SENSITIVE_HOST_CATEGORIES).toContain(rule.category);
    }
  });

  it('host 为小写、无协议/路径/前导点，且不重复', () => {
    const seen = new Set<string>();
    for (const rule of SENSITIVE_HOSTS) {
      expect(rule.host).toBe(rule.host.toLowerCase());
      expect(rule.host).not.toMatch(/^[a-z]+:\/\//);
      expect(rule.host).not.toMatch(/^\./);
      expect(rule.host).not.toContain('/');
      expect(seen.has(rule.host)).toBe(false);
      seen.add(rule.host);
    }
  });

  it('不收录宽泛注册域，避免整站被标成敏感', () => {
    const forbidden = [
      'google.com',
      'microsoft.com',
      'amazon.com',
      'apple.com',
      'live.com',
      'office.com',
      'yahoo.com',
      'azure.com',
      'atlassian.com',
      'proton.me',
    ];
    for (const host of forbidden) {
      expect(SENSITIVE_HOSTS.map((rule) => rule.host)).not.toContain(host);
    }
  });
});

describe('matchSensitiveHost', () => {
  it('精确 host 与子域都命中', () => {
    expect(matchSensitiveHost('mail.google.com')?.category).toBe('email');
    expect(matchSensitiveHost('eu.mail.google.com')?.category).toBe('email');
    expect(matchSensitiveHost('chase.com')?.category).toBe('banking');
  });

  it('大小写与空白不敏感', () => {
    expect(matchSensitiveHost('  MAIL.Google.COM ')?.category).toBe('email');
  });

  it('FQDN 尾点不绕过匹配', () => {
    expect(matchSensitiveHost('mail.google.com.')?.category).toBe('email');
    expect(matchSensitiveHost('MAIL.GOOGLE.COM.')?.category).toBe('email');
    expect(matchSensitiveHost('.')).toBeUndefined();
  });

  it('相似但不是子域的 host 不命中', () => {
    expect(matchSensitiveHost('notgmail.com')).toBeUndefined();
    expect(matchSensitiveHost('gmail.com.evil.example')).toBeUndefined();
    expect(matchSensitiveHost('my-chase.com')).toBeUndefined();
  });

  it('空值与非法输入返回 undefined', () => {
    expect(matchSensitiveHost(undefined)).toBeUndefined();
    expect(matchSensitiveHost('')).toBeUndefined();
    expect(matchSensitiveHost('   ')).toBeUndefined();
    expect(matchSensitiveHost(123 as unknown as string)).toBeUndefined();
  });

  it('共享 eTLD+1 的普通子域不受影响', () => {
    expect(matchSensitiveHost('mail.google.com')).toBeDefined();
    expect(matchSensitiveHost('drive.google.com')).toBeUndefined();
    expect(matchSensitiveHost('www.google.com')).toBeUndefined();
  });
});
