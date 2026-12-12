import { describe, expect, it } from 'vitest';
import {
  evaluateSitePolicy,
  getSitePolicyEntry,
  normalizeSitePolicy,
  setSitePolicyDecision,
} from '../site-policy';
import type { SitePolicy } from '../types/site-policy';
import type { SiteContext } from '../site';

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
});
