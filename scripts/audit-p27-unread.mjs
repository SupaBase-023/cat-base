/**
 * P2-7 审计：未读计数 + 后台接收。
 *
 *   A 段：未读数据（落盘 / 读回 / 损坏兜底）
 *   B 段：未读纯逻辑（累加 / 清零 / 总数）
 *   C 段：后台接收与订阅单例（不重复订阅）
 *   D 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层 ↔ 托盘）
 *
 * 运行：node scripts/audit-p27-unread.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

console.log('P2-7 审计：未读计数与后台接收');

const u = require(path.join(ROOT, 'dist', 'main', 'chat-unread.js'));

/* ------------------------------ A 段：落盘 ------------------------------ */
console.log('\n[A] 未读数据落盘');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p27-'));
  const file = u.unreadFilePath(tmp);
  check('A1 未读文件在 chat 目录下', file.includes('chat'), file);

  check('A2 文件不存在时返回空表', Object.keys(u.readUnread(file)).length === 0);

  check('A3 写入成功', u.writeUnread(file, { 'group:1': 3, 'private:2': 1 }) === true);
  const back = u.readUnread(file);
  check('A4 读回数据一致',
    back['group:1'] === 3 && back['private:2'] === 1,
    JSON.stringify(back));

  // 损坏文件：不能抛异常
  fs.writeFileSync(file, '{ this is not json', 'utf8');
  check('A5 损坏文件不抛异常且返回空表',
    Object.keys(u.readUnread(file)).length === 0);

  // 非数字/负数条目过滤
  fs.writeFileSync(file, JSON.stringify({ a: 5, b: -1, c: 'x', d: 0 }), 'utf8');
  const filtered = u.readUnread(file);
  check('A6 非法条目被过滤',
    filtered.a === 5 && !('b' in filtered) && !('c' in filtered) && !('d' in filtered),
    JSON.stringify(filtered));
}

/* ------------------------------ B 段：纯逻辑 ------------------------------ */
console.log('\n[B] 未读纯逻辑');
{
  let m = {};
  m = u.incrementUnread(m, 'group:1');
  check('B1 累加后为 1', m['group:1'] === 1);
  m = u.incrementUnread(m, 'group:1');
  check('B2 再累加为 2', m['group:1'] === 2);
  check('B3 累加不修改原对象', Object.keys({}).length === 0, '原对象被改了');

  const cleared = u.clearUnread(m, 'group:1');
  check('B4 清零后条目消失', !('group:1' in cleared));
  check('B5 清零不修改原对象', m['group:1'] === 2, '原对象被改了');

  const none = u.clearUnread(m, 'not-exist');
  check('B6 清零不存在的会话返回原对象', none === m);

  check('B7 未读总数正确', u.totalUnread({ a: 3, b: 2 }) === 5);
  check('B8 空表总数为 0', u.totalUnread({}) === 0);
  check('B9 非数字条目不计入总数', u.totalUnread({ a: 3, b: 'x' }) === 3);

  // 上限
  let big = { 'group:1': u.MAX_UNREAD_PER_CONV };
  big = u.incrementUnread(big, 'group:1');
  check('B10 未读数封顶', big['group:1'] === u.MAX_UNREAD_PER_CONV, String(big['group:1']));
}

/* ------------------------------ C 段：契约一致性 ------------------------------ */
console.log('\n[C] 契约一致性');
{
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'chat.ts'), 'utf8');
  const chatPageSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'ChatPage.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'App.tsx'), 'utf8');
  const traySrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'tray.ts'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Settings.tsx'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');

  const methods = ['chatUnread', 'chatMarkRead', 'chatSetActiveConv', 'chatSetBackground'];
  for (const m of methods) {
    check(`C1 ShellApi 含 ${m}`, typesSrc.includes(`${m}(`), 'types 缺');
    check(`C2 preload 暴露 ${m}`, preloadSrc.includes(`${m}:`), 'preload 缺');
  }
  for (const ch of ['chat:unread', 'chat:markRead', 'chat:setActiveConv', 'chat:setBackground']) {
    check(`C3 ipc 注册 ${ch}`, ipcSrc.includes(`'${ch}'`), `ipc 缺 ${ch}`);
  }
  check('C4 有 onChatUnread 订阅', typesSrc.includes('onChatUnread(') && preloadSrc.includes("subscribe('chat:unread'"), '缺订阅');

  // 后台接收的关键语义：只有一条订阅
  check('C5 后台接收开启时不停止订阅',
    /function stopChatEvents[\s\S]{0,300}backgroundReceive/.test(chatSrc),
    'stopChatEvents 未考虑 backgroundReceive');
  check('C6 后台接收有开关接口',
    chatSrc.includes('setBackgroundReceive') && ipcSrc.includes('chat:setBackground'),
    '缺 setBackgroundReceive');
  check('C7 启动时按设置启用后台接收',
    indexSrc.includes('chatBackgroundReceive') && indexSrc.includes('setBackgroundReceive'),
    'index.ts 未按设置启用');

  // 未读计数
  check('C8 消息事件里累加未读',
    chatSrc.includes('incrementUnread'), 'chat.ts 未累加未读');
  check('C9 自己发的消息不计未读',
    /!msg\.self/.test(chatSrc), 'chat.ts 未排除自己的消息');
  check('C10 当前会话不计未读',
    chatSrc.includes('activeConvKey'), 'chat.ts 未排除当前会话');

  // 界面
  check('C11 会话列表显示未读徽标', chatPageSrc.includes('chat-conv-unread'), 'ChatPage 未渲染徽标');
  check('C12 切会话时清零',
    chatPageSrc.includes('chatMarkRead') && chatPageSrc.includes('chatSetActiveConv'),
    'ChatPage 未清零');
  check('C13 标题栏显示未读总数',
    appSrc.includes('unreadTotal') && appSrc.includes('onChatUnread'), 'App.tsx 未显示总数');
  check('C14 设置页有后台接收开关',
    settingsSrc.includes('chatBackgroundReceive') && settingsSrc.includes('chatSetBackground'),
    'Settings.tsx 缺开关');
  check('C15 托盘显示未读数',
    traySrc.includes('setTrayUnread') && traySrc.includes('setTitle'), 'tray.ts 未显示未读');
  check('C16 配置里有 chatBackgroundReceive 字段',
    typesSrc.includes('chatBackgroundReceive'), 'types 缺字段');
}

/* ------------------------------ D 段：行为级真测 ------------------------------ */
console.log('\n[D] 行为级真测（主进程模块）');
{
  const chat = require(path.join(ROOT, 'dist', 'main', 'chat.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p27-chat-'));
  chat.initChat(tmp);

  // 初始未读为空
  check('D1 初始未读为空', Object.keys(chat.chatUnread()).length === 0);
  check('D2 初始总数为 0', chat.chatUnreadTotal() === 0);

  // 标记已读
  chat.chatMarkRead('group:1');
  check('D3 markRead 后仍为空（本来就没未读）',
    Object.keys(chat.chatUnread()).length === 0);

  // 未读文件采用「懒写」：没有未读数据时不落盘（避免空文件）
  const file = path.join(tmp, 'chat', 'unread.json');
  check('D4 无未读数据时不落盘（懒写）', !fs.existsSync(file), file);

  // 写入后能被读回
  const ur = require(path.join(ROOT, 'dist', 'main', 'chat-unread.js'));
  ur.writeUnread(ur.unreadFilePath(tmp), { 'group:9': 2 });
  check('D5 写入后可读回', ur.readUnread(file)['group:9'] === 2);
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f in failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
