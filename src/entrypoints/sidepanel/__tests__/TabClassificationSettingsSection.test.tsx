import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TabClassificationSettingsSection } from '../components/settings/TabClassificationSettingsSection';
import {
  createSettingsSaveRegistry,
  SettingsSaveIndicator,
  SettingsSaveProvider,
} from '../components/settings/manual-save';
import { ConfigStore } from '@/shared/storage';
import type { JevSettings, TabClassificationSettings } from '@/shared/types';
import { mockBrowserStorage } from './test-utils';

let mock: ReturnType<typeof mockBrowserStorage>;

beforeEach(async () => {
  mock = mockBrowserStorage();
  await ConfigStore.getInstance().set<JevSettings>('jevSettings', {
    enabled: false,
    apiKey: '',
  });
  mock.local.set.mockClear();
});

async function setJev(settings: JevSettings) {
  await ConfigStore.getInstance().set<JevSettings>('jevSettings', settings);
}

function renderSection(onOpenJevSettings = vi.fn()) {
  const registry = createSettingsSaveRegistry();
  render(
    <SettingsSaveProvider registry={registry}>
      <TabClassificationSettingsSection onOpenJevSettings={onOpenJevSettings} />
      <SettingsSaveIndicator registry={registry} />
    </SettingsSaveProvider>,
  );
  return { registry, onOpenJevSettings };
}

async function storedCategories() {
  return (
    await ConfigStore.getInstance().get<TabClassificationSettings>('tabClassificationSettings')
  ).candidateCategories;
}

describe('TabClassificationSettingsSection 未启用状态', () => {
  it('Jev 未启用时显示未启用说明与跳转入口，隐藏候选类别编辑与数据披露', async () => {
    renderSection();
    expect(await screen.findByTestId('tab-classification-disabled')).toBeTruthy();
    expect(screen.getByTestId('tab-classification-go-to-jev')).toBeTruthy();
    expect(screen.queryByTestId('tab-classification-editor')).toBeNull();
    expect(screen.queryByTestId('tab-classification-data-disclosure')).toBeNull();
  });

  it('Jev 已启用但无 API key 仍视为未启用', async () => {
    await setJev({ enabled: true, apiKey: '   ' });
    renderSection();
    expect(await screen.findByTestId('tab-classification-disabled')).toBeTruthy();
    expect(screen.queryByTestId('tab-classification-editor')).toBeNull();
  });

  it('点击前往 Jev 设置触发跳转回调', async () => {
    const { onOpenJevSettings } = renderSection();
    fireEvent.click(await screen.findByTestId('tab-classification-go-to-jev'));
    expect(onOpenJevSettings).toHaveBeenCalledOnce();
  });
});

describe('TabClassificationSettingsSection 已启用状态', () => {
  beforeEach(async () => {
    await setJev({ enabled: true, apiKey: 'ts-key' });
  });

  it('展示默认 8 类候选类别与数据披露文案', async () => {
    renderSection();
    expect(await screen.findByTestId('tab-classification-editor')).toBeTruthy();
    expect(screen.queryByTestId('tab-classification-disabled')).toBeNull();
    expect((screen.getByTestId('tab-classification-name-0') as HTMLInputElement).value).toBe(
      '工作',
    );
    expect((screen.getByTestId('tab-classification-color-0') as HTMLSelectElement).value).toBe(
      'blue',
    );
    expect(screen.getByTestId('tab-classification-row-7')).toBeTruthy();
    expect(screen.getByTestId('tab-classification-data-disclosure').textContent).toContain(
      'hostname 与标题',
    );
  });

  it('可增删改候选类别，保存后写入配置', async () => {
    renderSection();
    await screen.findByTestId('tab-classification-editor');

    fireEvent.change(screen.getByTestId('tab-classification-name-0'), {
      target: { value: ' 工作项目 ' },
    });
    fireEvent.change(screen.getByTestId('tab-classification-color-0'), {
      target: { value: 'red' },
    });
    fireEvent.click(screen.getByTestId('tab-classification-add'));
    fireEvent.change(screen.getByTestId('tab-classification-name-8'), {
      target: { value: '旅行' },
    });
    fireEvent.click(screen.getByTestId('tab-classification-remove-1'));

    // 保存前不落盘
    expect((await storedCategories()).length).toBe(8);

    fireEvent.click(screen.getByTestId('settings-save-button'));
    await waitFor(async () => {
      const stored = await storedCategories();
      expect(stored).toHaveLength(8);
      expect(stored[0]).toEqual({ name: '工作项目', color: 'red' });
      expect(stored[stored.length - 1]).toEqual({ name: '旅行', color: 'orange' });
    });
    expect(mock.local.set).toHaveBeenCalled();
  });

  it('重复名称校验失败：提示错误且不保存', async () => {
    renderSection();
    await screen.findByTestId('tab-classification-editor');

    fireEvent.change(screen.getByTestId('tab-classification-name-1'), {
      target: { value: ' 工作 ' },
    });
    fireEvent.click(screen.getByTestId('settings-save-button'));

    const error = await screen.findByTestId('tab-classification-error');
    expect(error.textContent).toContain('不能重复');
    expect((await storedCategories())[1]).toEqual({ name: '学习', color: 'cyan' });
  });

  it('名称为空校验失败：提示错误且不保存', async () => {
    renderSection();
    await screen.findByTestId('tab-classification-editor');

    fireEvent.click(screen.getByTestId('tab-classification-add'));
    fireEvent.click(screen.getByTestId('settings-save-button'));

    const error = await screen.findByTestId('tab-classification-error');
    expect(error.textContent).toContain('不能为空');
    expect((await storedCategories()).length).toBe(8);
  });

  it('名称超过 20 字符校验失败：提示错误且不保存', async () => {
    renderSection();
    await screen.findByTestId('tab-classification-editor');

    fireEvent.change(screen.getByTestId('tab-classification-name-0'), {
      target: { value: '一'.repeat(21) },
    });
    fireEvent.click(screen.getByTestId('settings-save-button'));

    const error = await screen.findByTestId('tab-classification-error');
    expect(error.textContent).toContain('20');
    expect((await storedCategories())[0]!.name).toBe('工作');
  });

  it('全部删除校验失败：至少保留 1 个类别且不保存', async () => {
    renderSection();
    await screen.findByTestId('tab-classification-editor');

    for (let i = 0; i < 8; i++) {
      fireEvent.click(screen.getByTestId('tab-classification-remove-0'));
    }
    fireEvent.click(screen.getByTestId('settings-save-button'));

    const error = await screen.findByTestId('tab-classification-error');
    expect(error.textContent).toContain('至少保留 1 个');
    expect((await storedCategories()).length).toBe(8);
  });

  it('最多 30 个类别：达到上限后禁用添加按钮', async () => {
    const categories = Array.from({ length: 30 }, (_, index) => ({
      name: `类别${index}`,
      color: 'blue' as const,
    }));
    await ConfigStore.getInstance().set<TabClassificationSettings>('tabClassificationSettings', {
      candidateCategories: categories,
    });
    renderSection();
    await screen.findByTestId('tab-classification-editor');
    await waitFor(() =>
      expect(screen.getByTestId('tab-classification-add')).toBeDisabled(),
    );
  });
});
