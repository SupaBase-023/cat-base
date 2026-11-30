/**
 * P2-7 未读计数（后台接收）。
 *
 * 职责：
 *   - 记录每个会话的未读数（持久化，跨重启保留）
 *   - 渲染层切换会话时清零
 *   - 托盘图标旁显示未读总数
 *
 * 纯逻辑部分（readUnread / writeUnread / incrementUnread / clearUnread / totalUnread）
 * 零 electron 依赖，可被审计脚本直接 require 真测。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 会话键 → 未读数。 */
export type UnreadMap = Record<string, number>;

/** 未读数文件名（挂在 chat 目录下）。 */
export const UNREAD_FILE_NAME = 'unread.json';

/** 单个会话未读上限（防止刷屏式未读无限增长）。 */
export const MAX_UNREAD_PER_CONV = 9999;

/** 未读数据文件路径。 */
export function unreadFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'chat', UNREAD_FILE_NAME);
}

/** 读未读数据；文件损坏/不存在时返回空表（不抛异常）。 */
export function readUnread(file: string): UnreadMap {
  try {
    if (!fs.existsSync(file)) return {};
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: UnreadMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) continue;
      out[k] = Math.min(MAX_UNREAD_PER_CONV, Math.trunc(n));
    }
    return out;
  } catch {
    return {};
  }
}

/** 写未读数据（原子写：先写临时文件再 rename）。 */
export function writeUnread(file: string, map: UnreadMap): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** 累加一个会话的未读数（纯函数，不改原对象）。 */
export function incrementUnread(map: UnreadMap, convKey: string): UnreadMap {
  if (!convKey) return map;
  const next = { ...map };
  const cur = Number(next[convKey] ?? 0);
  next[convKey] = Math.min(MAX_UNREAD_PER_CONV, cur + 1);
  return next;
}

/** 清零一个会话的未读数（纯函数）。 */
export function clearUnread(map: UnreadMap, convKey: string): UnreadMap {
  if (!convKey || !(convKey in map)) return map;
  const next = { ...map };
  delete next[convKey];
  return next;
}

/** 未读总数（纯函数）。 */
export function totalUnread(map: UnreadMap): number {
  let n = 0;
  for (const v of Object.values(map)) {
    const x = Number(v);
    if (Number.isFinite(x) && x > 0) n += x;
  }
  return n;
}
