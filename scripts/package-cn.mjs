/** 国内网络环境打包：使用 npmmirror 镜像下载 Electron / electron-builder 二进制，并产出绿色版 zip。 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { createWindowsZip } from './zip-native.mjs';

const isWin = process.platform === 'win32';
const bin = path.resolve('node_modules', '.bin', `electron-builder${isWin ? '.cmd' : ''}`);
if (!fs.existsSync(bin)) {
  console.error('未找到 electron-builder，请先执行 npm install');
  process.exit(1);
}

const env = {
  ...process.env,
  ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/'
};

// 每次使用独立输出目录：避免 Windows 上旧产物被占用导致 EnsureEmptyDir 失败。
const outDir = path.resolve('release', `build-${Date.now()}`);
const result = spawnSync(bin, ['--win', '--dir', `-c.directories.output=${outDir}`], { stdio: 'inherit', shell: isWin, env });
if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);

// --dir 成功后自动压缩为绿色版 zip（不打包 QQ 运行时）。
const unpacked = path.join(outDir, 'win-unpacked');
const zip = path.resolve('release', 'NapCat-Base-win-x64.zip');
if (!fs.existsSync(unpacked)) {
  console.error('未找到打包目录：' + unpacked);
  process.exit(1);
}

fs.mkdirSync(path.dirname(zip), { recursive: true });

try {
  const count = createWindowsZip(unpacked, zip);
  const f = fs.statSync(zip);
  console.log(`green zip: ${zip} (${(f.size / 1024 / 1024).toFixed(1)} MB, ${count} entries, Windows Explorer compatible)`);
} catch (err) {
  console.error('生成绿色版 zip 失败：', err);
  process.exit(1);
}
