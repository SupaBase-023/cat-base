/**
 * P2-3 审计：应用内更新。
 *
 * 口径与既有审计一致：行为级真测。
 *   A 段：版本比较（semver 简写 + 预发布版）
 *   B 段：清单解析（GitHub Release / 自定义清单 / 资产匹配 / sha256 提取）
 *   C 段：URL 信任白名单
 *   D 段：替换与回滚（真落盘：备份 → 暂存 → 交换 → 失败时旧文件完好）
 *   E 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层）
 *
 * 运行：node scripts/audit-p23-app-update.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-3 审计：应用内更新');

const au = require(path.join(ROOT, 'dist', 'main', 'app-update.js'));

/* ------------------------------ A 段：版本比较 ------------------------------ */
console.log('\n[A] 版本比较');
check('A1 1.2.3 > 1.2.2', au.compareVersions('1.2.3', '1.2.2') > 0);
check('A2 1.2.3 == 1.2.3', au.compareVersions('1.2.3', '1.2.3') === 0);
check('A3 1.10.0 > 1.9.0（按数字段比，不是字符串比）',
  au.compareVersions('1.10.0', '1.9.0') > 0,
  `实际 ${au.compareVersions('1.10.0', '1.9.0')}`);
check('A4 v 前缀被忽略', au.compareVersions('v1.2.3', '1.2.3') === 0);
check('A5 正式版 > 同号预发布版',
  au.compareVersions('1.2.3', '1.2.3-beta.1') > 0,
  `实际 ${au.compareVersions('1.2.3', '1.2.3-beta.1')}`);
check('A6 预发布版 < 同号正式版',
  au.compareVersions('1.2.3-beta.1', '1.2.3') < 0);
check('A7 缺位补 0（1.2 == 1.2.0）', au.compareVersions('1.2', '1.2.0') === 0);
check('A8 旧版本被判更旧', au.compareVersions('1.0.0', '1.0.1') < 0);

/* ------------------------------ B 段：清单解析 ------------------------------ */
console.log('\n[B] 清单解析');
{
  check('B1 sha256: 前缀能取出 hash',
    au.extractSha256('sha256:' + 'a'.repeat(64)) === 'a'.repeat(64));
  check('B2 纯 hex 也能取出',
    au.extractSha256('b'.repeat(64)) === 'b'.repeat(64));
  check('B3 非法值返回 undefined', au.extractSha256('nope') === undefined);

  // GitHub Release 形态
  const gh = {
    tag_name: 'v2.0.0',
    body: '更新说明',
    published_at: '2026-11-30T00:00:00Z',
    assets: [
      { name: 'napcat-base-2.0.0-win-x64.asar', browser_download_url: 'https://github.com/o/r/releases/download/v2.0.0/a.asar', size: 1234, digest: 'sha256:' + 'c'.repeat(64) },
      { name: 'napcat-base-2.0.0-linux-x64.asar', browser_download_url: 'https://github.com/o/r/releases/download/v2.0.0/b.asar', size: 1234 }
    ]
  };
  const r1 = au.parseManifest(gh, '1.0.0');
  check('B4 解析出最新版本', r1.ok === true && r1.latest === 'v2.0.0', JSON.stringify(r1));
  check('B5 选中了 win-x64 的资产',
    r1.assetName === 'napcat-base-2.0.0-win-x64.asar',
    String(r1.assetName));
  check('B6 带出下载直链与大小与哈希',
    r1.url?.endsWith('a.asar') && r1.size === 1234 && r1.sha256 === 'c'.repeat(64),
    JSON.stringify({ url: r1.url, size: r1.size, sha256: r1.sha256 }));
  check('B7 带出更新说明', (r1.notes ?? '').includes('更新说明'));

  // 已是最新
  const r2 = au.parseManifest(gh, '2.0.0');
  check('B8 版本相同时返回「无需更新」', r2.ok === true && r2.latest === 'v2.0.0' && !r2.url,
    JSON.stringify(r2));

  // 远端更旧
  const r3 = au.parseManifest({ ...gh, tag_name: 'v0.9.0' }, '1.0.0');
  check('B9 远端更旧时不当作可更新', r3.ok === true && !r3.url, JSON.stringify(r3));

  // 没有匹配资产
  const r4 = au.parseManifest({
    tag_name: 'v2.0.0',
    assets: [{ name: 'napcat-base-2.0.0-linux-x64.asar', browser_download_url: 'https://github.com/o/r/x.asar' }]
  }, '1.0.0');
  check('B10 没有匹配平台的资产时报明确原因',
    r4.ok === false && /安装包/.test(r4.reason ?? ''),
    JSON.stringify(r4));

  // 自定义清单形态（字段别名）
  const r5 = au.parseManifest({
    version: '3.1.0',
    download_url: 'https://example.com/app.asar',
    sha256: 'd'.repeat(64),
    notes: '自定义清单'
  }, '1.0.0');
  check('B11 自定义清单能解析',
    r5.ok === true && r5.latest === '3.1.0' && r5.url === 'https://example.com/app.asar'
    && r5.sha256 === 'd'.repeat(64),
    JSON.stringify(r5));

  // 没有版本号
  const r6 = au.parseManifest({}, '1.0.0');
  check('B12 清单没有版本号时报错（不能显示「已是最新」）',
    r6.ok === false && /版本号/.test(r6.reason ?? ''),
    JSON.stringify(r6));

  // GitHub Release：主地址用 API 资产端点（github.com 在部分网络不可达）
  const gh2 = {
    tag_name: 'v2.0.0',
    assets: [{
      id: 812719816,
      name: 'cat-base-win-x64.asar',
      browser_download_url: 'https://github.com/o/r/releases/download/v2.0.0/cat-base-win-x64.asar',
      size: 1234,
      digest: 'sha256:' + 'e'.repeat(64)
    }]
  };
  const r7 = au.parseManifest(gh2, '1.0.0', 'o/r');
  check('B13 主地址优先用 API 资产端点（github.com 可能不可达）',
    r7.url === 'https://api.github.com/repos/o/r/releases/assets/812719816',
    String(r7.url));
  check('B14 备用地址是 browser_download_url',
    r7.fallbackUrl === 'https://github.com/o/r/releases/download/v2.0.0/cat-base-win-x64.asar',
    String(r7.fallbackUrl));
  check('B15 API 资产端点在信任白名单内',
    au.isTrustedUrl('https://api.github.com/repos/o/r/releases/assets/812719816') === true);
}

/* ------------------------------ C 段：URL 信任 ------------------------------ */
console.log('\n[C] URL 信任白名单');
check('C1 github.com 受信',
  au.isTrustedUrl('https://github.com/o/r/releases/download/v1/a.asar') === true);
check('C2 objects.githubusercontent.com 受信',
  au.isTrustedUrl('https://objects.githubusercontent.com/x') === true);
check('C3 http 不受信', au.isTrustedUrl('http://github.com/x') === false);
check('C4 非白名单 host 不受信',
  au.isTrustedUrl('https://evil.example.com/x') === false);
check('C5 畸形 URL 不受信', au.isTrustedUrl('not a url') === false);
check('C6 file:// 不受信', au.isTrustedUrl('file:///C:/x') === false);

/* ------------------------------ D 段：替换与回滚 ------------------------------ */
console.log('\n[D] 替换与回滚（真落盘）');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p23-swap-'));
  const target = path.join(tmp, 'app.asar');
  fs.writeFileSync(target, 'OLD-V1');
  const newFile = path.join(tmp, 'new.asar');
  fs.writeFileSync(newFile, 'NEW-V2');

  const sha = au.sha256File ? await au.sha256File(newFile) : null;
  check('D1 能算出文件 sha256', typeof sha === 'string' && sha.length === 64, String(sha));

  // 哈希不符 → 拒绝，且不碰目标
  const bad = await au.performSwap(target, newFile, 'f'.repeat(64));
  check('D2 哈希不符时拒绝替换', bad.ok === false && /校验失败/.test(bad.reason ?? ''), JSON.stringify(bad));
  check('D3 拒绝后旧文件完好', fs.readFileSync(target, 'utf8') === 'OLD-V1');

  // 正常替换
  const swap = await au.performSwap(target, newFile, sha);
  check('D4 哈希相符时准备成功', swap.ok === true && !!swap.backup && !!swap.staged, JSON.stringify(swap));
  check('D5 旧文件已备份', fs.readFileSync(swap.backup, 'utf8') === 'OLD-V1');
  check('D6 暂存文件已生成', fs.existsSync(swap.staged) && fs.readFileSync(swap.staged, 'utf8') === 'NEW-V2');
  check('D7 交换前目标仍是旧版', fs.readFileSync(target, 'utf8') === 'OLD-V1');

  const done = au.completeSwap(swap.staged, target);
  check('D8 完成交换', done.ok === true, JSON.stringify(done));
  check('D9 目标已是新版', fs.readFileSync(target, 'utf8') === 'NEW-V2');
  check('D10 暂存文件已消失', !fs.existsSync(swap.staged));
  check('D11 备份仍在（可回滚）', fs.existsSync(swap.backup));

  // 回滚：备份能还原
  fs.copyFileSync(swap.backup, target);
  check('D12 用备份可回滚到旧版', fs.readFileSync(target, 'utf8') === 'OLD-V1');

  // 暂存文件丢失
  const done2 = au.completeSwap(path.join(tmp, 'missing.new'), target);
  check('D13 暂存文件丢失时报错而不是静默', done2.ok === false && /暂存/.test(done2.reason ?? ''),
    JSON.stringify(done2));

  // 目标文件不存在
  const bad2 = await au.performSwap(path.join(tmp, 'nope.asar'), newFile);
  check('D14 目标不存在时报错', bad2.ok === false && /不存在/.test(bad2.reason ?? ''));
}

/* ------------------------------ E 段：契约一致性 ------------------------------ */
console.log('\n[E] 契约一致性');
{
  // 默认更新源：项目自己的 GitHub Releases，装好即用
  check('E0a 有默认更新源（owner/repo）',
    typeof au.DEFAULT_UPDATE_SOURCE?.repo === 'string' && au.DEFAULT_UPDATE_SOURCE.repo.includes('/'),
    JSON.stringify(au.DEFAULT_UPDATE_SOURCE));
  check('E0b 默认更新源带资产名匹配（避免选错平台包）',
    typeof au.DEFAULT_UPDATE_SOURCE?.assetPattern === 'string' && au.DEFAULT_UPDATE_SOURCE.assetPattern.length > 0,
    JSON.stringify(au.DEFAULT_UPDATE_SOURCE?.assetPattern));

  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Settings.tsx'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');

  const methods = ['updateSource', 'updateSetSource', 'updateCheck', 'updateDownload', 'updateInstall',
    'onUpdateProgress', 'updateConsumeNotice', 'updateLastDownload', 'updateRestart', 'onUpdateNotice'];
  for (const m of methods) {
    check(`E1 ShellApi 含 ${m}`, typesSrc.includes(`${m}(`), 'types.ts 缺');
    check(`E2 preload 暴露 ${m}`, preloadSrc.includes(`${m}:`), 'preload 缺');
  }
  for (const ch of ['update:source', 'update:setSource', 'update:check', 'update:download', 'update:install']) {
    check(`E3 ipc 注册 ${ch}`, ipcSrc.includes(`'${ch}'`), `ipc 缺 ${ch}`);
  }
  check('E4 设置页有「应用自身更新」分组', settingsSrc.includes('应用自身更新'), '设置页缺该分组');
  check('E5 设置页有检查按钮', settingsSrc.includes('检查应用更新'), '设置页缺检查按钮');
  check('E6 设置页有下载并安装按钮', settingsSrc.includes('下载并安装'), '设置页缺安装按钮');
  check('E7 退出时执行替换', indexSrc.includes('applyPendingInstall'), 'index.ts 未调用 applyPendingInstall');
  check('E8 启动时消费提示', indexSrc.includes('consumeStartupNotice'), 'index.ts 未消费启动提示');
  check('E9 有 Bot 在跑的闸门存在', ipcSrc.includes('app-update') && fs.readFileSync(path.join(ROOT, 'src', 'main', 'app-update.ts'), 'utf8').includes('botRunningGuard'), '缺运行中闸门');
  check('E10 下载受控目录校验存在',
    fs.readFileSync(path.join(ROOT, 'src', 'main', 'app-update.ts'), 'utf8').includes('不在受控目录内'),
    '缺受控目录校验');
}

/* ------------------------------ 汇总 ------------------------------ */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
