const OPTIONAL_PERMISSION_MAP: Record<string, string[]> = {
  management: ['management'],
  debugger: ['debugger'],
  clipboard: ['clipboardRead', 'clipboardWrite'],
};

export function getRequiredPermissions(category: string): string[] {
  return OPTIONAL_PERMISSION_MAP[category] ?? [];
}

export async function checkPermissions(perms: string[]): Promise<boolean> {
  if (!perms.length) return true;
  try {
    // Firefox 的 chrome.* 是回调式 API；browser.* 才是 Promise 语义。
    return await browser.permissions.contains({
      permissions: perms as chrome.runtime.ManifestPermission[],
    });
  } catch {
    return true;
  }
}

export async function requestPermissions(perms: string[]): Promise<boolean> {
  if (!perms.length) return true;
  try {
    return await browser.permissions.request({
      permissions: perms as chrome.runtime.ManifestPermission[],
    });
  } catch {
    return false;
  }
}

/** 读取当前已授予的权限（含必需与可选），供 Guardrail 判断工具是否可执行。 */
export async function getGrantedPermissions(): Promise<string[]> {
  try {
    const all = await browser.permissions.getAll();
    return [...(all.permissions ?? []), ...(all.origins ?? [])];
  } catch {
    return [];
  }
}
