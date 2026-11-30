/**
 * ssh2 的最小类型声明。
 * 上游没有自带 .d.ts，这里只声明本应用实际用到的部分，
 * 不做全量建模，避免为了类型引入一整套 DefinitelyTyped 依赖。
 */
declare module 'ssh2' {
  import { EventEmitter } from 'node:events';
  import { Readable, Writable } from 'node:stream';

  export interface ConnectConfig {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    privateKey?: string | Buffer;
    passphrase?: string;
    readyTimeout?: number;
    keepaliveInterval?: number;
    keepaliveCountMax?: number;
    hostVerifier?: (key: Buffer) => boolean;
    algorithms?: Record<string, unknown>;
  }

  export interface ClientChannel extends Readable {
    stderr: Readable;
    on(event: 'close', listener: (code: number | null, signal?: string) => void): this;
    on(event: 'data', listener: (chunk: Buffer) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
  }

  export interface SFTPWrapper {
    fastPut(
      localPath: string,
      remotePath: string,
      options: { step?: (total_transferred: number, chunk: number, total: number) => void },
      callback: (err?: Error | null) => void
    ): void;
    stat(remotePath: string, callback: (err?: Error | null, stats?: { size: number; isDirectory(): boolean }) => void): void;
    mkdir(remotePath: string, callback: (err?: Error | null) => void): void;
  }

  /** 端口转发用的可读写流（ClientChannel 之上再补写能力）。 */
  export interface ForwardStream extends Readable, Writable {}

  export class Client extends EventEmitter {
    connect(config: ConnectConfig): void;
    exec(command: string, callback: (err: Error | undefined, stream: ClientChannel) => void): void;
    sftp(callback: (err: Error | undefined, sftp: SFTPWrapper) => void): void;
    /**
     * 端口转发：在远端建立一条到 dstIP:dstPort 的 TCP 通道。
     * 用于「本地端口 → 远端端口」的 SSH 隧道（P2-9 跨机对接）。
     */
    forwardOut(
      srcIP: string,
      srcPort: number,
      dstIP: string,
      dstPort: number,
      callback: (err: Error | undefined, stream: ForwardStream) => void
    ): void;
    end(): void;
    destroy(): void;
  }
}
