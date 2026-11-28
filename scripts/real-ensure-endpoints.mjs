/**
 * 真机排障：一键补齐 HTTP action + SSE 接入点（CLI 版）。
 *
 *   node scripts/real-ensure-endpoints.mjs [--root <运行时目录>] [--bot <BotId>] [--restart] [--start-if-stopped] [--dry-run]
 *
 * 与界面上的按钮是同一套逻辑（src/main/endpoint-doctor.ts），这里只是不经过 UI 直接调。
 * 用途：界面打不开、或者想在没有图形界面的机器上（远端 Linux / SSH）补接入点。
 *
 * 注意：
 * - 只补 httpServers 与 httpSseServers 两类底座自己用的接入点，不碰反向 WS。
 * - 写盘走 bot-endpoints.ts 的合并写 + .bak 备份 + 原子写。
 * - 内核只在启动时读一次 onebot11 配置，所以要生效必须重启该 Bot（--restart）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const args = process.argv.slice(2);
const argVal = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const has = (flag) => args.includes(flag);

const userData = process.env.NAPCAT_BASE_USERDATA
  ?? path.join(os.homedir(), 'AppData', 'Roaming', 'napcat-base');
const rootArg = argVal('--root', '');
const botArg = argVal('--bot', '');
const doRestart = has('--restart');
const startIfStopped = has('--start-if-stopped');
const dryRun = has('--dry-run');

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const doctor = require(path.join(project, 'dist', 'main', 'endpoint-doctor.js'));

if (!fs.existsSync(path.join(project, 'dist', 'main', 'bots.js'))) {
  console.error('dist 不存在：请先 npm run build');
  process.exit(1);
}
if (!fs.existsSync(userData)) {
  console.error(`找不到应用数据目录：${userData}\n（可用 NAPCAT_BASE_USERDATA 环境变量指定）`);
  process.exit(1);
}

bots.initBots(userData);
const all = bots.listBots();

const target = botArg
  ? all.find((b) => b.id === botArg)
  : (rootArg
    ? all.find((b) => b.runtimeRoot && path.resolve(b.runtimeRoot).toLowerCase() === path.resolve(rootArg).toLowerCase())
    : all[0]);

if (!target) {
  console.error(`没有找到目标 Bot${botArg ? `：${botArg}` : rootArg ? `（运行时目录 ${rootArg}）` : ''}`);
  console.error('当前档案：');
  for (const b of all) console.error(`  - ${b.id}  ${b.name}  uin=${b.uin || '（无）'}  ${b.runtimeRoot}`);
  process.exit(1);
}

console.log(`目标 Bot：${target.name}（${target.id}）`);
console.log(`QQ 号：${target.uin}`);
console.log(`运行时目录：${target.runtimeRoot}`);

if (dryRun) {
  const view = require(path.join(project, 'dist', 'main', 'bot-endpoints.js')).readBotEndpoints(target.id);
  const cfgPath = path.join(target.runtimeRoot, 'config', `onebot11_${target.uin}.json`);
  console.log(`\n配置文件：${cfgPath}`);
  console.log(JSON.stringify(view.network ?? {}, null, 2));
  console.log('\n[dry-run] 未做任何改动。去掉 --dry-run 即执行补齐。');
  process.exit(0);
}

const r = await doctor.ensureCoreEndpoints(target.id, { restart: doRestart, startIfStopped });

console.log('');
for (const item of r.items) {
  const tag = item.reason ? '失败' : item.created ? '已新建' : '已存在';
  console.log(`  [${tag}] ${item.kind === 'httpServers' ? 'HTTP action' : 'SSE'}  ${item.name} ${item.host}:${item.port}${item.reason ? ` —— ${item.reason}` : ''}`);
}
if (r.restart) {
  console.log(`\n重启：${r.restart.attempted ? '已尝试' : '未执行'} —— ${r.restart.reason ?? ''}`);
}
if (!doRestart) {
  console.log('\n提示：内核只在启动时读一次 onebot11 配置，要生效请加 --restart（或在界面点「一键补齐…并重启」）。');
}
console.log(`\n结果：${r.ok ? '成功' : `未完全成功 —— ${r.reason}`}`);
process.exitCode = r.ok ? 0 : 1;
