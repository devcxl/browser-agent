import { describe, it, expect } from 'vitest';
import { resolveSiteFromUrl } from '../site';

describe('resolveSiteFromUrl', () => {
  it('http(s) 使用 eTLD+1，子域共享同一策略键', () => {
    expect(resolveSiteFromUrl('https://example.com/path')?.key).toBe('example.com');
    expect(resolveSiteFromUrl('https://sub.example.com')?.key).toBe('example.com');
    expect(resolveSiteFromUrl('http://example.com:8080')?.key).toBe('example.com');
  });

  it('正确处理多段公共后缀与私有后缀', () => {
    expect(resolveSiteFromUrl('https://shop.example.co.uk')?.key).toBe('example.co.uk');
    expect(resolveSiteFromUrl('https://user.github.io/repo')?.key).toBe('user.github.io');
  });

  it('localhost 与 IP 使用精确 origin（端口敏感）', () => {
    expect(resolveSiteFromUrl('http://localhost:3000/app')?.key).toBe('http://localhost:3000');
    expect(resolveSiteFromUrl('http://127.0.0.1:8080')?.key).toBe('http://127.0.0.1:8080');
  });

  it('非 http(s) 使用精确 origin 或原始 URL', () => {
    expect(resolveSiteFromUrl('chrome://extensions')?.scheme).toBe('chrome');
    expect(resolveSiteFromUrl('file:///tmp/demo.html')?.scheme).toBe('file');
    expect(resolveSiteFromUrl('file:///tmp/demo.html')?.key).toBe('file:///tmp/demo.html');
  });

  it('无效或空 URL 返回 undefined', () => {
    expect(resolveSiteFromUrl(undefined)).toBeUndefined();
    expect(resolveSiteFromUrl('')).toBeUndefined();
    expect(resolveSiteFromUrl('not a url')).toBeUndefined();
  });
});
