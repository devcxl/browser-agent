import { describe, it, expect } from 'vitest';
import {
  computeResultSensitivity,
  evaluateDataEgress,
  filterCriticalFields,
  isLocalEndpoint,
  maxSensitivity,
  normalizeRiskLevel,
  normalizeSensitivity,
  requiresUserConfirmation,
} from '../policy';
import type { SensitivityLevel, ToolResult } from '../types/tool';

const PROVIDER_ID = 'p1';
const GRANTED = { [PROVIDER_ID]: { grantedAt: 1 } };

describe('normalizeRiskLevel', () => {
  it('保留合法等级', () => {
    expect(normalizeRiskLevel('low')).toBe('low');
    expect(normalizeRiskLevel('medium')).toBe('medium');
    expect(normalizeRiskLevel('high')).toBe('high');
    expect(normalizeRiskLevel('critical')).toBe('critical');
  });

  it('未知值按 critical 处理', () => {
    expect(normalizeRiskLevel('unknown')).toBe('critical');
    expect(normalizeRiskLevel(undefined)).toBe('critical');
    expect(normalizeRiskLevel(null)).toBe('critical');
  });
});

describe('normalizeSensitivity', () => {
  it('保留合法等级', () => {
    expect(normalizeSensitivity('low')).toBe('low');
    expect(normalizeSensitivity('sensitive')).toBe('sensitive');
    expect(normalizeSensitivity('critical')).toBe('critical');
  });

  it('未知值按 critical 处理', () => {
    expect(normalizeSensitivity('weird')).toBe('critical');
    expect(normalizeSensitivity(undefined)).toBe('critical');
  });
});

describe('maxSensitivity', () => {
  it('取较高敏感级', () => {
    expect(maxSensitivity('low', 'sensitive')).toBe('sensitive');
    expect(maxSensitivity('sensitive', 'critical')).toBe('critical');
    expect(maxSensitivity('critical', 'low')).toBe('critical');
    expect(maxSensitivity('low', 'low')).toBe('low');
  });
});

describe('computeResultSensitivity', () => {
  it('工具级与字段级取最高', () => {
    expect(computeResultSensitivity('low', {})).toBe('low');
    expect(computeResultSensitivity('low', { sensitivityMap: { text: 'sensitive' } })).toBe(
      'sensitive',
    );
    expect(computeResultSensitivity('sensitive', { sensitivityMap: { secret: 'critical' } })).toBe(
      'critical',
    );
  });

  it('未知工具级按 critical 处理', () => {
    expect(computeResultSensitivity('weird', {})).toBe('critical');
    expect(computeResultSensitivity(undefined, {})).toBe('critical');
  });

  it('未知字段级按 critical 处理', () => {
    expect(
      computeResultSensitivity('low', {
        sensitivityMap: { secret: 'weird' as unknown as SensitivityLevel },
      }),
    ).toBe('critical');
  });
});

describe('requiresUserConfirmation', () => {
  it('high/critical 需要确认', () => {
    expect(requiresUserConfirmation('high')).toBe(true);
    expect(requiresUserConfirmation('critical')).toBe(true);
  });

  it('low/medium 不需要确认', () => {
    expect(requiresUserConfirmation('low')).toBe(false);
    expect(requiresUserConfirmation('medium')).toBe(false);
  });
});

describe('evaluateDataEgress', () => {
  const connection = { providerId: PROVIDER_ID, isLocal: false };

  it('low 远程直接允许', () => {
    expect(evaluateDataEgress({ sensitivity: 'low', connection, grants: {} })).toMatchObject({
      allowed: true,
      requiresGrant: false,
    });
  });

  it('sensitive 远程无授权 → 需要授权', () => {
    expect(evaluateDataEgress({ sensitivity: 'sensitive', connection, grants: {} })).toMatchObject({
      allowed: false,
      requiresGrant: true,
    });
  });

  it('sensitive 远程有本 Provider 授权 → 允许', () => {
    expect(
      evaluateDataEgress({ sensitivity: 'sensitive', connection, grants: GRANTED }),
    ).toMatchObject({ allowed: true, requiresGrant: false });
  });

  it('sensitive 远程只有其他 Provider 授权 → 拒绝', () => {
    expect(
      evaluateDataEgress({
        sensitivity: 'sensitive',
        connection,
        grants: { 'another-provider': { grantedAt: 1 } },
      }),
    ).toMatchObject({ allowed: false, requiresGrant: true });
  });

  it('critical 远程即使有授权也拒绝', () => {
    expect(
      evaluateDataEgress({ sensitivity: 'critical', connection, grants: GRANTED }),
    ).toMatchObject({ allowed: false, requiresGrant: false });
  });

  it('本地连接允许 sensitive/critical', () => {
    const local = { providerId: PROVIDER_ID, isLocal: true };
    expect(
      evaluateDataEgress({ sensitivity: 'sensitive', connection: local, grants: {} }),
    ).toMatchObject({ allowed: true });
    expect(
      evaluateDataEgress({ sensitivity: 'critical', connection: local, grants: {} }),
    ).toMatchObject({ allowed: true });
  });

  it('未知敏感级按 critical 处理', () => {
    expect(
      evaluateDataEgress({
        sensitivity: 'weird',
        connection,
        grants: GRANTED,
      }),
    ).toMatchObject({ allowed: false, requiresGrant: false });
  });
});

describe('filterCriticalFields', () => {
  it('没有 sensitivityMap 时原样返回', () => {
    const result: ToolResult = { success: true, data: { text: 'hello' } };
    expect(filterCriticalFields(result)).toEqual(result);
  });

  it('只替换 critical 字段，保留 low/sensitive 与未列出的字段', () => {
    const result: ToolResult = {
      success: true,
      data: { url: 'https://example.com', title: 'hello', secret: 'abc123', extra: 'x' },
      sensitivityMap: { url: 'low', title: 'sensitive', secret: 'critical' },
    };

    const filtered = filterCriticalFields(result);
    const data = filtered.data as Record<string, unknown>;
    expect(data.url).toBe('https://example.com');
    expect(data.title).toBe('hello');
    expect(data.secret).toBe('[critical data filtered]');
    expect(data.extra).toBe('x');
  });

  it('未知字段级敏感值按 critical 处理', () => {
    const result: ToolResult = {
      success: true,
      data: { secret: 'abc123' },
      sensitivityMap: { secret: 'weird' as unknown as SensitivityLevel },
    };

    const filtered = filterCriticalFields(result);
    expect((filtered.data as Record<string, unknown>).secret).toBe('[critical data filtered]');
  });

  it('失败结果与无 data 结果原样返回', () => {
    const failed: ToolResult = { success: false, error: 'x' };
    expect(filterCriticalFields(failed)).toEqual(failed);
    const empty: ToolResult = { success: true };
    expect(filterCriticalFields(empty)).toEqual(empty);
  });
});

describe('isLocalEndpoint', () => {
  it.each([
    ['http://localhost:11434/v1'],
    ['http://foo.localhost'],
    ['http://127.0.0.1:8080/v1'],
    ['http://127.1.2.3'],
    ['http://10.0.0.2'],
    ['http://192.168.1.10'],
    ['http://172.16.0.1'],
    ['http://172.31.255.1'],
    ['http://169.254.1.1'],
    ['http://[::1]:11434/v1'],
    ['http://[fe80::1]'],
    ['http://[fd00::1]'],
  ])('识别本地/私网端点 %s', (endpoint) => {
    expect(isLocalEndpoint(endpoint)).toBe(true);
  });

  it.each([
    ['https://api.openai.com/v1'],
    ['https://api.test.com/v1'],
    ['http://172.32.0.1'],
    ['http://8.8.8.8'],
    ['not-a-url'],
    [''],
    [undefined],
  ])('识别远程或无效端点 %s', (endpoint) => {
    expect(isLocalEndpoint(endpoint)).toBe(false);
  });
});
