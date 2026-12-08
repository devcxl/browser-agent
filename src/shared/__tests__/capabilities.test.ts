import { describe, expect, it } from 'vitest';
import { getSupportedExpertDomains, isExpertDomainSupported } from '../capabilities';
import { EXPERT_API_DOMAINS } from '../types/storage';

describe('capability resolver: Expert 域', () => {
  it('Chrome 支持全部已交付 Expert 域', () => {
    expect(getSupportedExpertDomains('chrome')).toEqual([...EXPERT_API_DOMAINS]);
  });

  it('Firefox 不暴露 debugger / declarativeNetRequest', () => {
    expect(isExpertDomainSupported('debugger', 'firefox')).toBe(false);
    expect(isExpertDomainSupported('declarativeNetRequest', 'firefox')).toBe(false);
    expect(getSupportedExpertDomains('firefox')).toEqual(['proxy', 'management', 'privacy']);
  });

  it('只声明已提供工具与权限的域', () => {
    expect(EXPERT_API_DOMAINS).not.toContain('webRequest');
    expect(EXPERT_API_DOMAINS).not.toContain('nativeMessaging');
    expect(EXPERT_API_DOMAINS).not.toContain('identity');
  });
});
