/**
 * 接入点编辑器（B1）行为审计：直接打 dist/main/bot-endpoints.js，全程在临时目录跑，
 * 不碰 %APPDATA%\napcat-base、也不碰 Q:\机器人\bot 下的真实配置。
 *
 *   node scripts/audit-bot-endpoints.mjs
 *
 * 覆盖：读（含只读类与计数）、字段级校验（端口范围 / WebUI 端口 / 同组重复 / ws 协议）、
 * 合并写（未知键 role 必须保留）、.bak 备份、原子写（不留 .tmp）、启停、删除、
 * 读不懂的 JSON 一律拒写、没选号的 Bot 拒绝读写。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-endpoints-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');
const UIN = '2129440169';
const cfDir = path.join(runtimeRoot, 'config');
const onebotPath = path.join(cfDir, `onebot11_${UIN}.json`);

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const backupsOf = () => fs.readdirSync(cfDir).filter((f) => f.includes('.bak.'));
const tmpsOf = () => fs.readdirSync(cfDir).filter((f) => f.includes('.tmp-'));

/* ------------------------------ 造现场 ------------------------------ */
function seed() {
  fs.mkdirSync(cfDir, { recursive: true });
  fs.writeFileSync(path.join(cfDir, 'webui.json'), JSON.stringify({
    host: '::', port: 6099, token: '02dc9fe9c828', loginRate: 10, disableWebUI: false, enable2FA: false
  }, null, 4), 'utf8');
  // 现场真实样本（含内核自己写的 role 字段）
  fs.writeFileSync(onebotPath, JSON.stringify({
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
      mcpServers: [{ enable: false, name: 'demo-mcp', port: 3999 }],
      plugins: []
    },
    musicSignUrl: '',
    enableLocalFile2Url: false,
    parseMultMsg: false,
    imageDownloadProxy: '',
    timeout: { baseTimeout: 10000, uploadSpeedKBps: 256, downloadSpeedKBps: 256, maxTimeout: 1800000 }
  }, null, 4), 'utf8');
  fs.mkdirSync(path.join(runtimeRoot, 'static'), { recursive: true });
  fs.writeFileSync(path.join(runtimeRoot, 'static', 'index.html'), '<!doctype html><div id="root"></div>', 'utf8');
  fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), '// napcat', 'utf8');
}

seed();
const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const eps = require(path.join(project, 'dist', 'main', 'bot-endpoints.js'));

bots.initBots(userDir);
const savedBots = await bots.saveBot({
  name: 'AuditBot', uin: UIN, backend: 'napcat', runtimeRoot, port: 6099,
  connect: { websocketClients: [], websocketServers: [] }
});
const bot = savedBots.find((b) => b.uin === UIN);

console.log('\n[1] 读：只认 <runtimeRoot>/config/onebot11_<uin>.json');
const r1 = eps.readBotEndpoints(bot.id);
check('指向内核真正读取的那份文件', r1.path === onebotPath, r1.path);
check('文件存在标记为 true', r1.exists === true);
check('4 类空组也回空数组（界面不用判 undefined）',
  Array.isArray(r1.network.httpServers) && Array.isArray(r1.network.httpClients)
  && Array.isArray(r1.network.httpSseServers) && Array.isArray(r1.network.websocketServers));
check('现场 ws-client-182 被读出来', r1.network.websocketClients.length === 1
  && r1.network.websocketClients[0].name === 'ws-client-182');
check('计数口径：1 路启用 / 1 路总数', r1.counts.enabled === 1 && r1.counts.total === 1, JSON.stringify(r1.counts));
check('mcpServers 进只读列表（不提供编辑）',
  r1.readonlyItems.some((i) => i.kind === 'mcpServers' && i.name === 'demo-mcp'),
  JSON.stringify(r1.readonlyItems));

console.log('\n[2] 新增 HTTP 服务器（端口 3000）：写入前必须备份、写后不留 tmp');
const before = backupsOf().length;
const add = eps.saveBotEndpoint(bot.id, 'httpServers', null, {
  enable: true, name: 'http-server-1', host: '127.0.0.1', port: 3000, messagePostFormat: 'array', token: ''
});
check('新增成功', add.ok === true, add.reason);
check('返回新下标 0', add.result?.savedIndex === 0, String(add.result?.savedIndex));
check('真的写进了内核配置', read(onebotPath).network.httpServers.length === 1);
check('写盘前生成了 .bak.<时间戳> 备份', backupsOf().length === before + 1, backupsOf().join(','));
check('没有残留 .tmp 文件（tmp→rename 原子写）', tmpsOf().length === 0, tmpsOf().join(','));
const doc2 = read(onebotPath);
check('顶层未知键原样保留（timeout / musicSignUrl / imageDownloadProxy）',
  doc2.timeout?.maxTimeout === 1800000 && doc2.musicSignUrl === '' && doc2.imageDownloadProxy === '');
check('其它组不受影响（ws-client-182 仍在、mcpServers 仍在）',
  doc2.network.websocketClients.length === 1 && doc2.network.mcpServers.length === 1);
check('新增后计数变成 2 路启用', add.result?.counts.enabled === 2, JSON.stringify(add.result?.counts));

console.log('\n[3] 字段级校验：主进程不信任界面传来的值');
const dupWebui = eps.saveBotEndpoint(bot.id, 'httpServers', null, { enable: true, host: '127.0.0.1', port: 6099 });
check('端口 = WebUI 端口 → 拒绝，并说清为什么',
  dupWebui.ok === false && /WebUI/.test(dupWebui.reason ?? ''), dupWebui.reason);
const dupSame = eps.saveBotEndpoint(bot.id, 'httpServers', null, { enable: true, host: '127.0.0.1', port: 3000 });
check('同组端口重复 → 拒绝', dupSame.ok === false && /另一条/.test(dupSame.reason ?? ''), dupSame.reason);
const badRange = eps.saveBotEndpoint(bot.id, 'httpServers', null, { enable: true, host: '127.0.0.1', port: 70000 });
check('端口越界（70000）→ 拒绝', badRange.ok === false && /1–65535/.test(badRange.reason ?? ''), badRange.reason);
const badUrl = eps.saveBotEndpoint(bot.id, 'websocketClients', null, { enable: true, url: 'http://127.0.0.1:1/ws' });
check('websocketClients 的 url 不是 ws/wss → 拒绝',
  badUrl.ok === false && /ws:\/\//.test(badUrl.reason ?? ''), badUrl.reason);
const badField = eps.saveBotEndpoint(bot.id, 'httpServers', null, { enable: true, host: '127.0.0.1', port: 3010, messagePostFormat: 'xml' });
check('消息格式只接受 array/string', badField.ok === false && /array 或 string/.test(badField.reason ?? ''), badField.reason);
check('被拒绝的写入没有落盘', read(onebotPath).network.httpServers.length === 1);
const readonly = eps.saveBotEndpoint(bot.id, 'mcpServers', null, { enable: true });
check('只读类（mcpServers）拒绝写入', readonly.ok === false, readonly.reason);

console.log('\n[4] 合并写：编辑只覆盖表单字段，内核自己写的未知键必须保留');
const edit = eps.saveBotEndpoint(bot.id, 'websocketClients', 0, {
  enable: true, name: 'ws-client-182', url: 'ws://127.0.0.1:6199/ws', token: 'NewToken123',
  messagePostFormat: 'array', reportSelfMessage: false, heartInterval: 30000, reconnectInterval: 5000,
  verifyCertificate: true, debug: false
});
const edited = read(onebotPath).network.websocketClients[0];
check('编辑成功', edit.ok === true, edit.reason);
check('token 已更新', edited.token === 'NewToken123', edited.token);
check('未知键 role:"Universal" 原样保留（D02 教训）', edited.role === 'Universal', JSON.stringify(edited));

console.log('\n[5] 启用 / 停用');
const off = eps.toggleBotEndpoint(bot.id, 'websocketClients', 0, false);
check('停用成功', off.ok === true, off.reason);
check('落盘 enable=false', read(onebotPath).network.websocketClients[0].enable === false);
check('停用后「对外 N 路」少一路', off.result?.counts.enabled === 1, JSON.stringify(off.result?.counts));
const on = eps.toggleBotEndpoint(bot.id, 'websocketClients', 0, true);
check('启用成功', on.ok === true, on.reason);
// 造一条本身不合法的配置，再点「启用」：必须拒绝并说清原因，不能写进去
const raw = read(onebotPath);
raw.network.websocketClients.push({ enable: false, name: 'broken', url: 'ftp://x', token: '' });
fs.writeFileSync(onebotPath, JSON.stringify(raw, null, 4), 'utf8');
const badToggle = eps.toggleBotEndpoint(bot.id, 'websocketClients', 1, true);
check('启用一条 url 非法的接入点 → 拒绝并给出原因',
  badToggle.ok === false && /不合法/.test(badToggle.reason ?? ''), badToggle.reason);
check('被拒绝的启用没有改盘', read(onebotPath).network.websocketClients[1].enable === false);

console.log('\n[6] 删除：只删这一条，其它组与备份都在');
const del = eps.deleteBotEndpoint(bot.id, 'websocketClients', 1);
check('删除成功', del.ok === true, del.reason);
check('只剩现场那条 ws-client-182', read(onebotPath).network.websocketClients.length === 1
  && read(onebotPath).network.websocketClients[0].name === 'ws-client-182');
check('httpServers 未被牵连', read(onebotPath).network.httpServers.length === 1);
const delOut = eps.deleteBotEndpoint(bot.id, 'websocketClients', 9);
check('删不存在的下标 → 拒绝并提示刷新',
  delOut.ok === false && /不存在/.test(delOut.reason ?? ''), delOut.reason);

console.log('\n[7] 读不懂的 JSON：一律拒读拒写，绝不覆盖');
const good = fs.readFileSync(onebotPath, 'utf8');
fs.writeFileSync(onebotPath, '{ this is not json', 'utf8');
const brokenRead = eps.readBotEndpoints(bot.id);
const brokenWrite = eps.saveBotEndpoint(bot.id, 'httpServers', null, { enable: true, port: 3020 });
check('读：返回 ok=false 并说明原因', brokenRead.ok === false && /不是合法 JSON/.test(brokenRead.reason ?? ''), brokenRead.reason);
check('写：直接拒绝', brokenWrite.ok === false && /不是合法 JSON/.test(brokenWrite.reason ?? ''), brokenWrite.reason);
check('坏文件内容一字未改', fs.readFileSync(onebotPath, 'utf8') === '{ this is not json');
fs.writeFileSync(onebotPath, good, 'utf8');

console.log('\n[8] 计数与异常输入');
const counts = eps.endpointCounts();
check('endpointCounts 按 Bot id 给出真实计数', counts[bot.id]?.enabled === 2 && counts[bot.id]?.total === 2,
  JSON.stringify(counts[bot.id]));
const one = eps.endpointCountOf(bot);
check('endpointCountOf 与 endpointCounts 同口径', one.enabled === counts[bot.id].enabled && one.total === counts[bot.id].total,
  JSON.stringify(one));
const ghost = eps.readBotEndpoints('bot_not_exist');
check('不存在的 Bot → 拒绝并提示刷新', ghost.ok === false && /刷新/.test(ghost.reason ?? ''), ghost.reason);
const ghostWrite = eps.saveBotEndpoint('bot_not_exist', 'httpServers', null, { enable: true, port: 3021 });
check('不存在的 Bot 写入 → 拒绝', ghostWrite.ok === false && /刷新/.test(ghostWrite.reason ?? ''), ghostWrite.reason);
const unknownKind = eps.saveBotEndpoint(bot.id, 'foo', null, {});
check('未知接入点类型 → 拒绝', unknownKind.ok === false && /未知/.test(unknownKind.reason ?? ''), unknownKind.reason);

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（接入点读写与内核配置一致）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
