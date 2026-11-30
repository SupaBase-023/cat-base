/**
 * P2-9 跨机端口转发（SSH 隧道）。
 *
 * ## 为什么需要
 * 远端 Linux 上跑的 Bot，它的 OneBot 端口（默认 3000）在远端机器上。
 * 本机的应用端框架（NoneBot2 / AstrBot…）要连它，有两种办法：
 *   1. 让框架直接连 `远端IP:3000` —— 要求远端端口对外网开放，**不安全**
 *   2. **在本机开一个端口，通过 SSH 隧道转发到远端** —— 只有 SSH 一个入口对外
 * 第 2 种就是这里实现的：本地监听 127.0.0.1:<localPort>，
 * 每次有连接进来就通过 SSH 通道转到远端 127.0.0.1:<remotePort>。
 *
 * 参照上游 NapCatQQ-Desktop 的做法（跨机与容器对接按拓扑建立转发）。
 *
 * ## 安全
 * - 只监听 **127.0.0.1**（不对外暴露）
 * - 目标端口必须是「合法的 TCP 端口」，且转发目标是远端回环地址
 */
import net from 'node:net';
import type { RemoteProfile, RemoteSecret } from '../shared/types';
import { connectRemote, closeRemote, explainError } from './remote-exec';
import { logError, logInfo, logWarn } from './log-tail';
import type { Client } from 'ssh2';

export interface TunnelInfo {
  id: string;
  /** 远端档案 id */
  profileId: string;
  /** 本机监听端口（127.0.0.1） */
  localPort: number;
  /** 远端目标端口 */
  remotePort: number;
  /** 启动时间 */
  startedAt: number;
}

export interface TunnelStartResult {
  ok: boolean;
  reason?: string;
  info?: TunnelInfo;
}

interface LiveTunnel extends TunnelInfo {
  server: net.Server;
  client: Client;
}

const tunnels = new Map<string, LiveTunnel>();

/** 端口号是否合法（纯函数）。 */
export function isValidPort(p: number): boolean {
  return Number.isInteger(p) && p > 0 && p <= 65535;
}

/**
 * 找一个真正空闲的本地端口（**真的 bind 一下再放掉**，不是猜）。
 *
 * 之前用「同步 listen + 立刻 close」判断占用是不可靠的：listen 是异步的，
 * 端口可能还没 bind 上就被 close，结果「占用」判断恒为 false，
 * 真启动转发时会撞 EADDRINUSE。
 */
export async function pickLocalPort(start = 15000, end = 15999): Promise<number> {
  for (let p = start; p <= end; p += 1) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(p, '127.0.0.1', () => {
        srv.close(() => resolve(true));
      });
    });
    if (free) return p;
  }
  return start;
}

/**
 * 启动一条转发。
 *
 * @param remotePort 远端目标端口（如 OneBot 的 3000）
 * @param localPort  本机监听端口；留空自动挑一个
 */
export async function startTunnel(
  profile: RemoteProfile,
  secret: RemoteSecret | undefined,
  remotePort: number,
  localPort?: number
): Promise<TunnelStartResult> {
  if (!isValidPort(remotePort)) {
    return { ok: false, reason: `远端端口不合法：${remotePort}` };
  }
  const id = `${profile.id}:${remotePort}`;
  const existing = tunnels.get(id);
  if (existing) {
    return { ok: true, info: toInfo(existing) };
  }

  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;

    const port = localPort && isValidPort(localPort) ? localPort : await pickLocalPort();
    const server = net.createServer((socket) => {
      // 每个进来的连接都开一条 SSH 转发通道
      try {
        client!.forwardOut('127.0.0.1', port, '127.0.0.1', remotePort, (err, stream) => {
          if (err) {
            logWarn(`端口转发失败（${profile.host}:${remotePort}）：${explainError(err)}`);
            try { socket.destroy(); } catch { /* ignore */ }
            return;
          }
          socket.pipe(stream).pipe(socket);
          stream.on('error', () => { try { socket.destroy(); } catch { /* ignore */ } });
          socket.on('error', () => { try { stream.destroy(); } catch { /* ignore */ } });
        });
      } catch (err) {
        logWarn(`端口转发异常：${(err as Error).message}`);
        try { socket.destroy(); } catch { /* ignore */ }
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });

    const info: LiveTunnel = {
      id,
      profileId: profile.id,
      localPort: port,
      remotePort,
      startedAt: Date.now(),
      server,
      client
    };
    tunnels.set(id, info);
    logInfo(`端口转发已建立：127.0.0.1:${port} → ${profile.username}@${profile.host}:${remotePort}`);
    return { ok: true, info: toInfo(info) };
  } catch (err) {
    const msg = explainError(err as Error, profile);
    logError(`端口转发启动失败：${msg}`);
    closeRemote(client);
    return { ok: false, reason: msg };
  }
}

/** 停掉一条转发。 */
export function stopTunnel(id: string): boolean {
  const t = tunnels.get(id);
  if (!t) return false;
  tunnels.delete(id);
  try { t.server.close(); } catch { /* ignore */ }
  closeRemote(t.client);
  logInfo(`端口转发已关闭：127.0.0.1:${t.localPort} → ${t.remotePort}`);
  return true;
}

/** 停掉某档案的全部转发。 */
export function stopTunnelsOf(profileId: string): number {
  let n = 0;
  for (const id of [...tunnels.keys()]) {
    if (id.startsWith(`${profileId}:`)) { stopTunnel(id); n += 1; }
  }
  return n;
}

/** 当前所有转发（只读快照）。 */
export function listTunnels(): TunnelInfo[] {
  return [...tunnels.values()].map(toInfo);
}

function toInfo(t: LiveTunnel): TunnelInfo {
  return {
    id: t.id,
    profileId: t.profileId,
    localPort: t.localPort,
    remotePort: t.remotePort,
    startedAt: t.startedAt
  };
}

/** 转发 id 的规范形式（纯函数）。 */
export function tunnelId(profileId: string, remotePort: number): string {
  return `${profileId}:${remotePort}`;
}

/** 停掉全部（应用退出时调用）。 */
export function stopAllTunnels(): void {
  for (const id of [...tunnels.keys()]) stopTunnel(id);
}
