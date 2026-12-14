import type { ReactNode } from 'react';
import type { ProviderConfig, ProviderModelConfig, ReasoningEffort } from '@/shared/types';
import { useI18n } from '../i18n/useI18n';
import { SettingsCheckbox, SettingsInput, SettingsRadio } from './SettingsControls';

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'max'];

interface Props {
  draft: ProviderConfig;
  models: ProviderModelConfig[];
  discovering: boolean;
  discoveryMessage: ReactNode;
  validationMessage: string | null;
  modelsValid: boolean;
  /** 编辑已有 Provider：普通配置自动保存，不再渲染统一保存按钮 */
  autosave?: boolean;
  onBack: () => void;
  onSave: () => void;
  onDiscoverModels: () => void;
  onAddModel: () => void;
  onUpdateDraft: (patch: Partial<ProviderConfig>) => void;
  onUpdateModel: (key: string, patch: Partial<ProviderModelConfig>) => void;
  onRemoveModel: (key: string) => void;
}

/** Provider 向导的模型步骤：模型发现、参数编辑、思考等级与保存校验。 */
export function ProviderModelsStep({
  draft,
  models,
  discovering,
  discoveryMessage,
  validationMessage,
  modelsValid,
  autosave = false,
  onBack,
  onSave,
  onDiscoverModels,
  onAddModel,
  onUpdateDraft,
  onUpdateModel,
  onRemoveModel,
}: Props) {
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">
            {t('settings.provider.wizard.models.title')}
          </h3>
          <p className="text-xs text-mute mt-1">
            {t('settings.provider.wizard.models.description')}
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            onClick={onDiscoverModels}
            disabled={discovering}
            className="text-xs px-2 py-1 rounded-md border border-hairline text-mute hover:text-ink"
          >
            {discovering
              ? t('settings.provider.wizard.models.discovering')
              : t('settings.provider.wizard.models.discoverButton')}
          </button>
          <button
            type="button"
            data-testid="add-model-button"
            onClick={onAddModel}
            className="text-xs px-2 py-1 rounded-md border border-primary/40 text-primary hover:bg-primary/5"
          >
            {t('settings.provider.wizard.models.addModel')}
          </button>
        </div>
      </div>
      {discoveryMessage && <p className="text-xs text-mute">{discoveryMessage}</p>}
      {models.map((model, index) => {
        const key =
          Object.entries(draft.models ?? {}).find(([, value]) => value === model)?.[0] ?? model.id;
        const isDefault = draft.defaultModelId === model.id;
        const selectedEfforts = model.reasoningEfforts ?? [];
        return (
          <div key={`${key}-${index}`} className="border border-hairline rounded-xl p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">
                {model.name || t('settings.provider.wizard.models.newModel')}
              </span>
              <div className="flex gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-mute">
                  <SettingsRadio
                    name="default-model"
                    checked={isDefault}
                    onChange={() => onUpdateDraft({ defaultModelId: model.id })}
                  />
                  {t('settings.provider.wizard.models.defaultModel')}
                </label>
                <button
                  type="button"
                  onClick={() => onRemoveModel(key)}
                  className="text-xs text-danger"
                >
                  {t('settings.provider.wizard.models.deleteModel')}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <SettingsInput
                compact
                value={model.id}
                onChange={(event) => onUpdateModel(key, { id: event.target.value })}
                placeholder={t('settings.provider.wizard.models.idPlaceholder')}
              />
              <SettingsInput
                compact
                value={model.name}
                onChange={(event) => onUpdateModel(key, { name: event.target.value })}
                placeholder={t('settings.provider.wizard.models.namePlaceholder')}
              />
              <SettingsInput
                compact
                type="number"
                value={model.limit?.context ?? ''}
                onChange={(event) =>
                  onUpdateModel(key, {
                    limit: { ...model.limit, context: Number(event.target.value) },
                  })
                }
                placeholder={t('settings.provider.wizard.models.contextPlaceholder')}
              />
              <SettingsInput
                compact
                type="number"
                value={model.limit?.output ?? ''}
                onChange={(event) =>
                  onUpdateModel(key, {
                    limit: { ...model.limit, output: Number(event.target.value) },
                  })
                }
                placeholder={t('settings.provider.wizard.models.maxOutputPlaceholder')}
              />
              <SettingsInput
                compact
                type="number"
                value={model.defaults?.maxOutputTokens ?? ''}
                onChange={(event) =>
                  onUpdateModel(key, {
                    defaults: {
                      ...model.defaults,
                      maxOutputTokens: Number(event.target.value),
                    },
                  })
                }
                placeholder={t('settings.provider.wizard.models.defaultOutputPlaceholder')}
              />
              <SettingsInput
                compact
                type="number"
                step="0.1"
                value={model.defaults?.temperature ?? ''}
                onChange={(event) =>
                  onUpdateModel(key, {
                    defaults: { ...model.defaults, temperature: Number(event.target.value) },
                  })
                }
                placeholder={t('settings.provider.wizard.models.temperaturePlaceholder')}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-mute">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <SettingsCheckbox
                  checked={model.tool_call ?? false}
                  onChange={(event) => onUpdateModel(key, { tool_call: event.target.checked })}
                />
                {t('settings.provider.wizard.models.supportsTools')}
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <SettingsCheckbox
                  checked={model.reasoning ?? false}
                  onChange={(event) =>
                    onUpdateModel(key, {
                      reasoning: event.target.checked,
                      reasoningEfforts: event.target.checked ? selectedEfforts : [],
                      defaultReasoningEffort: event.target.checked
                        ? model.defaultReasoningEffort
                        : undefined,
                    })
                  }
                />
                {t('settings.provider.wizard.models.supportsReasoning')}
              </label>
              {model.reasoning &&
                EFFORTS.map((effort) => (
                  <label key={effort} className="inline-flex cursor-pointer items-center gap-1.5">
                    <SettingsCheckbox
                      checked={selectedEfforts.includes(effort)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...selectedEfforts, effort]
                          : selectedEfforts.filter((item) => item !== effort);
                        // 当前默认值被取消勾选时，退回剩余选项的首项（可能为空 → 清除默认值）
                        const currentDefault = model.defaultReasoningEffort;
                        const keepDefault =
                          currentDefault !== undefined && next.includes(currentDefault);
                        onUpdateModel(key, {
                          reasoningEfforts: next,
                          defaultReasoningEffort: keepDefault ? currentDefault : next[0],
                        });
                      }}
                    />
                    {t(`settings.agent.reasoningOptions.${effort}`)}
                  </label>
                ))}
            </div>
          </div>
        );
      })}
      {!models.length && (
        <p className="text-sm text-mute text-center py-4">
          {t('settings.provider.wizard.models.noValidModels')}
        </p>
      )}
      {validationMessage && <p className="text-xs text-danger">{validationMessage}</p>}
      <div className="flex justify-between pt-2">
        <button
          type="button"
          onClick={onBack}
          className="px-3 py-2 text-sm text-mute hover:text-ink"
        >
          {t('settings.provider.wizard.models.back')}
        </button>
        {!autosave && (
          <button
            type="button"
            data-testid="save-provider-button"
            disabled={!modelsValid}
            onClick={onSave}
            className="px-4 py-2 text-sm rounded-lg bg-primary text-on-primary disabled:bg-hairline-soft disabled:text-mute"
          >
            {t('settings.provider.wizard.models.save')}
          </button>
        )}
      </div>
    </div>
  );
}
