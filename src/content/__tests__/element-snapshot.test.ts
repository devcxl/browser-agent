import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SNAPSHOT_ITEMS,
  MAX_SNAPSHOT_NAME_LENGTH,
  SNAPSHOT_MUTATION_THRESHOLD,
  captureElementSnapshot,
  isInteractiveElement,
  resetElementSnapshotState,
  resolveSnapshotRef,
} from '../element-snapshot';

const DEFAULT_RECT = {
  x: 0,
  y: 0,
  width: 100,
  height: 20,
  top: 0,
  left: 0,
  right: 100,
  bottom: 20,
  toJSON: () => ({}),
} as DOMRect;

function mockLayout(rect: DOMRect = DEFAULT_RECT): void {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect);
}

/** MutationObserver 回调在微任务中执行 */
function flushMutations(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('element snapshot', () => {
  beforeEach(() => {
    resetElementSnapshotState();
    document.body.innerHTML = '';
    mockLayout();
  });

  afterEach(() => {
    resetElementSnapshotState();
    vi.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('返回可交互元素的 ref/role/name/tag/bbox/disabled/visible', () => {
    document.body.innerHTML = `
      <button id="go" aria-label="提交表单">Go</button>
      <a href="/docs">文档</a>
      <input id="email" type="email" placeholder="邮箱" />
      <div role="switch" aria-label="夜间模式" aria-disabled="true"></div>
    `;
    mockLayout({ ...DEFAULT_RECT, left: 10, top: 20, width: 30, height: 40 });

    const snapshot = captureElementSnapshot();

    expect(snapshot.snapshotId).toBe(1);
    expect(snapshot.itemCount).toBe(4);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.items.map((item) => item.ref)).toEqual(['s1:0', 's1:1', 's1:2', 's1:3']);
    expect(snapshot.items.map((item) => item.tag)).toEqual(['button', 'a', 'input', 'div']);
    expect(snapshot.items.map((item) => item.role)).toEqual([
      'button',
      'link',
      'textbox',
      'switch',
    ]);
    expect(snapshot.items[0]).toMatchObject({
      name: '提交表单',
      bbox: { x: 10, y: 20, width: 30, height: 40 },
      disabled: false,
      visible: true,
    });
    expect(snapshot.items[2]!.name).toBe('邮箱');
    expect(snapshot.items[3]!.disabled).toBe(true);
    expect(snapshot.note).toContain('iframe/frame 已整体排除');
  });

  it('遍历 open shadow DOM，跳过 closed shadow root', () => {
    const openHost = document.createElement('div');
    const openRoot = openHost.attachShadow({ mode: 'open' });
    openRoot.innerHTML = '<button>Inside open</button>';

    const closedHost = document.createElement('div');
    const closedRoot = closedHost.attachShadow({ mode: 'closed' });
    closedRoot.innerHTML = '<button>Inside closed</button>';

    document.body.append(openHost, closedHost);

    const snapshot = captureElementSnapshot();
    const names = snapshot.items.map((item) => item.name);

    expect(names).toContain('Inside open');
    expect(names).not.toContain('Inside closed');
    expect(snapshot.items.map((item) => item.tag)).toEqual(['button']);
  });

  it('支持多层 open shadow root', () => {
    const outer = document.createElement('div');
    const outerRoot = outer.attachShadow({ mode: 'open' });
    outerRoot.innerHTML = '<div id="inner"></div><button>Outer</button>';
    const inner = outerRoot.querySelector('#inner') as HTMLElement;
    const innerRoot = inner.attachShadow({ mode: 'open' });
    innerRoot.innerHTML = '<button>Inner</button>';
    document.body.append(outer);

    const names = captureElementSnapshot().items.map((item) => item.name);

    expect(names).toEqual(['Inner', 'Outer']);
  });

  it('整体排除 iframe：不列出元素本身，也不进入其内部文档', () => {
    const iframe = document.createElement('iframe');
    const frame = document.createElement('frame');
    document.body.append(iframe, frame);
    iframe.contentDocument!.body.innerHTML = '<button>Iframe button</button>';
    document.body.insertAdjacentHTML('beforeend', '<button>Outside</button>');

    const snapshot = captureElementSnapshot();

    expect(snapshot.items.map((item) => item.tag)).toEqual(['button']);
    expect(snapshot.items.map((item) => item.name)).toEqual(['Outside']);
  });

  it('最多返回 200 项，并标记 truncated', () => {
    for (let i = 0; i < MAX_SNAPSHOT_ITEMS + 5; i++) {
      const button = document.createElement('button');
      button.textContent = `btn-${i}`;
      document.body.append(button);
    }

    const snapshot = captureElementSnapshot();

    expect(snapshot.itemCount).toBe(MAX_SNAPSHOT_ITEMS);
    expect(snapshot.items).toHaveLength(MAX_SNAPSHOT_ITEMS);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.items.at(-1)!.ref).toBe(`s1:${MAX_SNAPSHOT_ITEMS - 1}`);
  });

  it('上限在 shadow root 内触发时停止后续遍历', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    for (let i = 0; i < MAX_SNAPSHOT_ITEMS + 5; i++) {
      const button = document.createElement('button');
      button.textContent = `shadow-${i}`;
      root.append(button);
    }
    document.body.append(host);
    document.body.insertAdjacentHTML('beforeend', '<button>After host</button>');

    const snapshot = captureElementSnapshot();

    expect(snapshot.itemCount).toBe(MAX_SNAPSHOT_ITEMS);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.items.map((item) => item.name)).not.toContain('After host');
  });

  it('节点预算耗尽时提前结束遍历并标记 truncated', () => {
    document.body.innerHTML = '<div></div>'.repeat(5) + '<button>After budget</button>';

    const snapshot = captureElementSnapshot({ nodeBudget: 5 });

    expect(snapshot.nodeLimitReached).toBe(true);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.items.map((item) => item.name)).not.toContain('After budget');
    expect(snapshot.note).toContain('5 个节点');
  });

  it('name 截断到 100 字符', () => {
    document.body.innerHTML = `<button>${'x'.repeat(150)}</button>`;

    const [item] = captureElementSnapshot().items;

    expect(item!.name).toHaveLength(MAX_SNAPSHOT_NAME_LENGTH);
  });

  it('过滤规则：只收录可交互元素', () => {
    document.body.innerHTML = `
      <a>没有 href 的锚点</a>
      <input type="hidden" />
      <video></video>
      <div contenteditable="true">可编辑</div>
      <div tabindex="0">可聚焦</div>
      <div onclick="void 0">带 onclick</div>
      <div role="button">角色按钮</div>
      <audio controls></audio>
      <video controls></video>
      <input type="file" />
      <select><option>A</option></select>
      <textarea></textarea>
      <label>标签</label>
    `;

    const items = captureElementSnapshot().items;
    const names = items.map((item) => item.name);

    expect(names).not.toContain('没有 href 的锚点');
    expect(items.map((item) => item.tag)).toEqual([
      'div',
      'div',
      'div',
      'div',
      'audio',
      'video',
      'input',
      'select',
      'textarea',
      'label',
    ]);
    expect(items.map((item) => item.role)).toEqual([
      'generic',
      'generic',
      'generic',
      'button',
      'audio',
      'video',
      'textbox',
      'combobox',
      'textbox',
      'label',
    ]);
  });

  it('iframe / frame 元素本身也不属于可交互元素', () => {
    expect(isInteractiveElement(document.createElement('iframe'))).toBe(false);
    expect(isInteractiveElement(document.createElement('frame'))).toBe(false);
  });

  it('可访问名称优先使用 aria-labelledby、label 与按钮 value', () => {
    document.body.innerHTML = `
      <span id="lbl">删除记录</span>
      <button aria-labelledby="missing lbl"></button>
      <label for="agree">同意条款</label>
      <input id="agree" type="checkbox" />
      <input id="submit" type="submit" value="立即提交" />
    `;

    const items = captureElementSnapshot().items;

    expect(items.find((item) => item.tag === 'button')!.name).toBe('删除记录');
    expect(items.find((item) => item.tag === 'input' && item.role === 'checkbox')!.name).toBe(
      '同意条款',
    );
    expect(items.find((item) => item.tag === 'input' && item.role === 'button')!.name).toBe(
      '立即提交',
    );
  });

  it('禁用判定沿组合树祖先检查 fieldset 与 aria-disabled', () => {
    document.body.innerHTML = `
      <fieldset disabled><button>In fieldset</button></fieldset>
      <fieldset disabled><a href="/next">Link in fieldset</a></fieldset>
      <fieldset disabled><legend><button>In legend</button></legend></fieldset>
      <div aria-disabled="true"><button>In aria</button></div>
    `;

    const items = captureElementSnapshot().items;

    expect(items.find((item) => item.name === 'In fieldset')!.disabled).toBe(true);
    expect(items.find((item) => item.name === 'Link in fieldset')!.disabled).toBe(false);
    expect(items.find((item) => item.name === 'In legend')!.disabled).toBe(false);
    expect(items.find((item) => item.name === 'In aria')!.disabled).toBe(true);
  });

  it('可见性规则覆盖 visibility:hidden 与隐藏祖先', () => {
    document.body.innerHTML = `
      <button style="visibility: hidden">Hidden style</button>
      <div style="display: none"><button>Hidden parent</button></div>
    `;

    const items = captureElementSnapshot().items;

    expect(items.find((item) => item.name === 'Hidden style')!.visible).toBe(false);
    expect(items.find((item) => item.name === 'Hidden parent')!.visible).toBe(false);
  });

  it('可见性规则覆盖 display:none 与尺寸为 0', () => {
    document.body.innerHTML = `
      <button id="shown">Shown</button>
      <button id="none" style="display: none">None</button>
      <button id="zero">Zero</button>
    `;
    const zero = document.querySelector('#zero') as HTMLElement;
    const zeroRect = { ...DEFAULT_RECT, width: 0, height: 0 } as DOMRect;
    vi.spyOn(zero, 'getBoundingClientRect').mockReturnValue(zeroRect);

    const items = captureElementSnapshot().items;

    expect(items.find((item) => item.name === 'Shown')!.visible).toBe(true);
    expect(items.find((item) => item.name === 'None')!.visible).toBe(false);
    expect(items.find((item) => item.name === 'Zero')!.visible).toBe(false);
  });

  it('元素文本原地变化时旧 ref 返回 identity-changed', async () => {
    document.body.innerHTML = '<button>存档</button>';
    const ref = captureElementSnapshot().items[0]!.ref;

    document.querySelector('button')!.textContent = '删除';
    await flushMutations();

    const result = resolveSnapshotRef(ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected identity-changed ref');
    expect(result.reason).toBe('identity-changed');
    expect(result.message).toContain('请重新快照');
  });

  it('aria-label 原地变化时旧 ref 返回 identity-changed', async () => {
    document.body.innerHTML = '<button aria-label="存档">x</button>';
    const ref = captureElementSnapshot().items[0]!.ref;

    document.querySelector('button')!.setAttribute('aria-label', '删除');
    await flushMutations();

    const result = resolveSnapshotRef(ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected identity-changed ref');
    expect(result.reason).toBe('identity-changed');
  });

  it('role 原地变化时旧 ref 返回 identity-changed', async () => {
    document.body.innerHTML = '<button role="button">动作</button>';
    const ref = captureElementSnapshot().items[0]!.ref;

    document.querySelector('button')!.setAttribute('role', 'link');
    await flushMutations();

    const result = resolveSnapshotRef(ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected identity-changed ref');
    expect(result.reason).toBe('identity-changed');
  });

  it('元素身份未变化时 ref 仍然有效', () => {
    document.body.innerHTML = '<button>Go</button>';
    const snapshot = captureElementSnapshot();

    expect(resolveSnapshotRef(snapshot.items[0]!.ref).ok).toBe(true);
  });

  it('新快照使旧 ref 失效，返回 stale-ref 与重新快照提示', () => {
    document.body.innerHTML = '<button>Go</button>';
    const first = captureElementSnapshot();
    captureElementSnapshot();

    const result = resolveSnapshotRef(first.items[0]!.ref);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected stale ref');
    expect(result.reason).toBe('stale-ref');
    expect(result.message).toContain('请重新快照');
  });

  it('DOM 较大变化后旧 ref 失效，轻微变化不失效', async () => {
    document.body.innerHTML = '<button>Go</button>';
    const snapshot = captureElementSnapshot();
    const ref = snapshot.items[0]!.ref;

    document.body.append(document.createElement('div'));
    await flushMutations();
    expect(resolveSnapshotRef(ref).ok).toBe(true);

    for (let i = 0; i < SNAPSHOT_MUTATION_THRESHOLD + 5; i++) {
      document.body.append(document.createElement('div'));
    }
    await flushMutations();

    const result = resolveSnapshotRef(ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected invalidated ref');
    expect(result.reason).toBe('dom-changed');
    expect(result.message).toContain('请重新快照');
  });

  it('shadow root 内的大变更同样使 ref 失效', async () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button>Inside</button>';
    document.body.append(host);
    const ref = captureElementSnapshot().items[0]!.ref;

    for (let i = 0; i < SNAPSHOT_MUTATION_THRESHOLD + 5; i++) {
      root.append(document.createElement('div'));
    }
    await flushMutations();

    const result = resolveSnapshotRef(ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected invalidated ref');
    expect(result.reason).toBe('dom-changed');
  });

  it('页面导航后旧 ref 失效', () => {
    document.body.innerHTML = '<button>Go</button>';
    const snapshot = captureElementSnapshot();

    window.history.pushState({}, '', '/next');

    const result = resolveSnapshotRef(snapshot.items[0]!.ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected navigated ref');
    expect(result.reason).toBe('navigated');
    expect(result.message).toContain('请重新快照');
  });

  it('元素被移除后返回 detached', () => {
    document.body.innerHTML = '<button>Go</button>';
    const snapshot = captureElementSnapshot();
    document.querySelector('button')!.remove();

    const result = resolveSnapshotRef(snapshot.items[0]!.ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected detached ref');
    expect(result.reason).toBe('detached');
  });

  it('未创建快照、格式错误或 ref 不存在时给出明确错误', () => {
    const noSnapshot = resolveSnapshotRef('s1:0');
    expect(noSnapshot.ok).toBe(false);
    if (noSnapshot.ok) throw new Error('expected failure');
    expect(noSnapshot.reason).toBe('no-snapshot');

    captureElementSnapshot();
    const malformed = resolveSnapshotRef('not-a-ref');
    expect(malformed.ok).toBe(false);
    if (malformed.ok) throw new Error('expected failure');
    expect(malformed.reason).toBe('invalid-ref');

    const missing = resolveSnapshotRef('s1:999');
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error('expected failure');
    expect(missing.reason).toBe('not-found');
  });
});

describe('元素快照文档级编号（#449 复审）', () => {
  it('新文档首次快照使用随机种子，避免跨文档从固定编号 1 复用旧 ref', async () => {
    document.body.innerHTML = '<button id="go">Go</button>';
    vi.resetModules();
    const fresh = await import('../element-snapshot');
    const snapshot = fresh.captureElementSnapshot();
    expect(snapshot.snapshotId).toBeGreaterThanOrEqual(1_000_000);
    expect(snapshot.items[0]?.ref).toBe(`s${snapshot.snapshotId}:0`);
    fresh.resetElementSnapshotState();
    expect(fresh.captureElementSnapshot().snapshotId).toBe(1);
  });
});
