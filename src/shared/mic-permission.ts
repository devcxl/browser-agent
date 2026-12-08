/** 完整的扩展页面路径：用于在扩展 origin 下申请麦克风权限。 */
export const MIC_PERMISSION_PAGE = 'mic-permission.html';

/**
 * 打开麦克风权限引导页。
 *
 * sidepanel / 浮窗 iframe 受权限策略与 UX 限制，无法稳定弹出麦克风授权；
 * 统一由完整扩展页面发起 getUserMedia，再把结果展示给用户。
 */
export async function openMicPermissionPage(): Promise<number | undefined> {
  const tab = await browser.tabs.create({
    url: browser.runtime.getURL(MIC_PERMISSION_PAGE),
  });
  return tab.id;
}
