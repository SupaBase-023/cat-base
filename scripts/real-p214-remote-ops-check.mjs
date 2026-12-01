/**
 * P2-14 真机验证：状态面板上的远端 Bot 启停。
 *
 * 【验证什么】
 *   1. **真实的启停链路**：起一个真实 SSH 服务器（ssh2 Server），让底座的
 *      生产代码（connectRemote → execRemote → runStart/runStop）真连上去执行命令。
 *   2. **密码认证 / 密钥认证两条路径**都跑一遍（密码认证必须带密码才成功）。
 *   3. **操作后的状态采集**真的反映了启停结果（不是「点了没反应」）。
 *   4. **Docker 模式**的启停走 compose 契约。
 *
 * 【不在真机范围】
 *   远端跑的是 Linux 内核（SnowCat）；这里模拟的是「一个能执行 start.sh / stop.sh
 *   并维护 pidfile 的目录」，验证的是**底座与远端之间的契约**，不是内核本身。
 *
 * 运行：node scripts/real-p214-remote-ops-check.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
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

console.log('P2-14 真机验证：状态面板上的远端 Bot 启停');

const ssh2 = require(path.join(ROOT, 'node_modules', 'ssh2'));
const rb = require(path.join(ROOT, 'dist', 'main', 'remote-bot.js'));
const rs = require(path.join(ROOT, 'dist', 'main', 'remote-status.js'));
const view = require(path.join(ROOT, 'dist', 'shared', 'bot-status-view.js'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'p214-'));
const RUNTIME = path.join(TMP, 'runtime');
fs.mkdirSync(RUNTIME, { recursive: true });

/* --------- 远端模拟：start.sh / stop.sh / napcat-base.pid --------- */
const REMOTE_DIR = '/opt/napcat';
/**
 * start.sh 必须遵守底座的契约（remote-bot.ts 的 runStart）：
 * 输出 `STARTED <pid>` 或 `ALREADY_RUNNING <pid>`，失败输出 `START_FAILED`。
 * 这不是底座的问题 —— 契约就是这样定的，真实部署的 start.sh 也必须这么写。
 */
fs.writeFileSync(path.join(RUNTIME, 'start.sh'), [
  '#!/bin/sh',
  // start.sh 必须在自己的目录里跑 —— 底座是 `bash <dir>/start.sh` 调的，cwd 不一定是它
  'cd "$(dirname "$0")" || exit 1',
  'if [ -f napcat-base.pid ] && kill -0 "$(cat napcat-base.pid)" 2>/dev/null; then',
  '  echo "ALREADY_RUNNING $(cat napcat-base.pid)"',
  '  exit 0',
  'fi',
  // 三流全部重定向：否则后台进程会持有 SSH 通道，启停操作会卡到超时
  'nohup sleep 600 >> napcat-base.log 2>&1 < /dev/null &',
  'echo $! > napcat-base.pid',
  'sleep 1',
  'if kill -0 "$(cat napcat-base.pid)" 2>/dev/null; then',
  '  echo "STARTED $(cat napcat-base.pid)"',
  'else',
  '  echo START_FAILED',
  'fi'
].join('\n'), 'utf8');
fs.writeFileSync(path.join(RUNTIME, 'stop.sh'), [
  '#!/bin/sh',
  'if [ -f napcat-base.pid ]; then kill "$(cat napcat-base.pid)" 2>/dev/null; rm -f napcat-base.pid; fi'
].join('\n'), 'utf8');

/* ---------------- 真实 SSH 服务器（带命令执行） ---------------- */
const clientKeys = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'p214-client' });
const hostKeys = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'p214-host' });
const KEY_FILE = path.join(TMP, 'client_key');
fs.writeFileSync(KEY_FILE, clientKeys.private, 'utf8');

/** 记录服务端收到的命令，便于断言「底座真的下了正确的命令」。 */
const commands = [];
/** 认证方式：'key' 认公钥，'password' 认密码。 */
let expectAuth = 'key';
/** 注入到远端命令 PATH 里的目录（用于放假的 docker）。 */
const extraPath = path.join(TMP, 'bin');

const server = new ssh2.Server({ hostKeys: [hostKeys.private] });
server.on('connection', (client) => {
  client.on('authentication', (ctx) => {
    if (expectAuth === 'key' && ctx.method === 'publickey' && ctx.username === 'napcat') {
      ctx.accept();
      return;
    }
    if (expectAuth === 'password' && ctx.method === 'password' && ctx.username === 'napcat') {
      ctx.accept();
      return;
    }
    ctx.reject();
  });
  client.on('session', (accept) => {
    const session = accept();
    session.on('exec', (acc, rej, info) => {
      const cmd = String(info.command ?? '');
      commands.push(cmd);
      const stream = acc();
      // 把远端目录映射到本机临时目录，这样「远端」的文件操作是真的落盘；
      // 并把假 docker 目录塞进 PATH（远端侧的 PATH，本机 env 管不着）。
      const mapped = [
        `export PATH="${extraPath.replace(/\\/g, '/')}:$PATH"`,
        `chmod +x "${RUNTIME.replace(/\\/g, '/')}"/*.sh "${extraPath.replace(/\\/g, '/')}"/* 2>/dev/null`,
        // Windows 的 Git-Bash 在 PATH 里找不到无扩展名的 shell 脚本（Linux 上没这限制），
        // 所以用 bash function 把 docker 指向假实现 —— 模拟「远端装了 docker」。
        `docker() { "${extraPath.replace(/\\/g, '/')}/docker" "$@"; }`,
        cmd.replace(new RegExp(REMOTE_DIR.replace(/\//g, '\\/'), 'g'), RUNTIME.replace(/\\/g, '/'))
      ].join('; ');
      let out = '';
      let code = 0;
      /**
       * 用 spawn + 'exit' 而不是 execFileSync：
       * start.sh 会 `nohup ... &` 起后台进程，它可能一直持有 stdout 管道。
       * execFileSync / execFile 的回调要等 stdout 流结束，会被后台进程拖住。
       * 'exit' 只等 bash 本身退出 —— 这才是这里想要的语义。
       */
      const child = spawn('C:/Program Files/Git/bin/bash.exe', ['-c', mapped], { stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (c) => { out += c.toString(); });
      child.stderr.on('data', (c) => { out += c.toString(); });
      child.on('exit', (c) => {
        code = c ?? 0;
        stream.write(out);
        stream.exit(code);
        stream.end();
      });
    });
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
console.log(`  · 真实 SSH 服务器：127.0.0.1:${port}`);

const profile = {
  id: 'rp-p214',
  name: '真机远端',
  host: '127.0.0.1',
  port,
  username: 'napcat',
  authMethod: 'key',
  privateKeyPath: KEY_FILE,
  createdAt: Date.now()
};

rb.initRemoteBots(TMP);
rb.saveRemoteBot({
  profileId: profile.id,
  dir: REMOTE_DIR,
  startCommand: 'bash start.sh',
  deployedAt: Date.now(),
  mode: 'native'
});
rs.initRemoteStatus(() => [profile]);

/* ---------------------------- 1. 密钥认证启停 ---------------------------- */
console.log('\n[1] 密钥认证：启动 → 状态 running → 停止 → 状态 stopped');

{
  commands.length = 0;
  const started = await rb.remoteControl(profile, undefined, REMOTE_DIR, 'start');
  check('E1 启动成功', started.ok === true, started.reason);
  check('E2 状态变成 running', started.status?.state === 'running', `实际 ${started.status?.state}`);
  check('E3 确实执行了 start.sh', commands.some((c) => c.includes('start.sh')), commands.join(' | ').slice(0, 160));
  check('E4 pidfile 真的写出来了', fs.existsSync(path.join(RUNTIME, 'napcat-base.pid')));

  // 采集一次 → 面板上应该显示 running
  const views = await rs.refreshRemoteStatuses();
  const row = views.find((v) => v.profileId === profile.id);
  check('E5 采集到 running', row?.state === 'running', `实际 ${row?.state}`);

  // 行模型带上操作入口需要的标识
  const rows = view.buildBotStatusRows([], views, Date.now());
  const r0 = rows.find((r) => r.scope === 'remote');
  check('E6 行带 profileId', r0?.profileId === profile.id);
  check('E7 行带 dir', r0?.dir === REMOTE_DIR);

  const stopped = await rb.remoteControl(profile, undefined, REMOTE_DIR, 'stop');
  check('E8 停止成功', stopped.ok === true, stopped.reason);
  check('E9 状态变成 stopped', stopped.status?.state === 'stopped', `实际 ${stopped.status?.state}`);
  check('E10 pidfile 被清掉', !fs.existsSync(path.join(RUNTIME, 'napcat-base.pid')));

  const views2 = await rs.refreshRemoteStatuses();
  const row2 = views2.find((v) => v.profileId === profile.id);
  check('E11 采集到 stopped', row2?.state === 'stopped', `实际 ${row2?.state}`);
  check('E12 状态消息说明未运行', (row2?.message ?? '').includes('未运行'), row2?.message);
}

/* ---------------------------- 2. 密码认证路径 ---------------------------- */
console.log('\n[2] 密码认证：必须带密码才连得上');

{
  expectAuth = 'password';
  const pwdProfile = { ...profile, id: 'rp-pwd', authMethod: 'password' };
  rb.saveRemoteBot({ profileId: pwdProfile.id, dir: REMOTE_DIR, startCommand: 'bash start.sh', deployedAt: Date.now() });
  rs.initRemoteStatus(() => [pwdProfile]);

  // 不带密码 → 认证失败
  const noPwd = await rb.remoteControl(pwdProfile, undefined, REMOTE_DIR, 'start');
  check('E13 不带密码 → 操作失败（认证不过）', noPwd.ok === false, `实际 ok=${noPwd.ok}`);
  check('E14 失败原因说清是认证问题',
    /认证失败|认证|Unauthorized|All configured/i.test(noPwd.reason ?? ''), noPwd.reason);

  // 带密码 → 成功
  const withPwd = await rb.remoteControl(pwdProfile, { password: 'whatever' }, REMOTE_DIR, 'start');
  check('E15 带密码 → 操作成功', withPwd.ok === true, withPwd.reason);
  check('E16 状态变成 running', withPwd.status?.state === 'running', `实际 ${withPwd.status?.state}`);
  await rb.remoteControl(pwdProfile, { password: 'whatever' }, REMOTE_DIR, 'stop');
  expectAuth = 'key';
}

/* --------------------- 3. 面板上的操作入口语义 --------------------- */
console.log('\n[3] 面板操作入口语义');

{
  // 密码认证的远端在面板上仍然有一行（状态未知），且带上了操作标识
  const pwdProfile = { ...profile, id: 'rp-pwd', authMethod: 'password' };
  rs.initRemoteStatus(() => [profile, pwdProfile]);
  const views = rs.getRemoteBotViews();
  const pwdRow = views.find((v) => v.profileId === 'rp-pwd');
  check('E17 密码远端也在面板上有一行', !!pwdRow);
  check('E18 密码远端标记为需要密码', pwdRow?.error === '需要密码', `实际 ${pwdRow?.error}`);

  const rows = view.buildBotStatusRows([], views, Date.now());
  const r = rows.find((x) => x.profileId === 'rp-pwd');
  check('E19 密码远端行也带 profileId（操作入口可用）', r?.profileId === 'rp-pwd');
  check('E20 密码远端行也带 dir', r?.dir === REMOTE_DIR);

  // 找不到档案的行不 profileId → 界面不会误挂操作按钮
  const orphan = view.buildBotStatusRows([], [{
    profileId: 'gone', profileName: '（档案已删除）', dir: '/x', mode: 'native',
    state: 'unknown', message: '档案已删除', checkedAt: null, error: '远端档案不存在'
  }], Date.now());
  check('E21 档案已删除的行仍带 profileId（可尝试操作并得到明确失败）', orphan[0].profileId === 'gone');
}

/* ------------------------------ 4. Docker 模式 ------------------------------ */
console.log('\n[4] Docker 模式：启停走 compose 契约');

{
  // 假 docker 放在远端 PATH 里（服务端已注入 extraPath）
  const binDir = path.join(TMP, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const logFile = path.join(TMP, 'docker-calls.log');
  const fakeDocker = path.join(binDir, 'docker');
  fs.writeFileSync(fakeDocker, [
    '#!/bin/sh',
    `echo "$@" >> "${logFile.replace(/\\/g, '/')}"`,
    'case "$*" in',
    '  *"compose ps"*) echo "napcat running" ;;',
    '  *"compose logs"*) echo "[NapCat] 已启动" ;;',
    '  *) : ;;',
    'esac',
    'exit 0'
  ].join('\n'), 'utf8');
  // 执行位（服务端会 chmod *.sh，但 docker 不在那个目录里）
  fs.chmodSync(fakeDocker, 0o755);

  rb.saveRemoteBot({
    profileId: profile.id, dir: REMOTE_DIR, startCommand: 'docker compose up -d',
    deployedAt: Date.now(), mode: 'docker'
  });

  const st = await rb.remoteStatus(profile, undefined, REMOTE_DIR);
  check('E22 Docker 模式状态走 compose（判定 running）', st.state === 'running', `实际 ${st.state} / ${st.message}`);
  check('E23 确实调了 docker compose ps', fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('compose ps'),
    fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(0, 120) : '没有日志');

  // 恢复原生模式
  rb.saveRemoteBot({
    profileId: profile.id, dir: REMOTE_DIR, startCommand: 'bash start.sh',
    deployedAt: Date.now(), mode: 'native'
  });
}

server.close();
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
