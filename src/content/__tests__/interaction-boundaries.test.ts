import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureElementSnapshot, resetElementSnapshotState } from '../element-snapshot';
import { simulateClick } from '../simulate-click';
import { typeIntoElement } from '../type-action';
import { selectElement } from '../select-action';
import { pressKeyOnElement } from '../press-key-action';
import {
  checkInteractionBoundary,
  inspectNavigationDialog,
  isIframeElement,
  isRightClickRequest,
  isShadowPiercingSelector,
} from '../interaction-boundaries';

const RECT = {
  x: 10,
  y: 10,
  width: 100,
  height: 24,
  top: 10,
  left: 10,
  right: 110,
  bottom: 34,
  toJSON: () => ({}),
} as DOMRect;

describe('高级交互降级边界', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    resetElementSnapshotState();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    document.body.removeAttribute('onbeforeunload');
    document.documentElement.removeAttribute('onbeforeunload');
    window.onbeforeunload = null;
    resetElementSnapshotState();
    vi.restoreAllMocks();
  });

  it('page_click 拒绝 iframe/文件/拖拽/Canvas/复杂编辑器并返回结构化原因', async () => {
    document.body.innerHTML = `
      <iframe id="frame"></iframe>
      <input id="file" type="file" />
      <div id="drag" draggable="true"><button id="inside">Drag</button></div>
      <canvas id="game" width="100" height="100"></canvas>
      <div class="ProseMirror" contenteditable="true">editor</div>
      <div class="ql-editor" contenteditable="true">quill</div>
    `;

    const iframe = await simulateClick({ selector: '#frame' });
    expect(iframe).toMatchObject({ success: false, reason: 'iframe-unsupported', legacy: true });

    const nestedIframe = await simulateClick({ selector: 'iframe button' });
    expect(nestedIframe).toMatchObject({
      success: false,
      reason: 'iframe-unsupported',
      legacy: true,
    });

    const file = await simulateClick({ selector: '#file' });
    expect(file).toMatchObject({ success: false, reason: 'file-upload-requires-handover' });
    expect(file.error).toContain('task_request_handover');

    const drag = await simulateClick({ selector: '#inside' });
    expect(drag).toMatchObject({ success: false, reason: 'unsupported-interaction' });
    expect(drag.error).toContain('拖拽');

    const canvas = await simulateClick({ selector: '#game' });
    expect(canvas).toMatchObject({ success: false, reason: 'unsupported-interaction' });

    const editor = await simulateClick({ selector: '.ProseMirror' });
    expect(editor).toMatchObject({ success: false, reason: 'unsupported-interaction' });
    expect(editor.error).toContain('task_request_handover');
  });

  it('shadow 深穿透选择器返回 closed-shadow-root-unsupported', async () => {
    document.body.innerHTML = '<div id="host"></div>';
    expect(isShadowPiercingSelector('#host >>> button')).toBe(true);
    expect(isShadowPiercingSelector('.foo /deep/ .bar')).toBe(true);
    expect(isShadowPiercingSelector('.foo')).toBe(false);

    const result = await simulateClick({ selector: '#host >>> button' });
    expect(result.success).toBe(false);
    expect(result.reason).toBe('closed-shadow-root-unsupported');
    expect(result.error).toContain('task_request_handover');
    expect(result.legacy).toBe(true);
  });

  it('page_click 拒绝右键请求与内联原生对话框触发器', async () => {
    document.body.innerHTML = `
      <button id="plain">Plain</button>
      <button id="confirm" onclick="return confirm('sure?')">Confirm</button>
      <a id="alertlink" href="javascript:alert(1)">Alert</a>
      <button id="bodyDialog">Body</button>
    `;
    const plainClick = vi.fn();
    document.querySelector('#plain')!.addEventListener('click', plainClick);

    expect(await simulateClick({ selector: '#plain', button: 'right' })).toMatchObject({
      success: false,
      reason: 'unsupported-interaction',
    });
    expect((await simulateClick({ selector: '#plain', mouseButton: 2 })).reason).toBe(
      'unsupported-interaction',
    );

    const confirmResult = await simulateClick({ selector: '#confirm' });
    expect(confirmResult).toMatchObject({ success: false, reason: 'native-dialog-required' });
    expect(confirmResult.error).toContain('task_request_handover');

    const linkResult = await simulateClick({ selector: '#alertlink' });
    expect(linkResult).toMatchObject({ success: false, reason: 'native-dialog-required' });

    // 普通点击正常
    expect((await simulateClick({ selector: '#plain' })).success).toBe(true);
    expect(plainClick).toHaveBeenCalledTimes(1);
  });

  it('type/select/pressKey 复用高级边界与敏感/文件拒绝', async () => {
    document.body.innerHTML = `
      <div id="editor" class="monaco-editor" contenteditable="true">code</div>
      <canvas id="canvas" tabindex="0"></canvas>
      <input id="file" type="file" />
      <form id="form" onsubmit="return confirm('submit?')">
        <button id="submit" type="submit">Submit</button>
      </form>
    `;
    const snapshot = captureElementSnapshot();
    const editorRef = snapshot.items.find((item) => item.tag === 'div')!.ref;
    const canvasRef = snapshot.items.find((item) => item.tag === 'canvas')!.ref;
    const fileRef = snapshot.items.find((item) => item.inputType === 'file')!.ref;

    expect(await typeIntoElement({ ref: editorRef, text: 'x' })).toMatchObject({
      success: false,
      reason: 'unsupported-interaction',
    });
    expect((await selectElement({ ref: editorRef, value: 'x' })).reason).toBe(
      'unsupported-interaction',
    );
    expect((await typeIntoElement({ ref: canvasRef, text: 'x' })).reason).toBe(
      'unsupported-interaction',
    );
    expect((await pressKeyOnElement({ ref: fileRef, key: 'Enter' })).reason).toBe(
      'file-upload-requires-handover',
    );
    expect((await pressKeyOnElement({ ref: editorRef, key: 'a' })).reason).toBe(
      'unsupported-interaction',
    );

    const submitRef = snapshot.items.find((item) => item.tag === 'button')!.ref;
    expect(await pressKeyOnElement({ ref: submitRef, key: 'Enter' })).toMatchObject({
      success: false,
      reason: 'native-dialog-required',
    });
    // 非提交键不会因 form 的 onsubmit 被阻止
    expect((await pressKeyOnElement({ ref: submitRef, key: 'Tab' })).success).toBe(true);
  });

  it('静态识别 beforeunload 声明用于导航前拦截', async () => {
    expect(inspectNavigationDialog().blocked).toBe(false);
    document.body.setAttribute('onbeforeunload', 'return true');
    const inline = inspectNavigationDialog();
    expect(inline.blocked).toBe(true);
    expect(inline.reason).toBe('native-dialog-required');
    document.body.removeAttribute('onbeforeunload');

    window.onbeforeunload = () => '';
    const handler = inspectNavigationDialog();
    expect(handler.blocked).toBe(true);
    expect(handler.error).toContain('task_request_handover');
  });

  it('checkInteractionBoundary 直接调用覆盖 ref 附带与各类输入/按键原生弹框声明', async () => {
    const iframe = document.createElement('iframe');
    expect(isIframeElement(iframe)).toBe(true);
    expect(checkInteractionBoundary(iframe, { action: 'click', ref: 's1:0' })).toMatchObject({
      reason: 'iframe-unsupported',
      ref: 's1:0',
    });
    expect(isIframeElement(document.createElement('div'))).toBe(false);

    const file = document.createElement('input');
    file.type = 'file';
    expect(
      checkInteractionBoundary(file, {
        action: 'type',
        ref: 's1:1',
        fileReason: 'unsupported-control',
      }),
    ).toMatchObject({ reason: 'unsupported-control', ref: 's1:1' });

    const clickDialog = document.createElement('button');
    clickDialog.setAttribute('onclick', "confirm('x')");
    expect(checkInteractionBoundary(clickDialog, { action: 'click', ref: 's1:2' })).toMatchObject({
      reason: 'native-dialog-required',
      ref: 's1:2',
    });

    const keyDialog = document.createElement('button');
    keyDialog.setAttribute('onkeydown', "prompt('x')");
    expect(
      checkInteractionBoundary(keyDialog, {
        action: 'pressKey',
        ref: 's1:3',
        submitLikeKey: false,
      }),
    ).toMatchObject({ reason: 'native-dialog-required', ref: 's1:3' });

    const inputDialog = document.createElement('input');
    inputDialog.setAttribute('oninput', "alert('x')");
    expect(checkInteractionBoundary(inputDialog, { action: 'type', ref: 's1:4' })).toMatchObject({
      reason: 'native-dialog-required',
      ref: 's1:4',
    });

    const drag = document.createElement('div');
    drag.setAttribute('draggable', 'true');
    expect(checkInteractionBoundary(drag, { action: 'click', ref: 's1:5' })).toMatchObject({
      reason: 'unsupported-interaction',
      ref: 's1:5',
    });

    const beforeUnloadInline = document.createElement('a');
    beforeUnloadInline.setAttribute('onclick', 'window.onbeforeunload = null');
    expect(
      checkInteractionBoundary(beforeUnloadInline, { action: 'click', ref: 's1:6' }),
    ).toMatchObject({ reason: 'native-dialog-required' });

    // 非可点击/非弹框属性不误触发
    const plainLink = document.createElement('a');
    expect(checkInteractionBoundary(plainLink, { action: 'click' })).toBeNull();
    expect(checkInteractionBoundary(document.createElement('div'), { action: 'hover' })).toBeNull();
  });

  it('isRightClickRequest 覆盖数值/字符串/缺省与各类参数名', async () => {
    expect(isRightClickRequest({ button: 2 })).toBe(true);
    expect(isRightClickRequest({ button: 0 })).toBe(false);
    expect(isRightClickRequest({ mouseButton: 2 })).toBe(true);
    expect(isRightClickRequest({ clickButton: 'right' })).toBe(true);
    expect(isRightClickRequest({ button: 'Secondary' })).toBe(true);
    expect(isRightClickRequest({ button: 'contextmenu' })).toBe(true);
    expect(isRightClickRequest({ button: 'left' })).toBe(false);
    expect(isRightClickRequest({})).toBe(false);
  });

  it('inspectNavigationDialog 在 window.onbeforeunload 读取异常时安全降级', async () => {
    const spy = vi.spyOn(window, 'onbeforeunload', 'get').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(inspectNavigationDialog().blocked).toBe(false);
    spy.mockRestore();
  });

  it('按键/输入原生弹框分支覆盖有无 ref，以及空 type 输入不误判为 file', async () => {
    const keyDialog = document.createElement('button');
    keyDialog.setAttribute('onkeydown', "prompt('x')");
    expect(
      checkInteractionBoundary(keyDialog, { action: 'pressKey', submitLikeKey: false }),
    ).toMatchObject({ success: false, reason: 'native-dialog-required' });
    expect(
      (
        checkInteractionBoundary(keyDialog, { action: 'pressKey', submitLikeKey: false }) as {
          ref?: string;
        }
      ).ref,
    ).toBeUndefined();

    const inputDialog = document.createElement('input');
    inputDialog.setAttribute('oninput', "alert('x')");
    const noRefInput = checkInteractionBoundary(inputDialog, { action: 'type' });
    expect(noRefInput).toMatchObject({ success: false, reason: 'native-dialog-required' });
    expect((noRefInput as { ref?: string }).ref).toBeUndefined();

    const emptyType = document.createElement('input');
    Object.defineProperty(emptyType, 'type', { value: '', configurable: true });
    expect(checkInteractionBoundary(emptyType, { action: 'hover' })).toBeNull();
  });
});
