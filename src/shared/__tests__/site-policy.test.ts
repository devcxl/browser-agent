import { describe, expect, it } from 'vitest';
import {
  evaluateSitePolicy,
  evaluateSitePolicyForTargets,
  getSitePolicyEntry,
  normalizeSitePolicy,
  setSitePolicyDecision,
} from '../site-policy';
import type { SitePolicy } from '../types/site-policy';
import type { SiteContext } from '../site';
import { SENSITIVE_HOSTS_VERSION } from '../sensitive-hosts';

function site(overrides: Partial<SiteContext> = {}): SiteContext {
  return {
    key: 'example.com',
    host: 'www.example.com',
    origin: 'https://www.example.com',
    scheme: 'https',
    ...overrides,
  };
}

function policy(sites: SitePolicy['sites'] = {}): SitePolicy {
  return { version: 1, sites };
}

describe('normalizeSitePolicy', () => {
  it('非法输入回退为空策略', () => {
    expect(normalizeSitePolicy(undefined)).toEqual({ version: 1, sites: {} });
    expect(normalizeSitePolicy(null)).toEqual({ version: 1, sites: {} });
    expect(normalizeSitePolicy('x')).toEqual({ version: 1, sites: {} });
    expect(normalizeSitePolicy({ sites: [] })).toEqual({ version: 1, sites: {} });
  });

  it('保留合法条目，缺省轴按 ask、时间戳按 0', () => {
    const result = normalizeSitePolicy({
      version: 99,
      sites: {
        'example.com': { read: 'allow', act: 'block', updatedAt: 123 },
        'localhost:3000': { read: 'nope' },
        'bad-entry': 'x',
      },
    });
    expect(result.version).toBe(1);
    expect(result.sites['example.com']).toEqual({
      read: 'allow',
      act: 'block',
      updatedAt: 123,
    });
    expect(result.sites['localhost:3000']).toEqual({
      read: 'ask',
      act: 'ask',
      updatedAt: 0,
    });
    expect(result.sites['bad-entry']).toBeUndefined();
  });

  it('丢弃危险键名，避免原型污染', () => {
    const result = normalizeSitePolicy({
      sites: JSON.parse('{"__proto__": {"read": "allow"}, "ok.com": {"read": "allow"}}'),
    });
    expect(result.sites['ok.com']).toEqual({ read: 'allow', act: 'ask', updatedAt: 0 });
    expect(Object.getPrototypeOf(result.sites)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).read).toBeUndefined();
  });

  it('条目数量有上限', () => {
    const sites: Record<string, unknown> = {};
    for (let i = 0; i < 600; i++) sites[`s${i}.com`] = { read: 'allow' };
    expect(Object.keys(normalizeSitePolicy({ sites }).sites)).toHaveLength(500);
  });
});

describe('setSitePolicyDecision', () => {
  it('只改指定轴并保留另一轴与既有策略', () => {
    const before = policy({
      'example.com': { read: 'allow', act: 'ask', updatedAt: 1 },
      'other.com': { read: 'block', act: 'block', updatedAt: 2 },
    });
    const next = setSitePolicyDecision(before, 'example.com', 'act', 'block', 42);

    expect(next.sites['example.com']).toEqual({ read: 'allow', act: 'block', updatedAt: 42 });
    expect(next.sites['other.com']).toEqual(before.sites['other.com']);
    // 不修改原对象
    expect(before.sites['example.com']!.act).toBe('ask');
  });

  it('新站点缺省轴为 ask', () => {
    const next = setSitePolicyDecision(policy(), 'new.com', 'read', 'allow', 7);
    expect(next.sites['new.com']).toEqual({ read: 'allow', act: 'ask', updatedAt: 7 });
  });

  it('拒绝无效键名，避免写入后被读取侧静默丢弃', () => {
    expect(() => setSitePolicyDecision(policy(), '__proto__', 'read', 'allow')).toThrow(
      '站点策略键无效',
    );
    expect(() => setSitePolicyDecision(policy(), '', 'read', 'allow')).toThrow('站点策略键无效');
    expect(() => setSitePolicyDecision(policy(), 'x'.repeat(513), 'read', 'allow')).toThrow(
      '站点策略键无效',
    );
  });

  it('超过条目上限时淘汰最久未更新的其他站点，而不是丢弃新决定', () => {
    const sites: SitePolicy['sites'] = {};
    for (let i = 0; i < 500; i++) {
      sites[`s${i}.com`] = { read: 'ask', act: 'ask', updatedAt: i };
    }
    const next = setSitePolicyDecision(policy(sites), 'new.com', 'read', 'allow', 1000);

    expect(Object.keys(next.sites)).toHaveLength(500);
    expect(next.sites['new.com']).toBeDefined();
    // updatedAt 最小的 s0.com 被淘汰
    expect(next.sites['s0.com']).toBeUndefined();
    expect(next.sites['s1.com']).toBeDefined();
  });

  it('淘汰时优先保留 block 记录，即使它更旧', () => {
    const sites: SitePolicy['sites'] = {};
    for (let i = 0; i < 500; i++) {
      sites[`s${i}.com`] = { read: 'ask', act: 'ask', updatedAt: i };
    }
    sites['s0.com'] = { read: 'block', act: 'block', updatedAt: 0 };
    const next = setSitePolicyDecision(policy(sites), 'new.com', 'read', 'allow', 1000);

    expect(Object.keys(next.sites)).toHaveLength(500);
    // s0.com 虽然最旧，但属于用户显式阻止，应保留；淘汰次旧的 s1.com
    expect(next.sites['s0.com']).toEqual({ read: 'block', act: 'block', updatedAt: 0 });
    expect(next.sites['s1.com']).toBeUndefined();
  });

  it('写入结果能通过读取归一化保持不变', () => {
    const next = setSitePolicyDecision(policy(), 'example.com', 'act', 'block', 9);
    expect(normalizeSitePolicy(next)).toEqual(next);
  });
});

describe('evaluateSitePolicy', () => {
  it('无站点上下文 fail closed 为 ask 且没有策略键', () => {
    expect(evaluateSitePolicy({ sideEffect: 'none' })).toMatchObject({
      key: null,
      axis: 'read',
      decision: 'ask',
      fromPolicy: false,
    });
  });

  it('未知 http(s) 站点默认 ask；未知非 http(s) 站点默认 block', () => {
    expect(evaluateSitePolicy({ site: site(), sideEffect: 'none' })).toMatchObject({
      key: 'example.com',
      host: 'www.example.com',
      decision: 'ask',
      fromPolicy: false,
    });
    expect(
      evaluateSitePolicy({
        site: site({ key: 'file:///tmp/a', scheme: 'file' }),
        sideEffect: 'none',
      }),
    ).toMatchObject({ decision: 'block', fromPolicy: false });
  });

  it('sideEffect=none 走 read 轴，其余走 act 轴', () => {
    const saved = policy({
      'example.com': { read: 'allow', act: 'block', updatedAt: 1 },
    });
    expect(evaluateSitePolicy({ policy: saved, site: site(), sideEffect: 'none' })).toMatchObject({
      axis: 'read',
      decision: 'allow',
      fromPolicy: true,
    });
    for (const sideEffect of ['navigation', 'write', 'destructive'] as const) {
      expect(evaluateSitePolicy({ policy: saved, site: site(), sideEffect })).toMatchObject({
        axis: 'act',
        decision: 'block',
        fromPolicy: true,
      });
    }
  });

  it('用户可把敏感站点之外的非 http(s) 策略改为 allow', () => {
    const saved = policy({
      'file:///tmp/a': { read: 'allow', act: 'ask', updatedAt: 1 },
    });
    expect(
      evaluateSitePolicy({
        policy: saved,
        site: site({ key: 'file:///tmp/a', scheme: 'file' }),
        sideEffect: 'none',
      }).decision,
    ).toBe('allow');
  });

  it('getSitePolicyEntry 对空键与缺失策略返回 undefined', () => {
    expect(getSitePolicyEntry(undefined, 'example.com')).toBeUndefined();
    expect(getSitePolicyEntry(policy(), null)).toBeUndefined();
    expect(getSitePolicyEntry(policy(), 'missing.com')).toBeUndefined();
  });

  describe('敏感 host 覆盖', () => {
    const allowAll = policy({
      'google.com': { read: 'allow', act: 'allow', updatedAt: 1 },
    });

    it('敏感站点的操作轴即使保存了 allow 也强制 ask，并带 sensitive 标记', () => {
      const verdict = evaluateSitePolicy({
        policy: allowAll,
        site: site({ key: 'google.com', host: 'mail.google.com' }),
        sideEffect: 'write',
      });
      expect(verdict).toMatchObject({
        key: 'google.com',
        axis: 'act',
        decision: 'ask',
        fromPolicy: true,
        sensitive: true,
        sensitiveHostsVersion: SENSITIVE_HOSTS_VERSION,
      });
    });

    it('敏感站点的读取轴至少 ask', () => {
      expect(
        evaluateSitePolicy({
          policy: allowAll,
          site: site({ key: 'google.com', host: 'mail.google.com' }),
          sideEffect: 'none',
        }),
      ).toMatchObject({ axis: 'read', decision: 'ask', sensitive: true });
    });

    it('多目标合并：block > ask > allow，且 allow 不覆盖 ask', () => {
      const a = site({ key: 'a.com', host: 'a.com' });
      const b = site({ key: 'b.com', host: 'b.com' });
      const c = site({ key: 'c.com', host: 'c.com' });
      const merged = evaluateSitePolicyForTargets({
        policy: policy({
          'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
          'b.com': { read: 'ask', act: 'ask', updatedAt: 1 },
        }),
        sites: [a, b, c],
        sideEffect: 'none',
      });

      expect(merged.decision).toBe('ask');
      expect(merged.key).toBe('b.com');
      expect(merged.axis).toBe('read');
      expect(merged.verdicts.map((verdict) => verdict.decision)).toEqual(['allow', 'ask', 'ask']);

      const blocked = evaluateSitePolicyForTargets({
        policy: policy({
          'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
          'b.com': { read: 'block', act: 'block', updatedAt: 1 },
        }),
        sites: [a, b],
        sideEffect: 'none',
      });
      expect(blocked).toMatchObject({ decision: 'block', key: 'b.com', sensitive: false });

      const allAllowed = evaluateSitePolicyForTargets({
        policy: policy({
          'a.com': { read: 'allow', act: 'allow', updatedAt: 1 },
          'b.com': { read: 'allow', act: 'allow', updatedAt: 1 },
        }),
        sites: [a, b],
        sideEffect: 'write',
      });
      expect(allAllowed).toMatchObject({
        decision: 'allow',
        key: null,
        fromPolicy: true,
        axis: 'act',
      });
    });

    it('多目标空列表或含无法解析目标时 fail closed 为 ask', () => {
      expect(evaluateSitePolicyForTargets({ sites: [], sideEffect: 'none' })).toMatchObject({
        decision: 'ask',
        key: null,
        hasUnresolved: true,
      });

      const unresolved = evaluateSitePolicyForTargets({
        policy: policy({ 'a.com': { read: 'allow', act: 'allow', updatedAt: 1 } }),
        sites: [site({ key: 'a.com', host: 'a.com' }), undefined],
        sideEffect: 'none',
      });
      expect(unresolved.decision).toBe('ask');
      expect(unresolved.hasUnresolved).toBe(true);
      expect(unresolved.verdicts[1]).toMatchObject({ key: null, decision: 'ask' });
    });

    it('用户保存的 block 不被敏感覆盖放宽', () => {
      const blocked = policy({
        'google.com': { read: 'block', act: 'block', updatedAt: 1 },
      });
      expect(
        evaluateSitePolicy({
          policy: blocked,
          site: site({ key: 'google.com', host: 'mail.google.com' }),
          sideEffect: 'write',
        }),
      ).toMatchObject({ decision: 'block', sensitive: true });
    });

    it('同一 eTLD+1 的普通子域不继承敏感标记', () => {
      expect(
        evaluateSitePolicy({
          policy: allowAll,
          site: site({ key: 'google.com', host: 'drive.google.com' }),
          sideEffect: 'write',
        }),
      ).toMatchObject({ decision: 'allow', fromPolicy: true });
    });

    it('未保存策略的敏感站点默认 ask', () => {
      expect(
        evaluateSitePolicy({
          site: site({ key: 'chase.com', host: 'secure.chase.com' }),
          sideEffect: 'write',
        }),
      ).toMatchObject({ decision: 'ask', fromPolicy: false, sensitive: true });
    });
  });
});
