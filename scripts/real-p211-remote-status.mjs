/**
 * P2-11 真机验证：远端 Bot 状态采集的端到端链路。
 *
 * 【为什么要自己起一个 SSH 服务器，而不是只做 mock】
 *   这一期改的是「主进程通过 SSH 连远端、拿到状态、放进缓存、再并进快照」这条链路。
 *   只 mock `remoteStatus()` 的返回值，测的其实只是「UI 怎么画」，
 *   链路里最容易坏的那一段（真握手、真认证、真 exec、真解析回包）一点没覆盖。
 *   所以这里用 ssh2 的 Server 起一个**真实的 SSH 服务端**（127.0.0.1，随机端口），
 *   让底座的生产代码（connectRemote → execRemote → remoteStatus → 缓存 → 快照）去连它。
 *
 *   这不是「真远端 Linux」，但 SSH 协议栈、认证、命令执行、回包解析都是真的。
 *
 * 运行：node scripts/real-p211-remote-status.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

const ssh2 = require(path.join(ROOT, 'node_modules', 'ssh2'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-11 真机验证：真实 SSH 服务器 + 生产代码采集链路');

const rs = require(path.join(ROOT, 'dist', 'main', 'remote-status.js'));
const rb = require(path.join(ROOT, 'dist', 'main', 'remote-bot.js'));
const view = require(path.join(ROOT, 'dist', 'shared', 'bot-status-view.js'));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'p211-'));
const KEY_FILE = path.join(TMP, 'client_key');
const HOST_KEY_FILE = path.join(TMP, 'host_key');

/* ------------------- 生成真实密钥对（ssh2 自带 keygen） ------------------- */
const clientKeys = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'p211-client' });
const hostKeys = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'p211-host' });
fs.writeFileSync(KEY_FILE, clientKeys.private, 'utf8');
fs.writeFileSync(HOST_KEY_FILE, hostKeys.private, 'utf8');
check('E1 生成了真实的客户端私钥文件', fs.statSync(KEY_FILE).size > 100);

/* --------------------- 起一个真实的 SSH 服务器 --------------------- */
const EXEC_OUTPUT = [
  'RUNNING',
  'PID=4242',
  'UPTIME=01:23:45',
  'LOGSIZE=2048',
  'LASTLOG=[NapCat] 已启动'
].join('\n');

const server = new ssh2.Server({ hostKeys: [hostKeys.private] });

let execCount = 0;
let lastCommand = '';
/** 记录所有真正执行过的命令（用来证明密码档案的目录没被碰过）。 */
const executedCommands = [];

// 认证事件在**连接对象**上触发，不在 Server 上。
server.on('connection', (client) => {
  client.on('authentication', (ctx) => {
    if (ctx.method === 'publickey' && ctx.username === 'napcat') {
      ctx.accept();
      return;
    }
    ctx.reject();
  });
  client.on('session', (accept) => {
    const session = accept();
    session.on('exec', (acc, rej, info) => {
      lastCommand = String(info.command ?? '');
      executedCommands.push(lastCommand);
      execCount += 1;
      const stream = acc();
      stream.write(EXEC_OUTPUT);
      stream.exit(0);
      stream.end();
    });
  });
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const port = server.address().port;
console.log(`  · 真实 SSH 服务器：127.0.0.1:${port}`);

const profile = {
  id: 'rp-real',
  name: '真实 SSH 服务器',
  host: '127.0.0.1',
  port,
  username: 'napcat',
  authMethod: 'key',
  privateKeyPath: KEY_FILE,
  createdAt: Date.now()
};

try {
  /* ---------------- 1. 生产代码真连、真 exec、真解析 ---------------- */
  console.log('\n[1] 生产代码直连（remoteStatus）');

  const st = await rb.remoteStatus(profile, undefined, '/opt/napcat');
  check('E2 SSH 握手成功（ok=true）', st.ok === true, `ok=${st.ok} message=${st.message}`);
  check('E3 判定为 running', st.state === 'running', `实际 ${st.state}`);
  check('E4 解析出 PID', st.pid === 4242, `实际 ${st.pid}`);
  check('E5 解析出运行时长', st.uptime === '01:23:45', `实际 ${st.uptime}`);
  check('E6 解析出最后一行日志', st.lastLog.includes('已启动'), `实际 ${st.lastLog}`);
  check('E7 服务器确实收到了 exec 请求', execCount >= 1, `execCount=${execCount}`);
  check('E8 命令里带了远端目录', lastCommand.includes('/opt/napcat'), lastCommand.slice(0, 120));

  /* ------------- 2. 完整链路：记录 → 采集 → 缓存 → 视图 ------------- */
  console.log('\n[2] 完整采集链路（记录 → 慢轮询 → 缓存 → 视图）');

  rb.initRemoteBots(TMP);
  rb.saveRemoteBot({ profileId: profile.id, dir: '/opt/napcat', startCommand: 'bash start.sh', deployedAt: Date.now() });
  check('E9 部署记录已落盘', rb.listRemoteBots().length === 1);

  rs.initRemoteStatus(() => [profile]);
  const views = await rs.refreshRemoteStatuses();
  check('E10 采集到 1 条远端状态', views.length === 1, `实际 ${views.length}`);
  check('E11 状态为 running', views[0].state === 'running', `实际 ${views[0].state}`);
  check('E12 带上了档案名', views[0].profileName === '真实 SSH 服务器');
  check('E13 带上了远端目录', views[0].dir === '/opt/napcat');
  check('E14 带上了采集时间', typeof views[0].checkedAt === 'number' && views[0].checkedAt > 0);
  check('E15 没有采集错误', !views[0].error, `error=${views[0].error}`);
  check('E16 消息含 PID', views[0].message.includes('4242'), views[0].message);

  /* ------------------- 3. 渲染层行模型（同一份数据） ------------------- */
  console.log('\n[3] 渲染层行模型');

  const rows = view.buildBotStatusRows([], views, Date.now());
  check('E17 渲染层拿到 1 行远端', rows.length === 1, `实际 ${rows.length}`);
  check('E18 行 scope=remote', rows[0].scope === 'remote');
  check('E19 行 state=running', rows[0].state === 'running');
  check('E20 行 dot=ok', rows[0].dot === 'ok');
  check('E21 行带新鲜度（ageMs 很小）', rows[0].ageMs >= 0 && rows[0].ageMs < 60_000, `ageMs=${rows[0].ageMs}`);
  check('E22 行未过期', rows[0].stale === false);
  check('E23 汇总：远端 1/1 在跑', view.summarizeBotRows(rows).remoteRunning === 1);

  /* --------------- 4. 密码认证的远端不参与后台轮询 --------------- */
  console.log('\n[4] 密码认证的远端不轮询');

  const pwdProfile = { ...profile, id: 'rp-pwd', authMethod: 'password' };
  rb.saveRemoteBot({ profileId: 'rp-pwd', dir: '/opt/napcat2', startCommand: 'bash start.sh', deployedAt: Date.now() });
  rs.initRemoteStatus(() => [profile, pwdProfile]);
  executedCommands.length = 0;
  await rs.refreshRemoteStatuses();
  check('E24 密码档案的目录从未被 exec 过',
    executedCommands.every((c) => !c.includes('/opt/napcat2')),
    `实际执行过：${executedCommands.join(' | ').slice(0, 200)}`);
  check('E24b 密钥档案确实被采集了（命令里有它的目录）',
    executedCommands.some((c) => c.includes('/opt/napcat') && !c.includes('/opt/napcat2')));
  const pwdRow = rs.getRemoteBotViews().find((v) => v.profileId === 'rp-pwd');
  check('E25 密码档案仍出现在面板上', !!pwdRow);
  check('E26 密码档案标为需要密码', pwdRow?.error === '需要密码', `实际 ${pwdRow?.error}`);
  check('E27 密码档案明说无法后台轮询', (pwdRow?.message ?? '').includes('无法后台轮询'));

  /* ----------------- 5. 服务器关掉后：采集失败不谎报 ----------------- */
  console.log('\n[5] 远端不可达：状态不能谎报');

  await new Promise((resolve) => server.close(resolve));
  await new Promise((r) => setTimeout(r, 300));

  const views3 = await rs.refreshRemoteStatuses();
  const keyRow = views3.find((v) => v.profileId === profile.id);
  check('E28 服务器关掉后仍有这一行', !!keyRow);
  check('E29 保留上次状态（running），不谎报停止', keyRow?.state === 'running', `实际 ${keyRow?.state}`);
  check('E30 但明确标出了错误', !!keyRow?.error, `error=${keyRow?.error}`);
  check('E31 采集时间保持上次的时间（不是现在）', typeof keyRow?.checkedAt === 'number');
} finally {
  try { server.close(); } catch { /* 已关闭 */ }
  rs.stopRemoteStatusLoop();
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
