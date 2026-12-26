/**
 * 数据导出/导入服务。
 *
 * - 会话级：Markdown（人类可读）或 JSON（含 toolCalls 完整结构）；
 * - 全量：JSON 快照（IndexedDB 三张表 + ConfigStore 配置），配套导入恢复；
 *   provider 与 Jev 配置属于本机环境，不进入备份，导入旧备份时也忽略其中的这些键；
 * - 导入策略：会话按 id upsert（同 id 覆盖），配置按键合并（快照里有才写），
 *   不删除现有数据 —— 导入是「补充/恢复」，不是「替换」。
 */
import type { Conversation, StoredMessage } from './types/conversation';
import type { SensitiveDataGrants } from './policy';
import type { SensitivityLevel } from './types/tool';
import type { BrowserAgentDB } from './db/schema';

type DbConversation = BrowserAgentDB['conversations']['value'];
type DbMessage = BrowserAgentDB['messages']['value'];
/** 快照/单会话导出的会话行：DB 行剔除仅本地的聊天状态字段 */
type SnapshotConversation = Omit<DbConversation, 'draft' | 'readPosition'>;
import { Database } from '@/shared/db/database';
import { ConfigStore } from '@/shared/storage';
import type { StorageSchema } from './types/storage';

/** 剔除仅本地的聊天状态（草稿/阅读位置）：它们不随备份或单会话导出进入文件 */
function withoutLocalChatState(conv: DbConversation): SnapshotConversation {
  const record: DbConversation = { ...conv };
  delete record.draft;
  delete record.readPosition;
  return record;
}

/** 全量快照格式（v1） */
export interface FullSnapshot {
  format: 'browser-agent-snapshot';
  version: 1;
  exportedAt: number;
  /** IndexedDB conversations + messages（DB 行，但剔除仅本地的 draft / readPosition） */
  conversations: Array<SnapshotConversation & { messages: DbMessage[] }>;
  /** ConfigStore 键值（agentSettings / expertModeSettings / preferences / floatingButtonSettings / skills / skillSubscriptions / tabClassificationSettings；不含 providers、jevSettings、sitePolicy） */
  settings: Record<string, unknown>;
}

/**
 * 允许随快照导出与导入覆盖的配置键列表（唯一事实来源）。
 * providers 与 jevSettings 属于本机运行环境/密钥，严格禁止入备份或跨机导入。
 */
export const SNAPSHOT_SETTINGS_KEYS = [
  'agentSettings',
  'expertModeSettings',
  'preferences',
  'floatingButtonSettings',
  'skills',
  'skillSubscriptions',
  'tabClassificationSettings',
] as const satisfies ReadonlyArray<keyof StorageSchema>;

export type SnapshotSettingsKey = (typeof SNAPSHOT_SETTINGS_KEYS)[number];

/** 允许导入覆盖的配置键白名单（由 SNAPSHOT_SETTINGS_KEYS 派生） */
const IMPORTABLE_SETTINGS_KEYS: ReadonlySet<string> = new Set<string>(SNAPSHOT_SETTINGS_KEYS);

/** 触发浏览器下载 */
function download(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 文件名安全化：保留中日文/字母数字，其余转 - */
function safeName(title: string): string {
  return title.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 60) || 'conversation';
}

function timestamp(): string {
  return new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
}

// ── 会话级导出 ──────────────────────────────────────────

/**
 * 把一条会话渲染为 Markdown：仅含用户与助手的文本内容，
 * 工具调用/结果是执行细节，不进入人类可读的导出。
 */
export function renderConversationMarkdown(
  conversation: Conversation,
  messages: StoredMessage[],
): string {
  const lines: string[] = [
    `# ${conversation.title}`,
    '',
    `> 导出于 ${new Date().toLocaleString()}`,
  ];
  if (conversation.summary) {
    lines.push('', '## 摘要', '', conversation.summary);
  }
  let rendered = 0;
  for (const msg of messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    if (!msg.content.trim()) continue;
    lines.push('', '---', '');
    const time = new Date(msg.timestamp ?? 0).toLocaleString();
    if (msg.role === 'user') {
      lines.push(`**👤 用户** · ${time}`, '', msg.content);
    } else {
      lines.push(`**🤖 助手** · ${time}`, '', msg.content);
    }
    rendered++;
  }
  // 没有任何文本消息时给出说明，避免导出一个空壳
  if (rendered === 0) {
    lines.push('', '（本会话仅包含工具调用，无可展示的文本内容）');
  }
  return lines.join('\n');
}

/** 导出单条会话为 Markdown 文件 */
export async function exportConversationMarkdown(
  conversationId: string,
  title: string,
): Promise<void> {
  const db = Database.getInstance();
  const conversation = await db.getConversation(conversationId);
  if (!conversation) throw new Error('会话不存在');
  const messages = await db.getMessagesByConversation(conversationId);
  const md = renderConversationMarkdown(
    conversation as unknown as Conversation,
    messages as unknown as StoredMessage[],
  );
  download(`${safeName(title)}-${timestamp()}.md`, md, 'text/markdown');
}

/** 导出单条会话为 JSON 文件（完整结构；含未发送草稿与阅读位置的本地字段不导出） */
export async function exportConversationJson(conversationId: string, title: string): Promise<void> {
  const db = Database.getInstance();
  const conversation = await db.getConversation(conversationId);
  if (!conversation) throw new Error('会话不存在');
  const messages = await db.getMessagesByConversation(conversationId);
  const payload = {
    format: 'browser-agent-conversation' as const,
    version: 1 as const,
    exportedAt: Date.now(),
    conversation: withoutLocalChatState(conversation),
    messages,
  };
  download(
    `${safeName(title)}-${timestamp()}.json`,
    JSON.stringify(payload, null, 2),
    'application/json',
  );
}

// ── 全量导出/导入 ────────────────────────────────────────

/** 导出全部数据（会话 + 配置）为 JSON 快照 */
export async function exportFullSnapshot(): Promise<void> {
  const db = Database.getInstance();
  const store = ConfigStore.getInstance();

  const conversations = await db.listConversationsByUpdatedAt();
  const withMessages = await Promise.all(
    conversations.map(async (conv) => {
      // 草稿与阅读位置是本地临时 UI 状态：不随备份导出，
      // 避免未发送文本进入用户可能分享的备份文件；导入侧同样不恢复它们。
      return {
        ...withoutLocalChatState(conv),
        messages: await db.getMessagesByConversation(conv.id),
      };
    }),
  );

  const settings: Record<string, unknown> = {};
  for (const key of SNAPSHOT_SETTINGS_KEYS) {
    settings[key] = await store.get(key);
  }

  const snapshot: FullSnapshot = {
    format: 'browser-agent-snapshot',
    version: 1,
    exportedAt: Date.now(),
    conversations: withMessages,
    settings,
  };
  download(
    `browser-agent-backup-${timestamp()}.json`,
    JSON.stringify(snapshot, null, 2),
    'application/json',
  );
}

/** 导入校验结果 */
export interface ImportResult {
  conversations: number;
  messages: number;
  settingsKeys: string[];
  /** 与现有数据同 ID、将被覆盖的条目（导入是 upsert，不删除其他数据） */
  conflicts?: {
    conversations: string[];
    messages: string[];
  };
  /**
   * 会话已经成功导入，但配置写入失败时的说明。
   * 已写入的配置会尽量恢复为导入前的值；现有数据保持可用。
   */
  settingsError?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`备份文件字段无效: ${path} 必须是非空字符串`);
  }
  return value;
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`备份文件字段无效: ${path} 必须是字符串`);
  }
  return value;
}

function requireNumber(value: unknown, path: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`备份文件字段无效: ${path} 必须是有限数字`);
  }
  return value;
}

function optionalBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function optionalNumber(value: unknown, path: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`备份文件字段无效: ${path} 必须是有限数字`);
  }
  return value;
}

function optionalSensitivity(value: unknown, path: string): SensitivityLevel | undefined {
  if (value === undefined) return undefined;
  if (value !== 'low' && value !== 'sensitive' && value !== 'critical') {
    throw new Error(`备份文件字段无效: ${path} 必须是 low/sensitive/critical`);
  }
  return value;
}

function optionalSensitiveDataGrants(
  value: unknown,
  path: string,
): SensitiveDataGrants | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    throw new Error(`备份文件字段无效: ${path} 必须是对象`);
  }
  const grants: SensitiveDataGrants = {};
  for (const [providerId, raw] of Object.entries(value)) {
    if (!isPlainObject(raw)) {
      throw new Error(`备份文件字段无效: ${path}.${providerId} 必须是对象`);
    }
    if (typeof raw.grantedAt !== 'number' || !Number.isFinite(raw.grantedAt)) {
      throw new Error(`备份文件字段无效: ${path}.${providerId}.grantedAt 必须是有限数字`);
    }
    grants[providerId] = { grantedAt: raw.grantedAt };
  }
  return grants;
}

/** 解析并校验快照文件的基本结构与格式版本 */
export function parseSnapshot(text: string): FullSnapshot {
  const data = JSON.parse(text) as FullSnapshot;
  if (data.format !== 'browser-agent-snapshot' || data.version !== 1) {
    throw new Error('不是有效的备份文件（format/version 不匹配）');
  }
  if (!Array.isArray(data.conversations)) {
    throw new Error('备份文件缺少会话数据');
  }
  if (typeof data.exportedAt !== 'number' || !Number.isFinite(data.exportedAt)) {
    throw new Error('备份文件字段无效: exportedAt 必须是有限数字');
  }
  // settings 缺失或非普通对象时安全归一化为 {}，使缺失 settings 的旧/残缺备份退化为“仅导入会话”而不是抛类型错误
  if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
    data.settings = {};
  }
  return data;
}

/** 在写入前完整校验并归一化快照；任何一条无效都会在打开数据库事务之前失败 */
export function validateSnapshot(snapshot: FullSnapshot): {
  conversations: Array<DbConversation & { messages: DbMessage[] }>;
  settingsEntries: Array<[SnapshotSettingsKey, unknown]>;
} {
  if (!Array.isArray(snapshot.conversations)) {
    throw new Error('备份文件缺少会话数据');
  }

  const conversationIds = new Set<string>();
  const messageIds = new Set<string>();
  const conversations: Array<DbConversation & { messages: DbMessage[] }> = [];

  snapshot.conversations.forEach((raw, index) => {
    const path = `conversations[${index}]`;
    if (!isPlainObject(raw)) {
      throw new Error(`备份文件字段无效: ${path} 必须是对象`);
    }
    const id = requireString(raw.id, `${path}.id`);
    if (conversationIds.has(id)) {
      throw new Error(`备份文件包含重复的会话 ID: ${id}`);
    }
    conversationIds.add(id);

    if (!Array.isArray(raw.messages)) {
      throw new Error(`备份文件字段无效: ${path}.messages 必须是数组`);
    }

    const messages: DbMessage[] = raw.messages.map((rawMessage, messageIndex) => {
      const messagePath = `${path}.messages[${messageIndex}]`;
      if (!isPlainObject(rawMessage)) {
        throw new Error(`备份文件字段无效: ${messagePath} 必须是对象`);
      }
      const messageId = requireString(rawMessage.id, `${messagePath}.id`);
      if (messageIds.has(messageId)) {
        throw new Error(`备份文件包含重复的消息 ID: ${messageId}`);
      }
      messageIds.add(messageId);

      const conversationId = requireString(
        rawMessage.conversationId,
        `${messagePath}.conversationId`,
      );
      if (conversationId !== id) {
        throw new Error(`备份文件字段无效: ${messagePath}.conversationId 与所属会话不一致`);
      }

      const role = rawMessage.role;
      if (role !== 'user' && role !== 'assistant' && role !== 'tool') {
        throw new Error(`备份文件字段无效: ${messagePath}.role 必须是 user/assistant/tool`);
      }
      if (typeof rawMessage.content !== 'string') {
        throw new Error(`备份文件字段无效: ${messagePath}.content 必须是字符串`);
      }

      const message: DbMessage = {
        id: messageId,
        conversationId,
        role,
        content: rawMessage.content,
        timestamp: requireNumber(rawMessage.timestamp, `${messagePath}.timestamp`, messageIndex),
      };
      const toolCalls = optionalString(rawMessage.toolCalls, `${messagePath}.toolCalls`);
      if (toolCalls !== undefined) message.toolCalls = toolCalls;
      const toolCallId = optionalString(rawMessage.toolCallId, `${messagePath}.toolCallId`);
      if (toolCallId !== undefined) message.toolCallId = toolCallId;
      const parentMessageId = optionalString(
        rawMessage.parentMessageId,
        `${messagePath}.parentMessageId`,
      );
      if (parentMessageId !== undefined) message.parentMessageId = parentMessageId;
      const sensitivity = optionalSensitivity(rawMessage.sensitivity, `${messagePath}.sensitivity`);
      if (sensitivity !== undefined) message.sensitivity = sensitivity;
      return message;
    });

    const conversation: DbConversation = {
      id,
      title: typeof raw.title === 'string' ? raw.title : '未命名会话',
      titleGenerated: optionalBoolean(raw.titleGenerated, false),
      createdAt: requireNumber(raw.createdAt, `${path}.createdAt`, snapshot.exportedAt),
      updatedAt: requireNumber(raw.updatedAt, `${path}.updatedAt`, snapshot.exportedAt),
      summary:
        raw.summary === null || raw.summary === undefined
          ? null
          : typeof raw.summary === 'string'
            ? raw.summary
            : (() => {
                throw new Error(`备份文件字段无效: ${path}.summary 必须是字符串或 null`);
              })(),
      summaryUpToIndex: requireNumber(raw.summaryUpToIndex, `${path}.summaryUpToIndex`, 0),
    };
    const summaryFormatVersion = optionalNumber(
      raw.summaryFormatVersion,
      `${path}.summaryFormatVersion`,
    );
    if (summaryFormatVersion !== undefined) {
      conversation.summaryFormatVersion = summaryFormatVersion;
    }
    const summarySensitivity = optionalSensitivity(
      raw.summarySensitivity,
      `${path}.summarySensitivity`,
    );
    if (summarySensitivity !== undefined) {
      conversation.summarySensitivity = summarySensitivity;
    }
    const sensitiveDataGrants = optionalSensitiveDataGrants(
      raw.sensitiveDataGrants,
      `${path}.sensitiveDataGrants`,
    );
    if (sensitiveDataGrants !== undefined) {
      conversation.sensitiveDataGrants = sensitiveDataGrants;
    }
    conversations.push({ ...conversation, messages });
  });

  const settingsEntries: Array<[SnapshotSettingsKey, unknown]> = [];
  for (const [key, value] of Object.entries(snapshot.settings ?? {})) {
    if (!IMPORTABLE_SETTINGS_KEYS.has(key) || value === undefined) continue;
    if (value === null) {
      throw new Error(`备份文件配置项无效: settings.${key} 不能为 null`);
    }
    if (key === 'skills' || key === 'skillSubscriptions') {
      if (!Array.isArray(value)) {
        throw new Error(`备份文件配置项无效: settings.${key} 必须是数组`);
      }
    } else if (!isPlainObject(value)) {
      throw new Error(`备份文件配置项无效: settings.${key} 必须是对象`);
    }
    settingsEntries.push([key as SnapshotSettingsKey, value]);
  }

  return { conversations, settingsEntries };
}

/** 查询快照中会被覆盖的现有记录（不修改任何数据） */
async function collectConflicts(
  db: ReturnType<typeof Database.getInstance>,
  conversations: Array<DbConversation & { messages: DbMessage[] }>,
): Promise<NonNullable<ImportResult['conflicts']>> {
  const conversationIds = conversations.map((conversation) => conversation.id);
  const messageIds = conversations.flatMap((conversation) =>
    conversation.messages.map((message) => message.id),
  );

  const existingConversationIds = new Set(
    (await db.listConversationsByUpdatedAt()).map((conversation) => conversation.id),
  );
  const existingMessageIds = new Set(
    (await db.getMessagesByIds(messageIds)).map((message) => message.id),
  );

  return {
    conversations: conversationIds.filter((id) => existingConversationIds.has(id)),
    messages: messageIds.filter((id) => existingMessageIds.has(id)),
  };
}

/** 从快照导入：先完整校验并列出冲突，再以单事务写入；配置按键合并（不删除现有数据） */
export async function importFullSnapshot(text: string): Promise<ImportResult> {
  const snapshot = parseSnapshot(text);
  const { conversations, settingsEntries } = validateSnapshot(snapshot);
  const db = Database.getInstance();
  const store = ConfigStore.getInstance();

  // 冲突检测与旧配置读取都在写入之前完成：任何一步失败都不会留下半导入状态
  const conflicts = await collectConflicts(db, conversations);
  const previousSettings = new Map<SnapshotSettingsKey, unknown>();
  for (const [key] of settingsEntries) {
    previousSettings.set(key, await store.get(key));
  }

  const messages = conversations.flatMap((conversation) => conversation.messages);
  await db.putSnapshotData(
    conversations.map(({ messages: _messages, ...conversation }) => conversation),
    messages,
  );

  const settingsKeys: SnapshotSettingsKey[] = [];
  let settingsError: string | undefined;
  try {
    for (const [key, value] of settingsEntries) {
      await store.set(key, value);
      settingsKeys.push(key);
    }
  } catch (err) {
    // 配置写入失败时尽量恢复已写入项；会话事务已提交，现有可能数据仍可用
    for (const key of [...settingsKeys].reverse()) {
      try {
        await store.set(key, previousSettings.get(key));
      } catch {
        // 恢复失败不掩盖原始错误；结果里会明确说明配置可能不一致
      }
    }
    const message = err instanceof Error ? err.message : String(err);
    settingsError = `配置写入失败，已尝试恢复导入前的配置: ${message}`;
    settingsKeys.length = 0;
  }

  return {
    conversations: conversations.length,
    messages: messages.length,
    settingsKeys,
    conflicts,
    ...(settingsError ? { settingsError } : {}),
  };
}
