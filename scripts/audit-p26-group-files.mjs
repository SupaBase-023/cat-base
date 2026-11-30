/**
 * P2-6 审计：群文件。
 *
 *   A 段：归一化（内核返回结构差异大，必须能兼容多种形态）
 *   B 段：文件名净化与群号解析
 *   C 段：契约一致性（types ↔ preload ↔ ipc ↔ 渲染层）
 *   D 段：输入校验（私聊 / 空参数 / 目录不能下载）
 *
 * 运行：node scripts/audit-p26-group-files.mjs
 */
import fs from 'node:fs';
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

console.log('P2-6 审计：群文件');

const gf = require(path.join(ROOT, 'dist', 'main', 'group-files.js'));

/* ------------------------------ A 段：归一化 ------------------------------ */
console.log('\n[A] 内核返回结构归一化');
{
  // NapCat 的真实形态：files 与 folders 是两个并列数组
  const r1 = gf.normalizeGroupFiles({
    files: [{ file_id: 'a', file_name: 'x.txt', size: 10 }],
    folders: []
  });
  check('A1 files 数组能解析出条目',
    r1.length === 1 && r1[0].id === 'a' && r1[0].name === 'x.txt' && r1[0].size === 10
    && r1[0].isDir === false,
    JSON.stringify(r1));

  const r2 = gf.normalizeGroupFiles({
    files: [],
    folders: [{ folder_id: 'd', folder_name: '资料' }]
  });
  check('A2 folders 数组能解析且标记为目录',
    r2.length === 1 && r2[0].id === 'd' && r2[0].isDir === true,
    JSON.stringify(r2));

  const r3 = gf.normalizeGroupFiles([
    { file_id: 'f1', file_name: 'a', type: 'file' },
    { id: 'd1', name: 'b', is_dir: true }
  ]);
  const r3summary = JSON.stringify(r3.map((x) => ({ id: x.id, isDir: x.isDir })));
  check('A3 混合数组能解析且目录排在前面',
    r3.length === 2 && r3[0].isDir === true && r3[1].isDir === false,
    r3summary);

  const r4 = gf.normalizeGroupFiles({ items: [{ file_id: 'i', file_name: 'n' }] });
  check('A4 items 形态能解析', r4.length === 1 && r4[0].id === 'i', JSON.stringify(r4));

  const r5 = gf.normalizeGroupFiles({ data: { files: [{ file_id: 'x', file_name: 'y' }] } });
  check('A5 多包一层 data 也能解析', r5.length === 1 && r5[0].id === 'x', JSON.stringify(r5));

  const r6 = gf.normalizeGroupFiles({ files: [{ file_name: '没有ID' }] });
  check('A6 缺 id 的条目被丢弃', r6.length === 0, JSON.stringify(r6));

  const cap = gf.normalizeGroupCapacity({ used_space: 0, total_space: 10737418240 });
  check('A7 容量归一化', cap.used === 0 && cap.total === 10737418240, JSON.stringify(cap));

  check('A8 下载直链归一化（url）',
    gf.normalizeGroupFileUrl({ url: 'https://x/y' }) === 'https://x/y');
  check('A9 下载直链归一化（多包一层 data + download_url）',
    gf.normalizeGroupFileUrl({ data: { download_url: 'https://z' } }) === 'https://z');
}

/* ------------------------------ B 段：文件名与群号 ------------------------------ */
console.log('\n[B] 文件名净化与群号解析');
{
  check('B1 路径穿越被净化',
    gf.safeGroupFileName('../../etc/passwd') === 'passwd',
    gf.safeGroupFileName('../../etc/passwd'));
  check('B2 Windows 非法字符被净化',
    !/[\\/:*?"<>|]/.test(gf.safeGroupFileName('a/b\\c:d?.txt')),
    gf.safeGroupFileName('a/b\\c:d?.txt'));
  check('B3 会话键能解析出群号',
    gf.resolveGroupId('group:1128668975') === 1128668975,
    String(gf.resolveGroupId('group:1128668975')));
  check('B4 纯数字也能解析',
    gf.resolveGroupId('1128668975') === 1128668975);
  check('B5 私聊解析为 null', gf.resolveGroupId('private:123') === null);
  check('B6 非法输入解析为 null', gf.resolveGroupId('bogus') === null);
}

/* ------------------------------ C 段：契约一致性 ------------------------------ */
console.log('\n[C] 契约一致性');
{
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const chatPageSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'ChatPage.tsx'), 'utf8');
  const stylesSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'styles.css'), 'utf8');

  const methods = ['groupFilesList', 'groupFilesUpload', 'groupFilesDownload',
    'groupFilesCreateFolder', 'groupFilesRename', 'groupFilesDelete'];
  for (const m of methods) {
    check(`C1 ShellApi 含 ${m}`, typesSrc.includes(`${m}(`), 'types 缺');
    check(`C2 preload 暴露 ${m}`, preloadSrc.includes(`${m}:`), 'preload 缺');
  }
  for (const ch of ['groupfiles:list', 'groupfiles:upload', 'groupfiles:download',
    'groupfiles:createFolder', 'groupfiles:rename', 'groupfiles:delete']) {
    check(`C3 ipc 注册 ${ch}`, ipcSrc.includes(`'${ch}'`), `ipc 缺 ${ch}`);
  }
  check('C4 聊天页有群文件入口', chatPageSrc.includes('群文件'), 'ChatPage 缺入口');
  check('C5 聊天页调用了群文件接口',
    chatPageSrc.includes('groupFilesList') && chatPageSrc.includes('groupFilesUpload'),
    'ChatPage 未调用接口');
  check('C6 删除有二次确认', chatPageSrc.includes('确认删除'), 'ChatPage 缺二次确认');
  check('C7 有对应样式', stylesSrc.includes('chat-gf-'), 'styles.css 缺 chat-gf-*');
  check('C8 类型里有 GroupFileItem', typesSrc.includes('interface GroupFileItem'), 'types 缺');
}

/* ------------------------------ D 段：输入校验 ------------------------------ */
console.log('\n[D] 输入校验（不碰内核）');
{
  // 用一个不存在的 Bot，校验逻辑在调用内核之前就会返回
  const r1 = await gf.groupFilesList('no-such-bot', 'private:123');
  check('D1 私聊被拒（中文原因）',
    r1.ok === false && /私聊/.test(r1.reason ?? '') && r1.items.length === 0,
    JSON.stringify(r1));
  const r2 = await gf.groupFilesUpload('no-such-bot', 'group:1', '', 'x.txt');
  check('D2 空路径被拒',
    r2.ok === false && /没有选择/.test(r2.reason ?? ''),
    JSON.stringify(r2));
  const r3 = await gf.groupFilesRename('no-such-bot', 'group:1', '', 'new.txt');
  check('D3 空 fileId 被拒',
    r3.ok === false && /ID/.test(r3.reason ?? ''),
    JSON.stringify(r3));
  const r4 = await gf.groupFilesDelete('no-such-bot', 'private:1', 'f');
  check('D4 私聊删除被拒',
    r4.ok === false && /私聊/.test(r4.reason ?? ''),
    JSON.stringify(r4));
  const r5 = await gf.groupFilesDownload('no-such-bot', 'group:1',
    { id: 'f', name: 'x', size: 1, isDir: true });
  check('D5 目录不能下载',
    r5.ok === false && /目录/.test(r5.reason ?? ''),
    JSON.stringify(r5));
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
