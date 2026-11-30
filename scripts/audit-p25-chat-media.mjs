/**
 * P2-5 审计：聊天媒体（图片/语音）+ 发送失败重试。
 *
 *   A 段：媒体白名单（路径穿越必须被拒）
 *   B 段：媒体源挑选（file 优先，裸文件名回落）
 *   C 段：协议拒绝（file:// / data:）
 *   D 段：mime 嗅探与浏览器可播格式判定
 *   E 段：发送失败的可重试载荷契约
 *   F 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层）
 *
 * 运行：node scripts/audit-p25-chat-media.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-5 审计：聊天媒体与发送失败重试');

const media = require(path.join(ROOT, 'dist', 'main', 'chat-media.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p25-media-'));
const allowed = path.join(tmp, 'allowed');
fs.mkdirSync(allowed, { recursive: true });
// userData 之外的目录（用来验证「白名单外」的路径会被拒）
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'p25-outside-'));

/* ------------------------------ A 段：路径白名单 ------------------------------ */
console.log('\n[A] 路径白名单');
{
  media.initChatMedia(tmp, [allowed]);
  check('A1 白名单内的路径被允许',
    media.isPathAllowed(path.join(allowed, 'a.png')) === true);
  check('A2 白名单外的路径被拒',
    media.isPathAllowed(path.join(outside, 'x.png')) === false);
  check('A3 `..` 穿越被拒',
    media.isPathAllowed(path.join(allowed, '..', '..', 'Windows', 'win.ini')) === false);
  // 同前缀兄弟目录：用一个**不在 userData 里**的根目录来测（否则 userData 白名单会掩盖它）
  {
    const outsideRoot = path.join(outside, 'root');
    fs.mkdirSync(outsideRoot, { recursive: true });
    media.initChatMedia(tmp, [outsideRoot]);
    check('A4 同前缀兄弟目录不被误放行',
      media.isPathAllowed(`${outsideRoot}-evil\\x.txt`) === false);
    media.initChatMedia(tmp, [allowed]);
  }
  check('A5 userData 自动在白名单内',
    media.isPathAllowed(path.join(tmp, 'x.png')) === true);
}

/* ------------------------------ B 段：媒体源挑选 ------------------------------ */
console.log('\n[B] 媒体源挑选');
{
  // 绝对路径优先于直链（直链有有效期）
  const abs = path.join(allowed, 'pic.jpg');
  fs.writeFileSync(abs, 'x');
  const s1 = media.pickMediaSource({ file: abs, url: 'https://x/y.jpg' });
  check('B1 绝对路径优先于直链', s1 === abs, String(s1));

  // 裸文件名：在白名单目录里找
  const bare = path.join(allowed, 'bare-name.png');
  fs.writeFileSync(bare, 'x');
  const s2 = media.pickMediaSource({ file: 'bare-name.png' });
  check('B2 裸文件名能解析成绝对路径', s2 === bare, String(s2));

  // 裸文件名不存在 → 回落到 url
  const s3 = media.pickMediaSource({ file: 'nope.png', url: 'https://x/nope.png' });
  check('B3 裸文件名不存在时回落到直链', s3 === 'https://x/nope.png', String(s3));

  // file:// 协议拒绝
  const s4 = media.pickMediaSource({ file: 'file:///C:/x.jpg' });
  check('B4 file:// 协议被拒', s4 === undefined, String(s4));

  // 只有 url
  const s5 = media.pickMediaSource({ url: 'https://x/only.jpg' });
  check('B5 只有 url 时能挑出来', s5 === 'https://x/only.jpg', String(s5));
}

/* ------------------------------ C 段：协议拒绝 ------------------------------ */
console.log('\n[C] 协议拒绝（防任意文件读取）');
{
  const r1 = await media.fetchChatMedia('file:///C:/Windows/win.ini', 'image');
  check('C1 file:// 被拒', r1.ok === false && /协议/.test(r1.reason ?? ''), JSON.stringify(r1));
  const r2 = await media.fetchChatMedia('data:image/png;base64,AAAA', 'image');
  check('C2 data: 被拒', r2.ok === false && /协议/.test(r2.reason ?? ''), JSON.stringify(r2));
  const r3 = await media.fetchChatMedia(path.join(outside, 'x.png'), 'image');
  check('C3 白名单外的本机路径被拒', r3.ok === false && /允许/.test(r3.reason ?? ''), JSON.stringify(r3));
}

/* ------------------------------ D 段：mime 与可播格式 ------------------------------ */
console.log('\n[D] mime 与浏览器可播格式');
{
  // 扩展名是 .jpg，内容其实是 PNG —— 必须按魔数判断
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const f = path.join(allowed, 'fake.jpg');
  fs.writeFileSync(f, pngBytes);
  check('D1 mime 优先看魔数（不是扩展名）',
    media.detectMime(f, pngBytes) === 'image/png',
    media.detectMime(f, pngBytes));
  check('D2 浏览器可播格式判定（mp3 是）',
    media.isBrowserPlayableAudio('x.mp3') === true);
  check('D3 silk 不是浏览器可播格式',
    media.isBrowserPlayableAudio('x.silk') === false);
  check('D4 amr 也不是',
    media.isBrowserPlayableAudio('x.amr') === false);
}

/* ------------------------------ E 段：发送失败可重试 ------------------------------ */
console.log('\n[E] 发送失败可重试');
{
  const chatSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'chat.ts'), 'utf8');
  check('E1 chatSend 失败时返回可重试载荷',
    chatSrc.includes('failed:') && /failed:\s*\{/.test(chatSrc),
    'chat.ts 未返回 failed 载荷');
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  check('E2 类型里有 ChatRetryPayload',
    typesSrc.includes('interface ChatRetryPayload'),
    'types.ts 缺 ChatRetryPayload');
  check('E3 ChatSendResult 里有 failed 字段',
    /interface ChatSendResult[\s\S]*?failed\?:/.test(typesSrc),
    'ChatSendResult 缺 failed');
  const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'ChatPage.tsx'), 'utf8');
  check('E4 界面渲染失败气泡',
    pageSrc.includes('chat-failed-reason') && pageSrc.includes('发送失败'),
    'ChatPage 未渲染失败气泡');
  check('E5 界面提供重试按钮',
    pageSrc.includes('retryFailed') && pageSrc.includes('重试'),
    'ChatPage 未提供重试');
}

/* ------------------------------ F 段：契约一致性 ------------------------------ */
console.log('\n[F] 契约一致性');
{
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const chatPageSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'ChatPage.tsx'), 'utf8');
  const normSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'chat-normalize.ts'), 'utf8');

  check('F1 ShellApi 有 chatMediaFetch', typesSrc.includes('chatMediaFetch('), 'types 缺');
  check('F2 ShellApi 有 chatMediaSource', typesSrc.includes('chatMediaSource('), 'types 缺');
  check('F3 preload 暴露 chatMediaFetch', preloadSrc.includes('chatMediaFetch:'), 'preload 缺');
  check('F4 preload 暴露 chatMediaSource', preloadSrc.includes('chatMediaSource:'), 'preload 缺');
  check('F5 ipc 注册 chat:mediaFetch', ipcSrc.includes("'chat:mediaFetch'"), 'ipc 缺');
  check('F6 ipc 注册 chat:mediaSource', ipcSrc.includes("'chat:mediaSource'"), 'ipc 缺');
  check('F7 渲染层调用了媒体接口',
    chatPageSrc.includes('chatMediaFetch') && chatPageSrc.includes('chatMediaSource'),
    'ChatPage 未调用');
  check('F8 record 段保留 url（否则语音没法播）',
    /case 'record'[^\n]*url/.test(normSrc),
    'chat-normalize 的 record 段丢了 url');
  check('F9 语音段在界面上渲染为 audio',
    chatPageSrc.includes('<audio'),
    'ChatPage 未渲染 audio');
}

/* ------------------------------ 汇总 ------------------------------ */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
