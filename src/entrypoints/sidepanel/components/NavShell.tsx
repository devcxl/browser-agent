import type { ReactNode } from 'react';
import { motion } from 'motion/react';
import { useI18n } from '../i18n/useI18n';
import { cn } from '../utils';
import { drawerSlide, fadeFast } from '../motion';
import type { NavMode } from '../hooks/useNavMode';

interface Props {
  /** persistent：常驻左栏；drawer：浮层导航，由 open 控制 */
  mode: NavMode;
  open: boolean;
  onClose: () => void;
  /** 导航容器的测试标识（会话导航 / 设置导航各用其一） */
  testId: string;
  label: string;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * 会话与设置共用的导航外壳：品牌头部、抽屉遮罩与收起、底部固定操作区。
 *
 * 只负责布局与开合，不解读具体内容；切换内容（会话 / 设置分类）不会改变
 * 宽度断点，也不会触发焦点或网页导航。
 */
export function NavShell({ mode, open, onClose, testId, label, children, footer }: Props) {
  const { t } = useI18n();
  const isDrawer = mode === 'drawer';
  const visible = !isDrawer || open;

  return (
    <>
      {isDrawer && (
        <motion.div
          data-testid="drawer-mask"
          onClick={onClose}
          className="absolute inset-0 z-[55] bg-black/25"
          initial={false}
          animate={{ opacity: open ? 1 : 0 }}
          transition={fadeFast}
          style={{ pointerEvents: open ? 'auto' : 'none' }}
        />
      )}

      <motion.aside
        data-testid={testId}
        data-mode={mode}
        aria-hidden={isDrawer && !open ? true : undefined}
        inert={isDrawer && !open ? true : undefined}
        aria-label={label}
        className={cn(
          'shrink-0 flex flex-col bg-surface-soft',
          isDrawer
            ? 'absolute inset-y-0 left-0 z-[60] w-[280px] max-w-[86%] bg-surface-card shadow-xl'
            : 'w-[31%] min-w-[188px] max-w-[280px] border-r border-hairline',
        )}
        initial={false}
        animate={visible ? 'visible' : 'hidden'}
        variants={drawerSlide}
        style={{ pointerEvents: visible ? 'auto' : 'none' }}
      >
        {/* 品牌与抽屉收起 */}
        <div className="h-[60px] shrink-0 flex items-center gap-2.5 px-3">
          <img src="/logo-32.png" alt="" className="w-7 h-7 rounded-lg shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-tight text-ink">
            {t('app.title')}
          </span>
          {isDrawer && (
            <button
              type="button"
              data-testid="conversation-nav-close"
              onClick={onClose}
              aria-label={t('conversationNav.collapse')}
              title={t('conversationNav.collapse')}
              className="w-7 h-7 shrink-0 inline-flex items-center justify-center rounded-md text-mute hover:text-ink hover:bg-surface-soft transition-colors"
            >
              <svg
                className="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>
          )}
        </div>

        {children}

        {footer && <div className="shrink-0 border-t border-hairline p-2">{footer}</div>}
      </motion.aside>
    </>
  );
}
