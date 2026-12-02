/**
 * 聊天工作台（P1）· 编排层（主进程）。
 *
 * 职责：把「纯逻辑层（chat-normalize / chat-store）」与「P0 已验证的 OneBot HTTP 通道
 * （debug-console.onebotCall）」+「统一事件流层（onebot-sse.subscribeSse）」粘起来，暴露给 IPC。
 *
 * 数据来源（action 与 event 彻底解耦，QA 复验 P0-1 修复）：
 *   - action（HTTP POST）走 debug-console.onebotCall → network.httpServers
 *       会话列表 get_group_list/get_friend_list、历史 get_*_msg_history、发送 send_msg、
 *       撤回 delete_msg、合并转发 get_forward_msg
 *   - event（实时消息）走 onebot-sse.subscribeSse → network.httpSseServers（独立目标/token/路径探测）
 *
 * 存储目录由 initChat(userDataDir) 注入（与 initBots / initV3 同一约定），
 * 本模块不直接调用 app.getPath，便于审计脚本用临时目录测纯逻辑层。
 *
 * 事件总线 chatEvents（EventEmitter）：
 *   - 'message' → ChatMessage（新消息 / 撤回标记 / 发送确认，落盘后推送，界面按 id 去重）
 *   - 'status'  → ChatEventStatus（实时连接状态灯）
 * index.ts 订阅后转发到渲染层，与 terminalEvents 同一套路。
 */
import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import type {
  ChatActionResult, ChatAttachment, ChatConversation, ChatConversationList, ChatEventStatus,
  ChatForwardResult, ChatHistoryResult, ChatMessage, ChatSearchResult, ChatSendResult
} from '../shared/types';
import { onebotCall } from './debug-console';
import { subscribeSse, type SseSubscription } from './onebot-sse';
import { getBot } from './bots';
import { logInfo, logWarn } from './log-tail';
import * as norm from './chat-normalize';
import * as store from './chat-store';
import * as attach from './chat-attachments';
import * as unreadMod from './chat-unread';

/** 聊天工作台事件总线（供 index.ts 订阅转发渲染层）。 */
export const chatEvents = new EventEmitter();
chatEvents.setMaxListeners(0);

/** 本地存储根目录；由 initChat 注入。 */
let storeDir = '';
/** userData 根目录（附件落盘用）；由 initChat 注入。 */
let userDataDir = '';

/* ---------------------------- 未读计数（P2-7） ---------------------------- */

/** 未读数据（会话键 → 数量）。 */
let unreadMap: unreadMod.UnreadMap = {};
/** 当前正在看的会话（渲染层告知；此会话的新消息不计未读）。 */
let activeConvKey = '';
/** 页面是否想要实时事件（聊天页打开实时开关时为 true）。 */
let pageWantsEvents = false;
/** 后台接收是否开启（关掉窗口也收消息）。 */
let backgroundReceive = false;
/** 防撤回是否开启（内核撤回时保留本地已收到的原文）。 */
let antiRecall = false;

/** 开关防撤回（开启后本地不再标记撤回，保留原文）。 */
export function setAntiRecall(enabled: boolean): void {
  antiRecall = enabled;
  logInfo(`聊天工作台：防撤回${enabled ? '已开启（撤回后保留本地原文）' : '已关闭'}`);
}

export function isAntiRecall(): boolean {
  return antiRecall;
}

export function initChat(dir: string): void {
  storeDir = path.join(dir, 'chat');
  userDataDir = dir;
  unreadMap = unreadMod.readUnread(unreadMod.unreadFilePath(dir));
  logInfo(`聊天工作台：本地消息目录 ${storeDir}`);
}

/** 未读数据（渲染层查询）。 */
export function chatUnread(): unreadMod.UnreadMap {
  return { ...unreadMap };
}

/** 未读总数（托盘用）。 */
export function chatUnreadTotal(): number {
  return unreadMod.totalUnread(unreadMap);
}

/** 清零一个会话的未读数。 */
export function chatMarkRead(convKey: string): unreadMod.UnreadMap {
  activeConvKey = convKey;
  if (!convKey) return { ...unreadMap };
  const next = unreadMod.clearUnread(unreadMap, convKey);
  if (next !== unreadMap) {
    unreadMap = next;
    unreadMod.writeUnread(unreadMod.unreadFilePath(userDataDir), unreadMap);
    chatEvents.emit('unread', { unread: { ...unreadMap }, total: unreadMod.totalUnread(unreadMap) });
  }
  return { ...unreadMap };
}

/** 渲染层切换会话时告知（用于决定新消息是否计入未读）。 */
export function chatSetActiveConv(convKey: string): void {
  activeConvKey = convKey;
}

/**
 * 后台接收开关。
 *
 * 开启后：应用启动即订阅内核事件流，即使聊天页没打开也能收到消息并落盘。
 *
 * 关键点：**只有一条订阅**。聊天页的「开启实时」与后台接收共用同一条 SSE，
 * 否则会重复收消息、重复计数。
 */
export function setBackgroundReceive(enabled: boolean, botId?: string | null): { ok: boolean; reason?: string } {
  backgroundReceive = enabled;
  if (!enabled) {
    // 关掉后台：如果页面也没要事件，就停掉订阅
    if (!pageWantsEvents) stopChatEvents();
    return { ok: true };
  }
  if (!botId) return { ok: false, reason: '没有可订阅的 Bot' };
  if (pageWantsEvents) return { ok: true }; // 已经在订阅了
  const r = startChatEvents(botId);
  if (!r.ok) return r;
  logInfo('聊天工作台：已开启后台接收（关掉窗口也能收消息）');
  return { ok: true };
}

export function isBackgroundReceive(): boolean {
  return backgroundReceive;
}

export function chatStoreDir(): string {
  return storeDir;
}

/** storeDir 未初始化时不写到相对路径（QA P2-15）。 */
function storeReady(): boolean {
  return storeDir.length > 0;
}

/* ---------------------------- HTTP 调用封装 ---------------------------- */

/**
 * 调 onebotCall 并解析出 data 段。
 * 判定逻辑全部委托给纯函数 norm.parseActionResponse（零 electron 依赖，审计脚本可真测）：
 *   - 业务失败（retcode!==0 / status=failed）如实透传 wording/message，不静默当成功（QA P2-7）
 *   - 传输层判失败时仍读 body 提取内核 wording，不再是「HTTP 200」死代码（QA P1-F）
 *   - 返回的是**已剥层的 data 段**（get_group_list 的标准形态是裸数组，QA P0-A）
 */
async function callData(
  botId: string, action: string, params: Record<string, unknown>
): Promise<{ ok: boolean; data?: unknown; reason?: string }> {
  const r = await onebotCall(botId, action, params);
  const fallback = r.reason ?? `HTTP ${r.status ?? '无响应'}`;
  return norm.parseActionResponse(r.body ?? '', r.ok, fallback, action);
}

/** 登录号（判断消息是否自己发的）。取 Bot 档案的 uin，取不到返回 null。 */
function selfIdOf(botId: string): number | null {
  const uin = getBot(botId)?.uin;
  const n = uin ? Number(uin) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* ---------------------------- 会话列表 ---------------------------- */

function withLocalSummary(botId: string, convs: ChatConversation[]): ChatConversation[] {
  return convs.map((c) => {
    const last = store.lastMessageOf(storeDir, botId, c.key);
    return last ? { ...c, lastMessage: last.text.slice(0, 60), lastAt: last.time } : c;
  });
}

export async function chatConversations(botId: string): Promise<ChatConversationList> {
  const bot = getBot(botId);
  if (!bot) return { ok: false, reason: 'Bot 不存在：可能已被删除，请刷新列表', conversations: [] };
  if (!bot.uin) return { ok: false, reason: '这只 Bot 还没选 QQ 号：先选号才能读 OneBot 配置', conversations: [] };

  const warnings: string[] = [];
  const [groups, friends] = await Promise.all([
    callData(botId, 'get_group_list', {}),
    callData(botId, 'get_friend_list', {})
  ]);
  let convs: ChatConversation[] = [];
  if (groups.ok) convs = convs.concat(norm.normalizeGroupList(groups.data));
  else warnings.push(`群列表获取失败：${groups.reason ?? '未知原因'}`);
  if (friends.ok) convs = convs.concat(norm.normalizeFriendList(friends.data));
  else warnings.push(`好友列表获取失败：${friends.reason ?? '未知原因'}`);

  if (!groups.ok && !friends.ok) {
    return { ok: false, reason: warnings.join('；'), conversations: [], warnings };
  }
  if (!storeReady()) return { ok: true, conversations: convs, ...(warnings.length ? { warnings } : {}) };
  // 本地有记录但内核没返回的会话（已退群/删好友）也保留，避免历史记录「消失」
  for (const key of store.listConvKeys(storeDir, botId)) {
    if (!convs.some((c) => c.key === key)) {
      const parsed = norm.parseConvKey(key);
      if (parsed) convs.push({ key, kind: parsed.kind, targetId: parsed.targetId, name: `${parsed.kind === 'group' ? '群' : 'QQ'} ${parsed.targetId}（仅本地）` });
    }
  }
  return { ok: true, conversations: withLocalSummary(botId, convs), ...(warnings.length ? { warnings } : {}) };
}

/* ---------------------------- 历史消息 ---------------------------- */

/**
 * 内核是否在抱怨「锚点不存在」。
 * SnowCat 的私聊历史接口会抛「消息undefined不存在」/「消息0不存在」，意思是
 * 「必须给我一条真实存在的消息当起点」。
 */
export function needsAnchor(reason: string): boolean {
  return /消息.*不存在/.test(reason);
}

/** 本地已知最新的、且带内核 message_id 的那条消息（拿来当锚点）。 */
function latestKnownMessageId(botId: string, convKey: string): number | null {
  try {
    const all = store.readMessages(storeDir, botId, convKey, 200);
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const mid = all[i].messageId;
      if (typeof mid === 'number' && Number.isFinite(mid) && mid > 0) return mid;
    }
  } catch { /* 读不到就当没有锚点 */ }
  return null;
}

export async function chatHistory(
  botId: string, convKey: string, limit = 200, fromKernel = false
): Promise<ChatHistoryResult> {
  const parsed = norm.parseConvKey(convKey);
  if (!parsed) return { ok: false, reason: '会话标识非法', messages: [] };
  if (!storeReady()) return { ok: false, reason: '本地消息存储尚未初始化', messages: [] };

  let kernelSynced = false;
  let kernelReason = '';
  if (fromKernel) {
    const action = parsed.kind === 'group' ? 'get_group_msg_history' : 'get_friend_msg_history';
    const count = Math.min(Math.max(limit, 20), 100); // 与内核上限一致，界面会另读本地更多
    // 不传 message_seq：让内核取最新一页；传 0 在部分版本会取不到（QA P2-8）
    const params = parsed.kind === 'group'
      ? { group_id: parsed.targetId, count }
      : { user_id: parsed.targetId, count };
    let r = await callData(botId, action, params);
    /**
     * 真机坑（SnowCat 9.9.37）：**私聊**的 `get_friend_msg_history` 走「取首屏最新消息」分支时
     * 恒返回空 → 内核抛「消息undefined不存在」。群聊没这问题。
     *
     * 内核的语义是：以一条**已存在的消息**为锚点往回翻（实测传 message_seq=某条已存在的
     * message_id 就能翻出更早的消息）。所以私聊的兜底是：**拿本地已知最新的那条消息当锚点**再试一次。
     */
    if (!r.ok && parsed.kind === 'private' && needsAnchor(r.reason ?? '')) {
      const anchor = latestKnownMessageId(botId, convKey);
      if (anchor !== null) {
        const retry = await callData(botId, action, { user_id: parsed.targetId, count, message_seq: anchor });
        if (retry.ok) {
          r = retry;
          logInfo(`聊天历史补拉（私聊）改用锚点 message_seq=${anchor} 成功`);
        } else {
          r = {
            ok: false,
            reason: `该内核的私聊历史必须以一条已存在的消息为起点，锚点回溯也失败：${retry.reason ?? '未知原因'}`
          };
        }
      } else {
        r = {
          ok: false,
          reason: '该内核的私聊历史必须以一条已存在的消息为起点；底座只能用「已经收到的消息」往回翻，'
            + '这个会话目前还没有收到过消息（群聊历史不受影响）'
        };
      }
    }
    if (r.ok) {
      // 直接把原始 data 交给解析器（extractHistoryMessages 兼容 data.messages / data 数组）
      const items = norm.extractHistoryMessages(r.data);
      const selfId = selfIdOf(botId);
      const msgs: ChatMessage[] = [];
      for (const item of items) {
        const m = norm.normalizeHistoryItem(item, botId, parsed.kind, parsed.targetId, selfId);
        if (m) msgs.push(m);
      }
      store.appendMessages(storeDir, botId, convKey, msgs);
      kernelSynced = true;
    } else {
      kernelReason = r.reason ?? '未知原因';
      logWarn(`聊天历史补拉失败（${action}）：${kernelReason}`);
    }
  }
  const messages = store.readMessages(storeDir, botId, convKey, limit);
  return {
    ok: true, messages, kernelSynced,
    ...(fromKernel && !kernelSynced ? { reason: `内核历史补拉失败：${kernelReason}；已显示本地记录` } : {})
  };
}

/* ---------------------------- 附件（P2-4） ---------------------------- */

/** 附件事件总线：截图完成 / 外部插入时通知渲染层。 */
export const chatAttachmentEvents = new EventEmitter();
chatAttachmentEvents.setMaxListeners(0);

/** 通知渲染层「有一个新附件可用」（截图完成后插进聊天草稿）。 */
export function publishAttachment(a: ChatAttachment): void {
  chatAttachmentEvents.emit('attachment', a);
}

/** 把渲染层传来的字节落盘成附件（拖拽 / 粘贴）。 */
export function chatAttachBytes(
  items: Array<{ name: string; bytes: ArrayBuffer }>
): { ok: boolean; reason?: string; attachments: ChatAttachment[] } {
  const out: ChatAttachment[] = [];
  for (const it of items ?? []) {
    try {
      const buf = Buffer.from(new Uint8Array(it.bytes));
      out.push(attach.saveUpload(userDataDir, it.name, buf));
    } catch (e) {
      return { ok: false, reason: (e as Error).message, attachments: out };
    }
  }
  return { ok: true, attachments: out };
}

/**
 * 惰性拿 electron 的 dialog。
 *
 * 顶层 import electron 会让本模块在**纯 node 环境**里加载失败
 * （MCP 的 stdio 形态就是纯 node 跑的）。而 dialog 只在「用户手动选文件」
 * 时才用得上 —— 那种场景一定在 GUI 里，electron 必然存在。
 */
function electronDialog(): typeof import('electron').dialog | null {
  try {
    const mod = require('electron') as typeof import('electron');
    return mod?.dialog ?? null;
  } catch {
    return null;
  }
}

/** 主进程打开系统文件选择框，返回落盘后的附件。 */
export async function chatPickFiles(): Promise<{ ok: boolean; reason?: string; attachments: ChatAttachment[] }> {
  const dlg = electronDialog();
  if (!dlg) return { ok: false, reason: '当前环境无法打开系统文件选择框', attachments: [] };
  const r = await dlg.showOpenDialog({
    title: '选择要发送的文件',
    properties: ['openFile', 'multiSelections']
  });
  if (r.canceled || r.filePaths.length === 0) return { ok: true, attachments: [] };
  const out: ChatAttachment[] = [];
  for (const p of r.filePaths) {
    try {
      out.push(attach.saveUpload(userDataDir, path.basename(p), fs.readFileSync(p)));
    } catch (e) {
      return { ok: false, reason: `读取文件失败：${(e as Error).message}`, attachments: out };
    }
  }
  return { ok: true, attachments: out };
}

/** 读取本地图片转 dataURL（渲染层显示内核发来的图片）。 */
export function chatMediaDataUrl(p: string): { ok: boolean; reason?: string; dataUrl?: string } {
  try {
    if (!p || !fs.existsSync(p)) return { ok: false, reason: '文件不存在' };
    const st = fs.statSync(p);
    if (st.size > 20 * 1024 * 1024) return { ok: false, reason: '图片过大，无法预览' };
    const ext = path.extname(p).toLowerCase();
    const mime = ext === '.png' ? 'image/png'
      : ext === '.gif' ? 'image/gif'
      : ext === '.webp' ? 'image/webp'
      : ext === '.bmp' ? 'image/bmp'
      : 'image/jpeg';
    const b64 = fs.readFileSync(p).toString('base64');
    return { ok: true, dataUrl: `data:${mime};base64,${b64}` };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/**
 * 把一张 dataURL 图片存成聊天附件，并推给渲染层（插进当前会话草稿）。
 *
 * 落盘目录用 `chat-uploads/`（不是 `screenshots/`）：内核要按**绝对路径**读这个文件，
 * 两个目录混用会让「附件」和「截图存档」分叉。
 */
export function chatSaveImageAttachment(
  dataUrl: string, prefix = 'shot'
): { ok: boolean; reason?: string; attachment?: ChatAttachment } {
  const m = /^data:image\/[a-z+]+;base64,(.*)$/i.exec(String(dataUrl ?? ''));
  if (!m) return { ok: false, reason: '不是合法的图片 dataURL' };
  const buf = Buffer.from(m[1], 'base64');
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const name = `${prefix}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
  try {
    const a = attach.saveUpload(userDataDir, name, buf);
    publishAttachment(a);
    logInfo(`截图已加入聊天草稿：${a.name}`);
    return { ok: true, attachment: a };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/* ---------------------------- 发送消息 ---------------------------- */

export async function chatSend(
  botId: string, convKey: string, text: string, replyTo?: number, atUserId?: number,
  attachments?: ChatAttachment[]
): Promise<ChatSendResult> {
  const parsed = norm.parseConvKey(convKey);
  if (!parsed) return { ok: false, reason: '会话标识非法' };
  const body = text.trim();
  const list = attachments ?? [];
  if (!body && list.length === 0) return { ok: false, reason: '消息内容不能为空' };
  if (body.length > 5000) return { ok: false, reason: '单条消息过长（上限 5000 字）' };
  if (!storeReady()) return { ok: false, reason: '本地消息存储尚未初始化' };

  // 附件分组：图片走 send_msg 的 image 段；普通文件走 upload_group_file / upload_private_file
  const { images, files } = attach.partitionAttachments(list);

  const built = norm.buildSendMessage(body, replyTo, atUserId);
  const segs = [...built.message, ...attach.buildImageSegments(images)];
  const params: Record<string, unknown> = {
    message_type: parsed.kind,
    ...(parsed.kind === 'group' ? { group_id: parsed.targetId } : { user_id: parsed.targetId }),
    message: segs
  };

  let r: { ok: boolean; data?: unknown; reason?: string };
  if (segs.length > 0) {
    r = await callData(botId, 'send_msg', params);
    if (!r.ok) {
      // 发送失败：把「可重试的载荷」一并返回，界面可以显示失败气泡并重试（上游同款）
      const reason = r.reason ?? '发送失败';
      logWarn(`聊天发送失败：${convKey} → ${reason}`);
      return {
        ok: false,
        reason,
        failed: { text: body, replyTo, atUserId, attachments: list }
      };
    }
  } else {
    r = { ok: true, data: {} };
  }

  // 普通文件：走内核的群/私文件上传接口（与 send_msg 是两条独立链路）
  const fileErrors: string[] = [];
  for (const f of files) {
    const action = parsed.kind === 'group' ? 'upload_group_file' : 'upload_private_file';
    const fp = parsed.kind === 'group'
      ? { group_id: parsed.targetId, file: f.path, name: f.name }
      : { user_id: parsed.targetId, file: f.path, name: f.name };
    const fr = await callData(botId, action, fp);
    if (!fr.ok) fileErrors.push(`${f.name}：${fr.reason ?? '上传失败'}`);
  }

  const d = (r.data ?? {}) as Record<string, unknown>;
  // 负整数 message_id 是 NapCat 常态，正则必须接受负号（QA P1-6）
  const messageId = typeof d.message_id === 'number' && Number.isFinite(d.message_id) ? Math.trunc(d.message_id)
    : typeof d.message_id === 'string' && /^-?\d+$/.test(d.message_id) ? Number(d.message_id) : null;
  const selfId = selfIdOf(botId) ?? 0;
  const now = Math.floor(Date.now() / 1000);
  // 用实际发出的段（含图片）解析，界面气泡才会显示 [图片] 而不是空白
  const segments = norm.parseMessage(segs);
  const msg: ChatMessage = {
    // 有 message_id 用之（可与随后上报的 message_sent 归并）；无则 pending 占位，界面据 id 去重
    id: messageId !== null ? `${botId}:${messageId}` : `${botId}:pending:${now}:${Math.random().toString(36).slice(2, 7)}`,
    botId, convKey, kind: parsed.kind, messageId,
    userId: selfId, self: true, senderName: '我',
    segments,
    text: norm.segmentsToText(segments), // 与类型契约一致：text = segments 拼接（QA P2-3）
    raw: JSON.stringify(segs), time: now,
    ...(replyTo ? { replyTo } : {})
  };
  store.appendMessages(storeDir, botId, convKey, [msg]);
  chatEvents.emit('message', msg);
  logInfo(`聊天发送：${convKey} → message_id=${messageId ?? 'pending'}`);
  // 图片/文字已发出，但文件上传失败时要让用户知道（不能装作全成功）
  if (fileErrors.length > 0) {
    return { ok: true, message: msg, reason: `消息已发送，但以下文件上传失败：${fileErrors.join('；')}` };
  }
  return { ok: true, message: msg };
}

/* ---------------------------- 撤回 / 合并转发 ---------------------------- */

export async function chatRecall(botId: string, messageId: number, convKey?: string): Promise<ChatActionResult> {
  if (!Number.isInteger(messageId)) return { ok: false, reason: '消息 ID 非法' };
  const r = await callData(botId, 'delete_msg', { message_id: messageId });
  if (!r.ok) return { ok: false, reason: r.reason ?? '撤回失败' };
  if (storeReady()) store.markRecalled(storeDir, botId, messageId, convKey);
  return { ok: true, messageId };
}

/**
 * 读取合并转发内容。forward 段的 data.id 是**转发资源 id（resid）**，不是 message_id，
 * 且可能是长数字串/含字母 —— 用字符串原样传给 get_forward_msg 的 `id`（QA P1-1）。
 */
export async function chatForward(botId: string, resId: string): Promise<ChatForwardResult> {
  const id = String(resId ?? '').trim();
  if (!id) return { ok: false, reason: '转发资源 ID 为空' };
  const r = await callData(botId, 'get_forward_msg', { id });
  if (!r.ok) return { ok: false, reason: r.reason ?? '读取合并转发失败' };
  return { ok: true, nodes: norm.normalizeForward(r.data) };
}

/* ---------------------------- 搜索 / 清空 ---------------------------- */

export async function chatSearch(
  botId: string, keyword: string, convKey?: string, limit = 200
): Promise<ChatSearchResult> {
  if (convKey && !norm.parseConvKey(convKey)) return { ok: false, reason: '会话标识非法', messages: [] };
  if (!storeReady()) return { ok: false, reason: '本地消息存储尚未初始化', messages: [] };
  return { ok: true, messages: store.searchMessages(storeDir, botId, keyword, convKey, limit) };
}

export async function chatClear(botId: string, convKey?: string): Promise<ChatActionResult> {
  if (convKey && !norm.parseConvKey(convKey)) return { ok: false, reason: '会话标识非法' };
  if (!storeReady()) return { ok: false, reason: '本地消息存储尚未初始化' };
  const count = store.clearMessages(storeDir, botId, convKey);
  logInfo(`聊天记录已清空：bot=${botId} conv=${convKey ?? '全部'} 影响 ${count} 项`);
  return { ok: true };
}

/* ---------------------------- 实时事件流（委托 onebot-sse） ---------------------------- */

let chatSub: SseSubscription | null = null;

/**
 * 处理一帧 SSE data（文本），解析为消息/撤回事件并落盘推送。
 * 撤回（notice）也在这里就地处理：被动撤回同样生效（QA P1-7）。
 */
function handleEventFrame(text: string, botId: string): void {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return; }
  if (!storeReady()) return;

  // 1) 消息类事件
  const msg = norm.normalizeEvent(parsed, botId);
  if (msg) {
    // 自己发送的 message_sent：尝试与 pending / 已有 message_id 归并去重
    store.appendMessages(storeDir, botId, msg.convKey, [msg]);
    // 未读计数：当前正在看的会话不计未读；自己发的消息也不计（是回显不是新消息）
    if (!msg.self && msg.convKey && msg.convKey !== activeConvKey) {
      unreadMap = unreadMod.incrementUnread(unreadMap, msg.convKey);
      unreadMod.writeUnread(unreadMod.unreadFilePath(userDataDir), unreadMap);
      chatEvents.emit('unread', { unread: { ...unreadMap }, total: unreadMod.totalUnread(unreadMap) });
    }
    chatEvents.emit('message', msg);
    return;
  }
  // 2) 撤回类 notice：本地打标记并推送一条 recalled 占位，让界面重载对应会话历史
  const recall = norm.normalizeRecall(parsed);
  if (recall !== null) {
    if (antiRecall) {
      // 防撤回开启：保留本地已收到的原文，不标记撤回。
      // 仍然推一条占位，让界面重载历史并显示「原文保留」。
      const stub: ChatMessage = {
        id: `${botId}:recall:${recall}`, botId, convKey: '', kind: 'group',
        messageId: recall, userId: 0, self: false, senderName: '', segments: [],
        text: '', raw: '', time: Math.floor(Date.now() / 1000), recalled: true
      };
      chatEvents.emit('message', stub);
      return;
    }
    if (store.markRecalledAll(storeDir, botId, recall)) {
      const stub: ChatMessage = {
        id: `${botId}:recall:${recall}`, botId, convKey: '', kind: 'group',
        messageId: recall, userId: 0, self: false, senderName: '', segments: [],
        text: '', raw: '', time: Math.floor(Date.now() / 1000), recalled: true
      };
      chatEvents.emit('message', stub);
    }
  }
}

export function stopChatEvents(): void {
  // 后台接收开启时不能停掉订阅 —— 否则关掉聊天页就收不到消息了。
  // 页面侧的「关闭实时」只影响页面显示，不影响底层订阅。
  if (backgroundReceive) return;
  pageWantsEvents = false;
  if (chatSub) { chatSub.stop(); chatSub = null; }
}

/**
 * 订阅内核实时消息事件。委托 onebot-sse 统一层：
 * 正确的 httpSseServers 目标 + 路径探测 + generation 竞态防护 + 断线重连（QA P0-1/P1-2/P1-3）。
 * 重复调用先停掉旧订阅（不影响调试台）。
 */
export function startChatEvents(botId: string): { ok: boolean; reason?: string } {
  pageWantsEvents = true;
  if (chatSub) { chatSub.stop(); chatSub = null; }
  const r = subscribeSse(botId, {
    onFrame: (text) => handleEventFrame(text, botId),
    onStatus: (s: ChatEventStatus) => chatEvents.emit('status', s)
  });
  if (!r.ok) return { ok: false, reason: r.reason };
  chatSub = r.sub ?? null;
  logInfo('聊天工作台：已请求订阅实时事件流（目标由 onebot-sse 解析）');
  return { ok: true };
}
