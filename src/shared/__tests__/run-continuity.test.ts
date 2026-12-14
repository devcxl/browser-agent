import { describe, expect, it } from 'vitest';
import {
  buildPermissionFingerprint,
  createPageTaskPauseInfo,
  evaluateRunContinuation,
  matchesExpectedNavigation,
  normalizeNavigationUrl,
  normalizePageTaskPauseInfo,
  normalizeRunContinuityCheckpoint,
  type ContinuationVerificationInput,
  type RunContinuityCheckpoint,
} from '../run-continuity';

const checkpoint: RunContinuityCheckpoint = {
  completedToolCalls: 1,
  lastCompletedTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
  expectedNavigation: {
    tabId: 7,
    windowId: 1,
    fromUrl: 'https://shop-a.test/',
    toUrl: 'https://shop-b.test/item?id=2',
    toolName: 'tab_navigate',
    requestedAt: 1,
  },
  originTab: { tabId: 7, windowId: 1, url: 'https://shop-a.test/' },
  permissionFingerprint: 'fp-1',
  providerId: 'p',
  model: 'm',
};

function baseInput(
  patch: Partial<ContinuationVerificationInput> = {},
): ContinuationVerificationInput {
  return {
    task: { conversationId: 'conv-1', runId: 'run-1' },
    record: {
      conversationId: 'conv-1',
      runId: 'run-1',
      status: 'interrupted',
      continuity: checkpoint,
    },
    activeExecutor: null,
    liveTab: {
      exists: true,
      tabId: 7,
      windowId: 1,
      url: 'https://shop-b.test/item?id=2',
      title: '商品',
      status: 'valid',
    },
    nextStep: { index: 2, toolName: 'page_read_markdown', sideEffect: 'none' },
    readOnlyMode: false,
    sitePolicyDecision: 'allow',
    permissionFingerprintNow: 'fp-1',
    ...patch,
  };
}

describe('run-continuity 续跑策略', () => {
  it('归一化导航地址：忽略 hash/凭据/末尾斜杠并稳定排序查询参数', () => {
    expect(normalizeNavigationUrl('https://u:p@Example.test/a/?b=2&a=1#hash')).toBe(
      'https://example.test/a?a=1&b=2',
    );
    expect(normalizeNavigationUrl('https://example.test/')).toBe('https://example.test');
    expect(normalizeNavigationUrl('chrome://settings')).toBeNull();
    expect(normalizeNavigationUrl('')).toBeNull();
  });

  it('预期导航匹配要求归一化地址完全一致', () => {
    const expected = { toUrl: 'https://shop-b.test/item?id=2' };
    expect(matchesExpectedNavigation(expected, 'https://shop-b.test/item?id=2#top')).toBe(true);
    expect(matchesExpectedNavigation(expected, 'https://shop-b.test/item?id=3')).toBe(false);
    expect(matchesExpectedNavigation(expected, 'https://other.test/item?id=2')).toBe(false);
  });

  it('权限指纹稳定且随只读/策略/Provider 变化', () => {
    const base = {
      readOnlyMode: false,
      sitePolicy: {
        version: 1 as const,
        sites: {
          'b.test': { read: 'allow' as const, act: 'ask' as const, updatedAt: 1 },
          'a.test': { read: 'ask' as const, act: 'block' as const, updatedAt: 1 },
        },
      },
      expertModeEnabled: false,
      expertSwitches: { x: true },
      providerId: 'p',
      providerIsLocal: false,
      model: 'm',
    };
    const first = buildPermissionFingerprint(base);
    expect(buildPermissionFingerprint({ ...base })).toBe(first);
    expect(buildPermissionFingerprint({ ...base, readOnlyMode: true })).not.toBe(first);
    expect(buildPermissionFingerprint({ ...base, model: 'm2' })).not.toBe(first);
  });

  it('全部条件核实且下一步只读时自动续跑，并要求重新获取页面状态', () => {
    const decision = evaluateRunContinuation(baseInput());
    expect(decision).toEqual({
      action: 'resume',
      target: {
        tabId: 7,
        windowId: 1,
        url: 'https://shop-b.test/item?id=2',
        title: '商品',
      },
      nextStep: { index: 2, toolName: 'page_read_markdown', sideEffect: 'none' },
      requireFreshPageState: true,
    });
  });

  it('任务/执行者/接管/结果未知不满足时暂停并保留最后进度', () => {
    const mismatched = evaluateRunContinuation(
      baseInput({ task: { conversationId: 'conv-1', runId: 'run-x' } }),
    );
    expect(mismatched).toMatchObject({
      action: 'pause',
      pause: { reason: 'task-mismatch', canResume: false },
    });

    const conflict = evaluateRunContinuation(
      baseInput({ activeExecutor: { conversationId: 'conv-2', runId: 'run-2' } }),
    );
    expect(conflict).toMatchObject({
      action: 'pause',
      pause: { reason: 'executor-conflict' },
    });

    const handover = evaluateRunContinuation(baseInput({ handoverPending: true }));
    expect(handover).toMatchObject({
      action: 'pause',
      pause: { reason: 'handover-pending', canResume: false },
    });

    const unknown = evaluateRunContinuation(
      baseInput({
        record: {
          conversationId: 'conv-1',
          runId: 'run-1',
          status: 'resultUnknown',
          continuity: checkpoint,
        },
      }),
    );
    expect(unknown).toMatchObject({
      action: 'pause',
      pause: {
        reason: 'result-unknown',
        canResume: false,
        lastProgress: { completedToolCalls: 1, lastTool: { toolName: 'tab_navigate' } },
      },
    });
  });

  it('原标签缺失/移窗/受限/改道或进度不明时暂停', () => {
    const cases: Array<[Partial<ContinuationVerificationInput>, string]> = [
      [{ liveTab: { exists: false, tabId: 7, status: 'missing' } }, 'target-missing'],
      [
        {
          liveTab: {
            exists: true,
            tabId: 7,
            windowId: 2,
            url: 'https://shop-b.test/item?id=2',
            status: 'moved',
          },
        },
        'target-moved',
      ],
      [
        {
          liveTab: {
            exists: true,
            tabId: 7,
            windowId: 1,
            url: 'chrome://settings',
            status: 'restricted',
          },
        },
        'restricted-page',
      ],
      [
        {
          liveTab: {
            exists: true,
            tabId: 8,
            windowId: 1,
            url: 'https://shop-b.test/item?id=2',
            status: 'valid',
          },
        },
        'task-mismatch',
      ],
      [
        {
          liveTab: {
            exists: true,
            tabId: 7,
            windowId: 1,
            url: 'https://evil.test/elsewhere',
            status: 'valid',
          },
        },
        'unexpected-navigation',
      ],
      [{ nextStep: null }, 'progress-unknown'],
      [
        { nextStep: { index: 2, toolName: 'page_click', sideEffect: 'write' } },
        'side-effect-not-readonly',
      ],
      [
        {
          nextStep: {
            index: 2,
            toolName: 'page_click',
            sideEffect: 'none',
            usesSnapshotRef: true,
          },
        },
        'stale-snapshot-ref',
      ],
    ];
    for (const [patch, reason] of cases) {
      const decision = evaluateRunContinuation(baseInput(patch));
      expect(decision).toMatchObject({ action: 'pause', pause: { reason } });
    }

    const replayed = evaluateRunContinuation(
      baseInput({
        nextStep: { index: 1, toolName: 'tab_navigate', sideEffect: 'none' },
        executedStepIndexes: [1],
      }),
    );
    expect(replayed).toMatchObject({
      action: 'pause',
      pause: { reason: 'progress-unknown' },
    });

    const missingExpected = evaluateRunContinuation(
      baseInput({
        record: {
          conversationId: 'conv-1',
          runId: 'run-1',
          status: 'interrupted',
          continuity: { ...checkpoint, expectedNavigation: undefined },
        },
      }),
    );
    expect(missingExpected).toMatchObject({
      action: 'pause',
      pause: { reason: 'progress-unknown' },
    });

    const writeLast = evaluateRunContinuation(
      baseInput({
        record: {
          conversationId: 'conv-1',
          runId: 'run-1',
          status: 'interrupted',
          continuity: {
            ...checkpoint,
            lastCompletedTool: { toolName: 'page_click', sideEffect: 'write' },
          },
        },
      }),
    );
    expect(writeLast).toMatchObject({
      action: 'pause',
      pause: { reason: 'result-unknown' },
    });
  });

  it('权限变化/站点待确认时自动暂停；手动继续重新核验后可按当前权限继续', () => {
    const changed = evaluateRunContinuation(baseInput({ permissionFingerprintNow: 'fp-2' }));
    expect(changed).toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed', canResume: true },
    });
    expect(
      evaluateRunContinuation(baseInput({ permissionFingerprintNow: 'fp-2' }), {
        mode: 'manual',
      }),
    ).toMatchObject({ action: 'resume' });

    const ask = baseInput({ sitePolicyDecision: 'ask' });
    expect(evaluateRunContinuation(ask)).toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required', canResume: true },
    });
    expect(evaluateRunContinuation(ask, { mode: 'manual' })).toMatchObject({
      action: 'resume',
    });

    const blocked = baseInput({ sitePolicyDecision: 'block' });
    expect(evaluateRunContinuation(blocked, { mode: 'manual' })).toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-required', canResume: false },
    });

    const noFingerprint = baseInput({ permissionFingerprintNow: null });
    expect(evaluateRunContinuation(noFingerprint, { mode: 'manual' })).toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });

    const missingStoredFp = baseInput({
      record: {
        conversationId: 'conv-1',
        runId: 'run-1',
        status: 'interrupted',
        continuity: { ...checkpoint, permissionFingerprint: undefined },
      },
    });
    expect(evaluateRunContinuation(missingStoredFp)).toMatchObject({
      action: 'pause',
      pause: { reason: 'permission-changed' },
    });
  });

  it('手动继续不能绕过结果未知/改道/非只读步骤', () => {
    const unknown = evaluateRunContinuation(
      baseInput({
        record: {
          conversationId: 'conv-1',
          runId: 'run-1',
          status: 'resultUnknown',
          continuity: checkpoint,
        },
      }),
      { mode: 'manual' },
    );
    expect(unknown).toMatchObject({ action: 'pause', pause: { reason: 'result-unknown' } });

    const offRoute = evaluateRunContinuation(
      baseInput({
        liveTab: {
          exists: true,
          tabId: 7,
          windowId: 1,
          url: 'https://evil.test/',
          status: 'valid',
        },
      }),
      { mode: 'manual' },
    );
    expect(offRoute).toMatchObject({
      action: 'pause',
      pause: { reason: 'unexpected-navigation' },
    });

    const writeStep = evaluateRunContinuation(
      baseInput({ nextStep: { index: 2, toolName: 'page_click', sideEffect: 'write' } }),
      { mode: 'manual' },
    );
    expect(writeStep).toMatchObject({
      action: 'pause',
      pause: { reason: 'side-effect-not-readonly' },
    });
  });

  it('补齐参数排序、空默认值、未中断状态与缺失字段的暂停分支', () => {
    // 同 key 不同 value 的稳定排序与无 query 路径
    expect(normalizeNavigationUrl('https://e.test/p?k=z&k=a#x')).toBe('https://e.test/p?k=a&k=z');
    // 空输入默认值
    expect(buildPermissionFingerprint({})).toHaveLength(8);
    expect(buildPermissionFingerprint({ expertSwitches: { b: true, a: false } })).toHaveLength(8);
    expect(createPageTaskPauseInfo('progress-unknown', undefined, false, 5).lastProgress).toEqual({
      completedToolCalls: 0,
    });

    // 未处于 interrupted 状态
    expect(
      evaluateRunContinuation(
        baseInput({
          record: {
            conversationId: 'conv-1',
            runId: 'run-1',
            status: 'idle',
            continuity: checkpoint,
          },
        }),
      ),
    ).toMatchObject({ action: 'pause', pause: { reason: 'progress-unknown' } });

    // 缺少最后完成步骤
    expect(
      evaluateRunContinuation(
        baseInput({
          record: {
            conversationId: 'conv-1',
            runId: 'run-1',
            status: 'interrupted',
            continuity: { ...checkpoint, lastCompletedTool: undefined },
          },
        }),
      ),
    ).toMatchObject({ action: 'pause', pause: { reason: 'progress-unknown' } });

    // 预期导航与原标签身份不一致
    expect(
      evaluateRunContinuation(
        baseInput({
          record: {
            conversationId: 'conv-1',
            runId: 'run-1',
            status: 'interrupted',
            continuity: {
              ...checkpoint,
              expectedNavigation: { ...checkpoint.expectedNavigation!, windowId: 9 },
            },
          },
        }),
      ),
    ).toMatchObject({ action: 'pause', pause: { reason: 'target-unverified' } });

    // 未登记窗口 / 非 valid 状态
    expect(
      evaluateRunContinuation(
        baseInput({
          liveTab: {
            exists: true,
            tabId: 7,
            windowId: 1,
            url: 'https://shop-b.test/item?id=2',
            status: 'untrustedWindow',
          },
        }),
      ),
    ).toMatchObject({ action: 'pause', pause: { reason: 'target-unverified' } });
    expect(
      evaluateRunContinuation(
        baseInput({
          liveTab: { exists: true, tabId: 7, windowId: 1, status: 'navigated' },
        }),
      ),
    ).toMatchObject({ action: 'pause', pause: { reason: 'target-unverified' } });

    // 下一步下标不大于已完成步数
    expect(
      evaluateRunContinuation(
        baseInput({ nextStep: { index: 1, toolName: 'page_read', sideEffect: 'none' } }),
      ),
    ).toMatchObject({ action: 'pause', pause: { reason: 'progress-unknown' } });

    // 标题缺失时 target 不附带 title
    const noTitle = evaluateRunContinuation(
      baseInput({
        liveTab: {
          exists: true,
          tabId: 7,
          windowId: 1,
          url: 'https://shop-b.test/item?id=2',
          status: 'valid',
        },
      }),
    );
    expect(noTitle).toMatchObject({ action: 'resume' });
    if (noTitle.action === 'resume') expect(noTitle.target.title).toBeUndefined();

    // 检查点中缺失/损坏字段
    expect(
      normalizeRunContinuityCheckpoint({
        completedToolCalls: 1,
        expectedNavigation: {
          tabId: 1,
          windowId: 2,
          toUrl: 'chrome://settings',
          toolName: 'tab_navigate',
        },
        originTab: { tabId: 1, windowId: 2, url: 'https://a.test' },
      }),
    ).toMatchObject({
      originTab: { tabId: 1, windowId: 2 },
    });
    expect(
      normalizeRunContinuityCheckpoint({
        completedToolCalls: 1,
        expectedNavigation: {
          tabId: 1,
          windowId: 2,
          toUrl: 'chrome://settings',
          toolName: 'tab_navigate',
        },
      })?.expectedNavigation,
    ).toBeUndefined();
    const navNoFrom = normalizeRunContinuityCheckpoint({
      completedToolCalls: 1,
      expectedNavigation: {
        tabId: 1,
        windowId: 2,
        toUrl: 'https://e.test/a',
        toolName: 'tab_navigate',
      },
    });
    expect(navNoFrom?.expectedNavigation).toMatchObject({
      fromUrl: '',
      requestedAt: 0,
    });
    expect(normalizePageTaskPauseInfo({ reason: 'progress-unknown' })).toBeUndefined();
    expect(
      normalizePageTaskPauseInfo({
        reason: 'progress-unknown',
        canResume: true,
        pausedAt: 5,
        lastProgress: 'bad',
      })?.lastProgress,
    ).toEqual({ completedToolCalls: 0 });
  });

  it('检查点/暂停信息损坏时保守缺失或拒绝', () => {
    expect(normalizeRunContinuityCheckpoint(null)).toBeUndefined();
    expect(normalizeRunContinuityCheckpoint({ completedToolCalls: -1 })).toBeUndefined();
    const normalized = normalizeRunContinuityCheckpoint({
      completedToolCalls: 2,
      lastCompletedTool: { toolName: 'x', sideEffect: 'none' },
      expectedNavigation: {
        tabId: 1,
        windowId: 2,
        fromUrl: 'not-a-url',
        toUrl: 'https://e.test/a/',
        toolName: 'tab_navigate',
        requestedAt: 5,
      },
      originTab: { tabId: 1, windowId: 2, url: 'https://a.test', title: 'A' },
      permissionFingerprint: 'fp',
      providerId: 'p',
      model: 'm',
      reasoningEffort: 'high',
    });
    expect(normalized).toMatchObject({
      completedToolCalls: 2,
      expectedNavigation: { fromUrl: '', toUrl: 'https://e.test/a' },
      originTab: { tabId: 1, windowId: 2, title: 'A' },
      reasoningEffort: 'high',
    });
    // 损坏字段被忽略而不是保留脏值
    expect(
      normalizeRunContinuityCheckpoint({
        completedToolCalls: 1,
        expectedNavigation: { tabId: 1 },
        originTab: { tabId: 'bad' },
        lastCompletedTool: { toolName: 'x', sideEffect: 'bogus' },
      }),
    ).toEqual({ completedToolCalls: 1 });

    const pause = createPageTaskPauseInfo('restricted-page', checkpoint, true, 10);
    expect(pause).toMatchObject({
      reason: 'restricted-page',
      canResume: true,
      pausedAt: 10,
      lastProgress: {
        completedToolCalls: 1,
        lastTool: { toolName: 'tab_navigate', sideEffect: 'navigation' },
        expectedUrl: 'https://shop-b.test/item?id=2',
        tabId: 7,
        windowId: 1,
      },
    });
    expect(normalizePageTaskPauseInfo(pause)).toEqual(pause);
    expect(normalizePageTaskPauseInfo({ reason: 'bogus', canResume: true })).toBeUndefined();
    expect(normalizePageTaskPauseInfo(null)).toBeUndefined();
    const minimalPause = normalizePageTaskPauseInfo({
      reason: 'progress-unknown',
      canResume: false,
      pausedAt: 'bad',
      lastProgress: {
        completedToolCalls: 'bad',
        lastTool: { toolName: '', sideEffect: 'bogus' },
        expectedUrl: 'https://e.test',
        tabId: 1,
        windowId: 2,
      },
    });
    expect(minimalPause).toMatchObject({
      reason: 'progress-unknown',
      canResume: false,
      lastProgress: {
        completedToolCalls: 0,
        expectedUrl: 'https://e.test',
        tabId: 1,
        windowId: 2,
      },
    });
    expect(minimalPause?.lastProgress.lastTool).toBeUndefined();
    expect(
      normalizeRunContinuityCheckpoint({
        completedToolCalls: 1,
        providerId: '',
        model: '',
        permissionFingerprint: 'x'.repeat(65),
      }),
    ).toEqual({ completedToolCalls: 1 });
  });
});
