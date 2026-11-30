/** 探针：验证「用一条已存在的消息 id 当锚点」能不能往回翻页。 */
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
const gl = await post(a.port, a.token, 'get_group_list');
const gid = gl.j.data[0].group_id;

const h1 = await post(a.port, a.token, 'get_group_msg_history', { group_id: gid, count: 20 });
const msgs = h1.j?.data?.messages ?? [];
console.log(`最新一页 ${msgs.length} 条，message_id 范围 ${msgs[0]?.message_id} .. ${msgs[msgs.length - 1]?.message_id}`);

const anchor = msgs[0]?.message_id;
if (anchor) {
  for (const [label, params] of [
    ['锚点=最新那条', { group_id: gid, count: 20, message_seq: anchor }],
    ['锚点=中间那条', { group_id: gid, count: 20, message_seq: msgs[Math.floor(msgs.length / 2)].message_id }],
    ['锚点=最旧那条', { group_id: gid, count: 20, message_seq: msgs[msgs.length - 1].message_id }],
    ['锚点+倒序', { group_id: gid, count: 20, message_seq: anchor, reverse_order: true }]
  ]) {
    const h = await post(a.port, a.token, 'get_group_msg_history', params);
    const d = h.j?.data;
    const arr = Array.isArray(d) ? d : (d?.messages ?? []);
    const ids = arr.map((m) => m.message_id);
    console.log(`${label.padEnd(16)} -> retcode=${h.j?.retcode} n=${arr.length}${h.j?.wording ? ' | ' + h.j.wording : ''} | 首=${ids[0]} 尾=${ids[ids.length - 1]}`);
  }
  console.log('\n（若「锚点=中间那条」返回的 id 区间与最新一页不同，说明锚点翻页确实生效）');
}
