/** 打印真内核 get_group_msg_history 的原始回包结构（只取骨架，避免刷屏）。 */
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

const h = await post(a.port, a.token, 'get_group_msg_history', { group_id: gid, count: 3 });
const d = h.j?.data;
console.log('=== 顶层 data 的类型 ===');
console.log('typeof data =', Array.isArray(d) ? 'array' : typeof d);
if (d && !Array.isArray(d)) console.log('data 的键 =', Object.keys(d).join(', '));
console.log('\n=== 第一条消息的键 ===');
const arr = Array.isArray(d) ? d : (d?.messages ?? d?.message ?? []);
if (arr.length) {
  console.log(Object.keys(arr[0]).join(', '));
  console.log('\n=== 第一条消息（截断） ===');
  const s = JSON.stringify(arr[0]);
  console.log(s.slice(0, 700));
  console.log('\n=== 嵌套结构探测 ===');
  console.log('message 字段类型 =', typeof arr[0].message, Array.isArray(arr[0].message) ? '(array)' : '');
  if (arr[0].sender) console.log('sender 键 =', Object.keys(arr[0].sender).join(', '));
} else {
  console.log('没解析到消息数组；原始回包前 500 字：');
  console.log(h.text.slice(0, 500));
}
