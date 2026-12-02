/**
 * MCP 的 stdio 传输入口（MCP 客户端拉起子进程的标准形态）。
 *
 * 典型配置（Claude Desktop / Cursor 等）：
 * ```json
 * {
 *   "mcpServers": {
 *     "snowcatqq-desktop": {
 *       "command": "node",
 *       "args": ["<项目>/dist/main/mcp-stdio.js"]
 *     }
 *   }
 * }
 * ```
 *
 * ## 关键约束
 * - **stdout 只输出 JSON-RPC 消息**，一行一条，不能有别的内容（会被客户端当协议解析）。
 *   所以日志一律走 stderr。
 * - 消息是「每条压成一行」的，不是 pretty JSON。
 * - `notifications/initialized` 是通知，**不回响应**。
 *
 * ## 为什么 stdio 也需要授权
 *   stdio 由客户端主动拉起，天然是「用户授权过」的，但仍走同一套分级策略：
 *   只读默认开，操作与改配置仍要用户在设置里显式授权。
 *   否则「本地能起进程」就等于「AI 可以随便启停机器人」，这不成立。
 */
import { McpServer, StdioTransport, type JsonRpcResponse } from './mcp-protocol';
import { McpAuthStore } from './mcp-auth';
import { buildMcpTools } from './mcp-tools';
import fs from 'node:fs';
import path from 'node:path';

function logToStderr(msg: string): void {
  process.stderr.write(`[mcp-stdio] ${msg}\n`);
}

/**
 * 启动 stdio MCP 服务。
 *
 * @param userDataDir 用户数据目录（放授权配置与审计文件）
 */
export function startStdioServer(userDataDir: string): McpServer {
  /**
   * 初始化业务模块。
   *
   * stdio 形态可能跑在**纯 node 环境**（Windows 上 GUI 子系统的 exe 没有可用
   * stdout，走不了 stdio 协议；此时用 node 跑这个脚本）。
   * 纯 node 里没有 electron.app，所以这里必须显式把 userDataDir 传进去。
   */
  try {
    const { initConfig } = require('./config') as typeof import('./config');
    initConfig(userDataDir);
  } catch (err) {
    logToStderr(`初始化配置失败（只读工具仍可用）：${(err as Error).message}`);
  }
  try {
    const { initBots } = require('./bots') as typeof import('./bots');
    initBots(userDataDir);
  } catch (err) {
    logToStderr(`初始化实例失败：${(err as Error).message}`);
  }
  try {
    const { initChat } = require('./chat') as typeof import('./chat');
    initChat(userDataDir);
  } catch (err) {
    logToStderr(`初始化聊天失败：${(err as Error).message}`);
  }

  const store = new McpAuthStore(userDataDir);
  const server = new McpServer({
    tools: buildMcpTools({ userDataDir: () => userDataDir }),
    policy: store.getPolicy(),
    source: 'stdio',
    onAudit: (e) => store.appendAudit(e)
  });

  const transport = new StdioTransport();
  transport.onLine((line) => {
    void (async () => {
      try {
        const res: JsonRpcResponse | null = await server.handleRaw(line);
        if (res) StdioTransport.write(res);
      } catch (err) {
        logToStderr(`处理失败：${(err as Error).message}`);
        StdioTransport.write({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32603, message: (err as Error).message }
        });
      }
    })();
  });

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => transport.feed(chunk));
  process.stdin.on('end', () => process.exit(0));
  process.stdin.resume();

  logToStderr(`MCP stdio 已就绪（授权级别：${store.get().allowed.join(', ') || '无'}）`);
  return server;
}

/* --------------------------- 直接运行时作为入口 --------------------------- */

/**
 * 判断当前文件是否被当作「入口脚本」直接运行。
 *
 * Electron 打包后 main 进程会加载 index.js，不会加载这个文件；
 * 所以直接运行 `node dist/main/mcp-stdio.js` 才进入 stdio 模式。
 */
function isDirectRun(): boolean {
  try {
    const entry = process.argv[1] ?? '';
    return /mcp-stdio(\.[cm]?js)?$/i.test(entry);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const dir =
    process.env.SNOWCAT_MCP_USERDATA ||
    (process.platform === 'win32'
      ? path.join(process.env.APPDATA ?? '', 'snowcatqq-desktop')
      : path.join(process.env.HOME ?? '', '.snowcatqq-desktop'));
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* 忽略 */
  }
  startStdioServer(dir);
}
