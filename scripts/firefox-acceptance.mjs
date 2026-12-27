#!/usr/bin/env node
/**
 * #451 Firefox 双浏览器验收脚本。
 *
 * 使用真实 Firefox + web-ext 临时加载 dist/firefox-mv3 构建产物，
 * 通过 Firefox WebDriver BiDi 驱动真实浏览器（无额外 npm 依赖，Node >= 24）。
 *
 * 验收内容（对齐 #451 / #438）：
 * 1. 工具栏主界面路径：moz-extension://<uuid>/sidepanel.html 可打开，设置分组可用
 * 2. 分屏能力边界：Firefox 不支持自动分屏时入口明确说明原因，点击只显示不可用提示，
 *    不新建窗口或标签
 * 3. 网页浮窗路径：真实 HTTP 页面注入浮窗 host，点击悬浮球展开嵌入 iframe，
 *    嵌入头部展示当前网页、展开入口禁用并给出原因，抽屉可进入设置
 * 4. 原网页文档/表单在展开过程中保持原样（未重载）
 *
 * 前置条件：npm run build:firefox；环境中存在 Firefox 可执行文件。
 * Firefox 探测顺序与 scripts/firefox-smoke.sh 的 find_firefox 对齐：
 * 1. 环境变量 FIREFOX_BIN
 * 2. PATH 中的 firefox（如 /usr/bin/firefox）
 * 3. ~/.cache/ms-playwright 下各版本目录里的 firefox/firefox（CI 通过 npx playwright install firefox 安装）
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIREFOX_SRC = path.join(ROOT, 'dist/firefox-mv3');

function findPlaywrightFirefox() {
  const cacheRoot = path.join(process.env.HOME || tmpdir(), '.cache', 'ms-playwright');
  if (!existsSync(cacheRoot)) return null;
  const candidates = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && full.endsWith(`${path.sep}firefox${path.sep}firefox`)) {
        candidates.push(full);
      }
    }
  };
  walk(cacheRoot, 0);
  candidates.sort();
  return candidates[0] ?? null;
}

function findFirefox() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const which = spawnSync('sh', ['-c', 'command -v firefox'], { encoding: 'utf8' });
  const onPath = which.status === 0 ? which.stdout.trim() : '';
  if (onPath) return onPath;
  const playwright = findPlaywrightFirefox();
  if (playwright) return playwright;
  return null;
}

const FIREFOX_BIN = findFirefox();
if (!FIREFOX_BIN) {
  console.error(
    '❌ 未找到 Firefox 可执行文件；请安装 Firefox、设置 FIREFOX_BIN 或运行 npx playwright install firefox',
  );
  process.exit(1);
}
if (!existsSync(FIREFOX_BIN) || !statSync(FIREFOX_BIN).isFile()) {
  console.error(`❌ FIREFOX_BIN 指向的 Firefox 不可用: ${FIREFOX_BIN}`);
  process.exit(1);
}
const WEB_EXT_VERSION = process.env.WEB_EXT_VERSION || '10.9.0';
const BIDI_PORT = Number(process.env.FIREFOX_ACCEPTANCE_PORT || 9231);
const SITE_PORT = Number(process.env.FIREFOX_ACCEPTANCE_SITE_PORT || 8766);
const PROFILE_DIR = mkdtempSync(path.join(tmpdir(), 'ba-ff-acceptance-'));
const LOG_FILE = path.join(tmpdir(), 'ba-ff-acceptance.log');

const MOCK_PROVIDER = {
  id: 'mock-provider',
  name: 'Mock Provider',
  providerId: 'mock',
  endpoint: 'https://mock-api.example.com/v1',
  api: 'https://mock-api.example.com/v1',
  npm: '@ai-sdk/openai-compatible',
  apiKey: 'sk-mock-key',
  isLocalTrusted: true,
  defaultModelId: 'mock-model',
  models: {
    'mock-model': {
      id: 'mock-model',
      name: 'Mock Model',
      limit: { context: 128000, output: 4096 },
      defaults: { maxOutputTokens: 4096 },
    },
  },
};

const failures = [];
function check(name, condition, detail) {
  if (condition) {
    console.log(`  ✅ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs, label) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(
    `等待超时：${label}${last !== undefined ? ` (last=${JSON.stringify(last)})` : ''}`,
  );
}

function startWebExt() {
  const child = spawn(
    'npx',
    [
      '--yes',
      `web-ext@${WEB_EXT_VERSION}`,
      'run',
      '--source-dir',
      FIREFOX_SRC,
      '--firefox',
      FIREFOX_BIN,
      '--firefox-profile',
      PROFILE_DIR,
      '--profile-create-if-missing',
      '--keep-profile-changes',
      '--no-reload',
      '--no-input',
      '--start-url',
      'about:blank',
      '--arg=-headless',
      `--arg=--remote-debugging-port=${BIDI_PORT}`,
    ],
    {
      cwd: ROOT,
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  const onData = (chunk) => {
    output += chunk.toString();
    writeFileSync(LOG_FILE, output);
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  return child;
}

async function stopProcessGroup(child) {
  if (!child) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  await sleep(800);
}

function readExtensionUuid() {
  const prefsPath = path.join(PROFILE_DIR, 'prefs.js');
  if (!existsSync(prefsPath)) return null;
  const text = readFileSync(prefsPath, 'utf8');
  const match = text.match(/browser-agent@devcxl\.cn\\?":\\?"([0-9a-f-]+)/);
  return match?.[1] ?? null;
}

async function connectBiDi() {
  const ws = new WebSocket(`ws://127.0.0.1:${BIDI_PORT}/session`);
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.type === 'error') reject(new Error(`${msg.error}: ${msg.message}`));
    else resolve(msg.result);
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('BiDi WebSocket 连接失败'));
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const session = await send('session.new', { capabilities: {} });
  return { ws, send, session };
}

async function main() {
  if (!existsSync(path.join(FIREFOX_SRC, 'manifest.json'))) {
    throw new Error('未找到 dist/firefox-mv3/manifest.json（先运行 npm run build:firefox）');
  }

  // 本地确定性 HTTP 页面（真实网页上下文，不依赖外网）
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>Firefox 验收页</title></head><body>
      <h1>Firefox 验收页</h1>
      <label>订单备注 <input id="order-note" type="text" value="原始订单备注" /></label>
      <script>window.__fxDocMarker = 'kept';</script>
    </body></html>`);
  });
  await new Promise((resolve) => server.listen(SITE_PORT, '127.0.0.1', resolve));

  let child = null;
  let bidi = null;
  try {
    console.log(`▶ Firefox 验收：启动真实 Firefox (${FIREFOX_BIN}) 并加载临时扩展`);
    child = startWebExt();
    const uuid = await waitFor(
      () => {
        const value = readExtensionUuid();
        return value && existsSync(path.join(PROFILE_DIR, 'extension-preferences.json'))
          ? value
          : null;
      },
      45000,
      'Firefox 临时扩展安装与 UUID',
    );
    console.log(`  ✅ 已安装临时扩展 UUID=${uuid}`);
    await waitFor(
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${BIDI_PORT}/`);
          return res.status === 404 || res.ok;
        } catch {
          return false;
        }
      },
      45000,
      'Firefox WebDriver BiDi 端口',
    );
    await sleep(600);
    bidi = await connectBiDi();
    const { send } = bidi;

    const evalIn = async (context, expression) => {
      const res = await send('script.evaluate', {
        expression,
        target: { context },
        awaitPromise: true,
        resultOwnership: 'none',
      });
      return res.result?.value;
    };
    const getTree = () => send('browsingContext.getTree', { maxDepth: 3 });
    const findContext = (contexts, predicate) => {
      for (const ctx of contexts) {
        if (predicate(ctx)) return ctx;
        const hit = findContext(ctx.children ?? [], predicate);
        if (hit) return hit;
      }
      return null;
    };
    const navigate = (context, url) =>
      send('browsingContext.navigate', { context, url, wait: 'complete' });
    // 1) 工具栏主界面路径：独立扩展页（与 action.onClicked 创建的目标 URL 一致）
    const mainContext = (await getTree()).contexts[0].context;
    await send('browsingContext.setViewport', {
      context: mainContext,
      viewport: { width: 1280, height: 720 },
    });
    const extensionUrl = `moz-extension://${uuid}/sidepanel.html`;
    await navigate(mainContext, extensionUrl);
    await waitFor(
      async () => (await evalIn(mainContext, 'document.title')) === 'Browser Agent',
      15000,
      'Firefox 主界面加载',
    );
    check('Firefox 工具栏主界面路径（sidepanel.html）可加载', true);

    // 浏览器 UI 语言随环境变化（本地中文系统 vs CI 的 Playwright Firefox 默认 en-US），
    // 期望文案从扩展 i18n 取，避免硬编码中文导致 CI 误报。
    const msg = async (key) =>
      evalIn(mainContext, `browser.i18n.getMessage(${JSON.stringify(key)})`);
    const unsupportedHint = await msg('splitView_unsupportedHint');
    const unsupportedNotice = await msg('splitView_status_unsupported');
    const currentPageTemplate = await msg('widget_currentPage');
    const expandUnavailable = await msg('widget_expandUnavailable');
    const expandUnavailableDetail = await msg('widget_expandUnavailableDetail');

    // 写入测试 Provider / 浮窗默认配置（扩展页完整 API）
    const seeded = await evalIn(
      mainContext,
      `(async () => {
        const provider = ${JSON.stringify(MOCK_PROVIDER)};
        await browser.storage.local.set({
          providers: [provider],
          floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
          preferences: { theme: 'system', accentColor: '#c2410c', sidebarExpanded: true },
        });
        return browser.runtime.getURL('sidepanel.html');
      })()`,
    );
    check(
      'Firefox 工具栏入口目标 URL 与主界面一致',
      seeded === extensionUrl,
      `${seeded} vs ${extensionUrl}`,
    );
    check('Firefox 扩展存储可写入测试 Provider/浮窗配置', seeded === extensionUrl);
    await send('browsingContext.reload', { context: mainContext, wait: 'complete' });
    await waitFor(
      async () =>
        (await evalIn(mainContext, `!!document.querySelector('[data-testid=message-input]')`)) ===
        true,
      15000,
      'Firefox 主界面输入区',
    );

    await waitFor(
      async () => {
        const raw = await evalIn(
          mainContext,
          `document.querySelector('[data-testid=split-view-open]')?.title ?? ''`,
        );
        return raw === unsupportedHint ? raw : null;
      },
      10000,
      'Firefox 主界面分屏能力探测（不支持提示）',
    );
    const mainState = JSON.parse(
      await evalIn(
        mainContext,
        `JSON.stringify({
          title: document.title,
          hasSettings: !!document.querySelector('[data-testid=settings-button]'),
          hasInput: !!document.querySelector('[data-testid=message-input]'),
          split: (() => { const b = document.querySelector('[data-testid=split-view-open]'); return b ? { disabled: b.disabled, title: b.title, aria: b.getAttribute('aria-label') } : null; })(),
        })`,
      ),
    );
    check('Firefox 主界面标题为 Browser Agent', mainState.title === 'Browser Agent');
    check('Firefox 工具栏主界面可进入设置', mainState.hasSettings === true);
    check('Firefox 主界面输入区可用', mainState.hasInput === true);
    check(
      'Firefox 主界面分屏按钮标注不支持原因',
      mainState.split && mainState.split.title === unsupportedHint,
      JSON.stringify(mainState.split),
    );

    const tabsBeforeSplitClick = (await getTree()).contexts.length;
    const noticeText = await evalIn(
      mainContext,
      `(async () => {
        document.querySelector('[data-testid=split-view-open]')?.click();
        await new Promise(r => setTimeout(r, 250));
        return document.querySelector('[data-testid=split-view-notice]')?.textContent ?? '';
      })()`,
    );
    check(
      'Firefox 点击分屏入口显示不可用提示（不新建窗口/标签）',
      typeof noticeText === 'string' &&
        noticeText.includes(unsupportedNotice.replace(/[.。]+$/, '')),
      String(noticeText),
    );
    const tabsAfterSplitClick = (await getTree()).contexts.length;
    check(
      'Firefox 失效分屏入口不创建新标签/窗口',
      tabsBeforeSplitClick === tabsAfterSplitClick,
      `${tabsBeforeSplitClick} -> ${tabsAfterSplitClick}`,
    );

    const settingsState = JSON.parse(
      await evalIn(
        mainContext,
        `(async () => {
          document.querySelector('[data-testid=settings-button]')?.click();
          await new Promise(r => setTimeout(r, 250));
          const opened = !!document.querySelector('[data-testid=settings-panel]');
          const navCount = document.querySelectorAll('[data-testid^="settings-"][data-testid$="-tab"]').length;
          document.querySelector('[data-testid=settings-return-button]')?.click();
          await new Promise(r => setTimeout(r, 200));
          const returned = !document.querySelector('[data-testid=settings-panel]');
          return JSON.stringify({ opened, navCount, returned });
        })()`,
      ),
    );
    check(
      'Firefox 主界面设置分组可进入与返回',
      settingsState.opened === true &&
        settingsState.navCount === 10 &&
        settingsState.returned === true,
      JSON.stringify(settingsState),
    );

    // 2) 网页浮窗路径：真实 HTTP 页面 -> 注入 host -> 点击球展开嵌入 iframe
    // Playwright 的 Firefox 构建不支持 browsingContext.create(type=tab)（调用会挂起），
    // 且从 moz-extension 页面 window.open 得到的上下文处于 privileged scope，无法 setViewport；
    // 因此新建独立窗口承载测试网页。
    const pageContext = (await send('browsingContext.create', { type: 'window' })).context;
    await send('browsingContext.setViewport', {
      context: pageContext,
      viewport: { width: 1280, height: 720 },
    });
    await navigate(pageContext, `http://127.0.0.1:${SITE_PORT}/order`);
    await waitFor(
      async () =>
        (await evalIn(pageContext, `!!document.querySelector('#ba-floating-host')`)) === true,
      15000,
      'Firefox content script 注入浮动控件 host',
    );
    check('Firefox 网页浮窗 host 已注入', true);

    const clickBall = () =>
      send('input.performActions', {
        context: pageContext,
        actions: [
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', x: 1238, y: 230, origin: 'viewport' },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      });
    const findEmbeddedFrame = async () => {
      const tree = await getTree();
      return findContext(
        tree.contexts,
        (c) => typeof c.url === 'string' && c.url.includes('/sidepanel.html?embedded=1'),
      );
    };
    // 等待悬浮球定位/绘制完成；必要时重试点击（首次点击可能早于按钮挂载）
    await sleep(1000);
    let frameContext = null;
    for (let attempt = 0; attempt < 3 && !frameContext; attempt += 1) {
      await clickBall();
      await sleep(1800);
      frameContext = await findEmbeddedFrame();
    }
    check('Firefox 点击悬浮球展开嵌入聊天 iframe', Boolean(frameContext?.context));
    if (!frameContext) throw new Error('Firefox 浮窗 iframe 未在 3 次点击内加载');

    const frameState = JSON.parse(
      await evalIn(
        frameContext.context,
        `JSON.stringify({
          header: !!document.querySelector('[data-testid=embedded-header]'),
          title: document.querySelector('[data-testid=embedded-title]')?.textContent ?? '',
          page: document.querySelector('[data-testid=embedded-page]')?.textContent ?? '',
          input: !!document.querySelector('[data-testid=message-input]'),
          expand: (() => { const b = document.querySelector('[data-testid=embedded-expand-button]'); if (!b) return null; const reasonId = b.getAttribute('aria-describedby'); return { disabled: b.disabled, title: b.title, reason: reasonId ? document.getElementById(reasonId)?.textContent ?? '' : '' }; })(),
        })`,
      ),
    );
    check('Firefox 浮窗嵌入头部渲染', frameState.header === true);
    const currentPagePrefix = currentPageTemplate.split('{host}')[0];
    check(
      'Firefox 浮窗嵌入头部显示当前网页',
      frameState.page.includes(`${currentPagePrefix}127.0.0.1`),
      frameState.page,
    );
    check('Firefox 浮窗输入区可用', frameState.input === true);
    check(
      'Firefox 浮窗展开按钮禁用并显示不可用原因',
      frameState.expand &&
        frameState.expand.disabled === true &&
        frameState.expand.title === expandUnavailable &&
        frameState.expand.reason.includes(expandUnavailableDetail.replace(/[.。]+$/, '')),
      JSON.stringify(frameState.expand),
    );

    // 嵌入抽屉进入设置
    const frameSettings = JSON.parse(
      await evalIn(
        frameContext.context,
        `(async () => {
          document.querySelector('[data-testid=drawer-toggle]')?.click();
          await new Promise(r => setTimeout(r, 250));
          const navVisible = document.querySelector('[data-testid=conversation-nav]')?.getAttribute('aria-hidden') !== 'true';
          document.querySelector('[data-testid=settings-button]')?.click();
          await new Promise(r => setTimeout(r, 300));
          const settingsVisible = !!document.querySelector('[data-testid=settings-panel]');
          return JSON.stringify({ navVisible, settingsVisible });
        })()`,
      ),
    );
    check(
      'Firefox 浮窗抽屉可进入设置',
      frameSettings.navVisible === true && frameSettings.settingsVisible === true,
      JSON.stringify(frameSettings),
    );

    // 原网页文档未被重载（文档标记与表单值仍在）
    const docState = JSON.parse(
      await evalIn(
        pageContext,
        `JSON.stringify({ marker: window.__fxDocMarker ?? null, note: document.querySelector('#order-note')?.value ?? null })`,
      ),
    );
    check(
      'Firefox 原网页文档与表单保持原样',
      docState.marker === 'kept' && docState.note === '原始订单备注',
      JSON.stringify(docState),
    );

    await send('session.end', {}).catch(() => {});
    bidi = null;
  } finally {
    try {
      bidi?.ws?.close();
    } catch {
      // ignore
    }
    await stopProcessGroup(child);
    server.close();
    rmSync(PROFILE_DIR, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(`\nFirefox 验收失败 ${failures.length} 项：`);
    for (const failure of failures) console.error(` - ${failure}`);
    if (existsSync(LOG_FILE)) console.error(`\nweb-ext 日志：${LOG_FILE}`);
    process.exit(1);
  }
  console.log('\n✅ Firefox 验收全部通过');
}

main().catch((error) => {
  console.error('Firefox 验收执行异常：', error);
  process.exit(1);
});
