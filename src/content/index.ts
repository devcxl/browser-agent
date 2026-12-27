import { ReadabilityExtractor } from './readability-extractor';
import { SelectionReader } from './selection-reader';
import { MetadataReader } from './metadata-reader';
import { convertToMarkdown } from './markdown-converter';
import { simulateClick } from './simulate-click';
import { typeIntoElement } from './type-action';
import { selectElement } from './select-action';
import { pressKeyOnElement } from './press-key-action';
import { inspectNavigationDialog } from './interaction-boundaries';
import { hoverElement } from './hover-action';
import { waitForCondition } from './wait-action';
import { captureElementSnapshot } from './element-snapshot';
import { scrollPage } from './scroll-page';
import { startFloatingWidget } from './floating-widget/index';
import { WebMcpAdapter } from './webmcp';
import { logger } from '@/shared/logger';

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    const readability = new ReadabilityExtractor();
    const selection = new SelectionReader();
    const metadata = new MetadataReader();
    const webmcp = new WebMcpAdapter();

    // 页面工具集合变化时清空快照；导航会重建 content script 上下文。
    const modelContext = (
      document as unknown as {
        modelContext?: { addEventListener?: (type: string, listener: () => void) => void };
      }
    ).modelContext;
    modelContext?.addEventListener?.('toolchange', () => webmcp.invalidate());

    browser.runtime.onConnect.addListener((port) => {
      if (port.name !== 'content-script-bridge') return;

      port.onMessage.addListener(async (message: any) => {
        const { id, method, params } = message;

        try {
          let result: any;

          switch (method) {
            case 'page.getContent':
              result = await readability.extract();
              break;
            case 'page.getSelection':
              result = selection.getSelection();
              break;
            case 'page.getMetadata':
              result = metadata.getMetadata();
              break;
            case 'page.getMarkdown':
              result = convertToMarkdown(document);
              break;
            case 'page.simulateClick':
              result = await simulateClick(params);
              break;
            case 'page.snapshot':
              result = captureElementSnapshot({ full: params?.full === true });
              break;
            case 'page.scroll':
              result = scrollPage(params);
              break;
            case 'page.type':
              result = await typeIntoElement(params);
              break;
            case 'page.select':
              result = await selectElement(params);
              break;
            case 'page.pressKey':
              result = await pressKeyOnElement(params);
              break;
            case 'page.hover':
              result = await hoverElement(params);
              break;
            case 'page.wait':
              result = await waitForCondition(params);
              break;
            case 'page.history': {
              const action = params?.action;
              if (action === 'back') window.history.back();
              else if (action === 'forward') window.history.forward();
              else throw new Error('unknown history action');
              result = { success: true, action };
              break;
            }
            case 'page.inspectNavigation':
              result = inspectNavigationDialog();
              break;
            case 'clipboard.read':
              result = { text: await navigator.clipboard.readText() };
              break;
            case 'clipboard.write':
              await navigator.clipboard.writeText(params?.text ?? '');
              result = { success: true };
              break;
            case 'webmcp.getStatus':
              result = webmcp.getStatus();
              break;
            case 'webmcp.listTools':
              result = await webmcp.listTools();
              break;
            case 'webmcp.callTool':
              result = await webmcp.callTool(
                String(params?.toolId ?? ''),
                params?.input,
                String(params?.executionId ?? ''),
              );
              break;
            case 'webmcp.cancel':
              result = webmcp.cancel(String(params?.executionId ?? ''));
              break;
            default:
              throw new Error(`未知方法: ${method}`);
          }

          // 写交互动作可选附带动作后的增量快照（默认关闭）；快照按 sensitive 处理。
          if (
            result &&
            typeof result === 'object' &&
            (result as { success?: unknown }).success === true &&
            params?.includeSnapshot === true &&
            (method === 'page.simulateClick' ||
              method === 'page.type' ||
              method === 'page.select' ||
              method === 'page.pressKey')
          ) {
            result = {
              ...(result as Record<string, unknown>),
              snapshot: captureElementSnapshot(),
              sensitivityMap: { snapshot: 'sensitive' },
            };
          }

          port.postMessage({ jsonrpc: '2.0', id, result });
        } catch (err) {
          port.postMessage({
            jsonrpc: '2.0',
            id,
            error: { code: -32603, message: (err as Error).message },
          });
        }
      });
    });

    // 启动浮动控件
    startFloatingWidget().catch((err: unknown) =>
      logger.warn('[BA] Floating widget init failed:', err),
    );
  },
});
