/**
 * 生成 Windows 资源管理器完全兼容的绿色版 zip。
 *
 * 不使用 tar.exe：bsdtar 会写入 "./" 前缀条目与 Unix UID/GID 扩展字段，
 * Python/7-Zip 能读，但 Windows 内置「压缩(zipped)文件夹」会报“无效”。
 * 这里直接用 Node 写出标准 PKZIP 结构：MS-DOS 属性、无 extra 字段、
 * 正斜杠相对路径、DEFLATE 压缩。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = new Int32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c | 0;
}

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  };
}

function collect(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      out.push({ rel: rel + '/', full, isDir: true });
      collect(full, base, out);
    } else if (entry.isFile()) {
      out.push({ rel, full, isDir: false });
    }
  }
  return out;
}

/** @param {string} sourceDir @param {string} zipPath */
export function createWindowsZip(sourceDir, zipPath) {
  const entries = collect(sourceDir);
  const temp = zipPath + '.tmp';
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  try { fs.unlinkSync(temp); } catch { /* 不存在则忽略 */ }

  const fd = fs.openSync(temp, 'w');
  let offset = 0;
  const central = [];

  const put = (buf) => {
    fs.writeSync(fd, buf, 0, buf.length, offset);
    offset += buf.length;
  };

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.rel, 'utf8');
    const flag = nameBuf.some((b) => b > 0x7F) ? 0x0800 : 0;
    const st = fs.statSync(entry.full);
    const { date, time } = dosDateTime(st.mtime);
    const raw = entry.isDir ? Buffer.alloc(0) : fs.readFileSync(entry.full);
    const data = entry.isDir ? raw : zlib.deflateRawSync(raw, { level: 6 });
    const crc = entry.isDir ? 0 : crc32(raw);
    const method = entry.isDir ? 0 : 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(flag, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);          // extra length
    put(local);
    put(nameBuf);
    put(data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014B50, 0);
    cd.writeUInt16LE(20, 4);             // version made by (MS-DOS)
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flag, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);             // extra
    cd.writeUInt16LE(0, 32);             // comment
    cd.writeUInt16LE(0, 34);             // disk start
    cd.writeUInt16LE(0, 36);             // internal attrs
    cd.writeUInt32LE(entry.isDir ? 0x10 : 0, 38); // external attrs
    cd.writeUInt32LE(offset - 30 - nameBuf.length - data.length, 42);
    central.push(cd, nameBuf);
  }

  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const cdOffset = offset;
  for (const b of central) put(b);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(cdOffset, 16);
  end.writeUInt16LE(0, 20);
  put(end);
  fs.closeSync(fd);

  try { fs.unlinkSync(zipPath); } catch { /* 不存在则忽略 */ }
  fs.renameSync(temp, zipPath);
  return entries.length;
}
