/**
 * P2-10 远端常驻监控组件（简化版 ncd-watch）。
 *
 * ## 上游是什么
 * 上游 NapCatQQ-Desktop 的 ncd-watch 是一个**独立的 Rust 二进制**，跑在远端，
 * 用 systemd user unit 常驻，监控 Bot 掉线并通过 webhook / 邮件 / 同机 OneBot 三路通知。
 *
 * ## 我们为什么用 shell 脚本而不是二进制
 * 上游的二进制要单独发版、独立下载上传、还要管版本升级（Desktop 更新不会自动换 watch）。
 * 我们改成**一个 POSIX shell 脚本**：
 *   - 随应用一起生成，不需要独立发版
 *   - 状态与配置都是普通文件，用户在服务器上直接看得懂、能改
 *   - 语义保持一致（边沿触发 / 防抖 / 桌面端在场抑制 / webhook 出口）
 *
 * ## 保留的上游语义（这四条是核心）
 * 1. **边沿触发**：只在 Online→Offline 时通知，DOWN→UP 时可选发恢复通知。
 *    不然每 15 秒探一次会把你刷屏。
 * 2. **防抖**：同一 Bot 两次掉线通知的最小间隔。
 * 3. **桌面端在场抑制**：桌面端每 60 秒在远端写一次心跳文件；
 *    心跳未过期时 watch 只探测不投递 —— 桌面端开着的时候它自己会提示，避免双边重复告警。
 * 4. **一个通知出口**：Webhook（POST JSON，可选 Bearer）。
 *
 * ## 砍掉的上游能力（明确取舍）
 * 重登二维码全链路、同机 OneBot 通知、邮件通道、指标续采、WebUI 账号态探活（降级为可选的端口探活）。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RemoteProfile, RemoteSecret } from '../shared/types';
import { closeRemote, connectRemote, execRemote, shellQuote } from './remote-exec';
import { logError, logInfo } from './log-tail';
import type { Client } from 'ssh2';

/* ============================== 纯函数：脚本与配置 ============================== */

export type WatchCheck = 'process' | 'container' | 'port';

export interface WatchOptions {
  /** 远端安装目录 */
  dir: string;
  /** 探测方式 */
  check: WatchCheck;
  /** process 模式：pgrep -f 的匹配串 */
  match?: string;
  /** container 模式：容器名 */
  container?: string;
  /** port 模式：本机 OneBot 端口 */
  port?: number;
  /** 探测间隔（秒） */
  interval?: number;
  /** 两次掉线通知的最小间隔（秒），0 = 不限 */
  debounce?: number;
  /** 掉线后是否发恢复通知 */
  notifyRecovered?: boolean;
  /** Webhook 地址（空 = 只记录不投递） */
  webhook?: string;
  /** Webhook Bearer 密钥 */
  secret?: string;
  /** 桌面端心跳有效期（秒） */
  presentTtl?: number;
}

/**
 * 生成 watcher 脚本（纯函数，可被审计脚本直接 require）。
 *
 * 脚本只做四件事：读配置 → 探测 → 边沿判断 → 投递（webhook）。
 * 全部状态在文件里，不依赖任何运行时。
 */
export function buildWatchScript(dir: string): string {
  const root = dir.replace(/'/g, `'\\''`);
  return [
    '#!/usr/bin/env bash',
    '# NapCat Base 远端常驻监控（由桌面端生成）',
    '# 只做：读配置 → 探测 → 边沿判断 → 投递。状态全在文件里。',
    `ROOT='${root}'`,
    'CFG="$ROOT/nb-watch.conf"',
    'STATE="$ROOT/nb-watch.state"',
    'LOG="$ROOT/nb-watch.log"',
    'PIDFILE="$ROOT/nb-watch.pid"',
    'PRESENT="$ROOT/desktop_present"',
    'NOTIFY="$ROOT/nb-watch.last-notify"',
    '',
    'log() { echo "[$(date "+%Y-%m-%d %H:%M:%S")] $*" >> "$LOG"; }',
    '',
    'load_conf() {',
    '  # 配置是 KEY=VALUE 的普通文本（不用 jq，远端不一定有）',
    '  [ -f "$CFG" ] || return 0',
    '  while IFS="=" read -r k v; do',
    '    case "$k" in',
    '      check) check="$v" ;;',
    '      match) match="$v" ;;',
    '      container) container="$v" ;;',
    '      port) port="$v" ;;',
    '      interval) interval="$v" ;;',
    '      debounce) debounce="$v" ;;',
    '      notify_recovered) notify_recovered="$v" ;;',
    '      webhook) webhook="$v" ;;',
    '      secret) secret="$v" ;;',
    '      present_ttl) present_ttl="$v" ;;',
    '    esac',
    '  done < "$CFG"',
    '}',
    '',
    'probe() {',
    '  case "$check" in',
    '    container)',
    '      if ! command -v docker >/dev/null 2>&1; then echo UNKNOWN; return; fi',
    '      if docker inspect -f "{{.State.Running}}" "$container" 2>/dev/null | grep -q true; then echo UP; else echo DOWN; fi',
    '      ;;',
    '    port)',
    '      if timeout 3 bash -c ">/dev/tcp/127.0.0.1/$port" 2>/dev/null; then echo UP; else echo DOWN; fi',
    '      ;;',
    '    process)',
    '      # pgrep -f 会匹配到「包含匹配串的命令行」，包括本脚本自己 —— 必须排除自己的 pid，',
    '      # 否则永远判定为 UP（这正是我们踩到的坑）。',
    '      if pgrep -f -- "$match" 2>/dev/null | grep -qv "^$$\\$"; then echo UP; else echo DOWN; fi',
    '      ;;',
    '    *) echo UNKNOWN ;;',
    '  esac',
    '}',
    '',
    '# 桌面端是否在场（心跳未过期 → 只探测不投递）',
    'desktop_present() {',
    '  [ -f "$PRESENT" ] || return 1',
    '  local pnow now',
    '  pnow=$(cat "$PRESENT" 2>/dev/null || echo 0)',
    '  now=$(date +%s)',
    '  [ "$((now - pnow))" -lt "$present_ttl" ]',
    '}',
    '',
    'notify() {',
    '  local event="$1" body code',
    '  body="{\\"event\\":\\"$event\\",\\"time\\":\\"$(date -Is)\\",\\"host\\":\\"$(hostname)\\",\\"source\\":\\"watch\\",\\"target\\":\\"${container:-$match}\\"}"',
    '  echo "$(date +%s)" > "$NOTIFY"',
    '  if [ -z "$webhook" ]; then log "事件 $event（未配置 webhook，仅记录）"; return 0; fi',
    '  if ! command -v curl >/dev/null 2>&1; then log "事件 $event（远端没有 curl，无法投递）"; return 0; fi',
    '  if [ -n "$secret" ]; then',
    '    code=$(curl -s -m 10 -o /dev/null -w "%{http_code}" -X POST \\',
    '      -H "Content-Type: application/json" -H "Authorization: Bearer $secret" \\',
    '      -d "$body" "$webhook" 2>/dev/null)',
    '  else',
    '    code=$(curl -s -m 10 -o /dev/null -w "%{http_code}" -X POST \\',
    '      -H "Content-Type: application/json" -d "$body" "$webhook" 2>/dev/null)',
    '  fi',
    '  log "事件 $event → webhook HTTP $code"',
    '}',
    '',
    'check="process"; match=""; container=""; port=""; interval=15; debounce=0',
    'notify_recovered=0; webhook=""; secret=""; present_ttl=90',
    '',
    'echo $$ > "$PIDFILE"',
    'log "watch 启动（pid $$）"',
    '',
    'while true; do',
    '  load_conf',
    '  cur=$(probe)',
    '  prev=$(cat "$STATE" 2>/dev/null || echo UNKNOWN)',
    '  now=$(date +%s)',
    '  if [ "$cur" != "$prev" ]; then',
    '    echo "$cur" > "$STATE"',
    '    log "状态变化：$prev → $cur"',
    '    if [ "$cur" = "DOWN" ]; then',
    '      last=$(cat "$NOTIFY" 2>/dev/null || echo 0)',
    '      if [ "$debounce" -le 0 ] || [ $((now - last)) -ge "$debounce" ]; then',
    '        if ! desktop_present; then notify offline; else log "桌面端在场，暂不投递"; fi',
    '      else',
    '        log "在防抖窗口内，暂不投递"',
    '      fi',
    '    elif [ "$cur" = "UP" ] && [ "$prev" = "DOWN" ]; then',
    '      if [ "$notify_recovered" = "1" ]; then',
    '        if ! desktop_present; then notify recovered; else log "桌面端在场，暂不投递恢复通知"; fi',
    '      fi',
    '    fi',
    '  fi',
    '  sleep "$interval"',
    'done',
    ''
  ].join('\n');
}

/** 生成配置文件（KEY=VALUE，纯函数）。 */
export function buildWatchConfig(opts: WatchOptions): string {
  const lines = [
    `# NapCat Base 远端监控配置（可手工改，改完下轮生效）`,
    `check=${opts.check}`,
    `interval=${Math.max(5, Math.round(opts.interval ?? 15))}`,
    `debounce=${Math.max(0, Math.round(opts.debounce ?? 0))}`,
    `notify_recovered=${opts.notifyRecovered ? 1 : 0}`,
    `present_ttl=${Math.max(30, Math.round(opts.presentTtl ?? 90))}`
  ];
  if (opts.check === 'process') lines.push(`match=${opts.match ?? ''}`);
  if (opts.check === 'container') lines.push(`container=${opts.container ?? ''}`);
  if (opts.check === 'port') lines.push(`port=${opts.port ?? 3000}`);
  if (opts.webhook) lines.push(`webhook=${opts.webhook}`);
  if (opts.secret) lines.push(`secret=${opts.secret}`);
  return `${lines.join('\n')}\n`;
}

/** 解析脚本输出的状态（纯函数，供审计与界面用）。 */
export function parseWatchState(stdout: string): {
  running: boolean;
  state: 'UP' | 'DOWN' | 'UNKNOWN';
  lastNotify?: number;
} {
  const running = /RUNNING=1/.test(stdout);
  const m = /^STATE=(UP|DOWN|UNKNOWN)$/m.exec(stdout);
  const n = Number(/^LASTNOTIFY=(\d+)$/m.exec(stdout)?.[1] ?? '');
  return {
    running,
    state: (m?.[1] as 'UP' | 'DOWN' | 'UNKNOWN') ?? 'UNKNOWN',
    lastNotify: Number.isFinite(n) && n > 0 ? n : undefined
  };
}

/* ============================== 主进程：安装与控制 ============================== */

export interface WatchRecord {
  profileId: string;
  dir: string;
  check: WatchCheck;
  /** 部署时的目标描述（容器名 / 匹配串 / 端口） */
  target: string;
  installedAt: number;
}

let baseDir = '';
let records: Record<string, WatchRecord> = {};

function file(): string {
  return path.join(baseDir, 'remote-watches.json');
}

function persist(): void {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(file(), JSON.stringify({ version: 1, items: records }, null, 2), 'utf8');
  } catch (err) {
    logError(`保存远端监控记录失败：${(err as Error).message}`);
  }
}

export function initRemoteWatch(userDataDir: string): void {
  baseDir = userDataDir;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^\uFEFF/, '')) as { items?: Record<string, WatchRecord> };
    records = raw.items && typeof raw.items === 'object' ? raw.items : {};
  } catch {
    records = {};
  }
}

export function getWatchRecord(profileId: string): WatchRecord | undefined {
  return records[profileId];
}

export function listWatchRecords(): WatchRecord[] {
  return Object.values(records);
}

/** 远端目录名（默认 ~/napcat-base/watch-<档案名>）。 */
export function watchDirFor(profile: RemoteProfile, home = '/root'): string {
  const slug = profile.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '') || 'remote';
  return `${home}/napcat-base/watch-${slug}`;
}

/** 取远端用户的家目录（连不上时回落到 /root）。 */
export async function remoteHome(profile: RemoteProfile, secret?: RemoteSecret): Promise<string> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(client, 'echo "$HOME"', 15_000);
    const home = (r.stdout || '').trim();
    return home.startsWith('/') ? home : '/root';
  } catch {
    return '/root';
  } finally {
    closeRemote(client);
  }
}

/** 把脚本与配置写上去并启动。 */
export async function installWatch(
  profile: RemoteProfile,
  secret: RemoteSecret | undefined,
  opts: WatchOptions
): Promise<{ ok: boolean; reason?: string; dir?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const dir = opts.dir.replace(/\/+$/, '');

    const prep = await execRemote(client, `mkdir -p ${shellQuote(dir)} && echo PREP_OK`, 30_000);
    if (!prep.stdout.includes('PREP_OK')) {
      return { ok: false, reason: `远端建目录失败：${(prep.stderr || prep.stdout).slice(0, 200)}` };
    }

    // 写脚本（base64 传，避免引号/换行问题）
    const scriptB64 = Buffer.from(buildWatchScript(dir), 'utf8').toString('base64');
    const writeScript = await execRemote(
      client,
      `printf %s ${shellQuote(scriptB64)} | base64 -d > ${shellQuote(`${dir}/nb-watch.sh`)} && chmod +x ${shellQuote(`${dir}/nb-watch.sh`)} && echo SCRIPT_OK`,
      30_000
    );
    if (!writeScript.stdout.includes('SCRIPT_OK')) {
      return { ok: false, reason: `写脚本失败：${(writeScript.stderr || writeScript.stdout).slice(0, 200)}` };
    }

    // 写配置（600 权限：里面有 webhook 密钥）
    const cfgB64 = Buffer.from(buildWatchConfig(opts), 'utf8').toString('base64');
    const writeCfg = await execRemote(
      client,
      `printf %s ${shellQuote(cfgB64)} | base64 -d > ${shellQuote(`${dir}/nb-watch.conf`)} && chmod 600 ${shellQuote(`${dir}/nb-watch.conf`)} && echo CONF_OK`,
      30_000
    );
    if (!writeCfg.stdout.includes('CONF_OK')) {
      return { ok: false, reason: `写配置失败：${(writeConfigErr(writeCfg.stderr || writeCfg.stdout))}` };
    }

    // 启动
    const start = await execRemote(
      client,
      [
        `cd ${shellQuote(dir)} || exit 1`,
        'if [ -f nb-watch.pid ] && kill -0 "$(cat nb-watch.pid 2>/dev/null)" 2>/dev/null; then kill "$(cat nb-watch.pid)" 2>/dev/null; sleep 1; fi',
        'nohup bash nb-watch.sh >> nb-watch.log 2>&1 &',
        'sleep 1',
        'if [ -f nb-watch.pid ] && kill -0 "$(cat nb-watch.pid 2>/dev/null)" 2>/dev/null; then echo "STARTED $(cat nb-watch.pid)"; else echo START_FAILED; fi'
      ].join('; '),
      60_000
    );
    if (!/STARTED \d+/.test(start.stdout)) {
      return { ok: false, reason: `watch 启动失败：${(start.stderr || start.stdout).replace(/\s+/g, ' ').slice(0, 240)}` };
    }

    const target = opts.check === 'container' ? (opts.container ?? '')
      : opts.check === 'port' ? String(opts.port ?? '')
        : (opts.match ?? '');
    records[profile.id] = { profileId: profile.id, dir, check: opts.check, target, installedAt: Date.now() };
    persist();
    logInfo(`远端监控已安装 ${profile.host}:${dir}`);
    return { ok: true, dir };
  } catch (err) {
    const msg = (err as Error).message;
    logError(`远端监控安装失败 ${profile.host}：${msg}`);
    return { ok: false, reason: msg };
  } finally {
    closeRemote(client);
  }
}

function writeConfigErr(s: string): string {
  return s.slice(0, 200);
}

/** 停止 watch。 */
export async function stopWatch(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(
      client,
      [
        `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
        'if [ -f nb-watch.pid ]; then PID=$(cat nb-watch.pid 2>/dev/null); kill "$PID" 2>/dev/null; rm -f nb-watch.pid; fi',
        'echo STOPPED'
      ].join('; '),
      30_000
    );
    if (!r.stdout.includes('STOPPED')) {
      return { ok: false, reason: `停止失败：${(r.stderr || r.stdout).slice(0, 200)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/** 卸载 watch（停止 + 删文件 + 删本机记录）。 */
export async function uninstallWatch(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string }> {
  const s = await stopWatch(profile, secret, dir);
  if (!s.ok) return s;
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    await execRemote(
      client,
      `rm -f ${shellQuote(`${dir}/nb-watch.sh`)} ${shellQuote(`${dir}/nb-watch.conf`)} ${shellQuote(`${dir}/nb-watch.state`)} ${shellQuote(`${dir}/nb-watch.pid`)} ${shellQuote(`${dir}/nb-watch.last-notify`)}; echo REMOVED`,
      30_000
    );
    delete records[profile.id];
    persist();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/** 查询 watch 状态。 */
export async function watchStatus(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string; state?: 'UP' | 'DOWN' | 'UNKNOWN'; running?: boolean; lastNotify?: number }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(
      client,
      [
        `cd ${shellQuote(dir)} 2>/dev/null || { echo NO_DIR; exit 0; }`,
        'if [ -f nb-watch.pid ] && kill -0 "$(cat nb-watch.pid 2>/dev/null)" 2>/dev/null; then echo RUNNING=1; else echo RUNNING=0; fi',
        'echo "STATE=$(cat nb-watch.state 2>/dev/null || echo UNKNOWN)"',
        'echo "LASTNOTIFY=$(cat nb-watch.last-notify 2>/dev/null || echo 0)"'
      ].join('; '),
      30_000
    );
    if (r.stdout.includes('NO_DIR')) return { ok: false, reason: '远端没有安装监控组件' };
    const parsed = parseWatchState(r.stdout);
    return { ok: true, state: parsed.state, running: parsed.running, lastNotify: parsed.lastNotify };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/** 读取 watch 日志。 */
export async function watchLogs(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string, lines = 200
): Promise<{ ok: boolean; text: string; reason?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const n = Math.max(20, Math.min(2000, Math.round(lines)));
    const r = await execRemote(
      client,
      `test -f ${shellQuote(`${dir}/nb-watch.log`)} || { echo NO_LOG; exit 0; }; tail -n ${n} ${shellQuote(`${dir}/nb-watch.log`)}`,
      30_000
    );
    if (r.stdout.includes('NO_LOG')) return { ok: false, text: '', reason: '还没有日志' };
    return { ok: true, text: r.stdout };
  } catch (err) {
    return { ok: false, text: '', reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}

/**
 * 写桌面端心跳（远端 watch 据此判断"桌面端在场"→ 只探测不投递）。
 *
 * 心跳文件写的是秒级时间戳；watch 的 present_ttl 决定多久算过期。
 */
export async function touchWatchPresent(
  profile: RemoteProfile, secret: RemoteSecret | undefined, dir: string
): Promise<{ ok: boolean; reason?: string }> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const r = await execRemote(
      client,
      `date +%s > ${shellQuote(`${dir}/desktop_present`)} && echo TOUCHED`,
      20_000
    );
    return r.stdout.includes('TOUCHED')
      ? { ok: true }
      : { ok: false, reason: '写心跳失败' };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  } finally {
    closeRemote(client);
  }
}
