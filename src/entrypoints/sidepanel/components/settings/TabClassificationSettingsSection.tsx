import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type {
  JevSettings,
  TabClassificationCategory,
  TabClassificationSettings,
} from '@/shared/types';
import { ConfigStore } from '@/shared/storage';
import {
  TAB_CLASSIFICATION_COLORS,
  TAB_CLASSIFICATION_MAX_CATEGORIES,
  TAB_CLASSIFICATION_NAME_MAX_LENGTH,
  defaultTabClassificationSettings,
  validateTabClassificationCategories,
  type TabClassificationValidationError,
} from '@/shared/tab-classification-settings';
import { useI18n } from '../../i18n/useI18n';
import { SettingsInput } from '../SettingsControls';
import { useManualSetting } from './manual-save';

interface Props {
  /** 跳转到 Jev 设置区（由设置面板统一走离开校验） */
  onOpenJevSettings?: () => void;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function validationErrorMessage(error: TabClassificationValidationError, t: Translate): string {
  switch (error.code) {
    case 'empty':
      return t('settings.tabClassification.errorEmpty');
    case 'too-many':
      return t('settings.tabClassification.errorTooMany');
    case 'empty-name':
      return t('settings.tabClassification.errorEmptyName');
    case 'name-too-long':
      return t('settings.tabClassification.errorNameTooLong');
    case 'duplicate-name':
      return t('settings.tabClassification.errorDuplicate');
    case 'invalid-color':
      return t('settings.tabClassification.errorInvalidColor');
  }
}

/**
 * 标签页分类设置区：由 Jev 配置门控。
 * 未启用 Jev 或无 API key 时只显示未启用说明与跳转入口；
 * 已启用时提供候选类别增删改（名称 + 颜色）与数据披露。
 */
export function TabClassificationSettingsSection({ onOpenJevSettings }: Props) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState(false);
  const [jevConfigured, setJevConfigured] = useState(false);
  const [settings, setSettings] = useState<TabClassificationSettings>(() =>
    defaultTabClassificationSettings(),
  );

  useEffect(() => {
    let cancelled = false;
    const store = ConfigStore.getInstance();
    Promise.all([
      store.get<JevSettings>('jevSettings'),
      store.get<TabClassificationSettings>('tabClassificationSettings'),
    ])
      .then(([jev, tab]) => {
        if (cancelled) return;
        setJevConfigured(jev.enabled === true && jev.apiKey.trim().length > 0);
        setSettings(tab);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setJevConfigured(false);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const categoriesField = useManualSetting<TabClassificationCategory[]>({
    value: settings.candidateCategories,
    normalize: (categories) => categories.map((item) => ({ ...item, name: item.name.trim() })),
    validate: (categories) => {
      const error = validateTabClassificationCategories(categories);
      return error ? validationErrorMessage(error, t) : null;
    },
    commit: async (categories) => {
      const next: TabClassificationSettings = { candidateCategories: categories };
      await ConfigStore.getInstance().set('tabClassificationSettings', next);
      setSettings(next);
    },
  });

  const categories = categoriesField.value;
  const updateCategory = (index: number, patch: Partial<TabClassificationCategory>) => {
    categoriesField.setValue((previous) =>
      previous.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
    );
  };

  return (
    <div className="max-w-xl space-y-4">
      <div>
        <h3 className="text-sm font-medium text-ink">{t('settings.tabClassification.title')}</h3>
        <p className="mt-1 text-xs leading-relaxed text-mute">
          {t('settings.tabClassification.description')}
        </p>
      </div>

      {loaded && !jevConfigured && (
        <div className="space-y-3">
          <p
            data-testid="tab-classification-disabled"
            className="rounded-lg bg-surface-soft px-3 py-2 text-xs leading-relaxed text-mute"
          >
            {t('settings.tabClassification.disabledNotice')}
          </p>
          <button
            type="button"
            data-testid="tab-classification-go-to-jev"
            onClick={() => onOpenJevSettings?.()}
            className="rounded-md border border-hairline px-3 py-1.5 text-sm text-ink hover:bg-surface-soft"
          >
            {t('settings.tabClassification.goToJev')}
          </button>
        </div>
      )}

      {loaded && jevConfigured && (
        <div className="space-y-3" data-testid="tab-classification-editor">
          <div>
            <h4 className="text-sm font-medium text-ink">
              {t('settings.tabClassification.categoriesTitle')}
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-mute">
              {t('settings.tabClassification.categoriesDescription')}
            </p>
          </div>

          <div className="space-y-2">
            {categories.map((category, index) => (
              <div
                key={index}
                data-testid={`tab-classification-row-${index}`}
                className="flex items-center gap-2"
              >
                <SettingsInput
                  compact
                  aria-label={t('settings.tabClassification.categoryName')}
                  data-testid={`tab-classification-name-${index}`}
                  maxLength={TAB_CLASSIFICATION_NAME_MAX_LENGTH}
                  value={category.name}
                  onChange={(event) => updateCategory(index, { name: event.target.value })}
                  className="min-w-0 flex-1"
                />
                <select
                  aria-label={t('settings.tabClassification.categoryColor')}
                  data-testid={`tab-classification-color-${index}`}
                  value={category.color}
                  onChange={(event) =>
                    updateCategory(index, {
                      color: event.target.value as TabClassificationCategory['color'],
                    })
                  }
                  className="shrink-0 rounded-lg border border-hairline bg-surface-card px-2.5 py-1.5 text-xs text-ink shadow-sm transition-colors hover:border-hairline-strong focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/15"
                >
                  {TAB_CLASSIFICATION_COLORS.map((color) => (
                    <option key={color} value={color}>
                      {t(`settings.tabClassification.colors.${color}`)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid={`tab-classification-remove-${index}`}
                  aria-label={t('settings.tabClassification.removeCategory')}
                  onClick={() =>
                    categoriesField.setValue((previous) =>
                      previous.filter((_, itemIndex) => itemIndex !== index),
                    )
                  }
                  className="w-7 h-7 shrink-0 inline-flex items-center justify-center rounded-md border border-hairline text-mute hover:text-danger hover:bg-danger/10 transition-colors"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.8} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="tab-classification-add"
              disabled={categories.length >= TAB_CLASSIFICATION_MAX_CATEGORIES}
              onClick={() =>
                categoriesField.setValue((previous) => [
                  ...previous,
                  {
                    name: '',
                    color:
                      TAB_CLASSIFICATION_COLORS[
                        previous.length % TAB_CLASSIFICATION_COLORS.length
                      ]!,
                  },
                ])
              }
              className="rounded-md border border-hairline px-3 py-1.5 text-sm text-ink hover:bg-surface-soft disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('settings.tabClassification.addCategory')}
            </button>
            <span className="text-xs text-mute">
              {t('settings.tabClassification.count', {
                count: categories.length,
                max: TAB_CLASSIFICATION_MAX_CATEGORIES,
              })}
            </span>
          </div>

          {categoriesField.state === 'error' && categoriesField.error && (
            <p role="alert" data-testid="tab-classification-error" className="text-xs text-danger">
              {categoriesField.error}
            </p>
          )}

          <p
            data-testid="tab-classification-data-disclosure"
            className="rounded-lg bg-surface-soft px-3 py-2 text-xs leading-relaxed text-mute"
          >
            {t('settings.tabClassification.dataDisclosure')}
          </p>
        </div>
      )}
    </div>
  );
}
