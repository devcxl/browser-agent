import {
  DEFAULT_CHAT_COLUMN_WIDTH,
  DEFAULT_SYSTEM_PROMPT,
  normalizeChatColumnWidth,
  normalizeChatDetailLevel,
} from '@/shared/types/storage';
import type {
  FloatingButtonSettings,
  StorageSchema,
  IConfigStore,
  UserPreferences,
} from '@/shared/types';
import { DEFAULT_ACCENT_COLOR, normalizeAccentColor } from '@/shared/accent-palette';
import { DEFAULT_ASR_SETTINGS, normalizeAsrSettings } from '@/shared/asr-settings';
import { DEFAULT_SITE_POLICY, normalizeSitePolicy } from '@/shared/site-policy';
import { DEFAULT_WEBMCP_SETTINGS, normalizeWebMcpSettings } from '@/shared/webmcp-settings';
import { normalizePanelSize } from '@/shared/panel-size';
import {
  defaultTabClassificationSettings,
  normalizeTabClassificationSettings,
} from '@/shared/tab-classification-settings';

/** 读/写共用的浮窗设置归一化：仅校验新 panelSize；不再补齐或读取旧 panelWidth。 */
function normalizeFloatingButtonSettings(settings: FloatingButtonSettings): FloatingButtonSettings {
  const { panelSize: rawPanelSize, ...rest } = settings;
  const panelSize = normalizePanelSize(rawPanelSize);
  return panelSize ? { ...rest, panelSize } : rest;
}

/**
 * 默认配置值
 */
const DEFAULTS: StorageSchema = {
  providers: [],
  agentSettings: {
    maxToolRounds: 99,
    contextWindowTokens: 128000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    yoloMode: false,
  },
  expertModeSettings: {
    enabled: false,
    switches: {},
  },
  jevSettings: {
    enabled: false,
    apiKey: '',
  },
  tabClassificationSettings: defaultTabClassificationSettings(),
  asrSettings: DEFAULT_ASR_SETTINGS,
  webmcpSettings: DEFAULT_WEBMCP_SETTINGS,
  sitePolicy: DEFAULT_SITE_POLICY,
  preferences: {
    theme: 'system',
    accentColor: DEFAULT_ACCENT_COLOR,
    sidebarExpanded: true,
    chatDetailLevel: 'standard',
    chatColumnWidth: DEFAULT_CHAT_COLUMN_WIDTH,
    readOnlyMode: false,
  },
  skills: [],
  skillSubscriptions: [],
  floatingButtonSettings: {
    enabled: true,
    position: null,
    blacklist: [],
  },
};

/**
 * 合并偏好默认值并校验主色、显示详细度、聊天列宽与只读开关。
 * accentColor 缺省或非法时回退默认暖橙；chatColumnWidth 非法回退 920、越界 clamp；
 * readOnlyMode 非 true 一律按 false 处理。
 */
function normalizePreferences(prefs: Partial<UserPreferences> | undefined): UserPreferences {
  return {
    ...DEFAULTS.preferences,
    ...prefs,
    accentColor: normalizeAccentColor(prefs?.accentColor),
    chatDetailLevel: normalizeChatDetailLevel(prefs?.chatDetailLevel),
    chatColumnWidth: normalizeChatColumnWidth(prefs?.chatColumnWidth),
    readOnlyMode: prefs?.readOnlyMode === true,
  };
}

/**
 * chrome.storage.local 配置存储
 *
 * 单例模式。封装 chrome.storage.local 的读写操作，
 * 支持类型安全的 get/set、部分更新 patch、变更监听 onChange。
 */
export class ConfigStore implements IConfigStore {
  private static instance: ConfigStore | null = null;

  static getInstance(): ConfigStore {
    if (!ConfigStore.instance) {
      ConfigStore.instance = new ConfigStore();
    }
    return ConfigStore.instance;
  }

  static resetInstance(): void {
    ConfigStore.instance = null;
  }

  private storage: typeof browser.storage.local;

  constructor() {
    this.storage = browser.storage.local;
  }

  // ── 读取 ────────────────────────────────────────────

  async get<T>(key: keyof StorageSchema): Promise<T> {
    const result = await this.storage.get(key);
    const value = result[key];
    if (key === 'preferences') {
      return normalizePreferences(value as Partial<UserPreferences> | undefined) as unknown as T;
    }
    if (key === 'floatingButtonSettings') {
      const fallback = DEFAULTS.floatingButtonSettings;
      const stored =
        value && typeof value === 'object' ? (value as FloatingButtonSettings) : fallback;
      return normalizeFloatingButtonSettings(stored) as T;
    }
    if (key === 'tabClassificationSettings') {
      return normalizeTabClassificationSettings(value) as unknown as T;
    }
    if (key === 'asrSettings') {
      return normalizeAsrSettings(value) as unknown as T;
    }
    if (key === 'webmcpSettings') {
      return normalizeWebMcpSettings(value) as unknown as T;
    }
    if (key === 'sitePolicy') {
      return normalizeSitePolicy(value) as unknown as T;
    }
    if (value !== undefined) {
      return value as T;
    }
    return DEFAULTS[key] as unknown as T;
  }

  async getAll(): Promise<StorageSchema> {
    const result = await this.storage.get(null);
    const stored = result as Partial<StorageSchema>;
    const merged = {
      ...DEFAULTS,
      ...stored,
      preferences: normalizePreferences(stored.preferences),
      tabClassificationSettings: normalizeTabClassificationSettings(
        stored.tabClassificationSettings,
      ),
      asrSettings: normalizeAsrSettings(stored.asrSettings),
      webmcpSettings: normalizeWebMcpSettings(stored.webmcpSettings),
      sitePolicy: normalizeSitePolicy(stored.sitePolicy),
    };
    return {
      ...merged,
      floatingButtonSettings: normalizeFloatingButtonSettings(merged.floatingButtonSettings),
    };
  }

  // ── 写入 ────────────────────────────────────────────

  async set<T>(key: keyof StorageSchema, value: T): Promise<void> {
    const next =
      key === 'preferences'
        ? normalizePreferences(value as Partial<UserPreferences>)
        : key === 'floatingButtonSettings'
          ? normalizeFloatingButtonSettings(value as FloatingButtonSettings)
          : key === 'tabClassificationSettings'
            ? normalizeTabClassificationSettings(value)
            : key === 'asrSettings'
              ? normalizeAsrSettings(value)
              : key === 'webmcpSettings'
                ? normalizeWebMcpSettings(value)
                : key === 'sitePolicy'
                  ? normalizeSitePolicy(value)
                  : value;
    await this.storage.set({ [key]: next });
  }

  async patch(patch: Partial<StorageSchema>): Promise<void> {
    const next = { ...patch };
    // 仅在显式携带需校验字段时归一化，保持部分更新的原有语义
    if (next.preferences && 'accentColor' in next.preferences) {
      next.preferences = normalizePreferences(next.preferences);
    } else if (next.preferences && 'chatColumnWidth' in next.preferences) {
      next.preferences = {
        ...next.preferences,
        chatColumnWidth: normalizeChatColumnWidth(next.preferences.chatColumnWidth),
      };
    }
    if (next.tabClassificationSettings) {
      next.tabClassificationSettings = normalizeTabClassificationSettings(
        next.tabClassificationSettings,
      );
    }
    if (next.asrSettings) {
      next.asrSettings = normalizeAsrSettings(next.asrSettings);
    }
    if (next.webmcpSettings) {
      next.webmcpSettings = normalizeWebMcpSettings(next.webmcpSettings);
    }
    if (next.sitePolicy) {
      next.sitePolicy = normalizeSitePolicy(next.sitePolicy);
    }
    await this.storage.set(next as Record<string, unknown>);
  }

  // ── 监听 ────────────────────────────────────────────

  /**
   * 监听配置变更
   * @returns 取消监听的函数
   */
  onChange(callback: (changes: Partial<StorageSchema>) => void): () => void {
    const handler = (changes: Record<string, chrome.storage.StorageChange>) => {
      const typedChanges: Partial<StorageSchema> = {};
      for (const [key, change] of Object.entries(changes)) {
        let nextValue = change.newValue;
        // 与 get/set 保持同一套校验：变更事件同样不能把非法值透给调用方
        if (key === 'preferences') {
          nextValue = normalizePreferences(nextValue as Partial<UserPreferences> | undefined);
        } else if (key === 'floatingButtonSettings') {
          nextValue = normalizeFloatingButtonSettings(
            (nextValue as FloatingButtonSettings | undefined) ?? DEFAULTS.floatingButtonSettings,
          );
        } else if (key === 'tabClassificationSettings') {
          nextValue = normalizeTabClassificationSettings(nextValue);
        } else if (key === 'asrSettings') {
          nextValue = normalizeAsrSettings(nextValue);
        } else if (key === 'webmcpSettings') {
          nextValue = normalizeWebMcpSettings(nextValue);
        } else if (key === 'sitePolicy') {
          nextValue = normalizeSitePolicy(nextValue);
        }
        (typedChanges as Record<string, unknown>)[key] = nextValue;
      }
      callback(typedChanges);
    };

    browser.storage.onChanged.addListener(handler);
    return () => browser.storage.onChanged.removeListener(handler);
  }

  // ── 工具方法 ────────────────────────────────────────

  /** 清除所有配置（重置为默认值） */
  async clear(): Promise<void> {
    await this.storage.clear();
  }

  /** 获取默认配置快照 */
  getDefaults(): StorageSchema {
    return structuredClone(DEFAULTS);
  }
}
