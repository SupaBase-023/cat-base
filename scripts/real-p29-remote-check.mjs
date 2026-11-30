/**
 * P2-9 真机验证：远端 Docker 部署与跨机端口转发。
 *
 *   A 段：compose 文件生成（纯函数）
 *   B 段：**用本机 docker compose 校验生成的 YAML 语法**（真解析，不是看字符串）
 *   C 段：端口转发（本地端口占用探测 / 转发 id / 端口合法性）
 *
 * 注意：远端真机（SSH + Docker daemon）本机没有，所以「真机」指的是
 * 「用真实的 docker compose CLI 解析生成的 compose 文件」+「真实 TCP 端口占用探测」。
 *
 * 用法：node scripts/real-p29-remote-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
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

console.log('P2-9 真机验证：远端 Docker 部署 + 端口转发');

const dockerMod = require(path.join(ROOT, 'dist', 'main', 'remote-docker.js'));
const tunnelMod = require(path.join(ROOT, 'dist', 'main', 'remote-tunnel.js'));

/* ---------------- A 段：compose 生成 ---------------- */
console.log('\n[A] compose 文件生成');
{
  const y = dockerMod.buildDockerCompose({});
  check('A1 生成了 services 段', y.includes('services:'), y.slice(0, 80));
  check('A2 有 napcat 服务', /^\s{2}napcat:/m.test(y), '缺服务名');
  check('A3 挂了 ./app 到 /app', y.includes('- ./app:/app'), '缺 volume');
  check('A4 默认镜像', y.includes('image: napcat/napcat:latest'), '缺镜像');
  check('A5 端口映射 6099/3000', y.includes('"6099:6099"') && y.includes('"3000:3000"'), y);
  check('A6 restart 策略', y.includes('restart: unless-stopped'), '缺 restart');
  check('A7 命令指向本地包的 napcat.mjs',
    y.includes('/app/napcat.mjs'), '缺 command');

  const y2 = dockerMod.buildDockerCompose({
    image: 'custom:1', containerName: 'my-bot', webuiPort: 7000, onebotPort: 4000
  });
  check('A8 自定义镜像/端口生效',
    y2.includes('image: custom:1') && y2.includes('"7000:6099"') && y2.includes('"4000:3000"')
    && y2.includes('container_name: my-bot'),
    y2);

  const ports = dockerMod.parseComposePorts(y2);
  check('A9 能从 compose 里解析出宿主端口', ports.includes(7000) && ports.includes(4000),
    JSON.stringify(ports));
}

/* ---------------- B 段：真实 docker compose 解析 ---------------- */
console.log('\n[B] 用真实 docker compose CLI 校验生成的 YAML');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p29-'));
  const file = path.join(tmp, 'docker-compose.yml');
  fs.writeFileSync(file, dockerMod.buildDockerCompose({}), 'utf8');

  let dockerAvailable = true;
  try {
    execFileSync('docker', ['--version'], { stdio: 'pipe' });
  } catch {
    dockerAvailable = false;
  }
  if (!dockerAvailable) {
    console.log('  SKIP 本机没有 docker CLI，跳过解析校验');
  } else {
    try {
      const out = execFileSync('docker', ['compose', '-f', file, 'config'], { stdio: 'pipe' }).toString();
      check('B1 compose 能被真实解析器接受', out.includes('napcat'), out.slice(0, 200));
      check('B2 解析结果含 volume 挂载（compose 会展开成长格式）',
        /target:\s*\/app/.test(out) || out.includes('./app:/app'), out.slice(0, 300));
      check('B3 解析结果含端口映射', /published:\s*"?6099"?/.test(out) || out.includes('6099:6099'), out.slice(0, 300));
      check('B4 解析结果含 command', out.includes('napcat.mjs'), out.slice(0, 400));
    } catch (e) {
      const msg = String(e.stderr ?? e);
      check('B1 compose 能被真实解析器接受', false, msg.slice(0, 300));
    }
  }
}

/* ---------------- C 段：端口转发 ---------------- */
console.log('\n[C] 端口转发');
{
  check('C1 端口合法性判定',
    tunnelMod.isValidPort(3000) === true && tunnelMod.isValidPort(0) === false
    && tunnelMod.isValidPort(70000) === false && tunnelMod.isValidPort(1.5) === false);

  check('C2 转发 id 规范',
    tunnelMod.tunnelId('p1', 3000) === 'p1:3000');

  // 真实端口占用探测：占一个端口，再确认 pickLocalPort 不选它
  const busy = net.createServer();
  await new Promise((r) => busy.listen(15999, '127.0.0.1', r));
  const picked = await tunnelMod.pickLocalPort(15990, 16010);
  check('C3 被占用的端口不会被选中', picked !== 15999, `picked=${picked}`);
  await new Promise((r) => busy.close(r));

  const free = await tunnelMod.pickLocalPort(15990, 16010);
  check('C4 空闲端口能被选中', free >= 15990 && free <= 16010, `free=${free}`);

  check('C5 初始无转发', Array.isArray(tunnelMod.listTunnels()) && tunnelMod.listTunnels().length === 0);
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
