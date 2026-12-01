/**
 * P2-11 审计：远端 Bot 状态并入底座状态面板。
 *
 *   A 段：纯逻辑（buildRemoteBotViews / buildBotStatusRows / formatAge / summarize）
 *   B 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层 ↔ status 快照）
 *   C 段：安全边界（密码认证不轮询 / 档案删除 / 采集失败不谎报停止 / 过期如实标注）
 *
 * 运行：node scripts/audit-p211-remote-status.mjs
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

console.log('P2-11 审计：远端 Bot 状态并入状态面板');

const rs = require(path.join(ROOT, 'dist', 'main', 'remote-status.js'));
const view = require(path.join(ROOT, 'dist', 'shared', 'bot-status-view.js'));

const NOW = 1_700_000_000_000;

/* --------------------------- A 段：纯逻辑 --------------------------- */
console.log('\n[A] 纯逻辑：行模型与合并');

{
  const localInst = {
    id: 'bot-local-1',
    name: '本地机器人',
    uin: '2129440169',
    webuiPort: 6099,
    runtime: { status: 'running', lastError: undefined },
    signals: {}
  };
  const remoteOk = {
    profileId: 'rp-1',
    profileName: '云服务器 A',
    dir: '/opt/napcat',
    mode: 'native',
    state: 'running',
    message: '运行中（PID 1234）',
    checkedAt: NOW - 5_000,
    error: undefined
  };

  const rows = view.buildBotStatusRows([localInst], [remoteOk], NOW);
  check('A1 本机 + 远端合成一行列表（长度 2）', rows.length === 2, `实际 ${rows.length}`);
  check('A2 本机行 scope=local', rows[0].scope === 'local');
  check('A3 远端行 scope=remote', rows[1].scope === 'remote');
  check('A4 key 不冲突（local: 前缀 vs remote: 前缀）', rows[0].key !== rows[1].key);
  check('A5 本机 running → dot ok', rows[0].dot === 'ok' && rows[0].state === 'running');
  check('A6 本机副标题含 QQ 号与端口', rows[0].subtitle.includes('2129440169') && rows[0].subtitle.includes('6099'));
  check('A7 远端 ageMs = now - checkedAt', rows[1].ageMs === 5_000, `实际 ${rows[1].ageMs}`);
  check('A8 远端未过期', rows[1].stale === false);
  check('A9 本机 ageMs 恒为 0（刚取的）', rows[0].ageMs === 0);

  const sum = view.summarizeBotRows(rows);
  check('A10 汇总：本机 1/1', sum.localTotal === 1 && sum.localRunning === 1);
  check('A11 汇总：远端 1/1', sum.remoteTotal === 1 && sum.remoteRunning === 1);
  check('A12 汇总：远端过期数 0', sum.remoteStale === 0);

  // 过期
  const staleRows = view.buildBotStatusRows([], [{ ...remoteOk, checkedAt: NOW - 60_000 }], NOW);
  check('A13 超过 45s 判为已过期', staleRows[0].stale === true);
  check('A14 过期计入汇总', view.summarizeBotRows(staleRows).remoteStale === 1);

  // 从没取到过
  const neverRows = view.buildBotStatusRows([], [{ ...remoteOk, checkedAt: null }], NOW);
  check('A15 从没取到 → ageMs = -1', neverRows[0].ageMs === -1);
  check('A16 从没取到 → 判为已过期', neverRows[0].stale === true);
  check('A17 formatAge(−1) = 尚未取到（不是「0 秒前」）', view.formatAge(-1) === '尚未取到');
  check('A18 formatAge(5000) = 5 秒前', view.formatAge(5_000) === '5 秒前');
  check('A19 formatAge(120000) = 2 分钟前', view.formatAge(120_000) === '2 分钟前');
  check('A20 formatAge(3_600_000) = 1 小时前', view.formatAge(3_600_000) === '1 小时前');

  // 本机各种状态映射
  const mk = (st) => ({ id: 'x', name: 'x', runtime: { status: st }, signals: {} });
  check('A21 本机 starting → starting/busy',
    view.buildBotStatusRows([mk('starting')], [], NOW)[0].state === 'starting' &&
    view.buildBotStatusRows([mk('starting')], [], NOW)[0].dot === 'busy');
  check('A22 本机 error → error/err',
    view.buildBotStatusRows([mk('error')], [], NOW)[0].state === 'error' &&
    view.buildBotStatusRows([mk('error')], [], NOW)[0].dot === 'err');
  check('A23 本机 idle → stopped/idle',
    view.buildBotStatusRows([mk('idle')], [], NOW)[0].state === 'stopped' &&
    view.buildBotStatusRows([mk('idle')], [], NOW)[0].dot === 'idle');
  check('A24 本机 needsSelection → stopped（不算在跑）',
    view.buildBotStatusRows([mk('needsSelection')], [], NOW)[0].state === 'stopped');
  check('A25 本机 running 优先级高于 idle（不会被混算成未运行）',
    view.buildBotStatusRows([mk('running')], [], NOW)[0].state === 'running');
}

/* ------------------------ B 段：契约一致性 ------------------------ */
console.log('\n[B] 契约一致性');

{
  const types = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const status = fs.readFileSync(path.join(ROOT, 'src', 'main', 'status.ts'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');
  const overview = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Overview.tsx'), 'utf8');

  check('B1 types 有 RemoteBotStatusView', types.includes('interface RemoteBotStatusView'));
  check('B2 StatusSnapshot 带 remoteBots', /remoteBots\?: RemoteBotStatusView\[\]/.test(types));
  check('B3 ShellApi 声明 remoteStatusViews', types.includes('remoteStatusViews()'));
  check('B4 ShellApi 声明 remoteStatusRefresh', types.includes('remoteStatusRefresh()'));
  check('B5 preload 暴露 remoteStatusViews', preload.includes('remoteStatusViews:'));
  check('B6 preload 暴露 remoteStatusRefresh', preload.includes('remoteStatusRefresh:'));
  check('B7 ipc 注册 remote:status:views', ipc.includes("'remote:status:views'"));
  check('B8 ipc 注册 remote:status:refresh', ipc.includes("'remote:status:refresh'"));
  check('B9 status 快照带上远端 Bot 行', status.includes('remoteBots: getRemoteBotViews()'));
  check('B10 status 不在 1.5s 循环里发 SSH（只读缓存）',
    !/execRemote|connectRemote|remoteStatus\(/.test(status));
  check('B11 index 启动远端状态慢轮询', index.includes('startRemoteStatusLoop()'));
  check('B12 index 退出时停慢轮询', index.includes('stopRemoteStatusLoop()'));
  check('B13 概览页渲染统一行', overview.includes('buildBotStatusRows'));
  check('B14 概览页有「刷新远端状态」入口', overview.includes('remoteStatusRefresh()'));
  check('B15 概览页展示状态年龄', overview.includes('formatAge'));

  // 远端状态视图与本机 Bot 不能共用同一个类型（新鲜度语义不同）
  check('B16 本机实例类型未混入远端字段', !/interface InstanceView[\s\S]{0,400}checkedAt/.test(types));
}

/* ------------------------ C 段：安全边界 ------------------------ */
console.log('\n[C] 安全边界');

{
  const keyProfile = { id: 'rp-1', name: 'A', host: 'h', port: 22, username: 'u', authMethod: 'key', privateKeyPath: 'k', createdAt: 0 };
  const pwdProfile = { id: 'rp-2', name: 'B', host: 'h', port: 22, username: 'u', authMethod: 'password', createdAt: 0 };
  const rec = { profileId: 'rp-2', dir: '/opt/x' };

  const views = rs.buildRemoteBotViews([rec], [pwdProfile], new Map(), () => 'native');
  check('C1 密码认证的远端 → state=unknown', views[0].state === 'unknown');
  check('C2 密码认证的远端 → 明说「无法后台轮询」', views[0].message.includes('无法后台轮询'));
  check('C3 密码认证的远端 → error=需要密码', views[0].error === '需要密码');
  check('C4 密码认证的远端 → 不是 stopped（不谎报）', views[0].state !== 'stopped');

  // 档案被删
  const orphan = rs.buildRemoteBotViews([{ profileId: 'gone', dir: '/opt/y' }], [], new Map(), () => 'native');
  check('C5 档案已删除 → 说清楚而不是显示未运行', orphan[0].message.includes('档案已被删除'));
  check('C6 档案已删除 → state=unknown', orphan[0].state === 'unknown');

  // 缓存命中时保留原状态，只更新 mode
  const cached = new Map([['rp-1::/opt/z', {
    profileId: 'rp-1', profileName: 'A', dir: '/opt/z', mode: 'native',
    state: 'running', message: '运行中', checkedAt: NOW - 1000
  }]]);
  const hit = rs.buildRemoteBotViews([{ profileId: 'rp-1', dir: '/opt/z' }], [keyProfile], cached, () => 'docker');
  check('C7 缓存命中 → 保留 running', hit[0].state === 'running');
  check('C8 缓存命中 → mode 被更新为当前部署方式', hit[0].mode === 'docker');
  check('C9 缓存命中 → 保留 checkedAt（可算新鲜度）', hit[0].checkedAt === NOW - 1000);

  // 还没采集到
  const fresh = rs.buildRemoteBotViews([{ profileId: 'rp-1', dir: '/opt/new' }], [keyProfile], new Map(), () => 'native');
  check('C10 尚未采集 → 说「正在采集」', fresh[0].message.includes('正在采集'));
  check('C11 尚未采集 → checkedAt=null', fresh[0].checkedAt === null);

  // 采集失败：保留上次状态，不谎报停止
  const cache2 = new Map();
  const key = 'rp-1::/opt/f';
  cache2.set(key, {
    profileId: 'rp-1', profileName: 'A', dir: '/opt/f', mode: 'native',
    state: 'running', message: '运行中', checkedAt: NOW - 1000
  });
  const afterFail = rs.buildRemoteBotViews([{ profileId: 'rp-1', dir: '/opt/f' }], [keyProfile], cache2, () => 'native');
  check('C12 采集失败保留上次状态（不被覆盖成 unknown）', afterFail[0].state === 'running');

  // 过期判定
  check('C13 isRemoteViewStale：45s 内不算过期',
    rs.isRemoteViewStale({ checkedAt: NOW - 10_000 }, NOW) === false);
  check('C14 isRemoteViewStale：超过 45s 算过期',
    rs.isRemoteViewStale({ checkedAt: NOW - 60_000 }, NOW) === true);
  check('C15 isRemoteViewStale：null 算过期',
    rs.isRemoteViewStale({ checkedAt: null }, NOW) === true);

  // 轮询间隔：SSH 很慢，间隔必须够大
  check('C16 轮询间隔 ≥ 10s（不能每 1.5s 建一条 SSH）', rs.REMOTE_POLL_MS >= 10_000, `实际 ${rs.REMOTE_POLL_MS}`);
  check('C17 过期阈值 > 轮询间隔（容得下一次采集）', rs.REMOTE_STALE_MS > rs.REMOTE_POLL_MS);

  // 过期阈值必须单一来源：主进程从 shared 引入，不允许各写一份
  const sharedSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'bot-status-view.ts'), 'utf8');
  const rsSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-status.ts'), 'utf8');
  check('C18 过期阈值单一来源（主进程从 shared 引入）',
    rsSrc.includes('REMOTE_STALE_MS = BOT_ROW_STALE_MS') &&
    rsSrc.includes("from '../shared/bot-status-view'"));
  check('C19 运行时过期阈值与 shared 常量一致',
    rs.REMOTE_STALE_MS === view.BOT_ROW_STALE_MS,
    `主进程 ${rs.REMOTE_STALE_MS} vs shared ${view.BOT_ROW_STALE_MS}`);
  check('C20 shared 里定义了 BOT_ROW_STALE_MS', sharedSrc.includes('BOT_ROW_STALE_MS'));
}

/* ------------------------------ 汇总 ------------------------------ */
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
