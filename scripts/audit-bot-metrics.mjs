/**
 * Bot 资源采样审计（B2）：真机跑一次「启动 → 采样 → 停机」，
 * 确认卡片上的 CPU% / 内存MB 是真的从系统进程表算出来的，不是编的。
 *
 *   node scripts/audit-bot-metrics.mjs
 *   （只读本机进程表 + 在 %TEMP% 造临时 runtimeRoot，不碰真实配置；Windows 专有）
 *
 * 关键断言：
 * 1. 没在跑的 Bot 不采样（metricsOf = undefined，卡片画灰态）；
 * 2. 第一帧 CPU 必须是 null（没有上一帧就没有差分，宁可显示「—」）；
 * 3. 第二帧起给出 0~100 的真实数值，内存 > 0；
 * 4. 采样失败时 cpu/mem 置 null 且保留原因 —— 绝不把上一帧当新值；
 * 5. 停机后采样立刻清空，不留旧曲线。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-metrics-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');
const UIN = '2129440169';
const PORT = 6190;

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra !== undefined ? ` — ${extra}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 造一个「像内核一样活着并占一点 CPU」的假内核：不联网、不开端口，只烧一点 CPU */
fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
// 注意：napcat.mjs 会被 node 当 ESM 跑（内核本体也是 ESM），这里必须用 import 而不是 require
fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), [
  "import http from 'node:http';",
  'setInterval(() => { const end = Date.now() + 30; while (Date.now() < end) { /* burn */ } }, 200);',
  "http.createServer((_q, s) => s.end(() => {})).listen(0);",
  "setInterval(() => {}, 60000);"
].join('\n'), 'utf8');
fs.writeFileSync(path.join(runtimeRoot, 'config', 'webui.json'), JSON.stringify({
  host: '::', port: PORT, token: 'a'.repeat(12), disableWebUI: false, enable2FA: false
}, null, 4), 'utf8');

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const metrics = require(path.join(project, 'dist', 'main', 'bot-metrics.js'));

bots.initBots(userDir);
const list = await bots.saveBot({
  name: 'MetricsBot', uin: UIN, backend: 'napcat', runtimeRoot, port: PORT,
  connect: { websocketClients: [], websocketServers: [] }
});
const bot = list.find((b) => b.uin === UIN);

console.log('\n[1] 未运行：不采样（卡片应画灰态，不显示数字）');
await metrics.sampleNow();
check('metricsOf 返回 undefined', metrics.metricsOf(bot.id) === undefined);
check('allMetrics 里没有它', metrics.allMetrics()[bot.id] === undefined, JSON.stringify(Object.keys(metrics.allMetrics())));

console.log('\n[2] 启动假内核 → 第一帧 CPU 必须是 null（没有上一帧就没有差分）');
const started = await bots.startBot(bot.id);
check('Bot 已启动', started.ok === true, started.reason);
check('bots.botPid() 能拿到根进程（采样按它做进程树归属）', Number(bots.botPid(bot.id)) > 0, String(bots.botPid(bot.id)));

await metrics.sampleNow();
const first = metrics.metricsOf(bot.id);
check('采到了这一只 Bot', first !== undefined);
check('第一帧 cpu 为 null（不猜）', first?.cpu === null, String(first?.cpu));
check('第一帧内存是真实数字 > 0', typeof first?.memMb === 'number' && first.memMb > 0, String(first?.memMb));
check('第一帧说明为什么没有 CPU', /第一帧/.test(first?.sampling ?? ''), first?.sampling);
check('series 里第一点也是 null（折线不补 0）', first?.series?.[0]?.cpu === null);

console.log('\n[3] 第二次采样（间隔 > 3s）：CPU 是差分算出来的真实值');
await sleep(3200);
await metrics.sampleNow();
const second = metrics.metricsOf(bot.id);
check('cpu 变成数字', typeof second?.cpu === 'number', String(second?.cpu));
check('cpu 落在 0~100 的整机占比区间', second?.cpu >= 0 && second?.cpu <= 100, String(second?.cpu));
check('假内核在烧 CPU，读数应 > 0', second?.cpu > 0, String(second?.cpu));
check('内存仍是真实数字', typeof second?.memMb === 'number' && second.memMb > 0, String(second?.memMb));
check('series 累积到 2 点以上', (second?.series?.length ?? 0) >= 2, String(second?.series?.length));
check('数据点带时间戳', typeof second?.series?.at(-1)?.t === 'number');
console.log(`       实测：cpu=${second?.cpu}% mem=${second?.memMb}MB series=${second?.series?.length} 点`);

console.log('\n[4] 采样失败：cpu/mem 置 null 并保留原因，绝不沿用上一帧');
const degraded = metrics.degradeFrame(second.series, '进程采样失败：模拟超时', Date.now());
check('cpu 归零为 null', degraded.cpu === null, String(degraded.cpu));
check('memMb 归零为 null', degraded.memMb === null, String(degraded.memMb));
check('原因写进 sampling', degraded.sampling === '进程采样失败：模拟超时', degraded.sampling);
check('历史保留但新点是 null（不是把旧值又写一遍）',
  degraded.series.at(-1).cpu === null && degraded.series.length === second.series.length + 1,
  JSON.stringify(degraded.series.slice(-2)));

console.log('\n[5] 停机：采样立刻清空，不留旧曲线');
const stopped = await bots.stopBot(bot.id);
check('已停止', stopped.ok === true, stopped.reason);
await metrics.sampleNow();
check('metricsOf 变回 undefined', metrics.metricsOf(bot.id) === undefined);

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（资源数字来自真实进程表，失败时如实降级）✔' : `\n${failed} 项失败 ✘`);
process.exit(failed === 0 ? 0 : 1);
