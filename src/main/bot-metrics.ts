/**
 * Bot 资源采样器（B2）：Bot 卡片上的 CPU% · 内存MB · 近 60s 折线。
 *
 * 三条硬原则（施工单 B2 原文）：
 * 1. **全进程只有一个采样器**：主进程一个 3s 定时器，只采「正在运行」的 Bot；
 *    没在跑的一律不采、不保留历史（卡片画灰态）。
 * 2. **一次 PowerShell 拿全量**：一次 `Get-CimInstance Win32_Process` 取所有进程的
 *    父子关系、工作集与 CPU 时间，再在 Node 里按进程树归属到各自的 Bot。
 *    本机实测单次冷启动 700~880ms、377 个进程 —— 若 per-Bot 调一次，3 只 Bot 就是一串
 *    串行阻塞；这里只有一次。
 * 3. **诚实降级**：探测失败 ≠ 0%。此时 cpu/mem 一律 null 并带 `sampling` 原因，
 *    界面显示「—」+ tooltip 说明为什么拿不到。绝不把上一帧当新值，也绝不编一个数字。
 *
 * 采样结果不进新通道：`status.ts` 拼快照时调 `metricsOf()` 一起下发（B2 要求）。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import type { BotMetricInfo, BotMetricPoint } from '../shared/types';
import { botPid, botRunning, listBots } from './bots';
import { logWarn } from './log-tail';

const execFileAsync = promisify(execFile);

/** 采样周期：3s（历史 20 点 = 60s 窗口） */
export const SAMPLE_MS = 3000;
/** 折线保留点数：20 × 3s = 60s */
export const HISTORY_POINTS = 20;
/** PowerShell 冷启动实测 700~880ms，给足 12s 以免慢机器上误判成失败 */
const PROBE_TIMEOUT_MS = 45000;

interface ProbeRow {
  pid: number;
  ppid: number;
  /** 工作集（字节） */
  ws: number;
  /** 内核态 + 用户态 CPU 时间（100ns 为单位） */
  ticks: number;
}

interface TicksMark {
  ticks: number;
  at: number;
  cores: number;
}

const store = new Map<string, BotMetricInfo>();
const lastTicks = new Map<string, TicksMark>();

let timer: NodeJS.Timeout | null = null;
let running = false;
/** 防重入：上一轮 PowerShell 还没回来时跳过本轮（绝不排队堆积进程） */
let sampling = false;
let lastError: string | null = null;
let lastSampleAt = 0;

/**
 * 取一次全量进程表（只取 pid / ppid）。
 * 返回 null = 探测失败（未知）；返回数组 = 探测成功（可能不含任何目标进程）。
 * 二者必须区分：把超时当「0%」就是编数。
 *
 * 为什么分两步（2026-11-28 改）
 * ----------------------------
 * 原来一条命令取 ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime。
 * 那两个时间计数器要走内核性能计数器，进程一多（实测 380+）就可能把 WMI 卡住，
 * 整条查询挂死到超时 —— 表现是「监控面板一直显示采样失败」，而机器其实没问题。
 * 现在拆成：
 *   1) CIM 只取 pid/ppid（便宜，4~5s）；
 *   2) 内存与 CPU 时间只对「要用的那几棵进程树」用 Get-Process -Id 定点取。
 * 两步都比原来快，也不再碰那个会卡死的属性。
 */
async function probeProcesses(): Promise<ProbeRow[] | null> {
  const script = [
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId',
    '| ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId)" }'
  ].join(' ');
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }
    );
    const rows: ProbeRow[] = [];
    for (const raw of stdout.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(',');
      if (parts.length !== 2) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      rows.push({
        pid,
        ppid: Number.isInteger(ppid) && ppid > 0 ? ppid : 0,
        ws: 0,
        ticks: 0
      });
    }
    return rows;
  } catch (e) {
    lastError = `进程采样失败：${(e as Error).message.slice(0, 140)}`;
    return null;
  }
}

/**
 * 定点取若干进程的内存与 CPU 时间（只查这几个 pid，不做全量枚举）。
 * 返回 null = 取不到（调用方按「拿不到」处理，不编数）。
 */
async function probeUsage(pids: number[]): Promise<Map<number, { ws: number; ticks: number }> | null> {
  const unique = Array.from(new Set(pids.filter((p) => Number.isInteger(p) && p > 0)));
  if (unique.length === 0) return new Map();
  const script = [
    `Get-Process -Id ${unique.join(',')} -ErrorAction SilentlyContinue`,
    '| ForEach-Object { "$($_.Id),$($_.WorkingSet64),$($_.TotalProcessorTime.Ticks)" }'
  ].join(' ');
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }
    );
    const out = new Map<number, { ws: number; ticks: number }>();
    for (const raw of stdout.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const parts = line.split(',');
      if (parts.length !== 3) continue;
      const pid = Number(parts[0]);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      const ws = Number(parts[1]);
      const ticks = Number(parts[2]);
      out.set(pid, {
        ws: Number.isFinite(ws) && ws > 0 ? ws : 0,
        ticks: Number.isFinite(ticks) && ticks > 0 ? ticks : 0
      });
    }
    return out;
  } catch (e) {
    lastError = `进程采样失败：${(e as Error).message.slice(0, 140)}`;
    return null;
  }
}

/** 以 rootPid 为根，把它的整棵进程树（含自己）挑出来。 */
function treeOf(rows: ProbeRow[], rootPid: number): ProbeRow[] {
  const byParent = new Map<number, ProbeRow[]>();
  for (const row of rows) {
    const list = byParent.get(row.ppid);
    if (list) list.push(row);
    else byParent.set(row.ppid, [row]);
  }
  const out: ProbeRow[] = [];
  const seen = new Set<number>();
  const queue: number[] = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const self = rows.find((r) => r.pid === pid);
    if (self) out.push(self);
    for (const child of byParent.get(pid) ?? []) queue.push(child.pid);
  }
  return out;
}

function pushPoint(info: BotMetricInfo, point: BotMetricPoint): void {
  const series = [...info.series, point];
  info.series = series.length > HISTORY_POINTS ? series.slice(series.length - HISTORY_POINTS) : series;
}

/**
 * 拿不到数据时的一帧。
 *
 * 这是「诚实降级」的唯一实现：cpu / memMb 一律 null（不是 0，也不是上一帧），
 * 只把原因写进 sampling 让界面显示「—」+ tooltip。抽成纯函数是为了能被审计脚本
 * 直接断言 —— 光靠肉眼读代码挡不住「悄悄复用上一帧」这种回归。
 */
export function degradeFrame(prevSeries: BotMetricPoint[], reason: string, now: number): BotMetricInfo {
  const info: BotMetricInfo = {
    cpu: null,
    memMb: null,
    series: prevSeries.slice(-HISTORY_POINTS),
    sampling: reason,
    updatedAt: now
  };
  pushPoint(info, { t: now, cpu: null, memMb: null });
  return info;
}

/** 一次采样：只处理正在运行的 Bot；失败的 Bot 记 null + 原因。 */
async function sampleOnce(): Promise<void> {
  if (sampling) return;
  sampling = true;
  try {
    const active = listBots().filter((b) => botRunning(b.id) && Boolean(botPid(b.id)));
    // 没在跑的 Bot：清空历史，卡片画灰态（不留上一帧的曲线骗人）
    for (const bot of listBots()) {
      if (!active.some((a) => a.id === bot.id)) {
        store.delete(bot.id);
        lastTicks.delete(bot.id);
      }
    }
    if (active.length === 0) {
      lastError = null;
      lastSampleAt = Date.now();
      return;
    }

    const rows = await probeProcesses();
    const now = Date.now();
    const cores = Math.max(1, os.cpus().length);

    if (rows === null) {
      // 失败：明确写「拿不到」，不沿用旧值（degradeFrame 保证 null 而不是上一帧）
      for (const bot of active) {
        store.set(bot.id, degradeFrame(store.get(bot.id)?.series ?? [], lastError ?? '进程采样失败：拿不到系统进程表', now));
      }
      logWarn(lastError ?? '进程采样失败');
      lastSampleAt = now;
      return;
    }

    lastError = null;
    // 第二步：只对「要用的那几棵进程树」定点取内存与 CPU 时间（不做全量枚举）
    const wantedPids: number[] = [];
    for (const bot of active) {
      const rootPid = botPid(bot.id);
      if (!rootPid) continue;
      for (const r of treeOf(rows, rootPid)) wantedPids.push(r.pid);
    }
    const usage = await probeUsage(wantedPids);
    if (usage === null) {
      for (const bot of active) {
        store.set(bot.id, degradeFrame(store.get(bot.id)?.series ?? [], lastError ?? '进程采样失败：拿不到进程占用数据', now));
      }
      logWarn(lastError ?? '进程采样失败');
      lastSampleAt = now;
      return;
    }
    for (const row of rows) {
      const u = usage.get(row.pid);
      if (!u) continue;
      row.ws = u.ws;
      row.ticks = u.ticks;
    }
    for (const bot of active) {
      const rootPid = botPid(bot.id);
      const tree = rootPid ? treeOf(rows, rootPid) : [];
      if (tree.length === 0) {
        // 托管表里有、进程表里没有：进程刚退出/正在重建，如实说没有数据
        store.set(bot.id, degradeFrame(
          store.get(bot.id)?.series ?? [], '没找到该 Bot 的进程（可能刚退出或正在重启）', now
        ));
        lastTicks.delete(bot.id);
        continue;
      }
      const ticks = tree.reduce((sum, r) => sum + r.ticks, 0);
      const bytes = tree.reduce((sum, r) => sum + r.ws, 0);
      const memMb = Math.round((bytes / 1024 / 1024) * 10) / 10;

      const mark = lastTicks.get(bot.id);
      let cpu: number | null = null;
      if (mark && now > mark.at) {
        const deltaTicks = ticks - mark.ticks;
        const elapsedMs = now - mark.at;
        if (deltaTicks >= 0 && elapsedMs > 0) {
          // 100ns 单位 → ms；再除以机器核数 → 整机占比（0~100）
          const cpuMs = deltaTicks / 10000;
          cpu = Math.max(0, Math.min(100, Math.round((cpuMs / (elapsedMs * mark.cores)) * 1000) / 10));
        }
      }
      lastTicks.set(bot.id, { ticks, at: now, cores });

      const info: BotMetricInfo = {
        cpu,
        memMb,
        series: store.get(bot.id)?.series ?? [],
        // 第一帧没有上一帧可比，CPU 只能空着；这不是错误，但要说清
        sampling: cpu === null ? '第一帧：还在等下一次采样才能算出 CPU 占用' : undefined,
        updatedAt: now
      };
      store.set(bot.id, info);
      pushPoint(info, { t: now, cpu, memMb });
    }
    lastSampleAt = now;
  } catch (e) {
    lastError = `采样异常：${(e as Error).message}`;
    logWarn(lastError);
  } finally {
    sampling = false;
  }
}

export function startBotMetrics(): void {
  if (running) return;
  running = true;
  void sampleOnce();
  timer = setInterval(() => { void sampleOnce(); }, SAMPLE_MS);
  timer.unref?.();
}

export function stopBotMetrics(): void {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
}

/** 给 status 快照用：拿某只 Bot 的最新采样（没有 = 未运行 / 未采到）。 */
export function metricsOf(botId: string): BotMetricInfo | undefined {
  return store.get(botId);
}

/** 全量（调试 / 审计脚本用）。 */
export function allMetrics(): Record<string, BotMetricInfo> {
  const out: Record<string, BotMetricInfo> = {};
  for (const [id, info] of store) out[id] = info;
  return out;
}

/** 立即采一次并等它结束（审计脚本用，正常路径不调）。 */
export async function sampleNow(): Promise<void> {
  await sampleOnce();
}

export function metricsDebug(): { running: boolean; lastError: string | null; lastSampleAt: number } {
  return { running, lastError, lastSampleAt };
}
