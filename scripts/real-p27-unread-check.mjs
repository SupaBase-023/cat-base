/**
 * P2-7 真机验证：未读计数走完整链路。
 *
 * 用一个**本地 mock SSE 服务**（扮演内核事件流）验证：
 *   SSE 帧 → 归一化 → 落盘 → 未读累加 → 持久化 → 事件广播
 *
 * 真实内核在这台机器上只能发「自己发的消息」（self=true，按设计不计未读），
 * 所以用 mock SSE 才能覆盖「别人发来一条消息」这条路径。
 * mock 服务返回的是**真实格式**的事件帧，走的是生产代码的解析与存储逻辑。
 *
 * 用法：node scripts/real-p27-unread-check.mjs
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

console.log('P2-7 真机验证：未读计数链路（mock SSE + 生产代码）');

/* ---------------- mock SSE 服务 ---------------- */
const SELF_ID = 2129440169;
const GROUP_ID = 1128668975;
let sent = false;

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
  // 一条「别人发来的群消息」
  const frame = {
    time: Math.floor(Date.now() / 1000),
    self_id: SELF_ID,
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    message_id: 990001,
    group_id: GROUP_ID,
    user_id: 993818665,
    raw_message: '未读计数验证消息',
    message: [{ type: 'text', data: { text: '未读计数验证消息' } }]
  };
  setTimeout(() => {
    try {
      res.write(`data: ${JSON.stringify(frame)}\n\n`);
      sent = true;
    } catch { /* ignore */ }
  }, 300);
  // 连接保持，直到客户端断开
  req.on('close', () => { try { res.end(); } catch { /* ignore */ } });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
console.log(`  mock SSE 服务：127.0.0.1:${port}`);

/* ---------------- 构造临时运行环境 ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p27-real-'));
const runtimeRoot = path.join(tmp, 'runtime');
fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
fs.writeFileSync(
  path.join(runtimeRoot, 'config', `onebot11_${SELF_ID}.json`),
  JSON.stringify({
    network: {
      httpServers: [{ enable: true, host: '127.0.0.1', port, token: '' }],
      httpSseServers: [{ enable: true, host: '127.0.0.1', port, token: '' }]
    }
  }, null, 2),
  'utf8'
);
// bots.json：底座读取 Bot 档案的地方（格式是 { bots: [...] }）
fs.writeFileSync(path.join(tmp, 'bots.json'), JSON.stringify({
  bots: [{ id: 'bot-test', name: 'test', uin: String(SELF_ID), backend: 'snowcat', runtimeRoot, connect: { websocketClients: [], websocketServers: [] }, advanced: {}, createdAt: Date.now() }]
}, null, 2), 'utf8');

/* ---------------- 初始化并订阅 ---------------- */
const chat = require(path.join(ROOT, 'dist', 'main', 'chat.js'));
const botsMod = require(path.join(ROOT, 'dist', 'main', 'bots.js'));
botsMod.initBots(tmp);
chat.initChat(tmp);

let unreadEvent = null;
chat.chatEvents.on('unread', (u) => { unreadEvent = u; });

const r = chat.startChatEvents('bot-test');
check('A1 订阅成功（真实 SSE 解析路径）', r.ok === true, r.reason ?? '未知原因');

// 等事件帧到达
const deadline = Date.now() + 15000;
while (Date.now() < deadline && !sent) await new Promise((r2) => setTimeout(r2, 200));
check('A2 mock 内核发出事件帧', sent === true, '未收到帧');

// 等未读累加
const deadline2 = Date.now() + 8000;
while (Date.now() < deadline2 && !unreadEvent) await new Promise((r2) => setTimeout(r2, 200));
check('A3 未读事件被广播', unreadEvent !== null, '未收到 unread 事件');

const unread = chat.chatUnread();
check('A4 该会话未读数为 1',
  unread[`group:${GROUP_ID}`] === 1,
  JSON.stringify(unread));
check('A5 未读总数为 1', chat.chatUnreadTotal() === 1, String(chat.chatUnreadTotal()));
check('A6 事件里的总数与查询一致',
  unreadEvent?.total === chat.chatUnreadTotal(),
  JSON.stringify(unreadEvent));

/* ---------------- 落盘 ---------------- */
const unreadFile = path.join(tmp, 'chat', 'unread.json');
check('B1 未读文件已落盘', fs.existsSync(unreadFile), unreadFile);
const persisted = JSON.parse(fs.readFileSync(unreadFile, 'utf8'));
check('B2 落盘内容正确',
  persisted[`group:${GROUP_ID}`] === 1,
  JSON.stringify(persisted));

/* ---------------- 消息落盘 ---------------- */
const store = require(path.join(ROOT, 'dist', 'main', 'chat-store.js'));
const msgs = store.readMessages(path.join(tmp, 'chat'), 'bot-test', `group:${GROUP_ID}`, 20);
check('C1 消息已落盘（后台接收真的收到了）',
  msgs.length === 1 && (msgs[0].text ?? '').includes('未读计数验证消息'),
  JSON.stringify(msgs.map((m) => m.text)));

/* ---------------- 清零 ---------------- */
const after = chat.chatMarkRead(`group:${GROUP_ID}`);   // 返回未读表（IPC 层再包 {unread,total}）
check('D1 清零后条目消失', !(`group:${GROUP_ID}` in after), JSON.stringify(after));
check('D2 清零后总数为 0', chat.chatUnreadTotal() === 0, String(chat.chatUnreadTotal()));
const persisted2 = JSON.parse(fs.readFileSync(unreadFile, 'utf8'));
check('D3 清零也落盘', !(`group:${GROUP_ID}` in persisted2), JSON.stringify(persisted2));

/* ---------------- 自己发的消息不计未读 ---------------- */
chat.chatEvents.removeAllListeners('unread');
let selfEvent = null;
chat.chatEvents.on('unread', (u) => { selfEvent = u; });
// 模拟一条 self_id 相同的消息
const selfFrame = {
  time: Math.floor(Date.now() / 1000),
  self_id: SELF_ID,
  post_type: 'message',
  message_type: 'group',
  sub_type: 'normal',
  message_id: 990002,
  group_id: GROUP_ID,
  user_id: SELF_ID,
  message: [{ type: 'text', data: { text: '自己发的' } }]
};
await new Promise((r2) => setTimeout(r2, 200));

// 直接走内部路径不可行，这里用 store 层的等价检查：归一化后 self=true
const norm = require(path.join(ROOT, 'dist', 'main', 'chat-normalize.js'));
const normalized = norm.normalizeEvent(selfFrame, 'bot-test');
check('E1 自己发的消息被标记为 self',
  normalized !== null && normalized.self === true,
  JSON.stringify(normalized?.self));

server.close();
chat.stopChatEvents();

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
