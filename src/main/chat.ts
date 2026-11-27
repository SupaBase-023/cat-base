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
import { EventEmitter } from 'node:events';
import type {
  ChatActionResult, ChatConversation, ChatConversationList, ChatEventStatus,
  ChatForwardResult, ChatHistoryResult, ChatMessage, ChatSearchResult, ChatSendResult
} from '../shared/types';
import { onebotCall } from './debug-console';
import { subscribeSse, type SseSubscription } from './onebot-sse';
import { getBot } from './bots';
import { logInfo, logWarn } from './log-tail';
import * as norm from './chat-normalize';
import * as store from './chat-store';

/** 聊天工作台事件总线（供 index.ts 订阅转发渲染层）。 */
export const chatEvents = new EventEmitter();
chatEvents.setMaxListeners(0);

/** 本地存储根目录；由 initChat 注入。 */
let storeDir = '';

export function initChat(userDataDir: string): void {
  storeDir = path.join(userDataDir, 'chat');
  logInfo(`聊天工作台：本地消息目录 ${storeDir}`);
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
    const r = await callData(botId, action, params);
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

/* ---------------------------- 发送消息 ---------------------------- */

export async function chatSend(
  botId: string, convKey: string, text: string, replyTo?: number, atUserId?: number
): Promise<ChatSendResult> {
  const parsed = norm.parseConvKey(convKey);
  if (!parsed) return { ok: false, reason: '会话标识非法' };
  const body = text.trim();
  if (!body) return { ok: false, reason: '消息内容不能为空' };
  if (body.length > 5000) return { ok: false, reason: '单条消息过长（上限 5000 字）' };
  if (!storeReady()) return { ok: false, reason: '本地消息存储尚未初始化' };

  const built = norm.buildSendMessage(body, replyTo, atUserId);
  const params: Record<string, unknown> = {
    message_type: parsed.kind,
    ...(parsed.kind === 'group' ? { group_id: parsed.targetId } : { user_id: parsed.targetId }),
    message: built.message
  };
  const r = await callData(botId, 'send_msg', params);
  if (!r.ok) return { ok: false, reason: r.reason ?? '发送失败' };

  const d = (r.data ?? {}) as Record<string, unknown>;
  // 负整数 message_id 是 NapCat 常态，正则必须接受负号（QA P1-6）
  const messageId = typeof d.message_id === 'number' && Number.isFinite(d.message_id) ? Math.trunc(d.message_id)
    : typeof d.message_id === 'string' && /^-?\d+$/.test(d.message_id) ? Number(d.message_id) : null;
  const selfId = selfIdOf(botId) ?? 0;
  const now = Math.floor(Date.now() / 1000);
  const segments = norm.parseMessage(built.message);
  const msg: ChatMessage = {
    // 有 message_id 用之（可与随后上报的 message_sent 归并）；无则 pending 占位，界面据 id 去重
    id: messageId !== null ? `${botId}:${messageId}` : `${botId}:pending:${now}:${Math.random().toString(36).slice(2, 7)}`,
    botId, convKey, kind: parsed.kind, messageId,
    userId: selfId, self: true, senderName: '我',
    segments,
    text: norm.segmentsToText(segments), // 与类型契约一致：text = segments 拼接（QA P2-3）
    raw: JSON.stringify(built.message), time: now,
    ...(replyTo ? { replyTo } : {})
  };
  store.appendMessages(storeDir, botId, convKey, [msg]);
  chatEvents.emit('message', msg);
  logInfo(`聊天发送：${convKey} → message_id=${messageId ?? 'pending'}`);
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
    chatEvents.emit('message', msg);
    return;
  }
  // 2) 撤回类 notice：本地打标记并推送一条 recalled 占位，让界面重载对应会话历史
  const recall = norm.normalizeRecall(parsed);
  if (recall !== null && store.markRecalledAll(storeDir, botId, recall)) {
    const stub: ChatMessage = {
      id: `${botId}:recall:${recall}`, botId, convKey: '', kind: 'group',
      messageId: recall, userId: 0, self: false, senderName: '', segments: [],
      text: '', raw: '', time: Math.floor(Date.now() / 1000), recalled: true
    };
    chatEvents.emit('message', stub);
  }
}

export function stopChatEvents(): void {
  if (chatSub) { chatSub.stop(); chatSub = null; }
}

/**
 * 订阅内核实时消息事件。委托 onebot-sse 统一层：
 * 正确的 httpSseServers 目标 + 路径探测 + generation 竞态防护 + 断线重连（QA P0-1/P1-2/P1-3）。
 * 重复调用先停掉旧订阅（不影响调试台）。
 */
export function startChatEvents(botId: string): { ok: boolean; reason?: string } {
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
