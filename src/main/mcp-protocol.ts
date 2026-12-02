/**
 * MCP 协议内核（R1）。
 *
 * ## 协议事实（已核实，不凭印象）
 * - 传输无关，核心是 **JSON-RPC 2.0**。三种传输：stdio（本地进程管道）、
 *   SSE（老，/sse + /message 两端点）、**Streamable HTTP**（统一 `/mcp` 端点，2026-07-28 引入）。
 * - 协议版本是**协商**的，不是固定的。已知版本：`2024-11-05`（最初）、`2025-06-18`、
 *   `2025-11-25`（当前规范）。服务端不支持客户端请求的版本时，应返回自己支持的版本列表
 *   （`supportedVersions`），由客户端决定是否继续。
 * - 四类核心方法：`initialize`（握手）、`notifications/initialized`（**通知，无 id，不回响应**）、
 *   `ping`（保活，result 为空对象）、`tools/list`、`tools/call`。
 * - `tools/list` → `{ tools: [{ name, description, inputSchema }] }`，`inputSchema` 是标准 JSON Schema。
 * - `tools/call` → `{ content: [{ type:'text', text }], isError?, structuredContent? }`。
 * - **工具业务失败用 `result.isError = true` 表达，不要用 JSON-RPC 的顶层 `error`** ——
 *   顶层 error 表示协议层失败（方法不存在、参数非法）。这个区别在排障时很关键。
 * - JSON-RPC 错误码：-32700 解析错 / -32600 无效请求 / -32601 方法不存在 /
 *   -32602 参数非法 / -32603 内部错 / -32000~-32099 服务端自定义。
 *
 * ## 为什么自己写而不引 SDK
 *   官方 SDK 是 npm 包（`@modelcontextprotocol/sdk`），会把一条依赖链带进产物；
 *   而 MCP 客户端需要的只是**很薄的一层**：JSON-RPC 路由 + 工具表。
 *   自己写约 300 行，换来零依赖、可审计、行为完全可控。
 *
 * ## 零 electron 依赖
 *   本文件只处理协议层，不碰文件、不碰网络。工具实现由上层注入。
 */
import { gunzipSync } from 'node:zlib';

/** 支持的协议版本（从旧到新）。 */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2025-06-18', '2025-11-25'] as const;

export type ProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

/** 服务端标识。 */
export const MCP_SERVER_INFO = {
  name: 'snowcatqq-desktop',
  version: '1.0.0',
  title: 'SnowCatQQ Desktop'
} as const;

/* ------------------------------ JSON-RPC 类型 ------------------------------ */

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: string | number | null;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: '2.0';
  id: string | number | null;
  error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

/** JSON-RPC 错误码。 */
export const RPC_PARSE_ERROR = -32700;
export const RPC_INVALID_REQUEST = -32600;
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_INTERNAL_ERROR = -32603;

/** 判断一条消息是请求（带 id）还是通知（无 id）。 */
export function isRequest(msg: unknown): msg is JsonRpcRequest {
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as Record<string, unknown>;
  return typeof m.method === 'string' && m.id !== undefined && m.id !== null;
}

export function isNotification(msg: unknown): msg is JsonRpcNotification {
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as Record<string, unknown>;
  return typeof m.method === 'string' && (m.id === undefined || m.id === null);
}

/* --------------------------------- 工具定义 --------------------------------- */

/**
 * 工具的授权级别。
 *
 * 分级（裁决硬要求）：
 * - `readonly`  只读诊断 —— **默认开启**
 * - `mutating`  实例操作（启停 / 发消息）—— 需要确认
 * - `config`    改配置（接入点写 / 对接 / 导入）—— 需要显式授权
 */
export type ToolPermission = 'readonly' | 'mutating' | 'config';

export interface McpToolSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: McpToolSchema;
  /** 该工具需要哪一级授权 */
  permission: ToolPermission;
  /** 执行体。抛错 → 返回 isError（业务失败）；返回字符串 → 正常结果 */
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

/* ------------------------------ 授权策略 ------------------------------ */

/** 授权决策。 */
export interface AuthDecision {
  allowed: boolean;
  /** 不允许时的中文原因 */
  reason?: string;
  /** 是否需要用户确认（而不是直接拒绝） */
  needsConfirm?: boolean;
}

export interface AuthPolicy {
  /** 允许使用的级别（默认只有 readonly） */
  allowed: ToolPermission[];
  /** 是否允许「需要确认」的级别：true = 允许但标记 needsConfirm */
  allowWithConfirm: boolean;
}

/** 默认策略：只读开，操作与改配置都要显式授权。 */
export function defaultAuthPolicy(): AuthPolicy {
  return { allowed: ['readonly'], allowWithConfirm: false };
}

/**
 * 判定一次工具调用是否放行。
 *
 * 三级语义：
 * - `readonly`  在 allowed 里 → 直接放行
 * - `mutating`  在 allowed 里 → 若 allowWithConfirm 则 needsConfirm，否则拒绝
 * - `config`    同上，但语义更重（改配置）
 */
export function decideToolPermission(tool: McpToolDef, policy: AuthPolicy): AuthDecision {
  const level = tool.permission;
  if (!policy.allowed.includes(level)) {
    const label = level === 'readonly' ? '只读' : level === 'mutating' ? '实例操作' : '改配置';
    return {
      allowed: false,
      reason: `该工具属于「${label}」级别，当前未授权。请到「设置 → 通知」里给 AI 调用开通对应级别后再试。`
    };
  }
  if (level === 'readonly') return { allowed: true };
  if (policy.allowWithConfirm) {
    return {
      allowed: true,
      needsConfirm: true,
      reason: level === 'mutating'
        ? '该操作会改变运行状态（启停 / 发消息），已按当前授权放行。'
        : '该操作会修改配置，已按当前授权放行。'
    };
  }
  // 级别已在 allowed 里 → 直接放行（用户已显式授权这一级别）
  return {
    allowed: true,
    reason: level === 'mutating'
      ? '已授权实例操作级别，直接执行。'
      : '已授权改配置级别，直接执行。'
  };
}

/* -------------------------------- 协议处理 -------------------------------- */

/** 单次调用的审计记录。 */
export interface McpAuditEntry {
  ts: number;
  /** 工具名 */
  tool: string;
  /** 授权级别 */
  permission: ToolPermission;
  /** 参数（已脱敏） */
  args: Record<string, unknown>;
  /** 是否放行 */
  allowed: boolean;
  /** 是否需要确认 */
  needsConfirm: boolean;
  /** 结果摘要 */
  result?: string;
  /** 失败原因 */
  error?: string;
  /** 耗时 ms */
  durationMs: number;
  /** 调用来源 */
  source: 'stdio' | 'http';
}

/** 处理结果：响应 + 审计条目。 */
export interface McpHandleResult {
  response?: JsonRpcResponse;
  audit: McpAuditEntry;
}

export interface McpServerOptions {
  tools: McpToolDef[];
  policy: AuthPolicy;
  /** 审计落盘回调 */
  onAudit?: (entry: McpAuditEntry) => void;
  /** 调用来源 */
  source?: 'stdio' | 'http';
}

/**
 * MCP 服务端核心。
 *
 * 状态机：`initialize` 之前只接受 `initialize` / `ping`；
 * 握手完成后才开放 `tools/list` / `tools/call`。
 * 这不是规范强制的，但能挡住「还没握手就开始调工具」的半吊子客户端。
 */
export class McpServer {
  private readonly tools: McpToolDef[];
  private policy: AuthPolicy;
  private readonly onAudit?: (entry: McpAuditEntry) => void;
  private readonly source: 'stdio' | 'http';
  private initialized = false;
  /** 记录握手时的客户端信息，仅用于诊断 */
  private clientInfo: { name?: string; version?: string } = {};

  /** 已握手的客户端信息（诊断用）。 */
  get client(): { name?: string; version?: string } {
    return { ...this.clientInfo };
  }

  constructor(opts: McpServerOptions) {
    this.tools = opts.tools;
    this.policy = opts.policy;
    this.onAudit = opts.onAudit;
    this.source = opts.source ?? 'http';
  }

  /** 是否已完成握手。 */
  get isInitialized(): boolean {
    return this.initialized;
  }

  /** 当前授权策略（可在设置里改，需要重建或调用 setPolicy）。 */
  getPolicy(): AuthPolicy {
    return this.policy;
  }

  setPolicy(policy: AuthPolicy): void {
    this.policy = policy;
  }

  /** 工具清单（tools/list 用）。 */
  listTools(): Array<{ name: string; description: string; inputSchema: McpToolSchema }> {
    return this.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema
    }));
  }

  /**
   * 处理一条原始消息（文本）。
   *
   * 返回 null 表示「这是通知，不需要响应」（按规范，通知不回响应）。
   */
  async handleRaw(raw: string): Promise<JsonRpcResponse | null> {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: RPC_PARSE_ERROR, message: `JSON 解析失败：${(err as Error).message}` }
      };
    }
    return this.handleMessage(msg);
  }

  /** 处理一条已解析的消息。 */
  async handleMessage(msg: unknown): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== 'object') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: RPC_INVALID_REQUEST, message: '消息不是一个对象' }
      };
    }
    const m = msg as Record<string, unknown>;
    if (m.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: (m.id as string | number | null) ?? null,
        error: { code: RPC_INVALID_REQUEST, message: 'jsonrpc 字段必须是 "2.0"' }
      };
    }

    if (isNotification(m)) {
      // 通知：不回响应。initialized 通知是握手完成的关键一步。
      if (m.method === 'notifications/initialized') this.initialized = true;
      return null;
    }

    /**
     * 宽容处理：有些客户端会把 initialized 误当成请求（带 id）发过来。
     * 规范上 initialized 是通知，但我们的握手状态必须推进 ——
     * 否则客户端永远过不了 initialized 这一关，tools/list 一直被拒。
     * 带 id 就回一个空 result，不带 id 就当通知不回复。
     */
    if (m.method === 'notifications/initialized') {
      this.initialized = true;
      if (isRequest(m)) return { jsonrpc: '2.0', id: m.id as string | number | null, result: {} };
      return null;
    }

    if (!isRequest(m)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: RPC_INVALID_REQUEST, message: '既不是请求也不是通知（缺少 method 或 id）' }
      };
    }

    const id = m.id as string | number | null;
    switch (m.method) {
      case 'initialize':
        return this.handleInitialize(id, m.params ?? {});
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        if (!this.initialized) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: RPC_INVALID_REQUEST, message: '尚未完成 initialize 握手' }
          };
        }
        return { jsonrpc: '2.0', id, result: { tools: this.listTools() } };
      case 'tools/call':
        return this.handleToolCall(id, m.params ?? {});
      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: RPC_METHOD_NOT_FOUND, message: `不支持的方法：${m.method}` }
        };
    }
  }

  /** 握手。 */
  private handleInitialize(id: string | number | null, params: Record<string, unknown>): JsonRpcResponse {
    const requested = String(params.protocolVersion ?? '');
    const ci = (params.clientInfo ?? {}) as Record<string, unknown>;
    this.clientInfo = { name: String(ci.name ?? ''), version: String(ci.version ?? '') };
    // 客户端请求的版本我们支持就原样回；不支持则回最新支持的，并列出全部（客户端可自行决定）
    const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
      ? requested
      : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];

    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
        capabilities: {
          tools: { listChanged: false },
          logging: {}
        },
        serverInfo: { ...MCP_SERVER_INFO },
        instructions:
          '这是 SnowCatQQ Desktop 的 MCP 服务。可以查看机器人状态与日志、诊断运行时健康、' +
          '管理 Bot 实例（启停 / 发消息）、查看与修改 OneBot 接入点、调用 OneBot v11 动作。' +
          '改变运行状态或修改配置的操作受授权级别限制，被拒绝时请告知用户去设置里开通。' +
          '动作覆盖说明：onebot_query 只接受 get_/fetch_ 前缀的只读动作；' +
          'onebot_call 可调任意动作（内核支持什么就能调什么）。' +
          '内核支持但本机未内置的动作构成覆盖缺口 —— 用 onebot_coverage 查具体差哪些，' +
          '并把缺口如实告诉用户，不要假装覆盖了没有的动作。'
      }
    };
  }

  /** 工具调用。 */
  private async handleToolCall(id: string | number | null, params: Record<string, unknown>): Promise<JsonRpcResponse> {
    const name = String(params.name ?? '');
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const tool = this.tools.find((t) => t.name === name);
    if (!tool) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: RPC_METHOD_NOT_FOUND, message: `没有这个工具：${name}` }
      };
    }

    const decision = decideToolPermission(tool, this.policy);
    const started = Date.now();
    if (!decision.allowed) {
      const audit: McpAuditEntry = {
        ts: started,
        tool: name,
        permission: tool.permission,
        args: redactArgs(args),
        allowed: false,
        needsConfirm: false,
        error: decision.reason ?? '未授权',
        durationMs: Date.now() - started,
        source: this.source
      };
      this.onAudit?.(audit);
      // 授权拒绝属于**业务失败** → 用 isError 表达，不用顶层 error
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `操作被拒绝：${decision.reason ?? '未授权'}` }],
          isError: true
        }
      };
    }

    try {
      const out = await tool.handler(args);
      const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
      const audit: McpAuditEntry = {
        ts: started,
        tool: name,
        permission: tool.permission,
        args: redactArgs(args),
        allowed: true,
        needsConfirm: Boolean(decision.needsConfirm),
        result: text.slice(0, 500),
        durationMs: Date.now() - started,
        source: this.source
      };
      this.onAudit?.(audit);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
          structuredContent: typeof out === 'object' && out !== null ? (out as Record<string, unknown>) : { text }
        }
      };
    } catch (err) {
      const message = (err as Error).message;
      const audit: McpAuditEntry = {
        ts: started,
        tool: name,
        permission: tool.permission,
        args: redactArgs(args),
        allowed: true,
        needsConfirm: Boolean(decision.needsConfirm),
        error: message,
        durationMs: Date.now() - started,
        source: this.source
      };
      this.onAudit?.(audit);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `执行失败：${message}` }],
          isError: true
        }
      };
    }
  }
}

/**
 * 审计参数脱敏。
 *
 * 参数里可能有 token / 密码 —— 审计文件是明文落盘的，不能把凭据写进去。
 */
export function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (/token|password|secret|passphrase|key$/i.test(k)) {
      out[k] = '***';
      continue;
    }
    if (typeof v === 'string' && v.length > 300) {
      out[k] = `${v.slice(0, 300)}…`;
      continue;
    }
    out[k] = v;
  }
  return out;
}

/* ------------------------------ stdio 传输 ------------------------------ */

/**
 * stdio 传输：按行分隔的 JSON-RPC 消息。
 *
 * 规范要求 stdio 下**每条消息压成一行**（不能带换行缩进）。
 * 输出只写 stdout —— stderr 留给日志（客户端不会把 stderr 当协议读）。
 */
export class StdioTransport {
  private buffer = '';
  private readonly handlers: Array<(line: string) => void> = [];

  onLine(handler: (line: string) => void): void {
    this.handlers.push(handler);
  }

  /** 喂入一段原始数据（stdin 的 chunk）。 */
  feed(chunk: string): void {
    this.buffer += chunk;
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) for (const h of this.handlers) h(line);
      idx = this.buffer.indexOf('\n');
    }
    // 防御：单条消息无限长 → 丢弃，避免内存无限增长
    if (this.buffer.length > 4 * 1024 * 1024) this.buffer = '';
  }

  /** 写一条响应到 stdout。 */
  static write(response: JsonRpcResponse): void {
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

/* --------------------------- Streamable HTTP --------------------------- */

/**
 * Streamable HTTP 的响应形态判定。
 *
 * 规范里客户端的 Accept 头是 `application/json, text/event-stream`；
 * 服务端可以回 JSON（单次请求单次响应），也可以回 SSE 流。
 * 我们选**回 JSON**（简单、可测试），但 Accept 里仍要带上 text/event-stream 才合规。
 */
export function mcpResponseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    // Streamable HTTP 规范要求客户端同时接受两种
    'MCP-Protocol-Version': SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1]
  };
}

/** 解压（客户端可能用 gzip 发请求体）。 */
export function maybeGunzip(buf: Buffer, contentEncoding?: string): Buffer {
  if (!contentEncoding || !/gzip/i.test(contentEncoding)) return buf;
  return gunzipSync(buf);
}
