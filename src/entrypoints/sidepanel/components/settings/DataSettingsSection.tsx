import { useState } from 'react';
import { exportFullSnapshot, importFullSnapshot } from '@/shared/data-transfer';
import type { ImportResult } from '@/shared/data-transfer';
import { ConversationManager } from '@/conversation';
import { Database } from '@/shared/db/database';
import { useI18n } from '../../i18n/useI18n';

/** 数据 tab：全量导出与导入（含冲突/部分失败反馈）。 */
export function DataSettingsSection() {
  const { t } = useI18n();
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  // 导出与导入各自一份错误：复用同一个状态会让导出失败被渲染成「导入失败」
  const [exportError, setExportError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokedCount, setRevokedCount] = useState<number | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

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
    </div>
  );
}
