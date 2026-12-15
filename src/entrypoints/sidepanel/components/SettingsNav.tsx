import { ChevronLeft } from 'lucide-react';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';
import type { NavMode } from '../hooks/useNavMode';
import { NavShell } from './NavShell';
import { SETTINGS_CATEGORY_GROUPS, type SettingsTabKey } from './settings/categories';

interface Props {
  mode: NavMode;
  open: boolean;
  onClose: () => void;
  activeTab: SettingsTabKey;
  onSelectTab: (tab: SettingsTabKey) => void;
  /** 返回会话：先处理待保存输入，成功后才离开设置 */
  onReturn: () => void;
}

/**
 * 设置分类导航：与会话导航共用常驻 / 抽屉外壳。
 *
 * 只负责分类切换与返回入口，不渲染具体配置；离开动作由上层统一执行
 * 手动保存校验（未保存时阻止离开），避免导航自行绕过校验。
 */
export function SettingsNav({ mode, open, onClose, activeTab, onSelectTab, onReturn }: Props) {
  const { t } = useI18n();

  return (
    <NavShell
      mode={mode}
      open={open}
      onClose={onClose}
      testId="settings-nav-shell"
      label={t('settings.title')}
      footer={
        <button
          type="button"
          data-testid="settings-return-button"
          onClick={onReturn}
          className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] text-body hover:bg-surface-card hover:text-ink transition-colors"
        >
          <ChevronLeft className="w-4 h-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
          <span className="truncate">{t('settings.returnToChat')}</span>
        </button>
      }
    >
      <nav
        aria-label={t('settings.title')}
        data-testid="settings-nav"
        className="flex-1 min-h-0 overflow-y-auto px-2 pb-2"
      >
        {SETTINGS_CATEGORY_GROUPS.map((group) => (
          <div key={group.groupKey} className="mb-1">
            <div className="px-2 pt-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-mute">
              {t(group.groupKey)}
            </div>
            {group.items.map(({ key, Icon }) => {
              const isActive = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`settings-${key}-tab`}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => onSelectTab(key)}
                  className={cn(
                    'w-full flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] font-medium transition-colors',
                    isActive
                      ? 'bg-accent-soft text-ink shadow-[inset_2px_0_0_var(--accent)]'
                      : 'text-body hover:bg-surface-card hover:text-ink',
                  )}
                >
                  <Icon
                    className={cn('w-3.5 h-3.5 shrink-0', isActive ? 'text-primary' : 'text-mute')}
                    strokeWidth={1.75}
                    aria-hidden
                  />
                  <span className="truncate">{t(`settings.tabs.${key}`)}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </NavShell>
  );
}
