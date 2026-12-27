import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SNAPSHOT_ITEMS,
  MAX_SNAPSHOT_NAME_LENGTH,
  captureElementSnapshot,
  findElementsByRoleAndName,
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

  it('可访问名称按新优先级：labelledby > aria-label > 原生 label > alt/按钮 value > 文本内容 > title > placeholder', () => {
    document.body.innerHTML = `
      <span id="lbl">引用名称</span>
      <button id="b1" aria-labelledby="lbl" aria-label="标签名" title="标题">内容</button>
      <button id="b2" aria-label="标签名" title="标题">内容</button>
      <label for="i1">原生标签</label><input id="i1" title="标题" placeholder="占位" />
      <button id="b3" title="标题">内容</button>
      <button id="b4" title="标题"><img alt="图标名" /></button>
      <input id="i2" title="标题" placeholder="占位" />
      <input id="i3" placeholder="占位" />
      <a id="a1" href="/home"><img alt="首页图标" /></a>
      <input id="submit" type="submit" value="提交值" title="标题" />
      <button id="b5" aria-labelledby="missing">回退内容</button>
      <div id="secret" contenteditable="true">秘密草稿</div>
      <button id="b6" aria-labelledby="secret">回退按钮</button>
      <div contenteditable="true"><span id="draft">继承编辑草稿</span></div>
      <button id="b7" aria-labelledby="draft">回退7</button>
      <div contenteditable="false"><span id="plain-lbl">非编辑标签</span></div>
      <button id="b8" aria-labelledby="plain-lbl">回退8</button>
    `;

    const items = captureElementSnapshot().items;
    const nameOf = (selector: string) => {
      const el = document.querySelector(selector)!;
      const tag = el.tagName.toLowerCase();
      return items.find((item) => item.tag === tag && item.name === accessibleNameOf(el))?.name;
    };
    const accessibleNameOf = (el: Element) => {
      // 通过快照中同 tag 元素唯一匹配读取（避免直接依赖内部函数）；每个选择器只对应一个条目
      const tag = el.tagName.toLowerCase();
      const matches = items.filter((item) => item.tag === tag);
      const index = Array.from(document.querySelectorAll(tag)).indexOf(el);
      return matches[index]?.name;
    };

    expect(nameOf('#b1')).toBe('引用名称');
    expect(nameOf('#b2')).toBe('标签名');
    expect(nameOf('#i1')).toBe('原生标签');
    expect(nameOf('#b3')).toBe('内容');
    expect(nameOf('#b4')).toBe('图标名');
    expect(nameOf('#i2')).toBe('标题');
    expect(nameOf('#i3')).toBe('占位');
    expect(nameOf('#a1')).toBe('首页图标');
    expect(nameOf('#submit')).toBe('提交值');
    expect(nameOf('#b5')).toBe('回退内容');
    expect(nameOf('#b6')).toBe('回退按钮');
    expect(nameOf('#b7')).toBe('回退7');
    expect(nameOf('#b8')).toBe('非编辑标签');
    expect(JSON.stringify(items)).not.toContain('秘密草稿');
    expect(JSON.stringify(items)).not.toContain('继承编辑草稿');
  });

  it('aria-labelledby 可跨顶层文档与 open shadow root 解析，且不读取可编辑目标内容', () => {
    document.body.innerHTML = '<span id="doc-lbl">文档标签</span><div id="host"></div>';
    const host = document.querySelector('#host')!;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <span id="shadow-lbl">影子标签</span>
      <button id="shadow-btn" aria-labelledby="shadow-lbl">X</button>
      <button id="cross-btn" aria-labelledby="doc-lbl">Y</button>
    `;
    document.body.insertAdjacentHTML(
      'beforeend',
      '<button id="outer-btn" aria-labelledby="shadow-lbl">Z</button>',
    );

    const items = captureElementSnapshot().items;
    expect(items.find((item) => item.name === '影子标签')).toBeDefined();
    expect(items.find((item) => item.role === 'link')).toBeUndefined();
    expect(items.filter((item) => item.name === '影子标签')).toHaveLength(2);
    expect(items.find((item) => item.name === '文档标签')).toBeDefined();
    void root;
  });

  it('文本内容名称跳过 script/style/aria-hidden/可编辑子节点；labelledby 目标支持 aria-label 与 alt', () => {
    document.body.innerHTML = `
      <span id="lbl-aria" aria-label="引用标签"></span>
      <button id="b1" aria-labelledby="lbl-aria">回退</button>
      <span id="lbl-img"><img alt="图片标签" /></span>
      <button id="b2" aria-labelledby="lbl-img">回退2</button>
      <button id="b3">
        <span>可见</span>
        <script>var secret = 1;</script>
        <style>.x{color:red}</style>
        <span aria-hidden="true">隐藏</span>
        <span contenteditable="true">用户编辑</span>
      </button>
      <button id="b4"><span>忽略</span><template>模板内容</template></button>
    `;

    const items = captureElementSnapshot().items;
    expect(items.find((item) => item.name === '引用标签')).toBeDefined();
    expect(items.find((item) => item.name === '图片标签')).toBeDefined();
    expect(items.find((item) => item.name === '可见')).toBeDefined();
    expect(items.find((item) => item.name === '忽略')).toBeDefined();
    const joined = JSON.stringify(items);
    expect(joined).not.toContain('secret');
    expect(joined).not.toContain('隐藏');
    expect(joined).not.toContain('用户编辑');
    expect(joined).not.toContain('模板内容');
  });

  it('语义查找按 role+name 命中 shadow 内容、跳过 iframe，空参数返回空', () => {
    document.body.innerHTML =
      '<iframe></iframe><button aria-label="保存">A</button><div id="h"></div>';
    const iframe = document.querySelector('iframe')!;
    iframe.contentDocument!.body.innerHTML = '<button aria-label="保存">Frame</button>';
    const root = document.querySelector('#h')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<button aria-label="影子">B</button><input aria-label="输入" />';

    expect(findElementsByRoleAndName('button', '保存')).toHaveLength(1);
    expect(findElementsByRoleAndName('button', '影子')).toHaveLength(1);
    expect(findElementsByRoleAndName('textbox', '输入')).toHaveLength(1);
    expect(findElementsByRoleAndName('', '保存')).toEqual([]);
    expect(findElementsByRoleAndName('button', '')).toEqual([]);

    document.body.insertAdjacentHTML('beforeend', '<a>无链接锚点</a>');
    expect(findElementsByRoleAndName('generic', '无链接锚点')).toHaveLength(1);
  });

  it('aria-expanded 状态输出且变化参与增量快照', () => {
    document.body.innerHTML = '<button aria-expanded="false">菜单</button>';
    const first = captureElementSnapshot();
    const ref = first.items[0]!.ref;
    expect(first.items[0]!.expanded).toBe(false);

    document.querySelector('button')!.setAttribute('aria-expanded', 'true');
    const second = captureElementSnapshot();

    expect(second.full).toBe(false);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]).toMatchObject({ ref, expanded: true });
  });

  it('输出字符预算触发截断时只保留已捕获条目并标记 truncated', () => {
    for (let i = 0; i < MAX_SNAPSHOT_ITEMS; i++) {
      const button = document.createElement('button');
      button.textContent = `b${i}-${'x'.repeat(90)}`;
      document.body.append(button);
    }
    const snapshot = captureElementSnapshot();

    expect(snapshot.truncated).toBe(true);
    expect(snapshot.items.length).toBeGreaterThan(0);
    expect(snapshot.items.length).toBeLessThan(MAX_SNAPSHOT_ITEMS);
    expect(snapshot.nodeLimitReached).toBe(false);
  });

  it('原生 select multiple/size 与 option/summary 角色映射准确', () => {
    document.body.innerHTML = `
      <select id="single"><option>一</option></select>
      <select id="multi" multiple><option>二</option></select>
      <select id="sized" size="3"><option>三</option></select>
      <option id="opt" tabindex="0" selected>独立选项</option>
      <summary tabindex="0">摘要</summary>
    `;

    const items = captureElementSnapshot().items;
    expect(items.find((item) => item.tag === 'select')!.role).toBe('combobox');
    expect(items.filter((item) => item.tag === 'select').map((item) => item.role)).toEqual([
      'combobox',
      'listbox',
      'listbox',
    ]);
    expect(items.find((item) => item.name === '独立选项')!.role).toBe('option');
    expect(items.find((item) => item.name === '摘要')!.role).toBe('button');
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
    const zeroRect = { ...DEFAULT_RECT, width: 0, height: 0 } as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.id === 'zero' ? zeroRect : DEFAULT_RECT;
    });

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

  it('新快照不使未变化元素 ref 失效，相同元素 ref 保持稳定', () => {
    document.body.innerHTML = '<button>Go</button>';
    const first = captureElementSnapshot();
    const second = captureElementSnapshot();

    expect(second.full).toBe(false);
    expect(second.revision).toBe(2);
    expect(resolveSnapshotRef(first.items[0]!.ref).ok).toBe(true);
    expect(second.items).toEqual([]);
    expect(second.removed).toEqual([]);
  });

  it('无关 DOM 较大变化不再使 ref 失效；目标被移除时返回 detached', async () => {
    document.body.innerHTML = '<button>Go</button>';
    const snapshot = captureElementSnapshot();
    const ref = snapshot.items[0]!.ref;

    for (let i = 0; i < 120; i++) {
      document.body.append(document.createElement('div'));
    }
    await flushMutations();

    expect(resolveSnapshotRef(ref).ok).toBe(true);

    document.querySelector('button')!.remove();
    const result = resolveSnapshotRef(ref);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected detached ref');
    expect(result.reason).toBe('detached');
    expect(result.message).toContain('请重新快照');
  });

  it('shadow root 内无关大变更不使 ref 失效', async () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button>Inside</button>';
    document.body.append(host);
    const ref = captureElementSnapshot().items[0]!.ref;

    for (let i = 0; i < 120; i++) {
      root.append(document.createElement('div'));
    }
    await flushMutations();

    expect(resolveSnapshotRef(ref).ok).toBe(true);
  });

  it('增量快照返回新增/语义变化项与 removed；仅 bbox 变化不逐项重发；full 可恢复全量', () => {
    document.body.innerHTML = '<button>存档</button><button>取消</button>';
    const first = captureElementSnapshot();
    expect(first.full).toBe(true);
    const refA = first.items[0]!.ref;
    const refB = first.items[1]!.ref;

    // 仅 bbox 变化（例如滚动/动画）→ 不产生语义增量
    mockLayout({ ...DEFAULT_RECT, left: 42, top: 99 });
    const second = captureElementSnapshot();
    expect(second.full).toBe(false);
    expect(second.items).toEqual([]);
    expect(second.removed).toEqual([]);
    expect(second.note).toContain('增量快照');

    // 修改首个按钮文本、移除第二个、新增第三个
    document.querySelector('button')!.textContent = '保存';
    document.querySelectorAll('button')[1]!.remove();
    const added = document.createElement('button');
    added.textContent = '新增按钮';
    document.body.append(added);

    const third = captureElementSnapshot();
    expect(third.full).toBe(false);
    expect(third.itemCount).toBe(2);
    expect(third.items.map((item) => item.name)).toEqual(['保存', '新增按钮']);
    expect(third.items[0]!.ref).toBe(refA);
    expect(third.items[1]!.ref).not.toBe(refA);
    expect(third.items[1]!.ref).not.toBe(refB);
    expect(third.removed).toEqual([refB]);
    // 新快照已重新确认改名的同一元素，稳定 ref 继续可用；被移除 ref 返回 detached
    expect(resolveSnapshotRef(refA).ok).toBe(true);
    expect(resolveSnapshotRef(refB)).toMatchObject({ ok: false, reason: 'detached' });

    const full = captureElementSnapshot({ full: true });
    expect(full.full).toBe(true);
    expect(full.removed).toEqual([]);
    expect(full.items.map((item) => item.name)).toEqual(['保存', '新增按钮']);
    expect(full.items[0]!.ref).toBe(refA);
    expect(full.items[0]!.bbox.x).toBe(42);
  });

  it('页面导航后旧 ref 失效（新快照开启新文档标识空间）', () => {
    document.body.innerHTML = '<button>Go</button>';
    const snapshot = captureElementSnapshot();
    const oldRef = snapshot.items[0]!.ref;

    window.history.pushState({}, '', '/next');

    const navigated = resolveSnapshotRef(oldRef);
    expect(navigated.ok).toBe(false);
    if (navigated.ok) throw new Error('expected navigated ref');
    expect(navigated.reason).toBe('navigated');

    const nextSnapshot = captureElementSnapshot();
    expect(nextSnapshot.full).toBe(true);
    expect(nextSnapshot.snapshotId).not.toBe(snapshot.snapshotId);
    const stale = resolveSnapshotRef(oldRef);
    expect(stale).toMatchObject({ ok: false, reason: 'stale-ref' });
    expect(stale.ok ? '' : stale.message).toContain('请重新快照');
  });

  it('元素被移入 iframe 文档后仍 connected 但返回 detached（不跨文档操作）', () => {
    document.body.innerHTML = '<iframe></iframe><button>Go</button>';
    const iframe = document.querySelector('iframe')!;
    const button = document.querySelector('button')!;
    const ref = captureElementSnapshot().items[0]!.ref;

    iframe.contentDocument!.body.appendChild(button);

    expect(button.isConnected).toBe(true);
    expect(button.ownerDocument).not.toBe(document);
    expect(resolveSnapshotRef(ref)).toMatchObject({ ok: false, reason: 'detached' });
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

  it('补充表单元数据字段且绝不读取输入框当前值', () => {
    document.body.innerHTML = `
      <input id="email" type="email" value="secret@example.com" placeholder="邮箱" />
      <input id="pw" type="password" value="pw-secret" />
      <textarea id="note" readonly>已有草稿</textarea>
      <input id="agree" type="checkbox" checked />
      <div contenteditable="true">有内容</div>
      <select id="city">
        <option value="bj" selected>北京</option>
        <option value="sh">上海</option>
      </select>
    `;
    const snapshot = captureElementSnapshot();
    const email = snapshot.items.find(
      (item) => item.tag === 'input' && item.inputType === 'email',
    )!;
    expect(email).toMatchObject({
      editable: true,
      inputType: 'email',
      readOnly: false,
      hasValue: true,
    });
    expect(JSON.stringify(email)).not.toContain('secret@example.com');
    const pw = snapshot.items.find((item) => item.inputType === 'password')!;
    expect(pw).toMatchObject({ editable: true, inputType: 'password', hasValue: true });
    expect(JSON.stringify(pw)).not.toContain('pw-secret');
    const note = snapshot.items.find((item) => item.tag === 'textarea')!;
    expect(note).toMatchObject({ editable: true, readOnly: true, hasValue: true });
    expect(JSON.stringify(note)).not.toContain('已有草稿');
    const agree = snapshot.items.find((item) => item.inputType === 'checkbox')!;
    expect(agree).toMatchObject({ editable: false, checked: true });
    const editable = snapshot.items.find((item) => item.tag === 'div')!;
    expect(editable).toMatchObject({ editable: true, hasValue: true });
    expect(JSON.stringify(editable)).not.toContain('有内容');
    const select = snapshot.items.find((item) => item.tag === 'select')!;
    expect(select.options).toEqual([
      { value: 'bj', label: '北京', selected: true },
      { value: 'sh', label: '上海', selected: false },
    ]);
  });

  it('options 摘要限制 50 项并标记截断；支持自定义 listbox 的 aria-selected', () => {
    const options = Array.from(
      { length: 55 },
      (_, i) => `<option value="v${i}">Option ${i}</option>`,
    ).join('');
    document.body.innerHTML = `
      <select id="many">${options}</select>
      <div role="listbox" tabindex="0" aria-label="城市">
        <div role="option" data-value="bj" aria-selected="true">北京</div>
        <div role="option" value="sh">上海</div>
      </div>
    `;
    const snapshot = captureElementSnapshot();
    const select = snapshot.items.find((item) => item.tag === 'select')!;
    expect(select.options).toHaveLength(50);
    expect(select.options?.[0]).toEqual({ value: 'v0', label: 'Option 0', selected: true });
    expect(select.optionsTruncated).toBe(true);
    const listbox = snapshot.items.find((item) => item.role === 'listbox')!;
    expect(listbox.options).toEqual([
      { value: 'bj', label: '北京', selected: true },
      { value: 'sh', label: '上海', selected: false },
    ]);
    const optionItem = snapshot.items.find((item) => item.role === 'option')!;
    expect(optionItem).toMatchObject({ selected: true, editable: false });
  });

  it('补充 aria-checked/aria-selected/aria-readonly、option 与空 select 元数据', () => {
    document.body.innerHTML = `
      <div role="checkbox" aria-checked="true" aria-label="同意">A</div>
      <div role="checkbox" aria-checked="false" aria-label="拒绝">B</div>
      <div role="checkbox" aria-label="未标记">C</div>
      <div role="option" aria-selected="false" tabindex="0" aria-label="选项F">F</div>
      <div role="option" aria-selected="true" tabindex="0" aria-label="选项T">T</div>
      <select id="empty-select"></select>
      <select id="opt-select"><option selected>默认项</option></select>
      <input id="readonly" type="checkbox" aria-readonly="true" />
      <div id="empty-edit" contenteditable="true"></div>
    `;
    const input = document.querySelector('#readonly') as HTMLInputElement;
    Object.defineProperty(input, 'type', { value: '', configurable: true });
    const snapshot = captureElementSnapshot();
    const checkbox = snapshot.items.find((item) => item.name === '同意')!;
    expect(checkbox.checked).toBe(true);
    const checkboxFalse = snapshot.items.find((item) => item.name === '拒绝')!;
    expect(checkboxFalse.checked).toBe(false);
    expect(snapshot.items.find((item) => item.name === '未标记')!.checked).toBeUndefined();
    expect(snapshot.items.find((item) => item.name === '选项F')!.selected).toBe(false);
    expect(snapshot.items.find((item) => item.name === '选项T')!.selected).toBe(true);
    expect(
      snapshot.items.find((item) => item.tag === 'select' && item.options === undefined),
    ).toBeDefined();
    const optSelect = snapshot.items.find(
      (item) => item.tag === 'select' && item.options !== undefined,
    )!;
    expect(optSelect.options).toEqual([{ value: '默认项', label: '默认项', selected: true }]);
    const readonly = snapshot.items.find((item) => item.tag === 'input')!;
    expect(readonly.inputType).toBe('text');
    const emptyEdit = snapshot.items.find((item) => item.tag === 'div' && item.editable)!;
    expect(emptyEdit.hasValue).toBe(false);
  });

  it('crypto.getRandomValues 抛错时退回 Math.random 种子', async () => {
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: () => {
        throw new Error('no crypto');
      },
    });
    vi.resetModules();
    try {
      const fresh = await import('../element-snapshot');
      const snapshot = fresh.captureElementSnapshot();
      expect(snapshot.snapshotId).toBeGreaterThanOrEqual(1_000_000);
      fresh.resetElementSnapshotState();
    } finally {
      vi.stubGlobal('crypto', originalCrypto);
    }
  });

  it('覆盖 option 标签 selected、空标签回退 value、无值 listbox option 与 50 项截断', () => {
    const many = Array.from({ length: 55 }, (_, i) => `<div role="option">O${i}</div>`).join('');
    document.body.innerHTML = `
      <select id="sel"><option value="empty"></option></select>
      <select id="sel2"><option id="standalone" tabindex="0" selected>X</option></select>
      <div role="listbox" tabindex="0" aria-label="多选">
        <div role="option" data-value="dv" aria-selected="true">DV</div>
        <div role="option" value="v">V</div>
        <div role="option">None</div>
        ${many}
      </div>
    `;
    const snapshot = captureElementSnapshot();
    const emptyOpt = snapshot.items.find(
      (item) => item.tag === 'select' && item.options?.[0]?.value === 'empty',
    )!;
    expect(emptyOpt.options?.[0]).toEqual({ value: 'empty', label: 'empty', selected: true });
    const standalone = snapshot.items.find((item) => item.tag === 'option')!;
    expect(standalone.selected).toBe(true);
    const listbox = snapshot.items.find((item) => item.role === 'listbox')!;
    expect(listbox.options).toHaveLength(50);
    expect(listbox.optionsTruncated).toBe(true);
    expect(listbox.options?.[0]).toEqual({ value: 'dv', label: 'DV', selected: true });
    expect(listbox.options?.[1]).toEqual({ value: 'v', label: 'V', selected: false });
    expect(listbox.options?.[2]).toEqual({ value: '', label: 'None', selected: false });
  });
});
