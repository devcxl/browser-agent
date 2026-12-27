import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MessageBubble } from '../components/MessageBubble';
import { mockBrowserStorage } from './test-utils';
import type { UIMessage } from '../types';

function wrappedRender(ui: React.ReactElement) {
  return render(ui);
}

beforeEach(() => {
  mockBrowserStorage();
});

describe('MessageBubble', () => {
  it('wrappedRenders user message right-aligned', () => {
    const msg: UIMessage = {
      id: '1',
      role: 'user',
      content: 'hello',
      timestamp: Date.now(),
      status: 'complete',
    };

    const { container } = wrappedRender(<MessageBubble message={msg} />);
    // The outer flex container has justify-end for user
    const outer = container.firstChild as HTMLElement;
    expect(outer.className).toContain('justify-end');
    expect(screen.getByText('hello')).toBeDefined();
  });

  it('wrappedRenders assistant message left-aligned', () => {
    const msg: UIMessage = {
      id: '2',
      role: 'assistant',
      content: 'response',
      timestamp: Date.now(),
      status: 'complete',
    };

    const { container } = wrappedRender(<MessageBubble message={msg} />);
    const outer = container.firstChild as HTMLElement;
    expect(outer.className).toContain('justify-start');
    expect(screen.getByText('response')).toBeDefined();
  });

  it('shows cursor for streaming message', () => {
    const msg: UIMessage = {
      id: '3',
      role: 'assistant',
      content: 'streaming...',
      timestamp: Date.now(),
      status: 'streaming',
    };

    wrappedRender(<MessageBubble message={msg} />);
    expect(screen.getByText('streaming...')).toBeDefined();
    // Cursor indicator: should have an animate-pulse element
    const cursor = document.querySelector('.animate-pulse');
    expect(cursor).toBeDefined();
  });

  it('wrappedRenders tool message with toolCallDisplay using ToolCallCard', () => {
    const msg: UIMessage = {
      id: '4',
      role: 'tool',
      content: 'tabs_query',
      timestamp: Date.now(),
      toolCallDisplay: {
        id: 'tc-1',
        name: 'tabs_query',
        params: { url: 'example.com' },
        status: 'success',
        riskLevel: 'low',
        confirmed: true,
      },
    };

    wrappedRender(<MessageBubble message={msg} />);
    expect(screen.getByText('tabs_query')).toBeDefined();
  });

  it('wrappedRenders tool message without toolCallDisplay in compact style', () => {
    const msg: UIMessage = {
      id: '5',
      role: 'tool',
      content: 'Tool executed',
      timestamp: Date.now(),
    };

    const { container } = wrappedRender(<MessageBubble message={msg} />);
    const outer = container.firstChild as HTMLElement;
    expect(outer.className).toContain('justify-center');
    expect(screen.getByText('Tool executed')).toBeDefined();
  });

  // === Markdown 渲染 ===
  describe('assistant markdown 渲染', () => {
    it('渲染标题为 h2', () => {
      const msg: UIMessage = {
        id: 'm1',
        role: 'assistant',
        content: '## 标题',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('h2')).toBeDefined();
    });

    it('渲染代码块为 pre>code', () => {
      const msg: UIMessage = {
        id: 'm2',
        role: 'assistant',
        content: '```js\nconsole.log(1)\n```',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('pre')).toBeDefined();
      expect(container.querySelector('pre')?.querySelector('code')).toBeDefined();
    });

    it('渲染行内代码为 code', () => {
      const msg: UIMessage = {
        id: 'm3',
        role: 'assistant',
        content: '使用 `time_get` 获取时间',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('code')).toBeDefined();
    });

    it('渲染无序列表', () => {
      const msg: UIMessage = {
        id: 'm4',
        role: 'assistant',
        content: '- 项目一\n- 项目二',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('ul')).toBeDefined();
      expect(container.querySelectorAll('li')).toHaveLength(2);
    });

    it('渲染链接为 <a> 且带 safe 协议', () => {
      const msg: UIMessage = {
        id: 'm5',
        role: 'assistant',
        content: '[示例](https://example.com)',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      const link = container.querySelector('a');
      expect(link).toBeDefined();
      expect(link?.getAttribute('href')).toBe('https://example.com');
    });

    it('拦截 javascript: 链接（不渲染为可点击 href）', () => {
      const msg: UIMessage = {
        id: 'm6',
        role: 'assistant',
        content: '[恶意](javascript:alert(1))',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      const link = container.querySelector('a');
      // href 不应是 javascript: 协议
      const href = link?.getAttribute('href') ?? '';
      expect(href).not.toContain('javascript:');
    });

    it('不渲染原始 HTML（XSS 防护）', () => {
      const msg: UIMessage = {
        id: 'm7',
        role: 'assistant',
        content: '<script>alert(1)</script>',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('script')).toBeNull();
    });

    it('user 消息不做 markdown 渲染（纯文本，含 # 不变标题）', () => {
      const msg: UIMessage = {
        id: 'm8',
        role: 'user',
        content: '## 不是标题',
        timestamp: Date.now(),
        status: 'complete',
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('h2')).toBeNull();
      expect(screen.getByText('## 不是标题')).toBeDefined();
    });
  });

  // === SDK parts 格式测试 ===
  describe('AI SDK parts 格式', () => {
    it('从 text part 渲染文本内容', () => {
      const msg: UIMessage = {
        id: 'sdk-1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Hello from SDK' }],
        timestamp: Date.now(),
      };
      wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByText('Hello from SDK')).toBeDefined();
    });

    it('从 reasoning part 渲染推理内容', () => {
      const msg: UIMessage = {
        id: 'sdk-2',
        role: 'assistant',
        parts: [{ type: 'reasoning', text: 'Let me think...' }],
        timestamp: Date.now(),
      };
      wrappedRender(<MessageBubble message={msg} />);
      // 推理默认折叠，展开按钮显示翻译后的文本
      expect(screen.getByText('查看思考过程')).toBeDefined();
    });

    it('从 dynamic-tool part 渲染工具调用卡片', () => {
      const msg: UIMessage = {
        id: 'sdk-3',
        role: 'assistant',
        parts: [
          {
            type: 'dynamic-tool',
            toolCallId: 'tc-1',
            toolName: 'tabs_query',
            state: 'output-available',
            input: { url: 'example.com' },
            output: { count: 3 },
          } as any,
        ],
        timestamp: Date.now(),
      };
      wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByText('tabs_query')).toBeDefined();
      expect(screen.getByText('output-available')).toBeDefined();
    });

    it('streaming 时显示光标（text part state=streaming）', () => {
      const msg: UIMessage = {
        id: 'sdk-4',
        role: 'assistant',
        parts: [{ type: 'text', text: 'streaming...', state: 'streaming' }],
        timestamp: Date.now(),
      };
      wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByText('streaming...')).toBeDefined();
      const cursor = document.querySelector('.animate-pulse');
      expect(cursor).toBeDefined();
    });

    it('多个 text part 拼接为一段文本', () => {
      const msg: UIMessage = {
        id: 'sdk-5',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'Part 1 ' },
          { type: 'text', text: 'Part 2' },
        ],
        timestamp: Date.now(),
      };
      wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByText('Part 1 Part 2')).toBeDefined();
    });

    it('user 消息 with parts 纯文本渲染（不做 markdown）', () => {
      const msg: UIMessage = {
        id: 'sdk-6',
        role: 'user',
        parts: [{ type: 'text', text: '## 不是标题' }],
        timestamp: Date.now(),
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(container.querySelector('h2')).toBeNull();
      expect(screen.getByText('## 不是标题')).toBeDefined();
    });

    it('工具调用失败状态显示 error 图标', () => {
      const msg: UIMessage = {
        id: 'sdk-7',
        role: 'assistant',
        parts: [
          {
            type: 'dynamic-tool',
            toolCallId: 'tc-err',
            toolName: 'bad_tool',
            state: 'output-error',
            input: {},
            errorText: 'Something went wrong',
          } as any,
        ],
        timestamp: Date.now(),
      };
      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByText('bad_tool')).toBeDefined();
      // error 状态显示危险色状态点
      expect(container.querySelector('.bg-danger')).toBeDefined();
    });
  });

  // === 对话显示详细度 ===
  describe('对话显示详细度', () => {
    function detailMessage(): UIMessage {
      return {
        id: 'detail-1',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: '内部推理内容' },
          { type: 'text', text: '最终回复' },
          {
            type: 'dynamic-tool',
            toolCallId: 'detail-tool-1',
            toolName: 'tabs_query',
            state: 'output-available',
            input: { active: true },
            output: { count: 2 },
          },
        ] as any,
        timestamp: Date.now(),
      };
    }

    it('minimal 只展示回复，隐藏工具与思考过程', () => {
      wrappedRender(<MessageBubble message={detailMessage()} detailLevel="minimal" />);
      expect(screen.getByText('最终回复')).toBeDefined();
      expect(screen.queryByText('tabs_query')).toBeNull();
      expect(screen.queryByText('查看思考过程')).toBeNull();
      expect(screen.queryByText('内部推理内容')).toBeNull();
    });

    it('standard 展示工具操作，思考过程默认折叠', () => {
      wrappedRender(<MessageBubble message={detailMessage()} detailLevel="standard" />);
      expect(screen.getByText('tabs_query')).toBeDefined();
      expect(screen.getByText('查看思考过程')).toBeDefined();
      expect(screen.queryByText('内部推理内容')).toBeNull();
    });

    it('detailed 默认展开思考过程', () => {
      wrappedRender(<MessageBubble message={detailMessage()} detailLevel="detailed" />);
      expect(screen.getByText('内部推理内容')).toBeDefined();
      expect(screen.getByText('收起思考过程')).toBeDefined();
    });

    it('minimal 隐藏旧格式工具消息', () => {
      const msg: UIMessage = {
        id: 'detail-legacy-tool',
        role: 'tool',
        content: 'tabs_query',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'detail-legacy-tool',
          name: 'tabs_query',
          params: {},
          status: 'success',
          riskLevel: 'low',
          confirmed: true,
        },
      };
      const { container } = wrappedRender(<MessageBubble message={msg} detailLevel="minimal" />);
      expect(container.textContent).toBe('');
    });

    it('minimal 保留来源入口、摘要统计与异常提示', () => {
      const msg: UIMessage = {
        id: 'detail-minimal-keep',
        role: 'assistant',
        parts: [
          { type: 'reasoning', text: '内部推理内容' },
          { type: 'text', text: '最终回复' },
          {
            type: 'dynamic-tool',
            toolCallId: 'detail-tool-2',
            toolName: 'tabs_query',
            state: 'output-available',
            input: {},
            output: {},
          },
        ] as any,
        sources: [{ ref: 1, url: 'https://a.test/', title: 'A 页面' }],
        runStatus: 'resultUnknown',
        runSummary: {
          steps: 2,
          durationMs: 800,
          toolCalls: 1,
          failures: 1,
          changes: 0,
          handovers: 0,
          outcome: 'complete',
          timeline: [{ toolName: 'tabs_query', riskLevel: 'low', status: 'success' }],
        },
        timestamp: Date.now(),
      };
      wrappedRender(<MessageBubble message={msg} detailLevel="minimal" />);

      expect(screen.getByText('最终回复')).toBeDefined();
      expect(screen.getByTestId('source-card')).toBeDefined();
      expect(screen.getByTestId('run-summary-steps')).toHaveTextContent('2');
      expect(screen.getByTestId('run-summary-failures')).toHaveTextContent('1');
      expect(screen.queryByTestId('run-summary-toggle')).toBeNull();
      expect(screen.getByTestId('message-interrupted')).toBeInTheDocument();
      expect(screen.queryByText('tabs_query')).toBeNull();
      expect(screen.queryByText('内部推理内容')).toBeNull();
    });

    it('minimal 保留待审计划卡但保持只读', () => {
      const msg: UIMessage = {
        id: 'detail-minimal-plan',
        role: 'tool',
        content: 'task_propose_plan',
        timestamp: Date.now(),
        plan: {
          id: 'plan-minimal',
          goal: '整理标签页',
          sites: [],
          allowedTools: [],
          steps: [{ description: '步骤', sideEffect: 'none' }],
          expectedChanges: ['无'],
          status: 'proposed',
          createdAt: 1,
        },
      };
      wrappedRender(<MessageBubble message={msg} detailLevel="minimal" />);
      expect(screen.getByTestId('plan-card')).toBeDefined();
      expect(screen.getByText('整理标签页')).toBeDefined();
      expect(screen.getByTestId('plan-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.queryByTestId('plan-approve')).toBeNull();
    });

    it('detailed 默认展开思考，但时间线仍默认收起', () => {
      const msg: UIMessage = {
        ...detailMessage(),
        runSummary: {
          steps: 1,
          durationMs: 100,
          toolCalls: 1,
          failures: 0,
          changes: 0,
          handovers: 0,
          outcome: 'complete',
          timeline: [{ toolName: 'tabs_query', riskLevel: 'low', status: 'success' }],
        },
      };
      wrappedRender(<MessageBubble message={msg} detailLevel="detailed" />);
      expect(screen.getByText('内部推理内容')).toBeDefined();
      expect(screen.getByTestId('run-summary-toggle')).toBeInTheDocument();
      expect(screen.queryByTestId('run-summary-timeline')).toBeNull();
      fireEvent.click(screen.getByTestId('run-summary-toggle'));
      expect(screen.getByTestId('run-summary-timeline')).toBeDefined();
    });
  });

  // === ToolBubble 状态与未知态视觉交互 (#231) ===
  describe('ToolBubble 状态与未知态视觉交互', () => {
    it('带 plan 的消息渲染计划卡，未提供回调时只读', () => {
      const msg: UIMessage = {
        id: 'plan-1',
        role: 'tool',
        content: 'task_propose_plan',
        timestamp: Date.now(),
        plan: {
          id: 'plan-1',
          goal: '整理标签页',
          sites: [],
          allowedTools: [],
          steps: [{ description: '步骤', sideEffect: 'none' }],
          expectedChanges: ['无'],
          status: 'proposed',
          createdAt: 1,
        },
      };
      wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByTestId('plan-card')).toBeDefined();
      expect(screen.queryByTestId('plan-approve')).toBeNull();
    });

    it('未知状态渲染中性状态点与精简中文标签「状态未知」', () => {
      const msg: UIMessage = {
        id: 'tb-unknown',
        role: 'tool',
        content: 'tabs_query',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-unknown',
          name: 'tabs_query',
          params: { query: 'active' },
          status: 'unknown',
          riskLevel: 'low',
          confirmed: true,
        },
      };

      const { container } = wrappedRender(<MessageBubble message={msg} />);

      expect(screen.getByText('tabs_query')).toBeDefined();
      expect(screen.getByText('状态未知')).toBeDefined();

      // 中性灰点，无红点、绿点或黄色脉冲
      expect(container.querySelector('.bg-mute')).not.toBeNull();
      expect(container.querySelector('.bg-danger')).toBeNull();
      expect(container.querySelector('.bg-success')).toBeNull();
      expect(container.querySelector('.bg-warning')).toBeNull();
    });

    it('折叠时不展示文案，点击展开后展示明确的指引文案', () => {
      const msg: UIMessage = {
        id: 'tb-unknown-expand',
        role: 'tool',
        content: 'click_element',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-unknown-expand',
          name: 'click_element',
          params: { selector: '#submit' },
          status: 'unknown',
          riskLevel: 'medium',
          confirmed: true,
        },
      };

      const { container } = wrappedRender(<MessageBubble message={msg} />);

      const copySnippet = '执行结果未保存，状态未知';
      expect(screen.queryByText(new RegExp(copySnippet))).toBeNull();

      // 点击展开
      const button = container.querySelector('button')!;
      fireEvent.click(button);

      // 展开后显示三层关键指引：
      // 1. 结果不确定
      // 2. 操作可能已在浏览器生效
      // 3. 请先核实页面/标签页状态，切勿盲目重试
      const expandedText = screen.getByText(/执行结果未保存，状态未知/);
      expect(expandedText).toBeDefined();
      expect(expandedText.textContent).toContain('该操作可能已在浏览器中生效');
      expect(expandedText.textContent).toContain('请先核实当前页面或标签页状态，切勿盲目重试');

      // 再次点击折叠
      fireEvent.click(button);
      expect(screen.queryByText(new RegExp(copySnippet))).toBeNull();
    });

    it('无可疑结果时不展示徽标', () => {
      const msg: UIMessage = {
        id: 'tb-clean',
        role: 'tool',
        content: 'page_read_content',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-clean',
          name: 'page_read_content',
          params: {},
          result: { success: true, data: {} },
          status: 'success',
          riskLevel: 'low',
          confirmed: true,
        },
      };
      wrappedRender(<MessageBubble message={msg} />);
      expect(screen.queryByTestId('tool-suspicious-badge')).toBeNull();
    });

    it('可疑结果显示徽标，展开后展示命中规则与来源', () => {
      const msg: UIMessage = {
        id: 'tb-suspicious',
        role: 'tool',
        content: 'page_read_content',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-suspicious',
          name: 'page_read_content',
          params: {},
          result: {
            success: true,
            data: { textContent: '正文' },
            suspicious: { rules: ['override-instructions', 'exfiltrate-credentials'] },
            source: { url: 'https://example.com/a', fetchedAt: 1 },
          },
          status: 'success',
          riskLevel: 'high',
          confirmed: true,
        },
      };

      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByTestId('tool-suspicious-badge')).toBeDefined();

      fireEvent.click(container.querySelector('button')!);
      const detail = screen.getByTestId('tool-suspicious-detail');
      expect(detail.textContent).toContain('override-instructions');
      expect(detail.textContent).toContain('exfiltrate-credentials');
      expect(detail.textContent).toContain('https://example.com/a');
    });

    it('SDK 工具气泡同样展示可疑徽标与详情', () => {
      const msg: UIMessage = {
        id: 'tb-sdk-suspicious',
        role: 'assistant',
        parts: [
          {
            type: 'tool-page_read_content',
            toolCallId: 'tc-suspicious',
            state: 'output-available',
            input: { tabId: 1 },
            output: {
              success: true,
              data: { textContent: '正文' },
              suspicious: { rules: ['fake-approval'] },
              source: { url: 'https://example.com/b', fetchedAt: 1 },
            },
          } as never,
        ],
        timestamp: Date.now(),
      };

      const { container } = wrappedRender(<MessageBubble message={msg} />);
      expect(screen.getByTestId('tool-suspicious-badge')).toBeDefined();

      fireEvent.click(container.querySelector('button')!);
      expect(screen.getByTestId('tool-suspicious-detail').textContent).toContain('fake-approval');
    });

    it('对比：成功态、失败态与未知态展示严格区分', () => {
      const successMsg: UIMessage = {
        id: 'tb-success',
        role: 'tool',
        content: 'query_tab',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-success',
          name: 'query_tab',
          params: {},
          result: { success: true, data: { count: 3 } },
          status: 'success',
          riskLevel: 'low',
          confirmed: true,
        },
      };

      const errorMsg: UIMessage = {
        id: 'tb-error',
        role: 'tool',
        content: 'delete_tab',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-error',
          name: 'delete_tab',
          params: { tabId: 99 },
          result: { success: false, error: 'Tab not found' },
          status: 'error',
          riskLevel: 'high',
          confirmed: true,
        },
      };

      const unknownMsg: UIMessage = {
        id: 'tb-unknown-diff',
        role: 'tool',
        content: 'close_tab',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'tb-unknown-diff',
          name: 'close_tab',
          params: { tabId: 100 },
          status: 'unknown',
          riskLevel: 'low',
          confirmed: true,
        },
      };

      // 成功气泡
      const { container: successContainer } = wrappedRender(<MessageBubble message={successMsg} />);
      expect(successContainer.querySelector('.bg-success')).not.toBeNull();
      expect(successContainer.textContent).not.toContain('状态未知');
      fireEvent.click(successContainer.querySelector('button')!);
      expect(successContainer.textContent).toContain('"count": 3');

      // 失败气泡
      const { container: errorContainer } = wrappedRender(<MessageBubble message={errorMsg} />);
      expect(errorContainer.querySelector('.bg-danger')).not.toBeNull();
      expect(errorContainer.textContent).not.toContain('状态未知');
      fireEvent.click(errorContainer.querySelector('button')!);
      expect(errorContainer.textContent).toContain('Tab not found');

      // 未知态气泡
      const { container: unknownContainer } = wrappedRender(<MessageBubble message={unknownMsg} />);
      expect(unknownContainer.querySelector('.bg-mute')).not.toBeNull();
      expect(unknownContainer.textContent).toContain('状态未知');
      fireEvent.click(unknownContainer.querySelector('button')!);
      expect(unknownContainer.textContent).toContain('切勿盲目重试');
      expect(unknownContainer.textContent).not.toContain('Tab not found');
    });

    it('多个工具气泡（重复 ID / 连续工具）独立交互且外观稳定', () => {
      const bubble1: UIMessage = {
        id: 'msg_tool_0',
        role: 'tool',
        content: 'tabs_query',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'msg_tool_0',
          name: 'tabs_query',
          params: { round: 1 },
          result: { success: true, data: 'first' },
          status: 'success',
          riskLevel: 'low',
          confirmed: true,
        },
      };

      const bubble2: UIMessage = {
        id: 'msg_tool_1',
        role: 'tool',
        content: 'tabs_query',
        timestamp: Date.now(),
        toolCallDisplay: {
          id: 'msg_tool_1',
          name: 'tabs_query',
          params: { round: 2 },
          status: 'unknown',
          riskLevel: 'low',
          confirmed: true,
        },
      };

      const { container } = wrappedRender(
        <div>
          <MessageBubble message={bubble1} />
          <MessageBubble message={bubble2} />
        </div>,
      );

      const buttons = container.querySelectorAll('button');
      expect(buttons).toHaveLength(2);

      // 初始都处于折叠状态
      expect(screen.queryByText(/first/)).toBeNull();
      expect(screen.queryByText(/切勿盲目重试/)).toBeNull();

      // 点击第 2 个（unknown 态）
      fireEvent.click(buttons[1]!);

      // 第 2 个展开，第 1 个保持折叠
      expect(screen.getByText(/切勿盲目重试/)).toBeDefined();
      expect(screen.queryByText(/first/)).toBeNull();

      // 点击第 1 个（success 态）
      fireEvent.click(buttons[0]!);
      expect(screen.getByText(/first/)).toBeDefined();
      expect(screen.getByText(/切勿盲目重试/)).toBeDefined();
    });
  });

  it('assistant 消息末尾渲染被引用来源卡并支持点击打开', () => {
    const onOpenSource = vi.fn().mockResolvedValue(true);
    const msg: UIMessage = {
      id: 'source-msg',
      role: 'assistant',
      content: '结论 [1]',
      sources: [{ ref: 1, url: 'https://a.test/', title: 'A 页面', tabId: 7 }],
      timestamp: Date.now(),
      status: 'complete',
    };

    wrappedRender(<MessageBubble message={msg} onOpenSource={onOpenSource} />);

    expect(screen.getByTestId('source-card')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('source-1'));
    expect(onOpenSource).toHaveBeenCalledWith(msg.sources![0]);
  });

  it('非 assistant 消息不渲染来源卡', () => {
    const msg: UIMessage = {
      id: 'user-source',
      role: 'user',
      content: '我看过的 [1]',
      sources: [{ ref: 1, url: 'https://a.test/' }],
      timestamp: Date.now(),
      status: 'complete',
    };

    wrappedRender(<MessageBubble message={msg} />);
    expect(screen.queryByTestId('source-card')).not.toBeInTheDocument();
  });
});

describe('MessageBubble 运行摘要', () => {
  const runSummary = {
    steps: 2,
    durationMs: 800,
    toolCalls: 1,
    failures: 0,
    changes: 0,
    handovers: 0,
    outcome: 'complete' as const,
    timeline: [{ toolName: 'tabs_query', riskLevel: 'low' as const, status: 'success' as const }],
  };

  it('assistant 消息带 runSummary 时在气泡下渲染摘要卡', () => {
    const { container } = render(
      <MessageBubble
        message={{
          id: 'a1',
          role: 'assistant',
          content: '完成',
          runSummary,
          timestamp: Date.now(),
          status: 'complete',
        }}
      />,
    );

    const wrapper = container.querySelector('[data-testid="assistant-with-run-summary"]');
    expect(wrapper).not.toBeNull();
    expect(screen.getByTestId('run-summary')).toBeDefined();
    expect(screen.getByText('完成')).toBeDefined();
    // 摘要卡位于文本气泡之后
    expect(wrapper!.firstElementChild?.getAttribute('data-testid')).toBe('message-bubble');
    expect(wrapper!.lastElementChild?.getAttribute('data-testid')).toBe('run-summary');
  });

  it('AI SDK parts 路径同样渲染 runSummary 摘要卡', () => {
    render(
      <MessageBubble
        message={{
          id: 'a-sdk',
          role: 'assistant',
          parts: [{ type: 'text', text: 'SDK 完成' }],
          runSummary,
          timestamp: Date.now(),
          status: 'complete',
        }}
      />,
    );

    expect(screen.getByTestId('run-summary')).toBeDefined();
    expect(screen.getByText('SDK 完成')).toBeDefined();
  });

  it('没有 runSummary 的历史消息不渲染摘要卡', () => {
    render(
      <MessageBubble
        message={{
          id: 'a2',
          role: 'assistant',
          content: '旧回复',
          timestamp: Date.now(),
          status: 'complete',
        }}
      />,
    );

    expect(screen.queryByTestId('run-summary')).toBeNull();
  });

  it('内容为空的 assistant 消息只保留摘要卡', () => {
    render(
      <MessageBubble
        message={{
          id: 'a3',
          role: 'assistant',
          content: '',
          runSummary,
          timestamp: Date.now(),
          status: 'complete',
        }}
      />,
    );

    expect(screen.getByTestId('run-summary')).toBeDefined();
  });

  it('minimal 详细度只显示统计，不渲染时间线入口', () => {
    render(
      <MessageBubble
        detailLevel="minimal"
        message={{
          id: 'a4',
          role: 'assistant',
          content: '完成',
          runSummary,
          timestamp: Date.now(),
          status: 'complete',
        }}
      />,
    );

    expect(screen.getByTestId('run-summary-steps')).toBeDefined();
    expect(screen.queryByTestId('run-summary-toggle')).toBeNull();
  });

  it('工具消息不会挂载运行摘要卡', () => {
    render(
      <MessageBubble
        message={{
          id: 't1',
          role: 'tool',
          content: 'tabs_query',
          runSummary,
          toolCallDisplay: {
            id: 't1',
            name: 'tabs_query',
            params: {},
            status: 'success',
            riskLevel: 'low',
            confirmed: true,
          },
          timestamp: Date.now(),
        }}
      />,
    );

    expect(screen.queryByTestId('run-summary')).toBeNull();
  });
});

describe('MessageBubble 运行中断标记', () => {
  it('展示中断片段与结果未知提示', () => {
    wrappedRender(
      <MessageBubble
        message={{
          id: 'a1',
          role: 'assistant',
          content: '已知片段',
          timestamp: Date.now(),
          status: 'complete',
          runStatus: 'interrupted',
        }}
      />,
    );
    expect(screen.getByText('已知片段')).toBeDefined();
    expect(screen.getByTestId('message-interrupted')).toBeDefined();

    wrappedRender(
      <MessageBubble
        message={{
          id: 'a2',
          role: 'assistant',
          content: '片段',
          timestamp: Date.now(),
          status: 'complete',
          runStatus: 'resultUnknown',
        }}
      />,
    );
    expect(screen.getAllByTestId('message-interrupted')).toHaveLength(2);
  });

  it('整理预览卡片：实时消息可应用，历史重载后只读展示不可再操作', () => {
    const preview = {
      id: 'tab-classify:tc-1',
      plan: {
        windowId: 7,
        categories: ['工作'],
        groups: [
          {
            category: '工作',
            color: 'blue' as const,
            tabIds: [1],
            tabs: [{ id: 1, title: '周报', hostname: 'docs.example.com' }],
          },
        ],
        unclassified: [],
        failed: [],
        skipped: { pinned: 0, grouped: 0 },
        sentFields: ['hostname', 'title'] as ['hostname', 'title'],
      },
      status: 'proposed' as const,
      createdAt: 1,
      updatedAt: 1,
    };
    const onApply = vi.fn();
    const onDismiss = vi.fn();
    const live: UIMessage = {
      id: preview.id,
      role: 'tool',
      content: 'tab_classify',
      tabClassification: preview,
      timestamp: 1,
      status: 'complete',
    };

    wrappedRender(
      <MessageBubble
        message={live}
        onTabClassificationApply={onApply}
        onTabClassificationDismiss={onDismiss}
      />,
    );
    fireEvent.click(screen.getByTestId('tab-classification-apply'));
    expect(onApply).toHaveBeenCalledWith(preview.id);
    fireEvent.click(screen.getByTestId('tab-classification-dismiss'));
    expect(onDismiss).toHaveBeenCalledWith(preview.id);

    screen.getByTestId('tab-classification-card').remove();
    wrappedRender(
      <MessageBubble
        message={{ ...live, fromHistory: true }}
        onTabClassificationApply={onApply}
        onTabClassificationDismiss={onDismiss}
      />,
    );
    expect(screen.queryByTestId('tab-classification-apply')).toBeNull();
    expect(screen.queryByTestId('tab-classification-dismiss')).toBeNull();
  });

  it('整理预览卡片：只读模式禁用应用并说明', () => {
    wrappedRender(
      <MessageBubble
        message={{
          id: 'tab-classify:tc-2',
          role: 'tool',
          content: 'tab_classify',
          timestamp: 1,
          status: 'complete',
          tabClassification: {
            id: 'tab-classify:tc-2',
            plan: {
              windowId: 7,
              categories: [],
              groups: [],
              unclassified: [],
              failed: [],
              skipped: { pinned: 0, grouped: 0 },
              sentFields: ['hostname', 'title'],
            },
            status: 'proposed',
          },
        }}
        onTabClassificationApply={vi.fn()}
        readOnlyMode
      />,
    );
    const apply = screen.getByTestId('tab-classification-apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getByTestId('tab-classification-readonly-notice')).toBeDefined();
  });
});
