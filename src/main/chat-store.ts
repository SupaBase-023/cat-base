/**
 * 聊天工作台 · 本地消息存储（纯逻辑层，零 electron 依赖）。
 *
 * 存储形态：`<dir>/<botDir>/<convFileName>.jsonl`，每行一条 ChatMessage JSON。
 * `dir` 由编排层注入（app.getPath('userData')/chat），本文件不 import electron，
 * 因此审计脚本可以在 os.tmpdir() 里直接 require 并做真实读写断言。
 *
 * 为什么是「整体重写」而不是纯 append：
 *   - 需要按 messageId 去重（SSE 事件与历史补拉会重复）；
 *   - 撤回是「后写覆盖」（追加一条 recalled:true 的同 id 行，读时 Map 覆盖）；
 *   - 超过上限要 compact。整体重写一次把三件事一起做掉，逻辑最简单、可审计。
 *   - 单会话默认封顶 MAX_PER_CONV 条，文件规模可控，重写成本可忽略。
 * 写入走 tmp + rename 原子替换，避免半行损坏。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage } from '../shared/types';
import { convFileName, parseConvKey } from './chat-normalize';

/** 单会话最多保留的消息条数（超出按时间截掉最旧的）。 */
export const MAX_PER_CONV = 5000;

/** botId → 安全目录名：只保留 [a-zA-Z0-9_-]，其余转下划线，并附加短哈希防碰撞。 */
export function safeBotDirName(botId: string): string {
  let base = String(botId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
  if (!base) base = 'bot';
  let h = 0;
  for (let i = 0; i < botId.length; i++) h = (h * 31 + botId.charCodeAt(i)) | 0;
  return `${base}-${(h >>> 0).toString(36)}`;
}

export function botDir(dir: string, botId: string): string {
  return path.join(dir, safeBotDirName(botId));
}

/** 校验 convKey 合法并返回对应文件绝对路径；非法返回 null（拒绝落盘）。 */
function convFile(dir: string, botId: string, convKey: string): string | null {
  const fn = convFileName(convKey);
  if (!fn) return null;
  return path.join(botDir(dir, botId), fn);
}

/** 原子写：先写 .tmp 再 rename，杜绝半行。 */
function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

/** 完整形状校验：坏类型行一律跳过，避免后续 toLowerCase / 减法 / slice 崩溃（QA P2-6）。 */
function validMessage(v: unknown): v is ChatMessage {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return typeof m.id === 'string' && typeof m.convKey === 'string'
    && (m.kind === 'group' || m.kind === 'private')
    && typeof m.text === 'string' && typeof m.senderName === 'string'
    && typeof m.raw === 'string' && Array.isArray(m.segments)
    && typeof m.time === 'number' && Number.isFinite(m.time)
    && typeof m.userId === 'number'
    && (m.messageId === null || typeof m.messageId === 'number');
}

/** 读一个 JSONL 文件，容错跳过坏行；不存在返回空数组。 */
function readJsonl(file: string): ChatMessage[] {
  if (!fs.existsSync(file)) return [];
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out: ChatMessage[] = [];
  for (const line of text.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const m = JSON.parse(s) as unknown;
      if (validMessage(m)) out.push(m);
    } catch { /* 坏行跳过，不让一条脏数据毁掉整个会话 */ }
  }
  return out;
}

/**
 * 去重合并：Map 后写覆盖，但 `recalled` 是**粘性字段** —— 一旦为真，后续重复事件 /
 * 历史补拉（无 recalled 字段）不能把它覆盖掉，杜绝「撤回的消息复活」（QA P1-5）。
 */
function mergeMessages(messages: ChatMessage[]): ChatMessage[] {
  const map = new Map<string, ChatMessage>();
  for (const m of messages) {
    const old = map.get(m.id);
    if (old && old.recalled) map.set(m.id, { ...m, recalled: true });
    else map.set(m.id, m);
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

/** 序列化：按 time 升序，超过上限截掉最旧。 */
function serialize(messages: ChatMessage[]): string {
  const list = mergeMessages(messages);
  const trimmed = list.length > MAX_PER_CONV ? list.slice(list.length - MAX_PER_CONV) : list;
  return trimmed.map((m) => JSON.stringify(m)).join('\n') + (trimmed.length ? '\n' : '');
}

/**
 * 追加消息到某会话（带去重 + 粘性撤回）。返回实际新增的条数。
 * 只有当序列化结果与磁盘现状不同才写盘 —— 高频重复事件不再白耗 IO（QA P1-5）。
 */
export function appendMessages(dir: string, botId: string, convKey: string, incoming: ChatMessage[]): number {
  const file = convFile(dir, botId, convKey);
  if (!file || incoming.length === 0) return 0;
  const existing = readJsonl(file);
  const known = new Set(existing.map((m) => m.id));
  let added = 0;
  const merged = [...existing];
  for (const m of incoming) {
    // 防御：一条坏数据不该让整批写入失败（调用方通常已过滤，这里再兜一层）
    if (!m || typeof m !== 'object' || typeof (m as ChatMessage).id !== 'string') continue;
    if (!known.has(m.id)) { added++; known.add(m.id); }
    merged.push(m); // 即便已存在也要 push：后写覆盖（内容更新 / 撤回标记）
  }
  const content = serialize(merged);
  let old = '';
  try { old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; } catch { /* ignore */ }
  if (content !== old) writeAtomic(file, content);
  return added;
}

/** 读某会话最近 limit 条消息（按时间升序，含粘性撤回）。 */
export function readMessages(dir: string, botId: string, convKey: string, limit = 200): ChatMessage[] {
  const file = convFile(dir, botId, convKey);
  if (!file) return [];
  const all = mergeMessages(readJsonl(file));
  const n = Math.max(0, limit);
  return n >= all.length ? all : all.slice(all.length - n);
}

/** 列出该 Bot 有本地记录的会话键（从文件名反推）。 */
export function listConvKeys(dir: string, botId: string): string[] {
  const bd = botDir(dir, botId);
  if (!fs.existsSync(bd)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(bd)) {
    if (!name.endsWith('.jsonl')) continue;
    const stem = name.slice(0, -'.jsonl'.length);
    const m = /^(group|private)_(\d+)$/.exec(stem);
    if (!m) continue;
    const key = `${m[1]}:${m[2]}`;
    if (parseConvKey(key)) out.push(key);
  }
  return out;
}

/** 某会话最近一条消息（做会话列表摘要用）。 */
export function lastMessageOf(dir: string, botId: string, convKey: string): ChatMessage | null {
  const all = readMessages(dir, botId, convKey, MAX_PER_CONV);
  return all.length ? all[all.length - 1] : null;
}

/**
 * 标记一条消息已撤回：追加一条 recalled:true 的同 id 覆盖行。
 * 返回是否找到并标记（找不到返回 false，让调用方给出诚实提示）。
 */
export function markRecalled(dir: string, botId: string, messageId: number, convKey?: string): boolean {
  const ids = convKey ? [convKey] : listConvKeys(dir, botId);
  for (const key of ids) {
    const all = readMessages(dir, botId, key, MAX_PER_CONV);
    const target = all.find((m) => m.messageId === messageId);
    if (target) {
      appendMessages(dir, botId, key, [{ ...target, recalled: true }]);
      return true;
    }
  }
  return false;
}

/** 被动撤回 notice：不知道会话，遍历该 Bot 全部会话找 messageId 打标记（QA P1-7）。 */
export function markRecalledAll(dir: string, botId: string, messageId: number): boolean {
  return markRecalled(dir, botId, messageId);
}

/** 搜索消息文本（大小写不敏感）。默认全会话，可限定 convKey。 */
export function searchMessages(
  dir: string, botId: string, keyword: string, convKey?: string, limit = 200
): ChatMessage[] {
  const q = keyword.trim().toLowerCase();
  if (!q) return [];
  const keys = convKey ? [convKey] : listConvKeys(dir, botId);
  const hits: ChatMessage[] = [];
  for (const key of keys) {
    for (const m of readMessages(dir, botId, key, MAX_PER_CONV)) {
      if (m.text.toLowerCase().includes(q) || m.senderName.toLowerCase().includes(q)) hits.push(m);
    }
  }
  hits.sort((a, b) => b.time - a.time); // 搜索结果按时间倒序（最新在前）
  return hits.slice(0, Math.max(0, limit));
}

/** 清空：指定会话只删该文件；不传 convKey 则删整个 Bot 的聊天目录（不删内核数据）。 */
export function clearMessages(dir: string, botId: string, convKey?: string): number {
  if (convKey) {
    const file = convFile(dir, botId, convKey);
    if (!file || !fs.existsSync(file)) return 0;
    const count = readMessages(dir, botId, convKey, MAX_PER_CONV).length;
    fs.rmSync(file, { force: true });
    return count;
  }
  const bd = botDir(dir, botId);
  if (!fs.existsSync(bd)) return 0;
  const count = listConvKeys(dir, botId).length;
  fs.rmSync(bd, { recursive: true, force: true });
  return count;
}
