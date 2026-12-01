/**
 * 极简 ZIP 读写器（store / deflate），只依赖 node:zlib。
 * 用途：安装本地或下载的框架压缩包，以及 P2-12 的配置包导出/导入，
 * 避免为解压/打包引入第三方依赖。
 * 不支持 ZIP64、加密包、分卷包 —— 遇到时抛出明确错误而不是静默解出半个目录。
 *
 * 【为什么写在这个文件里而不是新开一个】
 *   原本这里只有「读」。P2-12 要「写 ZIP」，如果另起一份实现，就会出现两套
 *   CRC/中央目录解析代码 —— 迟早漂。合并成一处，读写共用同一套常量与校验。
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

/* ================================ 写 ZIP ================================ */

/**
 * 标准 CRC-32（IEEE）。
 *
 * ZIP 的每个条目都要带 CRC32 —— 读取方据此校验内容有没有损坏。
 * 没有它，写出来的包在别的解压器里会报「CRC 不匹配」。
 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 要写入 ZIP 的一个条目。 */
export interface ZipWriteEntry {
  /** 包内路径（用 / 分隔） */
  name: string;
  /** 内容 */
  data: Buffer;
  /** 是否压缩（false = STORE 原样存）。默认压缩。 */
  compress?: boolean;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

/**
 * 构造一个 ZIP 字节流。
 *
 * 纯函数（不碰文件系统），所以审计脚本能直接 require 它做字节级断言：
 * 写出来 → 用本模块的读取函数解回来 → 内容与 CRC 完全一致。
 */
export function buildZip(entries: ZipWriteEntry[], now: Date = new Date()): Buffer {
  const { time, date } = dosDateTime(now);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    // 极小的内容压了反而变大（deflate 头就有 5 字节），所以小文件直接 STORE
    const wantCompress = entry.compress !== false && raw.length > 64;
    const body = wantCompress ? zlib.deflateRawSync(raw, { level: 9 }) : raw;
    const method = wantCompress ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOC_SIG, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: 文件名按 UTF-8 解释
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CEN_SIG, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

/**
 * 从内存里的 ZIP 字节流读出条目。
 *
 * 与 `extractZip` 的区别：不落盘，只返回条目名与内容。
 * 配置包导入用这个 —— 读出来先在内存里校验，通过了才决定写不写盘。
 */
export function readZipEntries(buf: Buffer): Array<{ name: string; data: Buffer }> {
  // EOCD 可能在尾部有注释（最长 64KB），所以从后往前扫
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('不是有效的 ZIP 文件（找不到中央目录）');

  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOffset === 0xffffffff) {
    throw new ZipError('压缩包为 ZIP64 格式，暂不支持');
  }
  // 空包：中央目录偏移是 0（那里是本地头），直接返回空 —— 别去读中央目录
  if (total === 0) return [];
  if (cdOffset + 46 > buf.length) throw new ZipError('中央目录损坏，无法继续');

  const out: Array<{ name: string; data: Buffer }> = [];
  let p = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) {
      throw new ZipError('中央目录损坏，无法继续');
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
    const name = decodeName(rawName, (flags & 0x800) !== 0).replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;

    // 路径安全：条目名不能逃出目标目录（Zip-Slip）
    if (!isSafeEntryName(name)) throw new ZipError(`条目路径不安全，已中止：${name}`);

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOC_SIG) {
      throw new ZipError(`条目头部损坏：${name}`);
    }
    // 本地头的名称/扩展字段长度可能与中央目录不同，必须重读
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const compressed = buf.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(compressed);
      } catch (err) {
        throw new ZipError(`条目 ${name} 解压失败：${(err as Error).message}`);
      }
    } else {
      throw new ZipError(`不支持的压缩方式 ${method}：${name}`);
    }
    if (size !== 0 && data.length !== size) {
      throw new ZipError(`条目 ${name} 长度不符（声明 ${size}，实际 ${data.length}）`);
    }
    out.push({ name, data });
  }
  return out;
}

/**
 * 条目名是否安全（防 Zip-Slip）。
 *
 * 规则：非空；不含反斜杠；不是绝对路径；不含 `..` / `.` 段；不是 Windows 盘符。
 * 用户导入的 ZIP 来源不可控 —— 这不是理论风险。
 */
export function isSafeEntryName(name: string): boolean {
  if (!name) return false;
  if (name.includes('\\')) return false;
  if (name.startsWith('/')) return false;
  if (/^[A-Za-z]:/.test(name)) return false;
  if (name.includes('\0')) return false;
  return !name.split('/').some((part) => part === '..' || part === '.');
}
