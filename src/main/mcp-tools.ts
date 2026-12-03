/**
 * MCP 工具集（R1 基座 + R2 覆盖）。
 *
 * ## 设计原则：复用，不重写
 *   每个工具都只是把**已有的主进程能力**包一层 MCP schema。
 *   例如「启动实例」→ 直接调 `bots.startBot(id)`，
 *   而不是重新实现一遍进程拉起。好处：
 *   - 行为跟 UI 完全一致（不会出现「UI 里按钮点了没反应，AI 调却能」）
 *   - 改一处，两边生效
 *   - 测试面小
 *
 * ## 授权级别标注
 *   readonly  只读诊断，默认开
 *   mutating  启停 / 发消息，需确认
 *   config    改接入点 / 对接，需显式授权
 */
import type { McpToolDef, ToolPermission } from './mcp-protocol';
import * as bots from './bots';
import * as chat from './chat';
import * as diagnostics from './diagnostics';
import * as botEndpoints from './bot-endpoints';
import {
  coverageReport,
  callAction,
  isReadonlyAction,
  probeActionSchemas
} from './onebot-coverage';import {
  SNOWCAT_ACTIONS,
  SNOWCAT_ACTION_BASELINE,
  SNOWCAT_ACTION_COUNTS,
  classifyAction
} from './snowcat-actions';

/** 工具定义里需要的上下文（由上层注入，避免本文件依赖 electron）。 */
export interface McpToolContext {
  /** 拿用户数据目录 */
  userDataDir: () => string;
}

function str(args: Record<string, unknown>, key: string, fallback = ''): string {
  const v = args[key];
  return typeof v === 'string' ? v : fallback;
}

function num(args: Record<string, unknown>, key: string, fallback: number): number {
  const v = args[key];
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function bool(args: Record<string, unknown>, key: string, fallback = false): boolean {
  const v = args[key];
  return typeof v === 'boolean' ? v : fallback;
}

/** 空 schema（无参数）。 */
const NO_ARGS = { type: 'object' as const, properties: {} };

/**
 * 构造全部工具。
 */
export function buildMcpTools(ctx: McpToolContext): McpToolDef[] {
  const tools: McpToolDef[] = [];
  // ctx 目前只需要 userDataDir；先留接口，后续工具（如配置包导入）会用到。
  void ctx;

  /* --------------------------- 只读组 --------------------------- */

  tools.push({
    name: 'list_bots',
    description: '列出所有机器人实例（QQ 号、名称、运行状态、是否在运行、WebUI 端口）。只读。',
    inputSchema: NO_ARGS,
    permission: 'readonly',
    handler: () => {
      const list = bots.listBots();
      const states = bots.botStates();
      return {
        bots: list.map((b) => ({
          id: b.id,
          name: b.name,
          uin: b.uin,
          backend: b.backend,
          running: bots.botRunning(b.id),
          state: states[b.id]?.state ?? 'stopped',
          error: states[b.id]?.error,
          port: b.port
        }))
      };
    }
  });

  tools.push({
    name: 'bot_status',
    description: '查看单个机器人实例的详细状态：运行状态、进程、目录、日志尾部。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID（先用 list_bots 拿到）' }
      },
      required: ['botId']
    },
    permission: 'readonly',
    handler: (args) => {
      const id = str(args, 'botId');
      const bot = bots.getBot(id);
      if (!bot) throw new Error(`没有这个实例：${id}`);
      const states = bots.botStates();
      return {
        id: bot.id,
        name: bot.name,
        uin: bot.uin,
        running: bots.botRunning(id),
        pid: bots.botPid(id),
        state: states[id]?.state,
        error: states[id]?.error,
        dirs: bots.botDirs(id),
        logTail: bots.botLogTail(id, 30)
      };
    }
  });

  tools.push({
    name: 'bot_log',
    description: '读取指定实例的运行日志尾部。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' },
        lines: { type: 'number', description: '读取行数，默认 100，上限 500' }
      },
      required: ['botId']
    },
    permission: 'readonly',
    handler: (args) => {
      const id = str(args, 'botId');
      const lines = Math.min(Math.max(num(args, 'lines', 100), 1), 500);
      if (!bots.getBot(id)) throw new Error(`没有这个实例：${id}`);
      return { botId: id, lines: bots.botLogTail(id, lines) };
    }
  });

  tools.push({
    name: 'runtime_health',
    description: '对所有实例做运行时健康体检（端口占用、僵尸进程、内核依赖等）。只读。',
    inputSchema: NO_ARGS,
    permission: 'readonly',
    handler: async () => {
      const all = await diagnostics.runtimeHealthAll();
      return { health: all };
    }
  });

  tools.push({
    name: 'list_endpoints',
    description: '查看实例的 OneBot 接入点（HTTP / WebSocket / SSE 服务器与客户端）及其启用状态。只读。',
    inputSchema: {
      type: 'object',
      properties: { botId: { type: 'string', description: '实例 ID' } },
      required: ['botId']
    },
    permission: 'readonly',
    handler: (args) => {
      const id = str(args, 'botId');
      if (!bots.getBot(id)) throw new Error(`没有这个实例：${id}`);
      return botEndpoints.readBotEndpoints(id);
    }
  });

  tools.push({
    name: 'quick_login_list',
    description: '列出实例上可用的快速登录账号列表。只读。',
    inputSchema: {
      type: 'object',
      properties: { botId: { type: 'string', description: '实例 ID' } },
      required: ['botId']
    },
    permission: 'readonly',
    handler: async (args) => {
      const id = str(args, 'botId');
      const list = await bots.botQuickLoginList(id);
      return { botId: id, accounts: list };
    }
  });

  /* --------------------------- 实例操作组 --------------------------- */

  tools.push({
    name: 'start_bot',
    description: '启动指定的机器人实例。属于实例操作级别。',
    inputSchema: {
      type: 'object',
      properties: { botId: { type: 'string', description: '实例 ID' } },
      required: ['botId']
    },
    permission: 'mutating',
    handler: async (args) => {
      const id = str(args, 'botId');
      const r = await bots.startBot(id);
      if (!r.ok) throw new Error(r.reason ?? '启动失败');
      return { botId: id, started: true };
    }
  });

  tools.push({
    name: 'stop_bot',
    description: '停止指定的机器人实例。属于实例操作级别。',
    inputSchema: {
      type: 'object',
      properties: { botId: { type: 'string', description: '实例 ID' } },
      required: ['botId']
    },
    permission: 'mutating',
    handler: async (args) => {
      const id = str(args, 'botId');
      const r = await bots.stopBot(id);
      if (!r.ok) throw new Error(r.reason ?? '停止失败');
      return { botId: id, stopped: true };
    }
  });

  tools.push({
    name: 'send_message',
    description: '通过机器人向指定会话发送消息。属于实例操作级别（会真的发出去）。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' },
        convKey: { type: 'string', description: '会话 key（先用 list_conversations 拿）' },
        text: { type: 'string', description: '消息文本' }
      },
      required: ['botId', 'convKey', 'text']
    },
    permission: 'mutating',
    handler: async (args) => {
      const id = str(args, 'botId');
      const convKey = str(args, 'convKey');
      const text = str(args, 'text');
      const r = await chat.chatSend(id, convKey, text);
      if (!r.ok) throw new Error(r.reason ?? '发送失败');
      return { botId: id, convKey, sent: true, result: r };
    }
  });

  tools.push({
    name: 'list_conversations',
    description: '列出实例的会话列表。只读。',
    inputSchema: {
      type: 'object',
      properties: { botId: { type: 'string', description: '实例 ID' } },
      required: ['botId']
    },
    permission: 'readonly',
    handler: async (args) => {
      const id = str(args, 'botId');
      const r = await chat.chatConversations(id);
      return r;
    }
  });

  /* --------------------------- 改配置组 --------------------------- */

  tools.push({
    name: 'toggle_endpoint',
    description: '启用/停用一个 OneBot 接入点。属于改配置级别。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' },
        kind: { type: 'string', description: '接入点类型：httpServers / httpClients / httpSseServers / websocketServers / websocketClients' },
        index: { type: 'number', description: '该类型下的序号（从 0 开始）' },
        enable: { type: 'boolean', description: 'true=启用，false=停用' }
      },
      required: ['botId', 'kind', 'index', 'enable']
    },
    permission: 'config',
    handler: (args) => {
      const id = str(args, 'botId');
      const r = botEndpoints.toggleBotEndpoint(id, str(args, 'kind'), num(args, 'index', 0), bool(args, 'enable'));
      if (!r.ok) throw new Error(r.reason ?? '操作失败');
      return r;
    }
  });

  tools.push({
    name: 'delete_endpoint',
    description: '删除一个 OneBot 接入点。属于改配置级别（不可逆）。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' },
        kind: { type: 'string', description: '接入点类型' },
        index: { type: 'number', description: '序号' }
      },
      required: ['botId', 'kind', 'index']
    },
    permission: 'config',
    handler: (args) => {
      const id = str(args, 'botId');
      const r = botEndpoints.deleteBotEndpoint(id, str(args, 'kind'), num(args, 'index', 0));
      if (!r.ok) throw new Error(r.reason ?? '删除失败');
      return r;
    }
  });

  /* --------------------------- OneBot 动作组（R2） --------------------------- */

  tools.push({
    name: 'onebot_actions',
    description:
      '列出本机支持的全部 OneBot 动作（SnowCat 内核实测基线：' +
      `${SNOWCAT_ACTION_COUNTS.total} 个，其中 v11 标准 ${SNOWCAT_ACTION_COUNTS.v11} 个、` +
      `SnowCat 独门 ${SNOWCAT_ACTION_COUNTS.snowcat} 个）。` +
      '每条标出分类，独门动作也能用 onebot_call 调。只读。',
    inputSchema: NO_ARGS,
    permission: 'readonly',
    handler: () => ({
      total: SNOWCAT_ACTION_COUNTS.total,
      v11: SNOWCAT_ACTION_COUNTS.v11,
      snowcat: SNOWCAT_ACTION_COUNTS.snowcat,
      baselineSource: SNOWCAT_ACTION_BASELINE.baselineSource,
      generatedAt: SNOWCAT_ACTION_BASELINE.generatedAt,
      actions: SNOWCAT_ACTIONS.map((a) => ({ action: a, kind: classifyAction(a), readonly: isReadonlyAction(a) }))
    })
  });

  tools.push({
    name: 'onebot_action_schema',
    description:
      '查某个动作的参数说明（payloadSchema / 示例 / 返回结构）。' +
      '参数说明需要内核在线才能拿到 —— 探测不到时会明确说明。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' },
        action: { type: 'string', description: '动作名，如 send_group_msg' }
      },
      required: ['botId', 'action']
    },
    permission: 'readonly',
    handler: async (args) => {
      const botId = str(args, 'botId');
      const action = str(args, 'action');
      const known = SNOWCAT_ACTIONS.includes(action);
      const probe = await probeActionSchemas(botId);
      const schema = probe.actions[action];
      return {
        action,
        known,
        kind: classifyAction(action),
        readonly: isReadonlyAction(action),
        schema: schema ?? null,
        probeError: probe.error,
        hint: schema
          ? undefined
          : '该动作在内核探测时不可用（可能需要 QQ 在线，或内核版本不含此动作）。参数请参考 OneBot v11 规范或 SnowCat 源码。'
      };
    }
  });

  tools.push({
    name: 'onebot_query',
    description:
      '调用只读类的 OneBot 动作（仅限 get_ / fetch_ 前缀，如 get_login_info、get_group_list）。' +
      '属于只读级别，但**仅限查询** —— 写操作请用 onebot_call。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID（先用 list_bots 拿到）' },
        action: { type: 'string', description: '动作名，如 get_login_info' },
        params: { type: 'object', description: '动作参数（大部分查询动作不需要参数）' }
      },
      required: ['botId', 'action']
    },
    permission: 'readonly',
    handler: async (args) => {
      const botId = str(args, 'botId');
      const action = str(args, 'action');
      if (!isReadonlyAction(action)) {
        throw new Error(
          `动作 ${action} 不是只读查询 —— 本工具只接受 get_ / fetch_ 前缀的动作。` +
            '写操作请用 onebot_call。'
        );
      }
      const params = (args.params ?? {}) as Record<string, unknown>;
      const r = await callAction(botId, action, params);
      if (!r.ok) throw new Error(r.reason ?? `动作 ${action} 调用失败`);
      return { action, status: r.status, elapsedMs: r.elapsedMs, data: r.body };
    }
  });

  tools.push({
    name: 'onebot_call',
    description:
      '调用任意 OneBot v11 / SnowCat 动作（内核支持什么就能调什么）。' +
      '属于实例操作级别 —— 可能真的发消息、改资料、撤回消息。' +
      '可用动作见 onebot_actions（含 ' +
      `${SNOWCAT_ACTION_COUNTS.snowcat} 个 SnowCat 独门动作）。`,
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' },
        action: { type: 'string', description: '动作名，如 send_group_msg、nc_get_user_status' },
        params: { type: 'object', description: '动作参数（按内核该动作的 schema 传）' }
      },
      required: ['botId', 'action']
    },
    permission: 'mutating',
    handler: async (args) => {
      const botId = str(args, 'botId');
      const action = str(args, 'action');
      const params = (args.params ?? {}) as Record<string, unknown>;
      const r = await callAction(botId, action, params);
      if (!r.ok) throw new Error(r.reason ?? `动作 ${action} 调用失败`);
      return { action, status: r.status, elapsedMs: r.elapsedMs, data: r.body };
    }
  });

  tools.push({
    name: 'onebot_coverage',
    description:
      '动作覆盖度报告：内核实际支持哪些动作、本机基线支持哪些、**差哪些**。' +
      '动作层面缺口已闭合（onebot_call 可调任意动作），' +
      '剩下的缺口是「参数说明」—— 探测不到 schema 时会明确说明。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string', description: '实例 ID' }
      },
      required: ['botId']
    },
    permission: 'readonly',
    handler: async (args) => coverageReport(str(args, 'botId'))
  });

  return tools;
}

/** 按授权级别分组统计（设置页展示用）。 */
export function countByPermission(tools: McpToolDef[]): Record<ToolPermission, number> {
  const out: Record<ToolPermission, number> = { readonly: 0, mutating: 0, config: 0 };
  for (const t of tools) out[t.permission]++;
  return out;
}
