/**
 * Bot 生命周期审计（H4 停止不干净 / H5 状态真实性），真实拉起内核。
 *
 *   node scripts/audit-bot-lifecycle.mjs
 *
 * 运行前必须退出 NapCat Base（本脚本自己拉内核，避免端口/单实例互斥干扰）。
 * 结束后会把内核停掉。属于真机脚本，不进 npm run test：`npm run test:real`。
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const bots = require(path.resolve(here, '..', 'dist', 'main', 'bots.js'));

const dataDir = path.join(process.env.APPDATA, 'napcat-base');
bots.initBots(dataDir);
const list = bots.listBots();
const target = list.find((b) => b.name.includes('SnowCat')) ?? list[0];
if (!target) { console.error('FAIL: 没有 Bot 档案'); process.exit(1); }

function qqCount() {
  try {
    const out = execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq QQ.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter((l) => /"QQ\.exe"/i.test(l)).length;
  } catch { return -1; }
}
function portListening(port) {
  try {
    const out = execFileSync('netstat.exe', ['-ano'], { encoding: 'utf8' });
    return out.split(/\r?\n/).some((l) => l.includes(`:${port} `) && /LISTENING/i.test(l));
  } catch { return false; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRunning(timeoutMs = 90000) {
  const started = Date.now();
  let last = '';
  while (Date.now() - started < timeoutMs) {
    const st = bots.botStates()[target.id];
    const s = `${st.state}${st.error ? ' · ' + st.error : ''}`;
    if (s !== last) { console.log(`    [${((Date.now() - started) / 1000).toFixed(0)}s] ${s}`); last = s; }
    if (st.state === 'running') return true;
    if (st.state === 'stopped') return false;
    await sleep(2000);
  }
  return false;
}

(async () => {
  console.log(`目标 Bot：${target.name}（${target.uin}）port=${target.port}`);
  console.log(`基线：QQ.exe ${qqCount()} 个，6099 监听=${portListening(6099)}`);

  console.log('\n[A] 启动 → running');
  console.log('  startBot →', JSON.stringify(await bots.startBot(target.id)));
  const ok = await waitRunning();
  console.log(`  结果：running=${ok}，QQ.exe ${qqCount()} 个，6099 监听=${portListening(6099)}`);

  console.log('\n[B] H4：重复启动保护 + 停止是否真的等进程退出');
  const dup = await bots.startBot(target.id);
  console.log('  运行中再 startBot →', JSON.stringify(dup));

  const t0 = Date.now();
  const stopped = await bots.stopBot(target.id);
  const cost = Date.now() - t0;
  const afterStop = { state: bots.botStates()[target.id].state, running: bots.botRunning(target.id), qq: qqCount(), port: portListening(6099) };
  console.log(`  await stopBot → ${JSON.stringify(stopped)}（耗时 ${cost}ms）`);
  console.log(`  停止返回即刻：状态=${afterStop.state} botRunning=${afterStop.running} QQ=${afterStop.qq} 6099监听=${afterStop.port}`);

  console.log('\n[C] 停止完成后再启动（应当允许，且真的起来）');
  const again = await bots.startBot(target.id);
  console.log('  startBot →', JSON.stringify(again));
  const running2 = await waitRunning(90000);
  console.log(`  第二次启动 running=${running2}，QQ=${qqCount()} 个，6099监听=${portListening(6099)}`);

  console.log('\n[D] 清理：停掉内核并确认进程树清空');
  const finallyStop = await bots.stopBot(target.id);
  await sleep(500);
  console.log(`  ${JSON.stringify(finallyStop)} → QQ.exe ${qqCount()} 个，6099 监听=${portListening(6099)}，状态=${bots.botStates()[target.id].state}`);
  // 拉起的 QQ 子进程会保持事件循环，必须显式退出，否则脚本挂住。
  process.exit(0);
})().catch((e) => { console.error('crash:', e); process.exit(2); });
