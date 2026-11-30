/** 探针：私聊历史 get_friend_msg_history 到底要什么参数。 */
import fs from 'node:fs';
import http from 'node:http';

const RUNTIME = 'Q:/机器人/bot/SnowCat.Portable/SnowCat.9.9.37-54395.Shell';
const UIN = '2129440169';

function post(port, token, action, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host: '127.0.0.1', port, path: `/${action}`, method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, j, text });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.end(body);
  });
}

const cfg = JSON.parse(fs.readFileSync(`${RUNTIME}/config/onebot11_${UIN}.json`, 'utf8'));
const a = cfg.network.httpServers.find((s) => s.enable && s.port);
const fl = await post(a.port, a.token, 'get_friend_list');
const friends = fl.j?.data ?? [];
console.log('好友数 =', friends.length);
const f = friends[0];
const uid = f.user_id ?? f.uin ?? f.uin_ ?? 0;
console.log('第一个好友 =', JSON.stringify(f).slice(0, 160), ' → user_id =', uid);

const VARIANTS = [
  ['user_id+count', { user_id: uid, count: 20 }],
  ['+message_seq:0', { user_id: uid, count: 20, message_seq: 0 }],
  ['+message_id:0', { user_id: uid, count: 20, message_id: 0 }],
  ['+message_id:1', { user_id: uid, count: 20, message_id: 1 }],
  ['+message_seq:1', { user_id: uid, count: 20, message_seq: 1 }]
];

for (const [label, params] of VARIANTS) {
  const h = await post(a.port, a.token, 'get_friend_msg_history', params);
  const d = h.j?.data;
  let n = '?';
  if (Array.isArray(d)) n = d.length;
  else if (d && Array.isArray(d.messages)) n = d.messages.length;
  console.log(`${label.padEnd(18)} -> HTTP ${h.status} retcode=${h.j?.retcode} n=${n}${h.j?.wording ? ' | wording=' + h.j.wording : ''}`);
}

/* 对照：群历史在同样参数下如何 */
const gl = await post(a.port, a.token, 'get_group_list');
const gid = gl.j.data[0].group_id;
for (const [label, params] of [
  ['group 裸', { group_id: gid, count: 20 }],
  ['group +message_seq:0', { group_id: gid, count: 20, message_seq: 0 }],
  ['group +message_id:0', { group_id: gid, count: 20, message_id: 0 }]
]) {
  const h = await post(a.port, a.token, 'get_group_msg_history', params);
  const d = h.j?.data;
  let n = '?';
  if (Array.isArray(d)) n = d.length;
  else if (d && Array.isArray(d.messages)) n = d.messages.length;
  console.log(`${label.padEnd(24)} -> HTTP ${h.status} retcode=${h.j?.retcode} n=${n}${h.j?.wording ? ' | wording=' + h.j.wording : ''}`);
}
