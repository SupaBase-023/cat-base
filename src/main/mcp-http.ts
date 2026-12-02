/**
 * MCP 的 HTTP 传输（Streamable HTTP 形态）。
 *
 * ## 安全要点（这是对外暴露的能力，必须做对）
 * - **只监听 127.0.0.1**：不绑 0.0.0.0，不接受局域网访问。理由：本机 6099 WebUI
 *   已经是无鉴权面，再开一个 0.0.0.0 的 AI 入口是给自己挖坑。
 * - **Bearer 鉴权**：即使在回环，也要 token —— 回环端口是可以被本机其他进程连的，
 *   而同机的恶意网页可以通过 DNS rebinding 打到回环端口。
 * - **Origin 校验**：拒绝带 `Origin` 且不是本机源的请求（挡跨站）。
 * - **只接受 POST /mcp**：GET 不返回数据流。
 *
 * ## 协议形态
 * 客户端 `POST /mcp`，`Accept: application/json, text/event-stream`。
 * 我们回 JSON（单请求单响应），这是规范允许的一种；SSE 是另一种。
 */
import http from 'node:http';
import { McpServer, mcpResponseHeaders, type JsonRpcResponse } from './mcp-protocol';

export interface McpHttpOptions {
  server: McpServer;
  /** Bearer token */
  token: string;
  /** 端口 */
  port: number;
  /** 监听地址，固定回环 */
  host?: string;
  /** 收到请求时的日志钩子 */
  onLog?: (msg: string) => void;
}

/** 判断是否同源（挡跨站 / DNS rebinding）。 */
export function isAllowedOrigin(origin: string | undefined, host: string): boolean {
  if (!origin) return true; // 没有 Origin（脚本 / curl）→ 放行，靠 token 兜底
  try {
    const u = new URL(origin);
    // 只允许 loopback 主机名
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return true;
    // 与监听 host 同名也算
    return h === host.toLowerCase();
  } catch {
    return false;
  }
}

/** 常量时间比较，避免 token 逐字节比较导致的时序侧信道。 */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 从请求头里取 Bearer token。 */
export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

export class McpHttpServer {
  private readonly server: McpServer;
  private readonly token: string;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly onLog?: (msg: string) => void;
  private http: http.Server | null = null;
  private boundPort = 0;

  constructor(opts: McpHttpOptions) {
    this.server = opts.server;
    this.token = opts.token;
    this.host = opts.host ?? '127.0.0.1';
    this.requestedPort = opts.port;
    this.onLog = opts.onLog;
  }

  get port(): number {
    return this.boundPort;
  }

  get running(): boolean {
    return this.http !== null;
  }

  /** 启动监听。 */
  start(): Promise<number> {
    if (this.http) return Promise.resolve(this.boundPort);
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handle(req, res);
      });
      srv.once('error', reject);
      srv.listen(this.requestedPort, this.host, () => {
        const addr = srv.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
        this.http = srv;
        this.onLog?.(`MCP HTTP 已监听 http://${this.host}:${this.boundPort}/mcp`);
        resolve(this.boundPort);
      });
    });
  }

  /** 停止。 */
  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.http) return resolve();
      const s = this.http;
      this.http = null;
      s.close(() => resolve());
      // 兜底：强制关掉 keep-alive 连接，否则 close 会挂着
      s.closeAllConnections?.();
    });
  }

  /** 处理一个 HTTP 请求。 */
  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? '/';

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' });
      res.end(JSON.stringify({ error: 'method_not_allowed', message: 'MCP 端点只接受 POST' }));
      return;
    }

    if (url.split('?')[0] !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found', message: 'MCP 端点是 /mcp' }));
      return;
    }

    const origin = req.headers.origin;
    if (!isAllowedOrigin(origin, this.host)) {
      this.onLog?.(`MCP 拒绝跨站请求：Origin=${origin}`);
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden', message: '不允许的 Origin' }));
      return;
    }

    const bearer = extractBearer(req.headers.authorization);
    if (!bearer || !safeEqual(bearer, this.token)) {
      this.onLog?.('MCP 拒绝请求：Bearer token 缺失或不匹配');
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'Bearer realm="SnowCatQQ Desktop MCP"'
      });
      res.end(JSON.stringify({ error: 'unauthorized', message: '需要有效的 Bearer token' }));
      return;
    }

    const body = await readBody(req);
    if (body === null) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad_request', message: '请求体读取失败' }));
      return;
    }

    // body 可能是单条消息，也可能是 JSON-RPC 批量数组
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (err) {
      res.writeHead(200, mcpResponseHeaders());
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `JSON 解析失败：${(err as Error).message}` }
        } satisfies JsonRpcResponse)
      );
      return;
    }

    if (Array.isArray(parsed)) {
      const out: JsonRpcResponse[] = [];
      for (const item of parsed) {
        const r = await this.server.handleMessage(item);
        if (r) out.push(r);
      }
      res.writeHead(200, mcpResponseHeaders());
      res.end(JSON.stringify(out));
      return;
    }

    const response = await this.server.handleMessage(parsed);
    if (!response) {
      // 通知：202 Accepted，无响应体
      res.writeHead(202, mcpResponseHeaders());
      res.end();
      return;
    }
    res.writeHead(200, mcpResponseHeaders());
    res.end(JSON.stringify(response));
  }
}

/** 读取请求体（限制大小）。 */
function readBody(req: http.IncomingMessage, limit = 8 * 1024 * 1024): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}
