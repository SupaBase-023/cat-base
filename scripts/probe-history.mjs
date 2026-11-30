/**
 * 探针：真内核的 get_group_msg_history 到底能不能取到历史。
 * 用不同参数组合各群试一遍，看是「群里真没消息」还是「参数不对」。
 */
import fs from 'node:fs';
import http from 'node:http';

const RUNTIME = process.argv[2] || 'Q:/机器人/bot/SnowCat.Portable/SnowCat.9.9.37-54395.Shell';
const UIN = process.argv[3] || '2129440169';

function post(port, token, action, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host: '127.0.0.1', port, path: `/${action}`, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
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
const gl = await post(a.port, a.token, 'get_group_list');
const groups = gl.j?.data ?? [];

const VARIANTS = [
  { label: 'count=20', params: (gid) => ({ group_id: gid, count: 20 }) },
  { label: 'count=20,message_seq=0', params: (gid) => ({ group_id: gid, count: 20, message_seq: 0 }) },
  { label: 'count=20,message_id=0', params: (gid) => ({ group_id: gid, count: 20, message_id: 0 }) }
];

for (const gr of groups.slice(0, 6)) {
  for (const v of VARIANTS) {
    const h = await post(a.port, a.token, 'get_group_msg_history', v.params(gr.group_id));
    const d = h.j?.data;
    let n = '?';
    if (Array.isArray(d)) n = d.length;
    else if (d && Array.isArray(d.messages)) n = d.messages.length;
    else if (d && Array.isArray(d.message)) n = d.message.length;
    const name = String(gr.group_name ?? '').slice(0, 16).padEnd(18, ' ');
    const wording = h.j?.wording ? ` | wording=${h.j.wording}` : '';
    console.log(`${name} ${v.label.padEnd(26)} -> HTTP ${h.status} retcode=${h.j?.retcode} n=${n}${wording}`);
  }
}

// 私聊历史也看一眼
const fl = await post(a.port, a.token, 'get_friend_list');
const friends = fl.j?.data ?? [];
if (friends.length) {
  const f = friends[0];
  const h = await post(a.port, a.token, 'get_friend_msg_history', { user_id: f.user_id ?? f.uin, count: 20 });
  const d = h.j?.data;
  const n = Array.isArray(d) ? d.length : (d && Array.isArray(d.messages) ? d.messages.length : '?');
  console.log(`好友 ${String(f.nickname ?? f.user_id ?? '').slice(0, 12).padEnd(14)} get_friend_msg_history -> HTTP ${h.status} retcode=${h.j?.retcode} n=${n}${h.j?.wording ? ' | wording=' + h.j.wording : ''}`);
}
