import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DiscoveryCandidate, DiscoverySource, DiscoveryState, Instance, LaunchType } from '../shared/types';
import { getBundle, readConfiguredPort } from './config';
import { emitDiscovery, emitToast } from './events';
import { logInfo, logWarn } from './log-tail';
import { webuiFeatureProbe } from './port-resolver';

/**
 * 自动发现：扫描路径 → 配置 → 进程三步，产出 Instance 候选。
 * 只读、有限深度与超时；不修改用户已配置实例；不遍历整盘；中文路径 UTF-8。
 */

const execFileAsync = promisify(execFile);
const TOTAL_STEPS = 3;
const MAX_DEPTH = 4;
const MAX_DIRS = 2600;
const STEP_BUDGET_MS = 6500;

let state: DiscoveryState = 'idle';
let progress = 0;
let cancelled = false;
let candidates: DiscoveryCandidate[] = [];
let runToken = 0;

export function getDiscoveryState(): DiscoveryState {
  return state;
}

export function getDiscoveryProgress(): { state: DiscoveryState; progress: number; total: number } {
  return { state, progress, total: TOTAL_STEPS };
}

export function getCandidates(): DiscoveryCandidate[] {
  return JSON.parse(JSON.stringify(candidates)) as DiscoveryCandidate[];
}

function publish(next: DiscoveryState, step?: number): void {
  state = next;
  if (step !== undefined) progress = step;
  emitDiscovery({ state, progress, total: TOTAL_STEPS });
}

function norm(value?: string): string {
  return value ? path.resolve(value).toLowerCase().replace(/[\\/]+$/, '') : '';
}

function candidateKey(c: {
  launchType: LaunchType;
  shellDir?: string;
  qqPath?: string;
  frameworkDir?: string;
}): string {
  return `${c.launchType}|${norm(c.shellDir) || norm(c.qqPath) || norm(c.frameworkDir)}`;
}

function mergeSources(existing: DiscoverySource[], incoming: DiscoverySource[]): DiscoverySource[] {
  return Array.from(new Set([...existing, ...incoming]));
}

/** 用户配置根目录 + 若干通用位置（不含任何产品专属安装根）。 */
function searchRoots(): string[] {
  const cfg = getBundle().settings;
  const roots = [...cfg.searchRoots];
  const home = process.env.USERPROFILE ?? '';
  const local = process.env.LOCALAPPDATA ?? '';
  const roaming = process.env.APPDATA ?? '';
  for (const p of [
    'C:\\Program Files', 'C:\\Program Files (x86)', local, roaming, home,
    path.join(home, 'Desktop'), path.join(home, 'Downloads')
  ]) {
    if (p && fs.existsSync(p) && !roots.some((r) => norm(r) === norm(p))) roots.push(p);
  }
  return roots;
}

interface ScanHit {
  shellDir?: string;
  qqPath?: string;
  nodePath?: string;
  entryFile?: string;
  frameworkDir?: string;
  webuiPort?: number;
  sources: DiscoverySource[];
}

/** 有限深度目录扫描：在目录内找特征文件，不深入 node_modules / 系统目录。 */
function scanPaths(token: number): ScanHit[] {
  const hits: ScanHit[] = [];
  const visited = new Set<string>();
  const started = Date.now();
  const roots = searchRoots();

  const inspect = (dir: string, sources: DiscoverySource[]): void => {
    let names: string[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true }).map((e) => e.name);
    } catch {
      return;
    }
    const has = (f: string): boolean => names.some((n) => n.toLowerCase() === f.toLowerCase());
    const hit: ScanHit | null = (() => {
      if (has('napcat.mjs') || has('wrapper.node')) {
        return {
          shellDir: dir,
          entryFile: path.join(dir, 'napcat.mjs'),
          nodePath: has('node.exe') ? path.join(dir, 'node.exe') : undefined,
          qqPath: has('QQ.exe') ? path.join(dir, 'QQ.exe') : undefined,
          webuiPort: readConfiguredPort({ id: '', name: '', launchType: 'shell-node', shellDir: dir, createdAt: 0 }),
          sources
        };
      }
      if (has('QQ.exe') && has('config')) {
        return {
          shellDir: dir,
          qqPath: path.join(dir, 'QQ.exe'),
          webuiPort: readConfiguredPort({ id: '', name: '', launchType: 'onekey', shellDir: dir, createdAt: 0 }),
          sources
        };
      }
      if (has('QQ.exe')) {
        return { qqPath: path.join(dir, 'QQ.exe'), shellDir: dir, sources };
      }
      return null;
    })();
    if (hit) hits.push(hit);
  };

  const walk = (dir: string, depth: number, sources: DiscoverySource[]): void => {
    if (token !== runToken || cancelled || visited.size >= MAX_DIRS || Date.now() - started > STEP_BUDGET_MS) return;
    const key = norm(dir);
    if (!key || visited.has(key) || depth > MAX_DEPTH) return;
    visited.add(key);
    inspect(dir, sources);
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const child of children) {
      if (token !== runToken || cancelled || visited.size >= MAX_DIRS) break;
      if (!child.isDirectory()) continue;
      const name = child.name;
      if (name.startsWith('.') || /^(node_modules|AppData|\$Recycle\.Bin|System32|WinSxS|Windows|ProgramData)$/i.test(name)) continue;
      walk(path.join(dir, name), depth + 1, sources);
    }
  };

  for (const root of roots) {
    if (token !== runToken || cancelled || Date.now() - started > STEP_BUDGET_MS) break;
    walk(root, 0, ['auto:path']);
  }
  return hits;
}

/** 配置层二次发现：对已找到的 shellDir 探测端口特征；无额外扫盘。 */
async function scanConfig(hits: ScanHit[], token: number): Promise<void> {
  for (const hit of hits) {
    if (token !== runToken || cancelled) return;
    if (hit.webuiPort && await webuiFeatureProbe(hit.webuiPort)) {
      hit.sources = mergeSources(hit.sources, ['auto:config']);
      continue;
    }
    const cfgPort = readConfiguredPort({
      id: '', name: '', launchType: 'shell-node', shellDir: hit.shellDir, createdAt: 0
    });
    if (cfgPort) {
      hit.webuiPort = cfgPort;
      hit.sources = mergeSources(hit.sources, ['auto:config']);
    }
  }
}

/** 进程层发现：只读查询 QQ / Node / 引导进程，反查目录，不结束任何进程。 */
async function scanProcesses(token: number): Promise<ScanHit[]> {
  if (process.platform !== 'win32') return [];
  try {
    const script = [
      "$ps = Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('QQ.exe','node.exe','NapCatWinBootMain.exe') };",
      "$ps | ForEach-Object { \"$($_.Name)|$($_.ExecutablePath)|$($_.CommandLine)\" }"
    ].join(' ');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: 3500, maxBuffer: 4 * 1024 * 1024 }
    );
    if (token !== runToken || cancelled) return [];
    const hits: ScanHit[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.trim().split('|');
      if (parts.length < 2) continue;
      const exe = parts[1];
      const cmd = parts[2] ?? '';
      if (!exe) continue;
      const dir = path.dirname(exe);
      const hasMjs = fs.existsSync(path.join(dir, 'napcat.mjs'));
      const source: DiscoverySource = 'auto:process';
      if (hasMjs) {
        hits.push({ shellDir: dir, qqPath: fs.existsSync(path.join(dir, 'QQ.exe')) ? path.join(dir, 'QQ.exe') : undefined,
          entryFile: path.join(dir, 'napcat.mjs'), nodePath: exe, sources: [source] });
      } else if (/QQ\.exe$/i.test(exe)) {
        hits.push({ shellDir: dir, qqPath: exe, sources: [source] });
      } else if (/node\.exe$/i.test(exe) && /napcat/i.test(cmd)) {
        const m = cmd.match(/(?:["']?)([A-Za-z]:[^\s"']*napcat\.mjs)(?:["']?)/i);
        if (m) hits.push({ shellDir: path.dirname(m[1]), entryFile: m[1], nodePath: exe, sources: [source] });
      }
    }
    return hits;
  } catch {
    logWarn('进程发现未完成（权限或查询超时），已保留已完成步骤的结果');
    return [];
  }
}

function inferLaunchType(hit: ScanHit): LaunchType {
  if (hit.entryFile || hit.shellDir) {
    const boot = hit.shellDir ? path.join(hit.shellDir, 'NapCatWinBootMain.exe') : '';
    if (boot && fs.existsSync(boot)) return 'onekey';
    if (hit.nodePath || (hit.shellDir && fs.existsSync(path.join(hit.shellDir, 'wrapper.node')))) return 'shell-node';
    if (hit.frameworkDir) return 'framework';
    return hit.qqPath ? 'onekey' : 'shell-node';
  }
  return 'shell-node';
}

function toCandidates(hits: ScanHit[]): DiscoveryCandidate[] {
  const merged = new Map<string, DiscoveryCandidate>();
  for (const hit of hits) {
    const launchType = inferLaunchType(hit);
    const base = {
      name: hit.shellDir ? path.basename(hit.shellDir) : (hit.qqPath ? path.basename(path.dirname(hit.qqPath)) : 'NapCat'),
      launchType,
      shellDir: hit.shellDir,
      qqPath: hit.qqPath,
      nodePath: hit.nodePath,
      entryFile: hit.entryFile,
      frameworkDir: hit.frameworkDir,
      webuiPort: hit.webuiPort,
      sources: hit.sources
    };
    const key = candidateKey(base);
    const existing = merged.get(key);
    if (existing) {
      existing.sources = mergeSources(existing.sources, hit.sources);
      if (!existing.webuiPort && hit.webuiPort) existing.webuiPort = hit.webuiPort;
    } else {
      merged.set(key, { candidateKey: key, ...base, conflict: false });
    }
  }
  const instances = getBundle().instances;
  const result = Array.from(merged.values());
  for (const c of result) {
    const matched = instances.find((i: Instance) => {
      const ik = norm(i.shellDir) || norm(i.qqPath);
      return ik !== '' && ik === (norm(c.shellDir) || norm(c.qqPath));
    });
    c.matchedInstanceId = matched?.id;
    const duplicate = result.filter((o) => (norm(o.shellDir) || norm(o.qqPath)) === (norm(c.shellDir) || norm(c.qqPath)));
    c.conflict = duplicate.length > 1 || instances.filter((i) => (norm(i.shellDir) || norm(i.qqPath)) === (norm(c.shellDir) || norm(c.qqPath))).length > 1;
  }
  return result.filter((c, idx, arr) => arr.findIndex((o) => o.candidateKey === c.candidateKey) === idx);
}

export async function startDiscovery(): Promise<DiscoveryState> {
  if (state === 'scanning') return state;
  const token = ++runToken;
  cancelled = false;
  candidates = [];
  publish('scanning', 0);
  logInfo('自动发现：开始扫描路径…');

  const pathHits = scanPaths(token);
  if (token !== runToken || cancelled) return state;
  publish('scanning', 1);
  logInfo(`自动发现：路径扫描完成，线索 ${pathHits.length} 项`);

  await scanConfig(pathHits, token);
  if (token !== runToken || cancelled) return state;
  publish('scanning', 2);
  logInfo('自动发现：配置探测完成');

  const processHits = await scanProcesses(token);
  if (token !== runToken || cancelled) return state;
  publish('scanning', TOTAL_STEPS);

  candidates = toCandidates([...pathHits, ...processHits]);
  if (candidates.length === 0) {
    publish('needsManual', TOTAL_STEPS);
    emitToast('未发现可识别的运行时，可手动添加', 'info');
  } else if (candidates.some((c) => c.conflict)) {
    publish('conflict', TOTAL_STEPS);
    emitToast('发现多个运行时线索，存在冲突，请查看候选', 'info');
  } else {
    publish('found', TOTAL_STEPS);
    emitToast(`发现 ${candidates.length} 个运行时候选`, 'success');
  }
  logInfo(`自动发现完成：${state}，候选 ${candidates.length} 个`);
  return state;
}

export function cancelDiscovery(): DiscoveryState {
  if (state !== 'scanning') return state;
  cancelled = true;
  publish('cancelled', progress);
  logInfo(`已停止发现（已完成 ${progress}/${TOTAL_STEPS}）`);
  return state;
}

export function resetDiscovery(): void {
  cancelled = false;
  candidates = [];
  publish('idle', 0);
}
