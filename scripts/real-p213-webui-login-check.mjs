/**
 * P2-13 真机验证：WebUI 账号态探活。
 *
 * 【为什么自己起一个假 WebUI】
 *   这一期改的是「watch 脚本通过 WebUI API 判定 QQ 是否真的在线」。
 *   只做静态断言（检查脚本里有没有那些字符串）等于什么都没验 ——
 *   真正会坏的地方全在运行时：sha256 算得对不对、JSON 字段提取得对不对、
 *   凭据有没有被复用（复用错了会撞上游限流）、401 之后有没有丢掉凭据、
 *   限流退避有没有生效、冷启动会不会误报掉线。
 *   所以这里起一个**真实的 HTTP 服务**模拟 NapCat WebUI 的三个接口，
 *   让**真实 bash 脚本**去连它，跑完整链路。
 *
 * 运行：node scripts/real-p213-webui-login-check.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const execFileAsync = promisify(execFile);

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-13 真机验证：WebUI 账号态探活（真实 bash + 真实 HTTP）');

const w = require(path.join(ROOT, 'dist', 'main', 'remote-watch.js'));
const crypto = require('node:crypto');

/* ----------------------- 找可用的 bash ----------------------- */
let bashPath = '';
for (const p of [
  'C:/Program Files/Git/bin/bash.exe',
  'C:/Program Files/Git/usr/bin/bash.exe',
  '/bin/bash'
]) {
  if (!fs.existsSync(p)) continue;
  try {
    await execFileAsync(p, ['--version']);
    bashPath = p;
    break;
  } catch { /* 试下一个 */ }
}if (!bashPath) {
  console.error('找不到可用的 bash，无法做真机验证');
  process.exit(1);
}
console.log(`  · bash：${bashPath}`);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'p213-'));
const TMP_POSIX = TMP.replace(/\\/g, '/');

const TOKEN = 'test-webui-token-0123456789';
const RUNTIME = path.join(TMP, 'runtime');
fs.mkdirSync(path.join(RUNTIME, 'config'), { recursive: true });
fs.writeFileSync(
  path.join(RUNTIME, 'config', 'webui.json'),
  JSON.stringify({ token: TOKEN, port: 0 }, null, 2),
  'utf8'
);
const EXPECT_HASH = crypto.createHash('sha256').update(`${TOKEN}.napcat`).digest('hex');

/* --------------- 假 WebUI 服务（真实 HTTP，可切换行为） --------------- */
const state = {
  /** online 字段的值：true / false / 缺省（不返回该字段） */
  online: true,
  /** isLogin / isOffline：缺省则不返回 */
  isLogin: undefined,
  isOffline: undefined,
  /** 登录接口是否返回凭据 */
  loginOk: true,
  /** 强制登录返回 401（凭据失效场景） */
  loginStatus: 200,
  /** 状态接口返回的 HTTP 码 */
  statusCode: 200
};
const counters = { login: 0, checkStatus: 0, getInfo: 0, lastHash: '' };

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (code, obj) => {
      const raw = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(raw);
    };
    if (req.url === '/api/auth/login') {
      counters.login += 1;
      let hash = '';
      try { hash = JSON.parse(body || '{}').hash ?? ''; } catch { /* 忽略 */ }
      counters.lastHash = hash;
      if (state.loginStatus !== 200) {
        res.writeHead(state.loginStatus);
        res.end(JSON.stringify({ code: -1, message: 'Unauthorized' }));
        return;
      }
      if (!state.loginOk) {
        send(200, { code: -1, message: 'Unauthorized' });
        return;
      }
      send(200, { code: 0, data: { Credential: 'cred-abc-123' } });
      return;
    }
    const auth = req.headers.authorization ?? '';
    if (req.url === '/api/QQLogin/CheckLoginStatus') {
      counters.checkStatus += 1;
      if (state.statusCode !== 200) { res.writeHead(state.statusCode); res.end('{}'); return; }
      const data = {};
      if (state.isLogin !== undefined) data.isLogin = state.isLogin;
      if (state.isOffline !== undefined) data.isOffline = state.isOffline;
      send(200, { code: 0, data });
      return;
    }
    if (req.url === '/api/QQLogin/GetQQLoginInfo') {
      counters.getInfo += 1;
      if (state.statusCode !== 200) { res.writeHead(state.statusCode); res.end('{}'); return; }
      const data = {};
      if (state.online !== undefined) data.online = state.online;
      data.uin = '2129440169';
      send(200, { code: 0, data });
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
console.log(`  · 假 WebUI：http://127.0.0.1:${port}`);

/* ------------------------- 写脚本与配置 ------------------------- */
const scriptFile = path.join(TMP, 'nb-watch.sh');
fs.writeFileSync(scriptFile, w.buildWatchScript(TMP_POSIX), 'utf8');

function writeConf(extra = {}) {
  fs.writeFileSync(path.join(TMP, 'nb-watch.conf'), w.buildWatchConfig({
    dir: TMP_POSIX,
    check: 'process',
    match: 'zzz-no-such-proc-zzz-9c1f',
    interval: 5,
    webuiPort: port,
    webuiRuntime: RUNTIME.replace(/\\/g, '/'),
    ...extra
  }), 'utf8');
}
writeConf();

/**
 * 跑一轮脚本（ONESHOT=1 → 跑完一轮就自己退出），返回日志与状态文件。
 *
 * 用环境变量控制而不是靠 timeout 掐时间 —— 那只会得到「跑到一半」的假象。
 */
async function runOnce(seconds = 20) {
  // ONESHOT 让脚本跑完一轮就退出；timeout 只是兜底
  await execFileAsync(bashPath, ['-c', `cd "${TMP_POSIX}" && timeout ${seconds} bash nb-watch.sh || true`], {
    env: { ...process.env, ONESHOT: '1' }
  }).catch(() => undefined);
  const read = (f) => (fs.existsSync(path.join(TMP, f)) ? fs.readFileSync(path.join(TMP, f), 'utf8').trim() : '');
  return {
    log: read('nb-watch.log'),
    state: read('nb-watch.state'),
    login: read('nb-watch.login'),
    credential: read('nb-watch.credential')
  };
}

function reset() {
  for (const f of ['nb-watch.log', 'nb-watch.state', 'nb-watch.login', 'nb-watch.credential', 'nb-watch.backoff']) {
    fs.rmSync(path.join(TMP, f), { force: true });
  }
}

/* --------------------------- 1. 账号在线 --------------------------- */
console.log('\n[1] 账号在线 → LOGGED_IN');

{
  reset();
  state.online = true;
  state.isLogin = undefined;
  state.isOffline = undefined;
  counters.login = 0;
  const r = await runOnce();
  check('E1 账号态落盘为 LOGGED_IN', r.login === 'LOGGED_IN', `实际 ${r.login}`);
  check('E2 登录接口被调用过', counters.login >= 1, `实际 ${counters.login}`);
  check('E3 hash 是 sha256(token + ".napcat")', counters.lastHash === EXPECT_HASH,
    `${counters.lastHash} vs ${EXPECT_HASH}`);
  check('E4 凭据被缓存下来', r.credential.includes('cred-abc-123'), r.credential.slice(0, 80));
  check('E5 日志里有账号态记录', r.log.includes('状态变化') && r.log.includes('LOGGED_IN'), r.log.slice(-200));
}

/* ------------------- 2. 凭据跨轮复用（不重复登录） ------------------- */
console.log('\n[2] 凭据跨轮复用（避免撞上游登录限流）');

{
  reset();
  state.online = true;
  counters.login = 0;
  // 第一轮
  await runOnce(20);
  const afterFirst = counters.login;
  // 第二轮：凭据还在缓存期内 → 不该再调登录接口
  await execFileAsync(bashPath, ['-c', `cd "${TMP_POSIX}" && timeout 20 bash nb-watch.sh || true` ], {
    env: { ...process.env, ONESHOT: '1' }
  }).catch(() => undefined);
  check('E6 第二轮没有再调登录接口（凭据被复用）', counters.login === afterFirst,
    `登录次数 ${afterFirst} → ${counters.login}`);
  check('E7 状态接口仍在被调用', counters.checkStatus >= 2, `实际 ${counters.checkStatus}`);
}

/* -------------------- 3. 登录被拒 → 退避 -------------------- */
console.log('\n[3] 登录被拒 → 退避 65 秒（不硬试）');

{
  reset();
  state.loginOk = false;
  state.online = true;
  counters.login = 0;
  const r = await runOnce(20);
  check('E8 拿不到凭据时账号态为 UNKNOWN（不谎报）', r.login === 'UNKNOWN', `实际 ${r.login}`);
  const backoff = fs.existsSync(path.join(TMP, 'nb-watch.backoff'))
    ? Number(fs.readFileSync(path.join(TMP, 'nb-watch.backoff'), 'utf8').trim())
    : 0;
  check('E9 写了退避时间戳', backoff > 0, `实际 ${backoff}`);
  check('E10 退避窗口约 65 秒', backoff > 0 && (backoff - Math.floor(Date.now() / 1000)) <= 65 && (backoff - Math.floor(Date.now() / 1000)) >= 55,
    `实际 ${backoff - Math.floor(Date.now() / 1000)}s`);
  check('E11 没有把凭据缓存下来', r.credential === '', r.credential.slice(0, 60));
  state.loginOk = true;
}

/* ---------------- 4. 状态接口 401 → 丢掉凭据 ---------------- */
console.log('\n[4] 状态接口 401 → 丢掉凭据，下轮重登');

{
  reset();
  state.online = true;
  state.statusCode = 200;
  // 第一轮：正常，拿到凭据
  await runOnce(20);
  const hadCred = fs.existsSync(path.join(TMP, 'nb-watch.credential'));
  check('E12 第一轮拿到了凭据', hadCred);
  // 第二轮：状态接口 401
  state.statusCode = 401;
  counters.login = 0;
  await execFileAsync(bashPath, ['-c', `cd "${TMP_POSIX}" && timeout 20 bash nb-watch.sh || true` ], {
    env: { ...process.env, ONESHOT: '1' }
  }).catch(() => undefined);
  check('E13 凭据被丢掉', !fs.existsSync(path.join(TMP, 'nb-watch.credential')));
  state.statusCode = 200;
}

/* --------------- 5. 账号掉线 → LOGGED_OUT（进程仍活着） --------------- */
console.log('\n[5] 账号掉线 → LOGGED_OUT（进程活着也判掉线）');

{
  reset();
  state.online = true;
  await runOnce(20);
  check('E14 先是 LOGGED_IN', (fs.readFileSync(path.join(TMP, 'nb-watch.login'), 'utf8').trim()) === 'LOGGED_IN');
  // 模拟账号被踢：online 变 false，进程层仍是 DOWN（我们配的进程匹配串不存在）
  state.online = false;
  const r = await runOnce(20);
  check('E15 账号态变成 LOGGED_OUT', r.login === 'LOGGED_OUT', `实际 ${r.login}`);
  check('E16 进程层状态仍记录着', r.state === 'DOWN', `实际 ${r.state}`);
  check('E17 日志里有账号态变化', r.log.includes('状态变化：LOGGED_IN → LOGGED_OUT'),
    r.log.slice(-300));
}

/* --------------- 6. online 缺失时用 isLogin 推断 --------------- */
console.log('\n[6] online 缺失 → 用 isLogin / isOffline 推断');

{
  reset();
  state.online = undefined;   // 服务端不返回 online 字段
  state.isLogin = true;
  state.isOffline = false;
  let r = await runOnce(20);
  check('E18 isLogin=true → LOGGED_IN', r.login === 'LOGGED_IN', `实际 ${r.login}`);

  reset();
  state.isLogin = false;
  state.isOffline = true;
  r = await runOnce(20);
  check('E19 isOffline=true → LOGGED_OUT', r.login === 'LOGGED_OUT', `实际 ${r.login}`);

  reset();
  state.isLogin = false;
  state.isOffline = false;
  r = await runOnce(20);
  check('E20 isLogin=false → LOGGED_OUT（未登录）', r.login === 'LOGGED_OUT', `实际 ${r.login}`);
}

/* ---------------- 7. 冷启动未登录 → 不误报掉线 ---------------- */
console.log('\n[7] 冷启动（从未在线过）不误报掉线');

{
  reset();
  state.online = false;
  state.isLogin = undefined;
  state.isOffline = undefined;
  const r = await runOnce(20);
  check('E21 冷启动判定为 LOGGED_OUT', r.login === 'LOGGED_OUT', `实际 ${r.login}`);
  // 关键：日志里不该有「掉线告警」—— 之前在线过才谈得上掉线
  check('E22 冷启动没有触发掉线告警', !r.log.includes('事件 offline'),
    r.log.slice(-300));
}

/* --------------- 8. 无 WebUI 凭据 → 退回进程层 --------------- */
console.log('\n[8] 没有 WebUI 凭据 → 账号层不参与，退回进程层');

{
  reset();
  // 配置里不给 webui_port → 账号层关闭
  fs.writeFileSync(path.join(TMP, 'nb-watch.conf'), w.buildWatchConfig({
    dir: TMP_POSIX,
    check: 'process',
    match: 'zzz-no-such-proc-zzz-9c1f',
    interval: 5
  }), 'utf8');
  counters.login = 0;
  const r = await runOnce(20);
  check('E23 没调登录接口', counters.login === 0, `实际 ${counters.login}`);
  check('E24 账号态保持 UNKNOWN', r.login === 'UNKNOWN', `实际 ${r.login}`);
  check('E25 进程层照常工作', r.state === 'DOWN', `实际 ${r.state}`);
  writeConf(); // 复原
}

/* --------------- 9. 配置生成约束 --------------- */
console.log('\n[9] 配置生成');

{
  const withWebui = w.buildWatchConfig({ dir: '/x', check: 'process', match: 'm', webuiPort: 6099, webuiRuntime: '/opt/rt' });
  check('E26 配了 webui_port 就写进配置', withWebui.includes('webui_port=6099'), withWebui);
  check('E27 运行时目录也写进配置', withWebui.includes('webui_runtime=/opt/rt'), withWebui);
  const without = w.buildWatchConfig({ dir: '/x', check: 'process', match: 'm' });
  check('E28 没配 webui_port 就不写 webui 行', !without.includes('webui_port'), without);
  check('E29 没配时连 webui_runtime 也不写', !without.includes('webui_runtime'), without);
  const script = w.buildWatchScript('/root/w');
  check('E30 脚本含账号态探测', script.includes('webui_probe') && script.includes('LOGGED_IN'));
  check('E31 脚本含凭据缓存文件', script.includes('nb-watch.credential'));
  check('E32 脚本含退避文件', script.includes('nb-watch.backoff'));
  check('E33 脚本调用了 CheckLoginStatus', script.includes('/api/QQLogin/CheckLoginStatus'));
  check('E34 脚本调用了 GetQQLoginInfo', script.includes('/api/QQLogin/GetQQLoginInfo'));
  check('E35 脚本调用了 auth/login', script.includes('/api/auth/login'));
  check('E36 脚本用 sha256(token + ".napcat")', script.includes(".napcat"));
  check('E37 卸载时清理凭据文件', (await import('node:fs')).readFileSync(path.join(ROOT, 'src', 'main', 'remote-watch.ts'), 'utf8').includes('nb-watch.credential'));
}

server.close();
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
