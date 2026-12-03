/**
 * P2-3 应用内更新（应用**自身**的更新，不是组件更新）。
 *
 * ## 部署形态与上游不同
 * ----------------------
 * 上游 NapCatQQ-Desktop 用 MSI 安装，更新 = 下载 MSI → `msiexec /passive` → UAC 提权 → 外部 helper 轮询版本 → 拉起。
 * 我们是**文件夹式分发**（`Q:\机器人\SnowCatQQ-Desktop-win-x64\resources\app.asar`），
 * 所以更新 = **替换 app.asar**，不需要 MSI、不需要管理员权限。
 *
 * ## 沿用上游的关键行为（这些是踩过坑才有的）
 * -------------------------------------------
 * 1. **服务端权威**：安装前以本地缓存的清单为准，不接受渲染层传来的 URL / 哈希。
 * 2. **URL 白名单**：只允许 https，且 host 必须在允许名单内 —— 防 IPC 被篡改后下载任意文件。
 * 3. **下载校验三件套**：大小下限 + sha256 全文件重算 + 不符即删缓存。
 * 4. **有 Bot 在跑就拒绝更新**：正在运行的 Bot 会因为换 asar 而行为不一致。
 * 5. **启动时消费一次提示**：上次更新到底成没成，下次启动告诉你（上游有，我们照做）。
 *
 * ## 我们比上游多做的一件事
 * -----------------------
 * **回滚**：替换前把旧 asar 备份成 `app.asar.bak-update-<ts>`，替换失败能退回去。
 * 上游没有回滚（这是它的缺陷，不该照抄）。
 *
 * ## Windows 文件占用
 * -----------------
 * 正在运行的 app.asar 被占用，改不动。所以流程是：
 *   下载 → 校验 → 备份旧 asar → 写 `app.asar.new` → 记 pending 状态 → `app.relaunch()` + `app.quit()`
 *   → **在 before-quit 里**才做 rename（此时文件已不被占用）。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { logInfo, logWarn } from './log-tail';
import { downloadCached } from './component-manager';

/** 应用更新事件总线（进度 / 完成 / 失败）。 */
export const appUpdateEvents = new EventEmitter();
appUpdateEvents.setMaxListeners(0);

/** 允许的下载 host（防 IPC 篡改）。 */
const ALLOWED_HOSTS = ['github.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com', 'api.github.com'];

/**
 * 默认更新源：项目自己的 GitHub Releases。
 *
 * 用户不需要填任何东西就能用「检查更新」—— 装好即用。
 * 想改的话在「设置 → 更新 → 应用自身更新」里填自己的仓库即可（覆盖默认值）。
 */
export const DEFAULT_UPDATE_SOURCE: UpdateSourceConfig = {
  repo: 'SupaBase-023/snowcatqq-desktop',
  assetPattern: 'win-x64'
};

export interface UpdateSourceConfig {
  /** GitHub 仓库 `owner/repo`（用官方 Releases） */
  repo?: string;
  /** 自定义清单 URL（JSON），优先级高于 repo */
  manifestUrl?: string;
  /** 资产名匹配（默认按 win-x64 + .asar/.zip 匹配） */
  assetPattern?: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  reason?: string;
  current?: string;
  latest?: string;
  notes?: string;
  publishedAt?: string;
  assetName?: string;
  url?: string;
  /** 备用下载地址（GitHub API 资产端点）。 */
  fallbackUrl?: string;
  size?: number;
  sha256?: string;
}

/** 下载进度。 */
export interface UpdateProgress {
  received: number;
  total: number;
  percent: number;
  /** MB/s */
  speed: number;
  /** 人类可读的进度描述（复用组件下载器的文案） */
  message?: string;
}

/** 启动时消费的一次性提示。 */
export interface UpdateStartupNotice {
  kind: 'updated' | 'failed' | 'incomplete';
  text: string;
}

/* ------------------------------ 配置 ------------------------------ */

let userDataDir = '';
let sourceFile = '';

export function initAppUpdate(dir: string): void {
  userDataDir = dir;
  sourceFile = path.join(dir, 'update-source.json');
  logInfo(`应用更新：配置文件 ${sourceFile}`);
}

export function readUpdateSource(): UpdateSourceConfig {
  try {
    if (!fs.existsSync(sourceFile)) return { ...DEFAULT_UPDATE_SOURCE };
    const raw = fs.readFileSync(sourceFile, 'utf8').replace(/^\uFEFF/, '');
    const j = JSON.parse(raw) as UpdateSourceConfig;
    const out: UpdateSourceConfig = { ...DEFAULT_UPDATE_SOURCE };
    if (typeof j.repo === 'string' && j.repo.trim()) out.repo = j.repo.trim();
    if (typeof j.manifestUrl === 'string' && j.manifestUrl.trim()) out.manifestUrl = j.manifestUrl.trim();
    if (typeof j.assetPattern === 'string' && j.assetPattern.trim()) out.assetPattern = j.assetPattern.trim();
    return out;
  } catch {
    return { ...DEFAULT_UPDATE_SOURCE };
  }
}

export function writeUpdateSource(cfg: UpdateSourceConfig): { ok: boolean; reason?: string } {
  try {
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(sourceFile, JSON.stringify(cfg, null, 2), 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/* ------------------------------ 版本比较 ------------------------------ */

/**
 * 比较两个版本号（`1.2.3` / `v1.2.3` / `1.2.3-beta.1`）。
 * 返回 >0 表示 a 新于 b。
 *
 * 自己写而不用 semver 依赖：只需要「数字段 + 预发布标记」这一档。
 * 预发布版本（带 `-beta` 之类）视为**低于**同号正式版。
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string } => {
    const s = String(v ?? '').trim().replace(/^v/i, '');
    const [core, pre = ''] = s.split('-');
    const nums = core.split('.').map((x) => {
      const n = Number.parseInt(x, 10);
      return Number.isFinite(n) ? n : 0;
    });
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa.nums[i] ?? 0;
    const y = pb.nums[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === '') return 1;   // 正式版 > 预发布版
  if (pb.pre === '') return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

/* ------------------------------ 清单解析 ------------------------------ */

/** 自定义清单的形态（宽松：字段名都给别名）。 */
interface RawManifest {
  version?: string;
  tag_name?: string;
  notes?: string;
  body?: string;
  published_at?: string;
  url?: string;
  download_url?: string;
  sha256?: string;
  digest?: string;
  size?: number;
  assetName?: string;
  assets?: Array<{ id?: number; name?: string; browser_download_url?: string; url?: string; size?: number; digest?: string }>;
}

/** 从 sha256:xxx 或纯 hex 里取出 64 位 hex。 */
export function extractSha256(raw: string | undefined): string | undefined {
  const s = String(raw ?? '').trim();
  if (!s) return undefined;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(s) ?? /^([0-9a-f]{64})$/i.exec(s);
  return m ? m[1].toLowerCase() : undefined;
}

/**
 * 从 GitHub Release / 自定义清单里解析出可用的更新信息。
 *
 * @param repoHint `owner/rerepo`，用于构造 GitHub API 资产端点作为备用下载地址。
 */
export function parseManifest(raw: RawManifest, current: string, repoHint?: string): UpdateCheckResult {
  const latest = String(raw.version ?? raw.tag_name ?? '').trim();
  if (!latest) return { ok: false, reason: '更新清单里没有版本号', current };
  if (compareVersions(latest, current) <= 0) {
    return { ok: true, current, latest, notes: raw.notes ?? raw.body ?? '' };
  }
  // 找资产：必须匹配**本平台**（Windows）。名字里有 x64 不够 —— linux 包也带 x64。
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const pattern = readUpdateSource().assetPattern?.toLowerCase() ?? '';
  const isWindowsAsset = (name: string): boolean => {
    const n = name.toLowerCase();
    if (/linux|darwin|macos|mac-|arm/.test(n)) return false;
    return n.includes('win');
  };
  let hit: { name?: string; url?: string; size?: number; digest?: string; id?: number } | null = null;
  for (const a of assets) {
    const name = String(a?.name ?? '').toLowerCase();
    if (!name.endsWith('.asar') && !name.endsWith('.zip')) continue;
    if (pattern ? !name.includes(pattern.toLowerCase()) : !isWindowsAsset(name)) continue;
    hit = {
      name: a.name,
      url: a.browser_download_url ?? a.url,
      size: a.size,
      digest: a.digest,
      id: typeof a.id === 'number' ? a.id : undefined
    };
    break;
  }
  // 直链来源优先级：资产的 browser_download_url → 清单的 download_url → 清单的 url。
  // 注意：GitHub release 顶层的 `url` 是 **API 端点**（不是下载地址），不能优先用它。
  const directUrl = hit?.url ?? raw.download_url ?? raw.url;
  if (!directUrl) {
    return { ok: false, reason: '更新清单里没有匹配当前平台的安装包（.asar / .zip）', current, latest };
  }
  // 备用/首选地址：GitHub API 资产端点。
  // 为什么要它：`github.com/releases/download/...` 在部分网络环境不可达（web 域被拦），
  // 而 `api.github.com` 通常可达。API 端点同样返回同一份文件（会 302 到 CDN）。
  // API 端点需要 `Accept: application/octet-stream`（下载器已按此特判）。
  const apiUrl = repoHint && hit?.id
    ? `https://api.github.com/repos/${repoHint}/releases/assets/${hit.id}`
    : undefined;
  const primary = apiUrl ?? directUrl;
  const secondary = apiUrl ? directUrl : undefined;
  return {
    ok: true,
    current,
    latest,
    notes: raw.notes ?? raw.body ?? '',
    publishedAt: raw.published_at,
    assetName: raw.assetName ?? hit?.name,
    url: primary,
    ...(secondary ? { fallbackUrl: secondary } : {}),
    size: raw.size ?? hit?.size,
    sha256: extractSha256(raw.sha256 ?? raw.digest ?? hit?.digest)
  };
}

/** URL 白名单校验：只允许 https，且 host 在允许名单内。 */
export function isTrustedUrl(u: string): boolean {
  try {
    const parsed = new URL(String(u ?? ''));
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_HOSTS.includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/* ------------------------------ 检查更新 ------------------------------ */

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'SnowCatQQ-Desktop', Accept: 'application/vnd.github+json' }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

/** 当前应用版本。Electron 之外（如审计脚本）取不到时回落到 0.0.0。 */
export function currentVersion(): string {
  try {
    const v = (app as { getVersion?: () => string } | undefined)?.getVersion?.();
    return typeof v === 'string' && v ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * 本机是不是「安装包安装」的实例（R3 · G-9）。
 *
 * MSI 安装时写 `HKLM\Software\SnowCatQQ Desktop\InstalledByMsi = 1`。
 *
 * ## 为什么安装包实例要禁用应用内自更新
 * 应用内自更新 = **替换安装目录下的 app.asar**。而安装目录在 Program Files 下，
 * 由 Windows Installer 托管：
 * 1. 应用改了 MSI 装过的文件 → **Windows Installer 的文件校验失配**
 *    → 后续「修复」会把文件还原成 MSI 记录的版本；「卸载」可能报「文件被占用/已损坏」。
 * 2. 应用写 Program Files 需要管理员权限 → 更新直接失败。
 *
 * 所以：**绿色版**（无标记）走应用内自更新，**安装包版**（有标记）走 MSI 升级
 * （MajorUpgrade：固定 UpgradeCode + 每版不同 ProductCode → 自动卸载旧版再装新版）。
 *
 * 详见 `docs/G9-MSI安装包方案.md` 第五节。
 */
export function isInstalledByMsi(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    const out = execFileSync('reg.exe', ['query', 'HKLM\\Software\\SnowCatQQ Desktop', '/v', 'InstalledByMsi'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true
    });
    return /\bInstalledByMsi\b/.test(out) && /\b0x1\b|\b1\b/.test(out);
  } catch {
    // 键不存在（绿色版）→ 不是安装包实例
    return false;
  }
}

/** 安装包实例下，自更新的禁用提示。 */
export const MSI_UPDATE_HINT =
  '本机是通过安装包安装的，请下载新的安装包升级（应用内自更新会破坏 Windows Installer 的文件校验）。';

export async function checkAppUpdate(): Promise<UpdateCheckResult> {
  const current = currentVersion();
  // R3 · G-9：安装包实例不走应用内自更新
  if (isInstalledByMsi()) {
    return { ok: false, reason: MSI_UPDATE_HINT, current };
  }
  const src = readUpdateSource();
  try {
    if (src.manifestUrl) {
      if (!isTrustedUrl(src.manifestUrl)) {
        return { ok: false, reason: '更新清单地址不受信任（必须是 https 且在允许名单内）', current };
      }
      const raw = await fetchJson(src.manifestUrl);
      return parseManifest(raw as RawManifest, current);
    }
    if (src.repo) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(src.repo)) {
        return { ok: false, reason: '仓库写法应为 owner/repo', current };
      }
      const url = `https://api.github.com/repos/${src.repo}/releases/latest`;
      const raw = await fetchJson(url);
      return parseManifest(raw as RawManifest, current, src.repo);
    }
    return { ok: false, reason: '还没配置更新源：去「设置 → 更新」填一个 GitHub 仓库（owner/repo）或清单地址', current };
  } catch (e) {
    return { ok: false, reason: `检查更新失败：${(e as Error).message}`, current };
  }
}

/* ------------------------------ 下载 ------------------------------ */

let downloadedFile = '';

/** 下载更新包（断点续传 + 缓存复用）。 */
export async function downloadAppUpdate(
  url: string, sha256?: string, fallbackUrl?: string
): Promise<{ ok: boolean; reason?: string; file?: string; bytes?: number }> {
  // R3 · G-9：安装包实例不走应用内自更新（会破坏 Windows Installer 的文件校验）
  if (isInstalledByMsi()) return { ok: false, reason: MSI_UPDATE_HINT };
  // 候选地址：主地址优先，备用地址兜底（github.com 不可达时用 API 端点）
  const candidates = [url, fallbackUrl].filter(Boolean) as string[];
  const trusted = candidates.filter((u) => isTrustedUrl(u));
  if (trusted.length === 0) {
    return { ok: false, reason: '下载地址不受信任（必须是 https 且在允许名单内）' };
  }
  const dir = path.join(userDataDir, 'updates');
  fs.mkdirSync(dir, { recursive: true });

  let lastReason = '';
  for (const candidate of trusted) {
    const name = path.basename(new URL(candidate).pathname) || 'update.asar';
    const dest = path.join(dir, name);
    try {
      // downloadCached：断点续传 + 复用下载缓存，返回文件 sha256
      const sha = await downloadCached(candidate, dest, (percent, message) => {
        const st = statSafe(dest);
        appUpdateEvents.emit('progress', {
          received: st.size,
          total: st.size,
          percent: Math.min(99, Math.max(0, Math.round(percent))),
          speed: 0,
          message
        } satisfies UpdateProgress);
      });
      const bytes = statSafe(dest).size;
      if (bytes > 0 && bytes < 1024) {
        // 太小的文件不可能是安装包 —— 删掉，别装出半个应用
        try { fs.unlinkSync(dest); } catch { /* ignore */ }
        lastReason = '下载的文件过小，可能不完整';
        continue;
      }
      if (sha256 && sha && sha.toLowerCase() !== sha256.toLowerCase()) {
        try { fs.unlinkSync(dest); } catch { /* ignore */ }
        lastReason = `校验失败：期望 sha256 ${sha256.slice(0, 12)}…，实际 ${sha.slice(0, 12)}…`;
        continue;
      }
      downloadedFile = dest;
      appUpdateEvents.emit('progress', {
        received: bytes, total: bytes, percent: 100, speed: 0, message: '下载完成'
      } satisfies UpdateProgress);
      return { ok: true, file: dest, bytes };
    } catch (e) {
      lastReason = `下载失败：${(e as Error).message}`;
    }
  }
  return { ok: false, reason: lastReason || '下载失败' };
}

/** 取文件大小（不存在则 0）。 */
function statSafe(p: string): { size: number } {
  try {
    return { size: fs.statSync(p).size };
  } catch {
    return { size: 0 };
  }
}

/** 全文件流式 sha256。 */
export async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve());
    s.on('error', reject);
  });
  return h.digest('hex');
}

/* ------------------------------ 安装 ------------------------------ */

/** 当前 app.asar 的路径。 */
export function currentAsarPath(): string {
  // app.getAppPath() 在打包后是 .../resources/app
  const p = app.getAppPath();
  const dir = path.dirname(p);
  const guess = path.join(dir, 'app.asar');
  return fs.existsSync(guess) ? guess : '';
}

interface PendingInstall {
  from: string;
  to: string;
  staged: string;
  sha256?: string;
  time: number;
}

let pending: PendingInstall | null = null;

export function pendingInstall(): PendingInstall | null {
  return pending;
}

/**
 * 交换的核心（可脱离真实安装目录测试）：
 *   1. 备份旧文件 → `<target>.bak-update-<时间戳>`
 *   2. 新文件落成 `<target>.new`（同目录，保证 rename 是同分区原子操作）
 *   3. 返回 staged 路径，由调用方在**文件不被占用**时执行 rename
 */
export async function performSwap(
  target: string, newFile: string, sha256?: string
): Promise<{ ok: boolean; reason?: string; backup?: string; staged?: string }> {
  try {
    if (!fs.existsSync(target)) return { ok: false, reason: '目标文件不存在' };
    if (!fs.existsSync(newFile)) return { ok: false, reason: '更新包不存在' };
    if (sha256) {
      const actual = await sha256File(newFile);
      if (actual.toLowerCase() !== sha256.toLowerCase()) {
        return { ok: false, reason: `校验失败：期望 ${sha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…` };
      }
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = `${target}.bak-update-${stamp}`;
    fs.copyFileSync(target, backup);
    const staged = `${target}.new`;
    fs.copyFileSync(newFile, staged);
    return { ok: true, backup, staged };
  } catch (e) {
    return { ok: false, reason: `替换准备失败：${(e as Error).message}` };
  }
}

/** 完成替换（同分区 rename）。失败时旧文件与备份都还在，不会把应用弄坏。 */
export function completeSwap(staged: string, target: string): { ok: boolean; reason?: string } {
  try {
    if (!fs.existsSync(staged)) return { ok: false, reason: '暂存文件不见了' };
    fs.renameSync(staged, target);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/**
 * 安装：备份旧 asar → 写新文件 → 记 pending → 退出前完成替换 → 重启。
 * 真正的 rename 放在 `applyPendingInstall()`，由 before-quit 调用（此时文件不被占用）。
 */
export async function installAppUpdate(
  file: string, sha256?: string
): Promise<{ ok: boolean; reason?: string; backup?: string }> {
  // R3 · G-9：安装包实例不走应用内自更新
  if (isInstalledByMsi()) return { ok: false, reason: MSI_UPDATE_HINT };
  if (!file || !fs.existsSync(file)) return { ok: false, reason: '更新包不存在' };
  if (!file.startsWith(path.join(userDataDir, 'updates'))) {
    return { ok: false, reason: '更新包不在受控目录内，拒绝安装' };
  }
  const asar = currentAsarPath();
  if (!asar) return { ok: false, reason: '找不到当前 app.asar（可能不是打包运行）' };

  // 有 Bot 在跑就拒绝：换 asar 会让运行中的实例行为不一致
  const running = botRunningGuard();
  if (running) return { ok: false, reason: `有 Bot 正在运行（${running}），请先停止后再更新` };

  const swap = await performSwap(asar, file, sha256);
  if (!swap.ok || !swap.staged) return { ok: false, reason: swap.reason ?? '替换准备失败' };
  pending = { from: asar, to: asar, staged: swap.staged, sha256, time: Date.now() };
  logInfo(`应用更新：已备份 ${path.basename(swap.backup ?? '')}，将在退出时替换 app.asar`);
  return { ok: true, backup: swap.backup };
}

/**
 * 退出前完成替换（app.asar 被占用时写不进去）。
 * 失败就把备份留着，用户可手动恢复。
 */
export function applyPendingInstall(): void {
  if (!pending) return;
  const p = pending;
  pending = null;
  const r = completeSwap(p.staged, p.to);
  if (!r.ok) {
    logWarn(`应用更新：替换失败（旧版本仍在运行，备份未删除）：${r.reason ?? '未知原因'}`);
    writeResume({ kind: 'failed', time: Date.now() });
    return;
  }
  writeResume({ kind: 'updated', time: Date.now() });
  logInfo('应用更新：app.asar 已替换');
}

/* ------------------------------ 启动提示 ------------------------------ */

function resumeFile(): string {
  return path.join(userDataDir, 'update-resume.json');
}

/** 记录一次更新结果（下次启动消费一次）。 */
export function writeResume(r: { kind: 'updated' | 'failed' | 'incomplete'; from?: string; to?: string; time: number }): void {
  try {
    fs.writeFileSync(resumeFile(), JSON.stringify(r, null, 2), 'utf8');
  } catch { /* ignore */ }
}

/** 消费启动提示（只给一次）。 */
export function consumeStartupNotice(): UpdateStartupNotice | null {
  const f = resumeFile();
  try {
    if (!fs.existsSync(f)) return null;
    const raw = fs.readFileSync(f, 'utf8');
    fs.unlinkSync(f);
    const j = JSON.parse(raw) as { kind?: string; from?: string; to?: string };
    const kind = j.kind === 'updated' ? 'updated' : j.kind === 'failed' ? 'failed' : 'incomplete';
    const text = kind === 'updated'
      ? `更新完成${j.to ? `：已升级到 ${j.to}` : ''}`
      : kind === 'failed' ? '上次更新失败，应用仍在使用旧版本'
      : '上次更新可能未完成，应用仍在使用旧版本';
    return { kind, text };
  } catch {
    return null;
  }
}

/* ------------------------------ 守卫 ------------------------------ */

/** 注入：返回正在运行的 Bot 描述（没有则空串）。 */
let botRunningGuard: () => string = () => '';
export function setBotRunningGuard(fn: () => string): void {
  botRunningGuard = fn;
}

/** 最近一次下载的文件路径（供渲染层发起安装）。 */
export function lastDownloadPath(): string {
  return downloadedFile;
}

/** 重启应用（替换会在 before-quit 里完成）。 */
export function relaunchApp(): void {
  app.relaunch();
  app.quit();
}
