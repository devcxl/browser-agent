/**
 * `scripts/verify-manifest.sh` 的回归测试。
 *
 * 脚本是发布门槛的一部分：在任何缺失/不符时必须以非零退出，
 * 且 dist 下的无关目录不能影响预期平台的校验结果。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// vitest 的 root 是仓库根目录；jsdom 环境下 import.meta.url 不是 file: URL。
const REPO_ROOT = process.cwd();
const SCRIPT = path.join(REPO_ROOT, 'scripts/verify-manifest.sh');

const CHROME_MANIFEST = {
  manifest_version: 3,
  permissions: ['tabs', 'tabGroups', 'windows'],
  side_panel: { default_path: 'sidepanel.html' },
  host_permissions: ['<all_urls>'],
};

const FIREFOX_MANIFEST = {
  manifest_version: 3,
  permissions: ['tabs', 'tabGroups'],
  browser_specific_settings: {
    gecko: {
      id: 'browser-agent@devcxl.cn',
      strict_min_version: '140.0',
      data_collection_permissions: { required: ['none'] },
    },
  },
};

function runScript(distDir: string): { status: number | null; output: string } {
  const result = spawnSync('bash', [SCRIPT, distDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('verify-manifest.sh', () => {
  let distDir: string;

  beforeEach(() => {
    distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-manifest-'));
  });

  afterEach(() => {
    fs.rmSync(distDir, { recursive: true, force: true });
  });

  function writeManifest(platform: string, manifest: unknown): void {
    const dir = path.join(distDir, platform);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  }

  it('接受合法的双平台 manifest，并忽略无关目录', () => {
    writeManifest('chrome-mv3', CHROME_MANIFEST);
    writeManifest('firefox-mv3', FIREFOX_MANIFEST);
    // 无关的临时构建目录即使完全无效也不应影响预期平台
    writeManifest('firefox-140-test-abc', { manifest_version: 2 });
    fs.writeFileSync(path.join(distDir, 'unrelated.txt'), 'not a manifest');

    const { status, output } = runScript(distDir);

    expect(status, output).toBe(0);
    expect(output).toContain('All manifests verified.');
  });

  it('缺少预期平台时非零退出', () => {
    writeManifest('chrome-mv3', CHROME_MANIFEST);

    const { status, output } = runScript(distDir);

    expect(status, output).not.toBe(0);
    expect(output).toContain('firefox-mv3');
    expect(output).toContain('manifest.json missing');
  });

  it('Firefox 缺少 tabGroups 时非零退出', () => {
    writeManifest('chrome-mv3', CHROME_MANIFEST);
    writeManifest('firefox-mv3', {
      ...FIREFOX_MANIFEST,
      permissions: ['tabs'],
    });

    const { status, output } = runScript(distDir);

    expect(status, output).not.toBe(0);
    expect(output).toContain('tabGroups present');
  });

  it('Firefox 出现 windows 权限时非零退出', () => {
    writeManifest('chrome-mv3', CHROME_MANIFEST);
    writeManifest('firefox-mv3', {
      ...FIREFOX_MANIFEST,
      permissions: ['tabs', 'tabGroups', 'windows'],
    });

    const { status, output } = runScript(distDir);

    expect(status, output).not.toBe(0);
    expect(output).toContain('windows permission must NOT be present');
  });

  it('Firefox 最低版本低于 140 时非零退出', () => {
    writeManifest('chrome-mv3', CHROME_MANIFEST);
    writeManifest('firefox-mv3', {
      ...FIREFOX_MANIFEST,
      browser_specific_settings: {
        gecko: {
          ...FIREFOX_MANIFEST.browser_specific_settings.gecko,
          strict_min_version: '128.0',
        },
      },
    });

    const { status, output } = runScript(distDir);

    expect(status, output).not.toBe(0);
    expect(output).toContain('expected >= 140');
  });

  it('Chrome 不是 MV3 时非零退出', () => {
    writeManifest('chrome-mv3', { ...CHROME_MANIFEST, manifest_version: 2 });
    writeManifest('firefox-mv3', FIREFOX_MANIFEST);

    const { status, output } = runScript(distDir);

    expect(status, output).not.toBe(0);
    expect(output).toContain('manifest_version is 3');
  });

  it('manifest 不是合法 JSON 时非零退出', () => {
    writeManifest('firefox-mv3', FIREFOX_MANIFEST);
    const dir = path.join(distDir, 'chrome-mv3');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ invalid json');

    const { status, output } = runScript(distDir);

    expect(status, output).not.toBe(0);
    expect(output).toContain('not valid JSON');
  });
});
