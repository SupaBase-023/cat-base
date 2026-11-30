/**
 * P2-5 真机验证：**真实内核**的聊天媒体链路。
 *
 * 验证点：
 *   A 段：从真实内核群历史里找出带图片 / 语音的消息
 *   B 段：pickMediaSource 能挑出可用地址
 *   C 段：fetchChatMedia 能把媒体取回并转成 dataURL（远程直链与本机路径两种都试）
 *   D 段：路径白名单仍然生效（不能借这条通道读任意文件）
 *
 * 只读，不发送任何消息。
 *
 * 用法：node scripts/real-p25-media-check.mjs [runtimeRoot]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

const RUNTIME = process.argv[2] || 'Q:/机器人/bot/SnowCat.Portable/SnowCat.9.9.37-54395.Shell';

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-5 真机验证：聊天媒体（真实内核）');

/* ---------------- 读内核配置 ---------------- */
const cfgDir = path.join(RUNTIME, 'config');
const files = fs.existsSync(cfgDir) ? fs.readdirSync(cfgDir).filter((f) => /^onebot11_.*\.json$/.test(f)) : [];
if (!files.length) { console.log('  SKIP 找不到 onebot11 配置'); process.exit(0); }
const cfg = JSON.parse(fs.readFileSync(path.join(cfgDir, files[0]), 'utf8'));
const srv = (cfg.network?.httpServers ?? []).find((s) => s.enable !== false && Number(s.port) > 0);
if (!srv) { console.log('  SKIP 内核没有启用的 httpServers'); process.exit(0); }
const host = String(srv.host ?? '127.0.0.1').trim() === '0.0.0.0' ? '127.0.0.1' : String(srv.host ?? '127.0.0.1');
const port = Number(srv.port);
const token = String(srv.token ?? '');

function post(action, params = {}) {
  return new Promise((resolve) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host, port, path: `/${action}`, method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, json: j, text });
      });
    });
    req.on('error', (e) => resolve({ status: 0, json: null, text: String(e.message) }));
    req.write(body);
    req.end();
  });
}

/* ---------------- 加载媒体模块 ---------------- */
const media = require(path.join(ROOT, 'dist', 'main', 'chat-media.js'));
// 白名单：userData + 运行时目录 + 内核缓存目录（与产品代码同口径）
// 注意：落盘目录必须放在系统临时目录，不要污染项目根目录（会被误提交）
const { defaultKernelCacheDirs } = media;
const tmpUserData = path.join(os.tmpdir(), `p25-media-check-${process.pid}`);
media.initChatMedia(tmpUserData, [
  RUNTIME, ...defaultKernelCacheDirs(RUNTIME)
]);

/* ---------------- A 段：找带图片/语音的消息 ---------------- */
console.log('\n[A] 真实群历史里的媒体');
const gl = await post('get_group_list', {});
const groups = gl.json?.data ?? [];
let found = null;
for (const g of groups) {
  const h = await post('get_group_msg_history', { group_id: g.group_id, count: 30 });
  const msgs = h.json?.data?.messages ?? [];
  for (const m of msgs) {
    const segs = Array.isArray(m.message) ? m.message : [];
    for (const s of segs) {
      if (s.type === 'image' && s.data?.url) { found = { group: g.group_id, seg: s.data }; break; }
    }
    if (found) break;
  }
  if (found) break;
}
check('A1 找到带图片的真实消息', found !== null, '群里没有图片消息（无法验证）');
if (found) {
  console.log(`  图片段：${JSON.stringify(found.seg).slice(0, 180)}`);
}

/* ---------------- B 段：挑源 ---------------- */
console.log('\n[B] 媒体源挑选');
if (found) {
  const src = media.pickMediaSource(found.seg);
  check('B1 能挑出媒体地址', !!src, 'pickMediaSource 返回空');
  console.log(`  挑出的源：${String(src).slice(0, 120)}`);
  check('B2 挑出的源是本机路径或 http(s) 直链',
    !!(src && (/^https?:\/\//i.test(src) || /^[A-Za-z]:[\\/]/.test(src))),
    String(src));
}

/* ---------------- C 段：取回媒体 ---------------- */
console.log('\n[C] 媒体取回（转 dataURL）');
if (found) {
  const src = media.pickMediaSource(found.seg);
  if (src) {
    const r = await media.fetchChatMedia(src, 'image');
    check('C1 取回成功', r.ok === true, r.reason ?? '未知原因');
    check('C2 得到 dataURL',
      typeof r.dataUrl === 'string' && r.dataUrl.startsWith('data:image/'),
      String(r.dataUrl).slice(0, 60));
    check('C3 字节数大于 0', (r.bytes ?? 0) > 0, String(r.bytes));
    console.log(`  媒体：${r.name} / ${r.bytes} B / ${String(r.dataUrl).slice(0, 40)}…`);
  }
}

/* ---------------- D 段：白名单仍然生效 ---------------- */
console.log('\n[D] 路径白名单');
{
  const bad1 = await media.fetchChatMedia('C:\\Windows\\win.ini', 'image');
  check('D1 任意本机文件被拒', bad1.ok === false && /允许/.test(bad1.reason ?? ''), JSON.stringify(bad1));
  const bad2 = await media.fetchChatMedia('file:///C:/Windows/win.ini', 'image');
  check('D2 file:// 协议被拒', bad2.ok === false && /协议/.test(bad2.reason ?? ''), JSON.stringify(bad2));
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
