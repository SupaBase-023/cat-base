/**
 * H5 状态真实性实测：45s 超时后状态置 error，但内核可能只是「慢」，之后 WebUI 就绪。
 *   node scripts/audit-state-latency.mjs
 */
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const bots = require(path.resolve(here, '..', 'dist', 'main', 'bots.js'));
bots.initBots(path.join(process.env.APPDATA, 'napcat-base'));
const target = bots.listBots().find((b) => b.name.includes('SnowCat')) ?? bots.listBots()[0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function probe(port, timeout = 1000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout }, (res) => { res.resume(); resolve(true); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

(async () => {
  const t0 = Date.now();
  console.log('startBot →', JSON.stringify(await bots.startBot(target.id)));
  let last = '';
  for (let i = 0; i < 60; i += 1) {
    await sleep(2000);
    const st = bots.botStates()[target.id];
    const up = await probe(target.port);
    const line = `${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s 状态=${st.state.padEnd(8)} WebUI:${target.port}=${up ? '就绪' : '未就绪'}${st.error ? ` · ${st.error}` : ''}`;
    if (line.replace(/\d+s/, '') !== last.replace(/\d+s/, '')) { console.log(line); last = line; }
    if (up && st.state === 'running') { console.log('→ 状态与真实一致（running）'); break; }
    if (up && st.state === 'error') { console.log('→ 内核已就绪但状态仍为 error：状态说谎（H5 成立）'); break; }
  }
  const r = await bots.stopBot(target.id);
  console.log('stopBot →', JSON.stringify(r));
  process.exit(0);
})();
