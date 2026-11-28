/**
 * 真机验证：SnowCat 源码包源（真实 GitHub zipball → 临时运行时目录）。
 *
 *   node scripts/real-snowcat-source-check.mjs [--url <zipball>] [--keep]
 *
 * 走的是**真实网络 + 真实组件管理器安装流程**（componentInstall + kind:'url'），
 * 但装到临时目录，不碰用户实机的运行时，也不写实机的组件记录。
 *
 * 验证完会打印：铺了哪些文件、多大、和上游仓库里的对不对得上。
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
const keep = args.includes('--keep');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-real-snowcat-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');
fs.mkdirSync(runtimeRoot, { recursive: true });

const src = require(path.join(project, 'dist', 'main', 'snowcat-source.js'));
const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));

const mode = argVal('--mode', 'auto');
const repoSource = await src.snowcatRepoSource();
const zipSource = await src.snowcatGithubSource();
const source = mode === 'zipball' ? zipSource : (mode === 'repo-files' ? repoSource : (repoSource.available ? repoSource : zipSource));
console.log(`（探测）按文件取：${repoSource.available ? '可用' : '不可用 —— ' + (repoSource.reason ?? '')}`);
console.log(`（探测）整包 zipball：${zipSource.available ? '可用' : '不可用 —— ' + (zipSource.reason ?? '')}`);
console.log(`本次使用：${source.label}`);
console.log(`来源：${source.label}`);
console.log(`说明：${source.detail}`);
console.log(`许可：${source.reason}`);
if (!source.available) {
  console.error(`\n源码包源不可用：${source.reason}`);
  process.exit(1);
}
const url = argVal('--url', source.sourceUrl ?? '');
console.log(`地址：${url}\n`);

cm.initComponents(userDir);
const started = Date.now();
const r = await cm.installComponent({
  componentId: 'snowcat',
  source: source.repo
    ? { kind: 'repo-files', owner: source.repo.owner, repo: source.repo.repo, branch: source.repo.branch }
    : { kind: 'url', url },
  runtimeRoot
}, (pct, msg) => {
  if (pct >= 60) process.stdout.write(`  …${pct}% ${msg}\n`);
});
console.log(`\n安装：${r.ok ? '成功' : `失败 —— ${r.reason}`}（耗时 ${Math.round((Date.now() - started) / 1000)}s）`);
if (!r.ok) process.exit(1);

const expect = [
  ['winmm.dll', 171008],
  ['snowcat-boot.js', 1465],
  ['napcat.mjs', 3254827]
];
let bad = 0;
for (const [rel, size] of expect) {
  const p = path.join(runtimeRoot, rel);
  const ok = fs.existsSync(p) && fs.statSync(p).size === size;
  if (!ok) bad++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${rel.padEnd(20)} ${fs.existsSync(p) ? fs.statSync(p).size : '(缺失)'} B（上游 ${size} B）`);
}
const staticIndex = path.join(runtimeRoot, 'static', 'index.html');
const staticOk = fs.existsSync(staticIndex);
if (!staticOk) bad++;
console.log(`  ${staticOk ? 'PASS' : 'FAIL'}  static/index.html`);
const assetsDir = path.join(runtimeRoot, 'static', 'assets');
const assets = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir).length : 0;
console.log(`  ${assets > 50 ? 'PASS' : 'FAIL'}  static/assets/ 共 ${assets} 个文件`);
if (assets <= 50) bad++;
const license = path.join(runtimeRoot, 'LICENSE-SnowCat.txt');
const licOk = fs.existsSync(license);
if (!licOk) bad++;
console.log(`  ${licOk ? 'PASS' : 'FAIL'}  LICENSE-SnowCat.txt（再分发必须附完整许可文本）`);
const noSrc = !fs.existsSync(path.join(runtimeRoot, 'release-tools'))
  && !fs.existsSync(path.join(runtimeRoot, 'packages'));
if (!noSrc) bad++;
console.log(`  ${noSrc ? 'PASS' : 'FAIL'}  没把 release-tools/ 与 packages/ 铺进运行时`);

console.log(`\n备份目录：${r.backupDir ?? '(无，本次是全新目录)'}`);
console.log(`临时目录：${tmp}`);
if (!keep) console.log('（临时目录留在系统临时区，可自行清理）');
console.log(bad === 0 ? '\n全部通过 ✔' : `\n${bad} 项失败 ✘`);
process.exitCode = bad === 0 ? 0 : 1;
