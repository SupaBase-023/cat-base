/**
 * P2-8 真机验证：防撤回行为。
 *
 * 用 mock SSE 扮演内核事件流，验证两种模式：
 *   关闭防撤回 → 撤回后本地消息被标记为「已撤回」（原文不再显示）
 *   开启防撤回 → 撤回后本地原文保留（消息仍可读）
 *
 * 走的是生产代码的解析、存储与事件处理路径。
 *
 * 用法：node scripts/real-p28-antirecall-check.mjs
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

console.log('P2-8 真机验证：防撤回（mock SSE + 生产代码）');

const SELF_ID = 2129440169;
const GROUP_ID = 1128668975;
const MESSAGE_ID = 990001;

/** 起一个 mock SSE 服务：push(frame) 会把事件帧投给所有已连接的客户端。 */
function startMock() {
  const clients = [];
  const server = http.createServer((req, res) => {
    if (!/^\/_events/.test(req.url ?? '')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    clients.push(res);
    req.on('close', () => {
      const i = clients.indexOf(res);
      if (i >= 0) clients.splice(i, 1);
      try { res.end(); } catch { /* ignore */ }
    });
  });
  return {
    server,
    push(frame) {
      for (const res of clients) {
        try { res.write(`data: ${JSON.stringify(frame)}\n\n`); } catch { /* ignore */ }
      }
    }
  };
}
const mock = startMock();
await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
const port = mock.server.address().port;

/** 构造一套临时运行环境（bot 档案 + 内核配置指向 mock 服务）。 */
function makeEnv(tmp) {
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(runtimeRoot, 'config', `onebot11_${SELF_ID}.json`),
    JSON.stringify({
      network: {
        httpServers: [{ enable: true, host: '127.0.0.1', port, token: '' }],
        httpSseServers: [{ enable: true, host: '127.0.0.1', port, token: '' }]
      }
    }, null, 2), 'utf8'
  );
  fs.writeFileSync(path.join(tmp, 'bots.json'), JSON.stringify({
    bots: [{ id: 'bot-test', name: 'test', uin: String(SELF_ID), backend: 'snowcat', runtimeRoot, connect: { websocketClients: [], websocketServers: [] }, advanced: {}, createdAt: Date.now() }]
  }, null, 2), 'utf8');
}

/** 跑一轮：先发一条群消息，再发一条撤回通知，返回落盘后的消息。 */
async function runCase(antiRecall) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `p28-${antiRecall ? 'on' : 'off'}-`));
  makeEnv(tmp);

  const chat = require(path.join(ROOT, 'dist', 'main', 'chat.js'));
  const botsMod = require(path.join(ROOT, 'dist', 'main', 'bots.js'));
  botsMod.initBots(tmp);
  chat.initChat(tmp);
  chat.setAntiRecall(antiRecall);

  const r = chat.startChatEvents('bot-test');
  check(`A${antiRecall ? 1 : 2} 订阅成功`, r.ok === true, r.reason ?? '未知原因');

  // 等订阅建立后再投递（连上之前投递的帧会丢，所以持续投递）
  await new Promise((res) => setTimeout(res, 800));
  const msgFrame = {
    time: Math.floor(Date.now() / 1000),
    self_id: SELF_ID,
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    message_id: MESSAGE_ID,
    group_id: GROUP_ID,
    user_id: 993818665,
    raw_message: '撤回前的内容',
    message: [{ type: 'text', data: { text: '撤回前的内容' } }]
  };
  const store = require(path.join(ROOT, 'dist', 'main', 'chat-store.js'));
  const readAll = () => store.readMessages(path.join(tmp, 'chat'), 'bot-test', `group:${GROUP_ID}`, 20);

  // 持续投递直到落盘（最多 5 秒）
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    mock.push(msgFrame);
    await new Promise((res) => setTimeout(res, 250));
    if (readAll().length > 0) break;
  }
  let msgs = readAll();
  check(`B${antiRecall ? 1 : 2} 消息已落盘`,
    msgs.length === 1 && msgs[0].text.includes('撤回前的内容'),
    JSON.stringify(msgs.map((m) => m.text)));
  const beforeRecall = msgs[0];

  // 投递撤回通知（同样持续投递，确保被收到）
  const recallFrame = {
    time: Math.floor(Date.now() / 1000),
    self_id: SELF_ID,
    post_type: 'notice',
    notice_type: 'group_recall',
    group_id: GROUP_ID,
    user_id: 993818665,
    operator_id: 993818665,
    message_id: MESSAGE_ID
  };
  const deadline2 = Date.now() + 3000;
  while (Date.now() < deadline2) {
    mock.push(recallFrame);
    await new Promise((res) => setTimeout(res, 250));
    const cur = readAll()[0];
    if (cur && (antiRecall ? cur.recalled !== true : cur.recalled === true)) break;
  }

  msgs = readAll();
  chat.stopChatEvents();
  return { beforeRecall, after: msgs[0] };
}

/* ---------------- 关闭防撤回 ---------------- */
{
  const { beforeRecall, after } = await runCase(false);
  check('C1 关闭防撤回时消息被标记为已撤回',
    after?.recalled === true,
    JSON.stringify(after));
  check('C2 关闭防撤回时原文仍在本地存储（界面按标记显示）',
    (after?.text ?? '').includes('撤回前的内容'),
    JSON.stringify(after?.text));
}

/* ---------------- 开启防撤回 ---------------- */
{
  const { beforeRecall, after } = await runCase(true);
  check('D1 开启防撤回后消息不被标记为撤回',
    after?.recalled !== true,
    JSON.stringify(after));
  check('D2 开启防撤回后原文完整保留',
    (after?.text ?? '').includes('撤回前内容') || (after?.text ?? '').includes('撤回前的内容'),
    JSON.stringify(after?.text));
  check('D3 撤回前后消息内容一致',
    beforeRecall?.text === after?.text,
    `${beforeRecall?.text} vs ${after?.text}`);
}

mock.server.close();

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
