import http from 'node:http';

/**
 * NapCat HTTP API 通用客户端。端口一律由调用方从 Instance.webuiPort 传入，
 * 本模块不持有任何端口常量（ux-spec §5.5 唯一地址来源原则）。
 */
export function postApi<T = unknown>(
  route: string,
  body: Record<string, unknown>,
  port: number,
  credential?: string,
  timeout = 2000
): Promise<{ status: number; data: T }> {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      reject(new Error('WebUI 端口尚未确认'));
      return;
    }
    const payload = JSON.stringify(body);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(payload))
    };
    if (credential) headers.Authorization = `Bearer ${credential}`;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: route.startsWith('/api') ? route : `/api${route}`,
        method: 'POST',
        headers,
        timeout
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > 2_000_000) req.destroy(new Error('响应过大'));
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, data: (raw ? JSON.parse(raw) : {}) as T });
          } catch (e) {
            reject(new Error(`响应不是合法 JSON：${(e as Error).message}`));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

export interface LoginResponse {
  code?: number;
  message?: string;
  data?: { Credential?: string };
}

/** SHA256(token + ".napcat") 小写 hex → POST <动态端口>/api/auth/login。 */
export function loginCredential(token: string, port: number, totpCode?: string): Promise<LoginResponse> {
  const crypto = require('node:crypto') as typeof import('node:crypto');
  const hash = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex').toLowerCase();
  const body: Record<string, unknown> = { hash };
  if (totpCode) body.totpCode = totpCode;
  return postApi<LoginResponse>('/api/auth/login', body, port, undefined, 3000).then((r) => r.data);
}

export interface QQInfo {
  uin?: string;
  nick?: string;
}

/** 从 WebUI 读取登录态账号信息（只读，脱敏由渲染层处理）。 */
export async function fetchQQInfo(port: number, credential?: string): Promise<QQInfo | null> {
  try {
    const r = await postApi<{ code?: number; data?: QQInfo }>(
      '/api/QQLogin/GetQQLoginInfo', {}, port, credential, 1200
    );
    if (r.status !== 200) return null;
    const d = r.data?.data ?? (r.data as QQInfo);
    if (d && (d.uin || d.nick)) return d;
    return null;
  } catch {
    return null;
  }
}

/** 接入点（OneBot 等）就绪状态；下游类型不进入底座模型，只统计数量。 */
export async function fetchEndpointStatus(
  port: number,
  credential?: string
): Promise<{ count: number; total: number }> {
  try {
    const r = await postApi<{ code?: number; data?: unknown }>(
      '/api/OneBot/GetOneBotList', {}, port, credential, 1200
    );
    if (r.status !== 200) return { count: 0, total: 0 };
    const raw = r.data?.data ?? r.data;
    if (!Array.isArray(raw)) return { count: 0, total: 0 };
    let count = 0;
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const enabled = obj.enable !== false && obj.enabled !== false;
      const online = obj.online === true || obj.running === true || obj.status === 'running';
      if (enabled) {
        if (online) count += 1;
      }
    }
    return { count, total: raw.length };
  } catch {
    return { count: 0, total: 0 };
  }
}

/** 快速登录账号列表（能力来自 WebUI，外壳只取结果回填 uin）。 */
export async function fetchQuickLoginUins(port: number, credential?: string): Promise<string[]> {
  try {
    const r = await postApi<{ code?: number; data?: unknown }>(
      '/api/QQLogin/GetQuickLoginList', {}, port, credential, 1500
    );
    if (r.status !== 200) return [];
    const raw = r.data?.data ?? r.data;
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string') {
        if (/^\d+$/.test(item)) out.push(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const uin = obj.uin ?? obj.Uin ?? obj.account ?? obj.qq;
        if (uin !== undefined && /^\d+$/.test(String(uin))) out.push(String(uin));
      }
    }
    return Array.from(new Set(out)).slice(0, 20);
  } catch {
    return [];
  }
}
