import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppState, Bot, BotMetricInfo, Instance, InstanceRuntime, InstanceSignals, InstanceStatus,
  InstanceView, SignalInfo, SignalState, StatusSnapshot, TrayState
} from '../shared/types';
import { getBundle, getInstancePaths, getActiveBotId } from './config';
import { botStates, listBots } from './bots';
import { fetchQQInfo } from './api-client';
import { endpointCountOf } from './bot-endpoints';
import { metricsOf } from './bot-metrics';
import { webuiFeatureProbe } from './port-resolver';
import { logWarn } from './log-tail';
import { runtime, getRuntime } from './runtime';
import { tailBootLog } from './log-tail';
import { getRemoteBotViews } from './remote-status';

const execFileAsync = promisify(execFile);
const POLL_MS = 1500;

let timer: NodeJS.Timeout | null = null;
let snapshot: StatusSnapshot = emptySnapshot();
let snapshotListener: ((s: StatusSnapshot) => void) | null = null;
let pollCount = 0;
const votes = new Map<string, { value: InstanceStatus; count: number }>();

function emptySnapshot(): StatusSnapshot {
  return {
    appState: 'idle',
    instances: [],
    activeProfileId: '',
    activeInstanceId: null,
    discoveryState: 'idle',
    discoveryProgress: 0,
    discoveryTotal: 3,
    trayState: 'idle',
    resources: { cpu: null, memory: null },
    remoteBots: [],
    updatedAt: 0
  };
}

/**
 * 只统计属于该实例的 QQ 进程：按 shellDir / qqPath 所在目录匹配可执行文件路径。
 * 不能用全局 QQ.exe 计数——用户自己的 QQNT 会被误算成机器人进程。
 * 路径经 base64 传入 PowerShell，避免中文路径在 -Command 里乱码；输出只有数字 PID。
 *
 * 【关键】返回 null = 探测失败/超时（未知），[] = 探测成功且确实没有进程。
 * 二者必须区分：曾有 bug 把探测超时当空数组，导致停止流程误报“已停止”而进程还在。
 * 本机实测：子进程 powershell 冷启动需 4.7~7.5s，3s 超时必然失败，故给 15s。
 */
const PROCESS_PROBE_TIMEOUT_MS = 15000;

export async function instanceProcessPids(instance: Instance): Promise<number[] | null> {
  const candidates = [
    instance.shellDir,
    instance.qqPath ? path.dirname(instance.qqPath) : '',
    instance.bootEntry ? path.dirname(instance.bootEntry) : ''
  ];
  const roots = Array.from(new Set(
    candidates.filter(Boolean).map((p) => p!.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase())
  ));
  if (roots.length === 0) return [];
  const encoded = roots.map((r) => `'${Buffer.from(r, 'utf8').toString('base64')}'`).join(',');
  const script = [
    `$roots=@(${encoded}) | ForEach-Object { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($_)) };`,
    `Get-CimInstance Win32_Process -Filter "Name='QQ.exe'" | Where-Object {`,
    `  $p=$_.ExecutablePath; if (-not $p) { return $false };`,
    `  $lp=$p.Replace('/','\\').TrimEnd('\\').ToLowerInvariant();`,
    `  @($roots | Where-Object { $lp.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0`,
    `} | Select-Object -ExpandProperty ProcessId`
  ].join(' ');
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: PROCESS_PROBE_TIMEOUT_MS }
    );
    return stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number);
  } catch {
    return null; // 探测失败 ≠ 0 进程
  }
}


/**
 * 反查监听/连接指定端口的 PID（netstat -ano，快）。作为停止兜底：
 * 即使按路径的 CIM 探测失败，也能从端口找到机器人进程并结束它。
 */
export async function pidsListeningOnPort(port: number): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync('netstat.exe', ['-ano', '-p', 'TCP'], { timeout: 4000 });
    const pids = new Set<number>();
    const needle = `:${port}`;
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.includes(needle) || !/LISTENING/i.test(line)) continue;
      const parts = line.trim().split(/\s+/);
      const pid = Number(parts[parts.length - 1]);
      if (Number.isInteger(pid) && pid > 0 && pid !== 0) pids.add(pid);
    }
    return [...pids];
  } catch {
    return [];
  }
}

/** 僵尸判定：线程数 <= 1 的 QQ 进程（1 线程杀不掉的兜底提示）。 */
export async function zombiePidsProbe(): Promise<number[]> {
  try {
    const script = 'Get-Process -Name QQ -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id),$($_.Threads.Count)" }';
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: 2000 }
    );
    return stdout.split(/\r?\n/).map((l) => l.trim().split(','))
      .filter((p) => p.length === 2 && /^\d+$/.test(p[0]) && Number(p[1]) <= 1)
      .map((p) => Number(p[0]));
  } catch {
    return [];
  }
}

/** 连续两次一致才提交状态，抑制抖动。 */
function debounce(id: string, next: InstanceStatus): InstanceStatus {
  const prev = votes.get(id);
  if (!prev) {
    votes.set(id, { value: next, count: 1 });
    return next;
  }
  if (prev.value === next) {
    prev.count += 1;
    return prev.count >= 2 ? next : prev.value;
  }
  votes.set(id, { value: next, count: 1 });
  return prev.value;
}

/** Bot → Instance 展示形状（快照里沿用 Instance 字段名，语义已经是 Bot）。 */
function botToInstance(bot: Bot): Instance {
  return {
    id: bot.id,
    name: bot.name,
    launchType: 'onekey',
    qqPath: path.join(bot.runtimeRoot, 'QQ.exe'),
    shellDir: bot.runtimeRoot,
    uin: bot.uin || undefined,
    webuiPort: bot.port,
    portSource: 'configured',
    discoverySource: 'manual',
    description: `${bot.backend} 运行时：${bot.runtimeRoot}`,
    createdAt: bot.createdAt
  };
}

/**
 * 由 Bot 生命周期（bots.ts 的 children + waitReady）+ WebUI 探活推导界面状态。
 *
 * 与旧 deriveStatus 的差别：不再依赖 process-manager 的 desiredRunning/pending ——
 * 那套状态是给旧 Instance 模型用的，Bot 启动后它永远是 false，于是永远判成 idle。
 */
function statusFromBot(
  lifecycle: string, webuiOnline: boolean, processCount: number, hasUin: boolean
): InstanceStatus {
  if (lifecycle === 'starting') return 'starting';
  if (lifecycle === 'error') return 'error';
  if (webuiOnline || lifecycle === 'running') return hasUin ? 'running' : 'needsSelection';
  // 本应用没托管但机器上还有该运行时的 QQ 进程：端口待确认（别谎报未运行）
  if (processCount > 0) return 'portPending';
  return 'idle';
}

/** 形状 + 颜色 + 文字三重编码；异常常亮不闪。 */
function signal(state: SignalState, label: string, value: string, detail?: string): SignalInfo {
  return { state, label, value, detail };
}

function deriveSignals(
  instance: Instance, state: InstanceRuntime, webuiOnline: boolean, processCount: number
): InstanceSignals {
  const processState: SignalState = state.zombiePids.length > 0
    ? 'error'
    : state.pending === 'starting' || state.pending === 'stopping' ? 'transitional'
    : processCount > 0 ? 'ok' : 'idle';
  const webState: SignalState = webuiOnline ? 'ok'
    : state.portState === 'probing' || state.portState === 'pending' || state.pending !== 'none' ? 'transitional'
    : state.desiredRunning ? 'error' : 'idle';
  const epState: SignalState = state.endpointCount > 0
    ? (state.endpointCount >= state.endpointTotal ? 'ok' : 'transitional')
    : state.desiredRunning && state.endpointTotal > 0 ? 'error' : 'idle';
  const acctState: SignalState = instance.uin ? 'ok'
    : state.status === 'needsSelection' || webuiOnline ? 'transitional' : 'unconfigured';
  const portText = instance.webuiPort ? `:${instance.webuiPort}` : '自动';
  return {
    process: signal(processState, '进程', processCount > 0 ? `运行中 ${processCount}` : '未运行'),
    webui: signal(webState, 'WebUI', webuiOnline ? `在线 ${portText}` : '未监听', portText),
    endpoints: signal(epState, '接入点', state.endpointTotal > 0 ? `${state.endpointCount}/${state.endpointTotal} 就绪` : '0/0'),
    account: signal(acctState, '选号', instance.uin ? maskUin(instance.uin) : webuiOnline ? '待选号' : '未选号')
  };
}

export function maskUin(uin?: string): string {
  if (!uin) return '—';
  if (uin.length <= 4) return '••••';
  return `${uin.slice(0, 3)}****${uin.slice(-2)}`;
}

function sampleResources(): { cpu: number | null; memory: number | null } {
  try {
    const times = os.cpus().map((c) => c.times);
    const sum = (t: typeof times[number]): number => t.user + t.nice + t.sys + t.idle + t.irq;
    const prev = runtime.cpuPrevious;
    let cpu: number | null = null;
    if (prev.length === times.length) {
      let totalDelta = 0;
      let idleDelta = 0;
      for (let i = 0; i < times.length; i += 1) {
        totalDelta += sum(times[i]) - prev[i];
        idleDelta += times[i].idle - prev[i];
      }
      if (totalDelta > 0) cpu = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
    }
    runtime.cpuPrevious = times.map(sum);
    const memory = Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100);
    return { cpu, memory };
  } catch {
    return { cpu: null, memory: null };
  }
}

function deriveAppState(views: InstanceView[], discoveryState: string): AppState {
  if (discoveryState === 'scanning') return 'discovering';
  if (views.some((v) => v.runtime.pending === 'starting')) return 'starting';
  if (views.some((v) => v.runtime.pending === 'stopping')) return 'stopping';
  if (views.some((v) => v.runtime.status === 'error')) return 'error';
  if (views.some((v) => v.runtime.status === 'running' || v.runtime.status === 'needsSelection')) return 'running';
  return 'idle';
}

async function poll(): Promise<void> {
  try {
    await pollInner();
  } catch (e) {
    logWarn(`状态轮询异常：${(e as Error).message}`);
  }
}

async function pollInner(): Promise<void> {
  const bundle = getBundle();
  const now = Date.now();
  const views: InstanceView[] = [];
  const botMetrics: Record<string, BotMetricInfo> = {};
  const portOwners = new Map<number, string[]>();
  const botStateMap = botStates();

  /**
   * 【第二轮收敛】快照的唯一来源是 Bot —— 以前这里遍历 bundle.instances，
   * 而真正决定「有没有在跑」的是 bots.json + 内核进程，于是托盘/概览永远显示「未启动」。
   */
  for (const bot of listBots()) {
    const instance = botToInstance(bot);
    const state = getRuntime(instance.id);
    const lifecycle = botStateMap[bot.id]?.state ?? 'stopped';
    const lifecycleError = botStateMap[bot.id]?.error;
    const port = instance.webuiPort;
    if (port) {
      const owners = portOwners.get(port) ?? [];
      owners.push(instance.id);
      portOwners.set(port, owners);
    }

    const webuiOnline = port ? await webuiFeatureProbe(port) : false;
    /**
     * 进程取证很贵（PowerShell 冷启动实测 5~15s），策略：
     * - 内核由本进程托管（starting/running）→ 直接信托管状态，零成本；
     * - 未托管 → 低频（每 8 次轮询）探一次孤儿 QQ，且首帧不做任何取证。
     * 否则「刚打开应用的前 15 秒界面上一只 Bot 都没有」，比旧实现更糟。
     */
    const tracked = lifecycle === 'starting' || lifecycle === 'running';
    let processCount = state.processCount;
    if (tracked) {
      processCount = state.processCount > 0 ? state.processCount : 1;
    } else if (pollCount > 0 && pollCount % 8 === 0) {
      const probedPids = await instanceProcessPids(instance);
      // 探测失败时保留上次计数，绝不当成 0（否则界面会假显示“未运行”）。
      processCount = probedPids === null ? state.processCount : probedPids.length;
    }
    state.processCount = processCount;
    state.desiredRunning = lifecycle === 'starting' || lifecycle === 'running';
    state.portState = webuiOnline || port ? 'confirmed' : 'pending';

    const rawStatus = statusFromBot(lifecycle, webuiOnline, processCount, Boolean(instance.uin));
    const stable = debounce(instance.id, rawStatus);
    // 首次轮询或生命周期刚变化时立即反映，避免 1.5s 延迟造成按钮迟滞。
    state.status = pollCount === 0 || lifecycle !== 'stopped' ? rawStatus : stable;
    state.lastError = lifecycleError;

    if (webuiOnline && port && pollCount % 4 === 1) {
      void fetchQQInfo(port, runtime.credentials.get(instance.id)).then((qq) => {
        if (!qq) return;
        // 只记录展示用的账号信息：不自动改 bots.json 的 uin（否则会悄悄在运行时目录里
        // 新建 onebot11_<uin>.json 并让旧配置成为孤儿）。写 uin 只走用户显式选号（uin:apply）。
        runtime.accounts.set(instance.id, { uin: String(qq.uin ?? instance.uin ?? ''), nick: String(qq.nick ?? '') });
      });
    }

    /**
     * 「对外 N 路」的唯一口径（D10）：读 `<runtimeRoot>/config/onebot11_<uin>.json`。
     * 旧实现打 `/api/OneBot/GetOneBotList`，本内核该路由 404，于是永远 0/0 —— 界面上
     * 一只明明接了框架的 Bot 也显示「0 路」，属于说谎，直接换成读磁盘上的真实配置。
     */
    const ep = endpointCountOf(bot);
    state.endpointCount = ep.enabled;
    state.endpointTotal = ep.total;

    // B2：采样结果随状态快照一起下发（不新开高频通道）；没在跑就没有这个 key
    const metric = metricsOf(bot.id);
    if (metric) botMetrics[bot.id] = metric;

    const paths = getInstancePaths(instance);
    views.push({
      ...instance,
      runtime: { ...state },
      signals: deriveSignals(instance, state, webuiOnline, processCount),
      staticAssetsOk: Boolean(paths && fs.existsSync(`${paths.staticDir}/index.html`) && fs.existsSync(`${paths.staticDir}/assets`)),
      conflict: false
    });
  }

  for (const view of views) {
    if (!view.webuiPort) continue;
    view.conflict = (portOwners.get(view.webuiPort)?.length ?? 0) > 1;
    if (view.conflict) {
      view.runtime.status = 'error';
      view.runtime.lastError = '端口与其它 Bot 冲突，请调整其中一个 Bot 的端口';
    }
  }

  const { getDiscoveryProgress } = require('./discovery') as typeof import('./discovery');
  const discovery = getDiscoveryProgress();
  const appState = deriveAppState(views, discovery.state);
  const trayState: TrayState = appState === 'running' ? 'running' : appState === 'error' ? 'error' : 'idle';

  snapshot = {
    appState,
    instances: views,
    activeProfileId: bundle.activeProfileId,
    // 渲染层沿用 activeInstanceId 这个字段名，但语义已经是「活动 Bot 的 id」。
    activeInstanceId: getActiveBotId(),
    discoveryState: discovery.state,
    discoveryProgress: discovery.progress,
    discoveryTotal: discovery.total,
    trayState,
    resources: sampleResources(),
    botMetrics,
    // P2-11：远端 Bot 状态并入同一份快照（读缓存，不在这里发 SSH 请求）
    remoteBots: getRemoteBotViews(),
    updatedAt: now
  };
  snapshotListener?.(snapshot);
  pollCount += 1;

  const active = views.find((v) => v.id === snapshot.activeInstanceId);
  const bootLog = getInstancePaths(active)?.bootLog;
  if (bootLog) tailBootLog(bootLog);
}

export function setSnapshotListener(cb: (s: StatusSnapshot) => void): void {
  snapshotListener = cb;
}

export function getSnapshot(): StatusSnapshot {
  return snapshot;
}

export function refreshNow(): void {
  void poll();
}

export function startStatusLoop(): void {
  if (timer) return;
  void poll();
  timer = setInterval(() => { void poll(); }, POLL_MS);
  timer.unref?.();
}

export function stopStatusLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export function warnZombie(pids: number[]): void {
  if (pids.length > 0) logWarn(`检测到疑似僵尸进程：PID ${pids.join(', ')}`);
}
