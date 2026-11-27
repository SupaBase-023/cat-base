/**
 * 配置层实测（无 GUI）：设置读写 / 窗口 bounds 兜底 / Instance 与 Profile CRUD /
 * 旧实例迁移 / 端口与静态资源派生 / 自动发现三路。
 *
 *   node scripts/audit-config-discovery.mjs
 *
 * 用 electron stub 注入 app.getPath，全部落在临时目录。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-cfg-'));
const userDir = path.join(tmp, 'userdata');
fs.mkdirSync(userDir, { recursive: true });

const electronStub = {
  app: {
    getPath: () => userDir,
    getAppPath: () => project,
    getVersion: () => '1.0.0',
    getName: () => 'NapCat Base',
    isPackaged: false,
    on: () => undefined,
    whenReady: () => Promise.resolve()
  }
};
const origLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const config = require(path.join(project, 'dist', 'main', 'config.js'));
const ports = require(path.join(project, 'dist', 'main', 'port-resolver.js'));
const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const discovery = require(path.join(project, 'dist', 'main', 'discovery.js'));

let failed = 0;
const check = (label, cond, extra) => {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

console.log('\n[1] 首次启动：内置 preset + 落盘');
config.initConfig();
let bundle = config.getBundle();
check('config.json 已写出', fs.existsSync(path.join(userDir, 'config.json')));
check('首次启动带内置 preset 实例', bundle.instances.length === 1 && bundle.profiles.length === 1);
check('activeInstanceId 指向 preset', bundle.activeInstanceId === bundle.instances[0].id);

console.log('\n[2] 设置读写与窗口 bounds 兜底');
const s1 = config.saveSettings({ windowBounds: { console: { x: 10, y: 20, width: 1000, height: 700 } } });
check('窗口 bounds 写回成功', s1.settings.windowBounds.console.width === 1000);
const s2 = config.saveSettings({ windowBounds: { console: { x: 0, y: 0, width: 100, height: 100 } } });
check('过小 bounds 被拒绝并保留原值', s2.settings.windowBounds.console.width === 1000,
  JSON.stringify(s2.settings.windowBounds.console));
const s3 = config.saveSettings({ closeAction: 'exit', theme: 'cappuccino', credentialKey: 'token' });
check('closeAction / theme 生效', s3.settings.closeAction === 'exit' && s3.settings.theme === 'cappuccino');
check('credentialKey="token" 被清空（防误配）', s3.settings.credentialKey === '');
const raw = JSON.parse(fs.readFileSync(path.join(userDir, 'config.json'), 'utf8'));
check('设置已持久化到磁盘', raw.settings.closeAction === 'exit' && raw.settings.windowBounds.console.width === 1000);

console.log('\n[3] Instance CRUD 与 launchType 形态字段清理');
const added = config.addInstance({ name: '测试实例', launchType: 'onekey', shellDir: 'Q:\\x', qqPath: 'Q:\\x\\QQ.exe', nodePath: 'n', entryFile: 'e' });
const inst = added.instances.find((i) => i.name === '测试实例');
check('新增实例成功且被设为 active', Boolean(inst) && added.activeInstanceId === inst.id);
check('onekey 形态下清掉 nodePath/entryFile', inst.nodePath === undefined && inst.entryFile === undefined);
const updated = config.updateInstance(inst.id, { uin: 'abc123', webuiPort: 70000 });
const inst2 = updated.instances.find((i) => i.id === inst.id);
check('非法 uin 被丢弃', inst2.uin === undefined, String(inst2.uin));
check('越界端口被丢弃', inst2.webuiPort === undefined, String(inst2.webuiPort));
const updated2 = config.updateInstance(inst.id, { uin: '10086', webuiPort: 6200 });
check('合法 uin/端口被接受',
  updated2.instances.find((i) => i.id === inst.id).uin === '10086');

console.log('\n[4] Profile CRUD');
const p1 = config.addProfile({ name: '工作组', description: 'd' });
check('新增 Profile 并自动激活', p1.profiles.some((p) => p.name === '工作组') && p1.activeProfileId !== 'snowcat');
const key = p1.profiles.find((p) => p.name === '工作组').key;
const p2 = config.duplicateProfile(key);
check('复制 Profile', p2.profiles.filter((p) => p.name.startsWith('工作组')).length === 2);
const p3 = config.updateProfile(key, { name: '工作组2' });
check('重命名 Profile', p3.profiles.some((p) => p.name === '工作组2'));
const p4 = config.removeProfile(key);
check('删除 Profile 且 auto 切回可用 profile', !p4.profiles.some((p) => p.key === key) && Boolean(p4.activeProfileId));
const p5 = config.removeInstance(inst.id);
check('删除实例同时从 profile 里摘掉', !p5.instances.some((i) => i.id === inst.id));

console.log('\n[5] 端口 / 深链 / 静态资源派生');
const root = path.join(tmp, 'runtime');
fs.mkdirSync(path.join(root, 'config'), { recursive: true });
fs.mkdirSync(path.join(root, 'static', 'assets'), { recursive: true });
fs.writeFileSync(path.join(root, 'static', 'index.html'), '<div id="root"></div>');
fs.writeFileSync(path.join(root, 'config', 'webui.json'), JSON.stringify({ port: 6210, token: 'tok123' }));
const fakeInst = { id: 'i1', name: 'i1', launchType: 'onekey', shellDir: root, createdAt: 0 };
check('webuiOrigin 动态拼装', ports.webuiOrigin({ ...fakeInst, webuiPort: 6210 }) === 'http://127.0.0.1:6210');
check('deepLink 带 hash 路由', ports.deepLink({ ...fakeInst, webuiPort: 6210 }, '/logs') === 'http://127.0.0.1:6210/webui/#/logs');
check('token 从 runtimeRoot/config/webui.json 读', config.readWebuiToken(fakeInst).token === 'tok123');
check('readConfiguredPort 读到 6210', config.readConfiguredPort(fakeInst) === 6210);
check('staticAssetsOk 判定为真（index.html + assets 都在）', ports.staticAssetsOk(fakeInst) === true);
fs.rmSync(path.join(root, 'static', 'assets'), { recursive: true, force: true });
check('assets 缺失时 staticAssetsOk 为假', ports.staticAssetsOk(fakeInst) === false);

console.log('\n[6] 旧实例 → Bot 档案迁移（保留原 Shell 目录作为运行时，配置写到内核读取位置）');
const uin = '30001234';
fs.writeFileSync(path.join(root, 'config', `onebot11_${uin}.json`), JSON.stringify({ network: { websocketClients: [{ name: 'user-own', url: 'ws://127.0.0.1:7000/ws', token: 'KEEPME' }] } }));
const userDir2 = path.join(tmp, 'userdata2');
fs.mkdirSync(userDir2, { recursive: true });
electronStub.app.getPath = () => userDir2;
bots.initBots(userDir2);
bots.migrateFromInstances([{ id: 'old1', name: '旧实例', shellDir: root, uin, webuiPort: 6210 }]);
const migrated = bots.listBots();
check('迁移出 1 条 Bot 档案', migrated.length === 1, JSON.stringify(migrated.map((b) => b.name)));
check('迁移后 runtimeRoot = 原 Shell 目录', migrated[0]?.runtimeRoot === root);
const webuiAfter = JSON.parse(fs.readFileSync(path.join(root, 'config', 'webui.json'), 'utf8'));
check('迁移写入的端口生效到内核配置', webuiAfter.port === 6210, String(webuiAfter.port));
const onebotAfter = JSON.parse(fs.readFileSync(path.join(root, 'config', `onebot11_${uin}.json`), 'utf8'));
check('迁移不破坏用户已有接入点', onebotAfter.network.websocketClients.some((c) => c.name === 'user-own' && c.token === 'KEEPME'),
  JSON.stringify(onebotAfter.network.websocketClients.map((c) => c.name)));
check('迁移新生成的文件名与 uin 对应', fs.existsSync(path.join(root, 'config', `onebot11_${uin}.json`)));

console.log('\n[7] 自动发现三路（路径 / 配置 / 进程）');
const scanRoot = path.join(tmp, 'scan');
fs.mkdirSync(path.join(scanRoot, 'MyBot'), { recursive: true });
fs.writeFileSync(path.join(scanRoot, 'MyBot', 'napcat.mjs'), '// napcat');
fs.writeFileSync(path.join(scanRoot, 'MyBot', 'QQ.exe'), 'MZ');
fs.mkdirSync(path.join(scanRoot, 'MyBot', 'config'), { recursive: true });
fs.writeFileSync(path.join(scanRoot, 'MyBot', 'config', 'webui.json'), JSON.stringify({ port: 6300 }));
config.saveSettings({ searchRoots: [scanRoot] });
const state = await discovery.startDiscovery();
const cands = discovery.getCandidates();
console.log(`        discovery state=${state}，候选 ${cands.length} 个：${cands.map((c) => `${c.name}@${c.launchType}[${c.sources.join('+')}]`).join(' | ')}`);
check('发现状态为 found', state === 'found', state);
check('候选包含 scan/MyBot', cands.some((c) => c.name === 'MyBot'));
check('候选带 auto:path 来源', cands.some((c) => c.sources.includes('auto:path')));
check('端口从 config 读到 6300', cands.some((c) => c.webuiPort === 6300));

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
process.exit(failed === 0 ? 0 : 1);
