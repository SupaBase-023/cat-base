/**
 * P2-8 审计：防撤回。
 *
 *   A 段：行为（关闭 → 标记撤回；开启 → 保留原文）—— 复用 mock SSE 的生产代码路径
 *   B 段：契约一致性（types ↔ preload ↔ ipc ↔ 设置页 ↔ 启动时恢复）
 *
 * 运行：node scripts/audit-p28-antirecall.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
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

console.log('P2-8 审计：防撤回');

const SELF_ID = 2129440169;
const GROUP_ID = 1128668975;
const MESSAGE_ID = 990001;

/* ---------------- mock SSE ---------------- */
const clients = [];
const server = http.createServer((req, res) => {
  if (!/^\/_events/.test(req.url ?? '')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  clients.push(res);
  req.on('close', () => {
    const i = clients.indexOf(res);
    if (i >= 0) clients.splice(i, 1);
    try { res.end(); } catch { /* ignore */ }
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const push = (frame) => { for (const res of clients) { try { res.write(`data: ${JSON.stringify(frame)}\n\n`); } catch { /* ignore */ } } };

const chat = require(path.join(ROOT, 'dist', 'main', 'chat.js'));
const botsMod = require(path.join(ROOT, 'dist', 'main', 'bots.js'));
const store = require(path.join(ROOT, 'dist', 'main', 'chat-store.js'));

async function runCase(antiRecall) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `p28a-${antiRecall ? 'on' : 'off'}-`));
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(runtimeRoot, 'config', `onebot11_${SELF_ID}.json`), JSON.stringify({
    network: {
      httpServers: [{ enable: true, host: '127.0.0.1', port, token: '' }],
      httpSseServers: [{ enable: true, host: '127.0.0.1', port, token: '' }]
    }
  }), 'utf8');
  fs.writeFileSync(path.join(tmp, 'bots.json'), JSON.stringify({
    bots: [{ id: 'bot-test', name: 't', uin: String(SELF_ID), backend: 'snowcat', runtimeRoot, connect: { websocketClients: [], websocketServers: [] }, advanced: {}, createdAt: Date.now() }]
  }), 'utf8');

  botsMod.initBots(tmp);
  chat.initChat(tmp);
  chat.setAntiRecall(antiRecall);
  chat.startChatEvents('bot-test');
  await new Promise((r) => setTimeout(r, 800));

  const read = () => store.readMessages(path.join(tmp, 'chat'), 'bot-test', `group:${GROUP_ID}`, 20);
  const msgFrame = {
    time: Math.floor(Date.now() / 1000), self_id: SELF_ID, post_type: 'message',
    message_type: 'group', sub_type: 'normal', message_id: MESSAGE_ID, group_id: GROUP_ID,
    user_id: 993818665, message: [{ type: 'text', data: { text: '撤回前的内容' } }]
  };
  let dl = Date.now() + 5000;
  while (Date.now() < dl) {
    push(msgFrame);
    await new Promise((r) => setTimeout(r, 250));
    if (read().length > 0) break;
  }
  const recallFrame = {
    time: Math.floor(Date.now() / 1000), self_id: SELF_ID, post_type: 'notice',
    notice_type: 'group_recall', group_id: GROUP_ID, user_id: 993818665,
    operator_id: 993818665, message_id: MESSAGE_ID
  };
  dl = Date.now() + 3000;
  while (Date.now() < dl) {
    push(recallFrame);
    await new Promise((r) => setTimeout(r, 250));
    const cur = read()[0];
    if (cur && (antiRecall ? cur.recalled !== true : cur.recalled === true)) break;
  }
  const msgs = read();
  chat.stopChatEvents();
  return msgs[0];
}

/* ---------------- A 段：行为 ---------------- */
console.log('\n[A] 行为');
{
  const off = await runCase(false);
  check('A1 关闭防撤回：消息被标记为已撤回', off?.recalled === true, JSON.stringify(off?.recalled));
  const on = await runCase(true);
  check('A2 开启防撤回：消息不被标记为撤回', on?.recalled !== true, JSON.stringify(on?.recalled));
  check('A3 开启防撤回：原文完整保留',
    (on?.text ?? '').includes('撤回前的内容'), JSON.stringify(on?.text));
  check('A4 两种模式的原文都在本地（界面按标记决定显示）',
    (off?.text ?? '').includes('撤回前的内容') && (on?.text ?? '').includes('撤回前的内容'),
    `off=${off?.text} on=${on?.text}`);
}

/* ---------------- B 段：契约 ---------------- */
console.log('\n[B] 契约一致性');
{
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'chat.ts'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Settings.tsx'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');
  const configSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'config.ts'), 'utf8');

  check('B1 ShellApi 有 chatSetAntiRecall', typesSrc.includes('chatSetAntiRecall('), 'types 缺');
  check('B2 preload 暴露 chatSetAntiRecall', preloadSrc.includes('chatSetAntiRecall:'), 'preload 缺');
  check('B3 ipc 注册 chat:setAntiRecall', ipcSrc.includes("'chat:setAntiRecall'"), 'ipc 缺');
  check('B4 配置有 chatAntiRecall 字段', typesSrc.includes('chatAntiRecall'), 'types 缺字段');
  check('B5 默认关闭', /chatAntiRecall:\s*false/.test(configSrc), 'config 默认值不对');
  check('B6 设置页有开关', settingsSrc.includes('chatAntiRecall') && settingsSrc.includes('chatSetAntiRecall'), 'Settings 缺');
  check('B7 启动时恢复设置', indexSrc.includes('chatAntiRecall') && indexSrc.includes('setAntiRecall'), 'index.ts 未恢复');
  check('B8 撤回分支有防撤回判断', chatSrc.includes('antiRecall') && chatSrc.includes('setAntiRecall'), 'chat.ts 缺判断');
}

server.close();
console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
