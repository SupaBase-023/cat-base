/**
 * QQ 便携化：把官方 QQ 安装包变成一份「可直接注入」的便携运行时。
 *
 * ## 为什么需要它
 * --------------
 * 注入式协议端（SnowCat / NapCat）要的是**一份解包好的 QQ**：
 * `QQ.exe` 与注入件（winmm.dll / snowcat-boot.js）同级，`versions\<ver>\resources\app` 就位。
 * 系统安装的 QQ 不满足（装在 Program Files，且会被自动更新）。
 * 上游的做法是 `snowcat-qq-unpack.ps1`：7z 解包 → 找 QQ.exe → 复制成 `SnowCat.<版本>.Shell`。
 * 本模块是同一套逻辑的**原生实现**（不依赖 PowerShell 脚本、不依赖上游脚本文件）。
 *
 * ## 安装包从哪来
 * --------------
 * - **官方 CDN**（`qqdl.gtimg.cn`）：能拿到版本与直链，但对**脚本下载返回 403**，
 *   所以只能「显示直链 + 用浏览器打开」，不能自动下载。
 * - **社区镜像**（GitHub 上的 QQ-Releases）：可直接下载同名同版本的官方安装包，
 *   因此可以做「一键下载」。本模块只认文件名与版本号，不做任何魔改。
 *
 * ## 依赖
 * --------
 * 解包需要 7-Zip（`7z.exe`）。找不到时如实告诉用户怎么装，不静默失败。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';

/* ------------------------------- 7-Zip ------------------------------- */

export interface SevenZipInfo {
  path: string;
  version: string;
}

const SEVENZIP_CANDIDATES = [
  'C:\\Program Files\\7-Zip\\7z.exe',
  'C:\\Program Files (x86)\\7-Zip\\7z.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Programs', '7-Zip', '7z.exe')
];

/** 找 7z.exe；找不到返回 null（界面据此给安装指引）。 */
export function findSevenZip(): SevenZipInfo | null {
  for (const c of SEVENZIP_CANDIDATES) {
    try {
      if (fs.existsSync(c)) return { path: c, version: sevenZipVersion(c) };
    } catch { /* ignore */ }
  }
  // 再试 PATH
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter);
  for (const dir of pathDirs) {
    if (!dir) continue;
    const p = path.join(dir, '7z.exe');
    try {
      if (fs.existsSync(p)) return { path: p, version: sevenZipVersion(p) };
    } catch { /* ignore */ }
  }
  return null;
}

function sevenZipVersion(seven: string): string {
  try {
    const r = spawnSync(seven, [], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const m = `${r.stdout ?? ''}${r.stderr ?? ''}`.match(/7-Zip\s+([\d.]+)/i);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

/** 没有 7-Zip 时给用户的指引（复制成中文，不要只丢个错误码）。 */
export function sevenZipHint(): string {
  return '解包 QQ 安装包需要 7-Zip（7z.exe）。未检测到。'
    + '安装方式：winget install 7zip.7zip，或到 https://www.7-zip.org 下载后安装（勾选 “Add to PATH”）。'
    + '装好后重试即可。';
}


/* --------------------------- 官方版本信息 --------------------------- */

/** 官方下载信息（im.qq.com 的配置接口，与网页版同一个数据源）。 */
export interface QqOfficialInfo {
  version: string;
  updateDate: string;
  /** Windows NT x64 官方直链（脚本下载会被 403，只用于展示/浏览器打开） */
  x64Url: string;
  x86Url: string;
  armUrl: string;
  source: string;
}

const QQ_PC_CONFIG = 'https://im.qq.com/proxy/domain/qq-web.cdn-go.cn/im.qq.com_new/latest/rainbow/pcConfig.json';

function httpsGetText(url: string, timeoutMs = 20000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'SnowCatQQ-Desktop', Accept: '*/*' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve(raw));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
  });
}

/** 读官方版本与直链。失败时抛错（调用方如实告诉用户）。 */
export async function fetchQqOfficialInfo(): Promise<QqOfficialInfo> {
  const raw = await httpsGetText(QQ_PC_CONFIG);
  const cfg = JSON.parse(raw) as {
    Windows?: {
      version?: string; updateDate?: string;
      ntDownloadUrl?: string; ntDownloadX64Url?: string; ntDownloadARMUrl?: string;
    };
  };
  const w = cfg.Windows;
  if (!w?.ntDownloadX64Url) throw new Error('官方配置里没有 Windows x64 的下载地址');
  return {
    version: w.version ?? '',
    updateDate: w.updateDate ?? '',
    x64Url: w.ntDownloadX64Url,
    x86Url: w.ntDownloadUrl ?? '',
    armUrl: w.ntDownloadARMUrl ?? '',
    source: QQ_PC_CONFIG
  };
}

/* --------------------------- 社区镜像（可自动下载） --------------------------- */

export interface QqMirrorAsset {
  name: string;
  url: string;
  size: number;
  tag: string;
  repo: string;
}

/** 社区镜像里的官方安装包（文件名与官方一致，便于核对版本）。 */
export async function fetchQqMirrorAssets(repo = 'a1515333102/QQ-Releases'): Promise<QqMirrorAsset[]> {
  const url = `https://api.github.com/repos/${repo}/releases?per_page=5`;
  const raw = await httpsGetText(url);
  const releases = JSON.parse(raw) as Array<{
    tag_name: string; draft: boolean; prerelease: boolean;
    assets: Array<{ name: string; browser_download_url: string; size: number }>;
  }>;
  const out: QqMirrorAsset[] = [];
  for (const rel of releases) {
    if (rel.draft || rel.prerelease) continue;
    for (const a of rel.assets) {
      if (!/^QQ_[\d.]+_\d+_x64_01\.exe$/i.test(a.name)) continue;
      out.push({ name: a.name, url: a.browser_download_url, size: a.size, tag: rel.tag_name, repo });
    }
    if (out.length > 0) break;
  }
  return out;
}

/* --------------------------- winget 官方通道 --------------------------- */

/**
 * 用 winget 下载官方 QQ 安装包。
 *
 * 为什么走 winget 而不是直链：官方 CDN（qqdl.gtimg.cn）对**普通脚本请求**返回 403，
 * 但 winget 的请求能通过（winget 用自己的 UA，且 manifest 自带 SHA256 校验）。
 * 所以这是唯一可靠的「全自动」官方通道。
 */
export interface WingetDownloadResult {
  ok: boolean;
  /** 下载到的安装包路径 */
  path?: string;
  reason?: string;
  version?: string;
}

/** winget 是否可用。 */
export async function wingetAvailable(): Promise<boolean> {
  const r = await runCmd('winget', ['--version'], 20000);
  return r.code === 0;
}

/** winget 上 QQ 的最新版本号（拿不到就返回空）。 */
export async function wingetQqVersion(): Promise<string> {
  const r = await runCmd('winget', ['show', '--id', 'Tencent.QQ.NT', '-e', '--source', 'winget',
    '--accept-source-agreements', '--disable-interactivity'], 60000);
  if (r.code !== 0) return '';
  const m = r.out.match(/9\.\d+\.\d+\.\d+/);
  return m ? m[0] : '';
}

/**
 * 下载官方 QQ 安装包到 destDir（走 winget，不安装）。
 */
export async function wingetDownloadQq(
  destDir: string,
  version?: string,
  onProgress: ProgressFn = () => undefined
): Promise<WingetDownloadResult> {
  fs.mkdirSync(destDir, { recursive: true });
  const args = ['download', '--id', 'Tencent.QQ.NT', '-e', '--source', 'winget',
    '--download-directory', destDir, '--accept-source-agreements', '--accept-package-agreements',
    '--disable-interactivity'];
  if (version) args.splice(5, 0, '--version', version);
  onProgress(10, '通过 winget 下载官方 QQ 安装包…');
  const r = await runCmd('winget', args, 1800000);
  if (r.code !== 0) {
    return {
      ok: false,
      reason: `winget 下载失败（exit ${r.code}）：${r.out.slice(-400)}`
        + '。可以改用「本地安装包」：用浏览器打开官方下载页下载后，选中这个安装包即可'
    };
  }
  // winget 会把文件命名成 <包名>_<版本>_Machine_X64_exe_zh-CN.exe
  let newest = '';
  let newestTime = 0;
  try {
    for (const f of fs.readdirSync(destDir)) {
      if (!/\.exe$/i.test(f)) continue;
      const p = path.join(destDir, f);
      const st = fs.statSync(p);
      if (st.mtimeMs > newestTime) { newestTime = st.mtimeMs; newest = p; }
    }
  } catch { /* ignore */ }
  if (!newest) {
    return { ok: false, reason: `winget 跑完了但没在 ${destDir} 里找到安装包` };
  }
  onProgress(100, `下载完成：${path.basename(newest)}`);
  return { ok: true, path: newest, version: version ?? '' };
}

/** 跑一个命令并收集输出。 */
function runCmd(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(cmd, args, { windowsHide: true, shell: true });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + e.message }); });
  });
}

/* ------------------------------ 便携化 ------------------------------ */

export interface PortableResult {
  ok: boolean;
  reason?: string;
  /** 生成的便携目录（形如 <父目录>\SnowCat.9.9.37-54395.Shell） */
  dir?: string;
  version?: string;
  /** 复制的文件数 */
  files?: number;
  /** 中间目录（零删除策略，留在系统临时区，用户可自行清理） */
  staging?: string;
}

export type ProgressFn = (percent: number, message: string) => void;

/** 递归统计文件数（便携目录里是几万个小文件）。 */
function countFiles(dir: string): number {
  let n = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isDirectory()) stack.push(path.join(cur, e.name));
      else if (e.isFile()) n += 1;
    }
  }
  return n;
}

/** 递归复制（零删除：只新建/覆盖）。 */
function copyTree(src: string, dest: string): number {
  let n = 0;
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) n += copyTree(s, d);
    else if (ent.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      n += 1;
    }
  }
  return n;
}

/** 找到真正的 QQ.exe（排除 QQKit / ScreenShot 里的同名文件）。 */
function findQQExe(root: string): string | null {
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) {
        if (/QQKit|ScreenShot/i.test(e.name)) continue;
        stack.push(p);
      } else if (e.isFile() && e.name.toLowerCase() === 'qq.exe') {
        return p;
      }
    }
  }
  return null;
}

/** 从 versions\<ver>\resources\app\package.json 读真实版本号。 */
function findQQVersion(root: string): string {
  const versionsDir = path.join(root, 'versions');
  let names: string[] = [];
  try {
    names = fs.existsSync(versionsDir)
      ? fs.readdirSync(versionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^\d+\.\d+\.\d+/.test(e.name))
        .map((e) => e.name)
      : [];
  } catch { names = []; }
  for (const n of names.sort().reverse()) {
    const pkg = path.join(versionsDir, n, 'resources', 'app', 'package.json');
    try {
      if (fs.existsSync(pkg)) {
        const v = String((JSON.parse(fs.readFileSync(pkg, 'utf8')) as { version?: string }).version ?? '');
        if (v) return v;
      }
    } catch { /* ignore */ }
  }
  return names.sort().reverse()[0] ?? '';
}

/**
 * 把官方安装包解成便携运行时。
 *
 * @param installer 官方 QQ 安装包（.exe）
 * @param outParent 便携目录的落点（直接把 QQ.exe 等铺进去，与注入件同级）
 */
export async function makePortableQQ(
  installer: string,
  outParent: string,
  onProgress: ProgressFn = () => undefined
): Promise<PortableResult> {
  if (!fs.existsSync(installer)) {
    return { ok: false, reason: `安装包不存在：${installer}` };
  }
  const seven = findSevenZip();
  if (!seven) {
    return { ok: false, reason: sevenZipHint() };
  }
  const stamp = `${Date.now()}-${process.pid}`;
  const staging = path.join(os.tmpdir(), `nb-qq-unpack-${stamp}`);
  fs.mkdirSync(staging, { recursive: true });

  onProgress(8, '用 7-Zip 解包 QQ 安装包…（这一步最慢，几百 MB）');
  const extract = await run7z(seven.path, ['x', installer, `-o${staging}`, '-y']);
  if (extract.code !== 0) {
    return { ok: false, reason: `7z 解包失败（exit ${extract.code}）：${extract.out.slice(-300)}`, staging };
  }

  onProgress(45, '定位 QQ.exe…');
  const qqExe = findQQExe(staging);
  if (!qqExe) {
    return { ok: false, reason: '安装包里没找到 QQ.exe（官方安装包结构可能变了）', staging };
  }
  const root = path.dirname(qqExe);

  onProgress(55, '识别 QQ 版本…');
  const version = findQQVersion(root) || 'unknown';

  const dest = outParent;
  fs.mkdirSync(dest, { recursive: true });
  onProgress(62, `复制到 ${dest}…`);
  const files = copyTree(root, dest);

  // 元数据：方便用户知道这份便携目录是从哪来的
  const meta = {
    made: new Date().toISOString(),
    source: installer,
    qq_version: version,
    structure: 'OneKey-compatible portable',
    note: '由 SnowCatQQ-Desktop 便携化生成；注入件（winmm.dll / snowcat-boot.js）请用「组件」页的 SnowCat 运行端安装'
  };
  fs.writeFileSync(
    path.join(dest, 'snowcat-portable.json'),
    `${JSON.stringify(meta, null, 2)}\n`,
    'utf8'
  );

  // versions/config.json：QQ 首次启动会自己写；这里先写一份，兼容矩阵第一顺位就靠它
  const versionsDir = path.join(dest, 'versions');
  const cfgPath = path.join(versionsDir, 'config.json');
  try {
    if (fs.existsSync(versionsDir) && !fs.existsSync(cfgPath)) {
      const build = version.includes('-') ? version.split('-')[1] : '';
      fs.writeFileSync(cfgPath, `${JSON.stringify({
        baseVersion: version, curVersion: version, prevVersion: '',
        onErrorVersions: [], buildId: build, unzipRetryCount: 0,
        readyVersion: '', readyInstaller: ''
      }, null, 2)}\n`, 'utf8');
    }
  } catch { /* 写不了也不影响使用 */ }

  onProgress(100, `完成：${dest}`);
  return { ok: true, dir: dest, version, files, staging };
}

/** 跑 7z 并收集输出。 */
function run7z(seven: string, args: string[], timeoutMs = 1800000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(seven, args, { windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + e.message }); });
  });
}

/** 统计目录文件数（给界面显示用）。 */
export function portableFileCount(dir: string): number {
  return countFiles(dir);
}
