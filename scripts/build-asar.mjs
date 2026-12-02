/**
 * 打包 app.asar（手动打包，绕开 electron-builder 被沙箱 reg.exe 黑名单拦截的问题）。
 *
 *   node scripts/build-asar.mjs [--dry-run] [--target <dir>] [--label <tag>]
 *
 * 流程：
 *   1. 解包现有 <target>/resources/app.asar 到一个全新唯一的临时目录；
 *   2. 组装一个全新唯一的 staging：复制旧包里除 dist 外的所有内容（保留 node_modules/ssh2
 *      等主进程依赖），再用本地最新 dist/ 作为 dist 放入；
 *   3. 校验主进程模块齐全后重打包成新 asar；
 *   4. 备份旧 asar → 替换 target 下的 app.asar；
 *   5. 打印 sha256 供核对。
 *
 * 约定：
 *   - target 默认 = Q:/机器人/SnowCatQQ-Desktop-win-x64（可用 --target 覆盖）；
 *   - label 默认 = P1（备份文件标签，可用 --label 覆盖，避免各期备份互相覆盖）；
 *   - 打包前必须先 `npm run build`，否则 dist 是旧的。
 *
 * ⚠️ 为什么全程不用 fs.rmSync：
 *   沙箱会给所有 node 进程注入 safe-delete shim，把递归删除转成「移到回收站」，在自动化
 *   环境下会 ETIMEDOUT 而中断打包。因此本脚本改为「每次使用全新唯一目录 + 覆盖写入」，
 *   不删除任何东西；中间目录残留在 release/ 与系统临时目录，可安全手动清理。
 *
 * 为什么不用 electron-builder：其子进程调用 reg.exe（探测环境），被安全中心程序黑名单拦截
 * 导致 SIGTERM。手动 asar 只替换 dist，不碰 node_modules，是当前沙箱下最稳的路径。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const argVal = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const TARGET = argVal('--target', 'Q:/机器人/SnowCatQQ-Desktop-win-x64');
const LABEL = argVal('--label', 'P1');

const asarBin = path.resolve(project, 'node_modules', '.bin', process.platform === 'win32' ? 'asar.cmd' : 'asar');

const resources = path.join(TARGET, 'resources');
const asarPath = path.join(resources, 'app.asar');

const uid = `${Date.now()}-${process.pid}`;
const staging = path.join(project, 'release', `.asar-staging-${uid}`);
const tmpBase = path.join(os.tmpdir(), `nb-asar-base-${uid}`);

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function run(cmd, a, opts = {}) {
  const r = spawnSync(cmd, a, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  if ((r.status ?? 1) !== 0) throw new Error(`${cmd} 失败（exit ${r.status}）`);
}

console.log(`目标产物：${asarPath}`);
if (!fs.existsSync(asarPath)) {
  console.error('未找到现有 app.asar：请确认 TARGET 路径正确');
  process.exit(1);
}
if (!fs.existsSync(path.join(project, 'dist', 'main', 'index.js'))) {
  console.error('dist 不存在：请先 npm run build');
  process.exit(1);
}

// 1. 解包到全新唯一目录（不清理、不删除）
fs.mkdirSync(tmpBase, { recursive: true });
run(asarBin, ['extract', asarPath, tmpBase]);
console.log('已解包到临时目录');

// 2. 组装干净的 staging：旧包除 dist 外全部内容 + 本地最新 dist
fs.mkdirSync(staging, { recursive: true });
for (const name of fs.readdirSync(tmpBase)) {
  if (name === 'dist') continue; // dist 用本地最新的，旧 dist 不复制
  fs.cpSync(path.join(tmpBase, name), path.join(staging, name), { recursive: true });
}
const stagingDist = path.join(staging, 'dist');
fs.cpSync(path.join(project, 'dist'), stagingDist, { recursive: true, force: true });
console.log('已替换 dist（含 P0 terminal/debug-console + P1 chat 全套）');

// 校验主进程新模块确实进去了：P0 两个 + P1 四个，缺任一即中止，避免打包出半成品
const REQUIRED_MAIN = [
  'terminal.js',        // P0 内嵌终端
  'debug-console.js',   // P0 OneBot 调试台
  'onebot-sse.js',      // P0/P1 共用统一 SSE 层
  'chat-normalize.js',  // P1 纯逻辑归一化
  'chat-store.js',      // P1 JSONL 存储
  'chat.js',             // P1 编排层
  'compat-matrix.js',    // P2-0 QQ 版本兼容矩阵
  'runtime-health.js',   // P2-0 运行时健康诊断
  'diagnostics.js'       // P2-0 编排层
];
for (const f of REQUIRED_MAIN) {
  if (!fs.existsSync(path.join(stagingDist, 'main', f))) {
    console.error(`缺少 dist/main/${f}，打包中止（请先 npm run build）`);
    process.exit(1);
  }
}
// 渲染层产物存在性（vite build 会生成带 hash 的 js，只校验目录与非空）
const rendererAssets = path.join(stagingDist, 'renderer', 'assets');
if (!fs.existsSync(rendererAssets) || fs.readdirSync(rendererAssets).length === 0) {
  console.error('dist/renderer/assets 为空，打包中止（请先 npm run build）');
  process.exit(1);
}
console.log(`模块校验通过：${REQUIRED_MAIN.length} 个主进程模块 + 渲染层 assets`);

if (dryRun) {
  console.log('[dry-run] 跳过打包与替换，staging 保留在：' + staging);
  process.exit(0);
}

// 3. 重打包。目标若已存在，改名保留（不删除）。
//    注意：旧产物可能被别的进程占用（EBUSY），改名会失败 —— 这时不能整个打包失败，
//    改成「先打成唯一新文件，再覆盖写入」，覆盖失败也只报告、不中断。
const outAsar = path.join(project, 'release', 'app.asar');
const packedAsar = path.join(project, 'release', `app.asar.new-${uid}`);
if (fs.existsSync(outAsar)) {
  try {
    fs.renameSync(outAsar, `${outAsar}.prev-${uid}`);
  } catch (e) {
    console.warn(`旧 release/app.asar 改名失败（${e.code ?? e.message}），改为就地覆盖`);
  }
}
run(asarBin, ['pack', staging, packedAsar]);
const newHash = sha256(packedAsar);
const newSize = fs.statSync(packedAsar).size;
console.log(`新 asar：${packedAsar}（${newSize} B，sha256 ${newHash}）`);
try {
  fs.copyFileSync(packedAsar, outAsar);
  console.log(`已更新 ${outAsar}`);
} catch (e) {
  console.warn(`写回 ${outAsar} 失败（${e.code ?? e.message}）：新产物保留在 ${packedAsar}`);
}

// 4. 备份 + 替换（copyFileSync 覆盖，不删除）
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const bak = `${asarPath}.bak-${LABEL}-${stamp}`;
fs.copyFileSync(asarPath, bak);
fs.copyFileSync(packedAsar, asarPath);
console.log(`已备份旧 asar → ${bak}`);
console.log(`已替换产物 → ${asarPath}`);
console.log(`\n完成。sha256 = ${newHash}`);
