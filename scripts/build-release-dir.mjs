/**
 * 构建**干净的生产目录**（R3 · G-9 阶段 ②）。
 *
 * ## 为什么需要这一步
 * 现在有两种分发产物：
 * - `Q:\机器人\SnowCatQQ-Desktop-win-x64` —— 历史「绿色版」目录。
 *   实测：整个目录 1011MB，其中 **48 个 `app.asar.bak-*` 占 457MB**；
 *   里面的 exe 是 456.94MB、ProductName 还写着「NapCat Base」、FileVersion 3.0.0
 *   —— 是 3.0.0 时期的自制打包产物，不是当前 Electron 运行时。
 *
 * 这份目录**不能拿去装 MSI**（备份是垃圾，exe 是旧壳）。
 * 所以 MSI 需要一条独立的、干净的组装路径。
 *
 * ## 装什么
 * | 内容 | 来源 |
 * |---|---|
 * | `SnowCatQQ Desktop.exe` | `node_modules/electron/dist/electron.exe`（改名） |
 * | `*.dll` `*.pak` `*.dat` `*.bin` `*.json` | 同上 |
 * | `locales/` | 同上 |
 * | `LICENSE` `LICENSES.chromium.html` | 同上 |
 * | `resources/app.asar` | `@electron/asar` 打包 `dist/` + `package.json` + `assets/` + 运行时依赖 |
 *
 * ## 不装什么
 * - ❌ **QQ 运行时与内核运行时**（约 1.19GB）：体积大，且下游协议端是**禁商用授权**，
 *   绝不能打进安装包。组件页提供官方来源下载。
 * - ❌ 任何 `app.asar.bak-*` 备份
 * - ❌ 开发期产物（`release/`、`dist/`、脚本）
 *
 * ## 零删除约定
 * 与 `build-asar.mjs` 一样：**全程不删任何东西**。
 * 沙箱给所有 node 进程注入 safe-delete shim，把递归删除转成「移到回收站」，
 * 在自动化环境会 ETIMEDOUT 中断打包。
 * 所以每次用**全新唯一目录** + 覆盖写入。
 *
 * 用法：node scripts/build-release-dir.mjs [--label <tag>] [--out <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/* ------------------------------ 参数 ------------------------------ */
const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const LABEL = argOf('--label', 'dev');
const OUT = path.resolve(argOf('--out', path.join(ROOT, 'release', `win-x64-${LABEL}`)));

/* ------------------------------ 工具 ------------------------------ */
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/**
 * 收集运行时依赖（含传递依赖）。
 *
 * 只有 `ssh2` 是主进程真正 require 的第三方包（react 已被 vite 内联进渲染层 bundle）。
 * 这里按 package.json 的 dependencies 递归展开，稳妥起见把整棵依赖树都带上。
 */
function collectRuntimeDeps(deps, out = new Set()) {
  for (const name of Object.keys(deps ?? {})) {
    if (out.has(name)) continue;
    const dir = path.join(ROOT, 'node_modules', name);
    if (!fs.existsSync(dir)) continue;
    out.add(name);
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      collectRuntimeDeps(pkg.dependencies, out);
    } catch {
      /* 读不到 package.json 的跳过 */
    }
  }
  return out;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ------------------------------ 前置检查 ------------------------------ */
console.log('\n=== 构建干净生产目录（R3 · G-9 阶段 ②）===\n');

const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
const distDir = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  console.error('  Electron 运行时缺失：node_modules/electron/dist/electron.exe');
  console.error('  → 先 `npm install`');
  process.exit(1);
}
if (!fs.existsSync(path.join(distDir, 'main', 'index.js'))) {
  console.error('  dist/ 缺失或过期：先 `npm run build`');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
console.log(`  版本        : ${pkg.version}`);
console.log(`  标签        : ${LABEL}`);
console.log(`  输出目录    : ${OUT}`);

/* ------------------------------ 组装 ------------------------------ */
const staging = path.join(ROOT, 'release', `staging-${LABEL}-${stamp()}`);
console.log(`\n  暂存目录    : ${staging}`);

// 1) Electron 运行时（除 electron.exe / resources / version 之外全要）
fs.mkdirSync(staging, { recursive: true });
const SKIP = new Set(['electron.exe', 'resources', 'version']);
let runtimeFiles = 0;
for (const entry of fs.readdirSync(electronDist, { withFileTypes: true })) {
  if (SKIP.has(entry.name)) continue;
  const s = path.join(electronDist, entry.name);
  const d = path.join(staging, entry.name);
  if (entry.isDirectory()) {
    copyDir(s, d);
    runtimeFiles += fs.readdirSync(s, { withFileTypes: true }).filter((e) => e.isFile()).length;
  } else {
    fs.copyFileSync(s, d);
    runtimeFiles++;
  }
}
console.log(`  Electron 运行时：${runtimeFiles} 个文件`);

// 2) exe 改名
fs.copyFileSync(path.join(electronDist, 'electron.exe'), path.join(staging, 'SnowCatQQ Desktop.exe'));
console.log('  主程序      : SnowCatQQ Desktop.exe');

// 3) 打包 app.asar
const asarSrc = path.join(ROOT, 'release', `asar-src-${LABEL}-${stamp()}`);
fs.mkdirSync(asarSrc, { recursive: true });
copyDir(distDir, path.join(asarSrc, 'dist'));
fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(asarSrc, 'package.json'));
if (fs.existsSync(path.join(ROOT, 'assets'))) copyDir(path.join(ROOT, 'assets'), path.join(asarSrc, 'assets'));
const runtimeDeps = collectRuntimeDeps(pkg.dependencies);
for (const name of runtimeDeps) {
  const src = path.join(ROOT, 'node_modules', name);
  const dest = path.join(asarSrc, 'node_modules', name);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    copyDir(src, dest);
  }
}
console.log(`  运行时依赖  ：${[...runtimeDeps].join(', ') || '(无)'}`);

const asar = await import(pathToFileURL(path.join(ROOT, 'node_modules', '@electron', 'asar', 'lib', 'asar.js')).href);
const asarOut = path.join(ROOT, 'release', `app-${LABEL}-${stamp()}.asar`);
await asar.createPackageWithOptions(asarSrc, asarOut, { unpack: '**/*.node' });
const asarSize = fs.statSync(asarOut).size;
console.log(`  app.asar    : ${(asarSize / 1024 / 1024).toFixed(2)} MB`);

// 4) 落到输出目录
fs.mkdirSync(path.join(OUT, 'resources'), { recursive: true });
fs.copyFileSync(asarOut, path.join(OUT, 'resources', 'app.asar'));
// 运行时文件已经在 staging → 复制到 OUT
for (const entry of fs.readdirSync(staging, { withFileTypes: true })) {
  if (entry.name === 'SnowCatQQ Desktop.exe') continue;
  const s = path.join(staging, entry.name);
  const d = path.join(OUT, entry.name);
  if (entry.isDirectory()) copyDir(s, d);
  else fs.copyFileSync(s, d);
}
fs.copyFileSync(path.join(staging, 'SnowCatQQ Desktop.exe'), path.join(OUT, 'SnowCatQQ Desktop.exe'));

/* ------------------------------ 汇总 ------------------------------ */
const total = (() => {
  let sum = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else sum += fs.statSync(p).size;
    }
  };
  walk(OUT);
  return sum;
})();
const sha = await import('node:crypto').then((c) => c.createHash('sha256'));
const hash = sha.update(fs.readFileSync(path.join(OUT, 'resources', 'app.asar'))).digest('hex').toUpperCase();

console.log('\n=== 结果 ===');
console.log(`  输出目录  : ${OUT}`);
console.log(`  总体积    : ${(total / 1024 / 1024).toFixed(1)} MB`);
console.log(`  app.asar  : ${hash}`);
console.log(`  条目      : ${fs.readdirSync(OUT).join(', ')}`);
console.log('\n  ⚠ 未装 QQ / 内核运行时（禁商用授权 + 体积），组件页提供官方来源下载。');
console.log(`  ⚠ 暂存目录与 asar 源留在 release/（零删除策略），可安全手动清理。`);
console.log('');
