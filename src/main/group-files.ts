/**
 * P2-6 群文件（浏览 / 上传 / 下载 / 新建目录 / 重命名 / 删除）· 主进程编排层。
 *
 * ## 内核接口口径（实测 SnowCat 9.9.37-54395 / NapCatQQ）
 * -------------------------------------------------------------------------
 * - `get_group_root_files { group_id }` → **根目录**清单（注意：不能用
 *   `get_group_files_by_folder { folder_id: '0' }` 代替 —— 实测后者恒返回空）。
 * - `get_group_files_by_folder { group_id, folder_id }` → 子目录清单。
 * - `upload_group_file { group_id, file, name, folder_id? }` → 上传（file 是**本机绝对路径**）。
 * - `get_group_file_url { group_id, file_id }` → 下载直链。
 * - `create_group_file_folder { group_id, folder_name, parent_folder_id? }`
 * - `rename_group_file { group_id, file_id, new_name }`
 * - `delete_group_file { group_id, file_id }`
 * - `get_group_file_system_info { group_id }` → 容量（file_count / limit_count /
 *   used_space / total_space）。
 *
 * ## 返回结构（实测样本见 README 级注释下方「实测返回」段）
 * -------------------------------------------------------------------------
 * 根目录 / 子目录的 `data` 是 **两个并列数组**：`{ files: [...], folders: [...] }`。
 *   - file  条目：`{ group_id, file_id, file_name, busid, size, file_size, upload_time,
 *                   dead_time, modify_time, download_times, uploader, uploader_name }`
 *     —— **没有** `type` 字段，目录 / 文件是靠「在 files 数组还是在 folders 数组」区分的。
 *   - folder 条目：`{ group_id, folder_id, folder_name, parent_folder_id, ... }`
 * 别的内核可能把两者混在一个数组里用 `type: 'dir' | 'file'` 或 `is_dir` 布尔区分，
 * 所以归一化必须**同时**吃下这两种形态 —— 见 `normalizeGroupFiles`（纯函数，可审计）。
 *
 * ## 为什么要单独抽纯函数
 * -------------------------------------------------------------------------
 * `normalizeGroupFiles` / `normalizeGroupFileUrl` / `normalizeGroupCapacity` /
 * `safeGroupFileName` / `resolveGroupId` 都不依赖 electron，也不依赖网络，
 * 审计脚本可直接 require 编译产物做行为级断言。
 *
 * 本文件**刻意不 import electron**：动作调用只走 `debug-console.onebotCall`
 * （与 chat.ts 的 `callData` 同一套路），下载用 node 的 http/https。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import { onebotCall } from './debug-console';
import { parseActionResponse } from './chat-normalize';
import { logInfo, logWarn } from './log-tail';
import type { ChatActionResult, GroupFileItem, GroupFileListResult } from '../shared/types';

export type { GroupFileItem, GroupFileListResult };

/** 群文件本地落盘目录名（挂在 userData 下）。 */
export const GROUP_FILES_DIR = 'group-files';

/* ---------------------------- 归一化（纯函数） ---------------------------- */

function rec(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? v as Record<string, unknown> : {};
}

function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

/** 宽松取数字（number / 数字字符串都接受），取不到返回 null。 */
function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  return null;
}

/** 目录判定：优先显式布尔，其次 type 字符串，最后靠「有 folder_id 没 file_id」。 */
function detectDir(r: Record<string, unknown>): boolean {
  if (typeof r.is_dir === 'boolean') return r.is_dir;
  if (typeof r.isDir === 'boolean') return r.isDir;
  const t = str(r.type ?? r.file_type ?? r.folder_type).toLowerCase();
  if (t === 'dir' || t === 'folder' || t === 'directory') return true;
  if (t === 'file') return false;
  if (r.folder_id !== undefined && r.file_id === undefined) return true;
  return false;
}

/** 单个条目 → GroupFileItem；缺 id 或缺名字就丢弃（拿不到就没法操作）。 */
function toItem(r: Record<string, unknown>, dirHint: boolean): GroupFileItem | null {
  const id = str(r.file_id ?? r.folder_id ?? r.id ?? r.fileId ?? r.folderId).trim();
  const name = str(r.file_name ?? r.folder_name ?? r.name ?? r.filename ?? r.fileName).trim();
  if (!id || !name) return null;
  const isDir = dirHint || detectDir(r);
  const size = num(r.size ?? r.file_size ?? r.fileSize ?? r.filesize ?? r.total_size) ?? 0;
  const url = str(r.url ?? r.download_url ?? r.file_url ?? r.downloadUrl).trim();
  return { id, name, size, isDir, ...(url ? { url } : {}) };
}

/**
 * 把内核返回的目录清单归一化成 `GroupFileItem[]`（纯函数，审计脚本可直接 require）。
 *
 * 支持的输入形态：
 *   1. `{ files: [...], folders: [...] }`（本机实测形态，files/forders 分开两个数组）
 *   2. `{ items: [...] }` / `{ list: [...] }` / `{ file_list: [...] }`（混合数组）
 *   3. 裸数组 `[...]`（条目自带 `type: 'dir'` 或 `is_dir`）
 *   4. `{ data: { ... } }`（多包一层时）
 *   5. 单个条目对象
 *
 * 归一化规则：
 *   - id  = file_id | folder_id | id | fileId | folderId
 *   - name= file_name | folder_name | name | filename | fileName
 *   - size= size | file_size | fileSize | filesize | total_size（目录取 total_size）
 *   - isDir= 显式 is_dir/isDir > type=='dir'|'folder' > 「在 folders 数组里」> false
 *   - url = url | download_url | file_url | downloadUrl（可选，缺失就不给）
 *   - 缺 id 或缺名字的条目直接丢弃
 *   - 结果按「目录在前、文件名升序」排序
 */
export function normalizeGroupFiles(payload: unknown): GroupFileItem[] {
  const out: GroupFileItem[] = [];
  collectGroupFiles(payload, out, false);
  out.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  return out;
}

function collectGroupFiles(raw: unknown, out: GroupFileItem[], dirHint: boolean): void {
  if (Array.isArray(raw)) {
    for (const x of raw) collectGroupFiles(x, out, dirHint);
    return;
  }
  if (!raw || typeof raw !== 'object') return;
  const r = raw as Record<string, unknown>;

  const files = r.files ?? r.file_list ?? r.fileList;
  const folders = r.folders ?? r.folder_list ?? r.folderList;
  let handled = false;

  if (Array.isArray(files)) {
    handled = true;
    for (const f of files) collectGroupFiles(f, out, false);
  }
  if (Array.isArray(folders)) {
    handled = true;
    for (const f of folders) collectGroupFiles(f, out, true);
  }
  if (handled) return;

  const items = r.items ?? r.list;
  if (Array.isArray(items)) {
    for (const x of items) collectGroupFiles(x, out, dirHint);
    return;
  }
  if (r.data !== undefined && r.data !== null && typeof r.data === 'object') {
    collectGroupFiles(r.data, out, dirHint);
    return;
  }
  const item = toItem(r, dirHint);
  if (item) out.push(item);
}

/**
 * 从内核回包里挑出下载直链（纯函数）。
 * 常见字段名：`url` / `download_url` / `file_url` / `downloadUrl`，
 * 也可能包在 `data` / `result` / `file` 里。
 */
export function normalizeGroupFileUrl(payload: unknown): string | null {
  if (typeof payload === 'string') return payload.trim() ? payload.trim() : null;
  if (!payload || typeof payload !== 'object') return null;
  const r = rec(payload);
  for (const k of ['url', 'download_url', 'file_url', 'downloadUrl', 'fileUrl', 'link']) {
    const v = r[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  for (const k of ['data', 'result', 'file', 'info']) {
    const v = r[k];
    if (v && typeof v === 'object') {
      const got = normalizeGroupFileUrl(v);
      if (got) return got;
    }
  }
  return null;
}

/**
 * 归一化容量信息（纯函数）。实测字段：`used_space` / `total_space`。
 * 取不到就返回 undefined（界面不显示容量条，不算错误）。
 */
export function normalizeGroupCapacity(
  payload: unknown
): { used?: number; total?: number } | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const r = rec(payload);
  const used = num(r.used_space ?? r.usedSpace ?? r.used ?? r.total_used);
  const total = num(r.total_space ?? r.totalSpace ?? r.total ?? r.capacity ?? r.max_space);
  const out: { used?: number; total?: number } = {};
  if (used !== null) out.used = used;
  if (total !== null) out.total = total;
  return Object.keys(out).length ? out : undefined;
}

/**
 * 会话键 → 群号。接受 `group:123` 与裸 `123` 两种写法。
 * 私聊（`private:123`）与其他非法写法一律返回 null（上层据此给中文拒绝原因）。
 */
export function resolveGroupId(convKey: string): number | null {
  const s = String(convKey ?? '').trim();
  const m = /^(?:group:)?(\d+)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** 安全文件名：去路径分隔符与 Windows 非法字符，防目录穿越。 */
export function safeGroupFileName(name: string): string {
  const raw = String(name ?? '').replace(/\\/g, '/');
  const base = path.basename(raw);
  const cleaned = base.replace(/[/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'file';
  return cleaned.slice(0, 180);
}

/** 内核回包原因太长时截断（内核有时会回一整页堆栈）。 */
export function briefReason(reason: string, max = 180): string {
  const first = String(reason ?? '').split('\n')[0].trim();
  if (!first) return '未知原因';
  return first.length > max ? `${first.slice(0, max)}…` : first;
}

/* ---------------------------- HTTP 调用封装 ---------------------------- */

/**
 * 调 onebotCall 并解析出 data 段（与 chat.ts 的 `callData` 同一套判定逻辑）。
 * 这里不 import chat.ts：那个模块依赖 electron 的 dialog，会让本文件无法被审计脚本直接 require。
 */
async function callData(
  botId: string, action: string, params: Record<string, unknown>
): Promise<{ ok: boolean; data?: unknown; reason?: string }> {
  const r = await onebotCall(botId, action, params);
  const fallback = r.reason ?? `HTTP ${r.status ?? '无响应'}`;
  return parseActionResponse(r.body ?? '', r.ok, fallback, action);
}

/* ---------------------------- 本地落盘目录 ---------------------------- */

/** 群文件下载目录（由 initGroupFiles 注入 userData 后计算）。 */
let filesDir = '';

export function initGroupFiles(userDataDir: string): void {
  filesDir = path.join(userDataDir, GROUP_FILES_DIR);
  logInfo(`群文件：本地下载目录 ${filesDir}`);
}

export function groupFilesDir(): string {
  return filesDir;
}

/* ---------------------------- 群文件操作 ---------------------------- */

/** 会话不是群聊时的中文拒绝原因。 */
function rejectReason(convKey: string): string {
  const s = String(convKey ?? '').trim();
  if (s.startsWith('private:')) return '群文件仅支持群聊会话，私聊不支持群文件';
  return '群文件仅支持群聊会话（会话标识非法）';
}

/**
 * 列出某个目录下的群文件。
 * @param folderId 不传 / '0' 表示根目录（走 get_group_root_files）
 */
export async function groupFilesList(
  botId: string, convKey: string, folderId?: string
): Promise<GroupFileListResult> {
  const groupId = resolveGroupId(convKey);
  if (groupId === null) return { ok: false, reason: rejectReason(convKey), items: [] };

  const fid = String(folderId ?? '').trim();
  const isRoot = !fid || fid === '0';
  const action = isRoot ? 'get_group_root_files' : 'get_group_files_by_folder';
  const params: Record<string, unknown> = isRoot
    ? { group_id: groupId }
    : { group_id: groupId, folder_id: fid };

  const r = await callData(botId, action, params);
  if (!r.ok) {
    const why = briefReason(r.reason ?? '未知原因');
    logWarn(`读取群文件失败（${action}）：${why}`);
    return { ok: false, reason: `读取群文件失败：${why}`, items: [] };
  }
  const items = normalizeGroupFiles(r.data);
  const capacity = await fetchCapacity(botId, groupId);
  return { ok: true, items, ...(capacity ? { capacity } : {}) };
}

/** 容量信息（读不到不算失败）。 */
async function fetchCapacity(
  botId: string, groupId: number
): Promise<{ used?: number; total?: number } | undefined> {
  const r = await callData(botId, 'get_group_file_system_info', { group_id: groupId });
  if (!r.ok) return undefined;
  return normalizeGroupCapacity(r.data);
}

/** 上传本机文件到群文件。filePath 必须是**本机绝对路径**（内核自己去读）。 */
export async function groupFilesUpload(
  botId: string, convKey: string, filePath: string, name: string, folderId?: string
): Promise<ChatActionResult> {
  const groupId = resolveGroupId(convKey);
  if (groupId === null) return { ok: false, reason: rejectReason(convKey) };
  const file = String(filePath ?? '').trim();
  if (!file) return { ok: false, reason: '没有选择要上传的文件' };
  const uploadName = safeGroupFileName(name || path.basename(file));
  const params: Record<string, unknown> = { group_id: groupId, file, name: uploadName };
  const fid = String(folderId ?? '').trim();
  if (fid && fid !== '0') params.folder_id = fid;

  const r = await callData(botId, 'upload_group_file', params);
  if (!r.ok) {
    const why = briefReason(r.reason ?? '未知原因');
    logWarn(`群文件上传失败：${why}`);
    return { ok: false, reason: `群文件上传失败：${why}` };
  }
  logInfo(`群文件上传成功：群 ${groupId} → ${uploadName}`);
  return { ok: true };
}

/** 新建目录。 */
export async function groupFilesCreateFolder(
  botId: string, convKey: string, name: string, parentFolderId?: string
): Promise<ChatActionResult> {
  const groupId = resolveGroupId(convKey);
  if (groupId === null) return { ok: false, reason: rejectReason(convKey) };
  const folderName = safeGroupFileName(name);
  if (!folderName || folderName === 'file') return { ok: false, reason: '目录名不能为空' };
  const params: Record<string, unknown> = { group_id: groupId, folder_name: folderName };
  const parent = String(parentFolderId ?? '').trim();
  if (parent && parent !== '0') params.parent_folder_id = parent;

  const r = await callData(botId, 'create_group_file_folder', params);
  if (!r.ok) {
    const why = briefReason(r.reason ?? '未知原因');
    logWarn(`新建群文件目录失败：${why}`);
    return { ok: false, reason: `新建目录失败：${why}` };
  }
  return { ok: true };
}

/** 重命名（文件 / 目录都走这个接口）。 */
export async function groupFilesRename(
  botId: string, convKey: string, fileId: string, newName: string
): Promise<ChatActionResult> {
  const groupId = resolveGroupId(convKey);
  if (groupId === null) return { ok: false, reason: rejectReason(convKey) };
  const id = String(fileId ?? '').trim();
  if (!id) return { ok: false, reason: '文件 ID 为空' };
  const name = safeGroupFileName(newName);
  if (!name || name === 'file') return { ok: false, reason: '新名字不能为空' };

  const r = await callData(botId, 'rename_group_file', { group_id: groupId, file_id: id, new_name: name });
  if (!r.ok) {
    const why = briefReason(r.reason ?? '未知原因');
    logWarn(`重命名群文件失败：${why}`);
    return { ok: false, reason: `重命名失败：${why}` };
  }
  return { ok: true };
}

/** 删除（文件 / 目录都走这个接口）。 */
export async function groupFilesDelete(
  botId: string, convId: string, fileId: string
): Promise<ChatActionResult> {
  const groupId = resolveGroupId(convId);
  if (groupId === null) return { ok: false, reason: rejectReason(convId) };
  const id = String(fileId ?? '').trim();
  if (!id) return { ok: false, reason: '文件 ID 为空' };

  const r = await callData(botId, 'delete_group_file', { group_id: groupId, file_id: id });
  if (!r.ok) {
    const why = briefReason(r.reason ?? '未知原因');
    logWarn(`删除群文件失败：${why}`);
    return { ok: false, reason: `删除失败：${why}` };
  }
  return { ok: true };
}

/** 下载到本地：先取直链，再落盘到 `<userData>/group-files/`。 */
export async function groupFilesDownload(
  botId: string, convKey: string, item: GroupFileItem
): Promise<{ ok: boolean; reason?: string; savedPath?: string; bytes?: number }> {
  const groupId = resolveGroupId(convKey);
  if (groupId === null) return { ok: false, reason: rejectReason(convKey) };
  if (!item || !item.id) return { ok: false, reason: '文件 ID 为空' };
  if (item.isDir) return { ok: false, reason: '目录不能下载' };
  if (!filesDir) return { ok: false, reason: '群文件存储目录尚未初始化' };

  let url = item.url ?? '';
  if (!url) {
    const r = await callData(botId, 'get_group_file_url', { group_id: groupId, file_id: item.id });
    if (!r.ok) {
      const why = briefReason(r.reason ?? '未知原因');
      logWarn(`取群文件下载地址失败：${why}`);
      return { ok: false, reason: `取下载地址失败：${why}` };
    }
    url = normalizeGroupFileUrl(r.data) ?? '';
  }
  if (!url) return { ok: false, reason: '内核没有返回群文件下载地址' };

  const safe = safeGroupFileName(item.name || item.id);
  try {
    fs.mkdirSync(filesDir, { recursive: true });
    let target = path.join(filesDir, safe);
    let i = 1;
    while (fs.existsSync(target)) {
      const ext = path.extname(safe);
      const stem = safe.slice(0, safe.length - ext.length);
      target = path.join(filesDir, `${stem}-${i}${ext}`);
      i += 1;
    }
    const bytes = await downloadToFile(url, target);
    logInfo(`群文件已下载：${item.name} → ${target}（${bytes} 字节）`);
    return { ok: true, savedPath: target, bytes };
  } catch (e) {
    const msg = (e as Error).message;
    logWarn(`群文件下载失败：${msg}`);
    return { ok: false, reason: `下载失败：${msg}` };
  }
}

/** HTTP(S) GET 下载到文件（跟随重定向，最多 5 跳）。 */
function downloadToFile(url: string, target: string, redirects = 5): Promise<number> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.request(url, { method: 'GET', headers: { 'User-Agent': 'SnowCatQQ-Desktop/1.0' } }, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) { reject(new Error('重定向次数过多')); return; }
        const next = new URL(res.headers.location, url).toString();
        downloadToFile(next, target, redirects - 1).then(resolve, reject);
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`下载失败（HTTP ${status}）`));
        return;
      }
      const out = fs.createWriteStream(target);
      let bytes = 0;
      res.on('data', (c: Buffer) => { bytes += c.length; });
      res.on('error', (e) => { out.destroy(); reject(e); });
      out.on('error', (e) => reject(e));
      out.on('finish', () => resolve(bytes));
      res.pipe(out);
    });
    req.on('error', reject);
    req.setTimeout(60_000, () => { req.destroy(new Error('下载超时（60s）')); });
    req.end();
  });
}
