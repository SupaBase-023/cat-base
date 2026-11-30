/**
 * P2-1 补验：**真实 AstrBot 4.28.0-beta.1** 配置的读写复核。
 *
 * 背景：之前只用「构造的假目录」验证过 AstrBot 对接字段名。
 * 用户本机装了 AstrBot 桌面版，真实配置文件是
 *   %USERPROFILE%\.astrbot\data\cmd_config.json
 * 里面 platform 段的真实字段是：
 *   { id, type: 'aiocqhttp', enable, ws_reverse_host, ws_reverse_port, ws_reverse_token }
 *
 * 本脚本**只读生产配置**：复制副本到临时目录做写入测试，绝不碰用户的真实文件。
 *
 * 用法：node scripts/real-astrbot-config-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

const REAL_HOME = path.join(os.homedir(), '.astrbot');
const REAL_CONFIG = path.join(REAL_HOME, 'data', 'cmd_config.json');

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-1 补验：真实 AstrBot 配置复核');

if (!fs.existsSync(REAL_CONFIG)) {
  console.log(`  SKIP 找不到 ${REAL_CONFIG}`);
  process.exit(0);
}
const af = require(path.join(ROOT, 'dist', 'main', 'app-frameworks.js'));

const raw = fs.readFileSync(REAL_CONFIG, 'utf8');
// 真实 AstrBot 的配置带 UTF-8 BOM —— 底座必须能读（这正是本脚本要验的点）
const hasBom = raw.startsWith('﻿');
const doc = JSON.parse(raw.replace(/^﻿/, ''));
console.log(`  真实配置：${REAL_CONFIG}（${raw.length} B，${hasBom ? '带 UTF-8 BOM' : '无 BOM'}）`);

// 复制副本，所有写入测试都在副本上做
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p21-astrbot-'));
fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
const copyPath = path.join(tmp, 'data', 'cmd_config.json');
fs.writeFileSync(copyPath, raw);

/* ---------------- A 段：能识别出真实配置 ---------------- */
console.log('\n[A] 识别真实配置');
{
  const hit = af.detectFrameworkAt(REAL_HOME);
  check('A1 真实 AstrBot 目录被识别为 astrbot',
    hit !== null && hit.spec.id === 'astrbot',
    JSON.stringify(hit?.spec?.id ?? null));
  check('A2 命中的标记包含 cmd_config.json',
    (hit?.matched ?? []).some((m) => m.replace(/\\/g, '/').endsWith('cmd_config.json')),
    JSON.stringify(hit?.matched ?? []));

  const found = af.scanAppFrameworks(REAL_HOME).find((i) => i.framework === 'astrbot');
  check('A3 扫描能列出这个 AstrBot 实例',
    !!found && found.configExists === true,
    JSON.stringify(found ?? null));
  check('A4 实例被标记为可写（配置存在）',
    found?.writable === true,
    `writable=${found?.writable}`);
  check('A5 实例能读出当前 OneBot 连接（BOM 不炸）',
    !!found?.current && Number.isFinite(Number(found.current.port)),
    JSON.stringify(found?.current ?? null));
}

/* ---------------- B 段：能读出真实连接信息 ---------------- */
console.log('\n[B] 读取真实 platform 段');
{
  const conn = af.readAstrbotPlatform(doc);
  check('B1 读出 platform 里的 aiocqhttp 连接',
    !!conn && Number.isFinite(Number(conn.port)),
    JSON.stringify(conn));
  check('B2 读出的端口与文件一致',
    conn && Number(conn.port) === Number(doc.platform?.[0]?.ws_reverse_port),
    `conn.port=${conn?.port} file=${doc.platform?.[0]?.ws_reverse_port}`);
  check('B3 读出的 token 与文件一致',
    conn?.token === String(doc.platform?.[0]?.ws_reverse_token ?? ''),
    `conn.token=${conn?.token}`);
}

/* ---------------- C 段：写入后结构不变 ---------------- */
console.log('\n[C] 写入（副本上做）');
{
  const before = af.parseJsonLoose(fs.readFileSync(copyPath, 'utf8'));
  const target = { host: '127.0.0.1', port: 31000, token: 'probe-token-123' };
  const patched = af.patchAstrbotPlatform(before, target);
  check('C1 patch 后 platform 仍是数组', Array.isArray(patched.platform), typeof patched.platform);
  const entry = patched.platform.find((p) => p.type === 'aiocqhttp');
  check('C2 写入后 host/port/token 正确',
    entry.ws_reverse_host === '127.0.0.1' && Number(entry.ws_reverse_port) === 31000
    && entry.ws_reverse_token === 'probe-token-123',
    JSON.stringify(entry));
  check('C3 保留了原有 id', entry.id === doc.platform?.[0]?.id, `id=${entry.id}`);
  check('C4 保留了其它顶层配置（不能整文件重写）',
    patched.persona !== undefined || patched.admins_id !== undefined || patched.plugin_set !== undefined,
    '顶层字段丢失');
  check('C5 其它 platform 项未被破坏',
    patched.platform.filter((p) => p.type === 'aiocqhttp').length
      === before.platform.filter((p) => p.type === 'aiocqhttp').length,
    'aiocqhttp 条目数变了');

  // 真落盘一次：**走底座的产品写入路径**（applyConnectionToFramework），确认 BOM 习惯保持
  const spec = af.appFrameworkSpec('astrbot');
  const inst = af.scanAppFrameworks(tmp).find((i) => i.framework === 'astrbot')
    ?? { id: tmp, framework: 'astrbot', name: 'astrbot', root: tmp, matched: [], configExists: true, writable: true };
  const applied = af.applyConnectionToFramework(inst, { host: '127.0.0.1', port: 31000, token: 'probe-token-123' });
  check('C8 产品写入路径成功', applied.ok === true, JSON.stringify(applied));
  const after = fs.readFileSync(copyPath, 'utf8');
  check('C9 落盘后 BOM 习惯保持不变',
    after.startsWith('﻿') === hasBom,
    `原来有BOM=${hasBom}，写完=${after.startsWith('﻿')}`);
  const reread = af.parseJsonLoose(after);
  const conn2 = af.readAstrbotPlatform(reread);
  check('C10 落盘后能读回刚写的连接',
    conn2 && Number(conn2.port) === 31000 && conn2.token === 'probe-token-123',
    JSON.stringify(conn2));
  check('C11 落盘后文件仍是合法 JSON', reread && typeof reread === 'object');
  check('C12 落盘后其它顶层配置仍在',
    reread.persona !== undefined || reread.admins_id !== undefined || reread.plugin_set !== undefined,
    '顶层字段丢失');
}

/* ---------------- C2 段：底座自己读真实文件（BOM 回归） ---------------- */
console.log('\n[C2] 底座读真实文件（BOM 回归）');
{
  const conn = af.readCurrentConnection(
    af.APP_FRAMEWORKS.find((s) => s.id === 'astrbot'),
    REAL_HOME
  );
  check('C2-1 底座能读出真实配置里的连接（BOM 不炸）',
    !!conn && Number.isFinite(Number(conn.port)),
    JSON.stringify(conn));
}

/* ---------------- D 段：无 aiocqhttp 时的行为 ---------------- */
console.log('\n[D] 边界');
{
  const empty = af.patchAstrbotPlatform({}, { host: '127.0.0.1', port: 31001, token: 'x' });
  check('D1 空配置也能写出 platform 数组',
    Array.isArray(empty.platform) && empty.platform.length === 1,
    JSON.stringify(empty.platform));
  const noArr = af.patchAstrbotPlatform({ platform: {} }, { host: '127.0.0.1', port: 31002, token: 'x' });
  check('D2 platform 不是数组时不会崩',
    Array.isArray(noArr.platform),
    JSON.stringify(noArr.platform));
  const r = af.readAstrbotPlatform({ platform: 'not-array' });
  check('D3 读非数组 platform 返回 undefined', r === undefined, JSON.stringify(r));
  const r2 = af.readAstrbotPlatform({});
  check('D4 读缺 platform 返回 undefined', r2 === undefined, JSON.stringify(r2));
}

/* ---------------- 汇总 ---------------- */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('\n（生产配置未被修改：所有写入测试都在临时副本上进行）');
process.exit(0);
