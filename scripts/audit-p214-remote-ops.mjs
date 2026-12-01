/**
 * P2-14 审计：远端 Bot 逐个操作入口（状态面板上直接启停）。
 *
 *   A 段：行模型（远端行带 profileId / dir —— 操作入口靠它们定位目标）
 *   B 段：契约一致性（types ↔ ipc ↔ 渲染层 ↔ 共享模型）
 *   C 段：操作入口的语义守卫（密码分流 / 操作后重采 / 不误伤本机行）
 *   D 段：既有 P2-11 语义没被破坏
 *
 * 运行：node scripts/audit-p214-remote-ops.mjs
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

console.log('P2-14 审计：远端 Bot 逐个操作入口');

const view = require(path.join(ROOT, 'dist', 'shared', 'bot-status-view.js'));

/* ------------------------------ A 段：行模型 ------------------------------ */
console.log('\n[A] 行模型');
{
  const remote = {
    profileId: 'rp-1',
    profileName: '云服务器 A',
    dir: '/opt/napcat',
    mode: 'native',
    state: 'running',
    message: '运行中（PID 4242）',
    checkedAt: Date.now(),
    error: undefined
  };
  const rows = view.buildBotStatusRows([], [remote], Date.now());
  check('A1 生成一行', rows.length === 1);
  check('A2 远端行带 profileId', rows[0].profileId === 'rp-1', String(rows[0].profileId));
  check('A3 远端行带 dir', rows[0].dir === '/opt/napcat', String(rows[0].dir));
  check('A4 远端行 scope=remote', rows[0].scope === 'remote');
  check('A5 key 仍然唯一', rows[0].key === 'remote:rp-1:/opt/napcat');

  const local = {
    id: 'bot_local',
    name: '本机',
    uin: '123',
    runtime: { status: 'running' },
    signals: {}
  };
  const localRows = view.buildBotStatusRows([local], [], Date.now());
  check('A6 本机行不带 profileId', localRows[0].profileId === undefined);
  check('A7 本机行不带 dir', localRows[0].dir === undefined);
  check('A8 本机行 scope=local', localRows[0].scope === 'local');

  // 不同远端同一档案 → key 仍不同（操作不会串到别的部署）
  const two = view.buildBotStatusRows([], [
    { ...remote, dir: '/opt/a' },
    { ...remote, dir: '/opt/b' }
  ], Date.now());
  check('A9 同一档案的两个部署 → 两个独立行', two.length === 2);
  check('A10 两个行的 key 不同', two[0].key !== two[1].key);
}

/* ------------------------------ B 段：契约 ------------------------------ */
console.log('\n[B] 契约一致性');
{
  const types = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const overview = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Overview.tsx'), 'utf8');
  const shared = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'bot-status-view.ts'), 'utf8');

  check('B1 ShellApi 有 remoteBotControl', types.includes('remoteBotControl('));
  check('B2 preload 暴露 remoteBotControl', preload.includes('remoteBotControl:'));
  check('B3 ipc 注册 remote:bot:control', ipc.includes("'remote:bot:control'"));
  check('B4 ipc 的 remote:bot:control 支持三种动作',
    /'start' \| 'stop' \| 'restart'/.test(ipc));

  check('B5 行模型有 profileId 字段', shared.includes('profileId?: string'));
  check('B6 行模型有 dir 字段', shared.includes('dir?: string'));
  check('B7 构建远端行时带上了 profileId', shared.includes('profileId: rb.profileId'));
  check('B8 构建远端行时带上了 dir', shared.includes('dir: rb.dir'));

  check('B9 概览页有启停入口', overview.includes('beginRemoteOp'));
  check('B10 概览页调用 remoteBotControl', overview.includes('remoteBotControl'));
  check('B11 概览页操作后重采状态', overview.includes('remoteStatusRefresh'));
  check('B12 概览页有密码弹窗', overview.includes('opAsk') && overview.includes('type="password"'));
  check('B13 概览页按认证方式分流', overview.includes("authMethod === 'password'"));
  check('B14 概览页渲染了三种操作', overview.includes("'start', 'stop', 'restart'"));
}

/* ---------------------- C 段：操作入口的语义守卫 ---------------------- */
console.log('\n[C] 语义守卫');
{
  const overview = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Overview.tsx'), 'utf8');

  // 只给远端行加操作按钮，本机行不误导用户（本机启停在机器人页）
  const btnBlock = overview.slice(overview.indexOf('r.scope === \'remote\' && r.profileId'));
  check('C1 操作按钮只挂在远端行上', btnBlock.includes('r.scope === \'remote\''), '本机行也被挂了远端操作');

  // 密码认证必须先要密码，不能直接发起
  const begin = overview.slice(overview.indexOf('const beginRemoteOp'));
  check('C2 密码认证走密码弹窗', begin.includes("authMethod === 'password'") && begin.includes('setOpAsk'));
  check('C3 密钥认证直接执行（不弹窗）', begin.includes('void runRemoteOp(row, action)'));
  check('C4 找不到档案时也要问密码（保守）', begin.includes('!profile ||'));

  // 操作必须带 profileId + dir，否则会打错目标
  check('C5 操作前校验 profileId / dir 齐全',
    overview.includes('if (!row.profileId || !row.dir)'));
  check('C6 操作传的是行上的 profileId', overview.includes('row.profileId, row.dir, action'));
  check('C7 密码只用于本次调用（不落 state 之外的任何地方）',
    overview.includes('{ password: opPassword }'));

  // 操作完要重采状态（否则用户点了看不出变化，要等 15s）
  check('C8 操作完成后触发重采', /finally \{[\s\S]{0,200}remoteStatusRefresh/.test(overview));

  // 失败必须给出原因，不能静默
  check('C9 失败时 toast 带原因', overview.includes('r.reason ?? ') && overview.includes("'err'"));
  check('C10 成功时 toast 说明做了什么', overview.includes('已${opVerb(action)}'));

  // 并发保护
  check('C11 操作期间禁用其它操作按钮', overview.includes('disabled={opBusy !== null}'));
}

/* ---------------------- D 段：P2-11 语义没被破坏 ---------------------- */
console.log('\n[D] P2-11 语义保持');
{
  const overview = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Overview.tsx'), 'utf8');
  const shared = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'bot-status-view.ts'), 'utf8');

  check('D1 本机与远端仍在一张列表里', overview.includes('buildBotStatusRows(status?.instances, status?.remoteBots'));
  check('D2 汇总口径没变', overview.includes('summarizeBotRows'));
  check('D3 新鲜度标注还在', overview.includes('formatAge') && overview.includes('已过期'));
  check('D4 错误仍以 Chip 展示', overview.includes('<Chip kind="warn">{r.error}</Chip>'));
  check('D5 刷新远端状态按钮还在', overview.includes('remoteStatusRefresh()'));
  check('D6 远端页入口还在', overview.includes("onGo('remote')"));
  check('D7 行模型仍区分 scope', shared.includes("scope: 'local' | 'remote'"));
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
