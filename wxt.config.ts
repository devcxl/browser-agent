import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  srcDir: 'src',
  outDir: 'dist',

  manifest: ({ browser, manifestVersion }) => {
    const isFirefox = browser === 'firefox';
    const isMv3 = manifestVersion === 3;

    const permissions: string[] = [
      'tabs',
      'storage',
      'sessions',
      'bookmarks',
      'downloads',
      'cookies',
      'history',
    ];

    if (isFirefox) {
      // 最低支持 Firefox 140+，必须显式声明 tabGroups 权限才会暴露
      // browser.tabGroups（windows 不是 Firefox 的合法权限关键字，仍需排除）
      permissions.push('tabGroups');
    } else {
      permissions.push('tabGroups', 'windows');
    }

    permissions.push('privacy', 'proxy');

    permissions.push('notifications');

    const optional_permissions: string[] = ['management'];

    if (!isFirefox) {
      // Code Mode 在 Chrome MV3 Service Worker 中无法创建 Web Worker，
      // 需要 offscreen document 承载 QuickJS Worker；Firefox 后台页本身支持 Worker。
      permissions.push('declarativeNetRequest', 'offscreen');
      optional_permissions.push('clipboardRead', 'clipboardWrite', 'debugger');
    }

    const manifest: Record<string, unknown> = {
      name: '__MSG_extName__',
      description: '__MSG_extDesc__',
      default_locale: 'en',
      permissions,
      optional_permissions,
      host_permissions: ['<all_urls>'],
      // 受限脚本执行使用 QuickJS WASM：仅新增 wasm-unsafe-eval，
      // 不引入 'unsafe-eval'、sandbox 页或新权限（Chrome 103+ / Firefox 102+）。
      content_security_policy: {
        extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      },
    };

    if (isFirefox) {
      manifest.action = {
        default_title: '__MSG_extName__',
      };
    } else {
      manifest.side_panel = { default_path: 'sidepanel.html' };
      manifest.action = {
        default_title: '__MSG_extName__',
      };
    }

    manifest.icons = {
      16: 'logo-16.png',
      32: 'logo-32.png',
      48: 'logo-48.png',
      128: 'logo-128.png',
    };

    // Chrome / Firefox 共用：声明 sidepanel.html 为 web 可访问资源
    // 供 content script 的 iframe 加载 sidepanel.html?embedded=1
    manifest.web_accessible_resources = [
      {
        resources: ['sidepanel.html', 'logo-48.png', 'logo-128.png'],
        matches: ['<all_urls>'],
      },
    ];

    if (!isFirefox) {
      (manifest.action as Record<string, unknown>).default_icon = {
        16: 'logo-16.png',
        32: 'logo-32.png',
        48: 'logo-48.png',
        128: 'logo-128.png',
      };
    }

    return manifest;
  },

  zip: {
    // 源码包只需包含可复现构建所需内容；coverage/docs/e2e/历史技能草稿
    // 既非构建输入，也会让 Firefox sources.zip 超出商店体积上限。
    excludeSources: [
      'coverage/**',
      'docs/**',
      'e2e/**',
      'skills/**',
      'test-results/**',
      'playwright-report/**',
      'reports/**',
    ],
  },

  hooks: {
    'build:manifestGenerated': (wxt, manifest) => {
      if (wxt.config.browser === 'firefox') {
        manifest.browser_specific_settings = {
          gecko: {
            id: 'browser-agent@devcxl.cn',
            strict_min_version: '140.0',
            data_collection_permissions: {
              // 扩展会把用户消息、浏览器上下文、书签/页面内容发送到用户配置的 AI
              // Provider；即使开发者不接收，也属于 Firefox 定义的「向外传输」。
              // 依据 https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/
              required: [
                'authenticationInfo',
                'bookmarksInfo',
                'browsingActivity',
                'personalCommunications',
                'websiteContent',
              ],
            },
          },
        };
      }
    },
  },

  vite: () => {
    const stripQuickJsWasmFallback = {
      // QuickJS 变体模块内置 `new URL('emscripten-module.wasm', import.meta.url)` 兜底；
      // 生产代码始终通过 wasmLocation 指定资源，避免 Vite 把它内联成 base64 重复占用包体。
      name: 'strip-quickjs-wasm-fallback',
      enforce: 'pre' as const,
      transform(code: string, id: string) {
        if (
          !id.includes('@jitl/quickjs-wasmfile-release-') ||
          !id.includes('emscripten-module') ||
          !code.includes('emscripten-module.wasm')
        ) {
          return null;
        }
        const next = code.replace(
          /new URL\((["'])emscripten-module\.wasm\1,\s*import\.meta\.url\)/g,
          '""',
        );
        return next === code ? null : { code: next, map: null };
      },
    };
    return {
      resolve: {
        alias: { '@': '/src' },
      },
      plugins: [tailwindcss(), stripQuickJsWasmFallback],
      worker: {
        plugins: () => [stripQuickJsWasmFallback],
      },
    };
  },
});
