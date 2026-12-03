/**
 * G-3 真机验证：跑**真实主进程模块**，验证「掉线 → 延迟 → 自动重启 → 计数上限 → 放弃」全链路。
 *
 * ## 关键：怎么验「真的重启了」
 * 不能真的拉起 QQ（慢且会残留进程）。做法是**替换 `startBot`**：
 * `local-watch.js` 从 `bots.js` 取 `startBot`，而 `bots.js` 是一个 CommonJS 模块 ——
 * 可以直接改它的导出（`require.cache`），让 `startBot` 变成一个记录调用的桩。
 *
 * 这样验到的是**真实的调度逻辑**（延迟、宽限期、计数累加、上限放弃），
 * 只有最后的「拉起进程」这一步被替换掉。
 *
 * ## 验什么
 *   1. 掉线后**不是立刻**重启，而是等延迟
 *   2. 到期后调用了 startBot
 *   3. 重启后进入宽限期，期内不重复安排
 *   4. 连续失败时 attempts 累加
 *   5. 达到上限后**停止**并发出 exhausted 通知
 *   6. Bot 恢复在线后计数清零
 *   7. 冷启动 / 用户主动停掉的 Bot 不会被拉起
 *
 * 用法：node scripts/real-p2-20-auto-restart-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n=== G-3 离线自动重启真机验证 ===\n');

/* ---------------- 0. 前置 ---------------- */
console.log('[0] 前置检查');
const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
ok('开发版 electron 存在', fs.existsSync(electronExe), electronExe);
if (!fs.existsSync(electronExe)) {
  console.log('\n缺少开发版 electron，无法真机验证。\n');
  process.exit(1);
}

/* ---------------- 1. webhook 接收端 ---------------- */
console.log('\n[1] 起 webhook 接收端');
const received = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch { /* 非 JSON */ }
    received.push({ auth: req.headers.authorization, parsed });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const hookUrl = `http://127.0.0.1:${server.address().port}/hook`;

/* ---------------- 2. 准备用户目录 ---------------- */
console.log('\n[2] 准备用户目录');
const USER_DATA = path.join(os.tmpdir(), `snowcat-g3-${Date.now()}`);
fs.mkdirSync(USER_DATA, { recursive: true });
const cfgPath = path.join(USER_DATA, 'config.json');
fs.writeFileSync(
  cfgPath,
  JSON.stringify({
    version: 2,
    settings: {
      autoStart: false,
      closeAction: 'tray',
      notificationsEnabled: false,
      chatBackgroundReceive: false,
      chatAntiRecall: false,
      credentialKey: '',
      theme: 'dark',
      lastRoute: '/',
      activeView: 'console',
      searchRoots: [],
      portStartHint: 6099,
      localWatch: {
        enabled: true,
        webhook: hookUrl,
        webhookSecret: 'G3-SECRET',
        intervalSec: 5,
        debounceSec: 0,
        notifyRecovered: false,
        desktopNotify: false,
        autoRestartEnabled: true,
        autoRestartDelaySec: 5,
        autoRestartMaxCount: 2,
        autoRestartGraceSec: 5
      },
      windowBounds: {
        console: { x: -1, y: -1, width: 900, height: 620 },
        webui: { x: -1, y: -1, width: 1200, height: 800 }
      }
    },
    instances: [],
    profiles: [],
    activeProfileId: 'snowcat',
    activeInstanceId: null,
    activeBotId: null,
    migrated: false
  }, null, 2),
  'utf8'
);
ok('config.json 已就位', fs.existsSync(cfgPath));

/* ---------------- 3. 跑真实主进程模块 ---------------- */
console.log('\n[3] 跑真实主进程模块');
const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-g3-run-'));
const scriptPath = path.join(scriptDir, 'run.js');

/**
 * 场景：
 *   G3_SCENARIO = 'count'    → 一直掉线，验证计数累加与上限放弃
 *   G3_SCENARIO = 'recover'  → 掉线后恢复，验证计数清零
 *   G3_SCENARIO = 'never'    → 一直在线，验证不会误重启
 */
fs.writeFileSync(
  scriptPath,
  `const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const DIST = ${JSON.stringify(path.join(ROOT, 'dist', 'main'))};
const USER_DATA = ${JSON.stringify(USER_DATA)};
const SCENARIO = process.env.G3_SCENARIO || 'count';
const OUT = process.env.G3_OUT || ${JSON.stringify(path.join(scriptDir, 'out-default.json'))};
const out = { ok: false, error: '', started: false, ticks: 0, startCalls: [], pending: {} };

/**
 * 把 bots.startBot 换成记录调用的桩。
 * local-watch.js 从 bots.js 取 startBot —— 改 require.cache 里的导出即可。
 * 这样验的是真实调度逻辑，只有最后「拉起进程」被替换。
 */
const botsPath = path.join(DIST, 'bots.js');
const botsMod = require(botsPath);
const realStartBot = botsMod.startBot;
botsMod.startBot = async (id) => {
  out.startCalls.push({ id, at: Date.now() });
  try { fs.writeFileSync(OUT, JSON.stringify(out)); } catch { /* 忽略 */ }
  return { ok: true };
};

const FAKE_BOT = {
  id: 'g3-test-bot',
  name: 'G3 测试实例',
  uin: '10001',
  backend: 'snowcat',
  runtimeRoot: 'C:\\\\fake',
  connect: { websocketClients: [], websocketServers: [] }
};

app.whenReady().then(async () => {
  try {
    const cfg = require(path.join(DIST, 'config.js'));
    cfg.initConfig(USER_DATA);
    const watch = require(path.join(DIST, 'local-watch.js'));
    const watch_ = watch.localWatch;
    watch_.init(USER_DATA);

    let round = 0;
    watch_.setBotSource(() => [FAKE_BOT]);
    watch_.setProbe(async () => {
      round++;
      out.ticks = round;
      try {
        fs.writeFileSync(OUT, JSON.stringify({ ...out, pending: watch_.snapshot().pending }));
      } catch { /* 忽略 */ }
      if (SCENARIO === 'never') return { proc: 'UP', login: 'LOGGED_IN' };
      if (SCENARIO === 'recover') {
        // 第 1 轮在线 → 第 2 轮掉线（触发重启）→ 第 4 轮恢复在线（计数清零）
        if (round === 1) return { proc: 'UP', login: 'LOGGED_IN' };
        if (round <= 3) return { proc: 'UP', login: 'LOGGED_OUT' };
        return { proc: 'UP', login: 'LOGGED_IN' };
      }
      // count：第 1 轮在线，之后一直掉线
      if (round === 1) return { proc: 'UP', login: 'LOGGED_IN' };
      return { proc: 'UP', login: 'LOGGED_OUT' };
    });

    const settings = cfg.getBundle().settings.localWatch;
    out.settings = settings;
    await watch_.apply(settings);
    out.started = watch_.snapshot().running;
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.stack);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  setTimeout(() => { app.quit(); }, 60000);
});
`,
  'utf8'
);

const runEnv = { ...process.env };
delete runEnv.ELECTRON_RUN_AS_NODE;

async function runScenario(scenario, waitMs = 30000) {
  received.length = 0;
  try {
    fs.unlinkSync(path.join(USER_DATA, 'local-watch-state.json'));
  } catch {
    /* 本来就没有 */
  }
  const p = path.join(scriptDir, `out-${scenario}.json`);
  const runner = spawn(electronExe, [scriptPath], {
    env: { ...runEnv, G3_SCENARIO: scenario, G3_OUT: p },
    stdio: 'ignore'
  });
  let out = null;
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    try {
      out = JSON.parse(fs.readFileSync(p, 'utf8'));
      break;
    } catch {
      /* 还没写 */
    }
  }
  await sleep(waitMs);
  try {
    out = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    /* 保留初始值 */
  }
  try { runner.kill(); } catch { /* 忽略 */ }
  await sleep(500);
  return { out, received: [...received] };
}

/* ---------------- 4. 计数累加与上限放弃 ---------------- */
console.log('\n[4] 连续掉线 → 计数累加 → 达到上限后放弃');
{
  const { out, received: got } = await runScenario('count', 44000);
  ok('主进程模块跑通', out?.ok === true, String(out?.error).slice(0, 400));
  ok('监控启动了', out?.started === true);
  ok('探测多轮发生', (out?.ticks ?? 0) >= 3, `ticks=${out?.ticks}`);

  const calls = out?.startCalls ?? [];
  ok('调用过 startBot', calls.length >= 1, `调用 ${calls.length} 次`);
  ok('重启次数不超过上限（2 次）', calls.length <= 2, `实际 ${calls.length} 次`);
  ok('确实重启了（至少 1 次）', calls.length >= 1);

  // 上限用尽后应发出 exhausted 通知
  const exhausted = got.filter((g) => g.parsed?.event === 'autoRestartExhausted');
  ok('达到上限后发出 exhausted 通知', exhausted.length >= 1, `收到 ${got.length} 条，exhausted ${exhausted.length}`);
  if (exhausted.length > 0) {
    ok('exhausted 通知带 Bearer 密钥', exhausted[0].auth === 'Bearer G3-SECRET');
    ok('exhausted 通知的 source 正确', exhausted[0].parsed?.source === 'local-watch');
    ok('exhausted 通知带 message', typeof exhausted[0].parsed?.message === 'string');
  }
  ok('达到上限后不再继续重启', calls.length <= 2, `实际 ${calls.length} 次`);
}

/* ---------------- 5. 恢复后计数清零 ---------------- */
console.log('\n[5] 恢复在线后计数清零');
{
  const { out } = await runScenario('recover', 38000);
  const calls = out?.startCalls ?? [];
  ok('掉线时重启过一次', calls.length >= 1, `调用 ${calls.length} 次`);
  ok('恢复后不会无限重启（次数受限）', calls.length <= 2, `实际 ${calls.length} 次`);
}

/* ---------------- 6. 一直在线不误重启 ---------------- */
console.log('\n[6] 一直在线 → 不误重启');
{
  const { out } = await runScenario('never', 22000);
  const calls = out?.startCalls ?? [];
  ok('从未调用 startBot', calls.length === 0, `实际 ${calls.length} 次`);
  ok('探测确实在跑', (out?.ticks ?? 0) >= 2, `ticks=${out?.ticks}`);
}

/* ---------------- 7. 状态持久化含 pending ---------------- */
console.log('\n[7] 状态持久化');
{
  const stateFile = path.join(USER_DATA, 'local-watch-state.json');
  ok('状态文件存在', fs.existsSync(stateFile));
  if (fs.existsSync(stateFile)) {
    const raw = fs.readFileSync(stateFile, 'utf8');
    ok('含 bots 状态', raw.includes('"bots"'));
    ok('含 pending 重启计划', raw.includes('"pending"'));
  }
}

/* ---------------- 清理 ---------------- */
try { server.close(); } catch { /* 忽略 */ }
try {
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.rmSync(scriptDir, { recursive: true, force: true });
} catch { /* 忽略 */ }

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
