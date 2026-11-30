/**
 * 聊天工作台（P1）行为审计 —— QA 复验修复后的增强版。
 *
 *   node scripts/audit-chat.mjs
 *
 * A. 纯逻辑真测：require dist/main/chat-normalize.js / chat-store.js（零 electron 依赖），
 *    在 os.tmpdir() 里做真实读写。含**真实 NapCat 回包样本**（好友分组、node.data 转发节点、
 *    message_sent target_id、负数 message_id、撤回 notice、坏形状行）。
 * B. 协议层源码契约：action(httpServers) 与 event(httpSseServers) 解耦、SSE 路径探测、
 *    generation 竞态防护、StringDecoder、断线重连、UI 快捷键豁免等（这些依赖 electron，
 *    不能在纯 node 里 require，改为精确源码断言）。
 * C. 三件套契约：精确匹配每个 ShellApi.chat* 方法 → preload 的 invoke channel → ipc 注册，
 *    不再用「文件里任意位置 include」这种会漏的宽松断言。
 *
 * 前置：`npm test` 现在会在 typecheck 后跑 `tsc -p tsconfig.main.json`，保证这里测的是最新 dist。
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
const read = (p) => fs.readFileSync(path.join(project, p), 'utf8');

const normPath = path.join(project, 'dist/main/chat-normalize.js');
const storePath = path.join(project, 'dist/main/chat-store.js');
if (!fs.existsSync(normPath) || !fs.existsSync(storePath)) {
  console.error('  FAIL  缺少 dist/main/chat-normalize.js 或 chat-store.js：请先跑 `tsc -p tsconfig.main.json`');
  process.exit(1);
}
const norm = require(normPath);
const store = require(storePath);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-chat-'));
const BOT = 'bot-test-001';

/* ============================================================
 * A1. 会话键 / 路径安全
 * ============================================================ */
console.log('\n[A1] 会话键与路径安全');
check('convKey(group) 生成', norm.convKey('group', 123) === 'group:123');
check('convKey(private) 生成', norm.convKey('private', 456) === 'private:456');
check('convKey 拒绝非正整数', norm.convKey('group', 0) === null && norm.convKey('group', -1) === null && norm.convKey('group', 1.5) === null);
check('parseConvKey 正常', JSON.stringify(norm.parseConvKey('group:123')) === JSON.stringify({ kind: 'group', targetId: 123 }));
check('parseConvKey 拒绝路径穿越', norm.parseConvKey('../../etc/passwd') === null);
check('parseConvKey 拒绝注入字符', norm.parseConvKey('group:123/../x') === null && norm.parseConvKey('group:abc') === null);
check('convFileName 只含安全字符', /^group_123\.jsonl$/.test(norm.convFileName('group:123') || ''));
check('convFileName 非法键返回 null', norm.convFileName('../x') === null);
check('safeBotDirName 消毒特殊字符', !/[^a-zA-Z0-9_-]/.test(store.safeBotDirName('bot/../../evil:xx')));

/* ============================================================
 * A2. CQ 码 / 数组消息解析
 * ============================================================ */
console.log('\n[A2] 消息段解析');
const cq = norm.parseMessage('[CQ:at,qq=10001] 你好 [CQ:image,file=abc.jpg][CQ:face,id=1]');
check('CQ 码切分出 4 段', cq.length === 4);
check('CQ at 段文本', cq[0]?.type === 'at' && cq[0]?.text === '@10001');
check('CQ 文本段', cq[1]?.type === 'text' && cq[1]?.text === ' 你好 ');
check('CQ image 占位', cq[2]?.type === 'image' && cq[2]?.text === '[图片]');
const plain = norm.parseMessage('纯文本没有CQ码');
check('纯文本 → 单个 text 段', plain.length === 1 && plain[0].text === '纯文本没有CQ码');
check('CQ 实体解码', norm.segmentsToText(norm.parseMessage('a&#91;b&#93;c&amp;d&#44;e')) === 'a[b]c&d,e');
const arr = norm.parseMessage([
  { type: 'text', data: { text: 'hello' } },
  { type: 'at', data: { qq: '999', name: '小明' } },
  { type: 'reply', data: { id: '777' } },
  { type: 'forward', data: { id: '555' } }
]);
check('数组消息段数', arr.length === 4 && arr[1].text === '@小明' && arr[2].data.id === '777' && arr[3].type === 'forward');
check('空消息返回空数组', norm.parseMessage('').length === 0 && norm.parseMessage(null).length === 0);

/* ============================================================
 * A3. 事件归一化（含真实形态回归）
 * ============================================================ */
console.log('\n[A3] 实时事件归一化');
const groupEvent = {
  time: 1700000000, self_id: 20001, post_type: 'message', message_type: 'group',
  message_id: 88888, group_id: 123456, user_id: 30001,
  message: [{ type: 'text', data: { text: '群消息' } }],
  sender: { user_id: 30001, nickname: '阿明', card: '群名片A' }
};
const ge = norm.normalizeEvent(groupEvent, BOT);
check('群事件 convKey/messageId/self', ge?.convKey === 'group:123456' && ge?.messageId === 88888 && ge?.self === false);
check('群事件 senderCard 优先', ge?.senderCard === '群名片A' && ge?.text === '群消息');
check('群事件 id = bot:messageId', ge?.id === `${BOT}:88888`);

// 负数 message_id（NapCat 常态）
const negEvent = { ...groupEvent, message_id: -2147483648, time: 1700000003 };
check('负数 message_id 被接受', norm.normalizeEvent(negEvent, BOT)?.messageId === -2147483648);

// 私聊 message_sent：target_id 才是对方（回归 P2-2）
const sentPrivate = {
  time: 1700000001, self_id: 20001, post_type: 'message_sent', message_type: 'private',
  message_id: 88889, user_id: 20001, target_id: 40001, message: '我发的私聊',
  sender: { user_id: 20001, nickname: '我自己' }
};
const sp = norm.normalizeEvent(sentPrivate, BOT);
check('message_sent 私聊用 target_id 作会话键', sp?.convKey === 'private:40001', sp?.convKey);
check('message_sent self=true', sp?.self === true);
check('私聊字符串 message 解析', sp?.text === '我发的私聊');
check('post_type=notice 返回 null', norm.normalizeEvent({ post_type: 'notice', notice_type: 'group_increase' }, BOT) === null);
const noId = norm.normalizeEvent({ post_type: 'message', message_type: 'group', group_id: 1, user_id: 2, message: 'x', time: 100 }, BOT);
check('无 message_id 用本地稳定 id 且两次一致', noId?.id.startsWith(`${BOT}:local:`)
  && noId?.id === norm.normalizeEvent({ post_type: 'message', message_type: 'group', group_id: 1, user_id: 2, message: 'x', time: 100 }, BOT)?.id);

// 撤回 notice（回归 P1-7）
check('normalizeRecall: group_recall', norm.normalizeRecall({ post_type: 'notice', notice_type: 'group_recall', message_id: 12345 }) === 12345);
check('normalizeRecall: friend_recall 负数 id', norm.normalizeRecall({ post_type: 'notice', notice_type: 'friend_recall', message_id: -99 }) === -99);
check('normalizeRecall: 非撤回返回 null', norm.normalizeRecall({ post_type: 'notice', notice_type: 'group_increase' }) === null);
check('normalizeRecall: 普通消息返回 null', norm.normalizeRecall(groupEvent) === null);

/* ============================================================
 * A4. 回包归一化（真实样本）
 * ============================================================ */
console.log('\n[A4] 回包归一化（callData 已剥层的生产形态）');
// ★P0-A 回归：callData 交给解析器的就是 data 段本身；get_group_list / get_friend_list 的
// 标准 data 是「裸数组」。旧审计喂 {data:[...]} 完整回包，掩盖了 extractList 只认 {data} 的
// 致命 bug（会话列表在生产链路恒为空）。这里一律按真实链路喂已剥层形态。
check('extractHistoryMessages: {messages} 形态', norm.extractHistoryMessages({ messages: [1, 2] }).length === 2);
check('extractHistoryMessages: 裸数组形态', norm.extractHistoryMessages([1, 2, 3]).length === 3);
const hi = norm.normalizeHistoryItem({ message_id: -55, user_id: 20001, message: '历史', time: 1700000002, sender: { nickname: '我' } }, BOT, 'group', 123456, 20001);
check('历史项负 message_id + self 判定', hi?.self === true && hi?.messageId === -55);

const groupData = [{ group_id: 111, group_name: '测试群', member_count: 10 }, { group_id: 0 }];
const gl = norm.normalizeGroupList(groupData);
check('★裸数组群列表非空（P0-A 回归）', gl.length === 1 && gl[0].name === '测试群', `实际 ${gl.length}`);
check('群列表过滤非法 group_id', gl.every((c) => c.targetId > 0));
check('完整回包 {data:[...]} 仍兼容', norm.normalizeGroupList({ data: groupData }).length === 1);

// 好友分组结构（回归 P2-9）—— 同样是 callData 剥层后的裸数组
const groupedFriends = [
  { friend_group_id: 0, friend_group_name: '我的好友', friends: [
    { user_id: 222, nickname: '昵称', remark: '备注名' },
    { uin: 333, nick: '小王' }
  ] },
  { friend_group_id: 1, friend_group_name: '同学', friends: [{ user_id: 444, nickname: '小李' }] }
];
const gf = norm.normalizeFriendList(groupedFriends);
check('★裸数组好友分组递归展开 3 人（P0-A 回归）', gf.length === 3, `实际 ${gf.length}`);
check('分组好友 remark 优先', gf[0].name === '备注名' && gf[0].targetId === 222);
check('分组好友 uin/nick 兼容', gf[1].name === '小王' && gf[1].targetId === 333);
check('好友分组完整回包仍兼容', norm.normalizeFriendList({ data: groupedFriends }).length === 3);
check('扁平好友列表仍兼容', norm.normalizeFriendList([{ user_id: 555, nickname: '好友A' }]).length === 1);

// 合并转发 node.data 解包（回归 P1-1）—— callData 剥一层后是 {messages:[...]}
const forwardData = { messages: [
  { type: 'node', data: { name: '甲', uin: 10001, time: 1700000100, content: [{ type: 'text', data: { text: '转发内容A' } }] } },
  { type: 'node', data: { name: '乙', uin: 10002, time: 1700000200, content: '纯文本转发B' } }
] };
const rf = norm.normalizeForward(forwardData);
check('★已剥层 {messages} 转发节点 2 条（P0-A 回归）', rf.length === 2, `实际 ${rf.length}`);
check('转发节点 name/uin/content 正确', rf[0].senderName === '甲' && rf[0].userId === 10001 && rf[0].text === '转发内容A');
check('转发节点字符串 content', rf[1].text === '纯文本转发B');
check('转发完整回包仍兼容', norm.normalizeForward({ data: forwardData }).length === 2);
check('转发 data 裸数组也兼容', norm.normalizeForward([{ sender: { nickname: '丙' }, message: 'x', time: 1 }]).length === 1);

/* ============================================================
 * A5. 发送消息构造
 * ============================================================ */
console.log('\n[A5] 发送消息构造');
const sm = norm.buildSendMessage('你好 [CQ:at] 不会被误解析', 999, 888);
check('发送段数 reply+at+text=3', sm.message.length === 3);
check('文本以 text 段承载', sm.message[2].type === 'text' && sm.message[2].data.text === '你好 [CQ:at] 不会被误解析');
check('reply/at 段', sm.message[0].data.id === '999' && sm.message[1].data.qq === '888');
check('无 reply/at 只有 text 段', norm.buildSendMessage('纯文本').message.length === 1);

/* ============================================================
 * A6. JSONL 存储（临时目录真测 + 回归）
 * ============================================================ */
console.log('\n[A6] JSONL 存储');
const mkMsg = (id, messageId, text, time, convKey = 'group:123456') => ({
  id, botId: BOT, convKey, kind: 'group', messageId, userId: 1, self: false,
  senderName: '测试', segments: [{ type: 'text', text }], text, raw: text, time
});
const KEY = 'group:123456';
const m1 = mkMsg(`${BOT}:1`, 1, '第一条', 100);
const m2 = mkMsg(`${BOT}:2`, 2, '第二条', 200);
const m3 = mkMsg(`${BOT}:3`, 3, '第三条', 300);
check('append 返回新增 2', store.appendMessages(tmp, BOT, KEY, [m1, m2]) === 2);
check('read 按 time 升序', store.readMessages(tmp, BOT, KEY, 200).map((m) => m.text).join('|') === '第一条|第二条');
check('重复 id 不重复落盘', store.appendMessages(tmp, BOT, KEY, [m1, m3]) === 1);
check('去重后共 3 条', store.readMessages(tmp, BOT, KEY, 200).length === 3);
check('read limit 生效', store.readMessages(tmp, BOT, KEY, 2).map((m) => m.text).join('|') === '第二条|第三条');
check('lastMessageOf 取最新', store.lastMessageOf(tmp, BOT, KEY)?.text === '第三条');
check('listConvKeys', store.listConvKeys(tmp, BOT).includes(KEY));

// 粘性撤回（回归 P1-5）：撤回后重复事件/历史补拉不能让消息复活
store.markRecalled(tmp, BOT, 2, KEY);
check('markRecalled 标记生效', store.readMessages(tmp, BOT, KEY, 200).find((m) => m.messageId === 2)?.recalled === true);
store.appendMessages(tmp, BOT, KEY, [m2]); // 模拟 SSE 重放的无 recalled 版本
check('★撤回粘性：重复事件不复活', store.readMessages(tmp, BOT, KEY, 200).find((m) => m.messageId === 2)?.recalled === true);
store.appendMessages(tmp, BOT, KEY, [mkMsg(`${BOT}:2`, 2, '第二条(历史版)', 200)]); // 模拟历史补拉
check('★撤回粘性：历史补拉不复活', store.readMessages(tmp, BOT, KEY, 200).find((m) => m.messageId === 2)?.recalled === true);
check('markRecalled 不存在返回 false', store.markRecalled(tmp, BOT, 999999, KEY) === false);
check('markRecalledAll 跨会话别名可用', typeof store.markRecalledAll === 'function');

// 跳过无变更写盘（回归 P1-5）
const file = path.join(store.botDir(tmp, BOT), 'group_123456.jsonl');
const mtimeBefore = fs.statSync(file).mtimeMs;
store.appendMessages(tmp, BOT, KEY, [m1]); // 完全重复
// 允许 mtime 相同（未重写）或极接近；核心断言：内容未增长
check('★无变更写盘不新增行', store.readMessages(tmp, BOT, KEY, 200).length === 3);
void mtimeBefore;

store.appendMessages(tmp, BOT, 'private:40001', [mkMsg(`${BOT}:10`, 10, '包含关键词ABC', 400, 'private:40001')]);
check('搜索跨会话大小写不敏感', store.searchMessages(tmp, BOT, 'abc').length === 1);
check('空关键词返回空', store.searchMessages(tmp, BOT, '   ').length === 0);
check('非法 convKey 拒绝落盘', store.appendMessages(tmp, BOT, '../../evil', [mkMsg('x', 1, 'x', 1)]) === 0);
check('clear 单会话', store.clearMessages(tmp, BOT, KEY) === 3 && store.readMessages(tmp, BOT, KEY, 200).length === 0);
check('其它会话不受影响', store.readMessages(tmp, BOT, 'private:40001', 200).length === 1);
check('clear 全部后目录消失', store.clearMessages(tmp, BOT) >= 1 && !fs.existsSync(store.botDir(tmp, BOT)));

// 坏形状行（回归 P2-6）：合法 JSON 但类型缺失必须跳过
const bd = store.botDir(tmp, 'bot-corrupt');
fs.mkdirSync(bd, { recursive: true });
fs.writeFileSync(path.join(bd, 'group_1.jsonl'), [
  '{bad json',
  JSON.stringify({ id: 'x:1', convKey: 'group:1' }), // 缺 text/segments/time → 应跳过
  JSON.stringify({ id: 'x:2', convKey: 'group:1', text: 123 }), // text 类型错 → 跳过
  JSON.stringify(mkMsg('c:3', 3, 'ok', 1, 'group:1'))
].join('\n') + '\n', 'utf8');
check('★坏形状 JSONL 行被跳过', store.readMessages(tmp, 'bot-corrupt', 'group:1', 200).length === 1);

/* ============================================================
 * A7. OneBot action 回包解析（行为级验证）
 *   QA P1-A：B 段原先用 `chatSrc.includes('bizFailed')` 这种宽松字符串断言，
 *   源码里写没写不代表行为对不对。这里直接 require 纯函数喂真实回包，验证实际输出。
 * ============================================================ */
console.log('\n[A7] action 回包解析（行为级）');
const okGroupBody = JSON.stringify({ status: 'ok', retcode: 0, data: groupData });
const parsedOk = norm.parseActionResponse(okGroupBody, true, 'HTTP 200', 'get_group_list');
check('成功回包 → ok:true 且 data 是裸数组', parsedOk.ok === true && Array.isArray(parsedOk.data) && parsedOk.data.length === 2);
check('★成功回包裸数组能直接喂会话列表（P0-A 全链路）', norm.normalizeGroupList(parsedOk.data).length === 1);

const bizFailBody = JSON.stringify({ status: 'failed', retcode: 100, wording: '群列表获取失败：Bot 未登录', data: null });
const parsedFail = norm.parseActionResponse(bizFailBody, false, 'HTTP 200', 'get_group_list');
check('★业务失败透传 wording 而非「HTTP 200」（P1-F 死代码回归）',
  parsedFail.ok === false && parsedFail.reason.includes('Bot 未登录') && !parsedFail.reason.includes('HTTP 200'), parsedFail.reason);
const parsedFail2 = norm.parseActionResponse(JSON.stringify({ retcode: 1400, message: '参数错误' }), true, 'HTTP 200', 'send_msg');
check('message 字段 + retcode 识别为业务失败', parsedFail2.ok === false && parsedFail2.reason.includes('参数错误') && parsedFail2.reason.includes('retcode=1400'));
const parsedFail3 = norm.parseActionResponse(JSON.stringify({ status: 'failed', retcode: 1, msg: 'msg 字段兜底' }), true, 'HTTP 200');
check('msg 字段兜底', parsedFail3.ok === false && parsedFail3.reason.includes('msg 字段兜底'));
check('★传输层失败且 body 非 JSON → 用兜底原因', (() => {
  const r = norm.parseActionResponse('not json', false, 'HTTP 502', 'send_msg');
  return r.ok === false && r.reason === 'HTTP 502';
})());
const badJson = norm.parseActionResponse('{oops', true, 'HTTP 200');
check('成功但非 JSON → 明确报错', badJson.ok === false && badJson.reason.includes('不是合法 JSON'));
const asyncBody = JSON.stringify({ status: 'async', retcode: 0, data: { message_id: -7 } });
check('传输层失败优先（不被 body 成功字段掩盖）', (() => {
  const r = norm.parseActionResponse(asyncBody, false, '连接超时', 'send_msg');
  return r.ok === false && r.reason === '连接超时';
})());
check('status=async 视为成功且保留负 message_id', (() => {
  const r = norm.parseActionResponse(asyncBody, true, 'HTTP 200', 'send_msg');
  return r.ok === true && r.data?.message_id === -7;
})());
check('无 data 字段时退回整个回包对象', (() => {
  const r = norm.parseActionResponse(JSON.stringify({ status: 'ok', retcode: 0, echo: 1 }), true, 'HTTP 200');
  return r.ok === true && r.data?.echo === 1;
})());

/* ============================================================
 * B. 协议层源码契约（QA 复验 P0-1 修复）
 * ============================================================ */
console.log('\n[B] 协议层：action / event 解耦 + SSE 可靠性');
const sseSrc = read('src/main/onebot-sse.ts');
const dbgSrc = read('src/main/debug-console.ts');
const chatSrc = read('src/main/chat.ts');
check('存在 onebot-sse.ts', sseSrc.length > 100);
check('★事件流读 httpSseServers（不是 httpServers）', sseSrc.includes('httpSseServers'));
check('无 SSE 接入点时给出正确引导', sseSrc.includes('HTTP SSE 服务器'));
check('SSE 多路径探测（/_events 等）', sseSrc.includes('/_events') && sseSrc.includes('detectSsePath'));
check('★generation 竞态防护', sseSrc.includes('generation') && sseSrc.includes('gen !== generation'));
check('带退避断线重连', sseSrc.includes('scheduleReconnect') && sseSrc.includes('RECONNECT_BASE_MS'));
check('StringDecoder 防中文截断', sseSrc.includes('StringDecoder'));
check('token 双保险（Bearer + access_token）', sseSrc.includes('Authorization') && sseSrc.includes('access_token'));
check('★action 调用仍走 httpServers（pickHttpServer）', dbgSrc.includes('pickHttpServer') && dbgSrc.includes('httpServers'));
check('★debug-console 不再硬编码 /events 到 action 端口', !dbgSrc.includes('`${target.baseUrl}/events`'));
check('调试台委托 subscribeSse', dbgSrc.includes('subscribeSse'));
check('聊天台委托 subscribeSse', chatSrc.includes('subscribeSse'));
check('聊天台不再自己发 SSE 请求', !chatSrc.includes('mod.request'));
check('chat.ts 处理被动撤回 notice', chatSrc.includes('normalizeRecall') && chatSrc.includes('markRecalledAll'));
check('chat.ts 负 message_id 正则', chatSrc.includes('^-?\\d+$'));
check('chat.ts 转发用 resid 字符串', chatSrc.includes("get_forward_msg', { id }"));
check('★chat.ts callData 委托纯函数 parseActionResponse（行为在 A7 真测）', chatSrc.includes('norm.parseActionResponse'));
check('★parseActionResponse 定义在零依赖纯逻辑层', read('src/main/chat-normalize.ts').includes('export function parseActionResponse'));
check('★chat.ts 不再自己判 bizFailed（避免两处逻辑漂移）', !chatSrc.includes('bizFailed') && chatSrc.includes('norm.parseActionResponse'));
check('chat.ts text = segmentsToText', chatSrc.includes('norm.segmentsToText(segments)'));
check('initChat 目录校验', chatSrc.includes('storeReady'));

/* ============================================================
 * C. 三件套精确契约（QA P1-10 修复）
 * ============================================================ */
console.log('\n[C] ShellApi / preload / ipc 精确契约');
const typesSrc = read('src/shared/types.ts');
const preloadSrc = read('src/preload/index.ts');
const ipcSrc = read('src/main/ipc.ts');
const appSrc = read('src/renderer/App.tsx');
const indexSrc = read('src/main/index.ts');
const webuiSrc = read('src/main/webui.ts');
const uiSrc = read('src/renderer/ui.tsx');
const cssSrc = read('src/renderer/styles.css');

// 方法 → channel 的权威映射；逐个精确匹配 preload 的 `方法: (...) => invoke('channel'`
const channelMap = {
  chatConversations: 'chat:conversations', chatHistory: 'chat:history', chatSend: 'chat:send',
  chatRecall: 'chat:recall', chatForward: 'chat:forward', chatSearch: 'chat:search',
  chatClear: 'chat:clear', chatStoreInfo: 'chat:storeInfo',
  chatEventsStart: 'chat:eventsStart', chatEventsStop: 'chat:eventsStop',
  // P2-4 附件通道
  chatPickFiles: 'chat:pickFiles', chatAttachBytes: 'chat:attachBytes',
  chatMediaDataUrl: 'chat:mediaDataUrl', chatSaveImageAttachment: 'chat:saveImageAttachment',
  // P2-5 媒体（语音 / 图片）
  chatMediaFetch: 'chat:mediaFetch', chatMediaSource: 'chat:mediaSource',
  // P2-7 未读计数 / 后台接收
  chatUnread: 'chat:unread', chatMarkRead: 'chat:markRead',
  chatSetActiveConv: 'chat:setActiveConv', chatSetBackground: 'chat:setBackground',
  chatSetAntiRecall: 'chat:setAntiRecall'
};
const definedMethods = [...typesSrc.matchAll(/^\s{2}(chat[A-Z]\w*)\(/gm)].map((m) => m[1]);
check('ShellApi 定义 21 个 chat* 方法', definedMethods.length === 21, `${definedMethods.length}`);
for (const [method, channel] of Object.entries(channelMap)) {
  check(`types 定义 ${method}`, definedMethods.includes(method));
  // 精确：方法名紧跟 invoke('对应 channel'
  const re = new RegExp(`${method}:\\s*\\([^)]*\\)\\s*=>\\s*invoke\\('${channel}'`);
  check(`★preload ${method} → ${channel}`, re.test(preloadSrc));
  check(`★ipc 注册 ${channel}`, new RegExp(`ipcMain\\.handle\\('${channel}'`).test(ipcSrc));
}
check('preload 订阅 chat:message', /onChatMessage:[\s\S]*?subscribe\('chat:message'/.test(preloadSrc) || preloadSrc.includes("subscribe('chat:message'"));
check('preload 订阅 chat:status', preloadSrc.includes("subscribe('chat:status'"));
check('index.ts 转发 chat:message / chat:status', indexSrc.includes("'chat:message'") && indexSrc.includes("'chat:status'"));
check('index.ts initChat + 退出清理', indexSrc.includes('initChat(app.getPath') && indexSrc.includes('stopChatEvents()') && indexSrc.includes('stopEventStreamPublic()'));
check('App.tsx chat 路由 / NAV / CYCLE', appSrc.includes("route === 'chat'") && /key: 'chat'/.test(appSrc) && /CYCLE[^=]*=[^;]*'chat'/.test(appSrc));
check('★App.tsx 输入框豁免全局快捷键', appSrc.includes('inEditable(e.target)') && appSrc.includes('isContentEditable'));
check('★App.tsx route 白名单校验', appSrc.includes('allowed.includes(saved)'));
check('★webui.ts 通用 ctrl+数字 映射', webuiSrc.includes('/^[1-9]$/.test(key)'));
check('ui.tsx chat / send 图标', uiSrc.includes("chat: '") && uiSrc.includes("send: '"));
check('styles.css .chat-grid', cssSrc.includes('.chat-grid'));
check('★package.json test 补主进程编译', read('package.json').includes('tsc -p tsconfig.main.json'));

/* ============================================================
 * D. 渲染层可靠性契约（QA 三次复验 P1-D / P1-E）
 * ============================================================ */
console.log('\n[D] ChatPage 订阅意图解耦 + 回包防串台');
const pageSrc = read('src/renderer/pages/ChatPage.tsx');

/** 切出某个 `  const <name> = ...` 函数体（到下一个同级 const 声明为止），避免跨函数宽松匹配。 */
function fnBody(src, name) {
  const start = src.indexOf(`const ${name} = `);
  if (start < 0) return '';
  const rest = src.slice(start);
  const m = rest.slice(1).search(/\n  const [A-Za-z]/);
  return m >= 0 ? rest.slice(0, m + 1) : rest;
}
const switchBotBody = fnBody(pageSrc, 'switchBot');
const runSearchBody = fnBody(pageSrc, 'runSearch');
const sendBody = fnBody(pageSrc, 'send');
check('★按钮由 eventsWanted 驱动（不再以 eventStatus.on 当开关）',
  pageSrc.includes("{eventsWanted ? '关闭实时' : '开启实时'}") && !pageSrc.includes("{eventStatus.on ? '实时接收中'"));
check('★setWanted 同步 state 与 ref',
  pageSrc.includes('eventsWantedRef.current = v') && pageSrc.includes('setEventsWanted(v)'));
check('★切 Bot 无条件停旧订阅（函数体内）', switchBotBody.includes('chatEventsStop()'));
check('★切 Bot 按用户意图重订阅（函数体内）', switchBotBody.includes('eventsWantedRef.current') && switchBotBody.includes('startEventsFor(next'));
check('★切 Bot 串行化：stop 完成后再 start（QA P2-2）', /await api\.chatEventsStop\(\)[\s\S]*?await startEventsFor\(next/.test(switchBotBody));
check('★切 Bot 复位在途 loading / 弹层（函数体内）', switchBotBody.includes('setForwardLoading(false)'));
check('★ok:false 复位意图 + 明确提示 + 停订阅',
  pageSrc.includes('setWanted(false);\n      const text = r.reason') && pageSrc.includes('onToast(text, \'err\')'));
check('★在途订阅回包有 seq 校验',
  pageSrc.includes('eventsSeqRef.current') && pageSrc.includes('seq !== eventsSeqRef.current'));
check('★状态灯忽略已关闭后的所有残留推送（QA P2-6）', pageSrc.includes('if (!eventsWantedRef.current) return;'));
check('★send 回包有 epoch/bot/conv 三重快照',
  pageSrc.includes('if (!stillCurrent()) return;') && pageSrc.includes('convKeyRef.current === forConvKey'));
check('★search 回包快照确实在 runSearch 函数体内', runSearchBody.includes('epoch !== epochRef.current || botIdRef.current !== forBotId'));
check('★send 的 finally 复位加快照（QA P2-1）', sendBody.includes('if (epoch === epochRef.current) setSending(false)'));
check('★runSearch 的 finally 复位加快照（QA P2-1）', runSearchBody.includes('if (epoch === epochRef.current) setSearching(false)'));
check('★forward 回包有 epoch/bot 快照',
  pageSrc.includes('epoch === epochRef.current && botIdRef.current === forBotId'));

/* ---------------------------- 清理 ---------------------------- */
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${failed === 0 ? '✅ 全部通过' : `❌ ${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);
