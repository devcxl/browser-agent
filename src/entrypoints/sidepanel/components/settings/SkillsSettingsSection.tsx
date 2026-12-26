import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Skill, SkillSubscription } from '@/shared/types';
import { SkillStore, SkillSubscriptionStore } from '@/shared/storage';
import {
  fetchSkillsFromGitHubDetailed,
  parseGitHubSkillSource,
  resolveGitHubRevision,
} from '@/shared/github-skill-fetcher';
import {
  applyPendingSkillChanges,
  reconcileGitHubSkills,
  type GitHubAutoUpdate,
} from '@/shared/skills/github-skill-sync';
import {
  isLocalSkill,
  pendingSkillFields,
  readDirectorySkill,
  readSingleSkillFile,
  type PendingSkill,
} from '@/shared/skills/local-skill-import';
import {
  getOverridingSkill,
  skillSourceKind,
  skillSourceLabel,
} from '@/shared/skills/skill-catalog';
import { useI18n } from '../../i18n/useI18n';
import { cn } from '../../utils';
import { SettingsInput, SettingsSwitch } from '../SettingsControls';
import { PendingSkillsConfirm } from './PendingSkillsConfirm';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function sourceKindText(skill: Pick<Skill, 'source'>, t: Translate): string {
  const kind = skillSourceKind(skill);
  if (kind === 'local') return t('settings.skills.sourceLocal');
  if (kind === 'github') return t('settings.skills.sourceGithub');
  if (kind === 'builtin') return t('settings.skills.sourceBuiltin');
  return skillSourceLabel(skill);
}

function sourceSummary(skill: Pick<Skill, 'source'>, t: Translate): string {
  const kindText = sourceKindText(skill, t);
  const raw = skillSourceLabel(skill);
  if (skillSourceKind(skill) === 'local' || raw === 'unknown' || raw === kindText) return kindText;
  return `${kindText} (${raw})`;
}

/** 技能元信息：来源、同名覆盖提示、标准字段（只读）与校验警告。 */
function SkillMetaDetails({ skill, skills }: { skill: Skill; skills: readonly Skill[] }) {
  const { t } = useI18n();
  const overriding = getOverridingSkill(skill, skills);
  const rawSource = skillSourceLabel(skill);
  const showRawSource =
    skillSourceKind(skill) !== 'local' &&
    rawSource !== 'unknown' &&
    rawSource !== sourceKindText(skill, t);
  const hasStandardFields =
    skill.license !== undefined ||
    skill.compatibility !== undefined ||
    skill.metadata !== undefined ||
    skill.allowedTools !== undefined;
  const metadataEntries = skill.metadata ? Object.entries(skill.metadata) : [];

  return (
    <div className="mt-1 space-y-1" data-testid={`skill-meta-${skill.id}`}>
      <div className="text-[10px] text-mute">
        <span>{t('settings.skills.sourceLabel')}: </span>
        {showRawSource && skillSourceKind(skill) === 'github' ? (
          <span>{`${sourceKindText(skill, t)} (${rawSource})`}</span>
        ) : (
          <>
            <span>{sourceKindText(skill, t)}</span>
            {showRawSource && <span className="ml-1 font-mono">({rawSource})</span>}
          </>
        )}
      </div>
      {overriding && (
        <div className="text-[10px] text-warning" data-testid={`skill-overridden-${skill.id}`}>
          {t('settings.skills.overriddenBy', { source: sourceSummary(overriding, t) })}
        </div>
      )}
      {hasStandardFields && (
        <div className="text-[10px] text-mute space-y-0.5" data-testid={`skill-fields-${skill.id}`}>
          <div className="font-medium text-ink">{t('settings.skills.standardFields')}</div>
          {skill.license !== undefined && (
            <div>
              <span>{t('settings.skills.fieldLicense')}: </span>
              <span>{skill.license}</span>
            </div>
          )}
          {skill.compatibility !== undefined && (
            <div>
              <span>{t('settings.skills.fieldCompatibility')}: </span>
              <span>{skill.compatibility}</span>
            </div>
          )}
          {skill.metadata !== undefined && (
            <div>
              <span>{t('settings.skills.fieldMetadata')}: </span>
              <span>
                {metadataEntries.length > 0
                  ? metadataEntries.map(([key, value]) => `${key}: ${value}`).join(', ')
                  : '{}'}
              </span>
            </div>
          )}
          {skill.allowedTools !== undefined && (
            <div>
              <span>{t('settings.skills.fieldAllowedTools')}: </span>
              <span>{skill.allowedTools}</span>
            </div>
          )}
        </div>
      )}
      {skill.validationWarnings && skill.validationWarnings.length > 0 && (
        <div className="text-[10px] text-warning">
          <div className="font-medium">{t('settings.skills.validationWarnings')}</div>
          <ul className="space-y-0.5 list-disc pl-4">
            {skill.validationWarnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 技能 tab：GitHub 订阅同步、技能启停与删除。状态与 IO 全部内聚在这里。 */
export function SkillsSettingsSection() {
  const { t, locale } = useI18n();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [subscriptions, setSubscriptions] = useState<SkillSubscription[]>([]);
  const [subInput, setSubInput] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<{
    type: 'ok' | 'warning' | 'error';
    msg: string;
  } | null>(null);
  const [pendingSkills, setPendingSkills] = useState<PendingSkill[]>([]);
  const [pendingContext, setPendingContext] = useState<
    | { kind: 'local' }
    | {
        kind: 'github';
        subscriptionId: string;
        subpath: string;
        ref?: string;
        revision?: string;
        autoUpdates: GitHubAutoUpdate[];
        batchErrors: string[];
        batchWarnings: string[];
      }
    | null
  >(null);
  const [importingLocal, setImportingLocal] = useState(false);

  const skillStore = SkillStore.getInstance();
  const subStore = SkillSubscriptionStore.getInstance();

  useEffect(() => {
    (async () => {
      setSkills(await skillStore.getAll());
      setSubscriptions(await subStore.getAll());
    })();

    const unsub1 = skillStore.onChange(setSkills);
    const unsub2 = subStore.onChange(() => subStore.getAll().then(setSubscriptions));
    return () => {
      unsub1();
      unsub2();
    };
  }, [skillStore, subStore]);

  const handleSync = useCallback(
    async (sub: SkillSubscription) => {
      setSyncingId(sub.id);
      setSyncStatus(null);
      try {
        const parsedSource = parseGitHubSkillSource(sub.source);
        if (!parsedSource) {
          throw new Error(t('settings.skills.invalidSource'));
        }

        let targetRevision: string | undefined;
        try {
          targetRevision = await resolveGitHubRevision(sub.source, token || undefined);
        } catch {
          // 版本解析失败不阻断：交给拉取流程记录警告并尝试降级
        }

        if (targetRevision && sub.lastSyncedRevision === targetRevision) {
          setSyncStatus({ type: 'ok', msg: t('settings.skills.syncUpToDate') });
          return;
        }

        const result = await fetchSkillsFromGitHubDetailed(
          sub.source,
          token || undefined,
          targetRevision ? { revision: targetRevision } : undefined,
        );
        const revision = result.revision ?? targetRevision;

        if (
          result.skills.length === 0 &&
          (result.errors.length > 0 || result.warnings.length > 0)
        ) {
          throw new Error([...result.errors, ...result.warnings].join('; '));
        }

        const sourceLabel = `github:${sub.source}`;
        const allSkills = await skillStore.getAll();
        const existingSubSkills = allSkills.filter((s) => s.source === sourceLabel);
        const loadedExisting = await skillStore.loadReady(existingSubSkills);
        const { pending, autoUpdates } = reconcileGitHubSkills({
          source: sub.source,
          upstream: result.skills,
          existing: loadedExisting,
        });

        if (pending.length > 0) {
          setPendingSkills(pending);
          setPendingContext({
            kind: 'github',
            subscriptionId: sub.id,
            subpath: parsedSource.subpath,
            ...(parsedSource.ref ? { ref: parsedSource.ref } : {}),
            ...(revision ? { revision } : {}),
            autoUpdates,
            batchErrors: result.errors,
            batchWarnings: result.warnings,
          });
          return;
        }

        await applyPendingSkillChanges({ items: [], autoUpdates, skillStore });
        const hadErrors = result.errors.length > 0;
        await subStore.update(sub.id, {
          lastSyncedAt: Date.now(),
          ...(revision && !hadErrors ? { lastSyncedRevision: revision } : {}),
          subpath: parsedSource.subpath,
          ...(parsedSource.ref ? { ref: parsedSource.ref } : {}),
        });
        if (hadErrors) {
          setSyncStatus({
            type: 'error',
            msg: t('settings.skills.syncFailed', { error: result.errors.join('; ') }),
          });
        } else if (result.warnings.length > 0) {
          setSyncStatus({
            type: 'warning',
            msg: t('settings.skills.syncPartial', {
              count: result.skills.length,
              warnings: result.warnings.length,
            }),
          });
        } else {
          setSyncStatus({
            type: 'ok',
            msg: t('settings.skills.syncComplete', { count: result.skills.length }),
          });
        }
      } catch (err) {
        setSyncStatus({
          type: 'error',
          msg: t('settings.skills.syncFailed', { error: (err as Error).message }),
        });
      } finally {
        setSyncingId(null);
      }
    },
    [skillStore, subStore, token, t],
  );

  const handleAddSubscription = useCallback(async () => {
    const source = subInput.trim();
    if (!source) return;

    const parsedSource = parseGitHubSkillSource(source);
    if (!parsedSource) {
      setSyncStatus({ type: 'error', msg: t('settings.skills.invalidSource') });
      return;
    }

    const exists = subscriptions.find((s) => s.source === source);
    if (exists) {
      setSyncStatus({ type: 'error', msg: t('settings.skills.subscriptionExists') });
      return;
    }

    const now = Date.now();
    const sub: SkillSubscription = {
      id: crypto.randomUUID(),
      source,
      type: 'github',
      enabled: true,
      lastSyncedAt: null,
      subpath: parsedSource.subpath,
      ...(parsedSource.ref ? { ref: parsedSource.ref } : {}),
      createdAt: now,
    };

    try {
      await subStore.add(sub);
    } catch {
      setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
      return;
    }
    setSubInput('');
    await handleSync(sub);
  }, [subInput, subscriptions, handleSync, subStore, t]);

  const handleRemoveSubscription = useCallback(
    async (sub: SkillSubscription) => {
      try {
        const associated = skills.filter((s) => s.source === `github:${sub.source}`);
        for (const skill of associated) {
          await skillStore.remove(skill.id);
        }
        await subStore.remove(sub.id);
        if (pendingContext?.kind === 'github' && pendingContext.subscriptionId === sub.id) {
          setPendingSkills([]);
          setPendingContext(null);
        }
      } catch {
        setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
      }
    },
    [skills, skillStore, subStore, pendingContext, t],
  );

  const handleToggleSkill = useCallback(
    async (skill: Skill) => {
      try {
        await skillStore.update(skill.id, { enabled: !skill.enabled });
      } catch {
        setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
      }
    },
    [skillStore, t],
  );

  const handleDeleteSkill = useCallback(
    async (skill: Skill) => {
      try {
        await skillStore.remove(skill.id);
      } catch {
        setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
      }
    },
    [skillStore, t],
  );

  const handleDirectoryImport = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.currentTarget.files ?? []);
      e.currentTarget.value = '';
      if (files.length === 0) return;
      setImportingLocal(true);
      try {
        const existing = await skillStore.getAll();
        const pending = await readDirectorySkill(files, existing);
        setPendingSkills([pending]);
        setPendingContext({ kind: 'local' });
      } catch (err) {
        setSyncStatus({
          type: 'error',
          msg: t('settings.skills.importFailed', { error: (err as Error).message }),
        });
      } finally {
        setImportingLocal(false);
      }
    },
    [skillStore, t],
  );

  const handleSingleFileImport = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (!file) return;
      setImportingLocal(true);
      try {
        const existing = await skillStore.getAll();
        const pending = await readSingleSkillFile(file, existing);
        setPendingSkills([pending]);
        setPendingContext({ kind: 'local' });
      } catch (err) {
        setSyncStatus({
          type: 'error',
          msg: t('settings.skills.importFailed', { error: (err as Error).message }),
        });
      } finally {
        setImportingLocal(false);
      }
    },
    [skillStore, t],
  );

  const handleConfirmImport = useCallback(async () => {
    if (pendingSkills.length === 0) return;
    if (pendingSkills.some((item) => item.validationErrors.length > 0)) return;
    setImportingLocal(true);
    try {
      if (pendingContext?.kind === 'github') {
        const batch = pendingContext;
        await applyPendingSkillChanges({
          items: pendingSkills,
          autoUpdates: batch.autoUpdates,
          skillStore,
        });
        const hadErrors = batch.batchErrors.length > 0;
        await subStore.update(batch.subscriptionId, {
          lastSyncedAt: Date.now(),
          ...(batch.revision && !hadErrors ? { lastSyncedRevision: batch.revision } : {}),
          subpath: batch.subpath,
          ...(batch.ref ? { ref: batch.ref } : {}),
        });
        setPendingSkills([]);
        setPendingContext(null);
        if (hadErrors) {
          setSyncStatus({
            type: 'error',
            msg: t('settings.skills.syncFailed', { error: batch.batchErrors.join('; ') }),
          });
        } else if (batch.batchWarnings.length > 0) {
          setSyncStatus({
            type: 'warning',
            msg: t('settings.skills.syncPartial', {
              count: pendingSkills.length,
              warnings: batch.batchWarnings.length,
            }),
          });
        } else {
          setSyncStatus({
            type: 'ok',
            msg: t('settings.skills.syncComplete', { count: pendingSkills.length }),
          });
        }
        return;
      }

      const existing = await skillStore.getAll();
      for (const pending of pendingSkills) {
        const existingLocal = existing.find(
          (skill) => isLocalSkill(skill) && skill.name === pending.name,
        );
        if (existingLocal) {
          await skillStore.update(existingLocal.id, pendingSkillFields(pending));
        } else {
          const now = Date.now();
          await skillStore.add({
            id: crypto.randomUUID(),
            ...pendingSkillFields(pending),
            enabled: true,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      setPendingSkills([]);
      setPendingContext(null);
      setSyncStatus({ type: 'ok', msg: t('settings.skills.importSuccess') });
    } catch {
      setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
    } finally {
      setImportingLocal(false);
    }
  }, [pendingSkills, pendingContext, skillStore, subStore, t]);

  const handleCancelImport = useCallback(() => {
    setPendingSkills([]);
    setPendingContext(null);
  }, []);

  const skillsBySource = new Map<string, Skill[]>();
  const localSkills: Skill[] = [];
  const builtinSkills: Skill[] = [];
  for (const skill of skills) {
    if (skill.source?.startsWith('builtin:')) {
      builtinSkills.push(skill);
    } else if (isLocalSkill(skill)) {
      localSkills.push(skill);
    } else if (skill.source) {
      const list = skillsBySource.get(skill.source) ?? [];
      list.push(skill);
      skillsBySource.set(skill.source, list);
    }
  }
  const subscribedSources = new Set(subscriptions.map((sub) => `github:${sub.source}`));
  const orphanGithubGroups = [...skillsBySource.entries()].filter(
    ([source]) => source.startsWith('github:') && !subscribedSources.has(source),
  );
  const hasGithubGroup = subscriptions.length > 0 || orphanGithubGroups.length > 0;

  if (pendingSkills.length > 0) {
    const githubPending = pendingContext?.kind === 'github' ? pendingContext : null;
    return (
      <PendingSkillsConfirm
        items={pendingSkills}
        busy={importingLocal || syncingId !== null}
        onConfirm={handleConfirmImport}
        onCancel={handleCancelImport}
        {...(githubPending
          ? {
              hint: t('settings.skills.pendingHintGithub'),
              confirmLabel: t('settings.skills.confirmSync'),
              batchErrors: githubPending.batchErrors,
              batchWarnings: githubPending.batchWarnings,
            }
          : {})}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h4 className="text-sm font-medium text-ink">{t('settings.skills.localImport')}</h4>
        <div className="flex flex-wrap gap-2">
          <label className="inline-block cursor-pointer rounded-md border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft">
            {t('settings.skills.importDirectory')}
            <input
              type="file"
              multiple
              aria-label={t('settings.skills.importDirectory')}
              data-testid="local-skill-dir-input"
              className="hidden"
              onChange={handleDirectoryImport}
              {...({ webkitdirectory: '' } as Record<string, string>)}
            />
          </label>
          <label className="inline-block cursor-pointer rounded-md border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft">
            {t('settings.skills.importFile')}
            <input
              type="file"
              accept=".md,text/markdown"
              aria-label={t('settings.skills.importFile')}
              data-testid="local-skill-file-input"
              className="hidden"
              onChange={handleSingleFileImport}
            />
          </label>
        </div>
        <p className="text-[11px] text-mute" data-testid="skills-scripts-notice">
          {t('settings.skills.scriptsNotice')}
        </p>
      </div>

      <div className="flex gap-2">
        <SettingsInput
          value={subInput}
          onChange={(e) => setSubInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleAddSubscription();
          }}
          placeholder={t('settings.skills.placeholder')}
          className="min-w-0 flex-1"
        />
        <button
          type="button"
          onClick={handleAddSubscription}
          disabled={!subInput.trim()}
          className="px-3 py-1.5 text-sm rounded-md bg-primary text-on-primary hover:bg-primary-active disabled:bg-hairline-soft disabled:text-ash disabled:cursor-not-allowed shrink-0"
        >
          {t('settings.skills.add')}
        </button>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setShowToken(!showToken)}
          className="text-xs text-mute hover:text-ink underline"
        >
          {showToken ? t('settings.skills.hideToken') : t('settings.skills.configToken')}
        </button>
      </div>

      {showToken && (
        <SettingsInput
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={t('settings.skills.tokenPlaceholder')}
          type="password"
          compact
        />
      )}

      {syncStatus && (
        <div
          className={cn(
            'px-3 py-1.5 text-xs rounded-md',
            syncStatus.type === 'ok'
              ? 'bg-success/10 text-success'
              : syncStatus.type === 'warning'
                ? 'bg-warning/10 text-warning'
                : 'bg-danger/10 text-danger',
          )}
        >
          {syncStatus.msg}
        </div>
      )}

      {subscriptions.length === 0 && localSkills.length === 0 && builtinSkills.length === 0 && (
        <p className="text-xs text-mute text-center py-3">
          {t('settings.skills.noSubscriptionsAndSkills')}
        </p>
      )}

      {builtinSkills.length > 0 && (
        <div>
          <h4 className="text-sm font-medium text-ink mb-2">
            {t('settings.skills.builtinSkills')}
          </h4>
          <div className="space-y-2">
            {builtinSkills.map((skill) => (
              <div
                key={skill.id}
                data-testid={`skill-card-${skill.id}`}
                className="flex items-start justify-between border border-hairline rounded-xl px-3 py-2"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-ink">{skill.name}</span>
                    {skill.enabled && (
                      <span className="text-[10px] bg-success/20 text-success px-1.5 py-0.5 rounded-full">
                        {t('settings.skills.enabled')}
                      </span>
                    )}
                  </div>
                  {skill.description && (
                    <div className="text-xs text-mute truncate mt-0.5">{skill.description}</div>
                  )}
                  <SkillMetaDetails skill={skill} skills={skills} />
                </div>
                <div className="flex items-center gap-1 ml-2 shrink-0">
                  <SettingsSwitch
                    aria-label={skill.name}
                    checked={skill.enabled}
                    onClick={() => handleToggleSkill(skill)}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {hasGithubGroup && (
        <div>
          <h4 className="text-sm font-medium text-ink mb-2">{t('settings.skills.sourceGithub')}</h4>
          {subscriptions.map((sub) => {
            const subSkills = skillsBySource.get(`github:${sub.source}`) ?? [];
            return (
              <div
                key={sub.id}
                data-testid={`subscription-card-${sub.id}`}
                className="border border-hairline rounded-xl px-3 py-2"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">{sub.source}</span>
                      {sub.lastSyncedAt && (
                        <span className="text-[10px] text-mute">
                          {new Date(sub.lastSyncedAt).toLocaleString(locale)}
                        </span>
                      )}
                      <span className="text-xs text-mute">
                        {t('settings.skills.skillsCount', { count: subSkills.length })}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-mute">
                      <span>
                        {t('settings.skills.subpath')}:{' '}
                        <span className="font-mono">{sub.subpath ?? 'skills'}</span>
                      </span>
                      <span>
                        {t('settings.skills.ref')}:{' '}
                        <span className="font-mono">
                          {sub.ref ?? t('settings.skills.defaultRef')}
                        </span>
                      </span>
                      <span title={sub.lastSyncedRevision}>
                        {t('settings.skills.revision')}:{' '}
                        <span className="font-mono">
                          {sub.lastSyncedRevision
                            ? sub.lastSyncedRevision.slice(0, 7)
                            : t('settings.skills.notSynced')}
                        </span>
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSync(sub)}
                      disabled={syncingId === sub.id}
                      className="px-2 py-1 text-xs rounded-md border border-hairline text-mute hover:bg-surface-soft disabled:opacity-50"
                    >
                      {syncingId === sub.id
                        ? t('settings.skills.syncing')
                        : t('settings.skills.sync')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveSubscription(sub)}
                      className="px-2 py-1 text-xs rounded-md border border-danger/30 text-danger hover:bg-danger-soft"
                    >
                      {t('settings.skills.delete')}
                    </button>
                  </div>
                </div>
                {subSkills.length > 0 && (
                  <div className="mt-2 space-y-1 pl-2 border-l-2 border-hairline">
                    {subSkills.map((skill) => (
                      <div
                        key={skill.id}
                        data-testid={`skill-card-${skill.id}`}
                        className="flex items-start justify-between py-1"
                      >
                        <div className="flex-1 min-w-0">
                          <span className="text-xs text-ink">{skill.name}</span>
                          {skill.description && (
                            <span className="text-[10px] text-mute ml-1 truncate">
                              {skill.description}
                            </span>
                          )}
                          <SkillMetaDetails skill={skill} skills={skills} />
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <SettingsSwitch
                            aria-label={skill.name}
                            checked={skill.enabled}
                            onClick={() => handleToggleSkill(skill)}
                          />
                          <button
                            type="button"
                            onClick={() => handleDeleteSkill(skill)}
                            aria-label={t('common.delete')}
                            className="w-5 h-5 inline-flex items-center justify-center rounded text-mute hover:text-danger hover:bg-danger/10 transition-colors"
                          >
                            <X className="w-3 h-3" strokeWidth={1.8} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {orphanGithubGroups.map(([source, groupSkills]) => (
            <div
              key={source}
              data-testid={`github-group-${source}`}
              className="border border-hairline rounded-xl px-3 py-2"
            >
              <span className="text-sm font-medium text-ink font-mono">{source}</span>
              <div className="mt-2 space-y-1 pl-2 border-l-2 border-hairline">
                {groupSkills.map((skill) => (
                  <div
                    key={skill.id}
                    data-testid={`skill-card-${skill.id}`}
                    className="flex items-start justify-between py-1"
                  >
                    <div className="flex-1 min-w-0">
                      <span className="text-xs text-ink">{skill.name}</span>
                      {skill.description && (
                        <span className="text-[10px] text-mute ml-1 truncate">
                          {skill.description}
                        </span>
                      )}
                      <SkillMetaDetails skill={skill} skills={skills} />
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <SettingsSwitch
                        aria-label={skill.name}
                        checked={skill.enabled}
                        onClick={() => handleToggleSkill(skill)}
                      />
                      <button
                        type="button"
                        onClick={() => handleDeleteSkill(skill)}
                        aria-label={t('common.delete')}
                        className="w-5 h-5 inline-flex items-center justify-center rounded text-mute hover:text-danger hover:bg-danger/10 transition-colors"
                      >
                        <X className="w-3 h-3" strokeWidth={1.8} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {localSkills.length > 0 && (
        <div>
          <h4 className="text-sm font-medium text-ink mb-2">{t('settings.skills.localSkills')}</h4>
          <div className="space-y-2">
            {localSkills.map((skill) => (
              <div
                key={skill.id}
                data-testid={`skill-card-${skill.id}`}
                className="flex items-start justify-between border border-hairline rounded-xl px-3 py-2"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-ink">{skill.name}</span>
                    {skill.enabled && (
                      <span className="text-[10px] bg-success/20 text-success px-1.5 py-0.5 rounded-full">
                        {t('settings.skills.enabled')}
                      </span>
                    )}
                  </div>
                  {skill.description && (
                    <div className="text-xs text-mute truncate mt-0.5">{skill.description}</div>
                  )}
                  <SkillMetaDetails skill={skill} skills={skills} />
                </div>
                <div className="flex items-center gap-1 ml-2 shrink-0">
                  <SettingsSwitch
                    aria-label={skill.name}
                    checked={skill.enabled}
                    onClick={() => handleToggleSkill(skill)}
                  />
                  <label className="cursor-pointer px-2 py-1 text-xs rounded-full border border-hairline text-mute hover:bg-surface-soft">
                    {t('settings.skills.reimport')}
                    <input
                      type="file"
                      multiple
                      aria-label={`${t('settings.skills.reimport')} ${skill.name}`}
                      data-testid={`local-skill-reimport-${skill.id}`}
                      className="hidden"
                      onChange={handleDirectoryImport}
                      {...({ webkitdirectory: '' } as Record<string, string>)}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => handleDeleteSkill(skill)}
                    className="px-2 py-1 text-xs rounded-full border border-danger/30 text-danger hover:bg-danger-soft"
                  >
                    {t('settings.skills.delete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
