/**
 * 冷启动间隔实测：停下来之后等多久再拉起，内核才能真的就绪（QQ 单实例互斥的清理窗口）。
 *   node scripts/audit-restart-gap.mjs [等待秒数]
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const bots = require(path.resolve(here, '..', 'dist', 'main', 'bots.js'));
bots.initBots(path.join(process.env.APPDATA, 'napcat-base'));
const target = bots.listBots().find((b) => b.name.includes('SnowCat')) ?? bots.listBots()[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const qq = () => {
  try {
    return execFileSync('tasklist.exe', ['/FI', 'IMAGENAME eq QQ.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
      .split(/\r?\n/).filter((l) => /"QQ\.exe"/i.test(l)).length;
  } catch { return -1; }
};
async function waitRunning(ms = 90000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const s = bots.botStates()[target.id].state;
    if (s === 'running') return true;
    if (s === 'stopped') return false;
    await sleep(1500);
  }
  return false;
}

(async () => {
  const gap = Number(process.argv[2] ?? 8) * 1000;
  console.log(`目标 ${target.name}；冷启动间隔测试 gap=${gap / 1000}s`);
  const r1 = await bots.startBot(target.id);
  console.log('第一次 startBot →', JSON.stringify(r1), 'running =', await waitRunning());
  const s1 = await bots.stopBot(target.id);
  console.log('stopBot →', JSON.stringify(s1), `QQ=${qq()}`);
  console.log(`等待 ${gap / 1000}s …`);
  await sleep(gap);
  const r2 = await bots.startBot(target.id);
  console.log('第二次 startBot →', JSON.stringify(r2));
  const ok = await waitRunning(90000);
  console.log(`第二次 running = ${ok}；QQ=${qq()}；状态=${JSON.stringify(bots.botStates()[target.id])}`);
  await bots.stopBot(target.id);
  await sleep(500);
  console.log(`清理后 QQ=${qq()}，状态=${bots.botStates()[target.id].state}`);
  process.exit(0);
})();
