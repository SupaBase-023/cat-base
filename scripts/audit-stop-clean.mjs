/**
 * H4 精度测试：stopBot 之后 QQ 进程与端口的真实清除时间线。
 * 同时验证 H9（进程退出 / 应用退出时内核是否被收拾）。
 *
 *   node scripts/audit-stop-clean.mjs            # 只测停止时间线
 *   node scripts/audit-stop-clean.mjs --crash-exit  # 启动后直接 process.exit 模拟应用退出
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
const target = bots.listBots().find((b) => b.name.includes('SnowCat')) ?? bots.listBots()[0];
if (!target) { console.error('FAIL: 没有 Bot 档案'); process.exit(1); }

function qqPids() {
  try {
    const out = execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq QQ.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter((l) => /"QQ\.exe"/i.test(l)).map((l) => l.split('","')[1]);
  } catch { return []; }
}
function portListening(port) {
  try {
    const out = execFileSync('netstat.exe', ['-ano'], { encoding: 'utf8' });
    return out.split(/\r?\n/).filter((l) => l.includes(`:${port} `) && /LISTENING/i.test(l));
  } catch { return []; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitRunning(timeoutMs = 90000) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    const st = bots.botStates()[target.id];
    if (st.state === 'running') return true;
    if (st.state === 'stopped') return false;
    await sleep(1500);
  }
  return false;
}

(async () => {
  const crashExit = process.argv.includes('--crash-exit');
  console.log(`目标：${target.name} port=${target.port}`);
  console.log('startBot →', JSON.stringify(await bots.startBot(target.id)));
  console.log('running =', await waitRunning());
  console.log(`running 后：QQ ${qqPids().join(',')} 端口 ${JSON.stringify(portListening(target.port))}`);

  if (crashExit) {
    console.log('\n[H9] 模拟应用直接退出（不调 stopBot，等同 before-quit 现状）：process.exit(0)');
    process.exit(0);
  }

  console.log('\n[H4] stopBot() 时间线');
  const t0 = Date.now();
  bots.stopBot(target.id);
  console.log(`  stopBot 同步返回：${Date.now() - t0}ms，此刻状态=${bots.botStates()[target.id].state}`);
  for (const ms of [0, 500, 1500, 3000, 6000, 12000, 20000]) {
    if (ms) await sleep(ms - (Date.now() - t0) > 0 ? ms - (Date.now() - t0) : 0);
    const pids = qqPids();
    console.log(`  +${String(ms).padStart(5)}ms 状态=${bots.botStates()[target.id].state.padEnd(8)} QQ=${pids.length} 个${pids.length ? `[${pids.join(',')}]` : ''} 6099监听=${portListening(target.port).length > 0}`);
  }
  console.log('\n结论数据：若 QQ 数长时间 >0 而状态=stopped，即「停止不干净 + 状态说谎」');
  process.exit(0);
})().catch((e) => { console.error('crash:', e); process.exit(2); });
