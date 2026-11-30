/**
 * P2-1 实例管理**真机验证**：用真实的 NoneBot2 项目跑一遍
 * 导入 → 启动 → 看日志 → 停止 → 移除。
 *
 * 不用 mock：用 `Q:\机器人\_real-nonebot`（真实 venv + 真实 nonebot2）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const DIST = path.resolve(HERE, '..', 'dist', 'main');
const REAL = process.argv[2] || 'Q:/机器人/_real-nonebot';

const inst = await import(pathToFileURL(path.join(DIST, 'app-framework-instances.js')).href);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-afw-real-'));
inst.initAppFrameworkInstances(TMP);

console.log('== 1. 导入真实 NoneBot2 项目 ==');
const imp = inst.importAppFrameworkInstance(REAL);
assert.equal(imp.ok, true, imp.reason);
console.log(`   识别为 ${imp.instance.framework}，根目录 ${imp.instance.root}`);
assert.equal(imp.instance.framework, 'nonebot2');

console.log('== 2. 真实启动（用项目自己的 venv python） ==');
const started = await inst.startAppFrameworkInstance(imp.instance.id);
console.log('   ', started.ok ? '已启动' : `失败：${started.reason}`);
if (!started.ok) {
  console.log('   退出码：1');
  process.exit(1);
}
assert.equal(started.instance.state, 'running');
assert.ok(started.instance.pid > 0);
console.log(`    pid=${started.instance.pid} 状态=${started.instance.state}`);

console.log('== 3. 看真实日志 ==');
await new Promise((r) => setTimeout(r, 6000));
const log = inst.appFrameworkInstanceLog(imp.instance.id, 200);
console.log('--- 日志尾部 ---');
console.log(log.text.split('\n').slice(-12).join('\n'));
console.log('------------------');
assert.ok(/nonebot|nonebot2|OneBot/i.test(log.text), '日志里没有 nonebot 的启动痕迹');

console.log('== 4. 真实停止 ==');
const stopped = await inst.stopAppFrameworkInstance(imp.instance.id);
assert.equal(stopped.ok, true, stopped.reason);
assert.equal(stopped.instance.state, 'stopped');
let alive = true;
try { process.kill(started.instance.pid, 0); } catch { alive = false; }
assert.equal(alive, false, '进程还活着');
console.log('    已停止，进程确实退出');

console.log('== 5. 移除登记（目录保留） ==');
const rm = inst.removeAppFrameworkInstance(imp.instance.id);
assert.equal(rm.ok, true, rm.reason);
assert.ok(fs.existsSync(path.join(REAL, 'bot.py')), '目录被删了');
console.log('    已从列表移除，目录与文件完好');

console.log('\n真机验证通过：导入 / 启停 / 日志 / 移除 全链路 OK');
