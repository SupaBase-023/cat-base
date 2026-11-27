/**
 * Bot 启动链路端到端自检：真实拉起 SnowCat-QQ 内核，验证状态机与日志捕获，然后停止。
 *
 * 运行前必须退出 NapCat Base（本脚本自己拉内核，同一 runtimeRoot 上 QQ 单实例互斥，
 * 主程序占着就会互相顶掉；端口也会冲突）。属于真机脚本，不进 npm run test。
 *
 *   npm run test:real   （或单独 node scripts/e2e-bot.mjs）
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const bots = require(path.resolve(here, '..', 'dist', 'main', 'bots.js'));

const dataDir = path.join(process.env.APPDATA, 'napcat-base');
bots.initBots(dataDir);
const list = bots.listBots();
console.log('bots:', list.map((b) => `${b.name}(${b.uin}) port=${b.port}`).join(', ') || 'none');
const target = list.find((b) => b.name.includes('SnowCat')) ?? list[0];
if (!target) { console.error('FAIL: 没有 Bot 档案'); process.exit(1); }

(async () => {
  const r = await bots.startBot(target.id);
  console.log('startBot →', JSON.stringify(r));
  let last = '';
  let reached = false;
  for (let i = 0; i < 60; i += 1) {
    await new Promise((res) => setTimeout(res, 2000));
    const st = bots.botStates()[target.id];
    const s = `${st.state}${st.error ? ' · ' + st.error : ''}`;
    if (s !== last) { console.log(`[${String((i + 1) * 2).padStart(3)}s]`, s); last = s; }
    if (st.state === 'running') { reached = true; break; }
    if (st.state === 'stopped' && i > 2) break;
  }
  const tail = bots.botLogTail(target.id, 25);
  console.log('--- 内核日志尾部 ---');
  console.log(tail.join('\n') || '(空)');
  const stop = await bots.stopBot(target.id);
  console.log('stopBot →', JSON.stringify(stop));
  console.log('stopBot 后状态:', bots.botStates()[target.id].state);
  console.log(reached ? 'RESULT: PASS (WebUI 就绪)' : 'RESULT: FAIL');
  process.exit(reached ? 0 : 1);
})().catch((e) => { console.error('crash:', e); process.exit(2); });
