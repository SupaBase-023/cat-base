/**
 * 远端部署端到端自测（需要一台可 SSH 的 Linux）。
 *
 *   node scripts/test-remote.mjs [zip] [host] [port] [user] [password]
 *
 * 默认连 127.0.0.1:2222（本项目验证时用的是 WSL 里的 sshd）；
 * 不传 zip 时会在临时目录里现场生成一个带套壳目录的运行时包。
 * 验证：真实 SSH 登录 → 体检解析 → 上传 → 远端解压 → 摊平目录 → 写 start.sh
 *      → 指纹记录与指纹变化拒绝连接 → 错误密码提示 → 清理。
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

const host = process.argv[3] ?? '127.0.0.1';
const port = Number(process.argv[4] ?? 2222);
const user = process.argv[5] ?? 'root';
const password = process.argv[6] ?? 'napcattest';

/** 现场造一个「套了一层目录」的运行时包，和真实 NapCat.Shell.zip 结构一致。 */
function buildFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-remote-pkg-'));
  const pkg = path.join(dir, 'NapCat.Shell');
  fs.mkdirSync(path.join(pkg, 'static'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'napcat.mjs'), "console.log('napcat placeholder');\n");
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'napcat', version: '4.0.0' }, null, 2));
  fs.writeFileSync(path.join(pkg, 'static', 'index.html'), '<!doctype html><title>ok</title>\n');
  const zip = path.join(dir, 'NapCat.Shell.zip');
  createWindowsZip(pkg, zip);
  return zip;
}

const archive = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : buildFixture();

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-remote-'));
const electronStub = {
  app: {
    getPath: () => userDir,
    getName: () => 'NapCat Base',
    getVersion: () => '3.2.0',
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
const exec = require(path.join(project, 'dist', 'main', 'remote-exec.js'));

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else {
    failed++;
    console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

const remoteDir = '/root/nb-deploy-test';
const profile = {
  id: 'r_test', name: 'WSL 测试机', host, port, username: user,
  authMethod: 'password', createdAt: Date.now()
};
const secret = { password };

async function main() {
  console.log(`\n[1] 环境体检 ${user}@${host}:${port}`);
  const info = await deploy.probeRemote(profile, secret);
  check('体检成功', info.ok, info.message);
  check('识别出 Linux 发行版', Boolean(info.os && /ubuntu|linux/i.test(info.os)), info.os);
  check('拿到 unzip 或 python3', info.unzip === 'yes' || info.python === 'yes', `unzip=${info.unzip} py=${info.python}`);
  check('有主机指纹', Boolean(info.fingerprint?.startsWith('SHA256:')));
  check('磁盘信息可读', typeof info.diskFreeGb === 'number' && info.diskFreeGb > 0, String(info.diskFreeGb));
  console.log(`        系统：${info.os}  内核：${info.kernel}  node：${info.node || '未安装'}  磁盘：${info.diskFreeGb} GB`);

  console.log('\n[2] 部署（上传 → 解压 → 摊平 → start.sh）');
  const phases = [];
  const result = await deploy.deployRemote(
    profile,
    { opId: 'op_test_1', id: profile.id, secret, archivePath: archive, remoteDir, start: false },
    (phase, pct, msg) => { phases.push(phase); if (process.env.VERBOSE) console.log(`        ${pct}% ${msg}`); },
    { cancelled: new Set() }
  );
  check('部署成功', result.ok, result.reason);
  check('目标目录返回正确', result.remoteDir === remoteDir, result.remoteDir);
  check('走到了 upload/extract 阶段', phases.includes('upload') && phases.includes('extract'), phases.join(','));
  console.log(`        ${(result.log || '').split('\n').join('\n        ')}`);

  console.log('\n[3] 远端实际落地检查');
  const conn = await exec.connectRemote(profile, secret);
  try {
    const ls = await exec.execRemote(conn.client, `ls -la ${remoteDir} | head -20`);
    console.log(ls.stdout.trim().split('\n').map((l) => '        ' + l).join('\n'));
    check('入口文件存在', /napcat\.mjs/.test(ls.stdout));
    check('目录已摊平（不再套一层 NapCat.Shell）', !fs.existsSync('/nonexistent') && !/NapCat\.Shell/.test(ls.stdout));
    const script = await exec.execRemote(conn.client, `test -x ${remoteDir}/start.sh && cat ${remoteDir}/start.sh`);
    check('start.sh 可执行且内容正确', script.code === 0 && /node napcat\.mjs/.test(script.stdout), script.stdout.trim().slice(0, 120));
    const pkg = await exec.execRemote(conn.client, `cat ${remoteDir}/package.json`);
    check('package.json 内容完整', /"version"\s*:\s*"4\.0\.0"/.test(pkg.stdout), pkg.stdout.slice(0, 80));
  } finally {
    exec.closeRemote(conn.client);
  }

  console.log('\n[4] 主机指纹变化应拒绝连接');
  const bad = { ...profile, knownFingerprint: 'SHA256:thisIsNotTheRealFingerprint' };
  const badResult = await deploy.probeRemote(bad, secret);
  check('指纹不一致时连接失败', badResult.ok === false);
  check('失败原因说明是指纹问题', /指纹/.test(badResult.message), badResult.message);

  console.log('\n[5] 错误密码应被翻译成可读提示');
  const wrong = await deploy.probeRemote(profile, { password: 'definitely-wrong' });
  check('错误密码时失败', wrong.ok === false);
  check('提示指向认证/密码', /认证失败|密码/.test(wrong.message), wrong.message);

  console.log('\n[6] 清理');
  const cleanup = await exec.connectRemote(profile, secret);
  try {
    const rm = await exec.execRemote(cleanup.client, `rm -rf ${remoteDir}; echo CLEAN_OK`);
    check('远端目录已清理', rm.stdout.includes('CLEAN_OK'));
  } finally {
    exec.closeRemote(cleanup.client);
  }

  console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('测试崩溃：', err);
  process.exitCode = 1;
});
