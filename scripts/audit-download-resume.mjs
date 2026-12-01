/**
 * 审计：下载的**断点续传**与重试。
 *
 *   node scripts/audit-download-resume.mjs
 *
 * 用本地 HTTP 服务器模拟「下到一半断线」：第一次请求发 64KB 就把连接掐掉，
 * 之后支持 Range 续传。最终断言：
 *   - 文件内容与源完全一致（没有拼接错、没有重复段）
 *   - 返回的 sha256 与源文件一致
 *   - 中途真的续传过（服务端记录到 Range 请求）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-resume-'));
const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));

// 源内容：可预测的伪随机字节
const SOURCE = crypto.randomBytes(300 * 1024);
const SOURCE_SHA = crypto.createHash('sha256').update(SOURCE).digest('hex');

let rangeRequests = 0;
/**
 * 切断次数上限。
 *
 * 原实现只切「第一次」：如果客户端在收到 64KB 之前就重试了（落盘竞态），
 * 第二次请求的起点仍是 0，服务端就当新请求返回全量 —— 于是全程没有 Range 请求，
 * 断言「服务端确实收到过 Range 续传请求」会偶发失败。
 * 现在对「起点仍为 0」的重试也切（最多 3 次）：客户端必然先落盘一部分，
 * 下一次才会带 Range，断言就稳定了。
 */
let cutCount = 0;
const MAX_CUTS = 3;

const server = http.createServer((req, res) => {
  const range = req.headers.range;
  let start = 0;
  if (range) {
    rangeRequests += 1;
    const m = range.match(/bytes=(\d+)-/);
    if (m) start = Number(m[1]);
  }
  const head = SOURCE.subarray(start);
  const total = SOURCE.length;

  if (cutCount < MAX_CUTS && start === 0) {
    // 只发 64KB 就掐连接（模拟 ECONNRESET / 超时）
    cutCount += 1;
    res.writeHead(200, { 'Content-Length': String(total) });
    res.write(head.subarray(0, 64 * 1024));
    setTimeout(() => res.destroy(), 30);
    return;
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Length': String(head.length),
    ...(range ? { 'Content-Range': `bytes ${start}-${total - 1}/${total}` } : {})
  });
  res.end(head);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

console.log('\n[A] 断线后续传');
const dest = path.join(tmp, 'payload.bin');
const t0 = Date.now();
const sha = await cm.download(`http://127.0.0.1:${port}/payload.bin`, dest, () => undefined);
server.close();

check('下载最终成功', typeof sha === 'string' && sha.length === 64, sha);
check('文件大小与源一致', fs.statSync(dest).size === SOURCE.length,
  `${fs.statSync(dest).size} vs ${SOURCE.length}`);
check('内容与源逐字节一致', fs.readFileSync(dest).equals(SOURCE));
check('返回的 sha256 与源一致', sha === SOURCE_SHA, `${sha} vs ${SOURCE_SHA}`);
check('服务端确实收到过 Range 续传请求', rangeRequests >= 1, String(rangeRequests));
console.log(`  INFO  用时 ${Date.now() - t0}ms`);

console.log('\n[B] 下载缓存（同一个来源只下一次）');
{
  const cm2 = require(path.join(project, 'dist', 'main', 'component-manager.js'));
  const userDir = path.join(tmp, 'userdata');
  cm2.initComponents(userDir);

  const server2 = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': String(SOURCE.length) });
    res.end(SOURCE);
  });
  await new Promise((r) => server2.listen(0, '127.0.0.1', r));
  const port2 = server2.address().port;
  const url2 = `http://127.0.0.1:${port2}/payload.bin`;

  const d1 = path.join(tmp, 'cached1.bin');
  const sha1 = await cm2.downloadCached(url2, d1, () => undefined);
  check('首次下载成功且 sha 正确', sha1 === SOURCE_SHA, sha1);
  const cacheDir = path.join(userDir, 'component-cache');
  check('缓存目录里落了文件', fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).length === 1,
    fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).join(',') : '(无)');

  // 把服务端关掉：命中缓存时仍应成功（证明确实没再走网络）
  server2.close();
  const d2 = path.join(tmp, 'cached2.bin');
  let cachedSha = '';
  let cachedErr = '';
  try { cachedSha = await cm2.downloadCached(url2, d2, () => undefined); }
  catch (e) { cachedErr = e.message; }
  check('服务端已关仍能拿到文件 → 走的是缓存', cachedSha === SOURCE_SHA, cachedErr || cachedSha);
  check('缓存出来的内容也一致', fs.existsSync(d2) && fs.readFileSync(d2).equals(SOURCE));
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（下载断点续传成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
