import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppHeader } from '../components/AppHeader';
import type { PageTargetBinding, PageTargetPageInfo } from '@/shared/types/page-target';
import { createI18nMock } from '@/test/i18n-mock';

const currentPage: PageTargetPageInfo = {
  tabId: 2,
  windowId: 10,
  title: '映像馆 / LUMA S1',
  url: 'https://camera.example/products/s1',
  active: true,
  operable: true,
};

const target: PageTargetBinding = {
  windowId: 10,
  tabId: 3,
  url: 'https://flight.example/search',
  title: '航班查询',
  boundAt: 1,
};

function pageTargetProps(
  overrides: Partial<React.ComponentProps<typeof AppHeader>['pageTargetProps']> = {},
): React.ComponentProps<typeof AppHeader>['pageTargetProps'] {
  return {
    currentPage,
    target: null,
    verification: null,
    runTarget: null,
    isRunning: false,
    candidates: [],
    loading: false,
    errorKey: null,
    onRefresh: vi.fn(),
    onSelectTab: vi.fn(),
    onUseCurrentPage: vi.fn(),
    onLocate: vi.fn(),
    onClear: vi.fn(),
    ...overrides,
  };
}

function renderHeader(overrides: Partial<React.ComponentProps<typeof AppHeader>> = {}) {
  const props: React.ComponentProps<typeof AppHeader> = {
    isEmbedded: false,
    onEmbeddedClose: vi.fn(),
    isHome: false,
    activeTitle: '挑选相机',
    hasActiveConversation: true,
    loading: false,
    navMode: 'persistent',
    onOpenDrawer: vi.fn(),
    exportMenuOpen: false,
    setExportMenuOpen: vi.fn(),
    onExport: vi.fn(),
    pageTargetProps: pageTargetProps(),
    usage: { used: 45200, limit: 128000 },
    ...overrides,
  };
  return { props, ...render(<AppHeader {...props} />) };
}

beforeEach(() => {
  vi.stubGlobal('browser', { i18n: createI18nMock() });
});

describe('AppHeader', () => {
  it('头部展示会话标题、当前网页与定位入口', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader({
      pageTargetProps: pageTargetProps({
        target,
        verification: { status: 'valid', binding: target },
        onLocate: vi.fn(),
      }),
    });

    expect(screen.getByTestId('chat-header-title')).toHaveTextContent('挑选相机');
    expect(screen.getByTestId('chat-header-page')).toHaveTextContent('映像馆 / LUMA S1');
    // 语音入口已合并到输入区，头部不再提供麦克风按钮
    expect(screen.queryByTestId('voice-mode-button')).toBeNull();

    await user.click(screen.getByTestId('chat-header-locate'));
    expect(props.pageTargetProps.onLocate).toHaveBeenCalledOnce();
  });

  it('目标失效时定位入口禁用', () => {
    renderHeader({
      pageTargetProps: pageTargetProps({
        target,
        verification: { status: 'missing', binding: target },
      }),
    });

    expect(screen.getByTestId('chat-header-locate')).toBeDisabled();
  });

  it('头部展示标准/只读/YOLO 当前模式状态', () => {
    const standard = renderHeader();
    expect(screen.getByTestId('mode-status-standard')).toHaveTextContent('标准模式');
    expect(screen.queryByTestId('mode-status-read-only')).toBeNull();
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
    standard.unmount();

    const readOnly = renderHeader({ readOnlyMode: true });
    expect(screen.getByTestId('mode-status-read-only')).toHaveTextContent('只读模式');
    expect(screen.queryByTestId('mode-status-standard')).toBeNull();
    readOnly.unmount();

    const yolo = renderHeader({ yoloMode: true });
    expect(screen.getByTestId('mode-status-yolo')).toHaveTextContent('YOLO 模式');
    expect(screen.queryByTestId('mode-status-standard')).toBeNull();
    yolo.unmount();

    renderHeader({ readOnlyMode: true, yoloMode: true });
    expect(screen.getByTestId('mode-status-read-only')).toBeInTheDocument();
    expect(screen.getByTestId('mode-status-yolo')).toBeInTheDocument();
    expect(screen.queryByTestId('mode-status-standard')).toBeNull();
  });

  it('内嵌浮窗头部按条件展示紧凑模式徽标：只读优先于 YOLO，标准模式不展示', () => {
    const standard = renderHeader({ isEmbedded: true });
    expect(screen.queryByTestId('mode-status-standard')).toBeNull();
    expect(screen.queryByTestId('mode-status-read-only')).toBeNull();
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
    standard.unmount();

    const readOnly = renderHeader({ isEmbedded: true, readOnlyMode: true });
    expect(screen.getByTestId('mode-status-read-only')).toHaveTextContent('只读');
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
    readOnly.unmount();

    const yolo = renderHeader({ isEmbedded: true, yoloMode: true });
    expect(screen.getByTestId('mode-status-yolo')).toHaveTextContent('YOLO');
    expect(screen.queryByTestId('mode-status-read-only')).toBeNull();
    yolo.unmount();

    renderHeader({ isEmbedded: true, readOnlyMode: true, yoloMode: true });
    expect(screen.getByTestId('mode-status-read-only')).toHaveTextContent('只读');
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
  });

  it('上下文用量环唯一展示在头部，并沿用上限与数字格式', () => {
    renderHeader();

    const ring = screen.getByTestId('context-usage-ring');
    expect(ring).toHaveAttribute('aria-label', '上下文占用：45,200 / 128,000');
    expect(screen.getAllByTestId('context-usage-ring')).toHaveLength(1);
  });

  it('无有效用量或上限时隐藏用量环', () => {
    renderHeader({ usage: { used: 0, limit: 128000 } });
    expect(screen.queryByTestId('context-usage-ring')).toBeNull();
  });

  it('常驻导航时不显示抽屉按钮；抽屉模式显示并触发打开', async () => {
    const user = userEvent.setup();
    const persistent = renderHeader();
    expect(screen.queryByTestId('drawer-toggle')).toBeNull();
    persistent.unmount();

    const { props } = renderHeader({
      navMode: 'drawer',
      onOpenDrawer: vi.fn(),
    });
    await user.click(screen.getByTestId('drawer-toggle'));
    expect(props.onOpenDrawer).toHaveBeenCalledOnce();
  });

  it('非操作端展示显式接管入口，点击才触发接管；处理中禁用', async () => {
    const user = userEvent.setup();
    const onTakeControl = vi.fn();
    const first = renderHeader({
      controlProps: { canTakeControl: true, onTakeControl },
    });
    const button = screen.getByTestId('take-control-button');
    expect(button).toHaveTextContent('在此接管操作');
    await user.click(button);
    expect(onTakeControl).toHaveBeenCalledOnce();
    first.unmount();

    renderHeader({
      controlProps: { canTakeControl: true, pending: true, onTakeControl },
    });
    expect(screen.getByTestId('take-control-button')).toBeDisabled();
    expect(screen.getByTestId('take-control-button')).toHaveTextContent('正在接管...');

    // 操作端不展示接管入口
    renderHeader({ controlProps: { canTakeControl: false, onTakeControl } });
    renderHeader();
  });

  it('内嵌形态只渲染单行嵌入头部，隐藏第二行头部、上下文用量环与导出按钮', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader({
      isEmbedded: true,
      embeddedHostname: 'camera.example',
      embeddedTitle: '挑选相机',
    });

    expect(screen.getByTestId('embedded-header')).toBeInTheDocument();
    expect(screen.getByTestId('embedded-page')).toHaveTextContent('camera.example');
    expect(screen.queryByTestId('chat-header')).toBeNull();
    expect(screen.queryByTestId('chat-header-title')).toBeNull();
    expect(screen.queryByTestId('chat-header-page')).toBeNull();
    expect(screen.queryByTestId('context-usage-ring')).toBeNull();
    expect(screen.queryByTestId('export-button')).toBeNull();

    await user.click(screen.getByTestId('drawer-toggle'));
    expect(props.onOpenDrawer).toHaveBeenCalledOnce();
  });

  it('内嵌失权时在单行头部下方显示轻量接管横幅，点击才触发接管', async () => {
    const user = userEvent.setup();
    const onTakeControl = vi.fn();
    const { unmount } = renderHeader({
      isEmbedded: true,
      controlProps: { canTakeControl: true, onTakeControl },
    });

    const header = screen.getByTestId('embedded-header');
    const banner = screen.getByTestId('embedded-control-banner');
    expect(header.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const button = screen.getByTestId('take-control-button');
    expect(button).toHaveTextContent('在此接管操作');
    await user.click(button);
    expect(onTakeControl).toHaveBeenCalledOnce();
    unmount();

    renderHeader({
      isEmbedded: true,
      controlProps: { canTakeControl: true, pending: true, onTakeControl },
    });
    expect(screen.getByTestId('take-control-button')).toBeDisabled();
    expect(screen.getByTestId('take-control-button')).toHaveTextContent('正在接管...');
  });

  it('读取网页时展示加载态，不伪造当前页', () => {
    renderHeader({
      pageTargetProps: pageTargetProps({ currentPage: null, loading: true }),
    });

    expect(screen.getByTestId('chat-header-page')).toHaveTextContent('正在读取网页');
  });

  it('主界面提供原生分屏入口；内嵌形态不渲染，避免出现两个操作端', async () => {
    const user = userEvent.setup();
    const splitViewProps = {
      capability: { supported: true },
      canOpen: true,
      canExit: false,
      busy: false,
      onOpen: vi.fn(),
      onExit: vi.fn(),
    };

    const main = renderHeader({ splitViewProps });
    await user.click(screen.getByTestId('split-view-open'));
    expect(splitViewProps.onOpen).toHaveBeenCalledOnce();
    main.unmount();

    renderHeader({ isEmbedded: true, splitViewProps });
    expect(screen.queryByTestId('split-view-open')).toBeNull();
  });

  it('设置模式展示分类标题、当前网页与定位入口，并让出会话专用工具', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader({
      mode: 'settings',
      settingsTitle: '外观',
      settingsActions: <span data-testid="settings-save-slot">已保存</span>,
      pageTargetProps: pageTargetProps({
        target,
        verification: { status: 'valid', binding: target },
        onLocate: vi.fn(),
      }),
    });

    expect(screen.getByTestId('chat-header-title')).toHaveTextContent('外观');
    expect(screen.getByTestId('chat-header-page')).toHaveTextContent('映像馆 / LUMA S1');
    expect(screen.getByTestId('settings-save-slot')).toBeInTheDocument();

    // 上下文用量与导出属于会话操作，设置期间不展示
    expect(screen.queryByTestId('context-usage-ring')).toBeNull();
    expect(screen.queryByTestId('voice-mode-button')).toBeNull();
    expect(screen.queryByTestId('export-button')).toBeNull();

    await user.click(screen.getByTestId('chat-header-locate'));
    expect(props.pageTargetProps.onLocate).toHaveBeenCalledOnce();
  });

  it('内嵌设置模式头部切换为分类标题与保存操作，隐藏域名/徽标/展开，收起仍只关闭浮窗', async () => {
    const user = userEvent.setup();
    const { props } = renderHeader({
      isEmbedded: true,
      mode: 'settings',
      settingsTitle: '数据',
      settingsActions: <button data-testid="settings-save-button">保存</button>,
      embeddedTitle: '挑选相机',
      embeddedHostname: 'camera.example',
      readOnlyMode: true,
      yoloMode: true,
    });

    expect(screen.getByTestId('embedded-title')).toHaveTextContent('数据');
    expect(screen.getByTestId('settings-save-button')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('embedded-page')).toBeNull();
    expect(screen.queryByTestId('mode-status-read-only')).toBeNull();
    expect(screen.queryByTestId('mode-status-yolo')).toBeNull();
    expect(screen.queryByTestId('embedded-expand-button')).toBeNull();
    await user.click(screen.getByTestId('embedded-collapse-button'));
    expect(props.onEmbeddedClose).toHaveBeenCalledOnce();
  });
});
