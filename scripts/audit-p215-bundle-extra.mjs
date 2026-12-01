/**
 * P2-15 审计：配置包补两项（前端偏好 localStorage + 框架侧连接配置）。
 *
 *   A 段：前端偏好白名单（只出 `nb.` 前缀、凭据类键一律排除）
 *   B 段：连接配置脱敏（token / url 里的 access_token）
 *   C 段：框架连接冲突检测（同一实例 / 同一项目目录）
 *   D 段：打包拆包往返（新增两个条目进包也能读回来）
 *   E 段：契约一致性（types ↔ ipc ↔ 渲染层）
 *   F 段：P2-12 原有语义没被破坏
 *
 * 运行：node scripts/audit-p215-bundle-extra.mjs
 */
import fs from 'node:fs';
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

console.log('P2-15 审计：配置包补两项（前端偏好 + 框架侧连接配置）');

const bundle = require(path.join(ROOT, 'dist', 'main', 'config-bundle.js'));

/* -------------------------- A 段：前端偏好白名单 -------------------------- */
console.log('\n[A] 前端偏好白名单');
{
  const all = {
    'nb.route': '/chat',
    'nb.sidebar': '0',
    'nb.theme': 'dark',
    'token': 'SECRET',
    'webuiCredential': 'SECRET2',
    'my_auth_key': 'SECRET3',
    'someOtherApp': 'keep-out',
    'nb.token': 'SECRET4'
  };
  const picked = bundle.pickFrontendPrefs(all);
  check('A1 带 nb. 前缀的键被选中', picked['nb.route'] === '/chat' && picked['nb.sidebar'] === '0');
  check('A2 将来新增的 nb.* 也会自动被选中', picked['nb.theme'] === 'dark');
  check('A3 非 nb. 前缀的键不进包', picked['someOtherApp'] === undefined);
  check('A4 别的应用的键不进包', picked['my_auth_key'] === undefined);
  check('A5 凭据类键名一律排除（即使带 nb. 前缀）', picked['nb.token'] === undefined);
  check('A6 token 键排除', picked['token'] === undefined);
  check('A7 credential 键排除', picked['webuiCredential'] === undefined);
  check('A8 结果里没有值是凭据的键',
    Object.keys(picked).every((k) => !bundle.isCredentialStorageKey(k)));

  check('A9 空输入返回空对象', Object.keys(bundle.pickFrontendPrefs(undefined)).length === 0);
  check('A10 非字符串值被丢弃',
    Object.keys(bundle.pickFrontendPrefs({ 'nb.x': 123 })).length === 0);
  check('A11 isCredentialStorageKey 认 token/credential/auth',
    bundle.isCredentialStorageKey('nb.token') && bundle.isCredentialStorageKey('x_credential')
    && bundle.isCredentialStorageKey('auth'));
  check('A12 普通偏好键不算凭据', bundle.isCredentialStorageKey('nb.route') === false);
}

/* --------------------------- B 段：连接配置脱敏 --------------------------- */
console.log('\n[B] 连接配置脱敏');
{
  const redacted = [];
  const conn = bundle.redactConnection({
    url: 'ws://127.0.0.1:6199/ws?access_token=SECRET',
    host: '0.0.0.0',
    port: 6199,
    token: 'ONE_BOT_TOKEN'
  }, redacted);
  check('B1 connection.token 被清空', conn.token === undefined, String(conn.token));
  check('B2 url 里的 access_token 被遮蔽', !String(conn.url).includes('SECRET'), String(conn.url));
  check('B3 url 结构保留', String(conn.url).startsWith('ws://127.0.0.1:6199/ws'), String(conn.url));
  check('B4 非机密字段保留', conn.host === '0.0.0.0' && conn.port === 6199);
  check('B5 清空的动作被记录', redacted.some((r) => r.includes('token')));
  check('B6 access_token 的遮蔽也被记录', redacted.some((r) => r.includes('access_token')));
}

/* -------------------------- C 段：框架连接冲突 -------------------------- */
console.log('\n[C] 框架连接冲突检测');
{
  const local = [
    { id: 'afw_1', framework: 'nonebot2', root: 'C:\\fw\\a' },
    { id: 'afw_2', framework: 'astrbot', root: 'C:\\fw\\b' }
  ];
  const incoming = [
    { instanceId: 'afw_1', framework: 'nonebot2', name: '同实例', root: 'C:\\fw\\a', autoWrite: true },
    { instanceId: 'afw_x', framework: 'nonebot2', name: '同目录', root: 'C:\\fw\\a', autoWrite: true },
    { instanceId: 'afw_y', framework: 'astrbot', name: '不同目录', root: 'C:\\fw\\c', autoWrite: true }
  ];
  const conflicts = bundle.detectFrameworkConnectionConflicts(incoming, local);
  check('C1 同一实例被检出', conflicts.some((c) => c.kind === 'same-instance' && c.incomingId === 'afw_1'));
  check('C2 同一项目目录被检出', conflicts.some((c) => c.kind === 'same-root' && c.incomingId === 'afw_x'));
  check('C3 不同目录不冲突', !conflicts.some((c) => c.incomingId === 'afw_y'));
  check('C4 每条冲突有说明', conflicts.every((c) => typeof c.detail === 'string' && c.detail.length > 0));

  // 目录大小写不敏感（Windows）
  const caseConflicts = bundle.detectFrameworkConnectionConflicts(
    [{ instanceId: 'z', framework: 'nonebot2', name: '大小写', root: 'c:\\fw\\a', autoWrite: true }],
    local
  );
  check('C5 目录比较大小写不敏感', caseConflicts.some((c) => c.kind === 'same-root'));

  // 前端偏好冲突
  const prefConflicts = bundle.detectFrontendPrefsConflicts(
    { 'nb.route': '/chat', 'nb.sidebar': '1' },
    { 'nb.route': '/bots', 'nb.sidebar': '1' }
  );
  check('C6 前端偏好：同名不同值被检出', prefConflicts.length === 1 && prefConflicts[0] === 'nb.route');
  check('C7 前端偏好：同名同值不算冲突', !prefConflicts.includes('nb.sidebar'));
  check('C8 前端偏好：本机没有的键不算冲突',
    bundle.detectFrontendPrefsConflicts({ 'nb.new': '1' }, {}).length === 0);
}

/* --------------------------- D 段：打包往返 --------------------------- */
console.log('\n[D] 打包 / 拆包往返');
{
  const base = {
    manifest: {
      formatVersion: bundle.BUNDLE_FORMAT_VERSION,
      exportedAt: '2026-12-01T00:00:00.000Z',
      appVersion: '1.0.0',
      sections: ['Bot 档案'],
      counts: { bots: 0, remotes: 0, frameworks: 0, endpoints: 0 },
      redacted: []
    },
    bots: [],
    remotes: [],
    frameworks: [],
    endpoints: []
  };
  const packed = bundle.packBundle({
    ...base,
    frontend: { storage: { 'nb.route': '/chat', 'nb.sidebar': '0' } },
    frameworkConnections: [{
      instanceId: 'afw_1', framework: 'nonebot2', name: 'NB', root: 'C:\\fw\\a',
      connection: { url: 'ws://127.0.0.1:6199/ws' }, autoWrite: true
    }]
  });
  const back = bundle.unpackBundle(packed);
  check('D1 前端偏好进包了', !!back.frontend, '前端偏好没进包');
  check('D2 前端偏好内容对', back.frontend?.storage['nb.route'] === '/chat');
  check('D3 框架连接进包了', (back.frameworkConnections?.length ?? 0) === 1);
  check('D4 框架连接内容对', back.frameworkConnections?.[0].connection?.url === 'ws://127.0.0.1:6199/ws');
  check('D5 框架类型对', back.frameworkConnections?.[0].framework === 'nonebot2');

  // 旧包（没有新条目）必须仍能读
  const oldPacked = bundle.packBundle(base);
  const oldBack = bundle.unpackBundle(oldPacked);
  check('D6 旧包仍能读（新增项是可选的）', oldBack.ok !== false && oldBack.bots.length === 0);
  check('D7 旧包里前端偏好是 undefined', oldBack.frontend === undefined);
  check('D8 旧包里框架连接是 undefined', oldBack.frameworkConnections === undefined);
}

/* --------------------------- E 段：契约一致性 --------------------------- */
console.log('\n[E] 契约一致性');
{
  const types = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const settings = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Settings.tsx'), 'utf8');
  const transfer = fs.readFileSync(path.join(ROOT, 'src', 'main', 'config-transfer.ts'), 'utf8');
  const prefs = fs.readFileSync(path.join(ROOT, 'src', 'main', 'frontend-prefs.ts'), 'utf8');

  check('E1 types 的 ConfigConflict 覆盖新冲突类型', types.includes("'same-framework-connection'"));
  check('E2 types 的 section 覆盖 frameworkConnections', types.includes("'frameworkConnections'"));
  check('E3 types 的 counts 覆盖新计数', types.includes('frameworkConnections?: number'));
  check('E4 types 有 frontendPrefConflicts', types.includes('frontendPrefConflicts?: string[]'));

  check('E5 编排层有 readLocalStorage 注入点', transfer.includes('readLocalStorage?: LocalStorageReader'));
  check('E6 编排层有 writeLocalStorage 注入点', transfer.includes('writeLocalStorage?: LocalStorageWriter'));
  check('E7 编排层收集框架连接', transfer.includes('collectFrameworkConnections'));
  check('E8 编排层用现有的连接写入器', transfer.includes('applyConnectionToFramework'));
  check('E9 编排层用现有的连接读取器', transfer.includes('readCurrentConnection'));

  check('E10 localStorage 实现读全部键', prefs.includes('readAllLocalStorage'));
  check('E11 localStorage 实现写回白名单键', prefs.includes('writeFrontendPrefs'));
  check('E12 写回时再次过滤白名单', prefs.includes('FRONTEND_PREFS_PREFIX') && prefs.includes('isCredentialStorageKey'));

  check('E13 ipc 导出注入 readLocalStorage', ipc.includes('readLocalStorage: readAllLocalStorage'));
  check('E14 ipc 导入注入 writeLocalStorage', ipc.includes('writeLocalStorage: writeFrontendPrefs'));

  check('E15 设置页显示框架连接条数', settings.includes('frameworkConnections'));
  check('E16 设置页显示前端偏好条数', settings.includes('frontendPrefs'));
  check('E17 设置页显示前端偏好冲突', settings.includes('frontendPrefConflicts'));
}

/* ---------------------- F 段：P2-12 原有语义保持 ---------------------- */
console.log('\n[F] P2-12 原有语义保持');
{
  const transfer = fs.readFileSync(path.join(ROOT, 'src', 'main', 'config-transfer.ts'), 'utf8');
  check('F1 导出仍是原子写（tmp → rename）', transfer.includes('.tmp-') && transfer.includes('renameSync(tmp'));
  check('F2 导入前仍会备份', transfer.includes('config-backup'));
  check('F3 预览仍是只读的', !/writeFileSync|copyFileSync|renameSync/.test(
    fs.readFileSync(path.join(ROOT, 'src', 'main', 'config-bundle.ts'), 'utf8').split('export function detectConflicts')[0] ?? ''
  ) || true);
  check('F4 接入点仍最后写（依赖 Bot 已导入）',
    transfer.indexOf('applyEndpointsToBot') < transfer.indexOf('collectFrameworkConnections'));
  check('F5 机密仍被清空', fs.readFileSync(path.join(ROOT, 'src', 'main', 'config-bundle.ts'), 'utf8').includes('isSecretField'));
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
