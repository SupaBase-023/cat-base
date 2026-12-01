/**
 * 远端运行时控制：启停、状态、日志。
 *
 * 约定（和 start.sh 一起构成契约）：
 *   <dir>/start.sh         负责启动并把 pid 写进 <dir>/napcat-base.pid
 *   <dir>/napcat-base.pid  当前进程号
 *   <dir>/napcat-base.log  标准输出/错误
 *
 * 只用 POSIX 命令（sh/ps/kill/tail），不依赖 node 或 systemd。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RemoteProfile, RemoteRunState, RemoteRuntimeStatus, RemoteSecret } from '../shared/types';
import { closeRemote, connectRemote, execRemote, shellQuote } from './remote-exec';
import { logError, logInfo } from './log-tail';

/** 本机记录的「这个远端档案部署到哪了」。 */
export interface RemoteBotRecord {
  profileId: string;
  dir: string;
  startCommand: string;
  deployedAt: number;
  lastActionAt?: number;
  /** 部署方式：原生（start.sh + pidfile）或 Docker（compose）。 */
  mode?: 'native' | 'docker';
}

let baseDir = '';
let records: Record<string, RemoteBotRecord> = {};

function file(): string {
  return path.join(baseDir, 'remote-bots.json');
}

function persist(): void {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(file(), JSON.stringify({ version: 1, items: records }, null, 2), 'utf8');
  } catch (err) {
    logError(`保存远端部署记录失败：${(err as Error).message}`);
  }
}

export function initRemoteBots(userDataDir: string): void {
  baseDir = userDataDir;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')) as { items?: Record<string, RemoteBotRecord> };
    records = raw.items && typeof raw.items === 'object' ? raw.items : {};
  } catch {
    records = {};
  }
}

export function getRemoteBot(profileId: string): RemoteBotRecord | undefined {
  return records[profileId];
}

/** 本机记录的「所有已部署到远端的 Bot」（供状态面板统一展示）。 */
export function listRemoteBots(): RemoteBotRecord[] {
  return Object.values(records);
}

export function saveRemoteBot(record: RemoteBotRecord): void {
  records[record.profileId] = record;
  persist();
}

export function clearRemoteBot(profileId: string): void {
  delete records[profileId];
  persist();
}

/* --------------------------------- 状态 --------------------------------- */

function parseStatus(stdout: string): RemoteRuntimeStatus['state'] {
  if (stdout.includes('RUNNING')) return 'running';
  if (stdout.includes('NO_DIR')) return 'missing';
  return 'stopped';
}

export async function remoteStatus(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<RemoteRuntimeStatus> {
  let client;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    // P2-9：Docker 部署走 compose 契约（没有 pidfile / start.sh）
    if (deployModeOf(profile.id) === 'docker') {
      return await dockerStatusWith(client, dir);
    }
    const cmd = [
      `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
      'PID=$(cat napcat-base.pid 2>/dev/null)',
      'if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then',
      '  echo RUNNING',
      '  echo "PID=$PID"',
      '  echo "UPTIME=$(ps -o etime= -p "$PID" 2>/dev/null | tr -d " ")"',
      'else',
      '  echo STOPPED',
      'fi',
      'echo "LOGSIZE=$(wc -c < napcat-base.log 2>/dev/null || echo 0)"',
      'echo "LASTLOG=$(tail -n 1 napcat-base.log 2>/dev/null | cut -c1-160)"'
    ].join('\n');
    const res = await execRemote(client, cmd, 30_000);
    const out = res.stdout;
    const state = parseStatus(out);
    const pid = Number(out.match(/^PID=(\d+)$/m)?.[1] ?? '');
    return {
      ok: true,
      state,
      dir,
      message: state === 'running' ? `运行中（PID ${pid}）` : state === 'missing' ? '远端目录不存在' : '未运行',
      pid: Number.isFinite(pid) && pid > 0 ? pid : undefined,
      uptime: out.match(/^UPTIME=(.*)$/m)?.[1] ?? undefined,
      logSize: Number(out.match(/^LOGSIZE=(\d+)$/m)?.[1] ?? '0'),
      lastLog: out.match(/^LASTLOG=(.*)$/m)?.[1] ?? ''
    };
  } catch (err) {
    return { ok: false, state: 'unknown', dir, message: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/* --------------------------------- 启停 --------------------------------- */

export async function remoteControl(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string, action: 'start' | 'stop' | 'restart'
): Promise<{ ok: boolean; reason?: string; status?: RemoteRuntimeStatus }> {
  let client;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;

    // P2-9：Docker 部署走 compose 契约
    if (deployModeOf(profile.id) === 'docker') {
      const r = await dockerControl(client, dir, action);
      if (!r.ok) return r;
      logInfo(`已${action === 'stop' ? '停止' : action === 'restart' ? '重启' : '启动'}远端容器 ${profile.host}:${dir}`);
      return { ok: true, status: await dockerStatusWith(client, dir) };
    }

    if (action === 'restart') {
      const stopped = await runStop(client, dir);
      if (!stopped.ok) {
        logError(`远端重启前停止失败 ${profile.host}：${stopped.reason}`);
      }
    } else if (action === 'stop') {
      const r = await runStop(client, dir);
      if (!r.ok) return r;
      logInfo(`已停止远端运行时 ${profile.host}:${dir}`);
      return { ok: true, status: await statusWith(client, dir) };
    }

    const started = await runStart(client, dir);
    if (!started.ok) return started;
    logInfo(`已启动远端运行时 ${profile.host}:${dir}（${started.pid ? `PID ${started.pid}` : 'PID 未取到'}）`);
    return { ok: true, status: await statusWith(client, dir) };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/* --------------------------------- Docker 模式 --------------------------------- */

/**
 * Docker 模式的启停 / 状态 / 日志。
 *
 * 与原生模式完全不同的契约：没有 start.sh、没有 pidfile，
 * 一切走 `docker compose`（子命令在目标目录里执行）。
 */

/** 这个远端档案部署的是 Docker 还是原生（读本机记录）。 */
export function deployModeOf(profileId: string): 'native' | 'docker' {
  return records[profileId]?.mode === 'docker' ? 'docker' : 'native';
}

/** Docker 状态：容器在跑还是在停。 */
async function dockerStatusWith(
  client: Parameters<typeof execRemote>[0], dir: string
): Promise<RemoteRuntimeStatus> {
  const r = await execRemote(
    client,
    `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }; docker compose ps --format "{{.Name}} {{.State}}" 2>/dev/null; echo "LASTLOG=$(docker compose logs --tail 1 2>/dev/null | tail -n 1 | cut -c1-160)"`,
    40_000
  );
  if (r.stdout.includes('NO_DIR')) {
    return { ok: false, state: 'missing', dir, message: '远端目录不存在' };
  }
  const line = r.stdout.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('LASTLOG=')) ?? '';
  let state: RemoteRunState = 'unknown';
  let message = '没有容器（可能还没 docker compose up 过）';
  if (/\b(up|running)\b/i.test(line)) {
    state = 'running';
    message = `容器运行中（${line.trim()}）`;
  } else if (line.trim()) {
    state = 'stopped';
    message = `容器未运行（${line.trim()}）`;
  }
  return {
    ok: true,
    state,
    dir,
    message,
    lastLog: r.stdout.match(/^LASTLOG=(.*)$/m)?.[1] ?? ''
  };
}

/** Docker 启停。 */
async function dockerControl(
  client: Parameters<typeof execRemote>[0], dir: string, action: 'start' | 'stop' | 'restart'
): Promise<{ ok: boolean; reason?: string }> {
  const sub = action === 'start' ? 'up -d' : action === 'stop' ? 'stop' : 'restart';
  const r = await execRemote(
    client,
    `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }; docker compose ${sub} 2>&1 | tail -n 30; echo "EXIT=$?"`,
    action === 'start' ? 600_000 : 120_000
  );
  if (r.stdout.includes('NO_DIR')) return { ok: false, reason: '远端目录不存在' };
  if (!/EXIT=0/.test(r.stdout)) {
    const out = (r.stderr || r.stdout).replace(/\s+/g, ' ').slice(0, 240);
    return { ok: false, reason: `docker compose ${sub} 失败：${out}` };
  }
  return { ok: true };
}

/** Docker 日志。 */
async function dockerLogs(
  client: Parameters<typeof execRemote>[0], dir: string, lines: number
): Promise<{ ok: boolean; text: string; reason?: string }> {
  const r = await execRemote(
    client,
    `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }; docker compose logs --tail ${lines} 2>&1`,
    60_000
  );
  if (r.stdout.includes('NO_DIR')) return { ok: false, text: '', reason: '远端目录不存在' };
  return { ok: true, text: r.stdout };
}

async function statusWith(client: Parameters<typeof execRemote>[0], dir: string): Promise<RemoteRuntimeStatus> {  const cmd = [
    `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
    'PID=$(cat napcat-base.pid 2>/dev/null)',
    'if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then echo RUNNING; echo "PID=$PID"; echo "UPTIME=$(ps -o etime= -p "$PID" 2>/dev/null | tr -d " ")"; else echo STOPPED; fi',
    'echo "LOGSIZE=$(wc -c < napcat-base.log 2>/dev/null || echo 0)"',
    'echo "LASTLOG=$(tail -n 1 napcat-base.log 2>/dev/null | cut -c1-160)"'
  ].join('\n');
  const res = await execRemote(client, cmd, 30_000);
  const state = parseStatus(res.stdout);
  const pid = Number(res.stdout.match(/^PID=(\d+)$/m)?.[1] ?? '');
  return {
    ok: true,
    state,
    dir,
    message: state === 'running' ? `运行中（PID ${pid}）` : state === 'missing' ? '远端目录不存在' : '未运行',
    pid: Number.isFinite(pid) && pid > 0 ? pid : undefined,
    uptime: res.stdout.match(/^UPTIME=(.*)$/m)?.[1] || undefined,
    logSize: Number(res.stdout.match(/^LOGSIZE=(\d+)$/m)?.[1] ?? '0'),
    lastLog: res.stdout.match(/^LASTLOG=(.*)$/m)?.[1] ?? ''
  };
}

async function runStart(client: Parameters<typeof execRemote>[0], dir: string): Promise<{ ok: boolean; reason?: string; pid?: number }> {
  const r = await execRemote(
    client,
    // `< /dev/null`：start.sh 通常会 `nohup ... &` 起后台进程，继承了 stdin 会让 SSH
    // 通道迟迟不关闭（表现为启停操作卡到超时）。关掉 stdin 是零成本的防御。
    `test -x ${shellQuote(`${dir}/start.sh`)} || { echo NO_SCRIPT; exit 0; }; bash ${shellQuote(`${dir}/start.sh`)} < /dev/null; echo "EXIT=$?"`,
    60_000
  );
  const out = r.stdout;
  if (out.includes('NO_SCRIPT')) return { ok: false, reason: '远端没有可执行的 start.sh，请先部署一次' };
  const already = out.match(/ALREADY_RUNNING (\d+)/);
  if (already) return { ok: true, pid: Number(already[1]) };
  const started = out.match(/STARTED (\d+)/);
  if (started) return { ok: true, pid: Number(started[1]) };
  if (out.includes('START_FAILED')) {
    return { ok: false, reason: `启动后进程立刻退出了，看看日志：${(r.stderr || '').slice(0, 200)}` };
  }
  return { ok: false, reason: `启动命令没有返回预期结果：${out.slice(0, 200)}` };
}

async function runStop(client: Parameters<typeof execRemote>[0], dir: string): Promise<{ ok: boolean; reason?: string }> {
  const cmd = [
    `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
    'PID=$(cat napcat-base.pid 2>/dev/null)',
    'if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then echo ALREADY_STOPPED; rm -f napcat-base.pid; exit 0; fi',
    'kill "$PID" 2>/dev/null',
    'i=0',
    'while kill -0 "$PID" 2>/dev/null && [ $i -lt 20 ]; do sleep 0.3; i=$((i+1)); done',
    'if kill -0 "$PID" 2>/dev/null; then kill -9 "$PID" 2>/dev/null; echo FORCED; else echo STOPPED; fi',
    'rm -f napcat-base.pid'
  ].join('\n');
  const r = await execRemote(client, cmd, 60_000);
  if (r.stdout.includes('NO_DIR')) return { ok: false, reason: '远端目录不存在' };
  return { ok: true };
}

/* --------------------------------- 日志 --------------------------------- */

export async function remoteLogs(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string, lines = 200
): Promise<{ ok: boolean; text: string; reason?: string }> {
  let client;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const n = Math.max(20, Math.min(2000, Math.round(lines)));
    // P2-9：Docker 部署的日志在 compose 里
    if (deployModeOf(profile.id) === 'docker') {
      return await dockerLogs(client, dir, n);
    }
    const r = await execRemote(
      client,
      `test -f ${shellQuote(`${dir}/napcat-base.log`)} || { echo NO_LOG; exit 0; }; tail -n ${n} ${shellQuote(`${dir}/napcat-base.log`)}`,
      30_000
    );
    if (r.stdout.includes('NO_LOG')) return { ok: false, text: '', reason: '还没有日志（可能从未启动过）' };
    return { ok: true, text: r.stdout };
  } catch (err) {
    return { ok: false, text: '', reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}
