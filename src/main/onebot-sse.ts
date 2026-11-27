/**
 * OneBot 11 事件流（SSE）统一接入层 —— P0 调试台与 P1 聊天工作台共用。
 *
 * 为什么单独一层（QA 复验 P0-1 修复）：
 *   - NapCat 的接入点分两类，混用是致命错误：
 *       · `httpServers`   = HTTP **action** 服务器：框架 POST /<action> 调 API，本应用 onebotCall 走它。
 *       · `httpSseServers`= HTTP **SSE** 服务器：内核建立 SSE 长连接，框架 GET 收事件，有自己独立的
 *         host / port（默认 3002）/ token。事件流必须走它，绝不能用 action 端口 + /events。
 *   - 不同内核 SSE 路径不一致（NapCat `/_events`、SnowLuma `/api/_events`、部分 `/events`、部分根路径 `/`）。
 *     本层做**多路径探测**：先用短 GET 探到第一个返回 200 且是 event-stream 的路径，再在该路径上开长连接。
 *
 * 竞态与可靠性（QA 复验 P1-2 / P1-3 修复）：
 *   - generation：每次订阅递增序号，所有回调（data/end/error/探测）闭包捕获自己的 generation，
 *     只有 == 当前 generation 才生效。旧连接的 end/error 不会清掉新连接引用、不会误报离线。
 *   - 主动停止 vs 重建清理分离：`stop()` 是用户主动停（不再重连）；内部重建只 destroy 旧 req，不发终止状态。
 *   - 断线重连：长连接 end/error 后带退避自动重连（generation 校验），状态区分「已连接 / 重连中 / 已断开」。
 *   - UTF-8 跨 chunk 截断：用 StringDecoder，且单行缓冲有上限，杜绝中文乱码与内存暴涨。
 *
 * token 传递：同时带 `Authorization: Bearer` 头与 `?access_token=`（不同内核接收方式不同，双保险）。
 */
import http from 'node:http';
import https from 'node:https';
import { StringDecoder } from 'node:string_decoder';
import type { IncomingMessage } from 'node:http';
import type { ChatEventStatus } from '../shared/types';
import { readBotEndpoints } from './bot-endpoints';
import { getBot } from './bots';
import { logInfo, logWarn } from './log-tail';

/* ---------------------------- 目标解析 ---------------------------- */

export interface SseTarget {
  ok: boolean;
  reason?: string;
  baseUrl?: string;
  token: string;
  /** 供界面展示：事件流来自哪类接入点 */
  source?: string;
}

/**
 * 解析事件流目标：优先 `httpSseServers`（正确来源），找不到时**不再**回退到 httpServers 的 /events
 * （那是错的），而是给出明确的中文引导：请在接入点里启用一条「HTTP SSE 服务器」。
 */
export function resolveSseTarget(botId: string): SseTarget {
  const bot = getBot(botId);
  if (!bot) return { ok: false, token: '', reason: 'Bot 不存在：可能已被删除，请刷新列表' };
  if (!bot.uin) return { ok: false, token: '', reason: '这只 Bot 还没有 QQ 号：先选号，才知道读哪份 onebot11 配置' };

  const view = readBotEndpoints(botId);
  if (!view.ok) return { ok: false, token: '', reason: view.reason ?? '读不到 OneBot 网络配置' };
  const list = view.network.httpSseServers ?? [];
  for (const item of list) {
    if (item.enable === false) continue;
    const port = Number(item.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    let host = String(item.host ?? '').trim() || '127.0.0.1';
    // 监听 0.0.0.0 / :: 时，客户端要连回环地址
    if (host === '0.0.0.0' || host === '::' || host === '[::]') host = '127.0.0.1';
    const token = String(item.token ?? '').trim();
    return { ok: true, baseUrl: `http://${host}:${port}`, token, source: 'HTTP SSE 服务器(httpSseServers)' };
  }
  return {
    ok: false, token: '',
    reason: '没有启用的 HTTP SSE 服务器接入点：请在「机器人 → 接入点」新增并启用一条「HTTP SSE 服务器」，然后重启 Bot 生效（实时消息不能靠 HTTP 服务器 /events 获得）'
  };
}

/* ---------------------------- 路径探测 ---------------------------- */

/** 候选 SSE 路径（按命中概率排序）。不同内核/版本不一致，逐一探测。 */
const SSE_PATHS = ['/_events', '/events', '/api/_events', '/'];

interface ProbeResult { ok: boolean; path?: string; statusText?: string; }

/**
 * 短探测：GET 候选路径，一拿到响应头就判定并销毁，不读 body（避免挂住）。
 * register 把在途 req 登记给订阅，stop() 时能主动 destroy，避免残留定时器（QA P2 泄漏）。
 */
function probePath(
  baseUrl: string, path: string, token: string,
  register: (req: http.ClientRequest) => void
): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${baseUrl}${path}${token ? `${sep}access_token=${encodeURIComponent(token)}` : ''}`;
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const mod = url.startsWith('https:') ? https : http;
    let settled = false;
    const done = (r: ProbeResult): void => { if (!settled) { settled = true; resolve(r); } };
    try {
      const req = mod.request(url, { method: 'GET', headers }, (res) => {
        const ct = String(res.headers['content-type'] ?? '').toLowerCase();
        // 命中：200 且明确是 event-stream，或响应没给 content-type（部分 SSE 实现不设）。
        // 明确是 html/json 的静态页/错误页不算命中，避免把 action 端口的 404 页面误判成事件流。
        const looksSse = ct.includes('event-stream') || ct === '';
        const ok = res.statusCode === 200 && looksSse;
        done({ ok, path, statusText: `HTTP ${res.statusCode} ${ct || '(无 content-type)'}` });
        res.destroy();
      });
      register(req);
      req.on('error', (err) => done({ ok: false, statusText: err.message }));
      req.setTimeout(2500, () => { req.destroy(); done({ ok: false, statusText: '探测超时' }); });
      req.end();
    } catch (err) {
      done({ ok: false, statusText: (err as Error).message });
    }
  });
}

async function detectSsePath(
  baseUrl: string, token: string,
  register: (req: http.ClientRequest) => void,
  shouldAbort: () => boolean
): Promise<{ path?: string; detail: string; aborted: boolean }> {
  const tried: string[] = [];
  for (const p of SSE_PATHS) {
    if (shouldAbort()) return { detail: '已停止', aborted: true };
    const r = await probePath(baseUrl, p, token, register);
    tried.push(`${p}→${r.statusText ?? '?'}`);
    if (r.ok) return { path: p, detail: tried.join('，'), aborted: false };
  }
  return { detail: tried.join('，'), aborted: shouldAbort() };
}

/* ---------------------------- 订阅（长连接 + 竞态防护 + 重连） ---------------------------- */

export interface SseHandlers {
  /** 一帧 data（已尽力 JSON.parse；解析失败给原始文本） */
  onFrame: (text: string) => void;
  /** 状态变化 */
  onStatus: (s: ChatEventStatus) => void;
}

export interface SseSubscription {
  stop: () => void;
}

const MAX_LINE = 64 * 1024;            // 单行缓冲上限，防内存暴涨
const RECONNECT_BASE_MS = 3000;        // 断线重连基础退避
const RECONNECT_MAX_MS = 30000;        // 退避上限

/**
 * 订阅内核事件流。返回一个可 stop 的句柄。
 * 每个订阅独立维护自己的 generation 与连接，互不挤掉（P0 调试台 / P1 聊天台可同时订阅）。
 */
export function subscribeSse(botId: string, handlers: SseHandlers): { ok: boolean; reason?: string; sub?: SseSubscription } {
  const target = resolveSseTarget(botId);
  if (!target.ok) return { ok: false, reason: target.reason };

  let generation = 0;          // 每次（重）连接递增
  let activeReq: http.ClientRequest | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let frameTimer: NodeJS.Timeout | null = null; // 多 data 行拼帧的寂静兜底
  let stopped = false;         // 用户主动停止 → 不再重连
  let reconnecting = false;    // 防止 end + error 双重调度重连
  let retries = 0;
  const probeReqs = new Set<http.ClientRequest>(); // 在途探测请求，stop 时统一销毁

  const emitStatus = (on: boolean, text: string): void => {
    handlers.onStatus({ on, text });
  };

  const clearReconnect = (): void => {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  };
  const clearFrameTimer = (): void => {
    if (frameTimer) { clearTimeout(frameTimer); frameTimer = null; }
  };
  const destroyAllProbes = (): void => {
    for (const r of probeReqs) { try { r.destroy(); } catch { /* ignore */ } }
    probeReqs.clear();
  };

  /** 断线重连（带退避 + generation 校验 + 去重调度）。重连会重新探测路径（内核可能刚起来）。 */
  function scheduleReconnect(gen: number, why: string): void {
    if (stopped || gen !== generation || reconnecting) return;
    reconnecting = true;
    if (activeReq) { try { activeReq.destroy(); } catch { /* ignore */ } activeReq = null; }
    clearFrameTimer();
    destroyAllProbes();
    const wait = Math.min(RECONNECT_BASE_MS * Math.pow(2, Math.min(retries, 4)), RECONNECT_MAX_MS);
    retries += 1;
    emitStatus(false, `${why}，${Math.round(wait / 1000)}s 后重连…（第 ${retries} 次）`);
    clearReconnect();
    reconnectTimer = setTimeout(() => {
      if (stopped || gen !== generation) return;
      reconnecting = false;
      generation += 1;
      connectWithProbe(generation);
    }, wait);
  }

  /** 开一条长连接（gen 闭包捕获，旧连接回调一律失效）。 */
  function openLongConnection(gen: number, path: string): void {
    if (stopped || gen !== generation) return;
    const sep = path.includes('?') ? '&' : '?';
    const url = `${target.baseUrl}${path}${target.token ? `${sep}access_token=${encodeURIComponent(target.token)}` : ''}`;
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (target.token) headers.Authorization = `Bearer ${target.token}`;
    const mod = url.startsWith('https:') ? https : http;

    let req: http.ClientRequest;
    try {
      req = mod.request(url, { method: 'GET', headers }, (res: IncomingMessage) => {
        if (stopped || gen !== generation) { res.destroy(); return; }
        const ct = String(res.headers['content-type'] ?? '');
        if (res.statusCode !== 200 || (!ct.includes('event-stream') && ct !== '')) {
          res.destroy();
          scheduleReconnect(gen, `事件流响应异常：HTTP ${res.statusCode}`);
          return;
        }
        reconnecting = false;
        retries = 0;
        emitStatus(true, `实时接收中（${path}）`);
        const decoder = new StringDecoder('utf8');
        let buf = '';
        let dataLines: string[] = [];
        // SSE 规范：一个事件由空行分隔，允许多条 data: 行以 \n 拼接成完整帧。
        // 主策略=空行 flush；兼容「内核不发空行」用短寂静定时器（40ms）兜底 flush。
        // 绝不用「单行能 parse 就 flush」——那会把多 data 行拼帧误切（QA P1-C）。
        const flush = (): void => {
          clearFrameTimer();
          if (dataLines.length) {
            const text = dataLines.join('\n');
            dataLines = [];
            handlers.onFrame(text);
          }
        };
        const armFrameTimer = (): void => {
          clearFrameTimer();
          frameTimer = setTimeout(() => {
            if (!stopped && gen === generation) flush();
          }, 40);
        };
        res.on('data', (chunk: Buffer) => {
          if (stopped || gen !== generation) return;
          buf += decoder.write(chunk);
          let idx: number;
          while ((idx = buf.indexOf('\n')) >= 0) {
            let line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (line.length > MAX_LINE || buf.length > MAX_LINE) { // 超长单行/缓冲，丢弃该帧
              buf = ''; dataLines = []; clearFrameTimer(); break;
            }
            if (line.endsWith('\r')) line = line.slice(0, -1);
            if (line.startsWith(':')) continue;     // 注释/心跳
            if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
              armFrameTimer();
            } else if (line === '') flush();
          }
        });
        res.on('end', () => {
          if (stopped || gen !== generation) return;
          flush();
          scheduleReconnect(gen, '事件流连接结束');
        });
      });
      req.on('error', (err) => {
        if (stopped || gen !== generation) return;
        scheduleReconnect(gen, `事件流中断：${err.message}`);
      });
      req.setTimeout(0); // SSE 长连接不设 socket 超时（靠重连兜底）
      req.end();
      activeReq = req;
    } catch (err) {
      scheduleReconnect(gen, `连接失败：${(err as Error).message}`);
    }
  }

  /** 探测路径 → 开长连接；探测失败也纳入退避重连（QA P1-B）。 */
  function connectWithProbe(gen: number): void {
    if (stopped || gen !== generation) return;
    emitStatus(false, '正在探测事件流路径…');
    void detectSsePath(
      target.baseUrl!, target.token,
      (r) => probeReqs.add(r),
      () => stopped || gen !== generation
    ).then((found) => {
      if (stopped || gen !== generation || found.aborted) return;
      if (!found.path) {
        scheduleReconnect(gen, `未找到事件流路径（内核 SSE 接入点可能未启用：${found.detail}）`);
        return;
      }
      logInfo(`OneBot 事件流：${target.baseUrl}${found.path}（探测：${found.detail}）`);
      openLongConnection(gen, found.path);
    }).catch((err) => {
      if (stopped || gen !== generation) return;
      logWarn(`事件流路径探测异常：${(err as Error).message}`);
      scheduleReconnect(gen, `路径探测失败：${(err as Error).message}`);
    });
  }

  // 首次连接：generation 从 0 → 1
  generation += 1;
  connectWithProbe(generation);

  return {
    ok: true,
    sub: {
      stop: () => {
        stopped = true;
        generation += 1; // 让所有在途回调失效
        clearReconnect();
        clearFrameTimer();
        destroyAllProbes();
        if (activeReq) { try { activeReq.destroy(); } catch { /* ignore */ } activeReq = null; }
        emitStatus(false, '已停止实时接收');
      }
    }
  };
}
