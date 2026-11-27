/**
 * H5 回归（确定性，不依赖真实 QQ）：内核「慢启动」超过 45s 时，状态不应永久停在 error。
 *
 *   node scripts/audit-state-recovery.mjs
 *
 * 运行前必须退出 NapCat Base：脚本会自己起进程并占端口，与主程序同时跑会互相干扰。
 * 属于真机脚本，不进 npm run test：`npm run test:real`。
 *
 * 做法：造一个假运行时，launcher.bat 先睡 52 秒再把 WebUI 端口监听起来。
 * 期望：45s 时状态 = error（并提示仍在后台等待）→ 52s 左右自动纠回 running。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-slow-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');
const PORT = 6499;
const UIN = '99999';

fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
fs.mkdirSync(userDir, { recursive: true });
fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), '// fake napcat', 'utf8');
// 假内核：睡 52 秒后监听端口（模拟 FFmpeg 下载 + QQ 登录导致的慢启动）
fs.writeFileSync(path.join(runtimeRoot, 'launcher.bat'), [
  '@echo off',
  'ping -n 53 127.0.0.1 > nul',
  `node -e "require('http').createServer((q,s)=>{s.endCode=s.statusCode=200;s.end('ok')}).listen(${PORT})"`
].join('\r\n'), 'utf8');

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
bots.initBots(userDir);

let failed = 0;
const check = (label, cond, extra) => {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await bots.saveBot({ name: 'SlowBot', uin: UIN, backend: 'napcat', runtimeRoot, port: PORT });
  const id = bots.listBots()[0].id;
  const t0 = Date.now();
  console.log('startBot →', JSON.stringify(await bots.startBot(id)));

  let sawError = null;
  let sawRunning = null;
  for (let i = 0; i < 45; i += 1) {
    await sleep(2000);
    const st = bots.botStates()[id];
    const sec = Math.round((Date.now() - t0) / 1000);
    if (st.state === 'error' && !sawError) { sawError = sec; console.log(`  ${sec}s 状态=error（45s 超时）· ${st.error}`); }
    if (st.state === 'running') { sawRunning = sec; console.log(`  ${sec}s 状态=running（WebUI 就绪）`); break; }
  }
  check('45±5s 时状态为 error', sawError !== null && sawError >= 42 && sawError <= 50, String(sawError));
  check('慢启动后状态自动纠回 running（不再永久 error）', sawRunning !== null, String(sawRunning));

  const stop = await bots.stopBot(id);
  check('停止成功', stop.ok === true, JSON.stringify(stop));
  console.log(`\n临时目录：${tmp}`);
  console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
  process.exit(failed === 0 ? 0 : 1);
})();
