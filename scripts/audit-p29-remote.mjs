/**
 * P2-9 审计：远端 Docker 部署 + 跨机端口转发。
 *
 *   A 段：compose 生成（纯函数）
 *   B 段：端口转发工具（端口合法性 / id / 空闲端口探测）
 *   C 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层）
 *   D 段：SSH 通道类型声明（forwardOut 必须有 —— 没有它转发代码编译不过）
 *
 * 运行：node scripts/audit-p29-remote.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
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

console.log('P2-9 审计：远端 Docker 部署与端口转发');

const dockerMod = require(path.join(ROOT, 'dist', 'main', 'remote-docker.js'));
const tunnelMod = require(path.join(ROOT, 'dist', 'main', 'remote-tunnel.js'));

/* ------------------------------ A 段：compose ------------------------------ */
console.log('\n[A] compose 生成');
{
  const y = dockerMod.buildDockerCompose({});
  check('A1 有 services 段与 napcat 服务', y.includes('services:') && /^\s{2}napcat:/m.test(y));
  check('A2 挂载本地运行时目录', y.includes('- ./app:/app'));
  check('A3 默认镜像', y.includes('napcat/napcat:latest'));
  check('A4 默认端口 6099/3000', y.includes('"6099:6099"') && y.includes('"3000:3000"'));
  check('A5 restart 策略', y.includes('restart: unless-stopped'));
  check('A6 命令用本地包的 napcat.mjs', y.includes('/app/napcat.mjs'));
  check('A7 working_dir 是 /app', y.includes('working_dir: /app'));

  const y2 = dockerMod.buildDockerCompose({
    image: 'x:1', containerName: 'c1', webuiPort: 7001, onebotPort: 4002, env: { FOO: 'bar' }
  });
  check('A8 自定义镜像/容器名/端口生效',
    y2.includes('image: x:1') && y2.includes('container_name: c1')
    && y2.includes('"7001:6099"') && y2.includes('"4002:3000"'), y2);
  check('A9 环境变量写进 compose', y2.includes('FOO: "bar"'), y2);
  check('A10 空环境变量不写空行', !dockerMod.buildDockerCompose({ env: { X: '' } }).includes('environment:'));

  const p = dockerMod.parseComposePorts(y2);
  check('A11 能解析出宿主端口', p.includes(7001) && p.includes(4002), JSON.stringify(p));
  check('A12 解析不出非法端口', !dockerMod.parseComposePorts('  - "abc:6099"').includes(NaN));
}

/* ------------------------------ B 段：端口转发 ------------------------------ */
console.log('\n[B] 端口转发工具');
{
  check('B1 端口合法性', tunnelMod.isValidPort(3000) === true && tunnelMod.isValidPort(0) === false
    && tunnelMod.isValidPort(65536) === false && tunnelMod.isValidPort(-1) === false);
  check('B2 转发 id 规范', tunnelMod.tunnelId('p', 3000) === 'p:3000');
  check('B3 初始没有转发', tunnelMod.listTunnels().length === 0);

  // 真实占用探测
  const busy = net.createServer();
  await new Promise((r) => busy.listen(15998, '127.0.0.1', r));
  const picked = await tunnelMod.pickLocalPort(15990, 16010);
  check('B4 被占用的端口不会被选中', picked !== 15998, `picked=${picked}`);
  await new Promise((r) => busy.close(r));
  const free = await tunnelMod.pickLocalPort(15990, 16010);
  check('B5 空闲端口能被选中', free >= 15990 && free <= 16010, `free=${free}`);
  check('B6 停止不存在的转发返回 false', tunnelMod.stopTunnel('nope:1') === false);
}

/* ------------------------------ C 段：契约一致性 ------------------------------ */
console.log('\n[C] 契约一致性');
{
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const remoteSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Remote.tsx'), 'utf8');
  const ssh2Src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ssh2.d.ts'), 'utf8');
  const deploySrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-deploy.ts'), 'utf8');
  const dockerSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-docker.ts'), 'utf8');
  const tunnelSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-tunnel.ts'), 'utf8');
  const botSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-bot.ts'), 'utf8');

  check('C1 ShellApi 有 remoteTunnelStart', typesSrc.includes('remoteTunnelStart('), 'types 缺');
  check('C2 ShellApi 有 remoteTunnelStop', typesSrc.includes('remoteTunnelStop('), 'types 缺');
  check('C3 ShellApi 有 remoteTunnelList', typesSrc.includes('remoteTunnelList('), 'types 缺');
  check('C4 有 RemoteTunnelInfo 类型', typesSrc.includes('interface RemoteTunnelInfo'), 'types 缺');
  check('C5 preload 暴露三个转发方法',
    preloadSrc.includes('remoteTunnelStart:') && preloadSrc.includes('remoteTunnelStop:')
    && preloadSrc.includes('remoteTunnelList:'), 'preload 缺');
  check('C6 ipc 注册转发通道',
    ipcSrc.includes("'remote:tunnel:start'") && ipcSrc.includes("'remote:tunnel:stop'")
    && ipcSrc.includes("'remote:tunnel:list'"), 'ipc 缺');

  check('C7 部署输入有 mode 字段', typesSrc.includes("mode?: 'native' | 'docker'"), 'types 缺');
  check('C8 部署输入有 Docker 参数',
    typesSrc.includes('dockerImage?') && typesSrc.includes('dockerWebuiPort?')
    && typesSrc.includes('dockerOnebotPort?'), 'types 缺');
  check('C9 ipc 按 mode 分流',
    ipcSrc.includes("input.mode === 'docker'") && ipcSrc.includes('deployDockerRemote'), 'ipc 缺分流');
  check('C10 远端页有 Docker 模式选项',
    remoteSrc.includes("'native' | 'docker'") && remoteSrc.includes('dockerImage'), 'Remote.tsx 缺');
  check('C11 远端页有端口转发入口', remoteSrc.includes('端口转发'), 'Remote.tsx 缺入口');
  check('C12 转发只监听 127.0.0.1',
    tunnelSrc.includes("'127.0.0.1'"), 'remote-tunnel.ts 未限定回环');
  check('C13 转发走 ssh2 forwardOut', tunnelSrc.includes('forwardOut'), 'remote-tunnel.ts 未用 forwardOut');
  check('C14 ssh2 类型声明含 forwardOut', ssh2Src.includes('forwardOut'), 'ssh2.d.ts 缺 forwardOut');
  check('C15 Docker 编排独立成文件', dockerSrc.includes('buildDockerCompose'), 'remote-docker.ts 缺');
  check('C16 原生部署保持不变', deploySrc.includes('export async function deployRemote'), 'remote-deploy.ts 被改坏');
  check('C17 Docker 部署也做取消检查',
    dockerSrc.includes('checkCancel'), 'remote-docker.ts 未支持取消');

  // Docker 部署后，远端运行时面板的启停/日志必须走 compose（否则面板失效）
  check('C18 部署记录带部署方式',
    /mode\?:\s*'native'\s*\|\s*'docker'/.test(botSrc), 'RemoteBotRecord 缺 mode');
  check('C19 状态查询按部署方式分流',
    botSrc.includes('deployModeOf(profile.id)') && botSrc.includes('dockerStatusWith'),
    'remote-bot.ts 未按 mode 分流');
  check('C20 启停按部署方式分流',
    botSrc.includes('dockerControl'), 'remote-bot.ts 未接 Docker 启停');
  check('C21 日志按部署方式分流',
    botSrc.includes('dockerLogs'), 'remote-bot.ts 未接 Docker 日志');
  check('C22 Docker 状态用 compose ps 判断',
    botSrc.includes('docker compose ps'), 'Docker 状态未用 compose ps');
  check('C23 Docker 日志用 compose logs',
    botSrc.includes('docker compose logs'), 'Docker 日志未用 compose logs');
  check('C24 部署时把 mode 写进记录',
    ipcSrc.includes("mode: input.mode === 'docker' ? 'docker' : 'native'"), 'ipc 未记录 mode');
}

/* ------------------------------ D 段：安全约束 ------------------------------ */
console.log('\n[D] 安全约束');
{
  const tunnelSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-tunnel.ts'), 'utf8');
  check('D1 转发目标固定为远端回环（不把任意地址暴露出去）',
    tunnelSrc.includes("'127.0.0.1', remotePort"), '转发目标不是回环地址');
  check('D2 不把私钥/密码写进日志',
    !/logInfo\([^)]*password/i.test(tunnelSrc) && !/logInfo\([^)]*privateKey/i.test(tunnelSrc),
    '隧道日志里可能带凭据');
  const dockerSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-docker.ts'), 'utf8');
  check('D3 Docker 部署不执行用户提供的任意命令',
    !/execRemote\([^)]*input\./.test(dockerSrc), '有把用户输入直接当命令执行的痕迹');
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
