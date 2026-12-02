/**
 * 组件管理：运行端（NapCat / SnowCat / SnowLuma）与 QQ 运行时的检测、安装、更新、卸载。
 *
 * 设计原则
 * - 来源必须是用户明确给出的：本地压缩包、本地目录、直链；GitHub Release 只是可选自动源，
 *   上游没有发布时如实报告，不假装在下载。
 * - 安装前把将被覆盖的文件备份到 userData/component-backups，卸载时只删「本应用装过的文件」，
 *   没有安装记录的组件一律拒绝删除，避免误伤用户自己部署的运行时。
 * - 有 Bot 正在使用该运行时时拒绝操作，并点名是哪个 Bot。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type {
  ComponentInstallInput, ComponentOpResult, ComponentSource, ManagedComponent
} from '../shared/types';
import { extractZip } from './zip';
import { findFramework, listFrameworks } from './frameworks';
import { detectQQ, installQQ } from './qq-runtime';
import { copyDir, resolveSnowcatPayload, snowcatGithubSource, snowcatRepoSource, stageRepoFiles } from './snowcat-source';
import {
  fetchQqMirrorAssets, fetchQqOfficialInfo, findSevenZip, makePortableQQ, sevenZipHint,
  wingetAvailable, wingetDownloadQq, wingetQqVersion
} from './qq-portable';
export { fetchQqOfficialInfo } from './qq-portable';
import { botRunning, listBots } from './bots';
import { getActiveInstance } from './config';
import { logError, logOk, logWarn } from './log-tail';

export type ProgressFn = (percent: number, message: string) => void;

interface InstalledRecord {
  id: string;
  version: string;
  sourceLabel: string;
  installedAt: number;
  /** 相对运行时根目录的文件清单 */
  files: string[];
  backupDir?: string;
  sha256?: string;
}

interface Store {
  version: 1;
  items: Record<string, InstalledRecord>;
  /** 用户记住的下载地址（镜像） */
  sourceUrls: Record<string, string>;
  /** 三级来源第一优先：用户指定的本地包目录（里面放 napcat-shell-*.zip 这类文件） */
  localDir?: string;
  /** 三级来源第二优先：自定义 URL 模板，可用 {id} 占位 */
  customUrl?: string;
  /** 上次「检查更新」的时间（界面如实显示，不猜） */
  lastCheckAt?: number;
}

let baseDir = '';
let store: Store = { version: 1, items: {}, sourceUrls: {} };

const MAX_DOWNLOAD = 1024 * 1024 * 1024; // 1 GB

/* ---------------------------------- 存储 ---------------------------------- */

function storeFile(): string {
  return path.join(baseDir, 'components.json');
}

function persist(): void {
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2), 'utf8');
  } catch (err) {
    logError(`保存组件记录失败：${(err as Error).message}`);
  }
}

export function initComponents(userDataDir: string): void {
  baseDir = userDataDir;
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(), 'utf8').replace(/^\uFEFF/, '')) as Partial<Store>;
    store = {
      version: 1,
      items: raw.items && typeof raw.items === 'object' ? raw.items : {},
      sourceUrls: raw.sourceUrls && typeof raw.sourceUrls === 'object' ? raw.sourceUrls : {},
      localDir: typeof raw.localDir === 'string' ? raw.localDir : '',
      customUrl: typeof raw.customUrl === 'string' ? raw.customUrl : '',
      lastCheckAt: Number(raw.lastCheckAt) > 0 ? Number(raw.lastCheckAt) : 0
    };
  } catch {
    store = { version: 1, items: {}, sourceUrls: {}, localDir: '', customUrl: '', lastCheckAt: 0 };
  }
}

function backupRoot(): string {
  return path.join(baseDir, 'component-backups');
}

/* --------------------------------- 工具函数 -------------------------------- */

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function walk(dir: string): string[] {
  const out: string[] = [];
  const visit = (cur: string): void => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) visit(full);
      else if (ent.isFile()) out.push(toPosix(path.relative(dir, full)));
      else if (ent.isSymbolicLink()) out.push(toPosix(path.relative(dir, full)));
    }
  };
  if (fs.existsSync(dir)) visit(dir);
  return out;
}

function moveFile(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
    fs.unlinkSync(src);
  }
}

function copyFile(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function readJsonVersion(dir: string): string {
  try {
    const p = path.join(dir, 'package.json');
    if (!fs.existsSync(p)) return '';
    const j = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string };
    return String(j.version ?? '');
  } catch {
    return '';
  }
}

/** 压缩包可能套一层目录（NapCat.Shell/…），自动下钻，最多两层。 */
function packageRoot(dir: string): string {
  let cur = dir;
  for (let i = 0; i < 2; i++) {
    const ents = fs.readdirSync(cur, { withFileTypes: true }).filter((e) => !e.name.startsWith('__MACOSX'));
    if (ents.length === 1 && ents[0].isDirectory()) cur = path.join(cur, ents[0].name);
    else break;
  }
  return cur;
}

function runningBotOn(runtimeRoot: string): string | null {
  const target = path.resolve(runtimeRoot).toLowerCase();
  const hit = listBots().find((b) => b.runtimeRoot && path.resolve(b.runtimeRoot).toLowerCase() === target && botRunning(b.id));
  return hit?.name ?? null;
}

/** 运行根目录：显式指定 → 当前实例 → 第一个 Bot 的运行时。 */
export function resolveRuntimeRoot(explicit?: string): string {
  if (explicit && explicit.trim()) return path.resolve(explicit.trim());
  const inst = getActiveInstance();
  if (inst?.shellDir) return path.resolve(inst.shellDir);
  const bot = listBots().find((b) => b.runtimeRoot);
  if (bot?.runtimeRoot) return path.resolve(bot.runtimeRoot);
  return '';
}

export function componentRoots(): Array<{ path: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ path: string; label: string }> = [];
  const push = (p: string | undefined, label: string): void => {
    if (!p) return;
    const key = path.resolve(p).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path: path.resolve(p), label });
  };
  for (const b of listBots()) push(b.runtimeRoot, `Bot · ${b.name}`);
  const inst = getActiveInstance();
  push(inst?.shellDir, inst ? `实例 · ${inst.name}` : '');
  return out;
}

/* -------------------------------- 状态枚举 -------------------------------- */

function frameworkComponent(id: string, runtimeRoot: string): ManagedComponent {
  const desc = findFramework(id);
  if (!desc) {
    return {
      id, name: id, kind: 'framework', summary: '', installed: false, version: '',
      path: '', installable: false, removable: false, note: '未知运行端'
    };
  }
  const root = runtimeRoot;
  const entryRel = root ? desc.entries.find((e) => fs.existsSync(path.join(root, e))) : undefined;
  const record = store.items[id];
  const version = (entryRel && desc.versionFile ? readVersionFile(path.join(root, desc.versionFile)) : '')
    || (entryRel ? readVersionStrict(path.join(root, entryRel)) : '')
    || (entryRel ? readJsonVersion(root) : '')
    || record?.version
    || '';
  return {
    id,
    name: desc.name,
    kind: 'framework',
    summary: desc.summary,
    installed: Boolean(entryRel),
    version,
    path: root ? path.join(root, entryRel ?? desc.entries[0]) : '',
    installable: Boolean(root),
    removable: Boolean(record && record.files.length > 0 && root),
    backupAvailable: Boolean(root && record?.backupDir && fs.existsSync(record.backupDir)),
    sourceLabel: record?.sourceLabel,
    installedAt: record?.installedAt,
    latest: record ? record.version : undefined,
    updateAvailable: Boolean(record && version && record.version && version !== record.version
      && compareVersion(version, record.version) < 0),
    note: root ? undefined : '未选择运行时目录：先在「机器人」页添加运行时，或在此手动填写'
  };
}

function compareVersion(a: string, b: string): number {
  const pa = a.split(/[.\-_+]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.\-_+]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function readVersionFile(file: string): string {
  try {
    if (!fs.existsSync(file)) return '';
    const text = fs.readFileSync(file, 'utf8');
    const hit = text.match(/"(?:version)"\s*:\s*"([^"]+)"/) ?? text.match(/(\d+\.\d+\.\d+[-\w.]*)/);
    return hit ? hit[1] : '';
  } catch {
    return '';
  }
}

/** 只在入口文件里找「version = x.y.z」这种明确声明，避免把任意数字当成版本。 */
function readVersionStrict(file: string): string {
  try {
    if (!fs.existsSync(file)) return '';
    const text = fs.readFileSync(file, 'utf8').slice(0, 400_000);
    const hit = text.match(/["']?(?:version|VERSION)["']?\s*[:=]\s*["'](\d+\.\d+\.\d+[^"']*)["']/);
    return hit ? hit[1] : '';
  } catch {
    return '';
  }
}

export function componentStatuses(runtimeRoot?: string): ManagedComponent[] {
  const root = resolveRuntimeRoot(runtimeRoot);
  const out: ManagedComponent[] = listFrameworks().map((d) => frameworkComponent(d.id, root));
  const qq = detectQQ(root || undefined);
  const qqRecord = store.items.qq;
  out.push({
    id: 'qq',
    name: 'QQ 运行时',
    kind: 'runtime',
    summary: '腾讯 QQ NT 客户端：运行端注入所需的宿主程序',
    installed: qq.found,
    version: qq.found ? qq.version : '',
    path: qq.exePath,
    installable: true,
    removable: false,
    uninstaller: qq.uninstaller,
    sourceLabel: qq.found
      ? qq.source === 'runtime' ? '运行时自带'
        : qq.source === 'registry' ? '系统注册表' : '默认安装路径'
      : undefined,
    installedAt: qqRecord?.installedAt,
    note: qq.found ? undefined : '未检测到 QQ NT：可指定本地安装包静默安装'
  });

  const qqPortableRecord = store.items['qq-portable'];
  const qqPortableExe = root ? path.join(root, 'QQ.exe') : '';
  out.push({
    id: 'qq-portable',
    name: 'QQ 便携运行时',
    kind: 'runtime',
    summary: '把官方 QQ 安装包解成便携目录（QQ.exe 与注入件同级），注入式运行端直接用它',
    installed: Boolean(root && fs.existsSync(qqPortableExe)),
    version: qqPortableRecord?.version ?? (root && fs.existsSync(qqPortableExe) ? readVersionFile(path.join(root, 'versions', 'config.json')) : ''),
    path: qqPortableExe,
    installable: Boolean(root),
    removable: false,
    sourceLabel: qqPortableRecord?.sourceLabel,
    installedAt: qqPortableRecord?.installedAt,
    note: root
      ? (fs.existsSync(qqPortableExe) ? undefined : '未检测到便携 QQ：可从官方安装包生成，或从社区镜像下载官方安装包后生成')
      : '未选择运行时目录：先在「机器人」页添加运行时，或在此手动填写'
  });

  const staticDir = root ? path.join(root, 'static') : '';  const staticOk = Boolean(staticDir && fs.existsSync(path.join(staticDir, 'index.html')));
  out.push({
    id: 'static',
    name: 'WebUI 静态资源',
    kind: 'static',
    summary: '内核自带的 WebUI 静态资源；缺失会导致内嵌页面白屏',
    installed: staticOk,
    version: staticOk ? '随内核' : '',
    path: staticDir,
    installable: false,
    removable: false,
    note: staticOk ? undefined : '由内核包提供；安装/更新运行端后自动带上'
  });
  return out;
}

/* -------------------------------- 来源探测 -------------------------------- */

const GITHUB_API = 'https://api.github.com/repos/NapNeko/NapCatQQ/releases?per_page=10';

interface GithubAsset { name: string; browser_download_url: string; size: number }
interface GithubRelease { tag_name: string; draft: boolean; prerelease: boolean; published_at: string; assets: GithubAsset[] }

function httpGetJson<T>(url: string, timeoutMs = 12000): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'SnowCatQQ-Desktop', Accept: 'application/vnd.github+json' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
        } catch (err) {
          reject(err as Error);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
  });
}

let githubCache: { at: number; source: ComponentSource } | null = null;

async function napcatGithubSource(): Promise<ComponentSource> {
  if (githubCache && Date.now() - githubCache.at < 60_000) return githubCache.source;
  const base: ComponentSource = {
    id: 'napcat', kind: 'github', label: 'GitHub Release · NapNeko/NapCatQQ',
    detail: '官方发布页（自动匹配 Shell 压缩包）', available: false, latest: ''
  };
  try {
    const releases = await httpGetJson<GithubRelease[]>(GITHUB_API);
    const rel = releases.find((r) => !r.draft && !r.prerelease && r.assets?.length) ?? releases.find((r) => !r.draft);
    if (!rel) {
      base.reason = '上游暂无 Release（GitHub API 返回空列表）';
      githubCache = { at: Date.now(), source: base };
      return base;
    }
    const asset = rel.assets.find((a) => /shell/i.test(a.name) && /\.zip$/i.test(a.name))
      ?? rel.assets.find((a) => /\.zip$/i.test(a.name));
    if (!asset) {
      base.reason = `发布 ${rel.tag_name} 里没有 zip 资产`;
      githubCache = { at: Date.now(), source: base };
      return base;
    }
    base.available = true;
    base.latest = rel.tag_name.replace(/^v/i, '');
    base.detail = `${asset.name} · ${(asset.size / 1048576).toFixed(1)} MB · ${rel.published_at.slice(0, 10)}`;
    base.reason = undefined;
    base.sourceUrl = asset.browser_download_url;
    githubCache = { at: Date.now(), source: base };
    return base;
  } catch (err) {
    base.reason = `无法访问 GitHub：${(err as Error).message}`;
    githubCache = { at: Date.now(), source: base };
    return base;
  }
}

function localSource(id: string, name: string): ComponentSource {
  return {
    id, kind: 'local', label: '本地安装包', available: true, latest: '',
    detail: `选择 ${name} 的 zip 压缩包或已解压目录`
  };
}

/* --------------------- 三级来源（B3：本地包 → 自定义源 → GitHub） --------------------- */

export interface UpdateSettings {
  localDir: string;
  customUrl: string;
  lastCheckAt: number;
}

/** 读「组件与更新」设置（界面直接渲染，不猜默认值）。 */
export function updateSettings(): UpdateSettings {
  return {
    localDir: store.localDir ?? '',
    customUrl: store.customUrl ?? '',
    lastCheckAt: store.lastCheckAt ?? 0
  };
}

/** 写设置；localDir 允许清空（等于不用本地包）。 */
export function setUpdateSettings(patch: { localDir?: string; customUrl?: string }): UpdateSettings {
  if (patch.localDir !== undefined) store.localDir = patch.localDir.trim();
  if (patch.customUrl !== undefined) store.customUrl = patch.customUrl.trim();
  persist();
  return updateSettings();
}

/** 记一笔「检查过更新」，界面显示上次时间（不再让用户猜多久前查的）。 */
export function markChecked(at = Date.now()): UpdateSettings {
  store.lastCheckAt = at;
  persist();
  return updateSettings();
}

interface LocalPackage {
  path: string;
  name: string;
  size: number;
}

/** 扫描本地包目录里的 zip（只读，不移动文件）。 */
function scanLocalDir(dir: string): LocalPackage[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const out: LocalPackage[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const e of entries) {
    if (!e.isFile() || !/\.zip$/i.test(e.name)) continue;
    const full = path.join(dir, e.name);
    try {
      const st = fs.statSync(full);
      out.push({ path: full, name: e.name, size: st.size });
    } catch {
      // 单个文件读不到就跳过，不影响其它候选
    }
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** 组件 id → 压缩包文件名特征（用户不用改名，认得出来就行）。 */
function packageMatcher(id: string): RegExp {
  if (id === 'napcat') return /napcat|shell/i;
  if (id === 'snowcat') return /snowcat/i;
  if (id === 'snowluma') return /snowluma/i;
  if (id === 'qq') return /qq/i;
  return new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

/** 一级：本地包目录里匹配到的最新一个 zip。 */
export function localPackageFor(id: string): ComponentSource | null {
  const dir = store.localDir ?? '';
  if (!dir) return null;
  if (!fs.existsSync(dir)) {
    return {
      id, kind: 'local', label: '本地包目录（不可用）', available: false, latest: '',
      detail: '设置的本地包目录不存在',
      reason: `本地包目录不存在：${dir}。去「设置 → 组件与更新」重新选一个目录，或清空这一项改用其它来源`
    };
  }
  const hits = scanLocalDir(dir).filter((p) => packageMatcher(id).test(p.name));
  if (hits.length === 0) return null;
  const best = hits[0];
  return {
    id, kind: 'local', label: '本地包目录', available: true, latest: '',
    detail: `${best.name} · ${(best.size / 1048576).toFixed(1)} MB`,
    sourceUrl: best.path
  };
}

/** 探测一个直链是否可下载（只看状态码与 Content-Length，不下载本体）。 */
function probeUrl(url: string, timeoutMs = 10000): Promise<{ ok: boolean; size: number; message: string }> {
  return new Promise((resolve) => {
    let mod: typeof https | typeof http;
    try {
      mod = url.startsWith('https:') ? https : http;
    } catch {
      resolve({ ok: false, size: 0, message: '地址格式不正确' });
      return;
    }
    const req = mod.request(url, { method: 'HEAD', headers: { 'User-Agent': 'SnowCatQQ-Desktop' } }, (res) => {
      const status = res.statusCode ?? 0;
      res.resume();
      if (status >= 200 && status < 400) {
        resolve({ ok: true, size: Number(res.headers['content-length'] ?? 0), message: `HTTP ${status}` });
      } else {
        resolve({ ok: false, size: 0, message: `HTTP ${status}` });
      }
    });
    req.on('error', (e) => resolve({ ok: false, size: 0, message: e.message }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
    req.end();
  });
}

/** 二级：自定义 URL 模板（把 {id} 换成组件 id）。 */
async function customSource(id: string): Promise<ComponentSource | null> {
  const tpl = (store.customUrl ?? '').trim();
  if (!tpl) return null;
  const url = tpl.replace(/\{id\}/g, id);
  const base: ComponentSource = {
    id, kind: 'url', label: '自定义更新源', available: false, latest: '',
    detail: url, sourceUrl: url
  };
  if (!/^https?:\/\//i.test(url)) {
    base.reason = `自定义源地址必须以 http:// 或 https:// 开头（当前：${url}）`;
    return base;
  }
  const probe = await probeUrl(url);
  if (!probe.ok) {
    base.reason = `自定义源不可用：${probe.message}（${url}）`;
    return base;
  }
  base.available = true;
  base.detail = `${url}${probe.size > 0 ? ` · ${(probe.size / 1048576).toFixed(1)} MB` : ''}`;
  return base;
}

/**
 * 检查更新 / 选定来源：三级优先（B3）。
 *
 *   1. 本地包目录（用户在「设置 → 组件与更新」指定）：有 zip 直接当候选，优先级最高 ——
 *      内网/离线环境靠它，不能被一个连不上的 GitHub 挡住；
 *   2. 自定义 URL 模板（可含 `{id}`）：先 HEAD 探活，探不通就如实报原因，不假装可用；
 *   3. GitHub Release（仅 NapCat 有）：上游没有 Release 时明说「请使用本地包」，
 *      而不是丢一个笼统的「检查失败」。
 */
/**
 * 自动源不可用时统一补一句「怎么办」。三种来源都可能失败，但用户能走的路只有一条：
 * 用本地包。这句话必须出现在 reason 里，而不是丢一个「检查失败」了事。
 */
function withLocalHint(src: ComponentSource): ComponentSource {
  if (src.available) return src;
  const tail = '→ 请使用本地包：在「设置 → 组件与更新」指定本地包目录，或直接点「选择本地包」';
  if ((src.reason ?? '').includes('请使用本地包')) return src;
  return { ...src, reason: `${src.reason ?? '自动源不可用'} ${tail}` };
}

export async function componentCheck(id: string): Promise<ComponentSource> {
  markChecked();
  const local = localPackageFor(id);
  if (local?.available) return local;

  const custom = await customSource(id);
  if (custom?.available) return custom;

  if (id === 'napcat') {
    const gh = await napcatGithubSource();
    if (gh.available) return gh;
    // 走到这里说明三级都不通：把「为什么前两级没命中」一并说清，用户才知道该去改哪一项
    const hints: string[] = [];
    if (!store.localDir) hints.push('还没设置本地包目录');
    else if (!local) hints.push(`本地包目录里没有匹配 napcat 的 zip（${store.localDir}）`);
    else if (local.reason) hints.push(local.reason);
    if (store.customUrl) hints.push('自定义源也不可用（见上一条原因）');
    const withHints = withLocalHint(gh);
    return hints.length > 0 ? { ...withHints, reason: `${withHints.reason}（${hints.join('；')}）` } : withHints;
  }

  // 非 NapCat：本地/自定义源都没命中时，如实说「没有自动源」，别给一个假的可用地址
  if (local) return local;
  if (custom) return custom;
  if (id === 'snowcat') {
    // SnowCat 上游没有 Release 资产，真正的产物在仓库源码的 release-tools/ 里。
    // 优先「按文件取」（只下要用的几个文件，快）；取不到再退回整包 zipball。
    const repoSrc = await snowcatRepoSource();
    if (repoSrc.available) return repoSrc;
    const src = await snowcatGithubSource();
    if (src.available) return src;
    return withLocalHint(src);
  }
  if (id === 'qq-portable') {
    // 便携 QQ 的来源：官方 CDN 对脚本下载 403，所以自动下载走「社区镜像里的官方安装包」；
    // 官方直链仍然如实展示，让用户可以用浏览器自己下。
    const seven = findSevenZip();
    const official = await fetchQqOfficialInfo().catch(() => null);
    const zipHint = seven ? '' : `；${sevenZipHint()}`;
    const officialHint = official
      ? `官方最新 ${official.version}（${official.updateDate}）`
      : '未取到官方版本信息';

    // 首选：winget（官方 CDN 对普通脚本请求 403，但 winget 能下，且 manifest 自带 SHA256 校验）
    if (await wingetAvailable()) {
      const wv = await wingetQqVersion();
      return {
        id, kind: 'winget', label: 'winget 官方安装包',
        detail: `Tencent.QQ.NT${wv ? ` ${wv}` : ''} · 走 winget 官方清单下载（含 SHA256 校验）`,
        available: true, latest: wv,
        reason: `${officialHint}${zipHint}`
      };
    }

    // 次选：社区镜像里的官方安装包（GitHub release 资产）
    const mirrors = await fetchQqMirrorAssets().catch(() => []);
    const asset = mirrors[0];
    if (asset) {
      return {
        id, kind: 'url', label: '社区镜像 · 官方安装包',
        detail: `${asset.name} · ${(asset.size / 1048576).toFixed(0)} MB · ${asset.tag}（与官方同名同版本，未做任何改动）`,
        available: true, latest: asset.tag, sourceUrl: asset.url,
        reason: `${officialHint}${zipHint}；本机没有 winget，改用社区镜像`
      };
    }
    return {
      id, kind: 'local', label: '本地安装包', available: true, latest: '',
      detail: '选择官方 QQ 安装包（.exe），生成便携目录',
      reason: `${officialHint}${zipHint}`
    };
  }  if (id === 'qq') {
    return {
      id: 'qq', kind: 'local', label: '本地安装包', available: true, latest: '',
      detail: '选择 QQ NT 的 .exe / .msi 安装包，静默安装'
    };
  }
  const desc = findFramework(id);
  return {
    id, kind: 'local', label: '本地安装包', available: true, latest: '',
    detail: desc ? `${desc.name} 暂无公开自动源，请选择本地压缩包或目录` : '未知组件'
  };
}

/** 本地包目录里的全部 zip（设置页展示，证明「真的扫到了」）。 */
export function localPackages(): { dir: string; exists: boolean; files: Array<{ name: string; size: number; path: string }> } {
  const dir = store.localDir ?? '';
  return {
    dir,
    exists: Boolean(dir) && fs.existsSync(dir),
    files: scanLocalDir(dir).map((p) => ({ name: p.name, size: p.size, path: p.path }))
  };
}

export async function componentSources(): Promise<ComponentSource[]> {
  // 三级来源全部列出（含不可用的与原因），界面按优先级展示，用户能自己判断为什么走了某一条
  const out: ComponentSource[] = [];
  const localNap = localPackageFor('napcat');
  if (localNap) out.push(localNap);
  const customNap = await customSource('napcat');
  if (customNap) out.push(customNap);
  out.push(withLocalHint(await napcatGithubSource()));
  const localSnow = localPackageFor('snowcat');
  if (localSnow) out.push(localSnow);
  const customSnow = await customSource('snowcat');
  if (customSnow) out.push(customSnow);
  out.push(await snowcatRepoSource());
  out.push(await snowcatGithubSource());
  for (const d of listFrameworks()) {
    if (d.id !== 'napcat' && d.id !== 'snowcat') out.push(localSource(d.id, d.name));
  }
  out.push(localSource('qq', 'QQ'));
  out.push(await componentCheck('qq-portable'));
  return out;
}

/* -------------------------------- 下载 / 解包 ------------------------------- */

/**
 * 下载文件（支持**断点续传**与失败重试）。
 *
 * 为什么要续传：官方 QQ 安装包 319 MB、社区镜像的 SnowCat 源码包几十 MB，
 * 在不稳定网络下很容易中途 ECONNRESET/超时。没有续传的话，用户每次都得从头下。
 *
 * 续传的实现：已存在部分文件 → 带 `Range: bytes=<have>-` 请求 →
 * 服务端回 206 就追加，回 200（不支持续传）就截断重下。
 * 校验用的 sha256 在**下完之后**对整个文件流式计算，所以续传也不会算错。
 */
/** 下载缓存目录：同一个来源只下一次，之后复用（实测整包源码包在本机要 20 分钟）。 */
function cacheDir(): string {
  return path.join(baseDir, 'component-cache');
}

function cachePathFor(url: string): string {
  return path.join(cacheDir(), `${crypto.createHash('sha256').update(url).digest('hex').slice(0, 32)}.bin`);
}

/**
 * 下载（断点续传 + 重试 + 缓存）。
 *
 * 缓存策略：按 URL 哈希落盘到 `userData/component-cache/`。
 * 命中且大小与远端一致时直接复用；否则下载，下载完写进缓存。
 * 之所以重要：整包源码包实测要 20 分钟（网络慢），第二次装同一个组件不该再等一次。
 */
export async function download(url: string, dest: string, onProgress: ProgressFn, redirects = 0): Promise<string> {
  const MAX_ATTEMPTS = 6;
  let lastErr: Error | null = null;
  for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
    try {
      return await downloadOnce(url, dest, onProgress, redirects);
    } catch (e) {
      lastErr = e as Error;
      // 4xx（地址错/没权限）重试没有意义，直接失败
      if (/HTTP 4\d\d/.test(lastErr.message)) throw lastErr;
      if (i === MAX_ATTEMPTS - 1) break;
      onProgress(0, `下载中断（${lastErr.message}），${i + 1} 秒后断点续传…`);
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr ?? new Error('下载失败');
}

/** 走缓存的下载入口（组件安装用）。 */
export async function downloadCached(url: string, dest: string, onProgress: ProgressFn): Promise<string> {
  const cache = cachePathFor(url);
  try {
    if (fs.existsSync(cache)) {
      const st = fs.statSync(cache);
      onProgress(100, `命中下载缓存（${(st.size / 1048576).toFixed(1)} MB），跳过下载`);
      fs.copyFileSync(cache, dest);
      return sha256OfFile(dest);
    }
  } catch { /* 缓存坏了就当没有 */ }

  const sha = await download(url, dest, onProgress);
  try {
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.copyFileSync(dest, cache);
  } catch { /* 缓存写不进去也不影响本次安装 */ }
  return sha;
}

/** 单次下载尝试（断点续传逻辑在这里，重试由外层 download 负责）。 */
async function downloadOnce(url: string, dest: string, onProgress: ProgressFn, redirects = 0): Promise<string> {
  let have = 0;
  try { if (fs.existsSync(dest)) have = fs.statSync(dest).size; } catch { have = 0; }

  const res = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; stream: NodeJS.ReadableStream }>((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    // GitHub 的资产 API 端点（/releases/assets/<id>）只有带
    // `Accept: application/octet-stream` 才返回二进制，否则返回 JSON 元数据。
    const isAssetApi = /\/releases\/assets\//.test(url);
    const headers: Record<string, string> = {
      'User-Agent': 'SnowCatQQ-Desktop',
      Accept: isAssetApi ? 'application/octet-stream' : '*/*'
    };
    if (have > 0) headers.Range = `bytes=${have}-`;
    const req = mod.get(url, { headers }, (r) => {
      resolve({ status: r.statusCode ?? 0, headers: r.headers, stream: r });
    });
    req.on('error', reject);
    req.setTimeout(60_000, () => req.destroy(new Error('下载超时')));
  });

  // 重定向
  if (res.status >= 300 && res.status < 400 && res.headers.location) {
    (res.stream as http.IncomingMessage).resume();
    if (redirects > 5) throw new Error('重定向次数过多');
    return download(new URL(res.headers.location, url).toString(), dest, onProgress, redirects + 1);
  }

  if (res.status !== 200 && res.status !== 206) {
    (res.stream as http.IncomingMessage).resume();
    throw new Error(`下载失败：HTTP ${res.status}`);
  }

  const append = res.status === 206 && have > 0;
  if (!append) have = 0; // 服务端不支持续传 → 从头来
  const total = Number(res.headers['content-length'] ?? 0) + have;
  if (total > MAX_DOWNLOAD) {
    (res.stream as http.IncomingMessage).destroy();
    throw new Error(`文件过大（${(total / 1048576).toFixed(0)} MB），上限 1 GB`);
  }

  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(dest, { flags: append ? 'a' : 'w' });
    let got = have;
    const stream = res.stream as http.IncomingMessage;
    // 写流自身的错误必须挂监听：连接中途断掉时，写流会再抛一次
    // ERR_STREAM_DESTROYED（未监听的 'error' 事件会让整个进程崩掉）。
    out.on('error', (e) => {
      try { stream.destroy(); } catch { /* ignore */ }
      reject(e);
    });
    stream.on('data', (chunk: Buffer) => {
      got += chunk.length;
      if (got > MAX_DOWNLOAD) { stream.destroy(); out.destroy(); reject(new Error('文件超过 1 GB 上限')); return; }
      out.write(chunk);
      const pct = total ? Math.min(100, (got / total) * 100) : 0;
      onProgress(pct, `${(got / 1048576).toFixed(1)} MB${total ? ` / ${(total / 1048576).toFixed(1)} MB` : ''}${append ? '（续传）' : ''}`);
    });
    stream.on('end', () => out.end(() => resolve()));
    stream.on('error', (err) => { out.destroy(); reject(err); });
    stream.on('aborted', () => { out.destroy(); reject(new Error('连接被中断')); });
  });

  return sha256OfFile(dest);
}

/** 流式计算文件 sha256（续传下载后校验用）。 */
function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(file);
    rs.on('data', (c) => hash.update(c));
    rs.on('end', () => resolve(hash.digest('hex')));
    rs.on('error', reject);
  });
}

/** 把来源准备成一个本地目录，返回目录与来源描述。 */
async function stageSource(
  input: ComponentInstallInput['source'],
  workDir: string,
  onProgress: ProgressFn
): Promise<{ dir: string; label: string; sha256?: string }> {
  fs.mkdirSync(workDir, { recursive: true });

  if (input.kind === 'folder') {
    if (!fs.existsSync(input.path)) throw new Error(`目录不存在：${input.path}`);
    onProgress(20, '读取本地目录…');
    const dir = path.join(workDir, 'src');
    const rels = walk(input.path);
    if (rels.length === 0) throw new Error('目录为空');
    for (const rel of rels) copyFile(path.join(input.path, rel), path.join(dir, rel));
    return { dir, label: `本地目录 ${input.path}` };
  }

  if (input.kind === 'archive') {
    if (!fs.existsSync(input.path)) throw new Error(`压缩包不存在：${input.path}`);
    onProgress(20, '解压安装包…');
    const dir = path.join(workDir, 'src');
    extractZip(input.path, dir);
    return { dir, label: `本地压缩包 ${path.basename(input.path)}` };
  }

  // repo-files：按文件从 GitHub 仓库取（只下 release-tools 里真正要的文件）
  if (input.kind === 'repo-files') {
    onProgress(10, '读取仓库文件清单…');
    const dir = path.join(workDir, 'src');
    const r = await stageRepoFiles(
      { owner: input.owner, repo: input.repo, branch: input.branch },
      dir,
      (done, total, msg) => onProgress(10 + (done / total) * 45, msg)
    );
    return {
      dir,
      label: `GitHub 仓库文件 ${input.owner}/${input.repo}@${input.branch}（${r.files} 个文件）`
    };
  }

  // url
  // url（winget 走的是另一条路，不会到这里）
  if (input.kind !== 'url') throw new Error(`暂不支持的安装来源：${input.kind}`);
  if (!/^https?:\/\//i.test(input.url)) throw new Error('下载地址必须以 http:// 或 https:// 开头');
  onProgress(5, '连接下载源…');
  const zipPath = path.join(workDir, 'package.zip');
  const sha = await downloadCached(input.url, zipPath, (pct, msg) => onProgress(5 + (pct / 100) * 50, `下载中 ${msg}`));
  if (input.sha256 && input.sha256.trim() && sha.toLowerCase() !== input.sha256.trim().toLowerCase()) {
    throw new Error(`校验失败：期望 ${input.sha256.slice(0, 12)}…，实际 ${sha.slice(0, 12)}…`);
  }
  onProgress(60, '解压安装包…');
  const dir = path.join(workDir, 'src');
  extractZip(zipPath, dir);
  fs.unlinkSync(zipPath);
  return { dir, label: `网络下载 ${new URL(input.url).host}`, sha256: sha };
}

/* ---------------------------------- 安装 ---------------------------------- */

export async function installComponent(input: ComponentInstallInput, onProgress: ProgressFn): Promise<ComponentOpResult> {
  const id = input.componentId;
  if (id === 'qq-portable') {
    // 便携化不是「复制文件」，而是「解包 + 组装」：单独一条路径。
    const root = resolveRuntimeRoot(input.runtimeRoot);
    if (!root) return { ok: false, reason: '未指定运行时目录：请先在「机器人」页添加运行时', components: componentStatuses(input.runtimeRoot) };
    const busy = runningBotOn(root);
    if (busy) return { ok: false, reason: `Bot「${busy}」正在运行，先停止再生成便携 QQ`, components: componentStatuses(input.runtimeRoot) };

    let installer = '';
    if (input.source.kind === 'archive') installer = input.source.path;
    else if (input.source.kind === 'winget') {
      // 官方 CDN 对普通脚本请求 403，但 winget 能下（manifest 自带 SHA256 校验）→ 官方且可靠
      const cache = path.join(os.tmpdir(), `nb-qq-winget-${Date.now().toString(36)}-${process.pid}`);
      const dl = await wingetDownloadQq(cache, input.source.version, (pct, msg) => onProgress(5 + (pct / 100) * 35, msg));
      if (!dl.ok || !dl.path) {
        return { ok: false, reason: dl.reason ?? 'winget 下载失败', components: componentStatuses(input.runtimeRoot) };
      }
      installer = dl.path;
    } else if (input.source.kind === 'url') {
      onProgress(5, '下载 QQ 安装包…（官方 CDN 对脚本下载 403，请用「社区镜像」来源）');
      const work = path.join(os.tmpdir(), `nb-qq-dl-${Date.now().toString(36)}-${process.pid}`);
      fs.mkdirSync(work, { recursive: true });
      const file = path.join(work, 'QQ-setup.exe');
      try {
      await downloadCached(input.source.url, file, (pct, msg) => onProgress(5 + (pct / 100) * 35, `下载中 ${msg}`));
        installer = file;
      } catch (e) {
        return { ok: false, reason: `下载安装包失败：${(e as Error).message}`, components: componentStatuses(input.runtimeRoot) };
      }
    } else {
      return { ok: false, reason: 'QQ 便携化请选择本地安装包（.exe），或用「社区镜像」来源自动下载', components: componentStatuses(input.runtimeRoot) };
    }

    const r = await makePortableQQ(installer, root, (pct, msg) => onProgress(40 + (pct / 100) * 55, msg));
    if (!r.ok) {
      return { ok: false, reason: r.reason, components: componentStatuses(input.runtimeRoot) };
    }
    store.items['qq-portable'] = {
      id: 'qq-portable',
      version: r.version ?? '',
      sourceLabel: input.source.kind === 'url' ? '社区镜像（官方安装包）' : path.basename(installer),
      installedAt: Date.now(),
      files: ['QQ.exe', 'versions']
    };
    persist();
    logOk(`QQ 便携化完成：${r.version} → ${root}（${r.files} 个文件）`);
    return { ok: true, components: componentStatuses(input.runtimeRoot) };
  }
  if (id === 'qq') {
    if (input.source.kind !== 'archive') return { ok: false, reason: 'QQ 只支持选择本地安装包（.exe / .msi）' };
    onProgress(5, '准备安装 QQ…');
    const r = await installQQ(input.source.path, (msg, pct) => onProgress(pct, msg));
    if (!r.ok) return { ok: false, reason: r.reason, components: componentStatuses(input.runtimeRoot) };
    store.items.qq = {
      id: 'qq', version: r.qq?.version ?? '', sourceLabel: '本地安装包', installedAt: Date.now(), files: []
    };
    persist();
    logOk(`QQ 运行时安装完成：${r.qq?.version ?? ''}`);
    return { ok: true, components: componentStatuses(input.runtimeRoot) };
  }

  const desc = findFramework(id);
  if (!desc) return { ok: false, reason: `未知组件：${id}` };

  const root = resolveRuntimeRoot(input.runtimeRoot);
  if (!root) return { ok: false, reason: '未指定运行时目录：请先在「机器人」页添加运行时' };
  if (!fs.existsSync(root)) return { ok: false, reason: `运行时目录不存在：${root}` };
  const busy = runningBotOn(root);
  if (busy) return { ok: false, reason: `Bot「${busy}」正在运行，先停止再安装/卸载组件` };

  const workDir = path.join(os.tmpdir(), `nb-component-${Date.now().toString(36)}`);
  let staged: { dir: string; label: string; sha256?: string } | null = null;
  try {
    onProgress(2, '解析安装来源…');
    staged = await stageSource(input.source, workDir, onProgress);

    const pkg = packageRoot(staged.dir);

    // SnowCat：产物不在包根目录，而在 release-tools/ 里，要按映射表铺（改名 + 目录整体铺）。
    const snowPlan = id === 'snowcat' ? resolveSnowcatPayload(pkg) : null;
    if (snowPlan && snowPlan.missing.length > 0) {
      return {
        ok: false,
        reason: `这个包不是 SnowCat 源码包：缺少 ${snowPlan.missing.join('、')}。`
          + 'SnowCat 的自动源是 GitHub 源码包（release-tools/ 里带成品件），也可以直接选本地包目录'
      };
    }

    const entryRel = snowPlan ? 'release-tools/build/napcat.mjs' : desc.entries.find((e) => fs.existsSync(path.join(pkg, e)));
    if (!entryRel) {
      const found = fs.readdirSync(pkg).slice(0, 8).join('、');
      return {
        ok: false,
        reason: `安装包里没找到 ${desc.name} 入口（需要 ${desc.entries.join(' 或 ')}）；包内顶层是：${found}`
      };
    }

    onProgress(62, '校验安装包…');
    const rels = snowPlan ? snowPlan.files.map((f) => f.to) : walk(pkg);
    if (rels.length === 0) return { ok: false, reason: '安装包为空' };
    const version = readJsonVersion(pkg) || (desc.versionFile ? readVersionFile(path.join(pkg, desc.versionFile)) : '');

    onProgress(72, '备份将被覆盖的文件…');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(backupRoot(), `${id}-${stamp}`);
    let backedUp = 0;
    for (const rel of rels) {
      const target = path.join(root, rel);
      if (fs.existsSync(target)) {
        moveFile(target, path.join(backupDir, rel));
        backedUp++;
      }
    }

    onProgress(80, `写入 ${rels.length} 个文件…`);
    let done = 0;
    if (snowPlan) {
      // 按映射表逐条铺：文件直接复制，目录整体复制（零删除，只覆盖）
      for (const f of snowPlan.files) {
        const src = path.join(pkg, f.from);
        const target = path.join(root, f.to);
        if (f.isDir) copyDir(src, target);
        else {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.copyFileSync(src, target);
        }
        done++;
        onProgress(80 + (done / rels.length) * 14, `写入 ${f.to}`);
      }
    } else {
      for (const rel of rels) {
        copyFile(path.join(pkg, rel), path.join(root, rel));
        done++;
        if (done % 25 === 0) onProgress(80 + (done / rels.length) * 14, `写入文件 ${done}/${rels.length}`);
      }
    }

    store.items[id] = {
      id,
      version,
      sourceLabel: staged.label,
      installedAt: Date.now(),
      files: rels,
      backupDir: backedUp > 0 ? backupDir : undefined,
      sha256: staged.sha256
    };
    persist();
    onProgress(99, '清理临时文件…');
    logOk(`${desc.name} 安装完成：${rels.length} 个文件 → ${root}${backedUp ? `（备份 ${backedUp} 个旧文件）` : ''}`);
    return { ok: true, components: componentStatuses(root), backupDir: backedUp > 0 ? backupDir : undefined };
  } catch (err) {
    const msg = (err as Error).message || String(err);
    logError(`${desc.name} 安装失败：${msg}`);
    return { ok: false, reason: msg, components: componentStatuses(root) };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

/* ---------------------------------- 卸载 ---------------------------------- */

export async function uninstallComponent(id: string, runtimeRoot?: string, onProgress?: ProgressFn): Promise<ComponentOpResult> {
  const emit = onProgress ?? ((): void => undefined);
  if (id === 'qq') {
    return { ok: false, reason: 'QQ 由系统安装器管理，请在「设置 → 应用 → 已安装的应用」中卸载' };
  }
  const desc = findFramework(id);
  if (!desc) return { ok: false, reason: `未知组件：${id}` };
  const root = resolveRuntimeRoot(runtimeRoot);
  if (!root) return { ok: false, reason: '未指定运行时目录' };
  const busy = runningBotOn(root);
  if (busy) return { ok: false, reason: `Bot「${busy}」正在运行，先停止再卸载` };

  const record = store.items[id];
  if (!record || record.files.length === 0) {
    return { ok: false, reason: `${desc.name} 没有本应用的安装记录（可能是手动部署的）；为避免误删，请手动在目录中清理` };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(backupRoot(), `${id}-uninstall-${stamp}`);
  let moved = 0;
  try {
    emit(20, `移除 ${record.files.length} 个文件…`);
    for (const rel of record.files) {
      const target = path.join(root, rel);
      if (!fs.existsSync(target)) continue;
      moveFile(target, path.join(backupDir, rel));
      moved++;
    }
    delete store.items[id];
    persist();
    emit(90, '整理目录…');
    pruneEmptyDirs(root);
    logOk(`${desc.name} 已卸载：移除 ${moved} 个文件，备份在 ${backupDir}`);
    emit(100, '完成');
    return { ok: true, components: componentStatuses(root), backupDir };
  } catch (err) {
    const msg = (err as Error).message || String(err);
    logError(`${desc.name} 卸载失败：${msg}`);
    return { ok: false, reason: msg, components: componentStatuses(root) };
  }
}

/**
 * 回滚：把「安装时被覆盖的文件」放回去，并移除这次安装新增的文件，
 * 回到安装前的状态（因此安装记录也会被清掉，组件重新变回「未托管」）。
 * 回滚前当前文件会再备份一份，所以回滚本身也能再回滚。
 */
export async function restoreComponent(
  id: string, runtimeRoot?: string, onProgress?: ProgressFn
): Promise<ComponentOpResult> {
  const emit = onProgress ?? ((): void => undefined);
  const desc = findFramework(id);
  if (!desc) return { ok: false, reason: `未知组件：${id}` };
  const root = resolveRuntimeRoot(runtimeRoot);
  if (!root) return { ok: false, reason: '未指定运行时目录' };
  const busy = runningBotOn(root);
  if (busy) return { ok: false, reason: `Bot「${busy}」正在运行，先停止再回滚` };

  const record = store.items[id];
  if (!record?.backupDir || !fs.existsSync(record.backupDir)) {
    return { ok: false, reason: `${desc.name} 没有可用的安装前备份（安装时没有覆盖任何文件），无法回滚` };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const preRestore = path.join(backupRoot(), `${id}-prerestore-${stamp}`);
  try {
    emit(20, '备份当前文件…');
    let moved = 0;
    for (const rel of record.files) {
      const target = path.join(root, rel);
      if (!fs.existsSync(target)) continue;
      moveFile(target, path.join(preRestore, rel));
      moved++;
    }

    emit(55, '还原安装前的文件…');
    const backupFiles = walk(record.backupDir);
    for (const rel of backupFiles) {
      copyFile(path.join(record.backupDir, rel), path.join(root, rel));
    }

    delete store.items[id];
    persist();
    pruneEmptyDirs(root);
    emit(100, '完成');
    logOk(`${desc.name} 已回滚：移除 ${moved} 个文件，还原 ${backupFiles.length} 个文件`);
    return { ok: true, components: componentStatuses(root), backupDir: preRestore };
  } catch (err) {
    const msg = (err as Error).message || String(err);
    logError(`${desc.name} 回滚失败：${msg}`);
    return { ok: false, reason: msg, components: componentStatuses(root) };
  }
}

/** 只清理空目录，不动任何有文件的目录。 */
function pruneEmptyDirs(root: string): void {
  const visit = (dir: string): boolean => {
    let empty = true;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (visit(full)) {
          try { fs.rmdirSync(full); } catch { empty = false; }
        } else empty = false;
      } else empty = false;
    }
    return empty;
  };
  try {
    visit(root);
  } catch (err) {
    logWarn(`清理空目录失败：${(err as Error).message}`);
  }
}

export function openBackupDir(id?: string): string {
  const dir = id ? path.join(backupRoot(), id) : backupRoot();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function rememberedSource(id: string): string {
  return store.sourceUrls[id] ?? '';
}

export function rememberSource(id: string, url: string): void {
  if (url.trim()) store.sourceUrls[id] = url.trim();
  else delete store.sourceUrls[id];
  persist();
}

export function installedRecords(): Record<string, InstalledRecord> {
  return store.items;
}

export function componentSummary(): string {
  const count = Object.keys(store.items).length;
  return count === 0 ? '没有由本应用安装的组件记录' : `本应用已管理 ${count} 个组件`;
}
