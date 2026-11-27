/**
 * 逐尺寸绘制 Mecha HUD 托盘图标（16 / 32 / 48），输出 PNG 与多帧 ICO。
 * 纯 Node 实现（zlib + CRC32），无原生模块、无第三方依赖。
 * 三态：idle 横杠 / running 竖条 + 状态点 / error 感叹号。
 * 每个尺寸独立按像素判定，禁止缩放位图；图形语言统一为六角机甲模块。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.resolve(__dirname, '../assets');
fs.mkdirSync(ASSETS, { recursive: true });

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function encodePNG(size, pixels) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function encodeICO(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const dir = Buffer.alloc(16 * frames.length);
  let offset = 6 + dir.length;
  frames.forEach((f, i) => {
    const o = i * 16;
    dir[o] = f.size >= 256 ? 0 : f.size;
    dir[o + 1] = f.size >= 256 ? 0 : f.size;
    dir[o + 4] = 1;
    dir[o + 5] = 32;
    dir[o + 6] = f.png.length & 0xff;
    dir[o + 7] = (f.png.length >> 8) & 0xff;
    dir[o + 8] = (f.png.length >> 16) & 0xff;
    dir[o + 9] = (f.png.length >> 24) & 0xff;
    dir.writeUInt32LE(offset, o + 10);
    offset += f.png.length;
  });
  return Buffer.concat([header, dir, ...frames.map((f) => f.png)]);
}

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const COLOR = {
  edge: hex('#14181B'),
  idle: hex('#8B969D'),
  running: hex('#FF6B3D'),
  error: hex('#FF5A4E'),
  fill: hex('#242A2E'),
  success: hex('#4ADE8B')
};

function makeCanvas(size) { return Buffer.alloc(size * size * 4, 0); }

function put(px, size, x, y, rgb, alpha = 255) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const o = (y * size + x) * 4;
  const a = alpha / 255;
  if (a >= 1) {
    px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = 255;
  } else {
    px[o] = Math.round(px[o] * (1 - a) + rgb[0] * a);
    px[o + 1] = Math.round(px[o + 1] * (1 - a) + rgb[1] * a);
    px[o + 2] = Math.round(px[o + 2] * (1 - a) + rgb[2] * a);
    px[o + 3] = Math.max(px[o + 3], Math.round(255 * a));
  }
}

/** 正六边形（尖角在左右）到边界的归一化距离；<=0 表示在内部。 */
function hexMetric(dx, dy, radius) {
  const apothem = radius * Math.sqrt(3) / 2;
  let max = -Infinity;
  for (let k = 0; k < 6; k++) {
    const ang = (30 + k * 60) * Math.PI / 180;
    max = Math.max(max, dx * Math.cos(ang) + dy * Math.sin(ang));
  }
  return max - apothem;
}

function inRect(pxc, pyc, cx, cy, halfW, halfH) {
  return Math.abs(pxc - cx) <= halfW && Math.abs(pyc - cy) <= halfH;
}

/** 每个尺寸独立绘制六角模块 + 中心状态符号 + 右上 HUD 缺口。 */
function drawState(size, state) {
  const px = makeCanvas(size);
  const c = size / 2;
  const radius = size * 0.42;
  const strokeW = size <= 16 ? 1 : size <= 32 ? 2 : 3;
  const darkW = size <= 16 ? 0.5 : 1;
  const main = state === 'idle' ? COLOR.idle : state === 'running' ? COLOR.running : COLOR.error;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pxc = x + 0.5;
      const pyc = y + 0.5;
      const metric = hexMetric(pxc - c, pyc - c, radius);
      const angle = Math.atan2(pyc - c, pxc - c) * 180 / Math.PI;
      const notchRunning = angle > -72 && angle < -18;
      const notchError = angle > -75 && angle < -12;

      // 六角描边：外层 1px 深色保证浅色任务栏可见，内层状态色。
      if (metric <= 0 && metric >= -strokeW) {
        const skip = state === 'running' ? notchRunning : state === 'error' ? notchError : false;
        if (!skip) {
          put(px, size, x, y, metric > -darkW ? COLOR.edge : main);
        }
      }

      // running：六角内部填深色（非纯黑），中心竖条 + 缺口内状态点。
      if (state === 'running') {
        if (metric < -strokeW) put(px, size, x, y, COLOR.fill);
        const barW = size <= 16 ? 1 : size <= 32 ? 2 : 3;
        const barH = size <= 16 ? 3.5 : size <= 32 ? 7 : 11;
        if (inRect(pxc, pyc, c, c, barW, barH)) put(px, size, x, y, main);
        const dotR = size <= 16 ? 0.8 : size <= 32 ? 1.4 : 2.2;
        if (Math.hypot(pxc - (c + radius * 0.58), pyc - (c - radius * 0.52)) <= dotR) {
          put(px, size, x, y, COLOR.success);
        }
      }

      // idle：中心横杠。
      if (state === 'idle') {
        const barW = size <= 16 ? 3 : size <= 32 ? 5 : 8;
        const barH = size <= 16 ? 0.5 : size <= 32 ? 1 : 1.5;
        if (inRect(pxc, pyc, c, c, barW, barH)) put(px, size, x, y, main);
      }

      // error：感叹号（竖条 + 下方圆点），常亮不闪。
      if (state === 'error') {
        const barW = size <= 16 ? 1 : size <= 32 ? 1.5 : 2.5;
        const barH = size <= 16 ? 3 : size <= 32 ? 6 : 9;
        if (inRect(pxc, pyc, c, c - size * 0.08, barW, barH)) put(px, size, x, y, main);
        const dotR = size <= 16 ? 1 : size <= 32 ? 1.8 : 2.8;
        if (Math.hypot(pxc - c, pyc - (c + size * 0.20)) <= dotR) put(px, size, x, y, main);
      }
    }
  }
  return px;
}

const SIZES = [16, 32, 48];
const STATES = ['idle', 'running', 'error'];

for (const state of STATES) {
  const frames = SIZES.map((size) => {
    const png = encodePNG(size, drawState(size, state));
    fs.writeFileSync(path.join(ASSETS, `tray_${state}-${size}.png`), png);
    return { size, png };
  });
  fs.writeFileSync(path.join(ASSETS, `tray_${state}.ico`), encodeICO(frames));
  console.log(`generated tray_${state}.ico (16/32/48) + PNG frames`);
}

// 应用图标：同一六角机甲图形，逐尺寸绘制，不打包任何 QQ 运行时。
const APP_SIZES = [16, 32, 48, 64, 128, 256];
const appFrames = APP_SIZES.map((size) => ({ size, png: encodePNG(size, drawState(size, 'running')) }));
fs.writeFileSync(path.join(ASSETS, 'app-icon.ico'), encodeICO(appFrames));
fs.writeFileSync(path.join(ASSETS, 'app-icon-256.png'), appFrames[appFrames.length - 1].png);
console.log('generated app-icon.ico (16/32/48/64/128/256)');
