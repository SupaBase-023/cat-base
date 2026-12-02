/**
 * 应用端框架**实例管理**：新建 / 导入 / 启停 / 日志。
 *
 * ## 为什么要单独管
 * --------------
 * `app-frameworks.ts` 只能「认出」一个目录是不是框架；这个模块让底座**管**框架实例：
 * 建骨架、登记、起停、看日志。
 *
 * ## 安全边界
 * ----------
 * 1. **只结束自己拉起的进程**：记录 pid，停止时只针对这个 pid；
 *    绝不按名字/路径乱杀（框架可能和用户自己开的进程同名）。
 * 2. **不删目录**：移除实例只是从登记表里划掉，文件原样留着。
 * 3. **不偷偷装依赖**：新建只生成骨架；装依赖是独立动作（很慢，用户自己决定何时跑）。
 * 4. 日志写在 `userData/app-framework-logs/<id>.log`，不在框架目录里（不污染用户的项目）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { AppFrameworkId } from '../shared/types';
import { APP_FRAMEWORKS, appFrameworkSpec, detectFrameworkAt } from './app-frameworks';
import { decryptSecretsInPlace, encryptSecretsInPlace } from './secret-store';
import { logWarn } from './log-tail';

export type InstanceState = 'stopped' | 'starting' | 'running' | 'error';

export interface AppFrameworkInstanceRecord {
  id: string;
  name: string;
  framework: AppFrameworkId;
  /** 框架根目录 */
  root: string;
  createdAt: number;
  /** 自定义启动命令（留空用框架默认） */
  startCommand?: string;
  /** 底座拉起的进程 pid（只结束它自己拉起的） */
  pid?: number;
  state: InstanceState;
  lastError?: string;
  /** 最后一次启动时间 */
  startedAt?: number;
}

interface Store {
  version: 1;
  items: AppFrameworkInstanceRecord[];
}

let baseDir = '';
let store: Store = { version: 1, items: [] };
/** 正在运行的进程句柄（pid 之外还要能拿到 child，才能安全地结束） */
const running = new Map<string, { pid: number; child: import('node:child_process').ChildProcess }>();

function storeFile(): string {
  return path.join(baseDir, 'app-frameworks.json');
}

function logDir(): string {
  return path.join(baseDir, 'app-framework-logs');
}

/**
 * app-frameworks.json 里的凭据字段路径（根是 items 数组）。
 *
 * 唯一的是 `current.token` —— 应用端框架对接用的 OneBot 连接 token。
 */
const FRAMEWORK_SECRET_PATHS = ['$[].current.token'];

export function initAppFrameworkInstances(userDataDir: string): void {
  baseDir = userDataDir;
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(), 'utf8').replace(/^\uFEFF/, '')) as Partial<Store>;
    store = {
      version: 1,
      items: Array.isArray(raw.items) ? raw.items.filter((i) => i && typeof i === 'object') : []
    };
  } catch {
    store = { version: 1, items: [] };
  }
  // R3 · G-1：解密落盘态的密文，内存态统一是明文 token
  const r = decryptSecretsInPlace(store.items, FRAMEWORK_SECRET_PATHS);
  if (r.failed > 0) {
    logWarn(`${r.failed} 个框架对接 token 解密失败，请重新填写`);
  }
  // 进程是我们自己拉起的，应用重启后它们已经没了 → 状态回落成 stopped
  for (const it of store.items) {
    if (it.pid && !pidAlive(it.pid)) {
      it.pid = undefined;
      it.state = 'stopped';
    }
  }
}

function persist(): void {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    // R3 · G-1：写盘前加密（深拷贝，内存态保持明文）
    const copy = JSON.parse(JSON.stringify(store)) as Store;
    encryptSecretsInPlace(copy.items, FRAMEWORK_SECRET_PATHS);
    fs.writeFileSync(storeFile(), `${JSON.stringify(copy, null, 2)}\n`, 'utf8');
  } catch { /* 存不了也不影响本次操作 */ }
}

export function listAppFrameworkInstances(): AppFrameworkInstanceRecord[] {
  return store.items.map((i) => ({ ...i }));
}

/**
 * 直接按记录写入框架实例（配置包导入用）。
 *
 * 只写**登记**，不启动、不装依赖 —— 框架目录还在不在由体检说了算。
 * 目录不存在时仍然登记（用户可能稍后才把目录拷过来），但 state 标为 stopped。
 */
export function importAppFrameworkInstances(
  records: AppFrameworkInstanceRecord[]
): { imported: number; skipped: number } {
  let imported = 0;
  let skipped = 0;
  for (const rec of records) {
    if (!rec?.id || !rec?.root) { skipped += 1; continue; }
    const idx = store.items.findIndex((i) => i.id === rec.id);
    const exists = fs.existsSync(rec.root);
    const next: AppFrameworkInstanceRecord = {
      ...rec,
      createdAt: rec.createdAt || Date.now(),
      // pid 是别的机器上的进程号，本机无意义 —— 必须清掉，否则会误杀本机同号进程
      pid: undefined,
      state: exists ? 'stopped' : 'stopped',
      lastError: exists ? undefined : `目录在本机不存在：${rec.root}`
    };
    if (idx >= 0) store.items[idx] = next;
    else store.items.push(next);
    imported += 1;
  }
  if (imported > 0) persist();
  return { imported, skipped };
}

export function getAppFrameworkInstance(id: string): AppFrameworkInstanceRecord | undefined {
  return store.items.find((i) => i.id === id);
}

/* ------------------------------ 新建 / 导入 ------------------------------ */

/** 框架默认启动命令（可被用户覆盖）。 */
export function defaultStartCommand(framework: AppFrameworkId, root: string): { cmd: string; args: string[] } | null {
  const venvPy = findVenvPython(root);
  if (framework === 'nonebot2' || framework === 'maibot') {
    return { cmd: venvPy ?? 'python', args: ['bot.py'] };
  }
  if (framework === 'astrbot') {
    return { cmd: venvPy ?? 'python', args: ['main.py'] };
  }
  return null;
}

/** 找虚拟环境里的 python.exe（Windows）。 */
export function findVenvPython(root: string): string | undefined {
  const candidates = [
    path.join(root, '.venv', 'Scripts', 'python.exe'),
    path.join(root, 'venv', 'Scripts', 'python.exe'),
    path.join(root, 'env', 'Scripts', 'python.exe'),
    path.join(root, '.venv', 'bin', 'python'),
    path.join(root, 'venv', 'bin', 'python')
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return undefined;
}

export interface CreateInstanceInput {
  framework: AppFrameworkId;
  name: string;
  /** 父目录；实际实例建在 `<parent>/<name>` */
  parentDir: string;
  /** 自定义启动命令（留空用框架默认命令） */
  startCommand?: string;
}

export interface InstanceOpResult {
  ok: boolean;
  reason?: string;
  instance?: AppFrameworkInstanceRecord;
}

/** 新建一个框架实例（生成最小骨架，不装依赖）。 */
export function createAppFrameworkInstance(input: CreateInstanceInput): InstanceOpResult {
  const spec = appFrameworkSpec(input.framework);
  if (!spec) return { ok: false, reason: `未知框架：${input.framework}` };
  const name = (input.name || '').trim();
  if (!name) return { ok: false, reason: '请给实例起个名字' };
  const root = path.join(path.resolve(input.parentDir), name);
  try {
    if (fs.existsSync(root) && fs.readdirSync(root).length > 0) {
      return { ok: false, reason: `目录已存在且非空：${root}（换个名字，或用「导入」登记已有目录）` };
    }
    fs.mkdirSync(root, { recursive: true });
  } catch (e) {
    return { ok: false, reason: `建目录失败：${(e as Error).message}` };
  }

  try {
    writeSkeleton(input.framework, root);
  } catch (e) {
    return { ok: false, reason: `生成骨架失败：${(e as Error).message}` };
  }

  const rec: AppFrameworkInstanceRecord = {
    id: `afw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    framework: input.framework,
    root,
    createdAt: Date.now(),
    state: 'stopped'
  };
  const sc = (input.startCommand ?? '').trim();
  if (sc) rec.startCommand = sc;
  store.items.push(rec);
  persist();
  return { ok: true, instance: rec };
}

/** 按框架生成最小骨架（只生成识别得到、且启动必需的文件）。 */
function writeSkeleton(framework: AppFrameworkId, root: string): void {
  if (framework === 'nonebot2' || framework === 'maibot') {
    fs.mkdirSync(path.join(root, 'src', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(root, 'bot.py'), [
      'import nonebot',
      'from nonebot.adapters.onebot.v11 import Adapter as ONEBOT_V11',
      '',
      'nonebot.init()',
      'driver = nonebot.get_driver()',
      'driver.register_adapter(ONEBOT_V11)',
      'nonebot.load_plugins("src/plugins")',
      '',
      'if __name__ == "__main__":',
      '    nonebot.run()',
      ''
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(root, '.env'), [
      '# DRIVER 需要 fastapi：pip install "nonebot2[fastapi]"',
      'DRIVER=~fastapi+~websockets',
      '# OneBot 连接地址由「组件 → 应用端框架 → 一键对接」写入',
      'ONEBOT_WS_URLS=[]',
      ''
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(root, 'pyproject.toml'), [
      '[project]',
      `name = "${nameSafe(root)}"`,
      'version = "0.1.0"',
      'requires-python = ">=3.9"',
      'dependencies = ["nonebot2", "nonebot-adapter-onebot"]',
      '',
      '[tool.nonebot]',
      'plugin_dirs = ["src/plugins"]',
      ''
    ].join('\n'), 'utf8');
    return;
  }
  if (framework === 'astrbot') {
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'main.py'), [
      'import asyncio',
      '',
      'if __name__ == "__main__":',
      '    print("AstrBot 实例目录已就位；请按官方文档补全依赖后启动")',
      ''
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(root, 'data', 'cmd_config.json'), `${JSON.stringify({
      platform: [], provider: [], log_level: 'INFO'
    }, null, 2)}\n`, 'utf8');
    return;
  }
  // 其余框架不猜它们的结构，只留一个说明文件（免得生成一堆跑不起来的假文件）
  fs.writeFileSync(path.join(root, 'README-SnowCatQQ-Desktop.txt'), [
    `这是 SnowCatQQ Desktop 为 ${appFrameworkSpec(framework)?.name ?? framework} 建的空实例目录。`,
    '该框架的配置文件格式不固定，底座不自动生成（避免生成跑不起来的假配置）。',
    '请按官方文档把项目文件放进来，再用「导入」或「扫描」登记。',
    ''
  ].join('\n'), 'utf8');
}

function nameSafe(root: string): string {
  return (path.basename(root) || 'app-framework').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
}

/** 导入一个已有目录（检测是哪个框架 → 登记）。 */
export function importAppFrameworkInstance(dir: string): InstanceOpResult {
  const root = path.resolve(dir);
  if (!fs.existsSync(root)) return { ok: false, reason: `目录不存在：${root}` };
  const hit = detectFrameworkAt(root);
  if (!hit) {
    const known = APP_FRAMEWORKS.map((f) => f.name).join('、');
    return { ok: false, reason: `这个目录里没认出应用端框架（认得出：${known}）` };
  }
  const existing = store.items.find((i) => path.resolve(i.root).toLowerCase() === root.toLowerCase());
  if (existing) return { ok: true, instance: { ...existing } };
  const rec: AppFrameworkInstanceRecord = {
    id: `afw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: path.basename(root) || hit.spec.name,
    framework: hit.spec.id,
    root,
    createdAt: Date.now(),
    state: 'stopped'
  };
  store.items.push(rec);
  persist();
  return { ok: true, instance: rec };
}

/** 从登记表里划掉（**不删目录**）。 */
export function removeAppFrameworkInstance(id: string): InstanceOpResult {
  const rec = store.items.find((i) => i.id === id);
  if (!rec) return { ok: false, reason: `找不到实例：${id}` };
  if (rec.state === 'running') return { ok: false, reason: '实例还在跑，先停止再移除' };
  store.items = store.items.filter((i) => i.id !== id);
  persist();
  return { ok: true, instance: rec };
}

/* --------------------------------- 启停 --------------------------------- */

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 启动实例。 */
export async function startAppFrameworkInstance(id: string): Promise<InstanceOpResult> {
  const rec = store.items.find((i) => i.id === id);
  if (!rec) return { ok: false, reason: `找不到实例：${id}` };
  if (rec.state === 'running' && rec.pid && pidAlive(rec.pid)) {
    return { ok: false, reason: '实例已经在跑了' };
  }

  let cmd: string;
  let args: string[];
  let usingDefault = true;
  if (rec.startCommand?.trim()) {
    const parts = rec.startCommand.trim().split(/\s+/);
    cmd = parts[0];
    args = parts.slice(1);
    usingDefault = false;
  } else {
    const d = defaultStartCommand(rec.framework, rec.root);
    if (!d) {
      return { ok: false, reason: '这个框架没有默认启动命令：请在实例设置里填「启动命令」，或按该框架官方文档自己启动' };
    }
    cmd = d.cmd;
    args = d.args;
  }
  // 「入口文件存在」只对默认命令有意义（默认入口是相对 root 的 bot.py / main.py）。
  // 自定义命令的参数可能是绝对路径，套到 root 下判断必然误报。
  if (usingDefault) {
    const entry = args[0] ?? '';
    if (!fs.existsSync(path.join(rec.root, entry))) {
      return { ok: false, reason: `入口文件不存在：${path.join(rec.root, entry)}` };
    }
  }

  try {
    fs.mkdirSync(logDir(), { recursive: true });
    const logFile = path.join(logDir(), `${rec.id}.log`);
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    logStream.write(`\n===== ${new Date().toISOString()} 启动：${cmd} ${args.join(' ')} =====\n`);

    const child = spawn(cmd, args, {
      cwd: rec.root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' }
    });
    child.stdout?.pipe(logStream);
    child.stderr?.pipe(logStream);
    // spawn 本身失败（命令不存在 / 无权限）会触发 'error' 事件。
    // 不监听的话，这个未处理的 error 会**直接崩掉整个应用**。
    const box: { err: Error | null } = { err: null };
    child.on('error', (e) => {
      box.err = e instanceof Error ? e : new Error(String(e));
    });
    if (child.pid) {
      rec.pid = child.pid;
      running.set(rec.id, { pid: child.pid, child });
    }
    rec.state = 'starting';
    rec.lastError = undefined;
    rec.startedAt = Date.now();
    persist();

    const exited = await new Promise<number | null>((resolve) => {
      const t = setTimeout(() => resolve(null), 2500);
      child.once('exit', (code) => { clearTimeout(t); resolve(code ?? null); });
      child.once('error', () => { clearTimeout(t); resolve(null); });
    });
    if (box.err) {
      rec.state = 'error';
      rec.lastError = `启动失败：${box.err.message}`;
      rec.pid = undefined;
      running.delete(rec.id);
      persist();
      return { ok: false, reason: rec.lastError, instance: { ...rec } };
    }
    if (exited !== null) {
      rec.state = 'error';
      rec.lastError = `启动后立即退出（code ${exited}）`;
      rec.pid = undefined;
      running.delete(rec.id);
      persist();
      return { ok: false, reason: `${rec.lastError}；看日志：${path.join(logDir(), `${rec.id}.log`)}`, instance: { ...rec } };
    }
    rec.state = 'running';
    persist();
    return { ok: true, instance: { ...rec } };
  } catch (e) {
    rec.state = 'error';
    rec.lastError = (e as Error).message;
    persist();
    return { ok: false, reason: `启动失败：${rec.lastError}`, instance: { ...rec } };
  }
}

/** 停止实例（只结束我们自己拉起的那个进程）。 */
export async function stopAppFrameworkInstance(id: string): Promise<InstanceOpResult> {
  const rec = store.items.find((i) => i.id === id);
  if (!rec) return { ok: false, reason: `找不到实例：${id}` };
  const handle = running.get(id);
  const pid = handle?.pid ?? rec.pid;
  if (!pid || !pidAlive(pid)) {
    rec.state = 'stopped';
    rec.pid = undefined;
    running.delete(id);
    persist();
    return { ok: true, instance: { ...rec } };
  }
  try {
    if (process.platform === 'win32') {
      // 只针对我们记录的 pid（带 /T 是为了连带它自己拉起的子进程）
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGTERM');
    }
  } catch (e) {
    return { ok: false, reason: `结束进程失败：${(e as Error).message}` };
  }
  // 等它真的退出
  for (let i = 0; i < 40; i += 1) {
    if (!pidAlive(pid)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (pidAlive(pid)) {
    rec.state = 'error';
    rec.lastError = `进程 ${pid} 在 10 秒内没退出`;
    persist();
    return { ok: false, reason: rec.lastError, instance: { ...rec } };
  }
  rec.state = 'stopped';
  rec.pid = undefined;
  rec.lastError = undefined;
  running.delete(id);
  persist();
  return { ok: true, instance: { ...rec } };
}

/* --------------------------------- 日志 --------------------------------- */

export function appFrameworkInstanceLog(id: string, lines = 200): { file: string; text: string } {
  const rec = store.items.find((i) => i.id === id);
  if (!rec) return { file: '', text: '找不到实例' };
  const file = path.join(logDir(), `${rec.id}.log`);
  let text = '';
  try {
    if (fs.existsSync(file)) {
      const all = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      text = all.slice(-Math.max(1, lines)).join('\n');
    } else {
      text = '（还没有日志：实例还没启动过）';
    }
  } catch (e) {
    text = `读日志失败：${(e as Error).message}`;
  }
  return { file, text };
}
