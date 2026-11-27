/**
 * Bot 配置落地审计（H1/H2/H3 回归测试）：确认 Bot 档案真的写进内核读取的那份配置，
 * 且「保存 Bot」不会破坏用户手配的接入点。
 *
 *   node scripts/audit-bots-config.mjs
 *
 * 判据来自实机：内核日志「WebUi User Panel Url …webui?token=…」里的 token 只来自
 * <runtimeRoot>/config/webui.json，接入点只来自 <runtimeRoot>/config/onebot11_<uin>.json。
 * 全程在临时目录里跑，不碰 %APPDATA% 与 Q:\ 上的真实数据。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-bots-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');

const UIN = '2129440169';
const KERNEL_TOKEN = '02dc9fe9c828';

function seedRuntime() {
  const cfg = path.join(runtimeRoot, 'config');
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'webui.json'), JSON.stringify({
    host: '::',
    port: 6099,
    token: KERNEL_TOKEN,
    loginRate: 10,
    autoLoginAccount: '',
    theme: { fontMode: 'system', dark: { '--heroui-background': '0 0% 0%' }, light: {} },
    disableWebUI: false,
    enable2FA: false,
    totpSecret: ''
  }, null, 4), 'utf8');
  fs.writeFileSync(path.join(cfg, `onebot11_${UIN}.json`), JSON.stringify({
    network: {
      httpServers: [],
      httpSseServers: [],
      httpClients: [],
      websocketServers: [],
      websocketClients: [{
        enable: true,
        name: 'ws-client-182',
        url: 'ws://127.0.0.1:6199/ws',
        token: 'Zzf50224791',
        messagePostFormat: 'array',
        reportSelfMessage: false,
        reconnectInterval: 5000,
        heartInterval: 30000,
        debug: false,
        role: 'Universal'
      }],
      mcpServers: [],
      plugins: []
    },
    musicSignUrl: '',
    enableLocalFile2Url: false,
    parseMultMsg: false,
    timeout: { baseTimeout: 10000, maxUploadTime: 1800000 }
  }, null, 4), 'utf8');
  fs.mkdirSync(path.join(runtimeRoot, 'static'), { recursive: true });
  fs.writeFileSync(path.join(runtimeRoot, 'static', 'index.html'), '<!doctype html><div id="root"></div>', 'utf8');
  fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), '// napcat', 'utf8');
}

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);

seedRuntime();
const kernelWebuiPath = path.join(runtimeRoot, 'config', 'webui.json');
const kernelOnebotPath = path.join(runtimeRoot, 'config', `onebot11_${UIN}.json`);

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
bots.initBots(userDir);

console.log('\n[1] 新建 Bot（档案：port 6099，ws url=ws://127.0.0.1:6199/ws，token 空）');
const saved = await bots.saveBot({
  name: 'AuditBot',
  uin: UIN,
  backend: 'napcat',
  runtimeRoot,
  port: 6099,
  connect: { websocketClients: [{ name: 'ws-client-1', url: 'ws://127.0.0.1:6199/ws', token: '' }], websocketServers: [] },
  advanced: { heartbeat: 30000, reconnect: 5000 }
});
const bot = saved.find((b) => b.uin === UIN);
const webui = read(kernelWebuiPath);
const onebot = read(kernelOnebotPath);

check('H1 档案 token 回填为内核真实 token（不再分叉）', bot.token === KERNEL_TOKEN, `profile=${bot.token}`);
check('H1 不再往 %APPDATA%/bots/<id>/config 写内核副本',
  !exists(path.join(userDir, 'bots', bot.id, 'config', 'webui.json')));
check('webui.json 未被注入内核不认识的键',
  JSON.stringify(Object.keys(webui).sort()) === JSON.stringify(['host', 'port', 'token', 'loginRate', 'autoLoginAccount', 'theme', 'disableWebUI', 'enable2FA', 'totpSecret'].sort()),
  JSON.stringify(Object.keys(webui)));
check('webui.json 的内核自有字段（theme / 2FA）保留',
  Boolean(webui.theme?.dark) && webui.enable2FA === false, JSON.stringify(Object.keys(webui)));
check('webui.json host 仍是内核自己的 ::（没被降到 127.0.0.1）', webui.host === '::', webui.host);
check('H3 用户手配的 ws-client-182 + token 原样保留',
  onebot.network.websocketClients.some((c) => c.name === 'ws-client-182' && c.token === 'Zzf50224791'),
  JSON.stringify(onebot.network.websocketClients.map((c) => `${c.name}:${c.token}`)));
check('H3 同地址接入点不重复添加（6199 已存在 → 不新增 ws-client-1）',
  onebot.network.websocketClients.filter((c) => c.url === 'ws://127.0.0.1:6199/ws').length === 1,
  JSON.stringify(onebot.network.websocketClients.map((c) => c.url)));

console.log('\n[2] 改端口再保存（6099 → 6201）：应当真的改到内核配置');
await bots.saveBot({
  id: bot.id, name: 'AuditBot', uin: UIN, backend: 'napcat', runtimeRoot, port: 6201,
  connect: { websocketClients: [{ name: 'ws-client-1', url: 'ws://127.0.0.1:6199/ws', token: '' }], websocketServers: [] }
});
const webui2 = read(kernelWebuiPath);
check('H1 内核 webui.json 端口已变为 6201', webui2.port === 6201, String(webui2.port));
check('H1 token 未因改端口而轮换', webui2.token === KERNEL_TOKEN, webui2.token);
check('H3 改端口后用户接入点仍在',
  read(kernelOnebotPath).network.websocketClients.some((c) => c.name === 'ws-client-182' && c.token === 'Zzf50224791'));

console.log('\n[3] 第二个账号共用同一 runtimeRoot 但声明不同端口（6200）：必须被拒绝');
let secondErr = null;
try {
  await bots.saveBot({
    name: 'AuditBot2', uin: '10001', backend: 'napcat', runtimeRoot, port: 6200,
    connect: { websocketClients: [{ name: 'ws-client-1', url: 'ws://127.0.0.1:6299/ws', token: '' }], websocketServers: [] }
  });
} catch (e) { secondErr = e; }
const webui3 = read(kernelWebuiPath);
check('H2 同运行时不同端口被明确拒绝', secondErr !== null, secondErr ? `已拒绝：${secondErr.message}` : '未拒绝');
check('H2 拒绝后内核端口仍是 6201（没被踩）', webui3.port === 6201, String(webui3.port));

console.log('\n[4] 第二个账号共用同一 runtimeRoot 且端口相同（6201）：允许（按 uin 各写一份 onebot 配置）');
let sameErr = null;
try {
  await bots.saveBot({
    name: 'AuditBot2', uin: '10001', backend: 'napcat', runtimeRoot, port: 6201,
    connect: { websocketClients: [{ name: 'ws-client-1', url: 'ws://127.0.0.1:6299/ws', token: '' }], websocketServers: [] }
  });
} catch (e) { sameErr = e; }
check('同端口不同 uin 允许保存', sameErr === null, sameErr?.message);
check('第二个账号的 onebot 配置独立成文件',
  exists(path.join(runtimeRoot, 'config', 'onebot11_10001.json')));
check('第一个账号的 onebot 配置未被第二份覆盖',
  read(kernelOnebotPath).network.websocketClients.some((c) => c.name === 'ws-client-182'));

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（配置与内核读取路径一致）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
