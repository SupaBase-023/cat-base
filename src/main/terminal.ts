/**
 * 内嵌终端（主进程）。
 *
 * 方案说明（P0-1 决策）：不依赖 node-pty（需 C++ 编译 + Electron ABI rebuild，沙箱环境
 * reg.exe 被黑名单拦截无法编译，且会给打包带来持续的原生模块坑）。
 * 改为**纯 Node child_process.spawn + 管道**方案：
 *   - Windows 下 spawn `cmd.exe`（非交互式管道模式），stdin/stdout/stderr 双向 pipe。
 *   - 满足「看日志 / tail / npm / git / 跑命令排错」的核心诉求。
 *   - 不是真正的伪终端（PTY），vim / nano 等全屏交互式程序无法使用 —— 这是有意的取舍，
 *     若将来要支持，需在 P2 引入 node-pty 并完成 electron-rebuild。
 *
 * 多会话模型：
 *   - 每个会话一个子进程，id 由主进程分配（`term_<递增>`）。
 *   - stdout / stderr 合并后通过 `terminal:data` 事件推送到渲染层（不轮询）。
 *   - 渲染层输入经 `terminal:write` 写入子进程 stdin。
 *   - 进程退出时发 `terminal:exit`（含退出码），会话对象保留以便界面显示「已退出」。
 *
 * 安全边界：
 *   - cwd 只能落在「白名单目录」内：活动 Bot 的 runtimeRoot、日志目录、用户主目录。
 *     「任意路径执行命令」是命令注入面，这里不允许渲染层直接指定 cwd 之外的任意目录。
 *   - 命令本身由用户在本地终端输入，等价于本机 shell，不做额外过滤（与 NapCatQQ-Desktop 一致）。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { getBot } from './bots';
import { getActiveBotId } from './config';
import { logInfo } from './log-tail';

/** 渲染层能请求的会话工作目录来源。 */
export type TerminalCwdKind = 'bot' | 'logs' | 'home';

export interface TerminalSession {
  id: string;
  title: string;
  cwd: string;
  alive: boolean;
  exitCode: number | null;
  createdAt: number;
}

/** 主进程内部：会话 + 子进程句柄。 */
interface SessionInternal extends TerminalSession {
  proc: ChildProcess;
}

const sessions = new Map<string, SessionInternal>();
let seq = 0;

/** 事件总线：terminal:data / terminal:exit 由 index.ts 订阅后转发渲染层。 */
export const terminalEvents = new EventEmitter();

function shellSpec(): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    // /Q 关闭回显 /D 禁用 AutoRun，保证管道模式下输出干净、无交互提示。
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/Q', '/D'] };
  }
  return { file: process.env.SHELL ?? '/bin/bash', args: ['-i'] };
}

/** 解析 cwd：只允许白名单目录。返回 null 表示拒绝。 */
function resolveCwd(kind: TerminalCwdKind, botId?: string): string | null {
  if (kind === 'home') return os.homedir();
  const bot = botId ? getBot(botId) : null;
  if (kind === 'bot') {
    if (!bot) return null;
    return bot.runtimeRoot && bot.runtimeRoot.length > 0 ? bot.runtimeRoot : null;
  }
  if (kind === 'logs') {
    // 日志目录 = runtimeRoot/log；无 Bot 时回落 home
    return bot?.runtimeRoot ? path.join(bot.runtimeRoot, 'log') : os.homedir();
  }
  return null;
}

export function listTerminals(): TerminalSession[] {
  return [...sessions.values()].map(({ proc: _proc, ...rest }) => rest);
}

export function createTerminal(cwdKind: TerminalCwdKind, botId?: string): TerminalSession | { error: string } {
  const cwd = resolveCwd(cwdKind, botId);
  if (!cwd) {
    return { error: cwdKind === 'bot' ? '没有活动 Bot 或运行时目录为空：请先在「机器人」页新建/启动 Bot' : '无法解析工作目录' };
  }
  const { file, args } = shellSpec();
  const id = `term_${++seq}`;
  let proc: ChildProcess;
  try {
    proc = spawn(file, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (err) {
    return { error: `启动 shell 失败：${(err as Error).message}` };
  }

  const session: SessionInternal = {
    id,
    title: cwdKind === 'bot' ? 'Bot 运行时' : cwdKind === 'logs' ? '日志目录' : '本机',
    cwd,
    alive: true,
    exitCode: null,
    createdAt: Date.now(),
    proc
  };
  sessions.set(id, session);

  const push = (chunk: Buffer): void => {
    if (chunk && chunk.length > 0) terminalEvents.emit('data', id, chunk.toString('utf8'));
  };
  proc.stdout?.on('data', push);
  proc.stderr?.on('data', push);
  proc.on('error', (err) => {
    terminalEvents.emit('data', id, `\r\n[终端错误] ${err.message}\r\n`);
  });
  proc.on('exit', (code) => {
    session.alive = false;
    session.exitCode = code;
    terminalEvents.emit('exit', id, code);
    logInfo(`终端会话 ${id} 已退出（exit ${code ?? 'null'}）`);
  });

  logInfo(`终端会话 ${id} 已创建（cwd=${cwd}，shell=${file}）`);
  return { id, title: session.title, cwd, alive: true, exitCode: null, createdAt: session.createdAt };
}

export function writeTerminal(id: string, data: string): boolean {
  const s = sessions.get(id);
  if (!s || !s.alive) return false;
  s.proc.stdin?.write(data);
  return true;
}

export function resizeTerminal(_id: string, _cols: number, _rows: number): void {
  // 管道方案没有真实 PTY 尺寸，cols/rows 仅由 xterm.js 本地处理（FitAddon），主进程无操作。
  // 保留此接口是为了将来切换 node-pty 时 API 不变。
}

export function killTerminal(id: string): boolean {
  const s = sessions.get(id);
  if (!s) return false;
  if (s.alive) {
    try { s.proc.kill(); } catch { /* 已退出 */ }
  }
  sessions.delete(id);
  return true;
}

/** 应用退出前收拾所有会话（避免残留 cmd.exe 子进程）。 */
export function shutdownTerminals(): void {
  for (const id of [...sessions.keys()]) killTerminal(id);
}

/** 当前活动 Bot id（终端页「Bot 运行时」cwd 用）。 */
export function activeBotId(): string | null {
  return getActiveBotId();
}
