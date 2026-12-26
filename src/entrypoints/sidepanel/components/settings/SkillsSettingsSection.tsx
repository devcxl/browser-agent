import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { Skill, SkillSubscription } from '@/shared/types';
import { SkillStore, SkillSubscriptionStore } from '@/shared/storage';
import { fetchSkillsFromGitHubDetailed } from '@/shared/github-skill-fetcher';
import {
  isLocalSkill,
  pendingSkillFields,
  readDirectorySkill,
  readSingleSkillFile,
  type PendingLocalSkill,
} from '@/shared/skills/local-skill-import';
import { useI18n } from '../../i18n/useI18n';
import { cn } from '../../utils';
import { SettingsInput, SettingsSwitch } from '../SettingsControls';
import { PendingSkillsConfirm } from './PendingSkillsConfirm';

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
  const [pendingSkills, setPendingSkills] = useState<PendingLocalSkill[]>([]);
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
        const {
          skills: parsed,
          revision,
          warnings,
        } = await fetchSkillsFromGitHubDetailed(sub.source, token || undefined);
        if (parsed.length === 0 && warnings.length > 0) {
          throw new Error(warnings.join('; '));
        }
        const existingSkills = await skillStore.getAll();

        for (const ps of parsed) {
          const exists = existingSkills.find(
            (s) => s.name === ps.name && s.source === `github:${sub.source}`,
          );
          if (exists) {
            await skillStore.update(exists.id, {
              name: ps.name,
              description: ps.description,
              prompt: ps.prompt,
              resources: ps.resources,
              source: `github:${sub.source}`,
            });
          } else {
            const now = Date.now();
            await skillStore.add({
              id: crypto.randomUUID(),
              name: ps.name,
              description: ps.description,
              prompt: ps.prompt,
              resources: ps.resources,
              source: `github:${sub.source}`,
              enabled: true,
              createdAt: now,
              updatedAt: now,
            });
          }
        }

        await subStore.update(sub.id, {
          lastSyncedAt: Date.now(),
          ...(revision ? { lastSyncedRevision: revision } : {}),
        });
        if (warnings.length > 0) {
          setSyncStatus({
            type: 'warning',
            msg: t('settings.skills.syncPartial', {
              count: parsed.length,
              warnings: warnings.length,
            }),
          });
        } else {
          setSyncStatus({
            type: 'ok',
            msg: t('settings.skills.syncComplete', { count: parsed.length }),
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
      } catch {
        setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
      }
    },
    [skills, skillStore, subStore, t],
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
      setSyncStatus({ type: 'ok', msg: t('settings.skills.importSuccess') });
    } catch {
      setSyncStatus({ type: 'error', msg: t('settings.skills.actionFailed') });
    } finally {
      setImportingLocal(false);
    }
  }, [pendingSkills, skillStore, t]);

  const handleCancelImport = useCallback(() => {
    setPendingSkills([]);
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

  if (pendingSkills.length > 0) {
    return (
      <PendingSkillsConfirm
        items={pendingSkills}
        busy={importingLocal}
        onConfirm={handleConfirmImport}
        onCancel={handleCancelImport}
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
                className="flex items-center justify-between border border-hairline rounded-xl px-3 py-2"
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

      {subscriptions.map((sub) => {
        const subSkills = skillsBySource.get(`github:${sub.source}`) ?? [];
        return (
          <div key={sub.id} className="border border-hairline rounded-xl px-3 py-2">
            <div className="flex items-center justify-between">
              <div className="flex-1 min-w-0">
                <span className="text-sm font-medium text-ink">{sub.source}</span>
                {sub.lastSyncedAt && (
                  <span className="text-[10px] text-mute ml-2">
                    {new Date(sub.lastSyncedAt).toLocaleString(locale)}
                  </span>
                )}
                {sub.lastSyncedRevision && (
                  <span
                    className="text-[10px] text-mute ml-2 font-mono"
                    title={sub.lastSyncedRevision}
                  >
                    @{sub.lastSyncedRevision.slice(0, 7)}
                  </span>
                )}
                <span className="text-xs text-mute ml-2">
                  {t('settings.skills.skillsCount', { count: subSkills.length })}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSync(sub)}
                  disabled={syncingId === sub.id}
                  className="px-2 py-1 text-xs rounded-md border border-hairline text-mute hover:bg-surface-soft disabled:opacity-50"
                >
                  {syncingId === sub.id ? t('settings.skills.syncing') : t('settings.skills.sync')}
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
                  <div key={skill.id} className="flex items-center justify-between py-1">
                    <div className="flex-1 min-w-0">
                      <span className="text-xs text-ink">{skill.name}</span>
                      {skill.description && (
                        <span className="text-[10px] text-mute ml-1 truncate">
                          {skill.description}
                        </span>
                      )}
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

      {localSkills.length > 0 && (
        <div>
          <h4 className="text-sm font-medium text-ink mb-2">{t('settings.skills.localSkills')}</h4>
          <div className="space-y-2">
            {localSkills.map((skill) => (
              <div
                key={skill.id}
                className="flex items-center justify-between border border-hairline rounded-xl px-3 py-2"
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
                  <div className="text-[10px] text-mute mt-0.5">
                    <span>{t('settings.skills.sourceLabel')}: </span>
                    <span>{t('settings.skills.sourceLocal')}</span>
                  </div>
                  {skill.validationWarnings && skill.validationWarnings.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[10px] text-warning list-disc pl-4">
                      {skill.validationWarnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="flex items-center gap-1 ml-2 shrink-0">
                  <SettingsSwitch
                    aria-label={skill.name}
                    checked={skill.enabled}
                    onClick={() => handleToggleSkill(skill)}
                  />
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
