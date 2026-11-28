/**
 * P2-0-6 审计：「一键补齐 HTTP action + SSE 接入点」。
 *
 *   node scripts/audit-p20-endpoints.mjs
 *
 * 全程在临时目录里造假的运行时，不碰 %APPDATA% 与 Q:\ 上的真实数据；
 * 写入一律走底座自己的 `bot-endpoints.ts`（合并写 + .bak 备份 + 原子写）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-p206-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');
const cfgDir = path.join(runtimeRoot, 'config');
fs.mkdirSync(cfgDir, { recursive: true });
fs.writeFileSync(path.join(cfgDir, 'webui.json'), JSON.stringify({
  host: '127.0.0.1', port: 6099, token: 'audit-token', loginRate: 10,
  autoLoginAccount: '', theme: { fontMode: 'system', dark: {}, light: {} },
  disableWebUI: false, enable2FA: false, totpSecret: ''
}), 'utf8');
fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), '// audit', 'utf8');

const UIN = '2129440169';
const onebotPath = path.join(cfgDir, `onebot11_${UIN}.json`);

function writeOnebot(network) {
  fs.writeFileSync(onebotPath, JSON.stringify({
    network: {
      httpServers: [], httpSseServers: [], httpClients: [],
      websocketServers: [], websocketClients: [], mcpServers: [], plugins: []
    },
    musicSignUrl: '', enableLocalFile2Url: false, parseMultMsg: false
  }, null, 2), 'utf8');
}
function readOnebot() {
  return JSON.parse(fs.readFileSync(onebotPath, 'utf8'));
}
writeOnebot();

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const doctor = require(path.join(project, 'dist', 'main', 'endpoint-doctor.js'));
bots.initBots(userDir);
const saved = await bots.saveBot({
  name: 'AuditBot', uin: UIN, backend: 'snowcat', runtimeRoot, port: 6099,
  connect: { websocketClients: [], websocketServers: [] }
});
const bot = saved.find((b) => b.uin === UIN);
check('Bot 档案已建立（审计前置）', Boolean(bot));

console.log('\n[A] 缺两条接入点时：两条都补上');
{
  const r = await doctor.ensureCoreEndpoints(bot.id, { restart: false });
  check('返回 ok', r.ok === true, r.reason);
  check('正好处理两类接入点', r.items.length === 2, String(r.items.length));
  const http = r.items.find((i) => i.kind === 'httpServers');
  const sse = r.items.find((i) => i.kind === 'httpSseServers');
  check('HTTP action 接入点是新建的', http?.created === true);
  check('SSE 接入点是新建的', sse?.created === true);
  check('两条端口不同（不能撞车）',
    Boolean(http && sse && http.port !== sse.port), `${http?.port} / ${sse?.port}`);
  check('端口都在合法范围',
    [http?.port, sse?.port].every((p) => Number.isInteger(p) && p > 0 && p < 65535));
  check('端口没和 WebUI 端口（6099）撞', http?.port !== 6099 && sse?.port !== 6099);
  check('host 绑回环（不对外暴露）', http?.host === '127.0.0.1' && sse?.host === '127.0.0.1');

  const doc = readOnebot();
  check('内核真正读的那份文件里出现了 httpServers',
    Array.isArray(doc.network.httpServers) && doc.network.httpServers.length === 1);
  check('httpServers 这条是启用的且端口对得上',
    doc.network.httpServers[0].enable !== false && doc.network.httpServers[0].port === http?.port,
    JSON.stringify(doc.network.httpServers[0]));
  check('内核真正读的那份文件里出现了 httpSseServers',
    Array.isArray(doc.network.httpSseServers) && doc.network.httpSseServers.length === 1);
  check('httpSseServers 这条是启用的且端口对得上',
    doc.network.httpSseServers[0].enable !== false && doc.network.httpSseServers[0].port === sse?.port);
  check('写盘前留了 .bak 备份',
    fs.readdirSync(cfgDir).some((f) => f.startsWith(`onebot11_${UIN}.json.bak`)),
    fs.readdirSync(cfgDir).join(', '));
  check('没有擅自添加反向 WS（下游框架的事，底座不管）',
    doc.network.websocketClients.length === 0);
  check('没有动只读的 mcpServers / plugins',
    Array.isArray(doc.network.mcpServers) && Array.isArray(doc.network.plugins));
}

console.log('\n[B] 再点一次：已有接入点就一条都不改，也不重启');
{
  const before = fs.readFileSync(onebotPath, 'utf8');
  const r = await doctor.ensureCoreEndpoints(bot.id, { restart: false });
  const after = fs.readFileSync(onebotPath, 'utf8');
  check('返回 ok', r.ok === true, r.reason);
  check('两条都判定为「本来就有」',
    r.items.length === 2 && r.items.every((i) => i.created === false));
  check('配置文件内容一字未改', before === after);
  check('restart=false 时明确说明不需要重启',
    r.restart?.attempted === false, JSON.stringify(r.restart));
}

console.log('\n[C] 只缺 SSE 时：只补 SSE，不动已有的 HTTP');
{
  const doc = readOnebot();
  doc.network.httpSseServers = [];
  fs.writeFileSync(onebotPath, JSON.stringify(doc, null, 2), 'utf8');
  const r = await doctor.ensureCoreEndpoints(bot.id, { restart: false });
  const http = r.items.find((i) => i.kind === 'httpServers');
  const sse = r.items.find((i) => i.kind === 'httpSseServers');
  check('HTTP 判定为「本来就有」', http?.created === false);
  check('SSE 是新建的', sse?.created === true);
  check('原来的 HTTP 接入点没被动过',
    readOnebot().network.httpServers.length === 1 && readOnebot().network.httpServers[0].port === http?.port);
}

console.log('\n[D] 边界：Bot 不存在 / 同运行时端口冲突');
{
  const r1 = await doctor.ensureCoreEndpoints('bot_not_exist', { restart: false });
  check('Bot 不存在 → 明确失败', r1.ok === false && /找不到/.test(r1.reason ?? ''), r1.reason);

  // 同运行时声明第二个 WebUI 端口必须被拒绝（底座自身的守卫，补接入点不能绕过它）
  let conflict = null;
  try {
    await bots.saveBot({
      name: 'AuditBot2', uin: '10002', backend: 'snowcat', runtimeRoot, port: 6100,
      connect: { websocketClients: [], websocketServers: [] }
    });
  } catch (e) { conflict = e; }
  check('同运行时不同端口被拒绝（补接入点不会绕过这条守卫）', conflict !== null,
    conflict ? '已拒绝' : '未拒绝');
}

console.log('\n[E] 纯函数口径');
{
  check('可用的 HTTP 接入点判定（启用 + 端口合法）',
    doctor.findUsableServer([{ enable: false, port: 3000 }]) === null
    && Boolean(doctor.findUsableServer([{ enable: true, port: 3000 }])));
  check('端口非法的接入点不算可用',
    doctor.findUsableServer([{ enable: true, port: 0 }]) === null
    && doctor.findUsableServer([{ enable: true, port: 70000 }]) === null);
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（P2-0-6 一键补齐接入点成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
