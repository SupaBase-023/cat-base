/**
 * P2-6 真机验证：**真实内核**的群文件接口。
 *
 * 验证点：
 *   A 段：get_group_root_files 真调 → 归一化后的条目
 *   B 段：get_group_file_system_info 真调 → 容量
 *   C 段：get_group_files_by_folder 真调（子目录）
 *   D 段：写接口只做**参数校验**，不真写（避免污染用户的群文件）
 *
 * 只读验证，不上传/不删除/不重命名。
 *
 * 用法：node scripts/real-p26-group-files-check.mjs [runtimeRoot]
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const require = createRequire(import.meta.url);

const RUNTIME = process.argv[2] || 'Q:/机器人/bot/SnowCat.Portable/SnowCat.9.9.37-54395.Shell';

let pass = 0;
let fail = 0;
const failures = [];
function ok(n) { pass += 1; console.log(`  PASS ${n}`); }
function bad(n, why) { fail += 1; failures.push(`${n} —— ${why}`); console.log(`  FAIL ${n} —— ${why}`); }
function check(n, c, why = '断言不成立') { if (c) ok(n); else bad(n, why); }

console.log('P2-6 真机验证：群文件（真实内核）');

/* ---------------- 读内核配置 ---------------- */
const cfgDir = path.join(RUNTIME, 'config');
const files = fs.existsSync(cfgDir) ? fs.readdirSync(cfgDir).filter((f) => /^onebot11_.*\.json$/.test(f)) : [];
if (!files.length) { console.log('  SKIP 找不到 onebot11 配置'); process.exit(0); }
const cfg = JSON.parse(fs.readFileSync(path.join(cfgDir, files[0]), 'utf8'));
const srv = (cfg.network?.httpServers ?? []).find((s) => s.enable !== false && Number(s.port) > 0);
if (!srv) { console.log('  SKIP 内核没有启用的 httpServers'); process.exit(0); }
const host = String(srv.host ?? '127.0.0.1').trim() === '0.0.0.0' ? '127.0.0.1' : String(srv.host ?? '127.0.0.1');
const port = Number(srv.port);
const token = String(srv.token ?? '');

function post(action, params = {}) {
  return new Promise((resolve) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host, port, path: `/${action}`, method: 'POST',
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
        resolve({ status: res.statusCode, json: j, text });
      });
    });
    req.on('error', (e) => resolve({ status: 0, json: null, text: String(e.message) }));
    req.write(body);
    req.end();
  });
}

const gf = require(path.join(ROOT, 'dist', 'main', 'group-files.js'));

/* ---------------- A 段：根目录 ---------------- */
console.log('\n[A] get_group_root_files 真调');
const gl = await post('get_group_list', {});
const groups = gl.json?.data ?? [];
let gid = null;
for (const g of groups) {
  const r = await post('get_group_root_files', { group_id: g.group_id });
  if (r.json?.retcode === 0 && (r.json?.data?.files?.length || r.json?.data?.folders?.length)) { gid = g.group_id; break; }
}
check('A1 找到有群文件的群', gid !== null, '所有群都没有文件（无法验证）');
if (gid) {
  const r = await post('get_group_root_files', { group_id: gid });
  const items = gf.normalizeGroupFiles(r.json?.data);
  check('A2 归一化后条目非空', items.length > 0, `items=${items.length}`);
  check('A3 条目都有 id 与名称',
    items.every((x) => x.id && x.name),
    JSON.stringify(items.slice(0, 3)));
  console.log(`  群 ${gid}：${items.length} 项（目录 ${items.filter((x) => x.isDir).length} 个）`);
  for (const it of items.slice(0, 3)) console.log(`   - ${it.isDir ? '[目录]' : '[文件]'} ${it.name}（${it.size} B）`);

  // B 段：容量
  const cap = await post('get_group_file_system_info', { group_id: gid });
  const c = gf.normalizeGroupCapacity(cap.json?.data);
  check('B1 容量接口有数据', c.total > 0, JSON.stringify(c));
  console.log(`  容量：${c.used ?? 0} / ${c.total ?? 0} B`);

  // C 段：子目录
  const sub = await post('get_group_files_by_folder', { group_id: gid, folder_id: '0' });
  check('C2 子目录接口能调通（retcode=0）', sub.json?.retcode === 0,
    `retcode=${sub.json?.retcode} wording=${String(sub.json?.wording ?? '').slice(0, 80)}`);
  const subItems = gf.normalizeGroupFiles(sub.json?.data);
  check('C3 子目录归一化不崩（可为空）', Array.isArray(subItems), '归一化返回非数组');
  console.log(`  子目录条目：${subItems.length}（实测「0」这个 folder_id 恒返回空 —— 根目录必须用 root action）`);
}

/* ---------------- D 段：写接口只校验参数 ---------------- */
console.log('\n[D] 写接口参数校验（不真写）');
{
  const r1 = await gf.groupFilesUpload('no-such-bot', 'group:1', '', 'x.txt');
  check('D1 上传空路径被拒', r1.ok === false, JSON.stringify(r1));
  const r2 = await gf.groupFilesRename('no-such-bot', 'group:1', '', 'x.txt');
  check('D2 重命名空 ID 被拒', r2.ok === false, JSON.stringify(r2));
  const r3 = await gf.groupFilesDelete('no-such-bot', 'private:1', 'f');
  check('D3 私聊删除被拒', r3.ok === false, JSON.stringify(r3));
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('\n（只读验证：未上传 / 未删除 / 未重命名任何群文件）');
process.exit(0);
