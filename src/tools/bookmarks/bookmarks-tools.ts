import type {
  IJsonRpcClient,
  ToolDefinition,
  PreflightResult,
  BookmarkTreeNode,
} from '@/shared/types';

/** 在书签树中按节点 ID 递归查找节点。 */
function findBookmarkNode(nodes: BookmarkTreeNode[], nodeId: string): BookmarkTreeNode | undefined {
  for (const node of nodes) {
    if (node.id === nodeId) {
      return node;
    }
    if (node.children) {
      const found = findBookmarkNode(node.children, nodeId);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

/** 将书签树裁剪到指定最大层数（depth 从 1 开始计）。 */
function pruneBookmarkTree(nodes: BookmarkTreeNode[], depth: number): BookmarkTreeNode[] {
  return nodes.map((node) => {
    if (!node.children) {
      return node;
    }
    if (depth <= 1) {
      const pruned = { ...node };
      delete pruned.children;
      return pruned;
    }
    return { ...node, children: pruneBookmarkTree(node.children, depth - 1) };
  });
}

/**
 * bookmark_search：按关键字/标题/URL 搜索书签。
 */
export function createBookmarkSearchTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'bookmark_search',
    description: '搜索浏览器书签，可按关键字、标题或 URL 匹配。需要书签 ID 时先从这里查。',
    category: 'bookmarks',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键字' },
      },
      required: ['query'],
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        const data = await rpc.request('bookmarks.search', params);
        return { success: true, data };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    },
  };
}

/**
 * bookmark_add：添加书签或文件夹。
 */
export function createBookmarkAddTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'bookmark_add',
    description:
      '添加书签或书签文件夹：提供 url 时创建书签，不提供 url 时创建文件夹。可用 bookmark_search 查 parentId 把书签放进指定文件夹。',
    category: 'bookmarks',
    riskLevel: 'low',
    sideEffect: 'write',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        parentId: { type: 'string', description: '父文件夹 ID（可选，不传则创建到其他书签）' },
        index: { type: 'number', description: '插入位置索引' },
        title: { type: 'string', description: '书签标题' },
        url: { type: 'string', description: '书签 URL（不传则创建文件夹）' },
      },
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        const data = await rpc.request('bookmarks.create', params);
        return { success: true, data };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    },
  };
}

/**
 * bookmark_edit：修改书签标题/URL（不含移动位置）。
 */
export function createBookmarkEditTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'bookmark_edit',
    description:
      '修改书签或文件夹的标题和 URL。注意：本工具不能移动书签位置，移动请用 bookmark_move。',
    category: 'bookmarks',
    riskLevel: 'medium',
    sideEffect: 'write',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要修改的书签 ID' },
        title: { type: 'string', description: '新标题' },
        url: { type: 'string', description: '新 URL' },
      },
      required: ['id'],
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        const { id, title, url } = params;
        const data = await rpc.request('bookmarks.update', { id, changes: { title, url } });
        return { success: true, data };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    },
  };
}

/**
 * bookmark_move：把书签移动到其他文件夹/位置。
 */
export function createBookmarkMoveTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'bookmark_move',
    description:
      '把书签移动到其他文件夹或位置。目标文件夹 ID 可用 bookmark_search 查到。整理书签分类时使用。',
    category: 'bookmarks',
    riskLevel: 'medium',
    sideEffect: 'write',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要移动的书签 ID' },
        parentId: { type: 'string', description: '目标父文件夹 ID' },
        index: { type: 'number', description: '目标文件夹中的位置索引' },
      },
      required: ['id'],
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        const { id, parentId, index } = params;
        const data = await rpc.request('bookmarks.move', {
          id,
          destination: { parentId, index },
        });
        return { success: true, data };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    },
  };
}

/**
 * bookmark_remove：删除书签（高风险，保留 preflight）。
 */
export function createBookmarkRemoveTool(rpc: IJsonRpcClient): ToolDefinition {
  const preflight = async (params: Record<string, unknown>): Promise<PreflightResult> => {
    const ids: string[] = [];
    if (typeof params.id === 'string') {
      ids.push(params.id);
    }
    if (Array.isArray(params.idList)) {
      ids.push(...(params.idList as string[]));
    }

    const results = await Promise.allSettled(
      ids.map(
        (id) => rpc.request('bookmarks.get', { id }) as Promise<{ title?: string; url?: string }>,
      ),
    );

    const affectedObjects = results
      .filter((r) => r.status === 'fulfilled')
      .map((r) => {
        const bm = (r as PromiseFulfilledResult<{ title?: string; url?: string }>).value;
        return {
          type: 'bookmark' as const,
          title: bm.title,
          url: bm.url,
          reason: '即将删除此书签',
        };
      });

    const warnings: string[] = [];
    if (ids.length > 5) {
      warnings.push(`正在批量删除 ${ids.length} 个书签，请确认操作。`);
    }

    return { affectedObjects, warnings };
  };

  return {
    name: 'bookmark_remove',
    description: '删除书签或文件夹。删除不可恢复，需用户确认。',
    category: 'bookmarks',
    riskLevel: 'high',
    sideEffect: 'destructive',
    siteScoped: false,
    confirmationRequired: true,
    resultSensitivity: 'low',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要删除的书签 ID（与 idList 二选一）' },
        idList: {
          type: 'array',
          items: { type: 'string' },
          description: '要删除的书签 ID 列表（与 id 二选一）',
        },
      },
    },
    requireBackground: true,
    preflight,
    execute: async (params) => {
      try {
        await rpc.request('bookmarks.delete', params);
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    },
  };
}

/**
 * bookmark_tree：获取完整书签树，或指定节点下的子树。
 */
export function createBookmarkTreeTool(rpc: IJsonRpcClient): ToolDefinition {
  return {
    name: 'bookmark_tree',
    description:
      '获取书签树结构（含文件夹层级）。可选传入 nodeId 只查看该节点及其子树，避免展开整棵树；可选传入 limit 限制返回的最大层数，避免单次返回内容过多。节点 ID 可用 bookmark_search 查询。',
    category: 'bookmarks',
    riskLevel: 'low',
    sideEffect: 'none',
    siteScoped: false,
    confirmationRequired: false,
    resultSensitivity: 'sensitive',
    schema: {
      type: 'object',
      properties: {
        nodeId: {
          type: 'string',
          description: '要查看的节点（文件夹）ID；不传则返回完整书签树',
        },
        limit: {
          type: 'number',
          description: '返回树的最大层数（正整数，1 表示只返回当前节点）；不传则不限制',
        },
      },
    },
    requireBackground: true,
    execute: async (params) => {
      try {
        let limit: number | undefined;
        if (params.limit !== undefined) {
          if (
            typeof params.limit !== 'number' ||
            !Number.isInteger(params.limit) ||
            params.limit < 1
          ) {
            return { success: false, error: 'limit 必须为正整数' };
          }
          limit = params.limit;
        }

        const nodeId = typeof params.nodeId === 'string' ? params.nodeId.trim() : '';
        const data = await rpc.request('bookmarks.getTree', {});

        let tree: BookmarkTreeNode[] | undefined;
        if (nodeId) {
          const allNodes = Array.isArray(data) ? (data as BookmarkTreeNode[]) : [];
          const node = findBookmarkNode(allNodes, nodeId);
          if (!node) {
            return { success: false, error: `未找到书签节点：${nodeId}` };
          }
          tree = [node];
        } else if (limit !== undefined) {
          tree = Array.isArray(data) ? (data as BookmarkTreeNode[]) : [];
        }

        if (tree && limit !== undefined) {
          tree = pruneBookmarkTree(tree, limit);
        }
        return { success: true, data: tree ?? data };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    },
  };
}
