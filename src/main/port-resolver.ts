import http from 'node:http';
import net from 'node:net';
import type { Instance, PortState } from '../shared/types';
import { getInstancePaths, readConfiguredPort } from './config';
import { logInfo, logWarn } from './log-tail';

/**
 * 地址唯一来源（ux-spec §5.5）：深链 / 地址栏 / 白名单 / 注入过滤 / 外开 / 托盘 / 日志全部调用本模块。
 * 端口来自 Instance.webuiPort（运行时解析结果），任何业务代码不得写死端口常量。
 */

export const PORT_SCAN_COUNT = 100;

/** 动态 WebUI origin；端口未确认时返回 null。 */
export function webuiOrigin(instance: Instance | undefined): string | null {
  if (!instance?.webuiPort || !Number.isInteger(instance.webuiPort)) return null;
  return `http://127.0.0.1:${instance.webuiPort}`;
}

export function webuiBase(instance: Instance | undefined): string | null {
  const origin = webuiOrigin(instance);
  return origin ? `${origin}/webui/` : null;
}

export function deepLink(instance: Instance | undefined, route = '/'): string | null {
  const base = webuiBase(instance);
  if (!base) return null;
  const clean = route.startsWith('/') ? route : `/${route}`;
  return `${base}#${clean}`;
}

/** TCP 可达性探测（300ms），只作辅助信号。 */
export function tcpOpen(port: number, host = '127.0.0.1', timeout = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/**
 * WebUI 特征探测：GET /webui/ 返回 200 且 HTML 含 root 挂载点或 assets 引用才算就绪。
 * 「端口开着」≠ WebUI 就绪（ux-spec §5.2）。
 */
export function webuiFeatureProbe(port: number, host = '127.0.0.1', timeout = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host, port, path: '/webui/', method: 'GET', timeout },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 128_000) req.destroy();
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const ok = status >= 200 && status < 400
            && (/id=["']root["']/.test(raw) || /\/assets\//.test(raw) || /webui/i.test(raw));
          resolve(ok);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('probe timeout')));
    req.on('error', () => resolve(false));
    req.end();
  });
}

export interface ResolvedPort {
  port: number;
  state: PortState;
  source: 'configured' | 'config' | 'scan';
  offset?: number;
}

/**
 * 实际端口发现优先级（高 → 低，ux-spec §5.2）：
 * 1. 实例显式指定端口（实测不符时由上层提示）；
 * 2. shellDir/config/webui.json 中的端口；
 * 3. 起点起连续 100 个端口依次探测 WebUI 特征。
 */
export async function resolveActualPort(instance: Instance, startHint: number): Promise<ResolvedPort | null> {
  if (!Number.isInteger(startHint) || startHint < 1 || startHint > 65535) return null;

  if (instance.webuiPort && instance.portSource === 'configured') {
    const ok = await webuiFeatureProbe(instance.webuiPort);
    if (ok) return { port: instance.webuiPort, state: 'confirmed', source: 'configured' };
    logWarn(`配置端口 ${instance.webuiPort} 与实测不符，已按实际值重新连接`);
  }

  const configPort = readConfiguredPort(instance);
  if (configPort) {
    const ok = await webuiFeatureProbe(configPort);
    if (ok) {
      return {
        port: configPort,
        state: configPort === startHint ? 'confirmed' : 'shifted',
        source: 'config',
        offset: configPort - startHint
      };
    }
  }

  for (let i = 0; i < PORT_SCAN_COUNT; i += 1) {
    const port = startHint + i;
    if (port > 65535) break;
    // 先 TCP 快速过滤，避免对未监听端口做完整 HTTP 请求。
    if (!(await tcpOpen(port))) continue;
    if (await webuiFeatureProbe(port)) {
      if (i > 0) logWarn(`默认端口被占用，内核已改用 ${port}（自动偏移 +${i}）`);
      return { port, state: i > 0 ? 'shifted' : 'confirmed', source: 'scan', offset: i };
    }
  }
  logInfo(`连续 ${PORT_SCAN_COUNT} 个候选端口均未发现 WebUI 特征响应`);
  return null;
}

export function staticAssetsOk(instance: Instance | undefined): boolean {
  const paths = getInstancePaths(instance);
  if (!paths) return false;
  try {
    const fs = require('node:fs') as typeof import('node:fs');
    return fs.existsSync(`${paths.staticDir}/index.html`) && fs.existsSync(`${paths.staticDir}/assets`);
  } catch {
    return false;
  }
}
