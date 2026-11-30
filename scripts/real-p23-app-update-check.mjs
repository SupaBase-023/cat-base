/**
 * P2-3 真机验证：本地 HTTP 起一个**真实的更新服务**，跑完整链路。
 *
 * 链路：GitHub Release 形态的清单 → 检查更新（真 HTTP）→ 下载（真网络，带断点续传）
 *       → sha256 校验 → 备份 → 暂存 → 交换 → 回滚
 *
 * 安全：**绝不碰真实安装目录**。交换在临时目录里做，验证完即弃。
 *
 * 用法：node scripts/real-p23-app-update-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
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

console.log('P2-3 真机验证：本地更新服务全链路');

const au = require(path.join(ROOT, 'dist', 'main', 'app-update.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p23-real-'));

/* ---------------- 造一个真实的更新包 ---------------- */
const NEW_ASAR = Buffer.from('FAKE-APP-ASAR-V2-'.repeat(4096), 'utf8');
const asarName = 'napcat-base-2.0.0-win-x64.asar';
const sha = crypto.createHash('sha256').update(NEW_ASAR).digest('hex');

let PORT_PLACEHOLDER = 0;

const manifest = {
  tag_name: 'v2.0.0',
  body: '本次更新：修了一堆问题',
  published_at: '2026-11-30T00:00:00Z',
  assets: [
    { name: 'napcat-base-2.0.0-linux-x64.asar', browser_download_url: 'http://127.0.0.1:0/linux.asar', size: 10 },
    { name: asarName, browser_download_url: `http://127.0.0.1:${PORT_PLACEHOLDER}/download/${asarName}`, size: NEW_ASAR.length, digest: `sha256:${sha}` }
  ]
};

/* ---------------- 起本地更新服务 ---------------- */
const server = http.createServer((req, res) => {
  if (req.url === '/latest') {
    const body = JSON.stringify(manifest);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  if (req.url?.startsWith('/download/')) {
    const body = NEW_ASAR;
    // 支持 Range（验证断点续传路径可用）
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const chunk = body.subarray(start);
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`,
        'Content-Length': chunk.length
      });
      res.end(chunk);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
    res.end(body);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  PORT_PLACEHOLDER = typeof addr === 'object' && addr ? addr.port : 0;
  resolve();
}));
const base = `http://127.0.0.1:${PORT_PLACEHOLDER}`;
manifest.assets[1].browser_download_url = `${base}/download/${asarName}`;
console.log(`  本地更新服务：${base}`);

/* ---------------- A 段：检查更新（真 HTTP） ---------------- */
console.log('\n[A] 检查更新');
{
  const res = await fetch(`${base}/latest`);
  const raw = await res.json();
  const parsed = au.parseManifest(raw, '1.0.0');
  check('A1 从真实 HTTP 响应解析出最新版本',
    parsed.ok === true && parsed.latest === 'v2.0.0',
    JSON.stringify(parsed));
  check('A2 选中了 Windows 的资产（跳过 linux）',
    parsed.assetName === asarName,
    String(parsed.assetName));
  check('A3 带出 sha256 与大小',
    parsed.sha256 === sha && parsed.size === NEW_ASAR.length,
    JSON.stringify({ sha256: parsed.sha256, size: parsed.size }));
  check('A4 带出更新说明', (parsed.notes ?? '').includes('修了一堆问题'));
}

/* ---------------- B 段：下载 + 校验 ---------------- */
console.log('\n[B] 下载与校验');
{
  const dest = path.join(tmp, asarName);
  // 复用组件管理器的下载器（断点续传 + 缓存）
  const cm = require(path.join(ROOT, 'dist', 'main', 'component-manager.js'));
  const shaGot = await cm.downloadCached(`${base}/download/${asarName}`, dest, () => undefined);
  check('B1 下载完成且文件大小正确', fs.statSync(dest).size === NEW_ASAR.length);
  check('B2 下载内容与源一致', fs.readFileSync(dest).equals(NEW_ASAR));
  check('B3 下载器算出的 sha256 与清单一致', shaGot === sha, `${shaGot} vs ${sha}`);

  // 断点续传：删掉一半再下
  const half = NEW_ASAR.subarray(0, Math.floor(NEW_ASAR.length / 2));
  fs.writeFileSync(dest, half);
  const sha2 = await cm.downloadCached(`${base}/download/${asarName}`, dest, () => undefined);
  check('B4 断点续传后文件完整', fs.statSync(dest).size === NEW_ASAR.length && sha2 === sha,
    `size=${fs.statSync(dest).size} sha=${sha2}`);
}

/* ---------------- C 段：交换与回滚（临时目录，绝不碰真安装） ---------------- */
console.log('\n[C] 交换与回滚');
{
  const target = path.join(tmp, 'app.asar');
  fs.writeFileSync(target, 'OLD-INSTALLED-V1');
  const pkg = path.join(tmp, asarName);

  const swap = await au.performSwap(target, pkg, sha);
  check('C1 准备交换成功', swap.ok === true, JSON.stringify(swap));
  check('C2 旧文件已备份', fs.readFileSync(swap.backup, 'utf8') === 'OLD-INSTALLED-V1');
  check('C3 交换前目标未变', fs.readFileSync(target, 'utf8') === 'OLD-INSTALLED-V1');

  const done = au.completeSwap(swap.staged, target);
  check('C4 交换完成', done.ok === true, JSON.stringify(done));
  check('C5 目标已是新包', fs.readFileSync(target).equals(NEW_ASAR));

  // 回滚
  fs.copyFileSync(swap.backup, target);
  check('C6 可用备份回滚到旧版', fs.readFileSync(target, 'utf8') === 'OLD-INSTALLED-V1');

  // 哈希不符必须拒绝
  const bad = await au.performSwap(target, pkg, 'f'.repeat(64));
  check('C7 哈希不符拒绝替换且旧文件完好',
    bad.ok === false && fs.readFileSync(target, 'utf8') === 'OLD-INSTALLED-V1',
    JSON.stringify(bad));
}

/* ---------------- D 段：启动提示消费一次 ---------------- */
console.log('\n[D] 启动提示');
{
  au.initAppUpdate(tmp);
  au.writeResume({ kind: 'updated', from: '1.0.0', to: '2.0.0', time: Date.now() });
  const n1 = au.consumeStartupNotice();
  check('D1 能读到上次更新结果', n1 !== null && n1.kind === 'updated', JSON.stringify(n1));
  const n2 = au.consumeStartupNotice();
  check('D2 只消费一次（第二次为空）', n2 === null, JSON.stringify(n2));

  au.writeResume({ kind: 'failed', time: Date.now() });
  const n3 = au.consumeStartupNotice();
  check('D3 失败也能提示', n3 !== null && n3.kind === 'failed', JSON.stringify(n3));
}

server.close();

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('\n（全程未触碰真实安装目录，交换在临时目录完成）');
process.exit(0);
