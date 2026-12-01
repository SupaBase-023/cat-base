/**
 * P2-12 真机验证：配置包导出 / 导入的端到端链路。
 *
 * 【验证什么】
 *   1. **包是标准 ZIP**：用**真实的 7-Zip**（系统里独立安装的第三方实现）解压，
 *      确认别的解压器也能读 —— 自己写的 ZIP 字节符合规范，光自己读得回来不算数。
 *   2. **完整往返**：导出 → 拆开 → 导入到一台「干净的本机」→ 记录真的写进去了。
 *   3. **冲突真的被检出**，且策略真的生效。
 *   4. **机密真的没进包**（在 ZIP 的原始字节里搜 token 明文）。
 *   5. **接入点真的写进了内核配置**，且内核自己的字段没丢。
 *
 * 【不在真机范围】
 *   这里用的是临时 userData（模拟一台干净机器），**不会碰你实际的配置**。
 *
 * 运行：node scripts/real-p212-config-bundle-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

console.log('P2-12 真机验证：配置包导出 / 导入');

const bundle = require(path.join(ROOT, 'dist', 'main', 'config-bundle.js'));
const zipmod = require(path.join(ROOT, 'dist', 'main', 'zip.js'));
const botsMod = require(path.join(ROOT, 'dist', 'main', 'bots.js'));
const v3Mod = require(path.join(ROOT, 'dist', 'main', 'v3.js'));
const afwMod = require(path.join(ROOT, 'dist', 'main', 'app-framework-instances.js'));
const transfer = require(path.join(ROOT, 'dist', 'main', 'config-transfer.js'));

/* ------------------------ 准备一台「干净的本机」 ------------------------ */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'p212-real-'));
const userData = path.join(TMP, 'userData');
fs.mkdirSync(userData, { recursive: true });

// 一只 Bot + 一个运行时目录（运行时目录里有内核真正读的那份配置）
const runtimeRoot = path.join(TMP, 'runtime');
fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
const kernelCfg = path.join(runtimeRoot, 'config', 'onebot11_2129440169.json');
fs.writeFileSync(kernelCfg, JSON.stringify({
  network: {
    httpServers: [{ name: 'http-1', enable: true, port: 3000, token: 'KERNEL_TOKEN_SHOULD_STAY' }],
    httpSseServers: [{ name: 'sse-1', enable: true, port: 3002, token: 'SSE_TOKEN_SHOULD_STAY' }],
    vendorOnlyKey: { keep: 'me' }
  },
  kernelOwnField: 'must-survive'
}, null, 2), 'utf8');

botsMod.initBots(userData);
v3Mod.startV3(userData);
afwMod.initAppFrameworkInstances(userData);
transfer.setBundleUserData(userData);

/* ---------------------- 1. 导出（真实写盘） ---------------------- */
console.log('\n[1] 导出');

const botRec = {
  id: 'bot_real_1',
  name: '真实机器人',
  uin: '2129440169',
  backend: 'snowcat',
  runtimeRoot,
  port: 6099,
  token: 'BOT_TOKEN_SECRET',
  autoStart: false,
  connect: { websocketClients: [{ name: 'ws-1', url: 'ws://127.0.0.1:6199/ws', token: 'WS_TOKEN_SECRET' }], websocketServers: [] },
  advanced: { logLevel: 'info' },
  createdAt: Date.now()
};
botsMod.importBots([botRec]);
v3Mod.importRemotes([{
  id: 'r_real_1', name: '真实远端', host: '10.0.0.9', port: 22, username: 'root',
  authMethod: 'key', privateKeyPath: 'C:\\keys\\id_ed25519', knownFingerprint: 'SHA256:abc', createdAt: Date.now()
}]);
afwMod.importAppFrameworkInstances([{
  id: 'afw_real_1', name: '真实框架', framework: 'nonebot2', root: path.join(TMP, 'nonebot'),
  createdAt: Date.now(), state: 'stopped'
}]);

// 内核配置里的接入点要先写进内核配置，导出才读得到
const epWrite = bundle.applyEndpointsToBot(
  { id: 'bot_real_1', uin: '2129440169', runtimeRoot },
  {
    botId: 'bot_real_1', botName: '真实机器人', uin: '2129440169',
    network: {
      httpServers: [{ name: 'http-1', enable: true, port: 3000, token: 'KERNEL_TOKEN_SHOULD_STAY' }],
      httpSseServers: [{ name: 'sse-1', enable: true, port: 3002, token: 'SSE_TOKEN_SHOULD_STAY' }]
    }
  }
);
check('E1 先把接入点写进内核配置', epWrite.ok === true, epWrite.reason);

const zipPath = path.join(TMP, 'export.zip');
const exp = transfer.exportBundleTo(zipPath, '1.0.2');
check('E2 导出成功', exp.ok === true, exp.reason);
check('E3 ZIP 文件真的落盘', fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0);
check('E4 清单记录了条数', exp.manifest?.counts?.bots === 1 && exp.manifest?.counts?.remotes === 1);

/* ---------------- 2. 用真实 7-Zip 验证包是标准 ZIP ---------------- */
console.log('\n[2] 用真实 7-Zip 验证包是标准 ZIP');

const sevenZipCandidates = [
  'C:\\Program Files\\7-Zip\\7z.exe',
  'C:\\Program Files (x86)\\7-Zip\\7z.exe',
  path.join(process.env.LOCALAPPDATA ?? '', 'Programs', '7-Zip', '7z.exe')
];
const sevenZip = sevenZipCandidates.find((p) => p && fs.existsSync(p));
check('E5 找到独立的 7-Zip 实现', !!sevenZip, sevenZipCandidates.join(' / '));

if (sevenZip) {
  const outDir = path.join(TMP, 'unzipped');
  fs.mkdirSync(outDir, { recursive: true });
  let listing = '';
  let listOk = false;
  try {
    listing = execFileSync(sevenZip, ['l', '-slt', zipPath], { encoding: 'utf8' });
    listOk = true;
  } catch (err) {
    listing = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }
  check('E6 7-Zip 能列出包内容（包格式合法）', listOk && /manifest\.json/.test(listing), listing.slice(0, 200));

  let extractOk = false;
  try {
    execFileSync(sevenZip, ['x', '-y', `-o${outDir}`, zipPath], { encoding: 'utf8' });
    extractOk = true;
  } catch { /* 下面断言 */ }
  check('E7 7-Zip 能完整解出', extractOk);
  check('E8 解出 manifest.json', fs.existsSync(path.join(outDir, 'manifest.json')));
  check('E9 解出 bots.json', fs.existsSync(path.join(outDir, 'bots.json')));
  check('E10 解出 endpoints.json', fs.existsSync(path.join(outDir, 'endpoints.json')));

  // 7-Zip 的 CRC 校验（-t 会逐条目验 CRC）
  let testOk = false;
  try {
    const t = execFileSync(sevenZip, ['t', zipPath], { encoding: 'utf8' });
    testOk = /Everything is Ok|一切都正常|Everything is OK/i.test(t) || /Errors: 0/.test(t);
  } catch { /* 下面断言 */ }
  check('E11 7-Zip 的 CRC 校验全过（每个条目都没损坏）', testOk);

  // 解出来的 manifest 能被自己的解析器读懂
  const manifestRaw = fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8');
  check('E12 解出的 manifest 是合法 JSON', (() => {
    try { JSON.parse(manifestRaw); return true; } catch { return false; }
  })());
  check('E13 解出的 manifest 版本正确',
    JSON.parse(manifestRaw).formatVersion === bundle.BUNDLE_FORMAT_VERSION);
}

/* -------------------- 3. 机密真的没进包（原始字节） -------------------- */
console.log('\n[3] 机密没进包');

const rawBytes = fs.readFileSync(zipPath);
const rawText = rawBytes.toString('latin1');
check('E14 包里没有 Bot token 明文', !rawText.includes('BOT_TOKEN_SECRET'));
check('E15 包里没有 WS token 明文', !rawText.includes('WS_TOKEN_SECRET'));
check('E16 包里没有内核 token 明文', !rawText.includes('KERNEL_TOKEN_SHOULD_STAY'));
check('E17 包里没有 SSE token 明文', !rawText.includes('SSE_TOKEN_SHOULD_STAY'));
check('E18 清单里如实列出了被清空的字段', (exp.manifest?.redacted?.length ?? 0) > 0);

/* ---------------------- 4. 预览（只读，不写） ---------------------- */
console.log('\n[4] 预览：只读 + 冲突检出');

const before = fs.readFileSync(path.join(userData, 'bots.json'), 'utf8');
const pv = transfer.previewImport(zipPath);
check('E19 预览成功', pv.ok === true, pv.reason);
check('E20 预览检出同 ID 冲突', pv.conflicts.some((c) => c.kind === 'same-id' && c.section === 'bots'));
check('E21 预览检出同一台远端冲突', pv.conflicts.some((c) => c.kind === 'same-endpoint' && c.section === 'remotes'));
check('E22 预览检出同目录框架冲突', pv.conflicts.some((c) => c.kind === 'same-root' && c.section === 'frameworks'));
check('E23 预览没有改动本机 bots.json', fs.readFileSync(path.join(userData, 'bots.json'), 'utf8') === before);
check('E24 预览没有新建任何备份目录', !fs.existsSync(path.join(TMP, 'config-backup')));

/* ------------------ 5. 导入到一台「干净的本机」 ------------------ */
console.log('\n[5] 导入到干净的本机');

const cleanData = path.join(TMP, 'clean-userData');
fs.mkdirSync(cleanData, { recursive: true });
const cleanRuntime = path.join(TMP, 'runtime2');
fs.mkdirSync(path.join(cleanRuntime, 'config'), { recursive: true });
fs.writeFileSync(
  path.join(cleanRuntime, 'config', 'onebot11_2129440169.json'),
  JSON.stringify({ network: { httpServers: [] }, kernelOwnField: 'must-survive' }, null, 2),
  'utf8'
);

botsMod.initBots(cleanData);
v3Mod.startV3(cleanData);
afwMod.initAppFrameworkInstances(cleanData);
transfer.setBundleUserData(cleanData);

const imp = transfer.applyImport(zipPath, 'skip');
check('E25 导入执行成功', imp.ok === true, imp.reason);
check('E26 Bot 档案写进去了', imp.imported.bots === 1, `实际 ${imp.imported.bots}`);
check('E27 远端档案写进去了', imp.imported.remotes === 1, `实际 ${imp.imported.remotes}`);
check('E28 框架实例写进去了', imp.imported.frameworks === 1, `实际 ${imp.imported.frameworks}`);
check('E29 接入点写进去了', imp.imported.endpoints === 1, `实际 ${imp.imported.endpoints}`);
check('E30 有备份目录', fs.existsSync(path.join(TMP, 'config-backup')));

const cleanBots = JSON.parse(fs.readFileSync(path.join(cleanData, 'bots.json'), 'utf8'));
check('E31 导进来的 Bot 保留原 id', cleanBots.bots.some((b) => b.id === 'bot_real_1'));
check('E32 导进来的 Bot 有 QQ 号', cleanBots.bots.some((b) => b.uin === '2129440169'));
check('E33 导进来的 Bot 有运行时目录', cleanBots.bots.some((b) => b.runtimeRoot === runtimeRoot));
check('E34 token 是新生成的占位（不是包里的旧值）',
  cleanBots.bots.some((b) => b.id === 'bot_real_1' && b.token && b.token !== 'BOT_TOKEN_SECRET'));

const cleanFw = JSON.parse(fs.readFileSync(path.join(cleanData, 'app-frameworks.json'), 'utf8'));
check('E35 框架实例写进去了且目录信息保留',
  cleanFw.items.some((i) => i.id === 'afw_real_1' && i.root.includes('nonebot')));
check('E36 框架实例的 pid 被清掉（别的机器的 pid 无意义）',
  cleanFw.items.every((i) => i.pid === undefined));

/* ------------------ 6. 接入点真的写进了内核配置 ------------------ */
console.log('\n[6] 接入点写进内核配置');

/**
 * 接入点写的是**包里的运行时目录**（原机器的绝对路径）——
 * 这正是要验证的语义：换机器时那个目录可能不存在，那时必须跳过并说明。
 */
const kernelAfter = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'config', 'onebot11_2129440169.json'), 'utf8'));
check('E37 接入点条目写进去了',
  kernelAfter.network.httpServers?.some((s) => s.name === 'http-1'),
  JSON.stringify(kernelAfter.network));
check('E38 SSE 接入点写进去了', kernelAfter.network.httpSseServers?.some((s) => s.name === 'sse-1'));
check('E39 内核自己的顶层字段没丢', kernelAfter.kernelOwnField === 'must-survive');
check('E40 写入前有 .bak 备份',
  fs.readdirSync(path.join(runtimeRoot, 'config')).some((f) => f.includes('.bak.')));
check('E41 内核自己的 vendorOnlyKey 没丢', kernelAfter.network.vendorOnlyKey?.keep === 'me');

/* --------------- 6b. 运行时目录不在本机 → 接入点必须跳过 --------------- */
console.log('\n[6b] 运行时目录不在本机 → 接入点跳过并说明');

const orphanData = path.join(TMP, 'orphan-userData');
fs.mkdirSync(orphanData, { recursive: true });
const orphanRuntime = path.join(TMP, 'runtime-does-not-exist');
botsMod.initBots(orphanData);
v3Mod.startV3(orphanData);
afwMod.initAppFrameworkInstances(orphanData);
transfer.setBundleUserData(orphanData);

// 造一个「运行时目录不存在」的包
const orphanBundle = bundle.unpackBundle(fs.readFileSync(zipPath));
orphanBundle.bots = orphanBundle.bots.map((b) => ({ ...b, id: 'bot_orphan', runtimeRoot: orphanRuntime }));
orphanBundle.endpoints = orphanBundle.endpoints.map((e) => ({ ...e, botId: 'bot_orphan' }));
const orphanZip = path.join(TMP, 'orphan.zip');
fs.writeFileSync(orphanZip, bundle.packBundle(orphanBundle));

const impOrphan = transfer.applyImport(orphanZip, 'skip');
check('E54 目录不存在时 Bot 档案仍被导入（QQ 号等信息有价值）', impOrphan.imported.bots === 1);
check('E55 但接入点被跳过', impOrphan.imported.endpoints === 0, `实际 ${impOrphan.imported.endpoints}`);
check('E56 并明确说明了要重选目录',
  impOrphan.notes.some((n) => n.includes('运行时目录') && n.includes('机器人')),
  JSON.stringify(impOrphan.notes));
check('E57 不存在的目录下没有留垃圾文件', !fs.existsSync(orphanRuntime));

/* ------------------ 7. 导入到「已有同一条」时按策略跳过 ------------------ */
console.log('\n[7] 同一条再导一次：skip 策略不重复写');

const botsBefore = fs.readFileSync(path.join(cleanData, 'bots.json'), 'utf8');
const imp2 = transfer.applyImport(zipPath, 'skip');
check('E47 再次导入时 Bot 被跳过', imp2.imported.bots === 0, `实际 ${imp2.imported.bots}`);
check('E48 有跳过说明', imp2.notes.some((n) => n.includes('跳过')));
check('E49 bots.json 没被重复追加', fs.readFileSync(path.join(cleanData, 'bots.json'), 'utf8') === botsBefore);
const cleanBots2 = JSON.parse(fs.readFileSync(path.join(cleanData, 'bots.json'), 'utf8'));
check('E50 Bot 条数没有翻倍', cleanBots2.bots.filter((b) => b.id === 'bot_real_1').length === 1);

/* ---------------------- 8. 坏包不能把配置搞乱 ---------------------- */
console.log('\n[8] 坏包 / 异版本包被安全拒绝');

const beforeBad = fs.readFileSync(path.join(cleanData, 'bots.json'), 'utf8');
const junk = path.join(TMP, 'junk.zip');
fs.writeFileSync(junk, 'this is definitely not a zip file');
const pvJunk = transfer.previewImport(junk);
check('E51 坏包预览直接报错', pvJunk.ok === false && !!pvJunk.reason, JSON.stringify(pvJunk));
check('E52 坏包没有改动本机配置', fs.readFileSync(path.join(cleanData, 'bots.json'), 'utf8') === beforeBad);

const wrongVer = path.join(TMP, 'wrongver.zip');
const wrongData = bundle.unpackBundle(fs.readFileSync(zipPath));
wrongData.manifest.formatVersion = 999;
fs.writeFileSync(wrongVer, bundle.packBundle(wrongData));
const pvWrong = transfer.previewImport(wrongVer);
check('E53 版本不符的包被明确拒绝', pvWrong.ok === false && /版本不兼容/.test(pvWrong.reason ?? ''), pvWrong.reason);

/* ------------------------------ 汇总 ------------------------------ */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
