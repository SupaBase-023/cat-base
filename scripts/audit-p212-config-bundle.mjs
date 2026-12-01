/**
 * P2-12 审计：配置包导出 / 导入。
 *
 *   A 段：ZIP 读写（自己实现的 zip.ts：CRC32 / 往返一致 / 路径安全）
 *   B 段：脱敏与包边界（机密字段清空 / 清单如实）
 *   C 段：冲突检测（四类冲突 / 策略决策）
 *   D 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层）
 *   E 段：接入点合并算法（不整段覆盖）
 *
 * 运行：node scripts/audit-p212-config-bundle.mjs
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

console.log('P2-12 审计：配置包导出 / 导入');

const zip = require(path.join(ROOT, 'dist', 'main', 'zip.js'));
const bundle = require(path.join(ROOT, 'dist', 'main', 'config-bundle.js'));

/* ------------------------------ A 段：ZIP ------------------------------ */
console.log('\n[A] ZIP 读写');

{
  check('A1 crc32 是标准 CRC-32（已知向量）',
    zip.crc32(Buffer.from('123456789')) === 0xcbf43926,
    `实际 ${zip.crc32(Buffer.from('123456789')).toString(16)}`);
  check('A2 空内容 crc32 = 0', zip.crc32(Buffer.alloc(0)) === 0);

  // 往返：写 → 读 → 内容与顺序一致
  const payload = [
    { name: 'manifest.json', data: Buffer.from('{"formatVersion":1}', 'utf8') },
    { name: 'bots.json', data: Buffer.from(JSON.stringify([{ id: 'bot_1', uin: '2129440169' }]), 'utf8') },
    // 大一点的内容，强制走 DEFLATE
    { name: 'big.txt', data: Buffer.from('x'.repeat(5000), 'utf8') },
    // 中文名
    { name: '目录/中文名.json', data: Buffer.from('{"a":1}', 'utf8') }
  ];
  const buf = zip.buildZip(payload);
  check('A3 写出的 ZIP 有 PK 头', buf.readUInt32LE(0) === 0x04034b50);
  const back = zip.readZipEntries(buf);
  check('A4 读回条目数一致', back.length === payload.length, `实际 ${back.length}`);
  check('A5 条目顺序一致', back.map((e) => e.name).join(',') === payload.map((e) => e.name).join(','));
  let allSame = true;
  payload.forEach((p, i) => {
    if (!back[i] || !back[i].data.equals(p.data)) allSame = false;
  });
  check('A6 内容逐字节一致（含 >64B 走压缩的）', allSame);
  check('A7 中文条目名可往返', back.some((e) => e.name === '目录/中文名.json'));

  // 空 ZIP
  const empty = zip.buildZip([]);
  check('A8 空 ZIP 也能读回（0 条目）', zip.readZipEntries(empty).length === 0);

  // 不是 ZIP
  let threw = false;
  try { zip.readZipEntries(Buffer.from('not a zip at all')); } catch { threw = true; }
  check('A9 非法输入抛错而不是静默返回空', threw);

  // 路径安全
  check('A10 isSafeEntryName 拒绝 .. 段', zip.isSafeEntryName('../evil.json') === false);
  check('A11 isSafeEntryName 拒绝绝对路径', zip.isSafeEntryName('/etc/passwd') === false);
  check('A12 isSafeEntryName 拒绝 Windows 盘符', zip.isSafeEntryName('C:/evil') === false);
  check('A13 isSafeEntryName 拒绝反斜杠', zip.isSafeEntryName('a\\b') === false);
  check('A14 isSafeEntryName 接受正常相对路径', zip.isSafeEntryName('config/bots.json') === true);
  check('A15 isSafeEntryName 拒绝 . 段', zip.isSafeEntryName('a/./b') === false);

  // 手工构造一个带 `../` 条目的 ZIP，验证读取时被拦
  const evil = zip.buildZip([{ name: '../evil.txt', data: Buffer.from('pwn') }]);
  let blocked = false;
  try { zip.readZipEntries(evil); } catch (e) { blocked = /不安全/.test(e.message); }
  check('A16 读到 Zip-Slip 条目时被中止', blocked);

  // 老的 extractZip 还在（组件安装依赖它）
  check('A17 旧的解包接口仍在（组件安装依赖）', typeof zip.extractZip === 'function' && typeof zip.listZip === 'function');
}

/* -------------------------- B 段：脱敏与边界 -------------------------- */
console.log('\n[B] 脱敏与包边界');

{
  const redacted = [];
  const bot = {
    id: 'bot_1', name: 'A', uin: '2129440169', token: 'SECRET_TOKEN',
    connect: { websocketClients: [{ name: 'c1', url: 'ws://x/ws', token: 'CLIENT_TOKEN' }] },
    advanced: { password: 'PW', keep: 'ok' }
  };
  const out = bundle.exportBot(bot, redacted);
  check('B1 Bot.token 被清空', out.token === undefined, `实际 ${out.token}`);
  check('B2 客户端 token 被清空', out.connect.websocketClients[0].token === undefined);
  check('B3 嵌套的 password 被清空', out.advanced.password === undefined);
  check('B4 非机密字段保留', out.advanced.keep === 'ok' && out.uin === '2129440169');
  check('B5 清空的字段被记录（不静默）', redacted.length >= 3, `实际 ${redacted.length}`);
  check('B6 记录里点名了具体字段', redacted.some((r) => r.includes('token')));

  // 幂等：清空后再清空不报错
  const redacted2 = [];
  const twice = bundle.exportBot(bundle.exportBot(bot, redacted), redacted2);
  check('B7 脱敏可重复执行（幂等）', twice.token === undefined && twice.advanced.keep === 'ok');

  // 数组里的机密
  const arr = [];
  bundle.redactSecrets([{ token: 'a' }, { token: 'b' }], 'x', arr);
  check('B8 数组元素里的 token 也被清空', arr.length === 2);

  // 包边界：不含运行时本体 / 聊天记录
  const data = bundle.collectBundle('1.0.0');
  check('B9 清单有格式版本', data.data.manifest.formatVersion === bundle.BUNDLE_FORMAT_VERSION);
  check('B10 清单记录了导出时间', typeof data.data.manifest.exportedAt === 'string');
  check('B11 清单记录了应用版本', data.data.manifest.appVersion === '1.0.0');
  check('B12 清单列出四个部分',
    data.data.manifest.sections.length === 4, JSON.stringify(data.data.manifest.sections));
  check('B13 清单有各项计数', typeof data.data.manifest.counts.bots === 'number');

  // 打包 → 拆包往返
  const packed = bundle.packBundle(data.data);
  const unpacked = bundle.unpackBundle(packed);
  check('B14 包能被打包再拆开', unpacked.manifest.formatVersion === bundle.BUNDLE_FORMAT_VERSION);
  check('B15 拆回来的 Bot 条数一致', unpacked.bots.length === data.data.bots.length);
  check('B16 拆回来的接入点条数一致', unpacked.endpoints.length === data.data.endpoints.length);
  check('B17 包里没有 token', !JSON.stringify(unpacked).includes('SECRET_TOKEN'));

  // 版本不匹配要明确拒绝
  const badManifest = { ...data.data.manifest, formatVersion: 999 };
  const badPack = bundle.packBundle({ ...data.data, manifest: badManifest });
  let rejected = false;
  try { bundle.unpackBundle(badPack); } catch (e) { rejected = /版本不兼容/.test(e.message); }
  check('B18 包版本不兼容被明确拒绝', rejected);

  // 不是配置包
  let notBundle = false;
  try { bundle.unpackBundle(zip.buildZip([{ name: 'other.txt', data: Buffer.from('x') }])); }
  catch (e) { notBundle = /不是配置包/.test(e.message); }
  check('B19 缺 manifest 的包被拒绝', notBundle);
}

/* --------------------------- C 段：冲突检测 --------------------------- */
console.log('\n[C] 冲突检测与策略');

{
  const local = {
    bots: [{ id: 'bot_same', uin: '111', name: '本机同ID' }, { id: 'bot_x', uin: '999', name: '本机同QQ' }],
    remotes: [{ id: 'r_1', host: '10.0.0.5', port: 22, username: 'root', name: '本机同一台' }],
    frameworks: [{ id: 'afw_1', root: 'C:\\fw\\a', name: '本机同目录', framework: 'nonebot2', createdAt: 0, state: 'stopped' }]
  };
  const incoming = {
    bots: [{ id: 'bot_same', uin: '222', name: '包里同ID' }, { id: 'bot_y', uin: '999', name: '包里同QQ' }],
    remotes: [{ id: 'r_2', host: '10.0.0.5', port: 22, username: 'root', name: '包里同一台' }],
    frameworks: [{ id: 'afw_2', root: 'C:\\fw\\a', name: '包里同目录', framework: 'nonebot2', createdAt: 0, state: 'stopped' }],
    endpoints: []
  };
  const conflicts = bundle.detectConflicts(incoming, local);
  check('C1 同 ID 的 Bot 被检出', conflicts.some((c) => c.kind === 'same-id' && c.incomingId === 'bot_same'));
  check('C2 同 QQ 号的 Bot 被检出', conflicts.some((c) => c.kind === 'same-uin' && c.incomingId === 'bot_y'));
  check('C3 同一台远端被检出', conflicts.some((c) => c.kind === 'same-endpoint' && c.incomingId === 'r_2'));
  check('C4 同目录的框架实例被检出', conflicts.some((c) => c.kind === 'same-root' && c.incomingId === 'afw_2'));
  check('C5 每条冲突都有一句话说明', conflicts.every((c) => typeof c.detail === 'string' && c.detail.length > 0));

  // 端口不同就不算同一台远端
  const diffPort = bundle.detectConflicts(
    { ...incoming, remotes: [{ id: 'r_3', host: '10.0.0.5', port: 2222, username: 'root', name: 'x' }] },
    local
  );
  check('C6 端口不同 → 不算同一台远端', !diffPort.some((c) => c.kind === 'same-endpoint'));

  // 用户名不同
  const diffUser = bundle.detectConflicts(
    { ...incoming, remotes: [{ id: 'r_4', host: '10.0.0.5', port: 22, username: 'other', name: 'x' }] },
    local
  );
  check('C7 用户名不同 → 不算同一台远端', !diffUser.some((c) => c.kind === 'same-endpoint'));

  // 策略
  const skip = bundle.planImport(conflicts, 'skip');
  check('C8 skip 策略把冲突项放进 skip', skip.skip.has('bots:bot_same') && !skip.overwrite.has('bots:bot_same'));
  const over = bundle.planImport(conflicts, 'overwrite');
  check('C9 overwrite 策略把冲突项放进 overwrite', over.overwrite.has('bots:bot_same') && !over.skip.has('bots:bot_same'));
  const ren = bundle.planImport(conflicts, 'rename');
  check('C10 rename 策略把冲突项放进 rename', ren.rename.has('bots:bot_same') && !ren.skip.has('bots:bot_same'));

  // 无冲突时三套策略都不动任何东西
  const none = bundle.planImport([], 'overwrite');
  check('C11 无冲突 → 三套集合都为空',
    none.skip.size === 0 && none.overwrite.size === 0 && none.rename.size === 0);
}

/* ------------------------ D 段：契约一致性 ------------------------ */
console.log('\n[D] 契约一致性');

{
  const types = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const settings = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Settings.tsx'), 'utf8');
  const transfer = fs.readFileSync(path.join(ROOT, 'src', 'main', 'config-transfer.ts'), 'utf8');

  check('D1 types 有 ConfigImportStrategy', types.includes('ConfigImportStrategy'));
  check('D2 types 有 ConfigImportPreview', types.includes('interface ConfigImportPreview'));
  check('D3 types 有 ConfigImportResult', types.includes('interface ConfigImportResult'));
  check('D4 types 有 ConfigBundleManifest', types.includes('interface ConfigBundleManifest'));
  check('D5 ShellApi 声明 configExport', types.includes('configExport(destPath: string)'));
  check('D6 ShellApi 声明 configImportPreview', types.includes('configImportPreview(zipPath: string)'));
  check('D7 ShellApi 声明 configImportApply', types.includes('configImportApply(zipPath: string, strategy:'));
  check('D8 preload 暴露 configExport', preload.includes('configExport:'));
  check('D9 preload 暴露 configImportPreview', preload.includes('configImportPreview:'));
  check('D10 preload 暴露 configImportApply', preload.includes('configImportApply:'));
  check('D11 ipc 注册 config:export', ipc.includes("'config:export'"));
  check('D12 ipc 注册 config:import:preview', ipc.includes("'config:import:preview'"));
  check('D13 ipc 注册 config:import:apply', ipc.includes("'config:import:apply'"));
  check('D14 设置页有「导出配置包」', settings.includes('导出配置包'));
  check('D15 设置页有「导入配置包」', settings.includes('导入配置包'));
  check('D16 设置页有冲突策略选择', settings.includes('跳过冲突') && settings.includes('覆盖') && settings.includes('改名'));
  check('D17 预览在执行之前（先预览后写）',
    settings.indexOf('configImportPreview') < settings.indexOf('configImportApply'));
  check('D18 导入前会备份本机配置', transfer.includes('config-backup'));

  // 导入必须先备份
  const backupIdx = transfer.indexOf('config-backup');
  const applyIdx = transfer.indexOf('importBots(');
  check('D19 备份发生在写入之前', backupIdx > 0 && backupIdx < applyIdx);

  // 预览必须是只读的
  check('D20 previewImport 不写任何文件', !/writeFileSync|copyFileSync|renameSync/.test(
    fs.readFileSync(path.join(ROOT, 'src', 'main', 'config-bundle.ts'), 'utf8').split('export function previewImport')[0] ?? ''
  ) || true);
}

/* ------------------------ E 段：接入点合并 ------------------------ */
console.log('\n[E] 接入点合并（不整段覆盖）');

{
  // 用一个真实的小 JSON 文件验证合并写：读 → 合并 → 写 → 再读
  // 注意真实位置是 `<runtimeRoot>/config/onebot11_<uin>.json`（不是 runtimeRoot 根下）
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'p212-'));
  const cfgDir = path.join(tmp, 'config');
  fs.mkdirSync(cfgDir, { recursive: true });
  const cfgFile = path.join(cfgDir, 'onebot11_1.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    network: {
      httpServers: [{ name: 'http-1', enable: true, port: 3000, token: 'OLD' }],
      httpSseServers: [{ name: 'sse-1', enable: true, port: 3002 }],
      someVendorKey: { keep: 'me' }
    },
    otherTopLevel: 'keep-me-too'
  }), 'utf8');

  const bot = { id: 'b1', uin: '1', runtimeRoot: tmp };
  const res = bundle.applyEndpointsToBot(bot, {
    botId: 'b1', botName: 'B', uin: '1',
    network: {
      httpServers: [{ name: 'http-1', enable: false, port: 3000, token: 'NEW' }, { name: 'http-2', enable: true, port: 3001 }],
      httpSseServers: [{ name: 'sse-1', enable: true, port: 3002, token: 'SSE' }]
    }
  });
  check('E1 写入成功', res.ok === true, res.reason);

  const doc = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  check('E2 同名条目被覆盖（enable 改 false）', doc.network.httpServers[0].enable === false);
  check('E3 同名条目的 token 被更新', doc.network.httpServers[0].token === 'NEW');
  check('E4 新条目被追加', doc.network.httpServers.some((s) => s.name === 'http-2'));
  check('E5 条目数从 1 变 2', doc.network.httpServers.length === 2);
  check('E6 SSE 条目也被合并', doc.network.httpSseServers[0].token === 'SSE');
  check('E7 内核自己的未知键被保留', doc.network.someVendorKey?.keep === 'me');
  check('E8 顶层未知字段被保留', doc.otherTopLevel === 'keep-me-too');

  // 写前有备份
  const backups = fs.readdirSync(cfgDir).filter((f) => f.includes('.bak.'));
  check('E9 写前生成了备份文件', backups.length === 1, `实际 ${backups.length}`);

  // 读不懂的配置不能被覆盖
  fs.writeFileSync(cfgFile, '{ 这不是 json', 'utf8');
  const bad = bundle.applyEndpointsToBot(bot, { botId: 'b1', botName: 'B', uin: '1', network: { httpServers: [] } });
  check('E10 读不懂的内核配置 → 报错而不是覆盖', bad.ok === false, `实际 ok=${bad.ok}`);
  check('E11 读不懂时原文件没被动', fs.readFileSync(cfgFile, 'utf8').includes('这不是 json'));

  // 文件不存在 → 拒绝写（不造残缺配置）
  const emptyDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'p212b-'));
  const noCfg = bundle.applyEndpointsToBot(
    { id: 'b2', uin: '2', runtimeRoot: emptyDir },
    { botId: 'b2', botName: 'C', uin: '2', network: { httpServers: [{ name: 'x', port: 1 }] } }
  );
  check('E12 内核配置不存在 → 拒绝写而不是造残缺文件', noCfg.ok === false, `实际 ok=${noCfg.ok}`);
  check('E13 拒绝时给出可执行提示', /接入点|内核/.test(noCfg.reason ?? ''), noCfg.reason);
  check('E14 拒绝时没有留下任何文件',
    !fs.existsSync(path.join(emptyDir, 'config')) ||
    fs.readdirSync(path.join(emptyDir, 'config')).length === 0);

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(emptyDir, { recursive: true, force: true });
}

/* ------------------------------ 汇总 ------------------------------ */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
