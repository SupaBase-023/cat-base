/**
 * 远端运行时控制自测（真机 SSH）：启动 / 状态 / 日志 / 重启 / 停止。
 *
 *   node scripts/test-remote-bot.mjs [host] [port] [user] [password]
 *
 * 用 `bash -c "echo ...; sleep 300"` 当启动命令，因此不要求远端装 Node，
 * 测的是 start.sh + pidfile + ps/kill 这一整套机制。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';
import { createWindowsZip } from './zip-native.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const host = process.argv[2] ?? '127.0.0.1';
const port = Number(process.argv[3] ?? 2222);
const user = process.argv[4] ?? 'root';
const password = process.argv[5] ?? 'napcattest';

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-remote-bot-'));
const electronStub = {
  app: {
    getPath: () => userDir,
    getName: () => 'NapCat Base',
    getVersion: () => '3.3.0',
    isPackaged: false,
    on: () => undefined,
    whenReady: () => Promise.resolve()
  }
};
const origLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const deploy = require(path.join(project, 'dist', 'main', 'remote-deploy.js'));
const bot = require(path.join(project, 'dist', 'main', 'remote-bot.js'));

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else {
    failed++;
    console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

const remoteDir = '/root/nb-bot-test';
const profile = {
  id: 'r_bot_test', name: 'WSL 测试机', host, port, username: user,
  authMethod: 'password', createdAt: Date.now()
};
const secret = { password };
const startCommand = 'bash -c "echo NAPCAT_TEST_LOG; sleep 300"';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-bot-pkg-'));
  const pkg = path.join(dir, 'NapCat.Shell');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'napcat.mjs'), "console.log('placeholder');\n");
  const zip = path.join(dir, 'pkg.zip');
  createWindowsZip(pkg, zip);
  return zip;
}

async function main() {
  console.log(`\n[1] 部署到 ${user}@${host}:${port}${remoteDir}（不启动）`);
  const dep = await deploy.deployRemote(
    profile,
    { opId: 'op_bot_1', id: profile.id, secret, archivePath: fixture(), remoteDir, start: false, startCommand },
    () => undefined,
    { cancelled: new Set() }
  );
  check('部署成功', dep.ok, dep.reason);

  console.log('\n[2] 初始状态应为未运行');
  const s0 = await bot.remoteStatus(profile, secret, remoteDir);
  check('状态查询成功', s0.ok, s0.message);
  check('未运行', s0.state === 'stopped', `${s0.state} ${s0.message}`);

  console.log('\n[3] 启动');
  const started = await bot.remoteControl(profile, secret, remoteDir, 'start');
  check('启动成功', started.ok, started.reason);
  check('拿到 PID', typeof started.status?.pid === 'number' && started.status.pid > 0, String(started.status?.pid));
  const pid1 = started.status?.pid;

  console.log('\n[4] 再查状态');
  const s1 = await bot.remoteStatus(profile, secret, remoteDir);
  check('运行中', s1.state === 'running', `${s1.state} ${s1.message}`);
  check('PID 一致', s1.pid === pid1, `${s1.pid} vs ${pid1}`);

  console.log('\n[5] 日志');
  const logs = await bot.remoteLogs(profile, secret, remoteDir, 100);
  check('日志读取成功', logs.ok, logs.reason);
  check('日志里有启动命令的输出', logs.text.includes('NAPCAT_TEST_LOG'), logs.text.slice(0, 120));

  console.log('\n[6] 重启（PID 应变化）');
  await new Promise((r) => setTimeout(r, 1200));
  const restarted = await bot.remoteControl(profile, secret, remoteDir, 'restart');
  check('重启成功', restarted.ok, restarted.reason);
  check('重启后是新进程', restarted.status?.pid !== pid1, `${restarted.status?.pid} vs ${pid1}`);
  const pid2 = restarted.status?.pid;

  console.log('\n[7] 停止');
  const stopped = await bot.remoteControl(profile, secret, remoteDir, 'stop');
  check('停止成功', stopped.ok, stopped.reason);
  check('状态变为未运行', stopped.status?.state === 'stopped', stopped.status?.state);
  check('进程确实没了', pid2 ? (await bot.remoteStatus(profile, secret, remoteDir)).state === 'stopped' : true);

  console.log('\n[8] 重复停止应安全');
  const again = await bot.remoteControl(profile, secret, remoteDir, 'stop');
  check('重复停止不报错', again.ok, again.reason);

  console.log('\n[9] 不存在的目录');
  const missing = await bot.remoteStatus(profile, secret, '/root/definitely-not-here');
  check('识别为目录不存在', missing.state === 'missing', missing.state);

  console.log('\n[10] 清理');
  const { closeRemote, connectRemote, execRemote } = require(path.join(project, 'dist', 'main', 'remote-exec.js'));
  const conn = await connectRemote(profile, secret);
  try {
    const r = await execRemote(conn.client, `rm -rf ${remoteDir}; echo CLEAN_OK`, 30_000);
    check('远端目录已清理', r.stdout.includes('CLEAN_OK'));
  } finally {
    closeRemote(conn.client);
  }

  console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('测试崩溃：', err);
  process.exitCode = 1;
});
