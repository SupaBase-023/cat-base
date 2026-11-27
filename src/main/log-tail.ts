import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { LogEntry, LogLevel } from '../shared/types';

const MAX_ENTRIES = 600;
let seq = 0;
let entries: LogEntry[] = [];
let cursor = 0;
let carry = '';
let lastFile = '';
const listeners = new Set<(items: LogEntry[]) => void>();

function nowTime(): string {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(11, 19);
}

/** nc-boot.log 的 UTC 时间戳按 UTC+8 展示（踩坑 #8）。 */
function parseLineTime(line: string): string {
  const m = line.match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?/);
  if (!m) return nowTime();
  const [, y, mo, d, h, mi, s, tz] = m;
  let ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (tz && tz !== 'Z') {
    const sign = tz[0] === '-' ? -1 : 1;
    const digits = tz.slice(1).replace(':', '');
    const off = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || '0')) * 60_000;
    ms -= off;
  }
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(11, 19);
}

function parseLevel(line: string): LogLevel {
  if (/\b(ERROR|FAILED|FAIL|FATAL|EXCEPTION|错误|失败)\b/i.test(line)) return 'ERROR';
  if (/\b(WARN|WARNING|警告)\b/i.test(line)) return 'WARN';
  if (/\b(OK|READY|SUCCESS|成功|已就绪)\b/i.test(line)) return 'OK';
  if (/\b(DEBUG|TRACE)\b/i.test(line)) return 'DEBUG';
  return 'INFO';
}

function cleanText(line: string): string {
  return line
    .replace(/^\s*\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*/, '')
    .replace(/^\s*[\[(]?(INFO|WARN|WARNING|ERROR|FAIL|FAILED|FATAL|DEBUG|OK|READY)[)\]]?\s*[:：]?\s*/i, '')
    .trim();
}

function emit(items: LogEntry[]): void {
  if (items.length === 0) return;
  listeners.forEach((cb) => cb(items));
}

export const logStore = {
  push(level: LogLevel, text: string, time?: string): void {
    const entry: LogEntry = { id: ++seq, time: time ?? nowTime(), level, text: String(text) };
    entries = [...entries, entry].slice(-MAX_ENTRIES);
    emit([entry]);
  },
  all(): LogEntry[] {
    return [...entries];
  },
  clear(): void {
    entries = [];
  },
  onAppend(cb: (items: LogEntry[]) => void): () => void {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }
};

export const logInfo = (t: string): void => logStore.push('INFO', t);
export const logOk = (t: string): void => logStore.push('OK', t);
export const logWarn = (t: string): void => logStore.push('WARN', t);
export const logError = (t: string): void => logStore.push('ERROR', t);
export const logDebug = (t: string): void => logStore.push('DEBUG', t);

/** 单次尾随读取；由 1.5s 调度器调用。 */
export function tailBootLog(file: string): void {
  try {
    if (!fs.existsSync(file)) {
      if (lastFile !== file) {
        lastFile = file;
        cursor = 0;
        carry = '';
      }
      return;
    }
    const size = fs.statSync(file).size;
    if (lastFile !== file || size < cursor) {
      lastFile = file;
      cursor = 0;
      carry = '';
    }
    if (size === cursor) return;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - cursor);
      fs.readSync(fd, buf, 0, buf.length, cursor);
      carry += new StringDecoder('utf8').write(buf);
      const parts = carry.split(/\r?\n/);
      carry = parts.pop() ?? '';
      const first = cursor === 0;
      const lines = first ? parts.slice(-200) : parts;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        logStore.push(parseLevel(line), cleanText(line), parseLineTime(line));
      }
      cursor = size;
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    // 尾随失败不应影响状态轮询；仅首次记录，避免每 1.5s 刷屏。
    if (!lastFile) logWarn(`读取引导日志失败：${(e as Error).message}`);
  }
}
