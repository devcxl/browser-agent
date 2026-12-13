import { describe, it, expect } from 'vitest';
import { SourceRegistry, validateCitations } from '../source-citations';
import type { ToolResult, ToolResultSource } from '@/shared/types/tool';

function makeSource(url: string, title?: string, tabId?: number): ToolResultSource {
  return {
    url,
    ...(title !== undefined ? { title } : {}),
    ...(tabId !== undefined ? { tabId } : {}),
    fetchedAt: 1_700_000_000_000,
  };
}

function makeResult(source?: ToolResultSource, data?: unknown): ToolResult {
  return { success: true, ...(source ? { source } : {}), ...(data !== undefined ? { data } : {}) };
}

describe('SourceRegistry', () => {
  it('为唯一 URL 依次分配 [n]，同一 URL 复用编号', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/', 'A', 1)));
    registry.registerResult(makeResult(makeSource('https://b.test/', 'B', 2)));
    registry.registerResult(makeResult(makeSource('https://a.test/', 'A again', 3)));

    expect(registry.getSources()).toEqual([
      { ref: 1, url: 'https://a.test/', title: 'A', tabId: 1 },
      { ref: 2, url: 'https://b.test/', title: 'B', tabId: 2 },
    ]);
    expect(registry.size).toBe(2);
  });

  it('空 URL 不分配编号', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('', '没有地址')));
    registry.registerResult(makeResult(makeSource('https://a.test/')));

    expect(registry.getSources()).toEqual([{ ref: 1, url: 'https://a.test/' }]);
    expect(registry.size).toBe(1);
  });

  it('后续结果可补齐缺失的 title/tabId，但不改变编号', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/')));
    registry.registerResult(makeResult(makeSource('https://a.test/', '补齐标题', 9)));

    expect(registry.getSources()).toEqual([
      { ref: 1, url: 'https://a.test/', title: '补齐标题', tabId: 9 },
    ]);
  });

  it('page_read_many 顶层 source.url 为空时注册逐项来源并去重', () => {
    const registry = new SourceRegistry();
    registry.registerResult(
      makeResult(makeSource(''), [
        {
          tabId: 1,
          title: 'Page A',
          url: 'https://a.test/',
          source: makeSource('https://a.test/', 'Page A', 1),
        },
        {
          tabId: 2,
          title: 'Page B',
          url: 'https://b.test/',
          source: makeSource('https://b.test/', 'Page B', 2),
        },
        {
          tabId: 3,
          title: 'Page A again',
          url: 'https://a.test/',
          source: makeSource('https://a.test/', 'Page A', 1),
        },
      ]),
    );

    expect(registry.getSources()).toEqual([
      { ref: 1, url: 'https://a.test/', title: 'Page A', tabId: 1 },
      { ref: 2, url: 'https://b.test/', title: 'Page B', tabId: 2 },
    ]);
  });

  it('data 不是数组或缺少 source 时不抛错', () => {
    const registry = new SourceRegistry();
    expect(() =>
      registry.registerResult(makeResult(undefined, { source: makeSource('https://a.test/') })),
    ).not.toThrow();
    expect(() => registry.registerResult(makeResult(undefined, [null, 1, 'x', {}]))).not.toThrow();
    expect(registry.size).toBe(0);
  });

  it('空白标题不写入，超长标题截断到上限', () => {
    const registry = new SourceRegistry();
    registry.registerSource({ url: 'https://a.test/', title: '   ', fetchedAt: 1 });
    registry.registerSource({
      url: 'https://b.test/',
      title: 'x'.repeat(300),
      fetchedAt: 1,
    });

    expect(registry.getSources()).toEqual([
      { ref: 1, url: 'https://a.test/' },
      { ref: 2, url: 'https://b.test/', title: 'x'.repeat(200) },
    ]);
  });

  it('直接注册时非字符串 URL 视为无效', () => {
    const registry = new SourceRegistry();
    registry.registerSource({ url: 123 as unknown as string, fetchedAt: 1 });

    expect(registry.size).toBe(0);
  });

  it('reset 后重新从 1 开始编号', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/')));
    registry.reset();
    registry.registerResult(makeResult(makeSource('https://b.test/')));

    expect(registry.getSources()).toEqual([{ ref: 1, url: 'https://b.test/' }]);
  });
});

describe('validateCitations', () => {
  it('保留有效编号并按正文首次出现顺序返回来源', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/', 'A')));
    registry.registerResult(makeResult(makeSource('https://b.test/', 'B')));

    const result = validateCitations('先看 A[2]，再看 B[1]，再回到 A[2]。', registry);

    expect(result.text).toBe('先看 A[2]，再看 B[1]，再回到 A[2]。');
    expect(result.cited).toEqual([
      { ref: 2, url: 'https://b.test/', title: 'B' },
      { ref: 1, url: 'https://a.test/', title: 'A' },
    ]);
  });

  it('无效或越界编号去掉方括号降级为普通文本', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/', 'A')));

    const result = validateCitations('有效 [1]，无效 [0]，越界 [9]，负数 [-1]。', registry);

    expect(result.text).toBe('有效 [1]，无效 0，越界 9，负数 [-1]。');
    expect(result.cited).toEqual([{ ref: 1, url: 'https://a.test/', title: 'A' }]);
  });

  it('没有注册来源时不补引用，也不保留编号', () => {
    const result = validateCitations('模型自己的知识 [1]，计划步骤 [2]。', new SourceRegistry());

    expect(result.text).toBe('模型自己的知识 1，计划步骤 2。');
    expect(result.cited).toEqual([]);
  });

  it('不触碰 Markdown 链接与图片语法', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/', 'A')));

    const md = '引用 [1]，链接 [1](https://a.test/) 与图片 ![alt](https://a.test/x.png)。';
    const result = validateCitations(md, registry);

    expect(result.text).toBe(md);
    expect(result.cited).toEqual([{ ref: 1, url: 'https://a.test/', title: 'A' }]);
  });

  it('连续引用多个来源时都能识别', () => {
    const registry = new SourceRegistry();
    registry.registerResult(makeResult(makeSource('https://a.test/', 'A')));
    registry.registerResult(makeResult(makeSource('https://b.test/', 'B')));

    const result = validateCitations('结论见 [1][2]。', registry);

    expect(result.text).toBe('结论见 [1][2]。');
    expect(result.cited.map((source) => source.ref)).toEqual([1, 2]);
  });
});
