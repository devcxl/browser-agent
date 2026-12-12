/**
 * 内置敏感站点清单（版本 1）。
 *
 * 来源：各服务官方登录 / 管理入口的人工整理；随扩展版本更新，不从远程拉取。
 * 用途：只用于**收紧**站点策略——命中站点的读/操作两轴都至少询问，且不允许「始终允许」。
 * 约束：不收录宽泛的注册域（google.com / microsoft.com / amazon.com / apple.com 等）；
 * 需要精确到具体子域时使用完整 host（如 mail.google.com、admin.google.com）。
 */
export const SENSITIVE_HOSTS_VERSION = 1;

export const SENSITIVE_HOST_CATEGORIES = [
  'banking',
  'payment',
  'password-manager',
  'email',
  'health',
  'admin',
] as const;

export type SensitiveHostCategory = (typeof SENSITIVE_HOST_CATEGORIES)[number];

export interface SensitiveHostRule {
  /** 精确 host 或后缀匹配基准（小写、不含协议、不含前导点） */
  host: string;
  category: SensitiveHostCategory;
}

export const SENSITIVE_HOSTS: readonly SensitiveHostRule[] = [
  // ── 银行 / 网银 ─────────────────────────────────────
  // 来源：各行官方网银与个人账户入口；不收录金融资讯或营销站。
  { host: 'chase.com', category: 'banking' },
  { host: 'bankofamerica.com', category: 'banking' },
  { host: 'wellsfargo.com', category: 'banking' },
  { host: 'citibank.com', category: 'banking' },
  { host: 'usbank.com', category: 'banking' },
  { host: 'pnc.com', category: 'banking' },
  { host: 'hsbc.com', category: 'banking' },
  { host: 'barclays.co.uk', category: 'banking' },
  { host: 'lloydsbank.com', category: 'banking' },
  { host: 'natwest.com', category: 'banking' },
  { host: 'santander.com', category: 'banking' },
  { host: 'icbc.com.cn', category: 'banking' },
  { host: 'ccb.com', category: 'banking' },
  { host: 'abchina.com', category: 'banking' },
  { host: 'boc.cn', category: 'banking' },
  { host: 'cmbchina.com', category: 'banking' },
  { host: 'bankcomm.com', category: 'banking' },
  { host: 'spdb.com.cn', category: 'banking' },
  { host: 'cib.com.cn', category: 'banking' },
  { host: 'cmbc.com.cn', category: 'banking' },
  { host: 'dbs.com', category: 'banking' },
  { host: 'ocbc.com', category: 'banking' },

  // ── 支付 / 收付款 ───────────────────────────────────
  // 来源：官方支付账户、商户后台与个人钱包入口。
  { host: 'paypal.com', category: 'payment' },
  { host: 'paypal.me', category: 'payment' },
  { host: 'stripe.com', category: 'payment' },
  { host: 'squareup.com', category: 'payment' },
  { host: 'wise.com', category: 'payment' },
  { host: 'revolut.com', category: 'payment' },
  { host: 'alipay.com', category: 'payment' },
  { host: 'pay.weixin.qq.com', category: 'payment' },
  { host: 'klarna.com', category: 'payment' },
  { host: 'affirm.com', category: 'payment' },
  { host: 'adyen.com', category: 'payment' },
  { host: 'checkout.com', category: 'payment' },

  // ── 密码管理器 ──────────────────────────────────────
  // 来源：各产品官方 Web 保险库入口。
  { host: '1password.com', category: 'password-manager' },
  { host: 'bitwarden.com', category: 'password-manager' },
  { host: 'lastpass.com', category: 'password-manager' },
  { host: 'dashlane.com', category: 'password-manager' },
  { host: 'nordpass.com', category: 'password-manager' },
  { host: 'keepersecurity.com', category: 'password-manager' },

  // ── 邮箱 ────────────────────────────────────────────
  // 来源：官方 Web 邮箱入口。gmail.com 本身就是邮箱服务，不属于宽泛注册域。
  { host: 'mail.google.com', category: 'email' },
  { host: 'gmail.com', category: 'email' },
  { host: 'outlook.live.com', category: 'email' },
  { host: 'outlook.office.com', category: 'email' },
  { host: 'mail.yahoo.com', category: 'email' },
  { host: 'mail.qq.com', category: 'email' },
  { host: 'mail.163.com', category: 'email' },
  { host: 'mail.126.com', category: 'email' },
  { host: 'protonmail.com', category: 'email' },
  { host: 'mail.proton.me', category: 'email' },
  { host: 'fastmail.com', category: 'email' },
  { host: 'mail.zoho.com', category: 'email' },

  // ── 健康 / 医疗 ─────────────────────────────────────
  // 来源：患者门户（Epic MyChart 子域）、健康保险与线上问诊入口。
  { host: 'mychart.com', category: 'health' },
  { host: 'kaiserpermanente.org', category: 'health' },
  { host: 'onemedical.com', category: 'health' },
  { host: 'uhc.com', category: 'health' },
  { host: 'aetna.com', category: 'health' },
  { host: 'cigna.com', category: 'health' },
  { host: 'anthem.com', category: 'health' },

  // ── 企业 / 云管理后台 ───────────────────────────────
  // 来源：官方控制台与组织管理入口；不含代码托管等通用开发站点。
  { host: 'admin.google.com', category: 'admin' },
  { host: 'console.cloud.google.com', category: 'admin' },
  { host: 'admin.microsoft.com', category: 'admin' },
  { host: 'portal.azure.com', category: 'admin' },
  { host: 'console.aws.amazon.com', category: 'admin' },
  { host: 'console.cloud.tencent.com', category: 'admin' },
  { host: 'console.aliyun.com', category: 'admin' },
  { host: 'admin.atlassian.com', category: 'admin' },
];

/** 命中敏感规则时返回规则；支持精确 host 与子域匹配。 */
export function matchSensitiveHost(host: string | undefined): SensitiveHostRule | undefined {
  if (typeof host !== 'string') return undefined;
  // URL.hostname 会保留 FQDN 尾点（mail.google.com.），归一化时去掉以保持一致匹配。
  const normalized = host.trim().toLowerCase().replace(/\.+$/, '');
  if (!normalized) return undefined;
  return SENSITIVE_HOSTS.find(
    (rule) => normalized === rule.host || normalized.endsWith(`.${rule.host}`),
  );
}
