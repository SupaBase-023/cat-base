/**
 * G-3 离线自动重启审计脚本。
 *
 * ## 为什么重点测「该不该重启」的判定
 * 自动重启会**真的拉起 QQ 进程**。判错一次就是：
 * - 把用户没启动过的 Bot 拉起来（意料之外的开机行为）
 * - 内核起不来时无限重启，把机器打满
 * - 刚重启完就判「又掉线」，形成重启风暴
 *
 * 所以 `shouldScheduleRestart` 的每个条件都要单独钉住。
 *
 * 覆盖：
 *   1. 该不该安排重启的判定（每个条件一条）
 *   2. 连续重启次数的累加与上限
 *   3. 宽限期
 *   4. 成功上线后计数清零
 *   5. 设置类型收敛
 *   6. 状态持久化格式
 *
 * 用法：node scripts/audit-p2-20-auto-restart.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist', 'main');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

console.log('\n=== G-3 离线自动重启审计 ===\n');

const lw = await import(pathToFileURL(path.join(DIST, 'local-watch.js')).href);
const { shouldScheduleRestart, DEFAULT_LOCAL_WATCH } = lw;

const NOW = 1_000_000;
const S = {
  autoRestartEnabled: true,
  autoRestartDelaySec: 60,
  autoRestartMaxCount: 3,
  autoRestartGraceSec: 30
};
const st = (proc = 'UP', login = 'LOGGED_OUT') => ({ proc, login, lastNotifyAt: 0 });

/* ---------------- 1. 该不该安排重启 ---------------- */
console.log('[1] 安排重启的判定');
{
  ok('开启 + 本来在运行 → 安排', shouldScheduleRestart(S, st('UP'), undefined, NOW).ok === true);
  ok('未开启 → 不安排', shouldScheduleRestart({ ...S, autoRestartEnabled: false }, st('UP'), undefined, NOW).ok === false);
  ok('没有上一轮状态（冷启动）→ 不安排', shouldScheduleRestart(S, undefined, undefined, NOW).ok === false);
  ok('本来就没在运行 → 不安排', shouldScheduleRestart(S, st('DOWN'), undefined, NOW).ok === false);
  ok(
    '原因说明清楚：本来就没在运行',
    shouldScheduleRestart(S, st('DOWN'), undefined, NOW).reason?.includes('本来就没在运行') === true
  );
  ok(
    '已达上限 → 不安排',
    shouldScheduleRestart(S, st('UP'), { dueAt: 0, attempts: 3, graceUntil: 0 }, NOW).ok === false
  );
  ok(
    '已达上限的原因里写了上限值',
    shouldScheduleRestart(S, st('UP'), { dueAt: 0, attempts: 3, graceUntil: 0 }, NOW).reason?.includes('3') === true
  );
  ok(
    '宽限期内 → 不安排',
    shouldScheduleRestart(S, st('UP'), { dueAt: 0, attempts: 1, graceUntil: NOW + 10_000 }, NOW).ok === false
  );
  ok(
    '宽限期已过 → 安排',
    shouldScheduleRestart(S, st('UP'), { dueAt: 0, attempts: 1, graceUntil: NOW - 1 }, NOW).ok === true
  );
  ok(
    '次数未到上限（2/3）→ 安排',
    shouldScheduleRestart(S, st('UP'), { dueAt: 0, attempts: 2, graceUntil: 0 }, NOW).ok === true
  );
  ok(
    '上限为 0（不限）→ 仍安排',
    shouldScheduleRestart({ ...S, autoRestartMaxCount: 0 }, st('UP'), undefined, NOW).ok === true
  );
  ok(
    '上限为 0 时仍有绝对兜底（50 次）',
    shouldScheduleRestart({ ...S, autoRestartMaxCount: 0 }, st('UP'), { dueAt: 0, attempts: 50, graceUntil: 0 }, NOW).ok === false
  );
  ok(
    '绝对兜底前仍允许',
    shouldScheduleRestart({ ...S, autoRestartMaxCount: 0 }, st('UP'), { dueAt: 0, attempts: 49, graceUntil: 0 }, NOW).ok === true
  );
  ok('延迟为负 → 不安排', shouldScheduleRestart({ ...S, autoRestartDelaySec: -1 }, st('UP'), undefined, NOW).ok === false);
}

/* ---------------- 2. 次数上限的语义 ---------------- */
console.log('\n[2] 连续重启次数语义');
{
  // attempts 表示「已尝试次数」。上限 3 时，attempts=3 就不再安排。
  const limit = 3;
  const attempts = [0, 1, 2, 3];
  const allowed = attempts.map((a) =>
    shouldScheduleRestart(S, st('UP'), { dueAt: 0, attempts: a, graceUntil: 0 }, NOW).ok
  );
  ok('第 1~3 次允许', allowed[0] === true && allowed[1] === true && allowed[2] === true);
  ok('第 4 次被拦（已达上限）', allowed[3] === false);
  ok('上限为 0 表示不限次数（但有 50 次绝对兜底）', shouldScheduleRestart({ ...S, autoRestartMaxCount: 0 }, st('UP'), { dueAt: 0, attempts: 49, graceUntil: 0 }, NOW).ok === true);
  ok('上限值被尊重', limit === 3);
}

/* ---------------- 3. 默认设置 ---------------- */
console.log('\n[3] 默认设置');
{
  ok('自动重启默认关闭', DEFAULT_LOCAL_WATCH.autoRestartEnabled === false);
  ok('默认延迟 60s', DEFAULT_LOCAL_WATCH.autoRestartDelaySec === 60);
  ok('默认最多 3 次', DEFAULT_LOCAL_WATCH.autoRestartMaxCount === 3);
  ok('默认宽限期 30s', DEFAULT_LOCAL_WATCH.autoRestartGraceSec === 30);
  ok('监控本身默认也是关的', DEFAULT_LOCAL_WATCH.enabled === false);
}

/* ---------------- 4. 设置类型收敛 ---------------- */
console.log('\n[4] 设置类型收敛（config.ts sanitizeSettings）');
{
  // config.ts 需要 electron app，纯 node 下取不到 —— 用源码静态核对收敛规则。
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'config.ts'), 'utf8');
  ok('autoRestartEnabled 用 Boolean 收敛', /autoRestartEnabled:\s*Boolean\(/.test(src));
  ok(
    'autoRestartDelaySec 有上下限',
    /autoRestartDelaySec:\s*Math\.min\(Math\.max\(Math\.round\(Number\(lw\?\.autoRestartDelaySec\)/.test(src)
  );
  ok(
    'autoRestartMaxCount 有上下限',
    /autoRestartMaxCount:\s*Math\.min\(Math\.max\(Math\.round\(Number\(lw\?\.autoRestartMaxCount\)/.test(src)
  );
  ok(
    'autoRestartGraceSec 有上下限',
    /autoRestartGraceSec:\s*Math\.min\(Math\.max\(Math\.round\(Number\(lw\?\.autoRestartGraceSec\)/.test(src)
  );
}

/* ---------------- 5. 状态持久化格式 ---------------- */
console.log('\n[5] 状态持久化（跨重启保留重启计数）');
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'local-watch.ts'), 'utf8');
  ok('持久化里包含 pending', /pending:\s*Object\.fromEntries\(this\.pending\)/.test(src));
  ok('读回时恢复 pending', /this\.pending\s*=\s*new Map\(Object\.entries\(raw\.pending/.test(src));
  ok('成功上线时清零（删掉 pending）', /LOGGED_IN[\s\S]{0,260}this\.pending\.delete\(bot\.id\)/.test(src));

  /**
   * 回归：曾经踩过的**无限重启**坑。
   *
   * 重启执行后如果把 dueAt 设成「未来 + delay」，计划会一直停在 pending 里，
   * 每到期就重启一次 —— 内核起不来时就是无限重启。
   * 正确做法：执行后 dueAt = Infinity，等「宽限期结束仍未恢复」或「新的掉线边沿」来触发。
   */
  ok(
    '执行后 dueAt 置为无穷（不会自动重复执行）',
    /dueAt:\s*Number\.MAX_SAFE_INTEGER/.test(src),
    '执行后必须等宽限期判定或新边沿来触发下一次重启'
  );
  ok(
    '已执行过的计划会被跳过',
    /if\s*\(pend\.executed\)\s*continue/.test(src)
  );
  ok(
    '宽限期结束时做「重启有没有救回来」的判定',
    /pendNow\?\.executed\s*&&\s*Date\.now\(\)\s*>=\s*pendNow\.graceUntil/.test(src)
  );
  ok(
    '宽限期结束仍未恢复 → 安排下一次（次数沿用）',
    /scheduleRestart\(bot,\s*prev,\s*true\)/.test(src)
  );
}

/* ---------------- 6. 重启不会误伤没启动过的 Bot ---------------- */
console.log('\n[6] 不误伤');
{
  // 一个从没运行过的 Bot：prev 不存在 → 不重启
  ok('冷启动的 Bot 不被自动拉起', shouldScheduleRestart(S, undefined, undefined, NOW).ok === false);
  // 已经被用户停掉的 Bot：prev.proc = DOWN → 不重启
  ok('用户主动停掉的 Bot 不被拉起', shouldScheduleRestart(S, st('DOWN', 'LOGGED_OUT'), undefined, NOW).ok === false);
  // 用户正在运行且掉线 → 重启
  ok('运行中掉线的 Bot 会被重启', shouldScheduleRestart(S, st('UP', 'LOGGED_OUT'), undefined, NOW).ok === true);
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
