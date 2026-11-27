/**
 * 极简 ZIP 解包器（store / deflate），只依赖 node:zlib。
 * 用途：安装本地或下载的框架压缩包，避免为解压引入第三方依赖。
 * 不支持 ZIP64、加密包、分卷包 —— 遇到时抛出明确错误而不是静默解出半个目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

export class ZipError extends Error {}

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.allocUnsafe(length);
  const n = fs.readSync(fd, buf, 0, length, position);
  return buf.subarray(0, n);
}

/** 解出文件名：UTF-8 标志位优先，否则按 GBK（国内压缩包常见），再退回 UTF-8。 */
function decodeName(raw: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) return raw.toString('utf8');
  try {
    return new TextDecoder('gbk', { fatal: false }).decode(raw);
  } catch {
    return raw.toString('utf8');
  }
}

interface CentralEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  utf8: boolean;
}

interface Eocd {
  entries: number;
  cdSize: number;
  cdOffset: number;
}

function findEocd(fd: number, fileSize: number): Eocd {
  const tailLen = Math.min(fileSize, 66_000);
  const tailStart = fileSize - tailLen;
  const tail = readAt(fd, tailStart, tailLen);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== EOCD_SIG) continue;
    const entries = tail.readUInt16LE(i + 10);
    const cdSize = tail.readUInt32LE(i + 12);
    const cdOffset = tail.readUInt32LE(i + 16);
    if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new ZipError('压缩包为 ZIP64 格式，暂不支持；请用普通 ZIP 重新打包');
    }
    return { entries, cdSize, cdOffset };
  }
  throw new ZipError('不是有效的 ZIP 文件（找不到中央目录）');
}

function readCentralDirectory(fd: number, eocd: Eocd): CentralEntry[] {
  const buf = readAt(fd, eocd.cdOffset, eocd.cdSize);
  const out: CentralEntry[] = [];
  let p = 0;
  for (let i = 0; i < eocd.entries; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) {
      throw new ZipError('中央目录损坏，无法继续解包');
    }
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    out.push({
      name: decodeName(rawName, (flags & 0x800) !== 0).replace(/\\/g, '/'),
      method,
      compressedSize,
      size,
      localOffset,
      utf8: (flags & 0x800) !== 0
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 安全地把 zip 内路径映射到目标目录之内。 */
function safeJoin(destDir: string, name: string): string | null {
  const clean = name.replace(/^\/+/, '');
  if (!clean || clean.endsWith('/')) return null;
  if (/^[a-zA-Z]:/.test(clean)) return null;
  const parts = clean.split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..')) return null;
  const target = path.resolve(destDir, ...parts);
  const base = path.resolve(destDir);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

export interface ExtractResult {
  files: string[];
  bytes: number;
  /** 压缩包内顶层条目（去重），用于判断是否套了一层目录 */
  topLevel: string[];
}

/** 列出压缩包内的文件路径（不解压内容）。 */
export function listZip(file: string): string[] {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const entries = readCentralDirectory(fd, findEocd(fd, size));
    return entries.map((e) => e.name).filter((n) => !n.endsWith('/'));
  } finally {
    fs.closeSync(fd);
  }
}

/** 解压到 destDir（必须为空目录或由调用方准备好的临时目录）。 */
export function extractZip(file: string, destDir: string): ExtractResult {
  const fd = fs.openSync(file, 'r');
  const files: string[] = [];
  const tops = new Set<string>();
  let bytes = 0;
  try {
    const size = fs.fstatSync(fd).size;
    const entries = readCentralDirectory(fd, findEocd(fd, size));
    fs.mkdirSync(destDir, { recursive: true });

    for (const entry of entries) {
      const target = safeJoin(destDir, entry.name);
      if (!target) continue;
      const top = entry.name.replace(/^\/+/, '').split('/')[0];
      if (top) tops.add(top);

      // 本地头的名称/扩展字段长度可能和中央目录不同，必须重新读。
      const loc = readAt(fd, entry.localOffset, 30);
      if (loc.length < 30 || loc.readUInt32LE(0) !== LOC_SIG) {
        throw new ZipError(`条目头部损坏：${entry.name}`);
      }
      const dataStart = entry.localOffset + 30 + loc.readUInt16LE(26) + loc.readUInt16LE(28);
      const compressed = readAt(fd, dataStart, entry.compressedSize);

      let data: Buffer;
      if (entry.method === 0) {
        data = compressed;
      } else if (entry.method === 8) {
        data = zlib.inflateRawSync(compressed);
      } else {
        throw new ZipError(`不支持的压缩方式 ${entry.method}：${entry.name}`);
      }

      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      files.push(target);
      bytes += data.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { files, bytes, topLevel: [...tops] };
}
