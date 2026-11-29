/**
 * 真机验证：QQ 便携化（下载官方安装包 → 7z 解包 → 便携运行时）。
 *
 *   node scripts/real-qq-portable-check.mjs [--cache <安装包缓存目录>] [--out <便携目录>]
 *
 * 走真实网络（社区镜像里的**官方**安装包）+ 真实 7z 解包，
 * 产物落在 Q 盘（别放 C 盘，QQ 解包后 1GB 出头）。
 * **不会**碰用户现有的 SnowCat 运行时目录。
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

const cacheDir = argVal('--cache', 'Q:\\机器人\\_cache');
const outDir = argVal('--out', 'Q:\\机器人\\_tmp-portable-test');

const qp = require(path.join(project, 'dist', 'main', 'qq-portable.js'));

console.log('=== 1. 7-Zip ===');
const seven = qp.findSevenZip();
if (!seven) {
  console.error(`未找到 7z.exe：${qp.sevenZipHint()}`);
  process.exit(1);
}
console.log(`7-Zip ${seven.version}：${seven.path}`);

console.log('\n=== 2. 官方版本信息 ===');
let official = null;
try {
  official = await qp.fetchQqOfficialInfo();
  console.log(`官方最新 ${official.version}（${official.updateDate}）`);
  console.log(`官方直链（脚本下载会被 403，仅展示）：${official.x64Url}`);
} catch (e) {
  console.log(`取官方信息失败：${e.message}`);
}

console.log('\n=== 3. 社区镜像里的官方安装包 ===');
const assets = await qp.fetchQqMirrorAssets();
if (assets.length === 0) {
  console.error('镜像里没有可用的 Windows x64 安装包');
  process.exit(1);
}
const asset = assets[0];
console.log(`${asset.name} · ${(asset.size / 1048576).toFixed(0)} MB · ${asset.tag}`);

fs.mkdirSync(cacheDir, { recursive: true });
const installer = path.join(cacheDir, asset.name);
if (fs.existsSync(installer) && fs.statSync(installer).size === asset.size) {
  console.log(`缓存已存在，跳过下载：${installer}`);
} else {
  console.log(`下载中 → ${installer}`);
  const t0 = Date.now();
  await download(asset.url, installer);
  console.log(`下载完成（${Math.round((Date.now() - t0) / 1000)}s）`);
}

console.log('\n=== 4. 便携化 ===');
const t1 = Date.now();
const r = await qp.makePortableQQ(installer, outDir, (pct, msg) => {
  if (pct % 10 < 3) console.log(`  ${pct}% ${msg}`);
});
console.log(`\n结果：${r.ok ? '成功' : '失败 —— ' + r.reason}（${Math.round((Date.now() - t1) / 1000)}s）`);
if (!r.ok) process.exit(1);
console.log(`便携目录：${r.dir}`);
console.log(`版本：${r.version}`);
console.log(`文件数：${r.files}`);
console.log(`中间目录（零删除，可自行清理）：${r.staging}`);

console.log('\n=== 5. 校验 ===');
let bad = 0;
const check = (label, cond, extra) => {
  if (!cond) bad++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ` —— ${extra}` : ''}`);
};
const qqExe = path.join(r.dir, 'QQ.exe');
check('QQ.exe 存在', fs.existsSync(qqExe));
check('QQ.exe 不是 0 字节', fs.existsSync(qqExe) && fs.statSync(qqExe).size > 100_000,
  fs.existsSync(qqExe) ? `${fs.statSync(qqExe).size} B` : '缺失');
const meta = path.join(r.dir, 'snowcat-portable.json');
check('snowcat-portable.json 存在', fs.existsSync(meta));
if (fs.existsSync(meta)) {
  const m = JSON.parse(fs.readFileSync(meta, 'utf8'));
  check('元数据里记了 QQ 版本', Boolean(m.qq_version), m.qq_version);
}
const versionsDir = path.join(r.dir, 'versions');
check('versions/ 目录存在', fs.existsSync(versionsDir));
const vnames = fs.existsSync(versionsDir) ? fs.readdirSync(versionsDir).filter((n) => /^\d+\.\d+\.\d+/.test(n)) : [];
check('versions/ 下有版本目录', vnames.length > 0, vnames.join('、'));
if (vnames.length > 0) {
  const pkg = path.join(versionsDir, vnames[0], 'resources', 'app', 'package.json');
  check('versions/<ver>/resources/app/package.json 存在（注入目标就在这）', fs.existsSync(pkg));
  const cfg = path.join(versionsDir, 'config.json');
  check('versions/config.json 存在（兼容矩阵第一顺位读它）', fs.existsSync(cfg));
  if (fs.existsSync(cfg)) {
    const c = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    check('config.json 里 curVersion 与目录一致', c.curVersion === vnames[0], `${c.curVersion} vs ${vnames[0]}`);
  }
}
console.log(bad === 0 ? '\n全部通过 ✔' : `\n${bad} 项失败 ✘`);
process.exitCode = bad === 0 ? 0 : 1;

/** 下载（大文件：断点续传 + 重试）。 */
function download(url, dest, attempt = 1) {
  return new Promise((resolve, reject) => {
    const https = require('node:https');
    let have = 0;
    try { have = fs.existsSync(dest) ? fs.statSync(dest).size : 0; } catch { have = 0; }
    const headers = { 'User-Agent': 'NapCat-Base', Accept: '*/*' };
    if (have > 0) headers.Range = `bytes=${have}-`;
    const req = https.get(url, { headers }, (res) => {
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const append = res.statusCode === 206 && have > 0;
      const total = Number(res.headers['content-length'] ?? 0) + (append ? have : 0);
      const out = fs.createWriteStream(dest, { flags: append ? 'a' : 'w' });
      let got = have;
      let lastPct = 0;
      res.on('data', (c) => {
        got += c.length;
        out.write(c);
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct >= lastPct + 10) { lastPct = pct; console.log(`  ${pct}% ${(got / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} MB`); }
      });
      res.on('end', () => out.end(() => resolve()));
      res.on('error', (e) => { out.destroy(); reject(e); });
    });
    req.on('error', (e) => {
      if (attempt < 6) {
        console.log(`  下载中断（${e.code ?? e.message}），第 ${attempt} 次重试（断点续传）`);
        setTimeout(() => download(url, dest, attempt + 1).then(resolve, reject), 1500 * attempt);
        return;
      }
      reject(e);
    });
    req.setTimeout(120000, () => req.destroy(new Error('下载超时')));
  });
}
