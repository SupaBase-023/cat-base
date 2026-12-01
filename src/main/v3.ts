/**
 * v3 数据层：系统指标采样、后台任务队列、SSH 服务器档案、应用信息。
 * 与既有 config/instances 解耦：这里只管理「桌面壳自身」的观测与队列数据。
 */
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { app } from 'electron';
import type {
  AppInfo, MetricsPoint, MetricsSnapshot, RemoteInput, RemoteProfile,
  TaskKind, TaskRecord, TaskStatus, V3Snapshot
} from '../shared/types';
import { logInfo, logWarn } from './log-tail';

const SERIES_LIMIT = 90;
const TASK_LIMIT = 200;
const SAMPLE_MS = 2000;

let baseDir = '';
let tasks: TaskRecord[] = [];
let remotes: RemoteProfile[] = [];
let series: MetricsPoint[] = [];
let lastCpu = cpuTotals();
let latest: MetricsSnapshot = emptyMetrics();
let timer: NodeJS.Timeout | null = null;
let listener: ((s: V3Snapshot) => void) | null = null;

function cpuTotals(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  return { idle, total };
}

function emptyMetrics(): MetricsSnapshot {
  const total = os.totalmem();
  return {
    cpu: 0,
    memPercent: 0,
    memUsed: 0,
    memTotal: total,
    diskPercent: null,
    diskUsed: null,
    diskTotal: null,
    uptime: 0,
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    cpuCount: os.cpus().length,
    cpuModel: os.cpus()[0]?.model?.trim() ?? '未知处理器'
  };
}

function diskUsage(): { percent: number; used: number; total: number } | null {
  try {
    const root = path.parse(baseDir || process.cwd()).root;
    const st = fs.statfsSync(root);
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    if (!Number.isFinite(total) || total <= 0) return null;
    return { percent: Math.round(((total - free) / total) * 100), used: total - free, total };
  } catch {
    return null;
  }
}

function sample(): MetricsSnapshot {
  const now = cpuTotals();
  const idleDelta = now.idle - lastCpu.idle;
  const totalDelta = now.total - lastCpu.total;
  lastCpu = now;
  const cpu = totalDelta > 0 ? Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100))) : 0;
  const memTotal = os.totalmem();
  const memUsed = memTotal - os.freemem();
  const disk = diskUsage();
  return {
    cpu,
    memPercent: Math.round((memUsed / memTotal) * 100),
    memUsed,
    memTotal,
    diskPercent: disk?.percent ?? null,
    diskUsed: disk?.used ?? null,
    diskTotal: disk?.total ?? null,
    uptime: Math.round(os.uptime()),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    cpuCount: os.cpus().length,
    cpuModel: os.cpus()[0]?.model?.trim() ?? '未知处理器'
  };
}

/* ------------------------------ 持久化 ------------------------------ */

function readJson<T>(name: string, fallback: T): T {
  try {
    const p = path.join(baseDir, name);
    if (!fs.existsSync(p)) return fallback;
    const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(name: string, value: unknown): void {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(path.join(baseDir, name), JSON.stringify(value, null, 2), 'utf8');
  } catch (err) {
    logWarn(`写入 ${name} 失败：${(err as Error).message}`);
  }
}

function persistTasks(): void {
  writeJson('tasks.json', tasks);
}

function persistRemotes(): void {
  writeJson('remotes.json', remotes);
}

/* ------------------------------- 快照 ------------------------------- */

function snapshot(): V3Snapshot {
  return { metrics: latest, series: series.slice(-SERIES_LIMIT), tasks: tasks.slice(), remotes: remotes.slice() };
}

function emit(): void {
  if (listener) listener(snapshot());
}

export function getV3Snapshot(): V3Snapshot {
  return snapshot();
}

export function getMetricsSeries(): MetricsPoint[] {
  return series.slice(-SERIES_LIMIT);
}

/* ------------------------------- 任务 ------------------------------- */

export function listTasks(): TaskRecord[] {
  return tasks.slice();
}

export function addTask(title: string, kind: TaskKind = 'system', detail?: string, instanceId?: string): TaskRecord {
  const now = Date.now();
  const task: TaskRecord = {
    id: `t_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    title,
    kind,
    status: 'queued',
    detail,
    instanceId,
    createdAt: now,
    updatedAt: now
  };
  tasks.unshift(task);
  if (tasks.length > TASK_LIMIT) tasks = tasks.slice(0, TASK_LIMIT);
  persistTasks();
  emit();
  return task;
}

export function setTaskStatus(id: string, status: TaskStatus, detail?: string): TaskRecord[] {
  const task = tasks.find((t) => t.id === id);
  if (task) {
    task.status = status;
    task.updatedAt = Date.now();
    if (detail !== undefined) task.detail = detail;
    if (status === 'done') task.progress = 100;
    persistTasks();
    emit();
  }
  return tasks.slice();
}

export function setTaskProgress(id: string, progress: number, detail?: string): TaskRecord[] {
  const task = tasks.find((t) => t.id === id);
  if (task) {
    task.progress = Math.max(0, Math.min(100, Math.round(progress)));
    task.updatedAt = Date.now();
    if (detail !== undefined) task.detail = detail;
    persistTasks();
    emit();
  }
  return tasks.slice();
}

export function clearTasks(): TaskRecord[] {
  tasks = tasks.filter((t) => t.status === 'running');
  persistTasks();
  emit();
  return tasks.slice();
}

/** 启动时把上次未结束的任务标记为中断，避免「永远运行中」。 */
function reconcileTasks(): void {
  let changed = false;
  for (const t of tasks) {
    if (t.status === 'running' || t.status === 'queued') {
      t.status = 'failed';
      t.detail = t.detail ? `${t.detail}（上次退出时中断）` : '上次退出时中断';
      t.updatedAt = Date.now();
      changed = true;
    }
  }
  if (changed) persistTasks();
}

/* ------------------------------- 远端 ------------------------------- */

export function listRemotes(): RemoteProfile[] {
  return remotes.slice();
}

/**
 * 直接按记录写入远端档案（配置包导入用）。
 *
 * 保留原 id 与 knownFingerprint —— 主机指纹是**安全凭据**：
 * 换了机器后指纹不一致时应用会拒绝连接，那正是我们要的行为，不能因为导入而丢掉。
 */
export function importRemotes(records: RemoteProfile[]): { imported: number; skipped: number } {
  let imported = 0;
  let skipped = 0;
  for (const rec of records) {
    if (!rec?.id || !rec?.host || !rec?.username) { skipped += 1; continue; }
    const byId = remotes.findIndex((r) => r.id === rec.id);
    if (byId >= 0) {
      remotes[byId] = { ...remotes[byId], ...rec };
      imported += 1;
      continue;
    }
    remotes.push({ ...rec, createdAt: rec.createdAt || Date.now() });
    imported += 1;
  }
  if (imported > 0) {
    persistRemotes();
    emit();
  }
  return { imported, skipped };
}

export function saveRemote(input: RemoteInput): RemoteProfile[] {
  const now = Date.now();
  const host = String(input.host ?? '').trim();
  const username = String(input.username ?? '').trim();
  if (!host || !username) return remotes.slice();
  const port = Number.isFinite(Number(input.port)) && Number(input.port) > 0 ? Number(input.port) : 22;
  if (input.id) {
    const idx = remotes.findIndex((r) => r.id === input.id);
    if (idx >= 0) {
      remotes[idx] = {
        ...remotes[idx],
        name: String(input.name ?? '').trim() || host,
        host,
        port,
        username,
        authMethod: input.authMethod === 'key' ? 'key' : 'password',
        privateKeyPath: input.privateKeyPath?.trim() || undefined,
        knownFingerprint: input.knownFingerprint ?? remotes[idx].knownFingerprint,
        note: input.note?.trim() || undefined
      };
      persistRemotes();
      emit();
      return remotes.slice();
    }
  }
  remotes.unshift({
    id: `r_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: String(input.name ?? '').trim() || host,
    host,
    port,
    username,
    authMethod: input.authMethod === 'key' ? 'key' : 'password',
    privateKeyPath: input.privateKeyPath?.trim() || undefined,
    knownFingerprint: input.knownFingerprint,
    note: input.note?.trim() || undefined,
    createdAt: now
  });
  persistRemotes();
  logInfo(`已添加远端主机档案 ${host}`);
  emit();
  return remotes.slice();
}

export function removeRemote(id: string): RemoteProfile[] {
  remotes = remotes.filter((r) => r.id !== id);
  persistRemotes();
  emit();
  return remotes.slice();
}

/** 用系统 OpenSSH 客户端做一次连通性测试（仅密钥认证可非交互完成）。 */
export function testRemote(id: string): Promise<{ ok: boolean; message: string }> {
  const target = remotes.find((r) => r.id === id);
  if (!target) return Promise.resolve({ ok: false, message: '档案不存在' });
  if (target.authMethod !== 'key') {
    return Promise.resolve({ ok: false, message: '密码认证需要交互输入，请用「系统终端」连接或改用密钥' });
  }
  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=8',
    '-p', String(target.port),
    '-i', target.privateKeyPath ?? '',
    `${target.username}@${target.host}`,
    'echo NAPCAT_OK'
  ].filter((a) => a !== '');
  return new Promise((resolve) => {
    execFile('ssh', args, { timeout: 15000, windowsHide: true }, (err, stdout) => {
      if (err) {
        const msg = String((err as NodeJS.ErrnoException).message ?? '连接失败');
        const code = (err as NodeJS.ErrnoException).code;
        resolve({
          ok: false,
          message: code === 'ENOENT'
            ? '未找到系统 ssh 客户端（Windows 可选功能 → OpenSSH 客户端）'
            : msg.split('\n')[0].slice(0, 160)
        });
        return;
      }
      resolve({ ok: stdout.includes('NAPCAT_OK'), message: stdout.includes('NAPCAT_OK') ? '连接成功' : '已连接但回显异常' });
    });
  });
}

/* ------------------------------- 信息 ------------------------------- */

export function appInfo(): AppInfo {
  return {
    version: app.getVersion(),
    electron: process.versions.electron ?? '—',
    chrome: process.versions.chrome ?? '—',
    node: process.versions.node ?? '—',
    platform: `${process.platform} ${process.arch}`,
    arch: process.arch,
    dataDir: baseDir
  };
}

/* ------------------------------- 生命周期 ------------------------------- */

export function startV3(userDataDir: string): void {
  baseDir = userDataDir;
  // 手改过的 JSON 可能是对象而不是数组；这里兜一下，别让一个坏文件把主进程打崩
  const rawTasks = readJson<unknown>('tasks.json', []);
  const rawRemotes = readJson<unknown>('remotes.json', []);
  tasks = Array.isArray(rawTasks) ? (rawTasks as TaskRecord[]) : [];
  remotes = Array.isArray(rawRemotes)
    ? (rawRemotes as RemoteProfile[])
    : Array.isArray((rawRemotes as { remotes?: unknown })?.remotes)
      ? ((rawRemotes as { remotes: RemoteProfile[] }).remotes)
      : [];
  reconcileTasks();
  series = [];
  latest = sample();
  series.push({ t: Date.now(), cpu: latest.cpu, mem: latest.memPercent });
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    latest = sample();
    series.push({ t: Date.now(), cpu: latest.cpu, mem: latest.memPercent });
    if (series.length > SERIES_LIMIT) series = series.slice(-SERIES_LIMIT);
    emit();
  }, SAMPLE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  logInfo('v3 指标采样已启动（2s）');
}

export function stopV3(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

export function onV3Update(cb: (s: V3Snapshot) => void): void {
  listener = cb;
}
