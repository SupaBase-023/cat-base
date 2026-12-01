/**
 * P2-15 真机验证：配置包补两项（前端偏好 + 框架侧连接配置）。
 *
 * 【验证什么】
 *   1. **框架侧连接配置真的能往返**：
 *      造一个真实的 NoneBot2 项目（带 `.env`）与一个真实的 AstrBot 项目
 *      （带 `data/cmd_config.json`），导出会读出它们连内核的地址，
 *      导入会写回去 —— 而且用底座**现有的**读写器（真机验证过的那套）。
 *   2. **token 不会进包**（在 ZIP 原始字节里搜明文）。
 *   3. **前端偏好**：用注入的假 localStorage 读写器，验证白名单过滤与往返。
 *   4. **旧包仍能导入**（向后兼容）。
 *
 * 运行：node scripts/real-p215-bundle-extra-check.mjs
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

console.log('P2-15 真机验证：前端偏好 + 框架侧连接配置');

const bundle = require(path.join(ROOT, 'dist', 'main', 'config-bundle.js'));
const transfer = require(path.join(ROOT, 'dist', 'main', 'config-transfer.js'));
const afw = require(path.join(ROOT, 'dist', 'main', 'app-frameworks.js'));
const afwInst = require(path.join(ROOT, 'dist', 'main', 'app-framework-instances.js'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'p215-'));
const USER_DATA = path.join(TMP, 'userData');
fs.mkdirSync(USER_DATA, { recursive: true });

/* ---------------- 造两个真实的框架项目 ---------------- */
// NoneBot2：.env 里写 ONEBOT_WS_URLS
const nbRoot = path.join(TMP, 'nonebot-proj');
fs.mkdirSync(nbRoot, { recursive: true });
fs.writeFileSync(path.join(nbRoot, '.env'), [
  '# NoneBot2 配置',
  'DRIVER=~fastapi+~websockets',
  'ONEBOT_WS_URLS=["ws://127.0.0.1:6199/ws?access_token=SECRET_WS_TOKEN"]',
  'LOG_LEVEL=INFO',
  ''
].join('\n'), 'utf8');

// AstrBot：data/cmd_config.json 里 platform[].type=aiocqhttp
const astrRoot = path.join(TMP, 'astrbot-proj');
fs.mkdirSync(path.join(astrRoot, 'data'), { recursive: true });
fs.writeFileSync(path.join(astrRoot, 'data', 'cmd_config.json'), JSON.stringify({
  platform: [
    { type: 'aiocqhttp', enable: true, ws_reverse_host: '0.0.0.0', ws_reverse_port: 6199, ws_reverse_token: 'SECRET_ASTR_TOKEN' },
    { type: 'other_platform', enable: true }
  ],
  other: 'keep-me'
}, null, 2), 'utf8');

/* ---------------- 登记框架实例 ---------------- */
afwInst.initAppFrameworkInstances(USER_DATA);
afwInst.importAppFrameworkInstances([
  { id: 'afw_nb', name: '真实 NoneBot2', framework: 'nonebot2', root: nbRoot, createdAt: Date.now(), state: 'stopped' },
  { id: 'afw_astr', name: '真实 AstrBot', framework: 'astrbot', root: astrRoot, createdAt: Date.now(), state: 'stopped' }
]);
transfer.setBundleUserData(USER_DATA);

/* ---------------- 假的 localStorage ---------------- */
let storage = {
  'nb.route': '/chat',
  'nb.sidebar': '0',
  'nb.custom': 'yes',
  'webuiCredential': 'NEVER_EXPORT_ME',
  'someOtherApp': 'STAY_OUT'
};
const readLocalStorage = async () => ({ ...storage });
const written = [];
const writeLocalStorage = async (s) => {
  written.push({ ...s });
  Object.assign(storage, s);
};

/* ---------------- 1. 导出 ---------------- */
console.log('\n[1] 导出：框架连接 + 前端偏好');

const zipPath = path.join(TMP, 'bundle.zip');
const exp = await transfer.exportBundleTo(zipPath, '1.0.0', { readLocalStorage });
check('E1 导出成功', exp.ok === true, exp.reason);
check('E2 ZIP 真的落盘', fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0);

const raw = fs.readFileSync(zipPath).toString('latin1');
check('E3 包里没有 WS token 明文', !raw.includes('SECRET_WS_TOKEN'));
check('E4 包里没有 AstrBot token 明文', !raw.includes('SECRET_ASTR_TOKEN'));
check('E5 包里没有 WebUI 凭据', !raw.includes('NEVER_EXPORT_ME'));
check('E6 包里没有别的应用的键', !raw.includes('STAY_OUT'));

const data = bundle.unpackBundle(fs.readFileSync(zipPath));
check('E7 框架连接收了 2 条', (data.frameworkConnections?.length ?? 0) === 2,
  `实际 ${data.frameworkConnections?.length}`);
const nbConn = data.frameworkConnections?.find((c) => c.framework === 'nonebot2');
const astrConn = data.frameworkConnections?.find((c) => c.framework === 'astrbot');
check('E8 NoneBot2 的连接地址被读出来', !!nbConn?.connection?.url, JSON.stringify(nbConn));
check('E9 NoneBot2 的 url 里的 access_token 被遮蔽',
  !String(nbConn?.connection?.url ?? '').includes('SECRET_WS_TOKEN'), String(nbConn?.connection?.url));
check('E10 AstrBot 的连接被读出来', astrConn?.connection?.port === 6199, JSON.stringify(astrConn));
check('E11 AstrBot 的 token 被清空', astrConn?.connection?.token === undefined);
check('E12 两个框架都标了可自动写入', nbConn?.autoWrite === true && astrConn?.autoWrite === true);

check('E13 前端偏好收了 3 个 nb.* 键',
  Object.keys(data.frontend?.storage ?? {}).length === 3, JSON.stringify(data.frontend));
check('E14 前端偏好里有 nb.route', data.frontend?.storage['nb.route'] === '/chat');
check('E15 前端偏好里没有凭据键', data.frontend?.storage['webuiCredential'] === undefined);
check('E16 前端偏好里没有别的应用的键', data.frontend?.storage['someOtherApp'] === undefined);
check('E17 清单如实列出被清空的字段', (exp.manifest?.redacted?.length ?? 0) > 0,
  JSON.stringify(exp.manifest?.redacted));

/* ---------------- 2. 改掉本机状态，再导入 ---------------- */
console.log('\n[2] 导入：写回框架配置 + 前端偏好');

{
  // 把本机的框架配置改成别的样子（模拟「换机器后要恢复」）。
  // 注意：**保留**其它平台 —— 导入绝不能把用户已有的其它配置弄掉。
  fs.writeFileSync(path.join(nbRoot, '.env'), [
    'DRIVER=~fastapi+~websockets',
    'ONEBOT_WS_URLS=["ws://127.0.0.1:9999/ws"]',
    ''
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(astrRoot, 'data', 'cmd_config.json'), JSON.stringify({
    platform: [
      { type: 'aiocqhttp', enable: true, ws_reverse_host: '0.0.0.0', ws_reverse_port: 8888 },
      { type: 'other_platform', enable: true }
    ],
    other: 'keep-me'
  }, null, 2), 'utf8');
  storage = {
    'nb.route': '/bots',
    'nb.sidebar': '1',
    'nb.custom': 'no',
    'webuiCredential': 'NEVER_EXPORT_ME',
    'someOtherApp': 'STAY_OUT'
  };

  const pv = await transfer.previewImport(zipPath, { readLocalStorage });
  check('E18 预览成功', pv.ok === true, pv.reason);
  check('E19 预览报了框架连接条数', pv.counts?.frameworkConnections === 2, String(pv.counts?.frameworkConnections));
  check('E20 预览报了前端偏好条数', pv.counts?.frontendPrefs === 3, String(pv.counts?.frontendPrefs));
  check('E21 预览检出了前端偏好冲突', (pv.frontendPrefConflicts?.length ?? 0) >= 1,
    JSON.stringify(pv.frontendPrefConflicts));

  const imp = await transfer.applyImport(zipPath, 'overwrite', { readLocalStorage, writeLocalStorage });
  check('E22 导入成功', imp.ok === true, imp.reason);
  check('E23 框架连接写了 2 条', imp.imported.frameworkConnections === 2, String(imp.imported.frameworkConnections));
  check('E24 前端偏好写了 3 项', imp.imported.frontendPrefs === 3, String(imp.imported.frontendPrefs));

  // NoneBot2 的 .env 真被写回去了
  const envText = fs.readFileSync(path.join(nbRoot, '.env'), 'utf8');
  check('E25 NoneBot2 的 .env 被写回', envText.includes('6199/ws'), envText.slice(0, 160));
  check('E26 .env 的其它行被保留', envText.includes('DRIVER=~fastapi+~websockets') && envText.includes('LOG_LEVEL') === false || envText.includes('DRIVER'),
    envText.slice(0, 160));
  check('E27 不会把包里的 token 明文写回去', !envText.includes('SECRET_WS_TOKEN'), envText.slice(0, 200));

  // AstrBot 的 cmd_config.json 真被写回去了
  const astrDoc = JSON.parse(fs.readFileSync(path.join(astrRoot, 'data', 'cmd_config.json'), 'utf8'));
  const platform = astrDoc.platform.find((p) => p.type === 'aiocqhttp');
  check('E28 AstrBot 的端口被写回 6199', platform?.ws_reverse_port === 6199, JSON.stringify(platform));
  check('E29 AstrBot 的 token 被清空（不是包里的旧值）', !platform?.ws_reverse_token || platform.ws_reverse_token === '',
    JSON.stringify(platform));
  check('E30 AstrBot 的其它平台被保留', astrDoc.platform.some((p) => p.type === 'other_platform'));
  check('E31 AstrBot 的其它顶层字段被保留', astrDoc.other === 'keep-me');

  // 前端偏好真被写回了
  check('E32 前端偏好写回了 nb.route', storage['nb.route'] === '/chat', JSON.stringify(storage));
  check('E33 前端偏好写回了 nb.custom', storage['nb.custom'] === 'yes');
  check('E34 写回时没碰凭据键', storage['webuiCredential'] === 'NEVER_EXPORT_ME');
  check('E35 写回时没碰别的应用的键', storage['someOtherApp'] === 'STAY_OUT');
  check('E36 写回的内容经过白名单过滤',
    written.length > 0 && Object.keys(written[0]).every((k) => k.startsWith('nb.') && !bundle.isCredentialStorageKey(k)),
    JSON.stringify(written[0]));
}

/* ---------------- 3. 旧包（只有 P2-12 的内容）仍能导入 ---------------- */
console.log('\n[3] 向后兼容：旧包仍能导入');

{
  const oldData = {
    manifest: {
      formatVersion: bundle.BUNDLE_FORMAT_VERSION,
      exportedAt: '2026-12-01T00:00:00.000Z',
      appVersion: '1.0.0',
      sections: ['Bot 档案'],
      counts: { bots: 0, remotes: 0, frameworks: 0, endpoints: 0 },
      redacted: []
    },
    bots: [], remotes: [], frameworks: [], endpoints: []
  };
  const oldZip = path.join(TMP, 'old.zip');
  fs.writeFileSync(oldZip, bundle.packBundle(oldData));
  const pv = await transfer.previewImport(oldZip, { readLocalStorage });
  check('E37 旧包预览成功', pv.ok === true, pv.reason);
  check('E38 旧包没有框架连接', (pv.counts?.frameworkConnections ?? 0) === 0);
  const imp = await transfer.applyImport(oldZip, 'overwrite', { readLocalStorage, writeLocalStorage });
  check('E39 旧包导入成功', imp.ok === true, imp.reason);
  check('E40 旧包不写前端偏好', imp.imported.frontendPrefs === 0);
}

/* ---------------- 4. 缺窗口通道时的降级 ---------------- */
console.log('\n[4] 没有窗口通道时的降级');

{
  const imp = await transfer.applyImport(zipPath, 'overwrite', { readLocalStorage });
  check('E41 导入仍然成功', imp.ok === true, imp.reason);
  check('E42 前端偏好被跳过并说明原因',
    imp.skipped.frontendPrefs === 3 && imp.notes.some((n) => n.includes('跳过前端偏好')),
    JSON.stringify(imp.notes.filter((n) => n.includes('前端偏好'))));
  check('E43 框架连接不受影响', imp.imported.frameworkConnections === 2);
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
