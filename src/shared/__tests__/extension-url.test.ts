import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extensionOrigin, extensionUrl } from '../extension-url';

describe('extensionUrl', () => {
  beforeEach(() => {
    vi.stubGlobal('browser', {
      runtime: { getURL: vi.fn((path: string) => `chrome-extension://test/${path}`) },
    });
  });

  it('调用 runtime.getURL 并保留原始 path（不带前导斜杠）', () => {
    expect(extensionUrl('sidepanel.html')).toBe('chrome-extension://test/sidepanel.html');
    expect(browser.runtime.getURL).toHaveBeenCalledWith('sidepanel.html');
  });
});

describe('extensionOrigin', () => {
  it('Chrome 扩展 URL 的 origin 为 chrome-extension://<id>', () => {
    expect(extensionOrigin('chrome-extension://abcdef/sidepanel.html?embedded=1')).toBe(
      'chrome-extension://abcdef',
    );
  });

  it('Firefox 扩展 URL 的 origin 为 moz-extension://<uuid>', () => {
    expect(extensionOrigin('moz-extension://1234-abcd/sidepanel.html?embedded=1')).toBe(
      'moz-extension://1234-abcd',
    );
  });

  it('普通 http(s) URL 使用标准 origin', () => {
    expect(extensionOrigin('https://example.com/sidepanel.html')).toBe('https://example.com');
    expect(extensionOrigin('http://localhost:3000/panel')).toBe('http://localhost:3000');
  });
});
