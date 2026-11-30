/**
 * P2-4 聊天附件（发图 / 发文件）· 纯逻辑层。
 *
 * 零 electron 依赖：可被审计脚本直接 require 做行为级真测。
 *
 * ## 内核接口口径（实测 SnowCat 9.9.37-54395 / NapCatQQ 4.18.28）
 * ---------------------------------------------------------------
 * - **图片**：走 `send_msg` 的 message 数组里的 `{type:'image', data:{file}}`。
 *   `file` 传本机绝对路径即可（内核自己去读文件）。
 * - **普通文件**：走 `upload_group_file`（群）/ `upload_private_file`（私），
 *   参数是**本机绝对路径** + 文件名。NapCat 侧对应
 *   `GoCQHTTP_UploadGroupFile` / `GOCQHTTP_UploadPrivateFile`。
 * - 两者都要求**内核进程与底座同用户**（同机部署时天然满足）。
 *
 * ## 为什么附件要落盘
 * -------------------
 * 渲染层的拖拽/粘贴拿到的是浏览器 File 对象，拿不到可靠的绝对路径
 * （Electron 32 起 `File.path` 已移除）。所以附件先由主进程落盘到
 * `<userData>/chat-uploads/`，再以路径形式交给内核 —— 一条路径口径，不搞两套。
 */
import path from 'node:path';
import fs from 'node:fs';
import type { ChatAttachment, ChatAttachmentCheck } from '../shared/types';

/** 图片扩展名白名单（决定「发图片」还是「发文件」）。 */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'];

/** 单个附件大小上限（图片 20MB / 普通文件 100MB）。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

/** 附件落盘目录名（挂在 userData 下）。 */
export const UPLOAD_DIR_NAME = 'chat-uploads';

/** 扩展名 → 附件类型。 */
export function classifyAttachment(name: string): 'image' | 'file' {
  const ext = path.extname(String(name ?? '')).toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext) ? 'image' : 'file';
}

/**
 * 校验一个待入草稿的附件（纯逻辑，可审计）。
 * @param name  文件名
 * @param size  字节数
 */
export function checkAttachment(name: string, size: number): ChatAttachmentCheck {
  const n = String(name ?? '').trim();
  if (!n) return { ok: false, reason: '附件没有文件名' };
  if (path.basename(n) !== n) return { ok: false, reason: '文件名不能包含路径分隔符' };
  const kind = classifyAttachment(n);
  const limit = kind === 'image' ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (!Number.isFinite(size) || size <= 0) return { ok: false, reason: '附件是空文件' };
  if (size > limit) {
    return { ok: false, reason: `附件过大：${kind === 'image' ? '图片' : '文件'}上限 ${Math.round(limit / 1024 / 1024)}MB` };
  }
  return { ok: true, attachment: { kind, name: n, path: '', size } };
}

/** 安全文件名：去掉路径分隔符与 Windows 非法字符。 */
export function safeFileName(name: string): string {
  const base = path.basename(String(name ?? '')).replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim();
  return base || 'attachment';
}

/** 落盘目录（由主进程注入 userData 后计算）。 */
export function uploadDir(userDataDir: string): string {
  return path.join(userDataDir, UPLOAD_DIR_NAME);
}

/**
 * 把附件字节写到落盘目录，返回完整附件对象。
 * 同名文件自动加序号，不覆盖已有文件（覆盖等于丢用户的图）。
 */
export function saveUpload(
  userDataDir: string, name: string, bytes: Buffer
): ChatAttachment {
  const check = checkAttachment(name, bytes.length);
  if (!check.ok || !check.attachment) throw new Error(check.reason ?? '附件校验失败');
  const dir = uploadDir(userDataDir);
  fs.mkdirSync(dir, { recursive: true });
  const safe = safeFileName(name);
  let target = path.join(dir, safe);
  let i = 1;
  while (fs.existsSync(target)) {
    const ext = path.extname(safe);
    const stem = safe.slice(0, safe.length - ext.length);
    target = path.join(dir, `${stem}-${i}${ext}`);
    i += 1;
  }
  fs.writeFileSync(target, bytes);
  return { ...check.attachment, path: target };
}

/**
 * 构造 send_msg 的 message 段（图片附件 → image 段）。
 * 普通文件不走 send_msg，由 upload_*_file 单独上传，所以这里只处理图片。
 */
export function buildImageSegments(attachments: ChatAttachment[]): Array<Record<string, unknown>> {
  const segs: Array<Record<string, unknown>> = [];
  for (const a of attachments ?? []) {
    if (a?.kind !== 'image') continue;
    if (!a.path) continue;
    segs.push({ type: 'image', data: { file: a.path } });
  }
  return segs;
}

/** 附件按类型分组：图片走 send_msg，其余走 upload_*。 */
export function partitionAttachments(attachments: ChatAttachment[]): {
  images: ChatAttachment[];
  files: ChatAttachment[];
} {
  const images: ChatAttachment[] = [];
  const files: ChatAttachment[] = [];
  for (const a of attachments ?? []) {
    if (!a?.path) continue;
    if (a.kind === 'image') images.push(a);
    else files.push(a);
  }
  return { images, files };
}
