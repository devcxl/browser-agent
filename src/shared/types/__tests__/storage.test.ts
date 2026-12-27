import { describe, it, expect } from 'vitest';
import type {
  StorageSchema,
  AgentSettings,
  ExpertModeSettings,
  UserPreferences,
  DbConversation,
  DbMessage,
  IConfigStore,
} from '../storage';
import {
  DB_NAME,
  DB_VERSION,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_CHAT_COLUMN_WIDTH,
  MIN_CHAT_COLUMN_WIDTH,
  MAX_CHAT_COLUMN_WIDTH,
  normalizeChatColumnWidth,
} from '../storage';

describe('Storage types', () => {
  describe('StorageSchema', () => {
    it('should define the full storage schema', () => {
      const schema: StorageSchema = {
        providers: [],
        agentSettings: {
          maxToolRounds: 99,
          contextWindowTokens: 128000,
          systemPrompt: '',
        },
        expertModeSettings: { enabled: false, switches: {} },
        preferences: {
          theme: 'system',
          sidebarExpanded: true,
          chatDetailLevel: 'standard',
          chatColumnWidth: 920,
          readOnlyMode: false,
        },
        skills: [],
        skillSubscriptions: [],
        jevSettings: { enabled: false, apiKey: '' },
        tabClassificationSettings: { candidateCategories: [] },
        asrSettings: { defaultEngine: 'browser', providers: [] },
        webmcpSettings: { enabled: false, allowedOrigins: [] },
        sitePolicy: { version: 1, sites: {} },
        floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
      };
      expect(schema.agentSettings.maxToolRounds).toBe(99);
    });
  });

  describe('AgentSettings', () => {
    it('should accept agent settings', () => {
      const s: AgentSettings = {
        maxToolRounds: 10,
        contextWindowTokens: 128000,
        systemPrompt: '',
      };
      expect(s.maxToolRounds).toBe(10);
    });
  });

  describe('ExpertModeSettings', () => {
    it('should accept expert mode settings', () => {
      const s: ExpertModeSettings = { enabled: true, switches: { proxy: true } };
      expect(s.enabled).toBe(true);
    });
  });

  describe('UserPreferences', () => {
    it('should accept user preferences', () => {
      const p: UserPreferences = {
        theme: 'dark',
        sidebarExpanded: false,
        chatDetailLevel: 'standard',
        chatColumnWidth: 920,
        readOnlyMode: false,
      };
      expect(p.theme).toBe('dark');
    });
  });

  describe('DB_NAME and DB_VERSION', () => {
    it('should have correct values', () => {
      expect(DB_NAME).toBe('browser-agent-db');
      expect(DB_VERSION).toBe(4);
    });
  });

  describe('DEFAULT_SYSTEM_PROMPT', () => {
    it('引导 page_snapshot → 页面交互 ref 流程，并说明敏感字段与降级边界', () => {
      expect(DEFAULT_SYSTEM_PROMPT).toContain('page_snapshot');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('page_click');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('page_type');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('page_navigate');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('ref');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('selector');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('sensitive-field');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('task_request_handover');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('navigation-timeout');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('unsupported-interaction');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('stable for the same element');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('incremental');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('waitTimeoutMs');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('includeSnapshot');
      expect(DEFAULT_SYSTEM_PROMPT).toContain('ambiguous-target');
    });
  });

  describe('DbConversation', () => {
    it('should accept db conversation', () => {
      const c: DbConversation = {
        id: 'c-1',
        title: 'Test',
        titleGenerated: true,
        createdAt: 0,
        updatedAt: 0,
        summary: null,
        summaryUpToIndex: 0,
        sensitiveDataGranted: false,
      };
      expect(c.id).toBe('c-1');
    });
  });

  describe('DbMessage', () => {
    it('should accept db message', () => {
      const m: DbMessage = {
        id: 'm-1',
        conversationId: 'c-1',
        role: 'user',
        content: 'Hello',
        timestamp: 0,
      };
      expect(m.conversationId).toBe('c-1');
    });
  });

  describe('normalizeChatColumnWidth', () => {
    it('非法值回退默认 920', () => {
      expect(normalizeChatColumnWidth(undefined)).toBe(DEFAULT_CHAT_COLUMN_WIDTH);
      expect(normalizeChatColumnWidth(null)).toBe(DEFAULT_CHAT_COLUMN_WIDTH);
      expect(normalizeChatColumnWidth('1200')).toBe(DEFAULT_CHAT_COLUMN_WIDTH);
      expect(normalizeChatColumnWidth(Number.NaN)).toBe(DEFAULT_CHAT_COLUMN_WIDTH);
      expect(normalizeChatColumnWidth(Number.POSITIVE_INFINITY)).toBe(DEFAULT_CHAT_COLUMN_WIDTH);
    });

    it('越界 clamp 到 920–1400 并按 20px 步进取整', () => {
      expect(normalizeChatColumnWidth(MIN_CHAT_COLUMN_WIDTH - 100)).toBe(MIN_CHAT_COLUMN_WIDTH);
      expect(normalizeChatColumnWidth(MAX_CHAT_COLUMN_WIDTH + 100)).toBe(MAX_CHAT_COLUMN_WIDTH);
      expect(normalizeChatColumnWidth(1024)).toBe(1020);
      expect(normalizeChatColumnWidth(1200)).toBe(1200);
    });
  });

  describe('IConfigStore', () => {
    it('should define the config store interface', () => {
      const store: IConfigStore = {
        get: async <T>() => ({}) as T,
        set: async () => {},
        getAll: async () => ({
          providers: [],
          agentSettings: {
            maxToolRounds: 99,
            contextWindowTokens: 128000,
            systemPrompt: '',
          },
          expertModeSettings: { enabled: false, switches: {} },
          preferences: {
            theme: 'system',
            sidebarExpanded: true,
            chatDetailLevel: 'standard',
            chatColumnWidth: 920,
            readOnlyMode: false,
          },
          skills: [],
          skillSubscriptions: [],
          jevSettings: { enabled: false, apiKey: '' },
          tabClassificationSettings: { candidateCategories: [] },
          asrSettings: { defaultEngine: 'browser', providers: [] },
          webmcpSettings: { enabled: false, allowedOrigins: [] },
          sitePolicy: { version: 1, sites: {} },
          floatingButtonSettings: { enabled: true, position: null, blacklist: [] },
        }),
        patch: async () => {},
        onChange: () => () => {},
      };
      expect(typeof store.get).toBe('function');
    });
  });
});
