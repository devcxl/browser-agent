import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AgentStatusLine,
  resolveStatusLine,
  type AgentStatusLineInput,
  type AgentStatusLineModel,
} from '../components/AgentStatusLine';
import { EmbeddedHeader } from '../components/EmbeddedHeader';
import { mockBrowserStorage } from './test-utils';

beforeEach(() => {
  mockBrowserStorage();
});

function input(overrides: Partial<AgentStatusLineInput> = {}): AgentStatusLineInput {
  return {
    status: 'running',
    isOtherConversationRunning: false,
    hasControl: true,
    hasConfirmRequest: false,
    hasDataGrantRequest: false,
    hasHandoverRequest: false,
    hasPendingReviewPlan: false,
    ...overrides,
  };
}

function model(overrides: Partial<AgentStatusLineModel> = {}): AgentStatusLineModel {
  return {
    textKey: 'statusLine.running',
    botState: 'working',
    action: null,
    ...overrides,
  };
}

describe('resolveStatusLine', () => {
  it('idle 不占状态行', () => {
    expect(resolveStatusLine(input({ status: 'idle' }))).toBeNull();
  });

  it('running / streaming 复用六态映射并展示对应短句', () => {
    expect(resolveStatusLine(input({ status: 'running' }))).toEqual({
      textKey: 'statusLine.running',
      botState: 'working',
      action: null,
    });
    expect(resolveStatusLine(input({ status: 'streaming' }))).toEqual({
      textKey: 'statusLine.streaming',
      botState: 'thinking',
      action: null,
    });
  });

  it('运行属于其他会话时只提示返回，不挂到当前会话', () => {
    const resolved = resolveStatusLine(
      input({
        status: 'waitingConfirmation',
        isOtherConversationRunning: true,
        hasConfirmRequest: true,
      }),
    );
    expect(resolved).toEqual({
      textKey: 'statusLine.otherRunning',
      botState: 'listening',
      action: 'return',
    });
  });

  it('waitingConfirmation 按当前有效请求区分文案，对应弹窗可见时不重复显示', () => {
    expect(
      resolveStatusLine(
        input({
          status: 'waitingConfirmation',
          hasControl: true,
          hasConfirmRequest: true,
        }),
      ),
    ).toBeNull();
    expect(
      resolveStatusLine(
        input({
          status: 'waitingConfirmation',
          hasControl: true,
          hasDataGrantRequest: true,
        }),
      ),
    ).toBeNull();

    expect(
      resolveStatusLine(
        input({
          status: 'waitingConfirmation',
          hasControl: false,
          hasConfirmRequest: true,
        }),
      ),
    ).toEqual({
      textKey: 'statusLine.confirmAction',
      botState: 'listening',
      action: null,
    });
    expect(
      resolveStatusLine(
        input({
          status: 'waitingConfirmation',
          hasControl: false,
          hasDataGrantRequest: true,
        }),
      ),
    ).toEqual({
      textKey: 'statusLine.confirmDataGrant',
      botState: 'listening',
      action: null,
    });
    expect(resolveStatusLine(input({ status: 'waitingConfirmation' }))).toEqual({
      textKey: 'sidebar.status.waitingConfirmation',
      botState: 'listening',
      action: null,
    });
  });

  it('planReview 仅在有待审阅计划时提供定位入口', () => {
    expect(resolveStatusLine(input({ status: 'planReview' }))).toBeNull();
    expect(resolveStatusLine(input({ status: 'planReview', hasPendingReviewPlan: true }))).toEqual({
      textKey: 'statusLine.planReview',
      botState: 'listening',
      action: 'plan',
    });
  });

  it('waitingHandover 在接管卡可见时不重复显示，否则提示网页完成', () => {
    expect(
      resolveStatusLine(
        input({
          status: 'waitingHandover',
          hasControl: true,
          hasHandoverRequest: true,
        }),
      ),
    ).toBeNull();
    expect(
      resolveStatusLine(
        input({
          status: 'waitingHandover',
          hasControl: false,
          hasHandoverRequest: true,
        }),
      ),
    ).toEqual({
      textKey: 'statusLine.waitingHandover',
      botState: 'listening',
      action: 'handover',
    });
  });
});

describe('AgentStatusLine', () => {
  it('侧边栏展示状态短句与头像映射状态', () => {
    render(<AgentStatusLine model={model()} />);

    const line = screen.getByTestId('agent-status-line');
    expect(line).toHaveAttribute('data-variant', 'sidebar');
    expect(line).toHaveAttribute('data-bot-state', 'working');
    expect(line).toHaveTextContent('正在处理');
  });

  it('计划入口只定位原卡，不提供批准动作', async () => {
    const onLocatePlan = vi.fn();
    render(
      <AgentStatusLine
        model={model({ textKey: 'statusLine.planReview', botState: 'listening', action: 'plan' })}
        onLocatePlan={onLocatePlan}
      />,
    );

    const button = screen.getByRole('button', { name: '请审阅计划 · 查看计划' });
    await userEvent.click(button);

    expect(onLocatePlan).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('plan-approve')).toBeNull();
  });

  it('返回其他会话与进入接管卡入口可点击', async () => {
    const onReturn = vi.fn();
    const { unmount } = render(
      <AgentStatusLine
        model={model({
          textKey: 'statusLine.otherRunning',
          botState: 'working',
          action: 'return',
        })}
        onReturnToRunningConversation={onReturn}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '另一会话正在运行 · 返回查看' }));
    expect(onReturn).toHaveBeenCalledOnce();
    unmount();

    const onLocateHandover = vi.fn();
    render(
      <AgentStatusLine
        model={model({
          textKey: 'statusLine.waitingHandover',
          botState: 'listening',
          action: 'handover',
        })}
        onLocateHandover={onLocateHandover}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: '请在网页上完成此步骤' }));
    expect(onLocateHandover).toHaveBeenCalledOnce();
  });

  it('嵌入头部内展示紧凑状态行并保持当前网页在空闲时可见', () => {
    const { unmount } = render(
      <EmbeddedHeader
        title="挑选相机"
        hostname="camera.example"
        statusLine={
          <AgentStatusLine
            variant="embedded"
            model={model({ textKey: 'statusLine.streaming', botState: 'thinking' })}
          />
        }
      />,
    );
    const line = screen.getByTestId('agent-status-line');
    expect(line).toHaveAttribute('data-variant', 'embedded');
    expect(line).toHaveTextContent('正在生成回复');
    expect(screen.queryByTestId('embedded-page')).toBeNull();
    unmount();

    render(<EmbeddedHeader title="挑选相机" hostname="camera.example" />);
    expect(screen.getByTestId('embedded-page')).toHaveTextContent('当前网页：camera.example');
  });
});
