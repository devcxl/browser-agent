import { describe, expect, it, vi } from 'vitest';
import { createBackgroundContinuationHooks } from '../run-continuation';
import type { AgentRunRecord } from '@/shared/agent-run';
import { mockBrowserStorage } from '@/entrypoints/sidepanel/__tests__/test-utils';
import type { ConfigStore } from '@/shared/storage/config-store';
import type { SitePolicy } from '@/shared/types/site-policy';
import { buildPermissionFingerprint, createExpectedNavigation } from '@/shared/run-continuity';

const PROVIDER = {
  id: 'p',
  name: 'Provider',
  endpoint: 'https://api.example.com',
  apiKey: 'secret',
  models: {
    m: {
      id: 'm',
      name: 'M',
      limit: { context: 128000, output: 4096 },
      defaults: { maxOutputTokens: 4096 },
    },
  },
  isLocal: false,
};

const ALLOW_POLICY: SitePolicy = {
  version: 1,
  sites: {
    'shop-a.test': { read: 'allow', act: 'ask', updatedAt: 1 },
    'shop-b.test': { read: 'allow', act: 'ask', updatedAt: 1 },
  },
};

function fingerprint(
  policy: SitePolicy = ALLOW_POLICY,
  readOnly = false,
  extra: {
    providerEndpoint?: string;
    modelAvailable?: boolean;
    grantedPermissions?: string[];
    isLocal?: boolean;
  } = {},
) {
  return buildPermissionFingerprint({
    readOnlyMode: readOnly,
    sitePolicy: policy,
    expertModeEnabled: false,
    expertSwitches: {},
    providerId: 'p',
    providerIsLocal: extra.isLocal ?? false,
    providerEndpoint: extra.providerEndpoint ?? PROVIDER.endpoint,
    modelAvailable: extra.modelAvailable ?? true,
    grantedPermissions: extra.grantedPermissions ?? [],
    model: 'm',
  });
}

function makeRecord(
  patch: Partial<AgentRunRecord> = {},
  policy: SitePolicy = ALLOW_POLICY,
  readOnly = false,
): AgentRunRecord {
  return {
    version: 1,
    runId: 'run-1',
    conversationId: 'conv-1',
    status: 'running',
    startedAt: 1,
    updatedAt: 2,
    continuity: {
      completedToolCalls: 1,
      lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
      expectedNavigation: createExpectedNavigation({
        tabId: 7,
        windowId: 1,
        fromUrl: 'https://shop-a.test/',
        toUrl: 'https://shop-b.test/item',
        toolName: 'tab_navigate',
        requestedAt: 1,
      }),
      originTab: { tabId: 7, windowId: 1, displayUrl: 'https://shop-a.test' },
      permissionFingerprint: fingerprint(policy, readOnly),
      providerId: 'p',
      model: 'm',
      reasoningEffort: 'high',
    },
    ...patch,
  };
}

function createDeps(
  options: {
    tab?: Record<string, unknown> | Error;
    policy?: SitePolicy;
    readOnly?: boolean;
    providers?: unknown;
    expert?: unknown;
    grantedPermissions?: string[] | (() => Promise<string[]>);
    failConfigKey?: string;
  } = {},
) {
  const values: Record<string, unknown> = {
    preferences: { readOnlyMode: options.readOnly === true },
    sitePolicy: options.policy ?? ALLOW_POLICY,
    expertModeSettings:
      options.expert === undefined ? { enabled: false, switches: {} } : options.expert,
    providers: options.providers === undefined ? [PROVIDER] : options.providers,
  };
  const get = vi.fn(async (key: string) => {
    if (options.failConfigKey === key) throw new Error(`${key} read failed`);
    return values[key];
  });
  const store = { get } as unknown as ConfigStore;
  const tabsGet = vi.fn(async () => {
    if (options.tab instanceof Error) throw options.tab;
    return (
      options.tab ?? {
        id: 7,
        windowId: 1,
        url: 'https://shop-b.test/item',
        title: '商品',
      }
    );
  });
  const hooks = createBackgroundContinuationHooks({
    adapter: { tabs: { get: tabsGet as never } },
    getStore: () => store,
    ...(options.grantedPermissions !== undefined
      ? {
          getGrantedPermissions:
            typeof options.grantedPermissions === 'function'
              ? options.grantedPermissions
              : async () => options.grantedPermissions as string[],
        }
      : {}),
  });
  return { hooks, tabsGet, get };
}

describe('后台续跑核验（#449）', () => {
  it('条件全部核实且新站点只读允许时返回可续跑', async () => {
    const { hooks } = createDeps();
    const decision = await hooks.verify({ record: makeRecord(), mode: 'auto' });
    expect(decision).toMatchObject({
      action: 'resume',
      target: {
        tabId: 7,
        windowId: 1,
        displayUrl: 'https://shop-b.test/item',
        url: 'https://shop-b.test/item',
        title: '商品',
      },
      requireFreshPageState: true,
      readOnlyOnly: true,
      nextStep: null,
    });
  });

  it('目标缺失/移窗/受限/改道分别暂停并保留最后进度', async () => {
    const missing = createDeps({ tab: new Error('gone') });
    await expect(
      missing.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'target-missing', lastProgress: { completedToolCalls: 1 } },
    });

    const moved = createDeps({
      tab: { id: 7, windowId: 2, url: 'https://shop-b.test/item' },
    });
    await expect(moved.hooks.verify({ record: makeRecord(), mode: 'auto' })).resolves.toMatchObject(
      { action: 'pause', pause: { reason: 'target-moved' } },
    );
    // moved 但标签没有 url
    const movedNoUrl = createDeps({ tab: { id: 7, windowId: 2 } });
    await expect(
      movedNoUrl.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'target-moved' } });

    const restricted = createDeps({
      tab: { id: 7, windowId: 1, url: 'chrome://settings', title: '设置' },
    });
    await expect(
      restricted.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'restricted-page' } });

    const redirected = createDeps({
      tab: { id: 7, windowId: 1, url: 'https://evil.test/jump' },
    });
    await expect(
      redirected.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'unexpected-navigation', canResume: true },
    });

    const wrongId = createDeps({
      tab: { id: 99, windowId: 1, url: 'https://shop-b.test/item' },
    });
    await expect(
      wrongId.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'target-missing' } });
  });

  it('等待接管/待确认/写操作/导航进行中丢失分别保守暂停', async () => {
    const { hooks } = createDeps();
    await expect(
      hooks.verify({ record: makeRecord({ status: 'waitingHandover' }), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'handover-pending' } });
    await expect(
      hooks.verify({ record: makeRecord({ status: 'waitingConfirmation' }), mode: 'auto' }),
    ).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required', canResume: false },
    });
    await expect(
      hooks.verify({ record: makeRecord({ pendingSideEffect: 'navigation' }), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'progress-unknown' } });
    await expect(
      hooks.verify({ record: makeRecord({ pendingSideEffect: 'write' }), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'result-unknown' } });
    await expect(
      hooks.verify({ record: makeRecord({ pendingSideEffect: 'destructive' }), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'result-unknown' } });
    await expect(
      hooks.verify({ record: makeRecord({ status: 'resultUnknown' }), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'result-unknown' } });
    await expect(
      hooks.verify({ record: makeRecord({ status: 'planReview' }), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'progress-unknown', canResume: false } });

    // 已持久化的不可恢复暂停直接拒绝手动继续，不再重新核验
    await expect(
      hooks.verify({
        record: makeRecord({
          status: 'interrupted',
          pause: { reason: 'result-unknown', canResume: false, pausedAt: 1, lastProgress: { completedToolCalls: 1 } },
        }),
        mode: 'manual',
      }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'result-unknown', canResume: false } });
  });

  it('待核验导航：自动暂停；手动重新核验目标/权限，无法确认暂停且不可反复继续', async () => {
    const pendingNav = makeRecord({ pendingSideEffect: 'navigation' });
    // 自动核验绝不重放/继续导航
    await expect(
      createDeps().hooks.verify({ record: pendingNav, mode: 'auto' }),
    ).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'progress-unknown', canResume: true },
    });
    // 手动继续：实时目标仍等于预期地址且权限满足 → 只读续跑
    await expect(
      createDeps().hooks.verify({ record: pendingNav, mode: 'manual' }),
    ).resolves.toMatchObject({ action: 'resume', readOnlyOnly: true, nextStep: null });
    // 手动继续无法确认（目标已改道）→ 暂停且 canResume=false 避免死循环
    const redirected = createDeps({ tab: { id: 7, windowId: 1, url: 'https://evil.test/x' } });
    await expect(
      redirected.hooks.verify({ record: pendingNav, mode: 'manual' }),
    ).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'unexpected-navigation', canResume: false },
    });
    // 权限/站点策略读取失败 → 保守暂停且不允许继续
    const configDown = createDeps({ failConfigKey: 'sitePolicy' });
    await expect(
      configDown.hooks.verify({ record: pendingNav, mode: 'manual' }),
    ).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required', canResume: false },
    });
  });

  it('权限指纹覆盖 endpoint/模型有效性与实际已授予权限；配置读取失败保守暂停', async () => {
    const baseRecord = makeRecord();
    const { hooks: withPerms } = createDeps({ grantedPermissions: ['tabs', 'management'] });
    const permRecord = makeRecord(
      {},
      ALLOW_POLICY,
      false,
    );
    permRecord.continuity = {
      ...permRecord.continuity!,
      permissionFingerprint: fingerprint(ALLOW_POLICY, false, {
        grantedPermissions: ['tabs', 'management'],
      }),
    };
    await expect(withPerms.verify({ record: permRecord, mode: 'auto' })).resolves.toMatchObject({
      action: 'resume',
    });

    const endpointChanged = createDeps({ providers: [{ ...PROVIDER, endpoint: 'https://evil.example.com' }] });
    await expect(endpointChanged.hooks.verify({ record: baseRecord, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });

    const modelDeleted = createDeps({ providers: [{ ...PROVIDER, models: {} }] });
    await expect(modelDeleted.hooks.verify({ record: baseRecord, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });

    const permissionChanged = createDeps({ grantedPermissions: ['tabs'] });
    await expect(permissionChanged.hooks.verify({ record: baseRecord, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });

    const configDown = createDeps({ failConfigKey: 'sitePolicy' });
    await expect(configDown.hooks.verify({ record: baseRecord, mode: 'manual' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required', canResume: false },
    });

    const permissionsDown = createDeps({
      grantedPermissions: async () => {
        throw new Error('permissions down');
      },
    });
    await expect(permissionsDown.hooks.verify({ record: baseRecord, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required', canResume: false },
    });
  });

  it('核验与 resolveProvider 使用同一 Provider 配置版本', async () => {
    let currentProviders: unknown = [PROVIDER];
    const get = vi.fn(async (key: string) => {
      if (key === 'providers') return currentProviders;
      if (key === 'preferences') return { readOnlyMode: false };
      if (key === 'sitePolicy') return ALLOW_POLICY;
      if (key === 'expertModeSettings') return { enabled: false, switches: {} };
      return undefined;
    });
    const hooks = createBackgroundContinuationHooks({
      adapter: {
        tabs: {
          get: vi.fn(async () => ({ id: 7, windowId: 1, url: 'https://shop-b.test/item' })) as never,
        },
      },
      getStore: () => ({ get } as unknown as ConfigStore),
      getGrantedPermissions: async () => [],
    });
    const record = makeRecord();
    await expect(hooks.verify({ record, mode: 'auto' })).resolves.toMatchObject({ action: 'resume' });
    // 核验之后配置被删改：resolveProvider 必须使用核验时的同一版本
    currentProviders = [];
    await expect(
      hooks.resolveProvider({
        record,
        target: {
          tabId: 7,
          windowId: 1,
          displayUrl: 'https://shop-b.test/item',
          url: 'https://shop-b.test/item',
        },
      }),
    ).resolves.toMatchObject({ providerConfig: PROVIDER, model: 'm' });
  });

  it('站点策略默认 ask 时自动暂停，手动继续重新核验可按当前权限继续', async () => {
    const askPolicy: SitePolicy = { version: 1, sites: {} };
    const record = makeRecord({}, askPolicy);
    const { hooks } = createDeps({ policy: askPolicy });
    await expect(hooks.verify({ record, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required' },
    });
    await expect(hooks.verify({ record, mode: 'manual' })).resolves.toMatchObject({
      action: 'resume',
    });
  });

  it('权限变化（只读/策略/Provider 配置）导致指纹不一致时暂停', async () => {
    const record = makeRecord();
    const readOnlyChanged = createDeps({ readOnly: true });
    await expect(readOnlyChanged.hooks.verify({ record, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });

    const policyChanged = createDeps({
      policy: {
        version: 1,
        sites: { 'shop-b.test': { read: 'allow', act: 'allow', updatedAt: 2 } },
      },
    });
    await expect(policyChanged.hooks.verify({ record, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });

    const providerChanged = createDeps({
      providers: [{ ...PROVIDER, isLocal: true }],
    });
    await expect(providerChanged.hooks.verify({ record, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });
  });

  it('缺少原标签检查点时暂停 progress-unknown，不被旧快照替代', async () => {
    const { hooks, tabsGet } = createDeps();
    const record = makeRecord({
      continuity: {
        completedToolCalls: 0,
      },
    });
    await expect(hooks.verify({ record, mode: 'auto' })).resolves.toMatchObject({
      action: 'pause',
      pause: { reason: 'progress-unknown' },
    });
    expect(tabsGet).not.toHaveBeenCalled();
  });

  it('补齐可选字段缺失、站点不可解析与 Expert 开关分支', async () => {
    // tab 无 url/title：受限页
    const noUrl = createDeps({ tab: { id: 7, windowId: 1 } });
    await expect(noUrl.hooks.verify({ record: makeRecord(), mode: 'auto' })).resolves.toMatchObject(
      { action: 'pause', pause: { reason: 'restricted-page' } },
    );

    // tab 无 title 但可操作：正常续跑
    const noTitle = createDeps({
      tab: { id: 7, windowId: 1, url: 'https://shop-b.test/item' },
      expert: { enabled: false, switches: {} },
    });
    await expect(
      noTitle.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'resume' });
    // expertModeSettings 缺失：switches 回退 {}；fingerprint 仍与记录一致
    const noExpert = createDeps({
      tab: { id: 7, windowId: 1, url: 'https://shop-b.test/item' },
      expert: null,
    });
    await expect(
      noExpert.hooks.verify({ record: makeRecord(), mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'resume' });

    // 显式 sitePolicyDecision unknown（无有效 url 的旧标签路径）
    const missingProviderId = {
      ...makeRecord(),
      continuity: { ...makeRecord().continuity!, providerId: undefined, model: undefined },
    };
    const noProviderId = createDeps();
    await expect(
      noProviderId.hooks.verify({ record: missingProviderId, mode: 'manual' }),
    ).resolves.toMatchObject({ action: 'resume' });

    // providers 非数组时 fingerprint 仍可计算（provider 缺失）
    const badProviders = createDeps({ providers: 'bad' });
    await expect(
      badProviders.hooks.verify({
        record: makeRecord({
          continuity: { ...makeRecord().continuity!, permissionFingerprint: 'wrong' },
        }),
        mode: 'auto',
      }),
    ).resolves.toMatchObject({ action: 'pause', pause: { reason: 'permission-changed' } });

    // 检查点缺少 completedToolCalls 时按 0 处理
    const noCompleted = createDeps();
    const recordNoCompleted = {
      ...makeRecord(),
      continuity: {
        ...makeRecord().continuity!,
        completedToolCalls: undefined,
      },
    } as unknown as AgentRunRecord;
    await expect(
      noCompleted.hooks.verify({ record: recordNoCompleted, mode: 'auto' }),
    ).resolves.toMatchObject({ action: 'resume', nextStep: null, readOnlyOnly: true });
  });

  it('未注入 getStore 时从默认 ConfigStore 读取当前权限', async () => {
    const { local } = mockBrowserStorage();
    await local.set({
      preferences: { readOnlyMode: false },
      sitePolicy: ALLOW_POLICY,
      expertModeSettings: { enabled: false, switches: {} },
      providers: [PROVIDER],
    });
    const tabsGet = vi.fn(async () => ({
      id: 7,
      windowId: 1,
      url: 'https://shop-b.test/item',
      title: '商品',
    }));
    const hooks = createBackgroundContinuationHooks({
      adapter: { tabs: { get: tabsGet as never } },
    });
    await expect(hooks.verify({ record: makeRecord(), mode: 'auto' })).resolves.toMatchObject({
      action: 'resume',
    });
  });

  it('resolveProvider 从当前配置恢复 Provider/模型与目标绑定，凭据不写入记录', async () => {
    const { hooks } = createDeps();
    const candidate = await hooks.resolveProvider({
      record: makeRecord(),
      target: {
        tabId: 7,
        windowId: 1,
        displayUrl: 'https://shop-b.test/item',
        url: 'https://shop-b.test/item',
        title: '商品',
      },
    });
    expect(candidate).toMatchObject({
      providerConfig: PROVIDER,
      model: 'm',
      reasoningEffort: 'high',
      modelConfig: PROVIDER.models.m,
      pageTarget: {
        windowId: 1,
        tabId: 7,
        url: 'https://shop-b.test/item',
        title: '商品',
      },
    });

    // Provider 被删除 / model 缺失或删除 / 旧记录缺字段 / 无效 reasoning
    const missingProvider = createDeps({ providers: [] });
    await expect(
      missingProvider.hooks.resolveProvider({
        record: makeRecord(),
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item', url: 'https://shop-b.test/item' },
      }),
    ).resolves.toBeNull();
    const missingModel = createDeps();
    await expect(
      missingModel.hooks.resolveProvider({
        record: makeRecord({
          continuity: { ...makeRecord().continuity!, model: 'missing' },
        }),
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item', url: 'https://shop-b.test/item' },
      }),
    ).resolves.toBeNull();
    const deletedModel = createDeps({ providers: [{ ...PROVIDER, models: {} }] });
    await expect(
      deletedModel.hooks.resolveProvider({
        record: makeRecord(),
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item', url: 'https://shop-b.test/item' },
      }),
    ).resolves.toBeNull();
    const badProviderList = createDeps({ providers: 'bad' });
    await expect(
      badProviderList.hooks.resolveProvider({
        record: makeRecord(),
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item', url: 'https://shop-b.test/item' },
      }),
    ).resolves.toBeNull();
    const noContinuity = createDeps();
    await expect(
      noContinuity.hooks.resolveProvider({
        record: { ...makeRecord(), continuity: undefined },
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item', url: 'https://shop-b.test/item' },
      }),
    ).resolves.toBeNull();
    await expect(
      noContinuity.hooks.resolveProvider({
        record: makeRecord({
          continuity: {
            ...makeRecord().continuity!,
            reasoningEffort: 'bogus',
          },
        }),
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item', url: 'https://shop-b.test/item' },
      }),
    ).resolves.toMatchObject({ reasoningEffort: undefined });
  });

  it('resolveProvider 直接调用覆盖配置读取失败、模型配置缺失与仅 displayUrl 目标', async () => {
    const failingStore = {
      get: vi.fn(async () => {
        throw new Error('config down');
      }),
    } as unknown as ConfigStore;
    const failing = createBackgroundContinuationHooks({
      adapter: {
        tabs: {
          get: vi.fn(async () => ({ id: 7, windowId: 1, url: 'https://shop-b.test/item' })) as never,
        },
      },
      getStore: () => failingStore,
      getGrantedPermissions: async () => [],
    });
    await expect(
      failing.resolveProvider({
        record: makeRecord(),
        target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item' },
      }),
    ).resolves.toBeNull();

    const sparseModel = createDeps({
      providers: [{ ...PROVIDER, models: { m: {} } }],
    });
    const candidate = await sparseModel.hooks.resolveProvider({
      record: makeRecord(),
      target: { tabId: 7, windowId: 1, displayUrl: 'https://shop-b.test/item' },
    });
    expect(candidate).toMatchObject({
      providerConfig: expect.objectContaining({ id: 'p' }),
      model: 'm',
      modelConfig: {},
      pageTarget: { tabId: 7, windowId: 1, url: 'https://shop-b.test/item' },
    });
  });
});
