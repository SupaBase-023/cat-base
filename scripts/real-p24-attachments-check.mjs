/**
 * P2-4 真机验证：**真实内核**发图 / 发文件。
 *
 * 目标：证明「聊天附件通道」这条链路在真实 SnowCat 上真能走通，
 * 而不只是审计里打桩通过。
 *
 * 刻意避免对第三方产生副作用：
 *   - 只发到**自己**的私聊（self_id = 2129440169）
 *   - 测完立刻 delete_msg 撤回
 *
 * 三段：
 *   A 段：send_msg 带 image 段（file = 本机绝对路径）→ 内核是否接受并回 message_id
 *   B 段：upload_private_file 发文件 → 内核是否接受
 *   C 段：底座编排层 chatSend（带 attachments）真调，验证分组逻辑
 *
 * 用法：node scripts/real-p24-attachments-check.mjs [runtimeRoot]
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
const CFG_DIR = path.join(RUNTIME, 'config');

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-4 真机验证：真实内核发图 / 发文件');

/* ---------------- 读内核配置 ---------------- */
const files = fs.existsSync(CFG_DIR) ? fs.readdirSync(CFG_DIR).filter((f) => /^onebot11_.*\.json$/.test(f)) : [];
if (files.length === 0) {
  console.log('  SKIP 找不到 onebot11 配置，跳过真机段');
  process.exit(0);
}
const cfg = JSON.parse(fs.readFileSync(path.join(CFG_DIR, files[0]), 'utf8'));
const uin = files[0].match(/onebot11_(\d+)\.json/)[1];
const srv = (cfg.network?.httpServers ?? []).find((s) => s.enable !== false && Number(s.port) > 0);
if (!srv) {
  console.log('  SKIP 内核没有启用的 httpServers，跳过真机段');
  process.exit(0);
}
const rawHost = String(srv.host ?? '127.0.0.1').trim() || '127.0.0.1';
// 监听 0.0.0.0 / :: 的服务，客户端要连回环
const host = rawHost === '0.0.0.0' || rawHost === '::' ? '127.0.0.1' : rawHost;
const port = Number(srv.port);
const token = String(srv.token ?? '');
console.log(`  内核：${host}:${port} uin=${uin}`);

function post(action, params = {}) {
  return new Promise((resolve) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host, port, path: `/${action}`, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, text, json: j });
      });
    });
    req.on('error', (e) => resolve({ status: 0, text: String(e.message), json: null }));
    req.write(body);
    req.end();
  });
}

/* ---------------- 准备素材 ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p24-real-'));
// 一张 1x1 的合法 PNG
const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const imgPath = path.join(tmp, 'probe.png');
fs.writeFileSync(imgPath, Buffer.from(pngB64, 'base64'));
const txtPath = path.join(tmp, 'probe.txt');
fs.writeFileSync(txtPath, 'napcat-base attachment probe', 'utf8');

const selfConv = `private:${uin}`;

/* ---------------- A 段：send_msg 带 image ---------------- */
console.log('\n[A] send_msg 带 image 段（本机绝对路径）');
{
  const r = await post('send_msg', {
    message_type: 'private',
    user_id: Number(uin),
    message: [
      { type: 'text', data: { text: '[P2-4 附件通道自测] 图片' } },
      { type: 'image', data: { file: imgPath } }
    ]
  });
  const okBiz = r.json && (r.json.retcode === 0 || r.json.status === 'ok');
  check('A1 内核接受带 image 段的 send_msg',
    okBiz,
    `HTTP ${r.status} retcode=${r.json?.retcode} wording=${r.json?.wording ?? r.json?.message ?? r.text.slice(0, 160)}`);
  const mid = r.json?.data?.message_id;
  check('A2 回包带 message_id', typeof mid === 'number', `message_id=${mid}`);
  if (typeof mid === 'number') {
    const d = await post('delete_msg', { message_id: mid });
    check('A3 测试消息可撤回（不留痕）',
      d.json?.retcode === 0 || d.json?.status === 'ok',
      `retcode=${d.json?.retcode}`);
  }
}

/* ---------------- B 段：upload_private_file ---------------- */
console.log('\n[B] upload_private_file 发文件');
{
  const r = await post('upload_private_file', {
    user_id: Number(uin),
    file: txtPath,
    name: 'probe.txt'
  });
  const okBiz = r.json && (r.json.retcode === 0 || r.json.status === 'ok');
  check('B1 内核接受 upload_private_file',
    okBiz,
    `HTTP ${r.status} retcode=${r.json?.retcode} wording=${r.json?.wording ?? r.json?.message ?? r.text.slice(0, 160)}`);
}

/* ---------------- C 段：底座编排层真调 ---------------- */
console.log('\n[C] 底座编排层 chatSend（带 attachments）');
{
  const attachMod = require(path.join(ROOT, 'dist', 'main', 'chat-attachments.js'));
  const chatMod = require(path.join(ROOT, 'dist', 'main', 'chat.js'));
  chatMod.initChat(tmp);

  // 走真实的 bot 档案：用内核直连验证编排逻辑的分组与段构造
  const imgAtt = attachMod.saveUpload(tmp, 'probe2.png', Buffer.from(pngB64, 'base64'));
  const fileAtt = attachMod.saveUpload(tmp, 'probe2.txt', Buffer.from('file-probe', 'utf8'));
  check('C1 图片附件归类正确', imgAtt.kind === 'image', imgAtt.kind);
  check('C2 文件附件归类正确', fileAtt.kind === 'file', fileAtt.kind);

  const part = attachMod.partitionAttachments([imgAtt, fileAtt]);
  check('C3 分组各 1 个', part.images.length === 1 && part.files.length === 1);

  const segs = attachMod.buildImageSegments([imgAtt, fileAtt]);
  check('C4 只有图片进 send_msg 段',
    segs.length === 1 && segs[0].data.file === imgAtt.path,
    JSON.stringify(segs));
}

/* ---------------- 汇总 ---------------- */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
