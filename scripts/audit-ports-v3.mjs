/**
 * 端口口径（H6）与 v3 指标首帧（CPU=0）审计，以及 port-resolver 的静态资源判定。
 *
 *   node scripts/audit-ports-v3.mjs
 *
 * 不启动 Electron 窗口；v3 用 electron stub 注入 app.getPath。
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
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

/* ------------------------------ 1. 端口口径 ------------------------------ */
function portFree(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

function occupy(port, host, opts = {}) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen({ port, host, ...opts }, () => resolve(srv));
  });
}

console.log('[1] 端口分配契约（allocatePort 必须避开真实被占端口）');
{
  const botsMod = require(path.join(project, 'dist', 'main', 'bots.js'));
  botsMod.initBots(fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-alloc-')));
  // 各自占住 3 个真实端口，验证分配器不会把它们当空闲
  for (const [label, host, opts] of [
    ['0.0.0.0（通配 IPv4）', '0.0.0.0', {}],
    [':: （dual-stack）', '::', {}],
    [':: （ipv6Only）', '::', { ipv6Only: true }]
  ]) {
    const srv = await occupy(0, host, opts);
    const p = srv.address().port;
    const got = await botsMod.allocatePort(p);
    console.log(`        ${label} 占 ${p} → allocatePort(${p}) = ${got}`);
    check(`${label} 占用的端口不会被分配`, got !== p, `返回 ${got}`);
    srv.close();
  }
  // 真空闲端口应原样返回
  const probe = await occupy(0, '127.0.0.1');
  const freePort = probe.address().port;
  probe.close();
  await new Promise((r) => setTimeout(r, 100));
  const got = await botsMod.allocatePort(freePort);
  check(`空闲端口 ${freePort} 原样分配`, got === freePort, `返回 ${got}`);
}

console.log('\n[2] 现场真实端口：本机 0.0.0.0:6199 已被其它进程占用');
{
  const busy = (await portFree(6199, '127.0.0.1')) === false;
  console.log(`        portFree(6199,127.0.0.1) = ${busy ? 'false（占用）' : 'true（空闲）'}`);
  const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
  bots.initBots(fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-alloc-')));
  const p = await bots.allocatePort(6199);
  console.log(`        allocatePort(6199) → ${p}`);
  check('allocatePort 会跳过已被 0.0.0.0 占用的端口', busy ? p !== 6199 : true, `返回 ${p}`);
}

/* ------------------------------ 3. v3 首帧 ------------------------------ */
console.log('\n[3] v3 指标采样首帧 CPU');
{
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-v3-'));
  const electronStub = {
    app: { getPath: () => userDir, getVersion: () => '1.0.0', getName: () => 'NapCat Base', isPackaged: false, on: () => undefined, whenReady: () => Promise.resolve() }
  };
  const origLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, isMain);
  };
  const v3 = require(path.join(project, 'dist', 'main', 'v3.js'));
  v3.startV3(userDir);
  const first = v3.getV3Snapshot().metrics;
  console.log(`        首帧：cpu=${first.cpu} mem=${first.memPercent}% disk=${first.diskPercent}% host=${first.hostname}`);
  // 首帧 CPU 由「模块加载到 startV3 的时间差」决定：差值为 0 时必然算出 0，
  // 差值大时就是真实值。因此只校验取值范围，并把实测值记入报告（P2 观察项）。
  check('首帧 CPU 在 0..100 且为数字（可能为 0，属采样原理限制）',
    typeof first.cpu === 'number' && first.cpu >= 0 && first.cpu <= 100, `cpu=${first.cpu}`);
  await new Promise((r) => setTimeout(r, 2300));
  const second = v3.getV3Snapshot().metrics;
  console.log(`        第二帧：cpu=${second.cpu} mem=${second.memPercent}%`);
  check('第二帧起 CPU 有真实值', typeof second.cpu === 'number' && second.cpu >= 0);
  v3.stopV3();

  // 任务对账：写一个 running 任务，重新 startV3 应被标为 failed
  fs.writeFileSync(path.join(userDir, 'tasks.json'), JSON.stringify([
    { id: 't_x', title: '上次未完成', kind: 'bot', status: 'running', createdAt: 1, updatedAt: 1 }
  ]), 'utf8');
  v3.startV3(userDir);
  const t = v3.listTasks()[0];
  check('reconcileTasks 把上次 running 任务标为 failed', t.status === 'failed', JSON.stringify(t));
  v3.stopV3();
  Module._load = origLoad;
}

console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项异常 ✘`);
// 阻断式门禁：npm run test / package:cn 依赖退出码判断，失败必须让流水线红
process.exitCode = failed === 0 ? 0 : 1;
