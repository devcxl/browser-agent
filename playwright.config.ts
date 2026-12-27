import { defineConfig } from '@playwright/test';

const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: './e2e',
  outputDir: 'test-results',
  timeout: 60000,
  // 本地失败立刻暴露；CI 允许一次重试吸收偶发环境抖动，并记录失败现场。
  retries: isCI ? 1 : 0,
  forbidOnly: isCI,
  // CI 输出 GitHub 注解、HTML 报告与 JUnit 结果，便于门禁与产物排查。
  reporter: isCI
    ? [
        ['github'],
        ['html', { open: 'never', outputFolder: 'playwright-report' }],
        ['junit', { outputFile: 'test-results/junit.xml' }],
      ]
    : 'list',
  // 扩展 e2e 共享持久化 context 与 chrome.storage，并行 worker 会互相干扰
  // （如 skill 用例 seed 的 provider 影响浮动控件页面的渲染分支），故串行执行。
  fullyParallel: false,
  workers: 1,
  use: {
    // 新 headless 模式支持加载扩展；headless shell 无法加载。
    // 因此依赖扩展的 e2e 必须使用 channel: 'chromium'（见下方 project）。
    headless: true,
    viewport: { width: 1280, height: 720 },
    // 失败时保留 trace 与截图，供 CI artifact 下载定位问题。
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chrome',
      use: {
        browserName: 'chromium',
        // 扩展加载需要完整 Chromium，headless shell 不支持 --load-extension
        channel: 'chromium',
      },
    },
  ],
});
