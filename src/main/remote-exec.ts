/**
 * SSH 传输层：连接、执行命令、上传文件。
 * 只做「连得上、跑得动」这一层，不掺业务；部署流程在 remote-deploy.ts。
 *
 * 主机指纹策略：首次连接记录指纹并显示给用户；之后指纹变了就拒绝连接
 * （防止中间人 / 或者你连到了另一台机器）。不做 TOFU 静默信任。
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { Client } from 'ssh2';
import type { RemoteProfile, RemoteSecret } from '../shared/types';
import { logError, logInfo } from './log-tail';

export interface Connected {
  client: Client;
  fingerprint: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 单引号包裹，内部单引号转义；所有拼进远端命令的路径都过这里。 */
export function shellQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function fingerprintOf(key: Buffer): string {
  return `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** 把 ssh2 的英文错误翻译成能照做的中文。 */
export function explainError(err: Error, profile?: RemoteProfile): string {
  const msg = err.message || String(err);
  const host = profile ? `${profile.username}@${profile.host}:${profile.port}` : '';
  if (/All configured authentication methods failed/i.test(msg)) {
    return `认证失败（${host}）：用户名、密码或密钥不对；也可能是服务器只允许密钥登录`;
  }
  if (/Cannot parse privateKey|bad passphrase|Encrypted private key/i.test(msg)) {
    return '私钥读不出来或口令不对：确认选的是私钥文件（不是 .pub），有口令的话要填';
  }
  if (/ECONNREFUSED/i.test(msg)) return `连接被拒绝（${host}）：端口没开、服务没启动，或被防火墙挡了`;
  if (/ENOTFOUND|getaddrinfo/i.test(msg)) return '主机地址解析不到：检查 IP/域名是否写错';
  if (/ETIMEDOUT|Timed out|timeout/i.test(msg)) return '连接超时：网络不通，或云服务器安全组没放行这个端口';
  if (/Host fingerprint mismatch/i.test(msg)) return msg;
  return msg;
}

export function connectRemote(profile: RemoteProfile, secret?: RemoteSecret): Promise<Connected> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let fingerprint = '';
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      try { client.end(); } catch { /* 忽略 */ }
      reject(err);
    };

    client.on('ready', () => {
      if (settled) return;
      if (profile.knownFingerprint && fingerprint && profile.knownFingerprint !== fingerprint) {
        fail(new Error(`Host fingerprint mismatch：主机指纹变了（记录的是 ${profile.knownFingerprint}，这次是 ${fingerprint}）。如果不是你换过服务器，请先确认安全。`));
        return;
      }
      settled = true;
      resolve({ client, fingerprint });
    });
    client.on('error', (err) => fail(new Error(explainError(err, profile))));
    client.on('close', () => {
      if (!settled) fail(new Error('连接在握手阶段被关闭：检查端口与服务器是否允许该用户登录'));
    });

    const config: Parameters<Client['connect']>[0] = {
      host: profile.host,
      port: profile.port || 22,
      username: profile.username,
      readyTimeout: 20000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      hostVerifier: (key: Buffer) => {
        fingerprint = fingerprintOf(key);
        return true; // 真正的比对在 ready 里做，这里只取指纹
      }
    };

    if (profile.authMethod === 'key') {
      if (!profile.privateKeyPath) {
        reject(new Error('这个档案用的是密钥认证，但没有填私钥路径'));
        return;
      }
      try {
        config.privateKey = fs.readFileSync(profile.privateKeyPath);
      } catch (err) {
        reject(new Error(`读不到私钥文件：${(err as Error).message}`));
        return;
      }
      if (secret?.passphrase) config.passphrase = secret.passphrase;
    } else {
      if (!secret?.password) {
        reject(new Error('这个档案用的是密码认证，请填写密码（密码不落盘，只用于本次连接）'));
        return;
      }
      config.password = secret.password;
    }

    try {
      client.connect(config);
    } catch (err) {
      fail(new Error(explainError(err as Error, profile)));
    }
  });
}

export function execRemote(client: Client, command: string, timeoutMs = 120_000): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`远端命令超时（${Math.round(timeoutMs / 1000)}s）：${command.slice(0, 80)}`));
    }, timeoutMs);

    client.exec(command, (err, stream) => {
      if (err) {
        clearTimeout(timer);
        reject(new Error(explainError(err)));
        return;
      }
      let stdout = '';
      let stderr = '';
      stream.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      stream.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
      stream.on('close', (code: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code: code ?? 0, stdout, stderr });
      });
    });
  });
}

export function sftpUpload(
  client: Client,
  localPath: string,
  remotePath: string,
  onProgress: (percent: number, transferred: number, total: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) {
        reject(new Error(`SFTP 不可用：${explainError(err)}（服务器可能禁用了 sftp 子系统）`));
        return;
      }
      sftp.fastPut(localPath, remotePath, {
        step: (transferred, _chunk, total) => {
          onProgress(total ? Math.min(1, transferred / total) : 0, transferred, total);
        }
      }, (e) => {
        if (e) reject(new Error(`上传失败：${explainError(e)}`));
        else resolve();
      });
    });
  });
}

export function closeRemote(client: Client | undefined): void {
  if (!client) return;
  try {
    client.end();
  } catch (err) {
    logError(`关闭 SSH 连接失败：${(err as Error).message}`);
  }
}

/** 连接成功/失败的轻量日志，不记录密码与密钥内容。 */
export function logConnect(profile: RemoteProfile, ok: boolean, detail = ''): void {
  const target = `${profile.username}@${profile.host}:${profile.port}`;
  if (ok) logInfo(`SSH 已连接 ${target} ${detail}`.trim());
  else logError(`SSH 连接失败 ${target}：${detail}`);
}

/**
 * 远端能力自检（A4）：明确回答「这台电脑上远端功能到底能不能用、为什么不能用」。
 *
 * 容易误解的点：SnowCatQQ Desktop 用的是**内置 SSH 客户端**（ssh2）直连服务器，
 * 本机不需要安装 OpenSSH 服务、也不需要 ssh.exe。反过来，如果内置客户端加载失败
 * （例如依赖被裁掉），远端功能必须直接判定不可用并说明原因，而不是让用户连半天才失败。
 */
export function sshCapability(): { ok: boolean; detail: string; reason?: string } {
  try {
    const mod = require('ssh2') as { Client?: unknown };
    if (!mod || typeof mod.Client !== 'function') {
      return { ok: false, detail: '', reason: '内置 SSH 客户端（ssh2）未正常加载：远端功能不可用，请重新安装应用' };
    }
    return { ok: true, detail: '使用内置 SSH 客户端直连，本机不需要安装 OpenSSH 服务' };
  } catch (err) {
    return { ok: false, detail: '', reason: `内置 SSH 客户端加载失败：${(err as Error).message}` };
  }
}
