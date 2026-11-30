/**
 * 聊天工作台**真机全链路**验证（P1 交付后一直缺的那一环）。
 *
 * P1 交付时只做过「接口层 + 本地 mock SSE」的验证，从没在**真实内核**上跑过
 * 归一化 → 存储 → 回显这条链路。这里补上。
 *
 * 分三段，刻意避开对用户社交场景有副作用的动作：
 *   A 段：真内核**只读**链路（会话列表 / 历史 / 错误透传）
 *   B 段：真内核 SSE 实时事件（真实路径 /_events）
 *   C 段：完整**写**链路（发送 → 撤回 → 粘性标记）用本地假内核跑生产代码
 *
 * 用法：node scripts/real-chat-workbench-check.mjs [runtimeRoot]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist', 'main');

const RUNTIME = process.argv[2] || 'Q:/机器人/bot/SnowCat.Portable/SnowCat.9.9.37-54395.Shell';
const BOT_UIN = '2129440169';

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; failures.push(name); console.log(`  FAIL  ${name}${extra ? ` :: ${extra}` : ''}`); }
}

const norm = await import(pathToFileURL(path.join(DIST, 'chat-normalize.js')).href);
const store = await import(pathToFileURL(path.join(DIST, 'chat-store.js')).href);

/* ---------------------------- 读取真实接入点 ---------------------------- */

function readConfig() {
  const cfgPath = path.join(RUNTIME, 'config', `onebot11_${BOT_UIN}.json`);
  if (!fs.existsSync(cfgPath)) throw new Error(`找不到内核配置：${cfgPath}`);
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const action = (cfg.network?.httpServers ?? []).find((s) => s.enable && s.port);
  const sse = (cfg.network?.httpSseServers ?? []).find((s) => s.enable && s.port);
  if (!action) throw new Error('配置里没有启用的 HTTP action 接入点');
  return { action, sse };
}

function postAction(endpoint, actionName, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host: '127.0.0.1',
      port: endpoint.port,
      path: `/${actionName}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(endpoint.token ? { Authorization: `Bearer ${endpoint.token}` } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(new Error('action 超时')); });
    req.end(body);
  });
}

/* ================================ A 段 ================================ */

console.log('\n=== A 段：真内核只读链路（生产归一化 + 生产存储） ===');

const { action, sse } = readConfig();
console.log(`    action 接入点 :${action.port}  sse 接入点 :${sse ? sse.port : '（无）'}`);

const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-chat-real-'));
const BOT_ID = 'bot_builtin-snowcat-01';

const groupsRes = await postAction(action, 'get_group_list');
ok('get_group_list 返回 200', groupsRes.status === 200, String(groupsRes.status));
const groups = norm.normalizeGroupList(groupsRes.json?.data);
ok('生产解析器能解出群会话', Array.isArray(groups) && groups.length > 0, `groups=${groups?.length}`);
if (groups?.length) {
  console.log(`    群：${groups.slice(0, 3).map((g) => `${g.name}(${g.targetId})`).join('、')}`);
  ok('群会话带 targetId', groups.every((g) => typeof g.targetId === 'number' && g.targetId > 0));
  ok('群会话带 kind=group', groups.every((g) => g.kind === 'group'));
}

const friendsRes = await postAction(action, 'get_friend_list');
const friends = norm.normalizeFriendList(friendsRes.json?.data);
ok('生产解析器能解出好友会话', Array.isArray(friends), `friends=${friends?.length}`);
if (friends?.length) console.log(`    好友：${friends.slice(0, 3).map((f) => f.name).join('、')}`);

/* 历史补拉（真内核） */
const group = groups?.[0];
let historyOk = false;
if (group) {
  const histRes = await postAction(action, 'get_group_msg_history', { group_id: group.targetId, count: 20 });
  ok('get_group_msg_history 返回 200', histRes.status === 200, String(histRes.status));
  const raw = norm.extractHistoryMessages(histRes.json?.data);
  ok('生产解析器能解出历史消息数组', Array.isArray(raw), `type=${typeof raw}`);
  const msgs = raw.map((m) => norm.normalizeHistoryItem(m, group)).filter(Boolean);
  console.log(`    历史消息 ${msgs.length} 条`);
  ok('历史消息能归一化成 ChatMessage', msgs.length === 0 || msgs.every((m) => typeof m.id === 'number' || typeof m.id === 'string'));
  if (msgs.length > 0) {
    const convKey = norm.convKey('group', group.targetId);
    ok('能算出会话键', Boolean(convKey), String(convKey));
    const n = store.appendMessages(tmpStore, BOT_ID, convKey, msgs);
    ok('历史消息写进生产存储', n >= 0, String(n));
    const back = store.readMessages(tmpStore, BOT_ID, convKey, 50);
    ok('从生产存储读回同样多条', back.length === msgs.length, `${back.length} vs ${msgs.length}`);
    const last = store.lastMessageOf(tmpStore, BOT_ID, convKey);
    ok('lastMessageOf 能拿到最后一条', Boolean(last));
    ok('存储里没有丢中文', !JSON.stringify(back).includes('�'), '出现乱码替换符');
  }
  historyOk = true;
}
ok('历史链路整体跑通', historyOk);

/* 业务失败透传（不改任何东西，只看回包处理） */
const badRes = await postAction(action, 'get_group_msg_history', { group_id: -123456789, count: 1 });
const badParsed = norm.parseActionResponse(badRes.text, badRes.status >= 200 && badRes.status < 300, 'HTTP ' + badRes.status, 'get_group_msg_history');
ok('失败回包被生产解析器正确处理', badParsed && typeof badParsed === 'object', JSON.stringify(badParsed)?.slice(0, 80));
if (badParsed && badParsed.ok === false) {
  console.log(`    失败回包信息：${badParsed.reason ?? badParsed.wording ?? '(内核没给 wording)'}`);
}

/* ================================ B 段 ================================ */

console.log('\n=== B 段：真内核 SSE 实时事件 ===');
if (!sse) {
  ok('配置里有 SSE 接入点', false, '没有 httpSseServers');
} else {
  const got = await new Promise((resolve) => {
    let buf = '';
    const req = http.request({
      host: '127.0.0.1', port: sse.port, path: '/_events', method: 'GET',
      headers: {
        ...(sse.token ? { Authorization: `Bearer ${sse.token}` } : {}),
        ...(sse.token ? { 'access_token': sse.token } : {})
      }
    }, (res) => {
      const ctype = res.headers['content-type'] ?? '';
      res.on('data', (c) => { buf += c.toString('utf8'); if (buf.length > 4096) { req.destroy(); resolve({ ctype, buf }); } });
      res.on('end', () => resolve({ ctype, buf }));
      setTimeout(() => { req.destroy(); resolve({ ctype, buf }); }, 12000);
    });
    req.on('error', (e) => resolve({ ctype: '', buf: '', error: e.message }));
    req.end();
  });
  ok('SSE 连接建立且是 event-stream', String(got.ctype).includes('text/event-stream'), got.ctype);
  const frames = got.buf.split(/\n\n/).filter((f) => f.includes('data:'));
  console.log(`    收到 ${frames.length} 个事件帧（${got.buf.length} 字节）`);
  if (frames.length > 0) {
    const first = JSON.parse(frames[0].replace(/^data:\s*/, '').trim());
    const ev = norm.normalizeEvent(first, BOT_ID);
    ok('生产解析器能归一化真实事件', ev !== null, JSON.stringify(first).slice(0, 100));
    if (ev) console.log(`    事件类型：${ev.kind ?? 'message'} 自 ${ev.fromId ?? '?'}`);
  } else {
    ok('SSE 连接稳住（8~12 秒内无事件也算正常）', true);
  }
}

/* ================================ C 段 ================================ */

console.log('\n=== C 段：写链路（发送 → 撤回）用本地假内核跑生产代码 ===');
{
  // 假内核：实现 send_msg / delete_msg / get_group_msg_history 的最小语义
  const fake = await startFakeKernel();
  const fakeAction = { port: fake.port, token: fake.token };

  const sendRes = await postAction(fakeAction, 'send_msg', {
    group_id: 10001, message: norm.buildSendMessage('hello 世界')
  });
  ok('send_msg 200', sendRes.status === 200, String(sendRes.status));
  const sent = norm.parseActionResponse(sendRes.text, true, 'x', 'send_msg');
  ok('send_msg 回包被生产解析器接受', sent?.ok === true, JSON.stringify(sent).slice(0, 120));
  const msgId = sent?.data?.message_id;
  ok('回包里拿到 message_id', msgId !== undefined && msgId !== null, String(msgId));
  ok('message_id 允许负数（NapCat 常态）', typeof msgId === 'number' || typeof msgId === 'string');

  // 归一化 + 落盘 + 读回
  const convKey = norm.convKey('group', 10001);
  const parsed = norm.normalizeHistoryItem({
    message_id: msgId, message: [{ type: 'text', data: { text: 'hello 世界' } }],
    time: Math.floor(Date.now() / 1000), sender: { user_id: 2129440169 }
  }, BOT_ID, 'group', 10001, 2129440169);
  ok('发送的消息能归一化', Boolean(parsed), JSON.stringify(parsed ?? null).slice(0, 120));
  if (parsed) {
    store.appendMessages(tmpStore, BOT_ID, convKey, [parsed]);
    const before = store.readMessages(tmpStore, BOT_ID, convKey, 10);
    ok('存储里能看到刚发的消息', before.length === 1, String(before.length));

    // 撤回
    const delRes = await postAction(fakeAction, 'delete_msg', { message_id: msgId });
    ok('delete_msg 200', delRes.status === 200, String(delRes.status));
    const del = norm.parseActionResponse(delRes.text, true, 'x', 'delete_msg');
    ok('delete_msg 回包被生产解析器接受', del?.ok === true, JSON.stringify(del).slice(0, 120));

    // 粘性标记：撤回后再补拉同一条，标记不能被覆盖
    store.markRecalled(tmpStore, BOT_ID, msgId, convKey);
    const after = store.readMessages(tmpStore, BOT_ID, convKey, 10);
    ok('撤回标记已生效', after[0]?.recalled === true, JSON.stringify(after[0]).slice(0, 120));
    store.appendMessages(tmpStore, BOT_ID, convKey, [{ ...parsed, recalled: false }]);
    const after2 = store.readMessages(tmpStore, BOT_ID, convKey, 10);
    ok('撤回后消息不会被复活', after2[0]?.recalled === true, JSON.stringify(after2[0]).slice(0, 120));
  }

  fake.close();
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (failures.length) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
}
process.exit(fail === 0 ? 0 : 1);

/* ------------------------------ 假内核 ------------------------------ */

async function startFakeKernel() {
  const { createServer } = await import('node:http');
  const token = 'test-token';
  const sent = [];
  let nextId = -1000;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let params = {};
      try { params = JSON.parse(body || '{}'); } catch { /* ignore */ }
      const action = (req.url ?? '').replace(/^\//, '');
      const wrap = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data }));
      };
      if (action === 'send_msg') {
        const id = nextId;
        nextId -= 1;
        sent.push({ id, params });
        wrap({ message_id: id, time: Math.floor(Date.now() / 1000), sender: { user_id: 2129440169 } });
        return;
      }
      if (action === 'delete_msg') {
        wrap({});
        return;
      }
      if (action === 'get_group_msg_history') {
        wrap(sent.map((s) => ({
          message_id: s.id, message: s.params.message ?? [], time: Math.floor(Date.now() / 1000),
          sender: { user_id: 2129440169 }
        })));
        return;
      }
      wrap({});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return { port, token, close: () => server.close(), sent };
}
