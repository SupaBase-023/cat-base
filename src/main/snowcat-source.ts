/**
 * SnowCat 源码包源（GitHub zipball）。
 *
 * ## 为什么是「源码包」而不是 Release
 * ------------------------------
 * 三个上游（NapCatQQ / SnowCatQQ95 / LightSofa-SnowCat）**都没有 GitHub Release 资产**，
 * 所以「GitHub Release 自动源」这条路是空的。真正的产物在仓库源码里：
 *
 *   release-tools/build/winmm-v8.dll     注入代理（落地后改名 winmm.dll）
 *   release-tools/build/snowcat-boot.js  引导脚本（注入后 import napcat.mjs）
 *   release-tools/build/napcat.mjs       内核 bundle
 *   release-tools/webui-static/          WebUI 静态资源（落地后叫 static/）
 *   release-tools/*.ps1                  解包 / 启动 / 便携化脚本
 *
 * 所以本模块做的是：**把源码包 zipball 当成安装包，铺到运行时目录**。
 *
 * ## 许可（必须如实告知用户）
 * ------------------------
 * 这两个仓库的 LICENSE 文件实际是 **NapCat 的「Limited Redistribution License」**
 * （尽管社区公告里写的是 MIT）。它规定：
 * - 允许再分发，但**必须附完整许可文本并标注来源与版权**；
 * - **禁止商业用途**；
 * - 禁止未经授权的修改后再公开发布。
 *
 * 因此：
 * 1. 本应用**绝不把 SnowCat/NapCat 的产物打进自己的安装包**（那才是再分发）；
 *    这里只提供「从官方仓库下载到用户本机」的入口。
 * 2. 安装时把仓库的 LICENSE 原样复制到运行时目录，满足「附完整许可文本」。
 * 3. 界面上必须显示来源与许可摘要。
 */
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { ComponentSource } from '../shared/types';

export interface SnowCatRepo {
  owner: string;
  repo: string;
  branch: string;
  /** 给用户看的一句话说明 */
  note?: string;
}

export const SNOWCAT_REPOS: SnowCatRepo[] = [
  { owner: 'LightSofa', repo: 'SnowCat', branch: 'main', note: '社区维护镜像（更新较新）' },
  { owner: 'Fuduji95', repo: 'SnowCatQQ95', branch: 'main', note: '社区镜像' }
];

/** 许可摘要（界面展示用；全文在安装时会被复制到运行时目录）。 */
export const SNOWCAT_LICENSE_NOTE =
  'NapCat 的 Limited Redistribution License：允许再分发但须附完整许可文本、禁止商业用途。'
  + '本应用只做「从官方仓库下载到你自己的机器」，不把任何产物打进应用安装包。';

/** 源码包 zipball 地址（GitHub 官方 codeload，匿名可下）。 */
export function snowcatZipballUrl(repo: SnowCatRepo): string {
  return `https://codeload.github.com/${repo.owner}/${repo.repo}/zip/refs/heads/${repo.branch}`;
}

interface GithubRepoInfo {
  default_branch?: string;
  pushed_at?: string;
  size?: number;
  license?: { spdx_id?: string; name?: string } | null;
  html_url?: string;
}

function httpsGetJson<T>(url: string, timeoutMs = 12000): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'NapCat-Base', Accept: 'application/vnd.github+json' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T); }
        catch (err) { reject(err as Error); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('请求超时')));
  });
}

/** 探一个地址能不能下（GET + Range，只取头部；HEAD 在 codeload 上不一定支持）。 */
function probeDownloadable(url: string, timeoutMs = 15000): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolve) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'NapCat-Base', Accept: '*/*', Range: 'bytes=0-1023' }
    }, (res) => {
      const status = res.statusCode ?? 0;
      res.destroy();
      if (status >= 200 && status < 400) resolve({ ok: true, message: `HTTP ${status}` });
      else resolve({ ok: false, message: `HTTP ${status}` });
    });
    req.on('error', (e) => resolve({ ok: false, message: (e as Error).message }));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ ok: false, message: '请求超时' }); });
  });
}

let sourceCache: { at: number; key: string; source: ComponentSource } | null = null;

/**
 * 探测 SnowCat 源码包源。
 * 不可用时**如实说明原因**，绝不编一个假的可用地址（组件管理器的老规矩）。
 */
export async function snowcatGithubSource(repo: SnowCatRepo = SNOWCAT_REPOS[0]): Promise<ComponentSource> {
  const key = `${repo.owner}/${repo.repo}@${repo.branch}`;
  if (sourceCache && sourceCache.key === key && Date.now() - sourceCache.at < 60_000) return sourceCache.source;

  const base: ComponentSource = {
    id: 'snowcat',
    kind: 'github',
    label: `GitHub 源码包 · ${repo.owner}/${repo.repo}`,
    detail: '从仓库源码包提取 release-tools 里的成品件（上游没有 Release 资产）',
    available: false,
    latest: ''
  };
  try {
    const info = await httpsGetJson<GithubRepoInfo>(`https://api.github.com/repos/${repo.owner}/${repo.repo}`);
    const pushed = info.pushed_at ? info.pushed_at.slice(0, 10) : '';
    const url = snowcatZipballUrl(repo);
    const probe = await probeDownloadable(url);
    if (!probe.ok) {
      base.reason = `源码包地址探测失败：${probe.message}（${url}）`;
      sourceCache = { at: Date.now(), key, source: base };
      return base;
    }
    base.available = true;
    base.sourceUrl = url;
    base.latest = pushed;
    base.detail = `${repo.owner}/${repo.repo} · ${repo.branch} · 最近更新 ${pushed || '未知'} · ${repo.note}`;
    base.reason = SNOWCAT_LICENSE_NOTE;
    sourceCache = { at: Date.now(), key, source: base };
    return base;
  } catch (e) {
    base.reason = `无法访问 GitHub：${(e as Error).message}`;
    sourceCache = { at: Date.now(), key, source: base };
    return base;
  }
}

/* ------------------------------ 产物映射 ------------------------------ */

export interface PayloadFile {
  /** 相对于源码包根目录的来源路径 */
  from: string;
  /** 相对于运行时目录的目标路径 */
  to: string;
  required: boolean;
  isDir?: boolean;
}

/**
 * 源码包 → 运行时目录 的映射表。
 *
 * 注意 `winmm-v8.dll` 落地后要改名成 `winmm.dll`（QQ 侧加载同名 DLL 时才会加载它），
 * `webui-static/` 落地后要叫 `static/`（内核从运行时目录的 static/ 读 WebUI）。
 */
export const SNOWCAT_PAYLOAD: PayloadFile[] = [
  { from: 'release-tools/build/winmm-v8.dll', to: 'winmm.dll', required: true },
  { from: 'release-tools/build/snowcat-boot.js', to: 'snowcat-boot.js', required: true },
  { from: 'release-tools/build/napcat.mjs', to: 'napcat.mjs', required: true },
  { from: 'release-tools/webui-static', to: 'static', required: true, isDir: true },
  { from: 'release-tools/build/snowcat-run.ps1', to: 'snowcat-run.ps1', required: false },
  { from: 'release-tools/snowcat-launch.ps1', to: 'tools/snowcat-launch.ps1', required: false },
  { from: 'release-tools/snowcat-qq-unpack.ps1', to: 'tools/snowcat-qq-unpack.ps1', required: false },
  { from: 'release-tools/snowcat-portable-maker.ps1', to: 'tools/snowcat-portable-maker.ps1', required: false },
  { from: 'LICENSE', to: 'LICENSE-SnowCat.txt', required: false }
];

export interface PayloadPlan {
  files: PayloadFile[];
  /** 缺了哪些必需文件 */
  missing: string[];
  /** 找到的（可选项也记下来，安装日志用） */
  found: string[];
}

/** 在已解包的源码包根目录里核对映射表。 */
export function resolveSnowcatPayload(pkgRoot: string): PayloadPlan {
  const files: PayloadFile[] = [];
  const missing: string[] = [];
  const found: string[] = [];
  for (const f of SNOWCAT_PAYLOAD) {
    const abs = path.join(pkgRoot, f.from);
    const exists = f.isDir ? fs.existsSync(abs) && fs.statSync(abs).isDirectory() : fs.existsSync(abs);
    if (exists) {
      files.push(f);
      found.push(f.from);
    } else if (f.required) {
      missing.push(f.from);
    }
  }
  return { files, missing, found };
}

/** 递归复制目录（零删除：只新建/覆盖）。 */
export function copyDir(src: string, dest: string): number {
  let count = 0;
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) count += copyDir(s, d);
    else if (ent.isFile()) {
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(s, d);
      count += 1;
    }
  }
  return count;
}

/* -------------------------- 按文件下载（比整包快得多） -------------------------- */

export interface RepoTreeEntry {
  path: string;
  size?: number;
  type?: string;
}

/**
 * 从仓库 tree 里挑出「真正要下的文件」。
 *
 * 为什么要这一步：整包 zipball 含整个仓库源码（几十 MB，实测下载+解压要 3 分钟），
 * 而我们只要 release-tools/ 里的成品件 + webui-static + LICENSE（几 MB）。
 * 纯函数，方便离线审计。
 */
export function planRepoFiles(tree: RepoTreeEntry[]): { files: string[]; totalBytes: number } {
  const wanted = new Set<string>();
  for (const f of SNOWCAT_PAYLOAD) {
    if (f.isDir) {
      const prefix = `${f.from.replace(/\/$/, '')}/`;
      for (const e of tree) {
        if (e.type === 'blob' && e.path.startsWith(prefix)) wanted.add(e.path);
      }
    } else {
      wanted.add(f.from);
    }
  }
  const files = Array.from(wanted).sort();
  const totalBytes = files.reduce((sum, p) => sum + (tree.find((e) => e.path === p)?.size ?? 0), 0);
  return { files, totalBytes };
}

/** 拉仓库 tree（GitHub API）。 */
export async function repoTree(repo: SnowCatRepo): Promise<RepoTreeEntry[]> {
  const info = await httpsGetJson<{ default_branch?: string }>(`https://api.github.com/repos/${repo.owner}/${repo.repo}`);
  const branch = repo.branch || info.default_branch || 'main';
  const t = await httpsGetJson<{ tree: RepoTreeEntry[]; truncated?: boolean }>(
    `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/${branch}?recursive=1`
  );
  return t.tree ?? [];
}

/** 下载单个文件到目标路径（raw.githubusercontent.com）。失败重试两次。 */
function downloadRaw(url: string, dest: string, timeoutMs = 30000, attempts = 3): Promise<number> {
  return new Promise((resolve, reject) => {
    const attempt = (n: number): void => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const req = https.get(url, { headers: { 'User-Agent': 'NapCat-Base', Accept: '*/*' } }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          const e = new Error(`下载失败 HTTP ${res.statusCode}：${url}`);
          if (n < attempts) { setTimeout(() => attempt(n + 1), 800 * n); return; }
          reject(e);
          return;
        }
        const out = fs.createWriteStream(dest);
        let got = 0;
        res.on('data', (c: Buffer) => { got += c.length; out.write(c); });
        res.on('end', () => out.end(() => resolve(got)));
        res.on('error', (e) => {
          out.destroy();
          if (n < attempts) { setTimeout(() => attempt(n + 1), 800 * n); return; }
          reject(e);
        });
      });
      req.on('error', (e) => {
        if (n < attempts) { setTimeout(() => attempt(n + 1), 800 * n); return; }
        reject(e);
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('下载超时')));
    };
    attempt(1);
  });
}

/**
 * 按文件把仓库里需要的部分拉到本地目录（目录结构与源码包一致）。
 * 产物：`<dest>/release-tools/...` + `<dest>/LICENSE`。
 */
export async function stageRepoFiles(
  repo: SnowCatRepo,
  dest: string,
  onProgress?: (done: number, total: number, msg: string) => void
): Promise<{ files: number; bytes: number }> {
  const tree = await repoTree(repo);
  const plan = planRepoFiles(tree);
  if (plan.files.length === 0) {
    throw new Error(`${repo.owner}/${repo.repo} 里没找到 release-tools 下的成品件（上游结构可能变了）`);
  }
  const branch = repo.branch || 'main';
  let bytes = 0;
  let done = 0;
  // 并发下载（串行要 75 秒，8 路并发能压到 20 秒上下）。
  // 用「游标 + 固定并发数」实现，不引第三方依赖。
  const CONCURRENCY = 8;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = cursor++;
      if (i >= plan.files.length) return;
      const rel = plan.files[i];
      const url = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${branch}/${rel}`;
      bytes += await downloadRaw(url, path.join(dest, rel));
      done += 1;
      onProgress?.(done, plan.files.length, `${done}/${plan.files.length} ${rel}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, plan.files.length) }, () => worker()));
  return { files: done, bytes };
}

/**
 * 探 raw.githubusercontent.com 能不能连。
 *
 * 为什么必须单独探：有些网络能连 api.github.com 与 codeload.github.com，
 * 但连不上 raw.githubusercontent.com（实测本机就是 ETIMEDOUT）。
 * 连不上时「按文件取」根本走不通，必须**如实说不可用并降级到整包 zipball**，
 * 而不是让用户等 3 分钟再报「下载超时」。
 */
export async function probeRawReachable(timeoutMs = 6000): Promise<{ ok: boolean; message: string }> {
  const url = 'https://raw.githubusercontent.com/LightSofa/SnowCat/main/release-tools/build/snowcat-boot.js';
  return new Promise((resolve) => {
    const req = https.get(url, { headers: { 'User-Agent': 'NapCat-Base', Range: 'bytes=0-255' } }, (res) => {
      const status = res.statusCode ?? 0;
      res.destroy();
      resolve(status === 200 || status === 206
        ? { ok: true, message: `HTTP ${status}` }
        : { ok: false, message: `HTTP ${status}` });
    });
    req.on('error', (e) => resolve({ ok: false, message: (e as Error).message }));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ ok: false, message: '连接超时' }); });
  });
}

/** 仓库型来源（比 zipball 快）：只下真正要的文件。 */
export async function snowcatRepoSource(repo: SnowCatRepo = SNOWCAT_REPOS[0]): Promise<ComponentSource> {
  const base: ComponentSource = {
    id: 'snowcat',
    kind: 'github',
    label: `GitHub 仓库文件 · ${repo.owner}/${repo.repo}`,
    detail: '只下载 release-tools 里真正要的文件（比整包 zipball 快一个数量级）',
    available: false,
    latest: '',
    repo: { owner: repo.owner, repo: repo.repo, branch: repo.branch }
  };
  try {
    const raw = await probeRawReachable();
    if (!raw.ok) {
      base.reason = `raw.githubusercontent.com 连不上（${raw.message}）：本机网络到 raw 域名不通，`
        + '「按文件取」走不通，已自动改用整包源码包（codeload）——慢一些但能成';
      return base;
    }
    const tree = await repoTree(repo);
    const plan = planRepoFiles(tree);
    const mustHave = SNOWCAT_PAYLOAD.filter((f) => f.required && !f.isDir);
    const missing = mustHave.filter((f) => !plan.files.includes(f.from)).map((f) => f.from);
    if (missing.length > 0) {
      base.reason = `仓库里缺少必需文件：${missing.join('、')}（上游结构可能变了）`;
      return base;
    }
    base.available = true;
    base.latest = `${plan.files.length} 个文件 · ${(plan.totalBytes / 1048576).toFixed(1)} MB`;
    base.detail = `${repo.owner}/${repo.repo} · ${repo.branch} · ${repo.note ?? ''}`;
    base.reason = SNOWCAT_LICENSE_NOTE;
    return base;
  } catch (e) {
    base.reason = `无法访问 GitHub：${(e as Error).message}`;
    return base;
  }
}
