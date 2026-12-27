import { describe, it, expect } from 'vitest';
// @ts-expect-error jsdom 未随包发布类型声明，测试里只用到构造器这一小块
import { JSDOM } from 'jsdom';
import { convertToMarkdown } from '../markdown-converter';

function createDocument(html: string, url = 'https://example.com/test'): Document {
  return new JSDOM(html, { url }).window.document;
}

const FIXED_DATE = new Date('2026-06-21T12:00:00Z');

describe('convertToMarkdown 分支补齐', () => {
  it('标题为空时丢弃空标题行；figcaption/mark 为空时不输出标记', () => {
    const document = createDocument(`
      <!doctype html>
      <html>
        <head><title>Empty Decorations</title></head>
        <body>
          <article>
            <h1>Empty Decorations</h1>
            <h2><wbr /></h2>
            <p>正文内容 <mark><br /></mark><mark>重点</mark>。</p>
            <figure>
              <img src="/a.png" alt="图" />
              <figcaption><br /></figcaption>
            </figure>
          </article>
        </body>
      </html>
    `);

    const result = convertToMarkdown(document, FIXED_DATE);

    expect(result.markdown).toContain('==重点==');
    expect(result.markdown).not.toContain('== ==');
    expect(result.markdown).not.toContain('**');
  });

  it('文章与文档都无标题时回退 Untitled', () => {
    const document = createDocument(`
      <!doctype html>
      <html>
        <body>
          <article>
            <p>这是一段足够长的正文内容，用于让 Readability 提取文章主体。</p>
            <p>第二段内容继续补充，确保正文不会被判定为空。</p>
          </article>
        </body>
      </html>
    `);

    const result = convertToMarkdown(document, FIXED_DATE);

    expect(result.title).toBe('Untitled');
    expect(result.markdown).toContain('title: "Untitled"');
    expect(result.markdown).toContain('# Untitled');
  });

  it('pre/code 语言标记缺少有效语言名时忽略，不输出代码语言', () => {
    const document = createDocument(`
      <!doctype html>
      <html>
        <head><title>Odd Code Blocks</title></head>
        <body>
          <article>
            <h1>Odd Code Blocks</h1>
            <pre class="language-"><code>alpha</code></pre>
            <pre class="language-python">plain text without code</pre>
            <pre><code class="language-">beta</code></pre>
          </article>
        </body>
      </html>
    `);

    const result = convertToMarkdown(document, FIXED_DATE);

    expect(result.markdown).toContain('alpha');
    expect(result.markdown).toContain('beta');
    expect(result.markdown).not.toContain('```python');
  });

  it('空表格/无单元格表格不抛错，正文仍可转换', () => {
    const document = createDocument(`
      <!doctype html>
      <html>
        <head><title>Odd Tables</title></head>
        <body>
          <article>
            <h1>Odd Tables</h1>
            <table>
              <caption>混合表格</caption>
              <tr></tr>
              <tr><td>a</td><td>b</td></tr>
            </table>
            <p>表格之后仍有正文。</p>
          </article>
        </body>
      </html>
    `);

    // 首行为空单元格时不补表头，正文仍可正常转换
    const result = convertToMarkdown(document, FIXED_DATE);
    expect(result.markdown).toContain('表格之后仍有正文');
  });

  it('空 href 与空 src 被当作不安全地址处理', () => {
    const document = createDocument(`
      <!doctype html>
      <html>
        <head><title>Empty Urls</title></head>
        <body>
          <article>
            <h1>Empty Urls</h1>
            <p><a href="">空链接</a><img src="" alt="空图" /></p>
            <p>正文继续。</p>
          </article>
        </body>
      </html>
    `);

    const result = convertToMarkdown(document, FIXED_DATE);

    expect(result.markdown).toContain('空链接');
    expect(result.markdown).not.toContain('![');
    expect(result.imageCount).toBe(0);
  });

  it('已有空 code lang 标记会在恢复语言时被清理', () => {
    const document = createDocument(`
      <!doctype html>
      <html>
        <head><title>Lang Marker</title></head>
        <body>
          <article>
            <h1>Lang Marker</h1>
            <pre><code data-web2markdown-code-lang="">gamma</code></pre>
            <p>正文继续。</p>
          </article>
        </body>
      </html>
    `);

    const result = convertToMarkdown(document, FIXED_DATE);

    expect(result.markdown).toContain('gamma');
    expect(result.markdown).not.toContain('language-');
  });
});
