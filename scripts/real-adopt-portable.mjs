/**
 * 真机操作：把「便携 QQ 目录」收编成**正式运行时目录**。
 *
 *   node scripts/real-adopt-portable.mjs [--from <便携QQ目录>] [--to <正式运行时目录>] [--skip-move]
 *
 * 做什么：
 *   1. 把便携目录改名到正式位置（同一分区 → 秒级 rename，不复制 1.2GB）；
 *   2. 用**真实的组件管理器流程**装 SnowCat 运行端（P2-0-7 的源码包源）；
 *   3. 装内核的 Node 依赖（napcat.mjs 静态 import express 与 ws）；
 *   4. 跑一次体检（runtime-health）确认这套运行时真的就绪。
 *
 * 全程不删除任何东西：旧目录、备份、临时目录都留着。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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

const FROM = argVal('--from', 'Q:\\机器人\\_tmp-portable-test');
const TO = argVal('--to', 'Q:\\机器人\\bot\\SnowCat.Portable\\SnowCat.9.9.37-54395-portable');

const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));
const src = require(path.join(project, 'dist', 'main', 'snowcat-source.js'));
const health = require(path.join(project, 'dist', 'main', 'runtime-health.js'));

console.log(`源目录：${FROM}`);
console.log(`目标目录：${TO}`);

if (!fs.existsSync(FROM)) {
  console.error(`源目录不存在：${FROM}`);
  process.exit(1);
}
if (fs.existsSync(TO)) {
  console.error(`目标目录已存在：${TO}（不覆盖，请先改名或换 --to）`);
  process.exit(1);
}

// 1. 改名（同分区 rename，秒级）
if (!has('--skip-move')) {
  fs.mkdirSync(path.dirname(TO), { recursive: true });
  fs.renameSync(FROM, TO);
  console.log(`\n[1/4] 已改名 → ${TO}`);
} else {
  console.log('\n[1/4] 跳过改名');
}

// 2. 装 SnowCat 运行端（真实组件管理器流程）
const source = await src.snowcatGithubSource();
if (!source.available) {
  console.error(`源码包源不可用：${source.reason}`);
  process.exit(1);
}
console.log(`\n[2/4] 安装 SnowCat 运行端（${source.label}）…`);
const t0 = Date.now();
cm.initComponents(path.join(os.tmpdir(), `nb-adopt-cm-${Date.now().toString(36)}`));
const r = await cm.installComponent({
  componentId: 'snowcat',
  source: { kind: 'url', url: source.sourceUrl },
  runtimeRoot: TO
}, (pct, msg) => {
  if (pct >= 55 && pct % 5 < 2) console.log(`  ${Math.round(pct)}% ${msg}`);
});
if (!r.ok) {
  console.error(`运行端安装失败：${r.reason}`);
  process.exit(1);
}
console.log(`  运行端安装完成（${Math.round((Date.now() - t0) / 1000)}s）`);

// 3. 装 Node 依赖（napcat.mjs 静态 import express 与 ws）
console.log('\n[3/4] 安装内核 Node 依赖（express / ws）…');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmArgs = ['i', 'express', 'ws', '--no-audit', '--no-fund', '--registry=https://registry.npmmirror.com'];
const np = spawnSync(npm, npmArgs, { cwd: TO, encoding: 'utf8', shell: true, timeout: 900000 });
const npmOut = `${np.stdout ?? ''}${np.stderr ?? ''}`;
const npmOk = np.status === 0
  && fs.existsSync(path.join(TO, 'node_modules', 'express'))
  && fs.existsSync(path.join(TO, 'node_modules', 'ws'));
console.log(`  ${npmOk ? '依赖装好了' : `依赖安装失败（exit ${np.status}）：${npmOut.slice(-300)}`}`);

// 4. 体检
console.log('\n[4/4] 运行时体检…');
const h = health.inspectRuntime(TO, 'snowcat');
for (const c of h.checks) {
  console.log(`  [${c.status}] ${c.label} — ${c.detail}`);
  if (c.action) console.log(`        → ${c.action}`);
}
console.log(`\n总体：${h.overall} — ${h.summary}`);

const ready = npmOk && h.overall !== 'err';
console.log(`\n正式运行时目录：${TO}`);
console.log(ready ? '✅ 这套运行时已就绪（指向它新建 Bot 即可）' : '⚠️ 还有上面标 err/warn 的项，按提示处理');
process.exitCode = ready ? 0 : 1;
