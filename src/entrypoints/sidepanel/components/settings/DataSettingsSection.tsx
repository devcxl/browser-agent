import { useEffect, useRef, useState } from 'react';
import { exportFullSnapshot, importFullSnapshot } from '@/shared/data-transfer';
import type { ImportResult } from '@/shared/data-transfer';
import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';
import { ConfigStore } from '@/shared/storage';
import { DEFAULT_SITE_POLICY, normalizeSitePolicy } from '@/shared/site-policy';
import type { SitePolicy, SitePolicyDecision } from '@/shared/types';
import type { WebMcpSettings } from '@/shared/types';
import { DEFAULT_WEBMCP_SETTINGS, normalizeWebMcpOrigin } from '@/shared/webmcp-settings';
import { useI18n } from '../../i18n/useI18n';
import { SettingsSaveStatus, useSettingSave } from './auto-save';

const SITE_POLICY_LABEL_KEYS: Record<SitePolicyDecision, string> = {
  allow: 'data.sitePolicyAllow',
  ask: 'data.sitePolicyAsk',
  block: 'data.sitePolicyBlock',
};

/** 数据 tab：全量导出与导入（含冲突/部分失败反馈）。 */
export function DataSettingsSection() {
  const { t } = useI18n();
  const webmcpSaver = useSettingSave();
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  // 导出与导入各自一份错误：复用同一个状态会让导出失败被渲染成「导入失败」
  const [exportError, setExportError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokedCount, setRevokedCount] = useState<number | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [webmcp, setWebmcp] = useState<WebMcpSettings>(DEFAULT_WEBMCP_SETTINGS);
  const webmcpRef = useRef(webmcp);
  const [webmcpOrigin, setWebmcpOrigin] = useState('');
  const [webmcpError, setWebmcpError] = useState<string | null>(null);
  const [sitePolicy, setSitePolicy] = useState<SitePolicy>(DEFAULT_SITE_POLICY);
  const [sitePolicyError, setSitePolicyError] = useState<string | null>(null);

  const replaceWebMcp = (next: WebMcpSettings) => {
    webmcpRef.current = next;
    setWebmcp(next);
  };

  useEffect(() => {
    let cancelled = false;
    ConfigStore.getInstance()
      .get<WebMcpSettings>('webmcpSettings')
      .then((settings) => {
        if (!cancelled) {
          webmcpRef.current = settings;
          setWebmcp(settings);
        }
      })
      .catch((err) => {
        if (!cancelled) setWebmcpError(err instanceof Error ? err.message : String(err));
      });
    ConfigStore.getInstance()
      .get<SitePolicy>('sitePolicy')
      .then((policy) => {
        if (!cancelled) setSitePolicy(normalizeSitePolicy(policy));
      })
      .catch((err) => {
        if (!cancelled) setSitePolicyError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const reloadSitePolicy = async (): Promise<SitePolicy> =>
    normalizeSitePolicy(await ConfigStore.getInstance().get<SitePolicy>('sitePolicy'));

  // 读改写串行化：连续删除/清空时避免后一次写入覆盖前一次结果。
  const siteMutationQueue = useRef<Promise<void>>(Promise.resolve());

  /**
   * 单条变更前重新读取最新策略：设置页与确认弹窗共用同一 key，
   * 基于挂载快照整体覆盖会丢失另一入口刚写入的站点。
   */
  const mutateSitePolicy = (mutate: (policy: SitePolicy) => SitePolicy): Promise<void> => {
    const task = siteMutationQueue.current.then(async () => {
      setSitePolicyError(null);
      try {
        const next = mutate(await reloadSitePolicy());
        setSitePolicy(next);
        await ConfigStore.getInstance().set('sitePolicy', next);
      } catch (err) {
        // 写入失败：回到存储中的真实状态，避免 UI 显示已生效。
        try {
          setSitePolicy(await reloadSitePolicy());
        } catch {
          // 读取也失败时保留乐观状态，至少错误提示可见。
        }
        setSitePolicyError(err instanceof Error ? err.message : String(err));
      }
    });
    siteMutationQueue.current = task.catch(() => {});
    return task;
  };

  const removeSitePolicy = (key: string) => {
    void mutateSitePolicy((policy) => {
      const sites = { ...policy.sites };
      delete sites[key];
      return { version: 1, sites };
    });
  };

  const clearSitePolicy = () => {
    void mutateSitePolicy(() => ({ version: 1, sites: {} }));
  };

  const saveWebMcp = (next: WebMcpSettings): Promise<boolean> => {
    replaceWebMcp(next);
    setWebmcpError(null);
    return webmcpSaver.save(async () => {
      await ConfigStore.getInstance().set('webmcpSettings', next);
    });
  };

  const discardWebMcp = () => {
    webmcpSaver.discard();
    void webmcpSaver.flush().then(() =>
      ConfigStore.getInstance()
        .get<WebMcpSettings>('webmcpSettings')
        .then((stored) => replaceWebMcp(stored))
        .catch((err) => setWebmcpError(err instanceof Error ? err.message : String(err))),
    );
  };

  const addWebMcpOrigin = async () => {
    const origin = normalizeWebMcpOrigin(webmcpOrigin);
    if (!origin) {
      setWebmcpError(t('data.webmcpInvalidOrigin'));
      return;
    }
    if (webmcpRef.current.allowedOrigins.includes(origin)) {
      setWebmcpError(t('data.webmcpDuplicate'));
      return;
    }
    const saved = await saveWebMcp({
      ...webmcpRef.current,
      allowedOrigins: [...webmcpRef.current.allowedOrigins, origin],
    });
    // 写入失败时保留输入，便于重试或放弃
    if (saved) setWebmcpOrigin('');
  };

  const removeWebMcpOrigin = (origin: string) => {
    void saveWebMcp({
      ...webmcpRef.current,
      allowedOrigins: webmcpRef.current.allowedOrigins.filter((item) => item !== origin),
    });
  };

  const handleExportAll = async () => {
    try {
      setExportError(null);
      await exportFullSnapshot();
    } catch (err) {
      // 非 Error 拒绝（字符串/对象）也要有反馈：空 message 会被当作「没有错误」而静默
      const detail = err instanceof Error ? err.message : String(err ?? '');
      setExportError(detail || 'unknown');
    }
  };

  const handleRevokeGrants = async () => {
    setRevoking(true);
    setRevokeError(null);
    setRevokedCount(null);
    try {
      const manager = new ConversationManager(Database.getInstance());
      const conversations = await manager.list();
      let count = 0;
      for (const conversation of conversations) {
        if (
          conversation.sensitiveDataGrants &&
          Object.keys(conversation.sensitiveDataGrants).length > 0
        ) {
          await manager.update(conversation.id, { sensitiveDataGrants: {} });
          count++;
        }
      }
      setRevokedCount(count);
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : String(err));
    } finally {
      setRevoking(false);
    }
  };

  const handleImportFile = async (file: File) => {
    setImporting(true);
    setImportResult(null);
    setImportError(null);
    try {
      const result = await importFullSnapshot(await file.text());
      setImportResult(result);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="max-w-xl space-y-4">
      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <h3 className="text-sm font-medium text-ink">{t('data_exportAll')}</h3>
        <p className="text-xs leading-relaxed text-mute">{t('data_exportAllDesc')}</p>
        <button
          type="button"
          data-testid="export-all-button"
          onClick={handleExportAll}
          className="rounded-md bg-primary px-3 py-1.5 text-sm text-on-primary hover:bg-primary-active"
        >
          {t('data_exportAll')}
        </button>
        {exportError && (
          <p role="alert" data-testid="export-error" className="text-xs text-danger">
            {t('data_exportFailed')}: {exportError}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <h3 className="text-sm font-medium text-ink">{t('data_import')}</h3>
        <p className="text-xs leading-relaxed text-mute">{t('data_importDesc')}</p>
        <label
          data-testid="import-label"
          className="inline-block cursor-pointer rounded-md border border-hairline px-3 py-1.5 text-sm text-mute hover:bg-surface-soft"
        >
          {importing ? t('data_importing') : t('data_pickFile')}
          <input
            type="file"
            accept="application/json,.json"
            data-testid="import-file-input"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportFile(file);
              e.target.value = '';
            }}
          />
        </label>
        {importResult && (
          <p role="status" data-testid="import-result" className="text-xs text-success">
            {t('data_importDone', {
              c: importResult.conversations,
              m: importResult.messages,
              k: importResult.settingsKeys.length,
            })}
          </p>
        )}
        {importResult?.conflicts &&
          importResult.conflicts.conversations.length + importResult.conflicts.messages.length >
            0 && (
            <p data-testid="import-conflicts" className="text-xs text-warning">
              {t('data_importConflicts', {
                c: importResult.conflicts.conversations.length,
                m: importResult.conflicts.messages.length,
              })}
            </p>
          )}
        {importResult?.settingsError && (
          <p role="alert" data-testid="import-partial" className="text-xs text-warning">
            {t('data_importPartial', { error: importResult.settingsError })}
          </p>
        )}
        {importError && (
          <p role="alert" data-testid="import-error" className="text-xs text-danger">
            {t('data_importFailed')}: {importError}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <h3 className="text-sm font-medium text-ink">{t('data.revokeGrants')}</h3>
        <p className="text-xs leading-relaxed text-mute">{t('data.revokeGrantsDesc')}</p>
        <button
          type="button"
          data-testid="revoke-grants-button"
          onClick={handleRevokeGrants}
          disabled={revoking}
          className="rounded-md border border-hairline px-3 py-1.5 text-sm text-mute hover:bg-surface-soft disabled:opacity-50"
        >
          {t('data.revokeGrantsButton')}
        </button>
        {revokedCount !== null && (
          <p role="status" data-testid="revoke-grants-result" className="text-xs text-success">
            {revokedCount === 0
              ? t('data.revokeGrantsNone')
              : t('data.revokeGrantsDone', { count: revokedCount })}
          </p>
        )}
        {revokeError && (
          <p role="alert" data-testid="revoke-grants-error" className="text-xs text-danger">
            {revokeError}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-ink">{t('data.sitePolicyTitle')}</h3>
          <button
            type="button"
            data-testid="site-policy-clear"
            onClick={clearSitePolicy}
            disabled={Object.keys(sitePolicy.sites).length === 0}
            className="rounded-md border border-hairline px-2.5 py-1 text-[11px] text-mute hover:bg-surface-soft disabled:opacity-50"
          >
            {t('data.sitePolicyClear')}
          </button>
        </div>
        <p className="text-xs leading-relaxed text-mute">{t('data.sitePolicyDesc')}</p>
        <p
          data-testid="site-policy-sensitive-hint"
          className="text-[11px] leading-relaxed text-mute"
        >
          {t('data.sitePolicySensitiveHint')}
        </p>
        {Object.keys(sitePolicy.sites).length === 0 ? (
          <p data-testid="site-policy-empty" className="text-xs text-mute">
            {t('data.sitePolicyEmpty')}
          </p>
        ) : (
          <ul data-testid="site-policy-list" className="space-y-1">
            {Object.entries(sitePolicy.sites).map(([key, entry], index) => (
              <li
                key={key}
                data-testid={`site-policy-item-${index}`}
                className="flex items-center justify-between gap-2 rounded-md border border-hairline px-2.5 py-1.5"
              >
                <div className="min-w-0 space-y-0.5">
                  <code className="block truncate font-mono text-[11px] text-ink">{key}</code>
                  <p className="text-[11px] text-mute">
                    {t('data.sitePolicyRead')}: {t(SITE_POLICY_LABEL_KEYS[entry.read])} ·{' '}
                    {t('data.sitePolicyAct')}: {t(SITE_POLICY_LABEL_KEYS[entry.act])}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={`site-policy-remove-${index}`}
                  onClick={() => removeSitePolicy(key)}
                  className="shrink-0 text-[11px] text-danger hover:underline"
                >
                  {t('data.sitePolicyRemove')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {sitePolicyError && (
          <p role="alert" data-testid="site-policy-error" className="text-xs text-danger">
            {sitePolicyError}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-hairline p-4 space-y-3">
        <h3 className="text-sm font-medium text-ink">{t('data.webmcpTitle')}</h3>
        <p className="text-xs leading-relaxed text-mute">{t('data.webmcpDesc')}</p>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-mute">
          <input
            type="checkbox"
            data-testid="webmcp-enabled"
            checked={webmcp.enabled}
            onChange={() =>
              void saveWebMcp({
                ...webmcpRef.current,
                enabled: !webmcpRef.current.enabled,
              })
            }
            className="accent-primary"
          />
          {t('data.webmcpEnable')}
        </label>
        <div className="space-y-2">
          <p className="text-[11px] font-medium text-mute">{t('data.webmcpAllowedOrigins')}</p>
          <div className="flex gap-2">
            <input
              data-testid="webmcp-origin-input"
              value={webmcpOrigin}
              onChange={(event) => setWebmcpOrigin(event.target.value)}
              placeholder={t('data.webmcpOriginPlaceholder')}
              className="min-w-0 flex-1 rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-xs text-ink outline-none focus:border-primary"
            />
            <button
              type="button"
              data-testid="webmcp-origin-add"
              onClick={() => void addWebMcpOrigin()}
              className="rounded-md border border-hairline px-3 py-1.5 text-xs text-mute hover:bg-surface-soft"
            >
              {t('data.webmcpAdd')}
            </button>
          </div>
          {webmcp.allowedOrigins.length === 0 ? (
            <p data-testid="webmcp-empty" className="text-xs text-mute">
              {t('data.webmcpEmpty')}
            </p>
          ) : (
            <ul className="space-y-1">
              {webmcp.allowedOrigins.map((origin, index) => (
                <li
                  key={origin}
                  className="flex items-center justify-between gap-2 rounded-md border border-hairline px-2.5 py-1.5"
                >
                  <code className="truncate font-mono text-[11px] text-ink">{origin}</code>
                  <button
                    type="button"
                    data-testid={`webmcp-remove-${index}`}
                    onClick={() => removeWebMcpOrigin(origin)}
                    className="shrink-0 text-[11px] text-danger hover:underline"
                  >
                    {t('data.webmcpRemove')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {webmcpError && (
          <p role="alert" data-testid="webmcp-error" className="text-xs text-danger">
            {webmcpError}
          </p>
        )}
        <SettingsSaveStatus
          state={webmcpSaver.state}
          error={webmcpSaver.error}
          onRetry={() => void webmcpSaver.retry()}
          onDiscard={discardWebMcp}
          testId="webmcp-save-status"
        />
        <p className="text-[11px] leading-relaxed text-mute">{t('data.webmcpHint')}</p>
      </div>
    </div>
  );
}
