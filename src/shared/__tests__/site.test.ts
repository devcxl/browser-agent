import { describe, it, expect } from 'vitest';
import { resolveCookieSiteFromParams, resolveSiteFromUrl } from '../site';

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
    expect(resolveSiteFromUrl('http://app.localhost:3000')?.key).toBe('http://app.localhost:3000');
  });

  it('单标签主机名回退到 host，非 http(s) 保留 origin', () => {
    expect(resolveSiteFromUrl('http://intranet/wiki')?.key).toBe('intranet');
    expect(resolveSiteFromUrl('ftp://example.com/file')?.key).toBe('ftp://example.com');
  });

  it('非字符串与空白输入返回 undefined', () => {
    expect(resolveSiteFromUrl(123 as unknown as string)).toBeUndefined();
    expect(resolveSiteFromUrl('   ')).toBeUndefined();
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

describe('resolveCookieSiteFromParams', () => {
  it('url 与 domain 同站点时接受，冲突时 fail closed', () => {
    expect(
      resolveCookieSiteFromParams({
        url: 'https://sub.example.com/a',
        domain: '.example.com',
      })?.key,
    ).toBe('example.com');
    expect(
      resolveCookieSiteFromParams({
        url: 'https://example.com/a',
        domain: '.other.com',
      }),
    ).toBeUndefined();
    expect(
      resolveCookieSiteFromParams({ url: 'not a url', domain: '.example.com' }),
    ).toBeUndefined();
  });

  it('localhost/IP 的 url 与 domain 忽略 scheme/端口差异', () => {
    expect(
      resolveCookieSiteFromParams({ url: 'http://localhost:3000', domain: 'localhost' })?.key,
    ).toBe('http://localhost:3000');
    expect(
      resolveCookieSiteFromParams({ url: 'http://127.0.0.1:8080', domain: '127.0.0.1' })?.key,
    ).toBe('http://127.0.0.1:8080');
    expect(resolveCookieSiteFromParams({ url: 'http://[::1]:8080' })?.key).toBe(
      'http://[::1]:8080',
    );
  });

  it('非 http(s) URL 与 local/注册域混用一律拒绝', () => {
    expect(resolveCookieSiteFromParams({ url: 'ftp://example.com' })).toBeUndefined();
    expect(
      resolveCookieSiteFromParams({ url: 'http://localhost:3000', domain: 'example.com' }),
    ).toBeUndefined();
    expect(
      resolveCookieSiteFromParams({ url: 'https://example.com', domain: 'localhost' }),
    ).toBeUndefined();
  });

  it('domain 去掉前导点后按 eTLD+1 解析', () => {
    expect(resolveCookieSiteFromParams({ domain: '.example.co.uk' })?.key).toBe('example.co.uk');
    expect(resolveCookieSiteFromParams({ domain: 'example.com' })?.key).toBe('example.com');
    expect(resolveCookieSiteFromParams({ domain: 'sub.example.com' })?.key).toBe('example.com');
  });

  it('公共后缀与单标签主机被拒绝，避免批准整个 TLD', () => {
    expect(resolveCookieSiteFromParams({ domain: 'com' })).toBeUndefined();
    expect(resolveCookieSiteFromParams({ domain: '.co.uk' })).toBeUndefined();
    expect(resolveCookieSiteFromParams({ url: 'https://com' })).toBeUndefined();
    expect(resolveCookieSiteFromParams({ url: 'https://co.uk' })).toBeUndefined();
  });

  it('localhost 与 IP 按精确 origin 放行', () => {
    expect(resolveCookieSiteFromParams({ domain: 'localhost' })?.key).toBe('https://localhost');
    expect(resolveCookieSiteFromParams({ domain: '127.0.0.1' })?.key).toBe('https://127.0.0.1');
  });

  it('没有 url/domain 或无法解析时返回 undefined（不回退标签页）', () => {
    expect(resolveCookieSiteFromParams(undefined)).toBeUndefined();
    expect(resolveCookieSiteFromParams({})).toBeUndefined();
    expect(resolveCookieSiteFromParams({ name: 'session', path: '/' })).toBeUndefined();
    expect(resolveCookieSiteFromParams({ url: 'not a url' })).toBeUndefined();
    expect(resolveCookieSiteFromParams({ domain: '   ' })).toBeUndefined();
  });
});
