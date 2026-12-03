/**
 * G-2 真机验证：跑**真实的主进程模块**，验证「探测 → 边沿 → 防抖 → 投递」全链路。
 *
 * ## 为什么用注入接缝
 * 边沿判定需要**前后两轮**的真实状态（`LOGGED_IN → LOGGED_OUT`）。
 * 真机上没有真的 QQ 实例在跑，硬造只能靠改状态文件 —— 但那样验不到
 * 「定时器真的在跑」「探测真的被调用」「投递真的发出去了」这些关键环节。
 *
 * `LocalWatch` 因此留了两个测试接缝（`setBotSource` / `setProbe`），
 * 生产路径永远走默认值（`listBots` + 真实 HTTP 探活）。
 * 这里注入假的来构造状态，验的仍然是**真实的边沿、防抖、定时器与投递代码**。
 *
 * ## 验什么
 *   1. 监控能启动（定时器真的在跑）
 *   2. `LOGGED_IN → LOGGED_OUT` 触发掉线通知并投递到 webhook
 *   3. payload 格式正确（event / source / bot / message / host）
 *   4. Bearer 密钥带上
 *   5. **防抖真的生效**（窗口内第二次掉线不重复投递）
 *   6. 恢复通知按设置发/不发
 *   7. 配置落盘，且 webhook 密钥**加密**（G-1 的加解密在真实链路上生效）
 *
 * 用法：node scripts/real-p2-19-local-watch-check.mjs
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

console.log('\n=== G-2 本地掉线监控真机验证 ===\n');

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
    received.push({ url: req.url, method: req.method, auth: req.headers.authorization, body, parsed });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const hookPort = server.address().port;
const hookUrl = `http://127.0.0.1:${hookPort}/hook`;
console.log(`  webhook 接收端：${hookUrl}`);

/* ---------------- 2. 准备用户目录与配置 ---------------- */
console.log('\n[2] 准备用户目录与配置');
const USER_DATA = path.join(os.tmpdir(), `snowcat-g2-${Date.now()}`);
fs.mkdirSync(USER_DATA, { recursive: true });

const CONFIG = {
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
      webhookSecret: 'G2-SECRET',
      intervalSec: 5,
      debounceSec: 0,
      notifyRecovered: false,
      desktopNotify: false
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
};
const cfgPath = path.join(USER_DATA, 'config.json');
fs.writeFileSync(cfgPath, JSON.stringify(CONFIG, null, 2), 'utf8');
ok('config.json 已就位', fs.existsSync(cfgPath));

/* ---------------- 3. 跑真实主进程模块 ---------------- */
console.log('\n[3] 跑真实主进程模块');
const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-g2-run-'));
const scriptPath = path.join(scriptDir, 'run.js');
const outPath = path.join(scriptDir, 'out.json');

/**
 * 注入的场景由环境变量传入：
 *   G2_SCENARIO = 'offline'  → 第一轮在线，第二轮掉线
 *   G2_SCENARIO = 'debounce' → 第一轮在线，第二轮掉线，第三轮再掉线（验证防抖）
 *   G2_SCENARIO = 'recover'  → 第一轮在线，第二轮掉线，第三轮恢复
 */
fs.writeFileSync(
  scriptPath,
  `const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const DIST = ${JSON.stringify(path.join(ROOT, 'dist', 'main'))};
const USER_DATA = ${JSON.stringify(USER_DATA)};
const SCENARIO = process.env.G2_SCENARIO || 'offline';
const OUT = process.env.G2_OUT || ${JSON.stringify(path.join(scriptDir, 'out-default.json'))};
const out = { ok: false, error: '', started: false, ticks: 0, deliveries: [] };

const FAKE_BOT = {
  id: 'g2-test-bot',
  name: 'G2 测试实例',
  uin: '10001',
  backend: 'snowcat',
  runtimeRoot: 'C:\\\\fake',
  connect: { websocketClients: [], websocketServers: [] }
};

app.whenReady().then(async () => {
  try {
    const cfg = require(path.join(DIST, 'config.js'));
    cfg.initConfig(USER_DATA);
    const watchMod = require(path.join(DIST, 'local-watch.js'));
    const watch = watchMod.localWatch;
    watch.init(USER_DATA);

    // 注入测试接缝：固定一个 Bot，模拟状态序列
    let round = 0;
    watch.setBotSource(() => [FAKE_BOT]);
    watch.setProbe(async () => {
      round++;
      out.ticks = round;
      // 每次探测都刷新结果文件 —— 否则外部只能看到启动时的快照
      try { fs.writeFileSync(OUT, JSON.stringify(out)); } catch { /* 忽略 */ }
      if (SCENARIO === 'recover') {
        if (round === 1) return { proc: 'UP', login: 'LOGGED_IN' };
        if (round === 2) return { proc: 'UP', login: 'LOGGED_OUT' };
        return { proc: 'UP', login: 'LOGGED_IN' };
      }
      if (SCENARIO === 'debounce') {
        /**
         * 连续两次**独立**的掉线：IN → OUT（发）→ IN（恢复）→ OUT（应被防抖拦下）。
         * 只写 IN → OUT → OUT 测不到防抖 —— 第三轮 prev 与 cur 都是 OUT，没有边沿。
         */
        if (round === 1) return { proc: 'UP', login: 'LOGGED_IN' };
        if (round === 2) return { proc: 'UP', login: 'LOGGED_OUT' };
        if (round === 3) return { proc: 'UP', login: 'LOGGED_IN' };
        return { proc: 'UP', login: 'LOGGED_OUT' };
      }
      // offline
      if (round === 1) return { proc: 'UP', login: 'LOGGED_IN' };
      return { proc: 'UP', login: 'LOGGED_OUT' };
    });

    const settings = cfg.getBundle().settings.localWatch;
    out.settings = settings;
    out.secretInMemory = settings.webhookSecret;

    /**
     * 走一次「用户改设置」的路径 → 触发 persist → 验证落盘时密钥被加密。
     * （启动本身不会重写 config.json —— 只有 saveSettings 才写盘。）
     */
    cfg.saveSettings({ localWatch: { ...settings, intervalSec: 5 } });

    await watch.apply(settings);
    out.started = watch.snapshot().running;
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.stack);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  // 留够时间让定时器跑几轮
  setTimeout(() => { app.quit(); }, 32000);
});
`,
  'utf8'
);

const runEnv = { ...process.env };
delete runEnv.ELECTRON_RUN_AS_NODE;

/** 跑一个场景，返回 { out, received }。 */
async function runScenario(scenario, env = {}) {
  received.length = 0;
  // 清掉上一个场景留下的状态 —— 否则它的 lastNotifyAt 会落在防抖窗口里，
  // 把本场景的第一次投递也拦掉（防抖是对的，是场景被污染了）。
  try {
    fs.unlinkSync(path.join(USER_DATA, 'local-watch-state.json'));
  } catch {
    /* 本来就没有 */
  }
  const p = path.join(scriptDir, `out-${scenario}.json`);
  const runner = spawn(electronExe, [scriptPath], {
    env: { ...runEnv, G2_SCENARIO: scenario, G2_OUT: p, ...env },
    stdio: 'ignore'
  });
  // 等脚本写出初始结果
  let out = null;
  for (let i = 0; i < 15; i++) {
    await sleep(500);
    try {
      out = JSON.parse(fs.readFileSync(p, 'utf8'));
      break;
    } catch {
      /* 还没写 */
    }
  }
  // 再等几轮探测
  await sleep(34000); // 4 轮 × 5 秒间隔 + 余量（负载高时会少跑一轮）
  // **重新读一次** —— 结果文件每次探测都会刷新，只读启动那份会漏掉后续轮次
  try {
    out = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    /* 保留初始值 */
  }
  try { runner.kill(); } catch { /* 忽略 */ }
  await sleep(500);
  return { out, received: [...received] };
}

/* ---------------- 4. 掉线边沿 ---------------- */
console.log('\n[4] 掉线边沿 → webhook 投递');
{
  const { out, received: got } = await runScenario('offline');
  ok('主进程模块跑通', out?.ok === true, String(out?.error).slice(0, 400));
  ok('监控启动了（定时器在跑）', out?.started === true);
  ok('探测被调用了多轮', (out?.ticks ?? 0) >= 2, `ticks=${out?.ticks}`);
  ok('内存里的密钥是明文', out?.secretInMemory === 'G2-SECRET', String(out?.secretInMemory));
  ok('产生了投递', got.length >= 1, `收到 ${got.length} 条`);

  if (got.length > 0) {
    const evt = got[0];
    ok('投递是 POST', evt.method === 'POST');
    ok('带 Bearer 密钥', evt.auth === 'Bearer G2-SECRET', String(evt.auth));
    ok('body 是合法 JSON', evt.parsed !== null);
    ok('event=offline', evt.parsed?.event === 'offline', String(evt.parsed?.event));
    ok('source=local-watch', evt.parsed?.source === 'local-watch');
    ok('payload 含 bot 信息', evt.parsed?.bot?.id === 'g2-test-bot');
    ok('payload 含 message', typeof evt.parsed?.message === 'string' && evt.parsed.message.length > 0);
    ok('payload 含 host', typeof evt.parsed?.host === 'string');
    ok('payload 含 time', typeof evt.parsed?.time === 'string');
  }
}

/* ---------------- 5. 防抖 ---------------- */
console.log('\n[5] 防抖窗口内不重复投递');
{
  // 把防抖设成 300 秒后重跑同一个场景
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.settings.localWatch.debounceSec = 300;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

  const { out, received: got } = await runScenario('debounce');
  ok('防抖场景跑通', out?.ok === true, String(out?.error).slice(0, 400));
  ok('探测多轮发生', (out?.ticks ?? 0) >= 3, `ticks=${out?.ticks}`);
  ok('防抖窗口内只投递 1 次', got.length === 1, `收到 ${got.length} 条`);
}

/* ---------------- 6. 恢复通知 ---------------- */
console.log('\n[6] 恢复通知（当前设置为不发）');
{
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.settings.localWatch.debounceSec = 0;
  cfg.settings.localWatch.notifyRecovered = true;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

  const { received: got } = await runScenario('recover');
  const events = got.map((g) => g.parsed?.event);
  ok('产生了掉线事件', events.includes('offline'), JSON.stringify(events));
  ok('产生了恢复事件', events.includes('recovered'), JSON.stringify(events));
}

/* ---------------- 7. 配置落盘 + 密钥加密 ---------------- */
console.log('\n[7] 配置落盘与密钥加密');
{
  const raw = fs.readFileSync(cfgPath, 'utf8');
  ok('config.json 里有 localWatch', raw.includes('localWatch'));
  ok('webhook 地址明文可见（非凭据）', raw.includes(hookUrl));
  ok('webhook 密钥**没有**明文落盘', !raw.includes('G2-SECRET'));
  ok('webhook 密钥已加密', raw.includes('webhookSecretEnc'));
  const parsed = JSON.parse(raw);
  ok('密文字段名正确', 'webhookSecretEnc' in (parsed.settings?.localWatch ?? {}));
}

/* ---------------- 清理 ---------------- */
try {
  server.close();
} catch {
  /* 忽略 */
}
try {
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.rmSync(scriptDir, { recursive: true, force: true });
} catch {
  /* 忽略 */
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
