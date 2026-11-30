/**
 * 聊天工作台 · 消息归一化（纯逻辑层，零运行时依赖）。
 *
 * 目标：把 NapCat / OneBot 11 的多种返回形态统一成 ChatMessage / ChatSegment / ChatConversation。
 * 这里**不 import 任何 electron / node 运行时模块**，只 import 类型 —— 因此本文件编译成
 * dist/main/chat-normalize.js 后可被审计脚本在临时目录里直接 require 做断言。
 *
 * 覆盖的三种输入形态：
 *   1. 实时事件（SSE / WS 上报）：post_type=message / message_sent 的 JSON。
 *   2. 历史消息回包：get_group_msg_history / get_friend_msg_history 的 data.messages。
 *   3. 会话列表回包：get_group_list / get_friend_list 的 data 数组。
 *
 * message 字段既可能是 CQ 字符串（string 格式），也可能是消息段数组（array 格式），
 * 两种都要能解析。
 */
import type {
  ChatConvKind, ChatConversation, ChatMessage, ChatSegment, ChatForwardNode
} from '../shared/types';

/* ---------------------------- 小工具 ---------------------------- */

/** 把 unknown 安全当记录读，非对象一律返回空对象。 */
function rec(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? v as Record<string, unknown> : {};
}

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

/** 宽松取数字：number / 数字字符串都接受，其余返回 null。 */
function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim());
  return null;
}

/** CQ 码参数值解码（OneBot 规定 &#91; &#93; &#44; &amp;）。 */
function cqDecode(s: string): string {
  return s.replace(/&(#91|#93|#44|amp);/g, (m, code: string) => {
    if (code === '#91') return '[';
    if (code === '#93') return ']';
    if (code === '#44') return ',';
    if (code === 'amp') return '&';
    return m;
  });
}

/* ---------------------------- 会话键 ---------------------------- */

/**
 * 生成会话唯一键。全应用只认这一个格式（渲染层不得自行拼）。
 * targetId 必须是正整数，否则返回 null（防止路径穿越与脏 key 落盘）。
 */
export function convKey(kind: ChatConvKind, targetId: number): string | null {
  if (!Number.isInteger(targetId) || targetId <= 0) return null;
  return `${kind}:${targetId}`;
}

/** 解析会话键；非法（含路径穿越字符）一律返回 null。 */
export function parseConvKey(key: string): { kind: ChatConvKind; targetId: number } | null {
  if (typeof key !== 'string') return null;
  const m = /^(group|private):(\d+)$/.exec(key);
  if (!m) return null;
  const targetId = Number(m[2]);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) return null;
  return { kind: m[1] as ChatConvKind, targetId };
}

/**
 * 会话键 → 安全文件名（Windows 不允许 `:` 等字符）。
 * 只输出 [a-z0-9_-]，从源头杜绝路径穿越。
 */
export function convFileName(key: string): string | null {
  const parsed = parseConvKey(key);
  if (!parsed) return null;
  return `${parsed.kind}_${parsed.targetId}.jsonl`;
}

/* ---------------------------- CQ 码 / 消息段解析 ---------------------------- */

/** 单个消息段 → 展示文本与保留的 data。 */
function segmentOf(type: string, data: Record<string, unknown>): ChatSegment {
  switch (type) {
    case 'text': {
      const t = cqDecode(str(data.text));
      return { type: 'text', text: t, data: { text: t } };
    }
    case 'at': {
      const qq = str(data.qq ?? data.target);
      const label = str(data.name);
      return { type: 'at', text: `@${label || qq || '全体'}`, data: { qq, name: label } };
    }
    case 'reply': {
      const id = str(data.id);
      return { type: 'reply', text: '[回复]', data: { id } };
    }
    case 'image': return { type: 'image', text: '[图片]', data: { file: str(data.file), url: str(data.url) } };
    // 语音段必须带 url：NapCat 的 record 常常只有直链，丢了 url 就没法播放
    case 'record': return { type: 'record', text: '[语音]', data: { file: str(data.file), url: str(data.url) } };
    case 'video': return { type: 'other', text: '[视频]', data: { file: str(data.file), url: str(data.url) } };
    case 'face': return { type: 'face', text: '[表情]', data: { id: str(data.id) } };
    case 'forward': return { type: 'forward', text: '[合并转发]', data: { id: str(data.id) } };
    case 'json': return { type: 'json', text: '[卡片消息]', data: { data: str(data.data) } };
    case 'xml': return { type: 'xml', text: '[XML消息]', data: { data: str(data.data) } };
    case 'poke': return { type: 'other', text: '[戳一戳]', data };
    default: return { type: 'other', text: `[${type || '未知'}]`, data };
  }
}

/**
 * 解析 message 字段：
 *  - 数组：逐段 `{type, data}` → ChatSegment[]
 *  - 字符串：按 `[CQ:type,k=v,...]` 切分，普通文本段与 CQ 段交错
 *  - 其它：返回空
 */
export function parseMessage(message: unknown): ChatSegment[] {
  if (Array.isArray(message)) {
    const out: ChatSegment[] = [];
    for (const seg of message) {
      const r = rec(seg);
      const type = str(r.type).toLowerCase();
      if (!type) continue;
      out.push(segmentOf(type, rec(r.data)));
    }
    return out.length > 0 ? out : [];
  }
  if (typeof message === 'string') {
    if (message.length === 0) return [];
    const out: ChatSegment[] = [];
    // CQ 码：[CQ:type,key=value,key=value]，参数值里不含 ']'（协议如此）
    const cqRe = /\[CQ:([a-zA-Z_]+)(?:,([^\]]*))?\]/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = cqRe.exec(message)) !== null) {
      if (m.index > last) {
        const t = cqDecode(message.slice(last, m.index));
        if (t) out.push({ type: 'text', text: t, data: { text: t } });
      }
      const type = m[1].toLowerCase();
      const data: Record<string, unknown> = {};
      if (m[2]) {
        for (const pair of m[2].split(',')) {
          const eq = pair.indexOf('=');
          if (eq < 0) continue;
          data[pair.slice(0, eq)] = cqDecode(pair.slice(eq + 1));
        }
      }
      out.push(segmentOf(type, data));
      last = cqRe.lastIndex;
    }
    if (last < message.length) {
      const t = cqDecode(message.slice(last));
      if (t) out.push({ type: 'text', text: t, data: { text: t } });
    }
    return out;
  }
  return [];
}

/** 消息段 → 展示文本（拼接）。富媒体段是占位符文本。 */
export function segmentsToText(segments: ChatSegment[]): string {
  return segments.map((s) => s.text).join('');
}

/** 从一个消息对象里取出 message 内容，优先 message，回退 raw_message。 */
function takeMessage(r: Record<string, unknown>): { segments: ChatSegment[]; raw: string } {
  const primary = r.message;
  const fallback = r.raw_message;
  const chosen = primary !== undefined && primary !== null && primary !== '' ? primary : fallback;
  const segments = parseMessage(chosen);
  let raw = '';
  try { raw = typeof chosen === 'string' ? chosen : JSON.stringify(chosen ?? ''); } catch { raw = str(chosen); }
  return { segments, raw };
}

/**
 * 稳定 id：优先 messageId，缺失时用 时间+用户+文本+raw 生成可去重的本地 id。
 * 加入 raw（原始消息）降低「同一秒同一人连发两条相同文本」的碰撞概率（QA P1-6）；
 * 但完全相同的两条同秒消息在协议层本就无法区分，属可接受边界，文档已注明。
 */
function messageLocalId(
  botId: string, convKey: string, messageId: number | null,
  time: number, userId: number, text: string, raw: string
): string {
  if (messageId !== null) return `${botId}:${messageId}`;
  let h = 0;
  const basis = `${convKey}|${time}|${userId}|${text}|${raw}`;
  for (let i = 0; i < basis.length; i++) h = (h * 31 + basis.charCodeAt(i)) | 0;
  return `${botId}:local:${(h >>> 0).toString(36)}`;
}

function senderOf(r: Record<string, unknown>, userId: number): { name: string; card?: string } {
  const s = rec(r.sender);
  const card = str(s.card).trim();
  const nickname = str(s.nickname ?? s.name).trim();
  const name = nickname || str(r.nickname).trim() || String(userId);
  return card ? { name, card } : { name };
}

/* ---------------------------- 实时事件归一化 ---------------------------- */

/**
 * 把一条 OneBot 事件（已 JSON.parse 的对象）归一化为 ChatMessage。
 * 只接受消息类事件（post_type = message / message_sent），其它返回 null。
 */
export function normalizeEvent(event: unknown, botId: string): ChatMessage | null {
  const r = rec(event);
  const postType = str(r.post_type);
  if (postType !== 'message' && postType !== 'message_sent') return null;

  const messageType = str(r.message_type);
  const kind: ChatConvKind = messageType === 'group' ? 'group' : 'private';
  // 私聊 message_sent：user_id 是机器人自己，对方在 target_id（QA P2-2）。
  // 若不处理，会归到 private:<自己QQ> 形成假会话、与 chatSend 的会话键对不上。
  let targetId: number | null;
  if (kind === 'group') targetId = num(r.group_id);
  else if (postType === 'message_sent') targetId = num(r.target_id) ?? num(r.user_id);
  else targetId = num(r.user_id);
  if (targetId === null) return null;
  const key = convKey(kind, targetId);
  if (!key) return null;

  const userId = num(r.user_id) ?? 0;
  const selfId = num(r.self_id);
  const self = postType === 'message_sent' || (selfId !== null && selfId === userId);
  const messageId = num(r.message_id);
  const time = num(r.time) ?? Math.floor(Date.now() / 1000);
  const { segments, raw } = takeMessage(r);
  const text = segmentsToText(segments);
  const sender = senderOf(r, userId);

  return {
    id: messageLocalId(botId, key, messageId, time, userId, text, raw),
    botId, convKey: key, kind, messageId, userId, self,
    senderName: sender.name, ...(sender.card ? { senderCard: sender.card } : {}),
    segments, text, raw, time
  };
}

/** 撤回类 notice → 被撤回的 message_id；非撤回事件返回 null（QA P1-7）。 */
export function normalizeRecall(event: unknown): number | null {
  const r = rec(event);
  const postType = str(r.post_type);
  const noticeType = str(r.notice_type);
  const isRecall = (postType === 'notice' && (noticeType === 'group_recall' || noticeType === 'friend_recall'))
    || str(r.sub_type) === 'recall' || postType === 'message_recall';
  if (!isRecall) return null;
  return num(r.message_id);
}

/* ---------------------------- 历史消息回包归一化 ---------------------------- */

/**
 * 从「内核回包的 data 段」里挖出消息数组。
 * 注意：chat.ts 的 callData 已经剥掉了最外层 {status,retcode,data}，传进来的就是 data 内容。
 * 因此常见形态是 `{messages:[...]}` 或直接是数组；同时也兼容有人传完整回包 `{data:{messages}}`。
 */
export function extractHistoryMessages(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;           // data 直接是数组
  const r = rec(payload);
  if (Array.isArray(r.messages)) return r.messages;      // data = { messages: [...] }（最常见）
  const inner = rec(r.data);
  if (Array.isArray(inner.messages)) return inner.messages; // 兼容传了完整回包
  if (Array.isArray(r.data)) return r.data;
  return [];
}

/**
 * 把一条历史消息归一化为 ChatMessage。历史项通常没有 post_type，
 * 需要外部补 kind / targetId / selfId。
 */
export function normalizeHistoryItem(
  item: unknown, botId: string, kind: ChatConvKind, targetId: number, selfId: number | null
): ChatMessage | null {
  const r = rec(item);
  const key = convKey(kind, targetId);
  if (!key) return null;
  const userId = num(r.user_id) ?? 0;
  const messageId = num(r.message_id);
  const time = num(r.time) ?? Math.floor(Date.now() / 1000);
  const { segments, raw } = takeMessage(r);
  const text = segmentsToText(segments);
  const sender = senderOf(r, userId);
  const self = selfId !== null && selfId === userId;
  return {
    id: messageLocalId(botId, key, messageId, time, userId, text, raw),
    botId, convKey: key, kind, messageId, userId, self,
    senderName: sender.name, ...(sender.card ? { senderCard: sender.card } : {}),
    segments, text, raw, time
  };
}

/* ---------------------------- 会话列表归一化 ---------------------------- */

/**
 * 从「内核回包的 data 段」挖出会话列表数组。
 * 与 extractHistoryMessages 同口径：chat.ts 的 callData 已剥掉最外层，传进来的通常就是
 * **裸数组**（get_group_list / get_friend_list 的标准形态）。绝不能只认 {data:[...]}。
 */
function extractList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;          // 生产链路的真实形态
  const r = rec(payload);
  if (Array.isArray(r.data)) return r.data;            // 兼容传了完整回包
  if (Array.isArray(r.groups)) return r.groups;
  if (Array.isArray(r.friends)) return r.friends;
  return [];
}

/** get_group_list 回包 → 群会话。 */
export function normalizeGroupList(payload: unknown): ChatConversation[] {
  const out: ChatConversation[] = [];
  for (const item of extractList(payload)) {
    const r = rec(item);
    const targetId = num(r.group_id);
    if (targetId === null) continue;
    const key = convKey('group', targetId);
    if (!key) continue;
    const memberCount = num(r.member_count);
    out.push({
      key, kind: 'group', targetId,
      name: str(r.group_name ?? r.group_memo ?? r.groupName).trim() || `群 ${targetId}`,
      ...(memberCount !== null ? { memberCount } : {})
    });
  }
  return out;
}

/**
 * get_friend_list 回包 → 私聊会话（优先 remark 备注）。
 * 兼容 OneBot 11 分组形态 `data:[{friend_group_name, friends:[...]}]`：递归展开 friends（QA P2-9）。
 */
export function normalizeFriendList(payload: unknown): ChatConversation[] {
  const out: ChatConversation[] = [];
  const seen = new Set<number>();
  const visit = (item: unknown): void => {
    const r = rec(item);
    // 分组节点：把 friends 递归展开
    if (Array.isArray(r.friends)) { for (const f of r.friends) visit(f); return; }
    const targetId = num(r.user_id ?? r.uin ?? r.qq);
    if (targetId === null || seen.has(targetId)) return;
    const key = convKey('private', targetId);
    if (!key) return;
    seen.add(targetId);
    const remark = str(r.remark).trim();
    const nickname = str(r.nickname ?? r.nick).trim();
    out.push({ key, kind: 'private', targetId, name: remark || nickname || `QQ ${targetId}` });
  };
  for (const item of extractList(payload)) visit(item);
  return out;
}

/* ---------------------------- 合并转发内容归一化 ---------------------------- */

/**
 * get_forward_msg 回包 → 转发节点列表（展示用）。
 * 兼容三种真实形态（QA P1-1）：
 *   1. `{data:{messages:[{type:'node', data:{name, uin, content, time}}]}}`  ← NapCat 常见
 *   2. `{data:{messages:[{sender:{nickname}, time, message}]}}`             ← OneBot 事件式
 *   3. 扁平 `{sender_name, user_id, content/text, time}`
 * 同时兼容 data 直接是数组 / 顶层 messages。
 */
export function normalizeForward(payload: unknown): ChatForwardNode[] {
  // chat.ts 传入的是已剥一层的 data 内容；兼容：数组 / {messages} / {nodes} / 完整回包 {data:{messages}}
  let nodes: unknown[] = [];
  if (Array.isArray(payload)) nodes = payload;
  else {
    const r = rec(payload);
    const inner = rec(r.data);
    if (Array.isArray(r.messages)) nodes = r.messages as unknown[];
    else if (Array.isArray(r.nodes)) nodes = r.nodes as unknown[];
    else if (Array.isArray(inner.messages)) nodes = inner.messages as unknown[];
    else if (Array.isArray(inner.nodes)) nodes = inner.nodes as unknown[];
    else if (Array.isArray(r.data)) nodes = r.data as unknown[];
  }
  const out: ChatForwardNode[] = [];
  for (const n of nodes) {
    let nr = rec(n);
    // node.data 解包：{type:'node', data:{...}}
    if (nr.type === 'node' || (nr.data && nr.content === undefined && nr.message === undefined)) {
      nr = { ...nr, ...rec(nr.data) };
    }
    const content = nr.content !== undefined ? nr.content : nr.message;
    const segments = parseMessage(content);
    const text = segmentsToText(segments) || str(nr.text);
    const userId = num(nr.uin ?? nr.user_id) ?? 0;
    const senderName = str(nr.name ?? nr.sender_name).trim()
      || str(rec(nr.sender).nickname).trim()
      || senderOf(nr, userId).name;
    out.push({ senderName, userId, text, time: num(nr.time) ?? 0 });
  }
  return out;
}

/* ---------------------------- 发送消息构造 ---------------------------- */

/**
 * 构造发送用的 message（数组格式，规避 CQ 转义问题）。
 * 用数组段是刻意选择：纯文本不会被误解析成 CQ 码，@ / 回复也能精确表达。
 */
export function buildSendMessage(
  text: string, replyTo?: number, atUserId?: number
): { message: Array<Record<string, unknown>>; text: string } {
  const segs: Array<Record<string, unknown>> = [];
  const previews: string[] = [];
  if (replyTo && Number.isInteger(replyTo) && replyTo > 0) {
    segs.push({ type: 'reply', data: { id: String(replyTo) } });
    previews.push('[回复]');
  }
  if (atUserId && Number.isInteger(atUserId) && atUserId > 0) {
    segs.push({ type: 'at', data: { qq: String(atUserId) } });
    previews.push(`@${atUserId}`);
  }
  if (text) {
    segs.push({ type: 'text', data: { text } });
    previews.push(text);
  }
  return { message: segs, text: previews.join(' ') };
}

/* ---------------------------- OneBot action 回包解析 ---------------------------- */

/**
 * 解析 OneBot HTTP action 回包（纯逻辑，零 electron 依赖，可被审计脚本直接 require 真测）。
 *
 * 为什么单独抽出来（QA P1-F / P1-A）：
 *   `onebotCall` 对「retcode!=0 / status=failed」会判 ok:false，但只留 `HTTP <code>`，
 *   丢了 body 里的 `wording`。若编排层只在 `r.ok === true` 时才读 body，业务失败原因就永远
 *   拿不到（死代码）。这里无论传输层判定如何，都从原始 body 提取真实原因。
 *
 * 同时负责剥掉最外层 `{status,retcode,data}`，返回给上层的是 **data 段本身**：
 *   get_group_list / get_friend_list 的标准 data 就是**裸数组**，会话列表解析器必须能直接吃。
 *
 * @param body        回包原文（JSON 字符串）
 * @param transportOk 传输层是否判成功（onebotCall 的 r.ok）
 * @param fallback    传输层失败且 body 无 wording 时的兜底原因
 * @param action      接口名，用于给失败原因加前缀
 */
export interface ActionResponse {
  ok: boolean;
  data?: unknown;
  reason?: string;
}

export function parseActionResponse(
  body: string, transportOk: boolean, fallback: string, action = ''
): ActionResponse {
  let j: Record<string, unknown> | null = null;
  try { j = JSON.parse(body) as Record<string, unknown>; } catch { /* 非 JSON 回包 */ }
  const prefix = action ? `${action}：` : '';
  /** 内核业务失败原因：wording / message / msg 三选一（不同内核字段名不同）。 */
  const wordingOf = (): string | null => {
    if (!j) return null;
    const w = j.wording ?? j.message ?? j.msg;
    return typeof w === 'string' && w.trim() ? w.trim() : null;
  };

  // 传输层已判失败：仍要读 body，把内核真实 wording 透传给用户，而不是干巴巴的 'HTTP 200'
  if (!transportOk) {
    const why = wordingOf();
    return { ok: false, reason: why ? `${prefix}${why}` : fallback };
  }
  if (!j) return { ok: false, reason: `${prefix}内核回包不是合法 JSON` };

  const retcode = j.retcode;
  const status = String(j.status ?? '');
  const bizFailed = (typeof retcode === 'number' && retcode !== 0)
    || (status !== '' && status !== 'ok' && status !== 'async');
  if (bizFailed) {
    const why = wordingOf() ?? '内核返回业务失败';
    return { ok: false, reason: `${prefix}${why}${retcode !== undefined ? `（retcode=${retcode}）` : ''}` };
  }
  // 成功：data 段本身（可能就是裸数组）；无 data 字段时退回整个对象
  return { ok: true, data: j.data !== undefined ? j.data : j };
}
