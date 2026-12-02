/**
 * MCP 服务管理器：把协议内核、授权、审计、HTTP 传输组装成一个可开关的服务。
 *
 * 生命周期：
 *   主进程启动 → initMcp(userDataDir) 读授权配置
 *   用户在设置里开 → startMcp() 起 HTTP 监听
 *   应用退出 → stopMcp()
 *
 * ## 为什么不默认开
 *   MCP 是一个「AI 能操控本机机器人」的入口。即便有 token + 回环，
 *   默认关闭、用户显式开启，是这类能力应有的姿态。
 */
import { McpServer, type AuthPolicy, type McpAuditEntry } from './mcp-protocol';
import { McpAuthStore, defaultStoredAuth, type StoredAuth } from './mcp-auth';
import { McpHttpServer } from './mcp-http';
import { buildMcpTools, countByPermission } from './mcp-tools';
import path from 'node:path';
import fs from 'node:fs';

export interface McpServiceState {
  enabled: boolean;
  running: boolean;
  port: number;
  host: string;
  /** 已授权的级别 */
  allowed: Array<'readonly' | 'mutating' | 'config'>;
  /** 操作级是否允许直接执行（false = 每次要确认） */
  allowWithConfirm: boolean;
  /** 工具数量统计 */
  tools: { total: number; readonly: number; mutating: number; config: number };
  /** token 是否已生成（不返回 token 本身） */
  tokenSet: boolean;
}

class McpService {
  private store: McpAuthStore | null = null;
  private server: McpServer | null = null;
  private http: McpHttpServer | null = null;
  private userDataDir = '';

  /** 初始化（读授权配置 + 建协议内核）。不启动 HTTP。 */
  init(userDataDir: string): void {
    this.userDataDir = userDataDir;
    this.store = new McpAuthStore(userDataDir);
    this.rebuildServer();
  }

  /** 重建协议内核（授权策略变更后调用）。 */
  private rebuildServer(): void {
    if (!this.store) return;
    const policy: AuthPolicy = this.store.getPolicy();
    this.server = new McpServer({
      tools: buildMcpTools({ userDataDir: () => this.userDataDir }),
      policy,
      source: 'http',
      onAudit: (e: McpAuditEntry) => this.store?.appendAudit(e)
    });
  }

  private get cfg(): StoredAuth {
    return this.store?.get() ?? defaultStoredAuth();
  }

  /** 当前状态。 */
  state(): McpServiceState {
    const cfg = this.cfg;
    const tools = buildMcpTools({ userDataDir: () => this.userDataDir });
    const c = countByPermission(tools);
    return {
      enabled: cfg.enabled,
      running: this.http?.running ?? false,
      port: this.http?.port ?? cfg.port ?? 17570,
      host: '127.0.0.1',
      allowed: cfg.allowed,
      allowWithConfirm: cfg.allowWithConfirm,
      tools: { total: tools.length, readonly: c.readonly, mutating: c.mutating, config: c.config },
      tokenSet: Boolean(cfg.token)
    };
  }

  /** 启动 HTTP 端点。 */
  async start(): Promise<{ ok: boolean; reason?: string; port?: number }> {
    if (!this.store) return { ok: false, reason: 'MCP 未初始化' };
    if (this.http?.running) return { ok: true, port: this.http.port };
    const cfg = this.cfg;
    if (!cfg.enabled) return { ok: false, reason: 'MCP 服务未启用' };
    this.rebuildServer();
    const token = this.store.ensureToken();
    const http = new McpHttpServer({
      server: this.server!,
      token,
      port: cfg.port ?? 17570,
      host: '127.0.0.1',
      onLog: (m) => this.log(m)
    });
    try {
      const port = await http.start();
      this.http = http;
      return { ok: true, port };
    } catch (err) {
      return { ok: false, reason: `监听失败：${(err as Error).message}` };
    }
  }

  /** 停止 HTTP 端点。 */
  async stop(): Promise<void> {
    await this.http?.stop();
    this.http = null;
  }

  /**
   * 更新授权配置。
   *
   * 改授权后要重建协议内核（policy 是构造参数）。
   * 改 enabled=true 会自动尝试启动。
   */
  async update(patch: Partial<StoredAuth>): Promise<McpServiceState> {
    if (!this.store) throw new Error('MCP 未初始化');
    const next = this.store.save(patch);
    this.rebuildServer();
    if (next.enabled && !this.http?.running) await this.start();
    if (!next.enabled && this.http?.running) await this.stop();
    return this.state();
  }

  /** 重新生成 token。 */
  async rotateToken(): Promise<string> {
    if (!this.store) throw new Error('MCP 未初始化');
    const token = require('node:crypto').randomBytes(32).toString('hex');
    this.store.save({ token });
    return token;
  }

  /** 取当前 token（设置页展示 / 复制用）。 */
  token(): string {
    return this.store?.ensureToken() ?? '';
  }

  /** 最近审计记录。 */
  recentAudit(limit = 200): McpAuditEntry[] {
    return this.store?.recentAudit(limit) ?? [];
  }

  /** 清空审计。 */
  clearAudit(): number {
    return this.store?.clearAudit() ?? 0;
  }

  /**
   * 写一份给外部 MCP 客户端用的配置文件。
   *
   * 给两种形态，用户挑一种：
   * - `http`：常驻服务，AI 客户端连本机端口。**推荐** —— 不依赖客户端怎么拉进程。
   * - `stdio`：客户端拉起子进程，stdin/stdout 通信。
   *
   * ## stdio 在 Windows 上的实现细节（踩过的坑）
   * 打包后的 exe 是 **GUI 子系统**（PE Subsystem = 2），
   * 这种程序**没有可用的 stdout** —— 直接 `exe --mcp-stdio` 拿不到任何响应。
   *
   * 可行的办法是让 exe 走 **Electron 的 node 模式**：
   * `ELECTRON_RUN_AS_NODE=1` + 指向 asar 内的脚本路径。
   * 这样 stdout 恢复正常，而且用户**不需要另外装 Node**。
   */
  exportClientConfig(): { path: string; content: string } {
    const cfg = this.cfg;
    const port = this.http?.port ?? cfg.port ?? 17570;
    const exe = process.execPath;
    const asarEntry = path.join(path.dirname(exe), 'resources', 'app.asar', 'dist', 'main', 'mcp-stdio.js');
    const content = JSON.stringify(
      {
        mcpServers: {
          'snowcatqq-desktop': {
            type: 'http',
            url: `http://127.0.0.1:${port}/mcp`,
            headers: { Authorization: `Bearer ${cfg.token ?? ''}` }
          }
        },
        _stdio: {
          command: exe,
          args: [asarEntry],
          env: { ELECTRON_RUN_AS_NODE: '1' },
          note:
            'stdio 形态：AI 客户端每次自己拉起 SnowCatQQ Desktop 子进程，通过 stdin/stdout 通信，不开 HTTP 端口。' +
            '必须带 ELECTRON_RUN_AS_NODE=1 —— 打包后的 exe 是 GUI 子系统，没有可用 stdout；' +
            '这个变量让它退回 Electron 的 node 模式，stdout 才通。'
        }
      },
      null,
      2
    );
    const p = path.join(this.userDataDir, 'mcp-client-config.json');
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.writeFileSync(p, content, 'utf8');
    } catch {
      /* 忽略 */
    }
    return { path: p, content };
  }

  private log(msg: string): void {
    console.log(`[mcp] ${msg}`);
  }
}

export const mcpService = new McpService();
