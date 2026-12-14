import { describe, it, expect } from 'vitest';
import {
  MAX_CONVERSATION_SITE_HINTS,
  mergeSiteHint,
  normalizeSiteHint,
  normalizeSiteHints,
  siteHintBadgeText,
  siteHintFromUrl,
} from '../conversation-site-hints';

describe('normalizeSiteHint', () => {
  it('统一小写、去空白与 www. 前缀', () => {
    expect(normalizeSiteHint({ host: '  WWW.Camera.Example  ', title: '  映像馆  ' })).toEqual({
      host: 'camera.example',
      title: '映像馆',
    });
  });

  it('拒绝空 host、路径与端口等非法值', () => {
    expect(normalizeSiteHint({ host: '' })).toBeNull();
    expect(normalizeSiteHint({ host: 'camera.example/path' })).toBeNull();
    expect(normalizeSiteHint({ host: 'camera.example:443' })).toBeNull();
    expect(normalizeSiteHint({ host: '   ' })).toBeNull();
  });

  it('过长标题截断且不保留空白标题', () => {
    const hint = normalizeSiteHint({ host: 'camera.example', title: '   ' });
    expect(hint).toEqual({ host: 'camera.example' });
    const long = normalizeSiteHint({ host: 'camera.example', title: 'x'.repeat(200) });
    expect(long?.title?.length).toBeLessThanOrEqual(80);
  });
});

describe('siteHintFromUrl', () => {
  it('从 http(s) 网页提取站点线索', () => {
    expect(siteHintFromUrl('https://www.Camera.example/products/s1', ' 映像馆 ')).toEqual({
      host: 'camera.example',
      title: '映像馆',
    });
  });

  it('扩展页、受限页与非法 URL 不产生线索', () => {
    expect(siteHintFromUrl('chrome://extensions')).toBeNull();
    expect(siteHintFromUrl('chrome-extension://abc/sidepanel.html')).toBeNull();
    expect(siteHintFromUrl('about:blank')).toBeNull();
    expect(siteHintFromUrl('not a url')).toBeNull();
  });
});

describe('mergeSiteHint', () => {
  it('按 host 去重，最新在前，并更新标题', () => {
    const first = mergeSiteHint([], { host: 'camera.example', title: '映像馆' });
    expect(first).toEqual([{ host: 'camera.example', title: '映像馆' }]);

    const second = mergeSiteHint(first, { host: 'flight.example', title: '航班' });
    expect(second.map((hint) => hint.host)).toEqual(['flight.example', 'camera.example']);

    const renamed = mergeSiteHint(second, { host: 'camera.example', title: '相机店' });
    expect(renamed).toEqual([
      { host: 'camera.example', title: '相机店' },
      { host: 'flight.example', title: '航班' },
    ]);
  });

  it(`最多保留 ${MAX_CONVERSATION_SITE_HINTS} 个站点线索`, () => {
    const hints = mergeSiteHint(
      [{ host: 'a.example' }, { host: 'b.example' }, { host: 'c.example' }, { host: 'd.example' }],
      { host: 'e.example' },
    );
    expect(hints.map((hint) => hint.host)).toEqual(['e.example', 'a.example', 'b.example']);
  });

  it('丢弃损坏的旧记录，不因单个坏值抛错', () => {
    expect(
      normalizeSiteHints([
        { host: 'Camera.Example', title: '映像馆' },
        { host: '' },
        null,
        'camera.example',
        { host: 'camera.example', title: '重复' },
      ]),
    ).toEqual([{ host: 'camera.example', title: '映像馆' }]);
  });
});

describe('siteHintBadgeText', () => {
  it('优先使用标题首字，否则使用 host 首字母', () => {
    expect(siteHintBadgeText({ host: 'camera.example', title: '映像馆' })).toBe('映');
    expect(siteHintBadgeText({ host: 'camera.example' })).toBe('C');
  });
});
