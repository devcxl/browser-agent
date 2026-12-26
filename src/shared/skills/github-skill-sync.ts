import type { ISkillStore, Skill } from '@/shared/types';
import type { ParsedSkill } from '@/shared/github-skill-fetcher';
import { pendingSkillFields, type PendingSkill } from './local-skill-import';

/** 目录重命名但内容未变化时，无需确认即可应用的 sourcePath 更新 */
export interface GitHubAutoUpdate {
  id: string;
  sourcePath: string;
}

export interface GitHubReconcileResult {
  pending: PendingSkill[];
  autoUpdates: GitHubAutoUpdate[];
}

export interface ReconcileGitHubSkillsInput {
  /** 订阅地址（未加 github: 前缀） */
  source: string;
  upstream: ParsedSkill[];
  /** 当前订阅来源的已有技能（可含正文/资源，用于删除项预览） */
  existing: Skill[];
}

let pendingSeq = 0;
function nextPendingId(): string {
  pendingSeq += 1;
  return `pending-github-${pendingSeq}`;
}

function pendingFromUpstream(
  upstream: ParsedSkill,
  sourceLabel: string,
  changeType: 'new' | 'update',
  existing?: Skill,
): PendingSkill {
  return {
    id: nextPendingId(),
    name: upstream.name,
    description: upstream.description,
    prompt: upstream.prompt,
    resources: upstream.resources,
    resourceManifest: upstream.resourceManifest,
    ...(upstream.license !== undefined ? { license: upstream.license } : {}),
    ...(upstream.compatibility !== undefined ? { compatibility: upstream.compatibility } : {}),
    ...(upstream.metadata !== undefined ? { metadata: upstream.metadata } : {}),
    ...(upstream.allowedTools !== undefined ? { allowedTools: upstream.allowedTools } : {}),
    sourcePath: upstream.sourcePath,
    contentHash: upstream.contentHash,
    validationErrors: upstream.validationErrors,
    validationWarnings: upstream.validationWarnings,
    changeType,
    source: sourceLabel,
    ...(existing
      ? {
          existingSkillId: existing.id,
          ...(existing.sourcePath && existing.sourcePath !== upstream.sourcePath
            ? { previousSourcePath: existing.sourcePath }
            : {}),
        }
      : {}),
  };
}

function pendingDelete(skill: Skill, sourceLabel: string): PendingSkill {
  return {
    id: nextPendingId(),
    name: skill.name,
    description: skill.description,
    prompt: skill.prompt ?? '',
    resources: skill.resources ?? [],
    resourceManifest: skill.resourceManifest ?? [],
    ...(skill.license !== undefined ? { license: skill.license } : {}),
    ...(skill.compatibility !== undefined ? { compatibility: skill.compatibility } : {}),
    ...(skill.metadata !== undefined ? { metadata: skill.metadata } : {}),
    ...(skill.allowedTools !== undefined ? { allowedTools: skill.allowedTools } : {}),
    sourcePath: skill.sourcePath ?? skill.name,
    contentHash: skill.contentHash ?? '',
    validationErrors: [],
    validationWarnings: skill.validationWarnings ?? [],
    changeType: 'delete',
    existingSkillId: skill.id,
    source: sourceLabel,
  };
}

/**
 * 以 sourcePath 为对账键完整对账：
 * - 同 sourcePath 且 contentHash 变化 → 更新待确认项
 * - 同 sourcePath 且 contentHash 相同 → 无变化
 * - sourcePath 不存在但 name 相同 → 重命名：内容未变直接更新 sourcePath；内容变化进入更新待确认项
 * - 上游新增 → 新增待确认项
 * - 已有技能未匹配上游 → 删除待确认项
 */
export function reconcileGitHubSkills(input: ReconcileGitHubSkillsInput): GitHubReconcileResult {
  const sourceLabel = `github:${input.source}`;
  const existingSub = input.existing.filter((skill) => skill.source === sourceLabel);
  const matchedIds = new Set<string>();
  const pending: PendingSkill[] = [];
  const autoUpdates: GitHubAutoUpdate[] = [];

  for (const upstream of input.upstream) {
    const byPath = existingSub.find(
      (skill) => !matchedIds.has(skill.id) && skill.sourcePath === upstream.sourcePath,
    );
    if (byPath) {
      matchedIds.add(byPath.id);
      if (byPath.contentHash !== upstream.contentHash) {
        pending.push(pendingFromUpstream(upstream, sourceLabel, 'update', byPath));
      }
      continue;
    }

    const byName = existingSub.find(
      (skill) => !matchedIds.has(skill.id) && skill.name === upstream.name,
    );
    if (byName) {
      matchedIds.add(byName.id);
      if (byName.contentHash === upstream.contentHash) {
        // 目录重命名/移动但内容未变化：直接更新 sourcePath，保留 enabled
        autoUpdates.push({ id: byName.id, sourcePath: upstream.sourcePath });
      } else {
        pending.push(pendingFromUpstream(upstream, sourceLabel, 'update', byName));
      }
      continue;
    }

    pending.push(pendingFromUpstream(upstream, sourceLabel, 'new'));
  }

  for (const skill of existingSub) {
    if (!matchedIds.has(skill.id)) {
      pending.push(pendingDelete(skill, sourceLabel));
    }
  }

  return { pending, autoUpdates };
}

export interface ApplyPendingChangesInput {
  items: PendingSkill[];
  autoUpdates: GitHubAutoUpdate[];
  skillStore: Pick<ISkillStore, 'add' | 'update' | 'remove'>;
}

/**
 * 应用用户已确认的待确认项与自动更新。
 * 更新保留已有 enabled 与用户设置；删除移除已有技能；新增默认启用。
 */
export async function applyPendingSkillChanges(input: ApplyPendingChangesInput): Promise<void> {
  const invalid = input.items.some(
    (item) => item.changeType !== 'delete' && item.validationErrors.length > 0,
  );
  if (invalid) {
    throw new Error('存在校验错误，无法写入技能');
  }

  for (const auto of input.autoUpdates) {
    await input.skillStore.update(auto.id, { sourcePath: auto.sourcePath });
  }

  for (const item of input.items) {
    if (item.changeType === 'delete') {
      if (item.existingSkillId) {
        await input.skillStore.remove(item.existingSkillId);
      }
      continue;
    }

    const fields = pendingSkillFields(item);
    if (item.changeType === 'update' && item.existingSkillId) {
      await input.skillStore.update(item.existingSkillId, fields);
    } else {
      const now = Date.now();
      await input.skillStore.add({
        id: crypto.randomUUID(),
        ...fields,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
}
