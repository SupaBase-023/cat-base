/**
 * OneBot 11 调试台（主进程）。
 *
 * 目标：复刻 NapCatQQ-Desktop 的 OneBot 调试台 —— 查接口、填参、看回包、实时事件流。
 *
 * 数据源（不依赖内核 WebUI 路由，直接读磁盘真实配置，与 bot-endpoints.ts 同一套口径）：
 *   - 调用目标 = `<runtimeRoot>/config/onebot11_<uin>.json` 的 `network.httpServers` 里
 *     第一条「enable 且 port 有效」的 HTTP 服务器。地址 = http://<host>:<port>。
 *   - 鉴权 token = 该 httpServers 条目的 `token` 字段（OneBot access token，不是 WebUI token）。
 *
 * HTTP 调用约定（与 OneBot 11 / NapCat 一致）：
 *   - POST http://<host>:<port>/<action>，body = params（JSON），Content-Type: application/json。
 *   - 有 token 时带 `Authorization: Bearer <token>`。
 *   - 成功判定：HTTP 2xx 且回包 retcode === 0（或 status === 'ok' / 'async'）。
 *
 * 事件流：
 *   - 通过 HTTP SSE 订阅内核事件：GET http://<host>:<port>/events（带 token）。
 *   - 逐行透传 `data: {...}` 到渲染层（`onebot-debug:event`）。
 *   - 同一时刻只允许一个事件流连接（单例），避免多订阅打满内核。
 */
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { OneBotActionDef, OneBotDebugResult, OneBotDebugTarget } from '../shared/types';
import { readBotEndpoints } from './bot-endpoints';
import { getBot } from './bots';
import { logInfo, logWarn } from './log-tail';
import { subscribeSse, type SseSubscription } from './onebot-sse';

/* ---------------------------- Action 定义 ---------------------------- */

/**
 * 常用 OneBot 11 Action + 参数字段。
 * 覆盖调试最常用的：状态查询、收发消息、群/好友查询、撤回、戳一戳、资料。
 */
export const ONEBOT_ACTIONS: OneBotActionDef[] = [
  { action: 'get_login_info', label: '获取登录号信息', fields: [] },
  { action: 'get_status', label: '获取运行状态', fields: [] },
  { action: 'get_version_info', label: '获取版本信息', fields: [] },
  { action: 'get_friend_list', label: '获取好友列表', fields: [] },
  { action: 'get_group_list', label: '获取群列表', fields: [] },
  {
    action: 'get_group_member_list', label: '获取群成员列表',
    fields: [{ key: 'group_id', label: '群号', required: true, placeholder: '如 123456789' }]
  },
  {
    action: 'send_private_msg', label: '发送私聊消息',
    fields: [
      { key: 'user_id', label: '对方 QQ 号', required: true, placeholder: '如 10001' },
      { key: 'message', label: '消息内容', required: true, placeholder: '纯文本，或 [CQ:image,file=...] 等 CQ 码' }
    ]
  },
  {
    action: 'send_group_msg', label: '发送群消息',
    fields: [
      { key: 'group_id', label: '群号', required: true, placeholder: '如 123456789' },
      { key: 'message', label: '消息内容', required: true, placeholder: '纯文本，或 CQ 码' }
    ]
  },
  {
    action: 'send_msg', label: '发送消息（自动区分）',
    fields: [
      { key: 'message_type', label: '类型', required: true, placeholder: 'private 或 group' },
      { key: 'user_id', label: '对方 QQ 号（私聊）', required: false },
      { key: 'group_id', label: '群号（群聊）', required: false },
      { key: 'message', label: '消息内容', required: true }
    ]
  },
  {
    action: 'delete_msg', label: '撤回消息',
    fields: [{ key: 'message_id', label: '消息 ID', required: true, placeholder: '如 -2147483648' }]
  },
  {
    action: 'get_msg', label: '获取消息',
    fields: [{ key: 'message_id', label: '消息 ID', required: true }]
  },
  {
    action: 'get_forward_msg', label: '获取合并转发内容',
    fields: [{ key: 'message_id', label: '消息 ID', required: true }]
  },
  {
    action: 'send_like', label: '发送好友赞',
    fields: [
      { key: 'user_id', label: '对方 QQ 号', required: true },
      { key: 'times', label: '次数', required: false, placeholder: '默认 1，上限 10' }
    ]
  },
  {
    action: 'get_stranger_info', label: '获取陌生人信息',
    fields: [{ key: 'user_id', label: 'QQ 号', required: true }]
  },
  {
    action: 'get_group_info', label: '获取群信息',
    fields: [{ key: 'group_id', label: '群号', required: true }]
  },
  {
    action: 'set_group_card', label: '设置群名片',
    fields: [
      { key: 'group_id', label: '群号', required: true },
      { key: 'user_id', label: '成员 QQ 号', required: true },
      { key: 'card', label: '名片内容', required: false }
    ]
  },
  { action: 'get_cookies', label: '获取 Cookies', fields: [] },
  { action: 'get_csrf_token', label: '获取 CSRF Token', fields: [] }
];

/* ---------------------------- 目标解析 ---------------------------- */

interface HttpServerEntry {
  host: string;
  port: number;
  token: string;
}

/** 从 onebot11 配置里找第一条「enable 且 port 有效」的 HTTP 服务器。 */
function pickHttpServer(botId: string): HttpServerEntry | null {
  const view = readBotEndpoints(botId);
  if (!view.ok) return null;
  const list = view.network.httpServers ?? [];
  for (const item of list) {
    if (item.enable === false) continue;
    const port = Number((item as Record<string, unknown>).port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const host = String((item as Record<string, unknown>).host ?? '127.0.0.1').trim() || '127.0.0.1';
    const token = String((item as Record<string, unknown>).token ?? '').trim();
    return { host, port, token };
  }
  return null;
}

export function onebotTarget(botId: string): OneBotDebugTarget {
  const bot = getBot(botId);
  if (!bot) return { ok: false, reason: 'Bot 不存在：可能已被删除，请刷新列表' };
  if (!bot.uin) return { ok: false, reason: '这只 Bot 还没有 QQ 号：先选号，才知道读哪份 onebot11 配置' };
  const srv = pickHttpServer(botId);
  if (!srv) {
    return {
      ok: false,
      reason: '没有可用的 HTTP 服务器接入点：请在「机器人 → 接入点」里新增并启用一条 httpServers，然后重启该 Bot 生效'
    };
  }
  return { ok: true, baseUrl: `http://${srv.host}:${srv.port}`, hasToken: srv.token.length > 0 };
}

/* ---------------------------- HTTP 调用 ---------------------------- */

function rawRequest(url: string, options: http.RequestOptions, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.request(url, options, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(15_000, () => req.destroy(new Error('请求超时（15s）')));
    if (body) req.write(body);
    req.end();
  });
}

export async function onebotCall(botId: string, action: string, params: Record<string, unknown>): Promise<OneBotDebugResult> {
  const target = onebotTarget(botId);
  if (!target.ok) return { ok: false, status: null, body: '', reason: target.reason, elapsedMs: 0 };

  const srv = pickHttpServer(botId)!;
  const url = `${target.baseUrl}/${action}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (srv.token) headers.Authorization = `Bearer ${srv.token}`;

  const started = Date.now();
  try {
    const { status, body } = await rawRequest(url, { method: 'POST', headers }, JSON.stringify(params ?? {}));
    const elapsedMs = Date.now() - started;
    // 成功判定：HTTP 2xx 且 retcode===0 或 status==='ok'/'async'
    let ok = status >= 200 && status < 300;
    if (ok) {
      try {
        const j = JSON.parse(body) as { retcode?: number; status?: string };
        ok = j.retcode === 0 || j.status === 'ok' || j.status === 'async';
      } catch { /* 非 JSON 回包，保持 HTTP 状态判定 */ }
    }
    logInfo(`OneBot 调试：${action} → HTTP ${status}（${elapsedMs}ms）`);
    return { ok, status, body, elapsedMs };
  } catch (err) {
    const elapsedMs = Date.now() - started;
    const msg = (err as Error).message;
    logWarn(`OneBot 调试 ${action} 失败：${msg}`);
    return { ok: false, status: null, body: '', reason: msg, elapsedMs };
  }
}

/* ---------------------------- 事件流（SSE） ----------------------------
 * 统一委托给 onebot-sse.ts：正确的 httpSseServers 目标 + 路径探测 + generation 竞态防护 + 重连。
 * 这里只做「调试台视图」的适配：把原始帧文本透传给渲染层，状态变化也作为文本提示。
 * action 调用（onebotCall）仍走 httpServers，二者彻底解耦（QA 复验 P0-1 修复）。
 */

let debugSub: SseSubscription | null = null;

/** 订阅内核事件流。调试台与聊天台各自持有独立订阅，互不挤掉。 */
export function startEventStream(botId: string, onEvent: (text: string) => void): { ok: boolean; reason?: string } {
  // 先停掉本视图的上一条订阅（不影响聊天台）
  if (debugSub) { debugSub.stop(); debugSub = null; }
  const r = subscribeSse(botId, {
    onFrame: (text) => onEvent(`${text}\n`),
    onStatus: (s) => onEvent(`\n[事件流] ${s.text}\n`)
  });
  if (!r.ok) return { ok: false, reason: r.reason };
  debugSub = r.sub ?? null;
  logInfo(`OneBot 调试：已请求订阅事件流（目标由 onebot-sse 解析）`);
  return { ok: true };
}

export function stopEventStreamPublic(): void {
  if (debugSub) { debugSub.stop(); debugSub = null; }
}
