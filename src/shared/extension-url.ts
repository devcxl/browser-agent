/**
 * 扩展内资源 URL。
 *
 * WXT 会把 `browser.runtime.getURL` 的入参收窄成 `PublicPath` 字面量，
 * 而这些字面量都带前导斜杠（`'/sidepanel.html'`）。但该函数运行时就是
 * 直接转给 `chrome.runtime.getURL`，后者把 path 原样拼到
 * `chrome-extension://<id>/` 之后——带前导斜杠会拼出
 * `chrome-extension://<id>//sidepanel.html`，请求路径变成 `//sidepanel.html`
 * 而 404（见 `panel.test.ts` 对 iframe.src 的断言）。
 *
 * 所以这里按原生签名（`path: string`）调用，传不带前导斜杠的路径。
 */
export function extensionUrl(path: string): string {
  const getURL = browser.runtime.getURL as unknown as (path: string) => string;
  return getURL(path);
}

/**
 * 扩展资源 URL 的 origin，用于精确限定 `postMessage` 的目标与来源。
 *
 * `chrome-extension:` / `moz-extension:` 属于非特殊 scheme，Node/jsdom 的
 * `new URL(...).origin` 会返回字符串 `"null"`，无法直接作为 targetOrigin；
 * 浏览器中它们的 origin 形如 `chrome-extension://<id>` / `moz-extension://<uuid>`。
 * 因此非特殊 scheme 手工拼装 scheme + host，普通 http(s) origin 原样返回。
 */
export function extensionOrigin(url: string): string {
  const parsed = new URL(url);
  if (parsed.origin !== 'null') return parsed.origin;
  return `${parsed.protocol}//${parsed.host}`;
}
