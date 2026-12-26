import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { SkillsSettingsSection } from '../components/settings/SkillsSettingsSection';
import { SkillStore, SkillSubscriptionStore } from '@/shared/storage';
import { mockBrowserStorage } from './test-utils';

let storageMock: ReturnType<typeof mockBrowserStorage>;

function makeBuiltinSkill(overrides: Record<string, unknown> = {}) {
  return {
    id: 'builtin-1',
    name: 'tab-cleanup',
    description: '清理重复和闲置标签页',
    prompt: '',
    resources: [],
    source: 'builtin:tabs',
    enabled: true,
    license: 'MIT',
    sourcePath: 'tab-cleanup/SKILL.md',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  storageMock = mockBrowserStorage();
  SkillStore.resetInstance();
  SkillSubscriptionStore.resetInstance();
});

describe('SkillsSettingsSection 内置技能展示', () => {
  it('展示内置技能分组、名称与描述，可启停且不提供删除按钮', async () => {
    storageMock.storage.skills = [
      makeBuiltinSkill(),
      makeBuiltinSkill({
        id: 'builtin-2',
        name: 'bookmark-dedup',
        description: '清理重复书签',
        source: 'builtin:bookmarks',
        enabled: false,
      }),
    ];

    render(<SkillsSettingsSection />);

    expect(await screen.findByText('内置技能')).toBeInTheDocument();
    expect(await screen.findByText('tab-cleanup')).toBeInTheDocument();
    expect(screen.getByText('清理重复和闲置标签页')).toBeInTheDocument();
    expect(screen.getByText('bookmark-dedup')).toBeInTheDocument();

    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(2);
    // 内置技能不可删除
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'common.delete' })).not.toBeInTheDocument();
  });

  it('点击开关可切换内置技能启停状态', async () => {
    storageMock.storage.skills = [makeBuiltinSkill()];

    render(<SkillsSettingsSection />);

    const toggle = await screen.findByRole('switch', { name: 'tab-cleanup' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);

    await waitFor(() => {
      const skills = storageMock.storage.skills as Array<{ enabled: boolean }>;
      expect(skills[0]!.enabled).toBe(false);
    });
  });

  it('仅有内置技能时不显示空状态提示', async () => {
    storageMock.storage.skills = [makeBuiltinSkill()];

    render(<SkillsSettingsSection />);

    await screen.findByText('内置技能');
    expect(screen.queryByText(/暂无订阅和技能/)).not.toBeInTheDocument();
  });
});
