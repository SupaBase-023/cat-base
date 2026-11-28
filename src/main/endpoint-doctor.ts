/**
 * 接入点「一键补齐」：给某只 Bot 的运行时补齐**底座自己要用**的两条接入点。
 *
 * ## 为什么要它
 * ------------
 * 聊天工作台与 OneBot 调试台走 `network.httpServers`（HTTP action），
 * 实时消息走 `network.httpSseServers`（HTTP SSE）。
 * 这两条接入点是**底座自己依赖的**，却曾经只能由用户手工在接入点页添加 ——
 * 真机上就出现过「配置里一条 HTTP 接入点都没有 → 聊天工作台与调试台整个不可用」，
 * 而系统不会说任何话。
 *
 * ## 边界（很重要）
 * ----------------
 * - **只补底座自己需要的两类**（httpServers / httpSseServers）。
 *   反向 WS（websocketClients）属于**下游框架**的事（NoneBot / AstrBot / Karin 连过来），
 *   底座不知道该连哪、连什么端口，所以绝不擅自添加。
 * - **只补缺失的**：已有可用接入点就不动它，一条都不改。
 * - 复用 `bot-endpoints.ts` 的写入层：合并写 + `.bak` 备份 + 原子写 + 主进程再校验一次，
 *   不另起一套写盘逻辑。
 * - 写完**必须重启该 Bot** 才生效（内核只在启动时读一次 onebot11 配置）。
 */
import net from 'node:net';
import type { EndpointKind } from '../shared/endpoints';
import { readBotEndpoints, saveBotEndpoint } from './bot-endpoints';
import { botRunning, getBot, isPortFree, startBot, stopBot } from './bots';

/** 探一个本机 TCP 端口通不通（只连回环，800ms 超时）。 */
export function probeTcpPort(port: number, timeoutMs = 800): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (v: boolean): void => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(port, '127.0.0.1');
  });
}

/** 端口偏好：先试内核文档里最常见的两个（3000 / 3002），再往后找空闲端口。 */
const HTTP_PORT_PREFERENCE = [3000, 3003, 3005, 3006, 3007, 3008, 3009, 3010, 3011, 3012];
const SSE_PORT_PREFERENCE = [3002, 3004, 3013, 3014, 3015, 3016, 3017, 3018, 3019, 3020];

export interface EnsureEndpointItem {
  kind: EndpointKind;
  name: string;
  host: string;
  port: number;
  /** true = 这次新建的；false = 本来就有，没动 */
  created: boolean;
  /** 失败时的原因 */
  reason?: string;
}

export interface EnsureEndpointsResult {
  ok: boolean;
  reason?: string;
  items: EnsureEndpointItem[];
  /** 是否执行了重启，以及重启结果 */
  restart?: { attempted: boolean; ok: boolean; reason?: string };
}

function portOf(item: Record<string, unknown>): number {
  const p = Number(item.port);
  return Number.isInteger(p) && p > 0 && p <= 65535 ? p : 0;
}

/** 一条接入点是否「可用」：启用 + 端口合法。 */
export function isUsableServer(item: Record<string, unknown>): boolean {
  return item.enable !== false && portOf(item) > 0;
}

/** 从已有接入点里挑出可用的那条（与底座取地址的口径一致：第一个可用的）。 */
export function findUsableServer(list: Array<Record<string, unknown>>): Record<string, unknown> | null {
  for (const item of list) {
    if (isUsableServer(item)) return item;
  }
  return null;
}

/** 所有已被占用的端口（WebUI 端口 + 各类接入点端口），避免撞车。 */
function usedPorts(botPort: number | undefined, groups: Record<string, Array<Record<string, unknown>> | undefined>): Set<number> {
  const out = new Set<number>();
  if (botPort && botPort > 0) out.add(botPort);
  for (const list of Object.values(groups)) {
    for (const item of list ?? []) {
      const p = portOf(item);
      if (p) out.add(p);
    }
  }
  return out;
}

/** 选一个没人用的空闲端口。 */
async function pickPort(preference: number[], used: Set<number>): Promise<number> {
  for (const p of preference) {
    if (used.has(p)) continue;
    if (await isPortFree(p)) return p;
  }
  // 偏好端口都被占：在 3000~3100 里扫
  for (let p = 3000; p <= 3100; p += 1) {
    if (used.has(p)) continue;
    if (await isPortFree(p)) return p;
  }
  return 0;
}

/**
 * 给 Bot 补齐 HTTP action + SSE 两条接入点；可选地重启它让配置生效。
 *
 * @param botId   目标 Bot
 * @param restart 是否在补完后重启该 Bot（默认 true；内核只在启动时读配置，不重启等于没改）
 */
export async function ensureCoreEndpoints(
  botId: string,
  opts: { restart?: boolean; startIfStopped?: boolean } = {}
): Promise<EnsureEndpointsResult> {
  const restartOpt = opts.restart !== false;
  const startIfStopped = opts.startIfStopped === true;
  const bot = getBot(botId);
  if (!bot) return { ok: false, reason: `找不到 Bot：${botId}（可能已被删除，请刷新列表）`, items: [] };
  if (!bot.uin) {
    return { ok: false, reason: '这只 Bot 还没有 QQ 号：内核的 onebot11 配置按 QQ 号分文件，没有号就不知道该写哪一份', items: [] };
  }

  const view = readBotEndpoints(botId);
  if (!view.ok) {
    return { ok: false, reason: view.reason ?? '读不到该 Bot 的 onebot11 配置', items: [] };
  }

  const groups: Record<string, Array<Record<string, unknown>> | undefined> = {
    httpServers: view.network.httpServers,
    httpSseServers: view.network.httpSseServers,
    httpClients: view.network.httpClients,
    websocketServers: view.network.websocketServers,
    websocketClients: view.network.websocketClients
  };
  const used = usedPorts(bot.port, groups);
  const items: EnsureEndpointItem[] = [];
  let created = 0;

  // ---- 1. HTTP action 接入点（聊天工作台 / 调试台靠它）----
  {
    const kind: EndpointKind = 'httpServers';
    const existing = findUsableServer(view.network.httpServers ?? []);
    if (existing) {
      items.push({
        kind, name: String(existing.name ?? '未命名'), host: String(existing.host ?? '127.0.0.1'),
        port: portOf(existing), created: false
      });
    } else {
      const port = await pickPort(HTTP_PORT_PREFERENCE, used);
      if (!port) {
        items.push({ kind, name: '', host: '', port: 0, created: false, reason: '找不到空闲端口（3000~3100 都被占了）' });
      } else {
        const r = saveBotEndpoint(botId, kind, null, {
          enable: true,
          name: '',
          host: '127.0.0.1',
          port,
          token: '',
          reportSelfMessage: false,
          messagePostFormat: 'array',
          enableCors: true,
          enableWebsocket: false,
          debug: false
        });
        if (r.ok) {
          used.add(port);
          created += 1;
          items.push({ kind, name: r.result?.savedIndex !== undefined ? `第 ${r.result.savedIndex + 1} 条` : 'http-server-1', host: '127.0.0.1', port, created: true });
        } else {
          items.push({ kind, name: '', host: '127.0.0.1', port, created: false, reason: r.reason ?? '写入失败' });
        }
      }
    }
  }

  // ---- 2. SSE 接入点（实时消息靠它）----
  {
    const kind: EndpointKind = 'httpSseServers';
    const existing = findUsableServer(view.network.httpSseServers ?? []);
    if (existing) {
      items.push({
        kind, name: String(existing.name ?? '未命名'), host: String(existing.host ?? '127.0.0.1'),
        port: portOf(existing), created: false
      });
    } else {
      const port = await pickPort(SSE_PORT_PREFERENCE, used);
      if (!port) {
        items.push({ kind, name: '', host: '', port: 0, created: false, reason: '找不到空闲端口（3000~3100 都被占了）' });
      } else {
        const r = saveBotEndpoint(botId, kind, null, {
          enable: true,
          name: '',
          host: '127.0.0.1',
          port,
          token: '',
          debug: false
        });
        if (r.ok) {
          used.add(port);
          created += 1;
          items.push({ kind, name: r.result?.savedIndex !== undefined ? `第 ${r.result.savedIndex + 1} 条` : 'sse-server-1', host: '127.0.0.1', port, created: true });
        } else {
          items.push({ kind, name: '', host: '127.0.0.1', port, created: false, reason: r.reason ?? '写入失败' });
        }
      }
    }
  }

  // ---- 3. 重启让配置生效（内核只在启动时读一次 onebot11 配置）----
  // 判定「要不要动进程」，不能只看「这次有没有新建」：
  // 接入点早就配好了、但内核是在配置写盘之前启动的，它照样没读到新配置。
  // 所以还要看：内核在不在跑？action 端口通不通？
  let restart: EnsureEndpointsResult['restart'];
  const wasRunning = botRunning(botId);
  const actionPort = portOf(view.network.httpServers?.find((x) => isUsableServer(x)) ?? {});
  const actionReachable = actionPort > 0 ? await probeTcpPort(actionPort) : false;

  if (!restartOpt) {
    restart = { attempted: false, ok: true, reason: '调用方指定了 restart=false：配置已写好，但没有重启该 Bot（内核只在启动时读配置，需要重启才生效）' };
  } else if (!wasRunning) {
    if (!startIfStopped) {
      restart = { attempted: false, ok: true, reason: '该 Bot 当时没在运行，配置已写好，下次启动自然生效' };
    } else {
      // 「让配置生效」= 内核必须重新读一次配置。Bot 没在跑就直接把它拉起来。
      const started = await startBot(botId);
      restart = {
        attempted: true,
        ok: started.ok,
        reason: started.ok
          ? '该 Bot 当时没在运行，已直接启动它（内核启动时读取新配置）'
          : `启动失败：${started.reason ?? '未知原因'}（配置已写入，手动启动该 Bot 也会生效）`
      };
    }
  } else if (created > 0 || !actionReachable) {
    // 配置变了，或 action 端口压根不通（内核没读到配置 / 还没起来）→ 都得重启
    const stopped = await stopBot(botId);
    if (!stopped.ok) {
      restart = { attempted: true, ok: false, reason: `停止失败：${stopped.reason ?? '未知原因'}（配置已写入，手动重启该 Bot 也会生效）` };
    } else {
      const started = await startBot(botId);
      restart = {
        attempted: true,
        ok: started.ok,
        reason: started.ok
          ? (created > 0 ? '已重启，新接入点生效' : '已重启（此前 action 端口不通，重启后重新读取配置）')
          : `重启失败：${started.reason ?? '未知原因'}`
      };
    }
  } else {
    restart = { attempted: false, ok: true, reason: '接入点本来就齐全，内核也在跑且 action 端口可连，不需要重启' };
  }

  const failed = items.filter((i) => i.reason).map((i) => `${i.kind}：${i.reason}`);
  return {
    ok: failed.length === 0,
    reason: failed.length > 0 ? failed.join('；') : undefined,
    items,
    restart
  };
}
