/**
 * H9 精确验证：拉起内核的父进程消失后，QQ 内核是否还活着（父进程退出 = 应用退出/崩溃）。
 *   node scripts/audit-parent-exit.mjs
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
const portUp = (p) => {
  try {
    return execFileSync('netstat.exe', ['-ano'], { encoding: 'utf8' }).split(/\r?\n/).some((l) => l.includes(`:${p} `) && /LISTENING/i.test(l));
  } catch { return false; }
};

(async () => {
  await bots.startBot(target.id);
  const t = Date.now();
  let ready = false;
  while (Date.now() - t < 90000 && !ready) { await sleep(2000); ready = bots.botStates()[target.id].state === 'running'; }
  console.log(`running=${ready} QQ=${qq()} 6099=${portUp(target.port)}`);
  console.log('父进程立刻 exit(0)（模拟应用退出，不调 stopBot）…');
  process.exit(0);
})();
