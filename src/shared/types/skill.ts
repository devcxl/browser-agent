export interface SkillResource {
  path: string;
  content: string;
}

export interface SkillResourceManifest {
  path: string;
  size: number;
  type: 'text' | 'binary';
  readable: boolean;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  prompt: string;
  resources: SkillResource[];
  source?: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** Agent Skills 标准可选字段 */
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string;
  /** 技能目录 / SKILL.md 相对路径，用于对账与资源相对路径解析 */
  sourcePath?: string;
  /** 正文 + 资源内容摘要，用于变更检测与重新确认判定 */
  contentHash?: string;
  /** 宽松加载时记录的非阻断校验警告 */
  validationWarnings?: string[];
  /** 资源清单（二进制只记清单不存内容） */
  resourceManifest?: SkillResourceManifest[];
}

export interface SkillSubscription {
  id: string;
  source: string;
  type: 'github';
  enabled: boolean;
  lastSyncedAt: number | null;
  /** 最近一次成功同步的 GitHub commit SHA；旧数据缺省 */
  lastSyncedRevision?: string;
  /** 解析后的技能根目录子路径（缺省 skills）；旧数据缺省 */
  subpath?: string;
  /** 解析后的目标 ref（分支/tag/commit）；缺省表示默认分支 */
  ref?: string;
  createdAt: number;
}

export interface ISkillStore {
  getAll(): Promise<Skill[]>;
  getEnabled(): Promise<Skill[]>;
  save(skills: Skill[]): Promise<void>;
  add(skill: Skill): Promise<void>;
  update(id: string, patch: Partial<Skill>): Promise<void>;
  remove(id: string): Promise<void>;
  clearAll(): Promise<void>;
  onChange(callback: (skills: Skill[]) => void): () => void;
  getContent(skillId: string): Promise<{ prompt: string; resources: SkillResource[] } | null>;
  loadReady(skills: Skill[]): Promise<Skill[]>;
}
