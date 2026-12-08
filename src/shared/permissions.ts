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
    const request: chrome.permissions.Permissions = {
      permissions: perms as chrome.runtime.ManifestPermission[],
    };
    return await chrome.permissions.contains(request);
  } catch {
    return true;
  }
}

export async function requestPermissions(perms: string[]): Promise<boolean> {
  if (!perms.length) return true;
  try {
    const request: chrome.permissions.Permissions = {
      permissions: perms as chrome.runtime.ManifestPermission[],
    };
    return await chrome.permissions.request(request);
  } catch {
    return false;
  }
}

/** 读取当前已授予的权限（含必需与可选），供 Guardrail 判断工具是否可执行。 */
export async function getGrantedPermissions(): Promise<string[]> {
  try {
    const all = await chrome.permissions.getAll();
    return [...(all.permissions ?? []), ...(all.origins ?? [])];
  } catch {
    return [];
  }
}
