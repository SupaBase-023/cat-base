/**
 * 组件管理流水线的无头自测（不需要 Electron 窗口）：
 *   node scripts/test-component.mjs
 *
 * 覆盖：ZIP 解包（store + deflate）、套目录下钻、覆盖备份、安装记录、
 *      状态检测、卸载（只删自己装过的文件）、缺入口时的失败提示、QQ 探测。
 * 全程只在临时目录里操作，不碰真实运行时。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-test-'));
const userDir = path.join(tmp, 'userdata');
const runtime = path.join(tmp, 'runtime');
fs.mkdirSync(userDir, { recursive: true });
fs.mkdirSync(runtime, { recursive: true });

/* --------------------------- 用桩替换 electron --------------------------- */
const electronStub = {
  app: {
    getPath: () => userDir,
    getName: () => 'NapCat Base',
    getVersion: () => '3.1.0',
    isPackaged: false,
    on: () => undefined,
    whenReady: () => Promise.resolve()
  }
};
const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

/* ------------------------------- 极简 zip 写 ------------------------------- */
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? 8;
    const raw = Buffer.from(entry.data);
    const data = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(0, 38);
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, name);

    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

/* --------------------------------- 断言 --------------------------------- */
let failed = 0;
function check(label, cond, extra) {
  if (cond) {
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));

async function main() {
  cm.initComponents(userDir);

  // 预置一个「旧版本」，验证覆盖前会备份
  fs.writeFileSync(path.join(runtime, 'napcat.mjs'), 'OLD-VERSION');
  fs.mkdirSync(path.join(runtime, 'config'), { recursive: true });
  fs.writeFileSync(path.join(runtime, 'config', 'webui.json'), '{"port":6099}');

  const zipPath = path.join(tmp, 'NapCat.Shell.zip');
  fs.writeFileSync(zipPath, makeZip([
    { name: 'NapCat.Shell/', data: '' },
    { name: 'NapCat.Shell/napcat.mjs', data: "console.log('napcat 4.2.1');", method: 8 },
    { name: 'NapCat.Shell/package.json', data: JSON.stringify({ name: 'napcat', version: '4.2.1' }), method: 0 },
    { name: 'NapCat.Shell/static/index.html', data: '<!doctype html><title>webui</title>', method: 8 }
  ]));

  console.log('\n[1] 安装（zip → 套目录下钻 → 备份 → 写入）');
  const seen = [];
  const r1 = await cm.installComponent(
    { componentId: 'napcat', source: { kind: 'archive', path: zipPath }, runtimeRoot: runtime },
    (pct, msg) => { seen.push(`${Math.round(pct)}% ${msg}`); }
  );
  check('安装返回成功', r1.ok, r1.reason);
  check('入口 napcat.mjs 已写入', fs.existsSync(path.join(runtime, 'napcat.mjs')));
  check('入口内容被替换', fs.readFileSync(path.join(runtime, 'napcat.mjs'), 'utf8').includes('4.2.1'));
  check('静态资源落地', fs.existsSync(path.join(runtime, 'static', 'index.html')));
  check('原有 config 未被删除', fs.existsSync(path.join(runtime, 'config', 'webui.json')));
  check('旧 napcat.mjs 已备份', Boolean(r1.backupDir) && fs.existsSync(path.join(r1.backupDir, 'napcat.mjs')));
  check('备份内容正确', r1.backupDir ? fs.readFileSync(path.join(r1.backupDir, 'napcat.mjs'), 'utf8') === 'OLD-VERSION' : false);
  check('进度有单调推进', seen.length >= 3 && seen[seen.length - 1].startsWith('9'));

  console.log('\n[2] 状态检测');
  const st = cm.componentStatuses(runtime);
  const napcat = st.find((c) => c.id === 'napcat');
  check('NapCat 判定为已安装', Boolean(napcat?.installed));
  check('版本读到 4.2.1', napcat?.version === '4.2.1', napcat?.version);
  check('标记为可卸载', Boolean(napcat?.removable));
  const qq = st.find((c) => c.id === 'qq');
  console.log(`        QQ：${qq?.installed ? `已安装 ${qq.version}` : '未检测到'}（${qq?.path || '—'}）`);

  console.log('\n[3] 缺入口的包应被拒绝');
  const badZip = path.join(tmp, 'bad.zip');
  fs.writeFileSync(badZip, makeZip([{ name: 'random/readme.txt', data: 'nothing here' }]));
  const r2 = await cm.installComponent(
    { componentId: 'napcat', source: { kind: 'archive', path: badZip }, runtimeRoot: runtime },
    () => undefined
  );
  check('缺入口时失败', r2.ok === false);
  check('失败原因说明缺什么', Boolean(r2.reason && r2.reason.includes('napcat.mjs')), r2.reason);
  check('失败时未破坏现有运行时', fs.readFileSync(path.join(runtime, 'napcat.mjs'), 'utf8').includes('4.2.1'));

  console.log('\n[4] 无安装记录的组件拒绝卸载');
  fs.writeFileSync(path.join(runtime, 'snowcat-boot.js'), '// hand deployed');
  const r3 = await cm.uninstallComponent('snowcat', runtime);
  check('拒绝卸载手动部署的组件', r3.ok === false);
  check('手写文件仍在', fs.existsSync(path.join(runtime, 'snowcat-boot.js')));

  console.log('\n[5] 回滚（还原安装前被覆盖的文件）');
  const r4 = await cm.restoreComponent('napcat', runtime);
  check('回滚成功', r4.ok, r4.reason);
  check('安装前的内容被还原', fs.readFileSync(path.join(runtime, 'napcat.mjs'), 'utf8') === 'OLD-VERSION');
  check('安装新增的文件被移除', !fs.existsSync(path.join(runtime, 'static', 'index.html')));
  check('安装记录已清除', Object.keys(cm.installedRecords()).includes('napcat') === false);
  check('回滚提示了备份位置', Boolean(r4.backupDir));

  console.log('\n[6] 卸载（移到备份，不物理删除）');
  const r5 = await cm.installComponent(
    { componentId: 'napcat', source: { kind: 'archive', path: zipPath }, runtimeRoot: runtime },
    () => undefined
  );
  check('重新安装成功', r5.ok, r5.reason);
  const r6 = await cm.uninstallComponent('napcat', runtime);
  check('卸载成功', r6.ok, r6.reason);
  check('napcat.mjs 已移出运行时', !fs.existsSync(path.join(runtime, 'napcat.mjs')));
  check('文件保留在备份目录', Boolean(r6.backupDir) && fs.existsSync(path.join(r6.backupDir, 'napcat.mjs')));
  const after = cm.componentStatuses(runtime).find((c) => c.id === 'napcat');
  check('状态回到未安装', after?.installed === false);

  console.log('\n[7] 记录持久化');
  const storeFile = path.join(userDir, 'components.json');
  check('components.json 已写出', fs.existsSync(storeFile));
  const saved = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  check('JSON 结构正确', saved && saved.version === 1 && typeof saved.items === 'object');

  console.log(`\n临时目录：${tmp}`);
  console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('测试崩溃：', err);
  process.exitCode = 1;
});
