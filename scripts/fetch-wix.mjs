/**
 * 下载并展开 WiX v3 工具链（R3 · G-9 阶段 ③ 前置）。
 *
 * ## 为什么用 v3
 * - v3 是**免安装的二进制包**（candle.exe / light.exe 直接能跑），只需 .NET Framework（Windows 自带）
 * - v4/v5 需要 .NET SDK —— 本机没有
 *
 * ## 为什么放 tools/ 且不入 git
 * 41MB 的第三方二进制工具链，不该进版本库；`tools/` 已在 .gitignore。
 *
 * 用法：node scripts/fetch-wix.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TOOLS = path.join(ROOT, 'tools');
const WIX_DIR = path.join(TOOLS, 'wix');
const VERSION = '3.14.1';
const URL = `https://api.nuget.org/v3-flatcontainer/wix/${VERSION}/wix.${VERSION}.nupkg`;

console.log(`\n=== 获取 WiX v${VERSION} 工具链 ===\n`);

if (fs.existsSync(path.join(WIX_DIR, 'tools', 'candle.exe'))) {
  console.log('  已存在，跳过下载');
  console.log(`  candle : ${path.join(WIX_DIR, 'tools', 'candle.exe')}`);
  console.log(`  light  : ${path.join(WIX_DIR, 'tools', 'light.exe')}`);
  console.log('');
  process.exit(0);
}

fs.mkdirSync(TOOLS, { recursive: true });
const nupkg = path.join(TOOLS, `wix.${VERSION}.nupkg`);

if (!fs.existsSync(nupkg)) {
  console.log(`  下载 ${URL}`);
  await new Promise((resolve, reject) => {
    const file = fs.createWriteStream(nupkg);
    const req = https.get(URL, { timeout: 120000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        https.get(res.headers.location, { timeout: 180000 }, (r2) => {
          r2.pipe(file);
          r2.on('end', () => file.end(resolve));
          r2.on('error', reject);
        }).on('error', reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      res.pipe(file);
      res.on('end', () => file.end(resolve));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('下载超时')); });
    req.on('error', reject);
  });
  console.log(`  已下载 ${(fs.statSync(nupkg).size / 1024 / 1024).toFixed(1)} MB`);
} else {
  console.log('  已存在 nupkg，跳过下载');
}

// nupkg 就是 zip —— 用 node 的 zlib 手写解包（不引依赖；也避免 PowerShell 的 Expand-Archive 差异）
const { execFileSync } = await import('node:child_process');
const extractDir = path.join(TOOLS, `wix-extract-${Date.now()}`);
fs.mkdirSync(extractDir, { recursive: true });
try {
  execFileSync('tar', ['-xf', nupkg, '-C', extractDir], { stdio: 'ignore' });
} catch {
  // 没有 tar 就退回 PowerShell
  execFileSync('powershell', ['-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${nupkg}' -DestinationPath '${extractDir}' -Force`], { stdio: 'ignore' });
}

// nupkg 里的结构：tools/candle.exe 等
const src = fs.existsSync(path.join(extractDir, 'tools', 'candle.exe'))
  ? path.join(extractDir, 'tools')
  : extractDir;

fs.mkdirSync(WIX_DIR, { recursive: true });
for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
  const s = path.join(src, entry.name);
  const d = path.join(WIX_DIR, entry.name);
  if (entry.isDirectory()) {
    fs.mkdirSync(d, { recursive: true });
    for (const f of fs.readdirSync(s, { withFileTypes: true })) {
      if (f.isFile()) fs.copyFileSync(path.join(s, f.name), path.join(d, f.name));
    }
  } else {
    fs.copyFileSync(s, d);
  }
}

const candle = path.join(WIX_DIR, 'candle.exe');
const light = path.join(WIX_DIR, 'light.exe');
console.log(`  candle : ${fs.existsSync(candle) ? 'OK' : '缺失'}  ${candle}`);
console.log(`  light  : ${fs.existsSync(light) ? 'OK' : '缺失'}  ${light}`);
console.log('');
