/**
 * P2-5 聊天媒体（收到的语音 / 大图）· 主进程取媒体层。
 *
 * ## 为什么要有这一层
 * -------------------
 * 渲染层不能直接读本机文件（Electron 安全模型 + 渲染层拿不到可靠的绝对路径），
 * 也不能把内核给的远程直链原样塞进 `<img src>` / `<audio src>`
 * （CSP `img-src`/`media-src` 限制 + 腾讯多媒体直链带 rkey 有效期）。
 * 所以：**主进程把媒体取回本机 → 转成 dataURL → 交给渲染层**。
 *
 * ## 内核返回的消息段口径（实测 SnowCat 9.9.37 / NapCatQQ 4.18.x）
 * ---------------------------------------------------------------
 * - 图片段：`{ type:'image', data:{ file:'37527C2D....jpg', url:'https://multimedia.nt.qq.com.cn/download?appid=..&rkey=..' } }`
 *   - `url` 是 https 直链（带有效期，可能 302 到 CDN）
 *   - `file` **有时是裸文件名，有时是本机绝对路径**
 * - 语音段：`{ type:'record', data:{ file:'...', url:'https://...silk?...' } }`
 *   - NapCat 常见是 **silk**，浏览器不能直接播
 *   - NapCat 也可能已经转成 mp3（`file` 指向本地 .mp3，或 url 指向 .mp3）
 *
 * ## 安全边界（硬约束）
 * --------------------
 * 1. 只接受 **http(s) 直链** 或 **本机绝对路径**；`file://` / `data:` 等一律拒绝。
 * 2. 本机路径必须落在 **允许的根目录** 内（userData / Bot runtimeRoot / 内核缓存目录），
 *    判定用 `path.resolve` 后的 `path.relative` 前缀比较，**`..` 穿越会被拒**。
 *    —— 渲染层借这个通道读任意文件（`C:\Users\x\...`、浏览器 Cookie 等）是主要风险面。
 * 3. 远程下载有 **30s 超时** 与 **大小上限**（图片 20MB / 音频 30MB），超限中止并删临时文件。
 * 4. **不把 dataURL 常驻内存**（会涨内存），每次读盘重新编码。
 *
 * ## 零 electron 依赖
 * -------------------
 * 不 import `electron`，可被审计脚本 `require('dist/main/chat-media.js')` 直接做行为级真测。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type { Stats } from 'node:fs';

/* ============================== 常量 ============================== */

/** 落盘目录名（挂在 userData 下）。 */
export const MEDIA_DIR_NAME = 'chat-media';

/** 图片大小上限 20MB。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 音频大小上限 30MB。 */
export const MAX_AUDIO_BYTES = 30 * 1024 * 1024;

/** 远程下载超时 30s。 */
export const DOWNLOAD_TIMEOUT_MS = 30_000;

/** 远程下载最大重定向次数。 */
export const MAX_REDIRECTS = 5;

/** 找不到 ffmpeg 时对外的**统一**原因文案（不静默失败）。 */
export const NO_FFMPEG_REASON =
  '没有 ffmpeg，无法把语音转成浏览器能播的格式（装一个 ffmpeg 并加入 PATH 即可）';

/* ============================== 状态 ============================== */

let userDataDir = '';
let allowedRoots: string[] = [];
let mediaDirPath = '';

/* ============================== 类型 ============================== */

export interface ChatMediaResult {
  ok: boolean;
  reason?: string;
  /** dataURL（image/* 或 audio/*），可直接给 <img src> / <audio src> */
  dataUrl?: string;
  /** 媒体类型：'image' | 'audio' */
  kind?: 'image' | 'audio';
  /** 字节数 */
  bytes?: number;
  /** 文件名（下载落盘时用） */
  name?: string;
}

/* ============================== 初始化 ============================== */

/**
 * 初始化：注入 userData 与**允许读取的根目录**。
 *
 * @param userDataDirIn Electron `app.getPath('userData')`
 * @param allowedRoots 允许的本机根目录白名单，例如：
 *   - `<runtimeRoot>`（Bot 运行时根目录）
 *   - `<runtimeRoot>/cache`、`<runtimeRoot>/temp`（内核图片/语音缓存）
 *   - `<runtimeRoot>/data`
 *   userData 永远自动加入白名单（媒体缓存自己就落在这里）。
 *
 * 未初始化时：任何取媒体请求都失败（白名单为空 = 一律拒绝），fail-closed。
 */
export function initChatMedia(userDataDirIn: string, roots: string[] = []): void {
  const raw = String(userDataDirIn ?? '').trim();
  userDataDir = raw ? path.resolve(raw) : '';
  const list = (roots ?? [])
    .map((r) => String(r ?? '').trim())
    .filter((r) => r.length > 0);
  if (userDataDir) list.unshift(userDataDir);
  allowedRoots = [];
  for (const r of list) {
    const resolved = path.resolve(r);
    if (!allowedRoots.includes(resolved)) allowedRoots.push(resolved);
  }
  mediaDirPath = userDataDir ? path.join(userDataDir, MEDIA_DIR_NAME) : '';
  if (mediaDirPath) {
    try { fs.mkdirSync(mediaDirPath, { recursive: true }); } catch { /* ignore */ }
  }
}

/** 媒体落盘目录（`<userData>/chat-media`）；未初始化时返回空串。 */
export function chatMediaDir(): string {
  return mediaDirPath;
}

/** 当前允许读取的根目录（已 resolve）。 */
export function chatMediaAllowedRoots(): string[] {
  return allowedRoots.slice();
}

/**
 * 内核缓存目录候选（`<runtimeRoot>` 下的常见子目录）。
 *
 * 只是**候选**：主进程应把实际存在的目录连同 runtimeRoot 一起传给 initChatMedia。
 * 这里给一份省心默认值，避免每个 Bot 都要手工枚举。
 */
export function defaultKernelCacheDirs(runtimeRoot: string): string[] {
  const root = String(runtimeRoot ?? '').trim();
  if (!root) return [];
  const base = path.resolve(root);
  return [
    path.join(base, 'cache'),
    path.join(base, 'cache', 'temp'),
    path.join(base, 'cache', 'image'),
    path.join(base, 'cache', 'record'),
    path.join(base, 'temp'),
    path.join(base, 'data'),
    path.join(base, 'data', 'Cache')
  ];
}

/* ============================== 路径白名单 ============================== */

/**
 * target 是否在 root 之内。
 *
 * 用 `path.relative` 而不是字符串 `startsWith`：
 * - `C:\foo` 与 `C:\foobar` 不会被误判为同一个目录（startsWith 会误判）
 * - `C:\foo\..\..\Windows` 相对后是 `..\..\Windows` → 拒绝（防 `..` 穿越）
 * - `path.resolve` 已经把 `.` / `..` 规范化了
 */
function isInsideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  if (rel === '..') return false;
  if (rel.startsWith('..' + path.sep)) return false;
  return true;
}

/** 该本机路径是否在允许的根目录白名单内。 */
export function isPathAllowed(p: string): boolean {
  const s = String(p ?? '').trim();
  if (!s) return false;
  let resolved: string;
  try { resolved = path.resolve(s); } catch { return false; }
  return allowedRoots.some((root) => isInsideRoot(root, resolved));
}

/* ============================== MIME ============================== */

/** 扩展名 → mime。 */
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
  '.webm': 'audio/webm',
  '.silk': 'audio/silk',
  '.amr': 'audio/amr'
};

/** content-type → 扩展名（下载落盘时用来保住扩展名，mime 才有据可依）。 */
const EXT_BY_CT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/flac': '.flac',
  'audio/webm': '.webm',
  'audio/silk': '.silk',
  'audio/x-silk': '.silk',
  'audio/amr': '.amr'
};

/** 浏览器能直接播的 audio mime。 */
const PLAYABLE_AUDIO_MIME = new Set([
  'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/x-wav',
  'audio/ogg', 'audio/webm', 'audio/flac'
]);

/** 魔数嗅探（扩展名不认识时兜底）。 */
function sniffMime(buf: Buffer): string | undefined {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 6 && buf.slice(0, 6).toString('latin1').startsWith('GIF8')) return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 2 && buf.slice(0, 2).toString('latin1') === 'BM') return 'image/bmp';
  if (buf.length >= 3 && buf.slice(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  if (buf.length >= 4 && buf.slice(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WAVE') return 'audio/wav';
  if (buf.length >= 12 && buf.slice(4, 8).toString('latin1') === 'ftyp') return 'audio/mp4';
  if (buf.length >= 2 && buf[0] === 0x02 && buf[1] <= 0x20) return 'audio/silk';
  return undefined;
}

/**
 * 推断 mime：**魔数优先**，其次扩展名。
 *
 * 为什么魔数优先：内核给的 `file` 名扩展名经常对不上真实内容
 * （NapCat 常见 `37527C2D.jpg` 实际是 PNG）。扩展名会给出错的 mime，
 * 渲染层按错 mime 渲染会白图/不播。
 *
 * @param filePath 文件路径（只取扩展名）
 * @param bytes 文件内容（可选，嗅探用）
 */
export function detectMime(filePath: string, bytes?: Buffer): string {
  if (bytes && bytes.length > 0) {
    const sniffed = sniffMime(bytes);
    if (sniffed) return sniffed;
  }
  const ext = path.extname(String(filePath ?? '')).toLowerCase();
  const byExt = MIME_BY_EXT[ext];
  if (byExt) return byExt;
  return 'application/octet-stream';
}

/** 该音频格式浏览器能不能直接播（不能则需要 ffmpeg 转 mp3）。 */
export function isBrowserPlayableAudio(filePath: string): boolean {
  const ext = path.extname(String(filePath ?? '')).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (mime) return PLAYABLE_AUDIO_MIME.has(mime);
  return false;
}

/* ============================== 消息段挑源 ============================== */

/**
 * 从内核消息段的 data 里挑出可用的媒体地址。
 *
 * 优先级：
 * 1. `file` 是**本机绝对路径** → 用它（最稳，不受直链有效期影响）
 * 2. `file` 本身是 http(s) 直链 → 用它
 * 3. `url` 是 http(s) 直链 → 用它
 * 4. `file` 是裸文件名 → 在允许的根目录（内核缓存目录）里找同名文件
 *
 * 找不到返回 undefined（调用方应如实告诉用户「这段媒体取不到」）。
 */
export function pickMediaSource(data: Record<string, unknown> | undefined): string | undefined {
  const d = (data ?? {}) as Record<string, unknown>;
  const file = typeof d.file === 'string' ? d.file.trim() : '';
  const url = typeof d.url === 'string' ? d.url.trim() : '';

  if (file) {
    if (path.isAbsolute(file)) return file;
    if (/^https?:\/\//i.test(file)) return file;
  }
  if (url && /^https?:\/\//i.test(url)) return url;
  if (file) {
    const found = findByBaseName(file);
    if (found) return found;
  }
  return undefined;
}

/** 在允许的根目录里按文件名找（只找文件本身，不递归太深）。 */
function findByBaseName(name: string): string | undefined {
  const base = path.basename(name.replace(/[\\/]+$/, ''));
  if (!base || base === '.' || base === '..') return undefined;
  for (const root of allowedRoots) {
    const direct = path.join(root, base);
    if (isInsideRoot(root, direct) && isFile(direct)) return direct;
    const nested = path.join(root, 'cache', base);
    if (isInsideRoot(root, nested) && isFile(nested)) return nested;
  }
  return undefined;
}

function isFile(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/* ============================== 取媒体主入口 ============================== */

/**
 * 取媒体并转成 dataURL。
 *
 * @param input 本机绝对路径 或 http(s) 直链
 * @param kind  'image' | 'audio'
 */
export async function fetchChatMedia(input: string, kind: 'image' | 'audio'): Promise<ChatMediaResult> {
  const src = String(input ?? '').trim();
  if (!src) return { ok: false, reason: '没有媒体地址' };
  if (!mediaDirPath) return { ok: false, reason: '聊天媒体模块尚未初始化' };

  if (/^https?:\/\//i.test(src)) return fetchRemote(src, kind);

  // 其它协议（file:// / data: / ftp: …）→ 直接拒绝。
  // 注意 Windows 盘符 `C:\...` 也会匹配 `^([a-z][a-z0-9+.-]*):`，要排除。
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(src);
  if (scheme && !/^https?$/i.test(scheme[1]) && !/^[a-z]:[\\/]/i.test(src)) {
    return { ok: false, reason: `不支持的地址协议（只允许 http(s) 直链或本机绝对路径）：${scheme[1]}` };
  }

  return fetchLocal(src, kind);
}

/** 本机路径 → dataURL。 */
async function fetchLocal(src: string, kind: 'image' | 'audio'): Promise<ChatMediaResult> {
  let resolved: string;
  try { resolved = path.resolve(src); } catch {
    return { ok: false, reason: '路径不合法' };
  }
  if (!isPathAllowed(resolved)) {
    return { ok: false, reason: '路径不在允许的目录范围内（userData / Bot 运行时目录 / 内核缓存目录）' };
  }
  let st: Stats;
  try { st = fs.statSync(resolved); } catch {
    return { ok: false, reason: '文件不存在' };
  }
  if (!st.isFile()) return { ok: false, reason: '不是一个文件' };
  const limit = kind === 'image' ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
  if (st.size > limit) {
    return { ok: false, reason: `文件过大（${(st.size / 1048576).toFixed(1)} MB），上限 ${Math.round(limit / 1048576)}MB` };
  }
  return readAsDataUrl(resolved, kind);
}

/** 远程直链 → 下载 → dataURL。 */
async function fetchRemote(url: string, kind: 'image' | 'audio'): Promise<ChatMediaResult> {
  const limit = kind === 'image' ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
  const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 20);

  // 命中磁盘缓存 → 直接读盘（不重复下载）
  const cached = findCached(hash);
  if (cached) {
    const st = fs.statSync(cached);
    if (st.size <= limit) return readAsDataUrl(cached, kind);
    try { fs.unlinkSync(cached); } catch { /* ignore */ }
  }

  const dir = path.join(mediaDirPath, 'remote');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  const tmp = path.join(dir, `${hash}.part`);

  let outcome: { contentType: string; bytes: number };
  try {
    outcome = await downloadTo(url, tmp, limit, 0);
  } catch (e) {
    await safeUnlink(tmp);
    return { ok: false, reason: `下载失败：${(e as Error).message}` };
  }

  const ext = extForDownload(url, outcome.contentType);
  const target = path.join(dir, `${hash}${ext}`);
  try {
    if (fs.existsSync(target)) {
      // 同名同大小 → 直接丢弃临时文件，复用已缓存的（不重复下载到磁盘）
      await safeUnlink(tmp);
    } else {
      fs.renameSync(tmp, target);
    }
  } catch (e) {
    await safeUnlink(tmp);
    return { ok: false, reason: `保存媒体失败：${(e as Error).message}` };
  }

  return readAsDataUrl(target, kind);
}

/**
 * 删临时文件（带重试）。
 *
 * Windows 上写流刚被 destroy 时句柄可能还没关，unlinkSync 会报 EPERM/EBUSY，
 * 所以重试几次，别把 .part 残留在磁盘上。
 */
async function safeUnlink(p: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
      return;
    } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** 按 hash 前缀找已下载的缓存文件。 */
function findCached(hash: string): string | undefined {
  const dir = path.join(mediaDirPath, 'remote');
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return undefined; }
  for (const n of names) {
    if (!n.startsWith(hash)) continue;
    if (n.endsWith('.part')) continue;
    const full = path.join(dir, n);
    if (isFile(full)) return full;
  }
  return undefined;
}

/** 下载落盘时用什么扩展名：优先 content-type，其次 URL 路径。 */
function extForDownload(url: string, contentType: string): string {
  const ct = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (ct && EXT_BY_CT[ct]) return EXT_BY_CT[ct];
  try {
    const u = new URL(url);
    const ext = path.extname(u.pathname).toLowerCase();
    if (MIME_BY_EXT[ext]) return ext;
  } catch { /* ignore */ }
  return '';
}

/** 下载（带重定向 / 超时 / 大小上限），落到 destTmp。 */
function downloadTo(
  url: string, destTmp: string, limit: number, redirects: number
): Promise<{ contentType: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = (v: { contentType: string; bytes: number }): void => {
      if (settled) return; settled = true; resolve(v);
    };
    const fail = (e: Error): void => {
      if (settled) return; settled = true; reject(e);
    };

    let u: URL;
    try { u = new URL(url); } catch {
      fail(new Error(`地址不合法：${url}`)); return;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      fail(new Error(`不支持的协议：${u.protocol}`)); return;
    }

    const options: http.RequestOptions = {
      headers: { 'User-Agent': 'SnowCatQQ-Desktop', Accept: '*/*' }
    };
    const onRes = (res: http.IncomingMessage): void => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects >= MAX_REDIRECTS) { fail(new Error('重定向次数过多')); return; }
        let next: string;
        try { next = new URL(res.headers.location, url).toString(); }
        catch { fail(new Error('重定向地址不合法')); return; }
        downloadTo(next, destTmp, limit, redirects + 1).then(ok, fail);
        return;
      }
      if (status !== 200 && status !== 206) {
        res.resume();
        fail(new Error(`HTTP ${status}`));
        return;
      }
      const declared = Number(res.headers['content-length'] ?? 0);
      if (declared > limit) {
        // 先 settle 再 destroy：destroy 会同步触发 'aborted'，
        // 否则 '连接被中断' 会抢在「超限」原因前面返回给用户。
        fail(new Error(`文件过大（${(declared / 1048576).toFixed(1)} MB），上限 ${Math.round(limit / 1048576)}MB`));
        res.destroy();
        return;
      }
      const contentType = String(res.headers['content-type'] ?? '');
      const out = fs.createWriteStream(destTmp);
      let got = 0;
      res.on('data', (chunk: Buffer) => {
        got += chunk.length;
        if (got > limit) {
          fail(new Error(`文件超过 ${Math.round(limit / 1048576)}MB 上限`));
          res.destroy();
          out.destroy();
          return;
        }
        out.write(chunk);
      });
      out.on('error', (e: Error) => { res.destroy(); fail(e); });
      res.on('error', (e: Error) => { out.destroy(); fail(e); });
      res.on('aborted', () => { out.destroy(); fail(new Error('连接被中断')); });
      res.on('end', () => { out.end(() => ok({ contentType, bytes: got })); });
    };

    const req = u.protocol === 'https:'
      ? https.get(url, options, onRes)
      : http.get(url, options, onRes);

    // 整体超时（30s）—— socket 空闲超时之外的兜底
    const timer = setTimeout(() => {
      try { req.destroy(new Error(`下载超时（${Math.round(DOWNLOAD_TIMEOUT_MS / 1000)}s）`)); } catch { /* ignore */ }
    }, DOWNLOAD_TIMEOUT_MS);

    req.on('close', () => { clearTimeout(timer); });
    req.on('error', (e: Error) => { clearTimeout(timer); fail(e); });
  });
}

/* ============================== 读盘 → dataURL ============================== */

/**
 * 读文件 → （必要时转码）→ dataURL。
 *
 * 音频若不是浏览器能播的格式（silk / amr），先走 ffmpeg 转 mp3；
 * 已经是 mp3/m4a/wav 等则**不调用 ffmpeg**。
 */
async function readAsDataUrl(file: string, kind: 'image' | 'audio'): Promise<ChatMediaResult> {
  let buf: Buffer;
  try { buf = fs.readFileSync(file); } catch (e) {
    return { ok: false, reason: `读取文件失败：${(e as Error).message}` };
  }
  if (buf.length === 0) return { ok: false, reason: '媒体文件是空的' };

  let mime = detectMime(file, buf);
  let target = file;

  if (kind === 'audio' && !PLAYABLE_AUDIO_MIME.has(mime)) {
    const conv = await convertSilkToMp3(file);
    if (!conv.ok || !conv.path) {
      return { ok: false, reason: conv.reason ?? '语音转码失败' };
    }
    target = conv.path;
    try { buf = fs.readFileSync(target); } catch (e) {
      return { ok: false, reason: `读取转码结果失败：${(e as Error).message}` };
    }
    mime = detectMime(target, buf);
  }

  return {
    ok: true,
    dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
    kind,
    bytes: buf.length,
    name: path.basename(target)
  };
}

/* ============================== ffmpeg / silk → mp3 ============================== */

/**
 * 找本机 ffmpeg。
 *
 * 查找顺序：
 * 1. 环境变量 `SNOWCAT_FFMPEG`（显式指定，最高优先级）
 * 2. 应用同目录 / 同目录 ffmpeg\bin
 * 3. 常见安装位置（`C:\Program Files\ffmpeg\bin\ffmpeg.exe` 等）
 * 4. PATH 里的各个目录
 */
export function findFfmpeg(): string | undefined {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates: string[] = [];

  const env = String(process.env.SNOWCAT_FFMPEG ?? '').trim();
  if (env) candidates.push(env);

  const appDir = path.dirname(process.execPath);
  candidates.push(path.join(appDir, exeName));
  candidates.push(path.join(appDir, 'ffmpeg', 'bin', exeName));
  candidates.push(path.join(appDir, 'resources', 'ffmpeg', 'bin', exeName));

  if (process.platform === 'win32') {
    candidates.push('C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe');
    candidates.push('C:\\Program Files (x86)\\ffmpeg\\bin\\ffmpeg.exe');
    const drive = String(process.env.SystemDrive ?? 'C:');
    candidates.push(path.join(`${drive}\\`, 'ffmpeg', 'bin', 'ffmpeg.exe'));
  }

  const pathEnv = String(process.env.PATH ?? '');
  for (const dir of pathEnv.split(path.delimiter)) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (!d) continue;
    candidates.push(path.join(d, exeName));
  }

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch { /* ignore */ }
  }
  return undefined;
}

/**
 * 把 .silk（或其它浏览器不能播的音频）转成 mp3。
 *
 * 参数用 NapCat 官方推荐的一组：`ffmpeg -i in.silk -ar 44100 -ac 1 out.mp3`。
 * 找不到 ffmpeg 时**如实返回失败原因**（不静默失败）。
 *
 * @param silkPath 输入音频路径
 * @param outDir   输出目录（默认 `<userData>/chat-media/converted`）
 */
export async function convertSilkToMp3(
  silkPath: string, outDir?: string
): Promise<{ ok: boolean; reason?: string; path?: string }> {
  const input = String(silkPath ?? '').trim();
  if (!input) return { ok: false, reason: '没有语音文件路径' };

  // 已初始化时，输入也必须落在允许目录内（避免这个函数变成任意文件读取通道）
  if (allowedRoots.length > 0 && !isPathAllowed(input)) {
    return { ok: false, reason: '路径不在允许的目录范围内（userData / Bot 运行时目录 / 内核缓存目录）' };
  }
  if (!isFile(input)) return { ok: false, reason: '语音文件不存在' };

  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return { ok: false, reason: NO_FFMPEG_REASON };

  const dir = outDir
    ? path.resolve(outDir)
    : (mediaDirPath ? path.join(mediaDirPath, 'converted') : path.join(os.tmpdir(), 'snowcat-chat-media'));
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
    return { ok: false, reason: `创建转码目录失败：${(e as Error).message}` };
  }

  const ext = path.extname(input);
  const stem = path.basename(input, ext).replace(/[^\w.-]+/g, '_') || 'voice';
  const out = path.join(dir, `${stem}.mp3`);
  const args = ['-y', '-i', input, '-ar', '44100', '-ac', '1', out];

  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: { ok: boolean; reason?: string; path?: string }): void => {
      if (settled) return; settled = true; resolve(r);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(ffmpeg, args, { windowsHide: true });
    } catch (e) {
      finish({ ok: false, reason: `无法启动 ffmpeg：${(e as Error).message}` });
      return;
    }

    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.stdout?.resume();

    // 命令不存在（ENOENT）抛在 child 的 'error' 事件上；
    // 不监听会让整个应用崩掉（本项目已踩过两次），必须监听。
    child.on('error', (e: Error) => {
      finish({ ok: false, reason: `无法启动 ffmpeg：${e.message}` });
    });
    child.on('close', (code: number | null) => {
      if (code === 0 && isFile(out)) {
        finish({ ok: true, path: out });
        return;
      }
      const tail = stderr.trim().split(/\r?\n/).slice(-3).join(' / ').slice(0, 400);
      finish({ ok: false, reason: `ffmpeg 转码失败（退出码 ${code ?? '未知'}）${tail ? `：${tail}` : ''}` });
    });
  });
}
