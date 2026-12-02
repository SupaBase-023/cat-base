/**
 * P2-1 应用端框架**实例管理**审计。
 *
 * 口径：行为级真测，不做「看代码存在性」断言。
 *  - A 段：新建骨架（各框架生成什么 / 不生成什么）
 *  - B 段：导入 / 移除 / 重复登记
 *  - C 段：启停（真拉起一个进程、真结束它）
 *  - D 段：日志（真落盘、真读回）
 *  - E 段：持久化（重载后状态回落）
 *  - F 段：契约（IPC / preload / 类型三件套一致）
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist', 'main');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      return r.then(
        () => { pass += 1; console.log(`  PASS  ${name}`); },
        (e) => { fail += 1; failures.push(`${name}: ${e && e.message}`); console.log(`  FAIL  ${name} :: ${e && e.message}`); }
      );
    }
    pass += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    fail += 1;
    failures.push(`${name}: ${e && e.message}`);
    console.log(`  FAIL  ${name} :: ${e && e.message}`);
  }
  return undefined;
}

const inst = await import(pathToFileURL(path.join(DIST, 'app-framework-instances.js')).href);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-afw-inst-'));
const USERDATA = path.join(TMP, 'userdata');
fs.mkdirSync(USERDATA, { recursive: true });

inst.initAppFrameworkInstances(USERDATA);

console.log('\n=== A 段：新建骨架 ===');

const nb = inst.createAppFrameworkInstance({ framework: 'nonebot2', name: 'my-bot', parentDir: path.join(TMP, 'work') });
await check('A1 新建 NoneBot2 实例成功', () => {
  assert.equal(nb.ok, true, nb.reason);
  assert.ok(nb.instance.id.startsWith('afw_'));
  assert.equal(nb.instance.state, 'stopped');
});
await check('A2 NoneBot2 骨架含 bot.py', () => {
  assert.ok(fs.existsSync(path.join(nb.instance.root, 'bot.py')));
});
await check('A3 NoneBot2 骨架 .env 含 DRIVER 与 ONEBOT_WS_URLS', () => {
  const t = fs.readFileSync(path.join(nb.instance.root, '.env'), 'utf8');
  assert.ok(t.includes('DRIVER='), '缺 DRIVER');
  assert.ok(t.includes('ONEBOT_WS_URLS='), '缺 ONEBOT_WS_URLS');
});
await check('A4 NoneBot2 骨架含 pyproject.toml 且声明 nonebot 依赖', () => {
  const t = fs.readFileSync(path.join(nb.instance.root, 'pyproject.toml'), 'utf8');
  assert.ok(t.includes('nonebot2'));
  assert.ok(t.includes('nonebot-adapter-onebot'));
});
await check('A5 NoneBot2 骨架建了 src/plugins 目录', () => {
  assert.ok(fs.existsSync(path.join(nb.instance.root, 'src', 'plugins')));
});
await check('A6 pyproject 的 name 是合法包名（无中文/空格）', () => {
  const t = fs.readFileSync(path.join(nb.instance.root, 'pyproject.toml'), 'utf8');
  const m = /name\s*=\s*"([^"]+)"/.exec(t);
  assert.ok(m, '解析不到 name');
  assert.match(m[1], /^[a-z0-9_-]+$/, `name 不合法: ${m[1]}`);
});

const ab = inst.createAppFrameworkInstance({ framework: 'astrbot', name: 'ab-bot', parentDir: path.join(TMP, 'work') });
await check('A7 新建 AstrBot 实例成功', () => {
  assert.equal(ab.ok, true, ab.reason);
});
await check('A8 AstrBot 骨架含 main.py 与 data/cmd_config.json', () => {
  assert.ok(fs.existsSync(path.join(ab.instance.root, 'main.py')));
  assert.ok(fs.existsSync(path.join(ab.instance.root, 'data', 'cmd_config.json')));
});
await check('A9 AstrBot 的 cmd_config.json 是合法 JSON', () => {
  const j = JSON.parse(fs.readFileSync(path.join(ab.instance.root, 'data', 'cmd_config.json'), 'utf8'));
  assert.ok(Array.isArray(j.platform));
});

const kr = inst.createAppFrameworkInstance({ framework: 'karin', name: 'karin-bot', parentDir: path.join(TMP, 'work') });
await check('A10 新建 Karin 实例成功', () => {
  assert.equal(kr.ok, true, kr.reason);
});
await check('A11 Karin 不生成假配置（只有说明文件）', () => {
  const files = fs.readdirSync(kr.instance.root);
  assert.deepEqual(files, ['README-SnowCatQQ-Desktop.txt'], `实际: ${files.join(',')}`);
});
await check('A12 未知框架名被拒绝', () => {
  const r = inst.createAppFrameworkInstance({ framework: 'nope-not-real', name: 'x', parentDir: path.join(TMP, 'work') });
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('未知框架'));
});
await check('A13 空名字被拒绝', () => {
  const r = inst.createAppFrameworkInstance({ framework: 'nonebot2', name: '  ', parentDir: path.join(TMP, 'work') });
  assert.equal(r.ok, false);
});
await check('A14 同名目录非空时拒绝创建（不覆盖用户目录）', () => {
  const r = inst.createAppFrameworkInstance({ framework: 'nonebot2', name: 'my-bot', parentDir: path.join(TMP, 'work') });
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('已存在'));
});
await check('A15 拒绝创建后原目录内容未被破坏', () => {
  assert.ok(fs.existsSync(path.join(nb.instance.root, 'bot.py')));
});

console.log('\n=== B 段：导入 / 移除 ===');

const foreign = path.join(TMP, 'not-a-framework');
fs.mkdirSync(foreign, { recursive: true });
fs.writeFileSync(path.join(foreign, 'readme.txt'), 'hello');
await check('B1 导入非框架目录被拒绝并说明认得出哪些', () => {
  const r = inst.importAppFrameworkInstance(foreign);
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('没认出'));
});
await check('B2 导入不存在的目录被拒绝', () => {
  const r = inst.importAppFrameworkInstance(path.join(TMP, 'no-such-dir'));
  assert.equal(r.ok, false);
});
await check('B3 导入已有 NoneBot2 项目能认出来并登记', () => {
  const r = inst.importAppFrameworkInstance(nb.instance.root);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.instance.framework, 'nonebot2');
  assert.equal(r.instance.id, nb.instance.id, '已登记过的应复用同一条');
});
await check('B4 导入后实例出现在列表里', () => {
  const ids = inst.listAppFrameworkInstances().map((i) => i.id);
  assert.ok(ids.includes(nb.instance.id));
  assert.ok(ids.includes(ab.instance.id));
});
await check('B5 列表返回的是副本（改它不会污染内部状态）', () => {
  const list = inst.listAppFrameworkInstances();
  list[0].name = 'MUTATED';
  const again = inst.listAppFrameworkInstances().find((i) => i.id === list[0].id);
  assert.notEqual(again.name, 'MUTATED');
});
await check('B6 移除只划掉登记，不删目录', () => {
  const r = inst.removeAppFrameworkInstance(ab.instance.id);
  assert.equal(r.ok, true, r.reason);
  assert.ok(fs.existsSync(path.join(ab.instance.root, 'main.py')), '目录被删了');
  assert.ok(!inst.listAppFrameworkInstances().some((i) => i.id === ab.instance.id));
});
await check('B7 移除不存在的实例返回失败', () => {
  const r = inst.removeAppFrameworkInstance('afw_not_exist');
  assert.equal(r.ok, false);
});

console.log('\n=== C 段：启停（真进程） ===');

const workDir = path.join(TMP, 'work');
const sleeper = inst.createAppFrameworkInstance({
  framework: 'nonebot2',
  name: 'sleeper',
  parentDir: workDir,
  startCommand: `${process.execPath} ${path.join(TMP, 'sleeper.js')}`
});
fs.writeFileSync(path.join(TMP, 'sleeper.js'), [
  'setInterval(() => { process.stdout.write("tick " + new Date().toISOString() + "\\n"); }, 300);',
  'process.stderr.write("stderr line\\n");'
].join('\n'));

await check('C1 自定义启动命令被记录', () => {
  assert.equal(sleeper.ok, true, sleeper.reason);
  assert.ok(String(sleeper.instance.startCommand).includes('sleeper.js'));
});
await check('C2 启动后状态为 running 且有 pid', async () => {
  const r = await inst.startAppFrameworkInstance(sleeper.instance.id);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.instance.state, 'running');
  assert.ok(r.instance.pid > 0);
});
await check('C3 进程真的活着', () => {
  assert.ok(inst.getAppFrameworkInstance(sleeper.instance.id).pid);
  try {
    process.kill(inst.getAppFrameworkInstance(sleeper.instance.id).pid, 0);
  } catch {
    throw new Error('进程不在了');
  }
});
await check('C4 重复启动被拒绝', async () => {
  const r = await inst.startAppFrameworkInstance(sleeper.instance.id);
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('已经在跑'));
});
await check('C5 停止后状态为 stopped 且进程已死', async () => {
  const pid = inst.getAppFrameworkInstance(sleeper.instance.id).pid;
  const r = await inst.stopAppFrameworkInstance(sleeper.instance.id);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.instance.state, 'stopped');
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  assert.equal(alive, false, '进程还活着');
});
await check('C6 停止一个本来就没跑的实例是幂等的', async () => {
  const r = await inst.stopAppFrameworkInstance(sleeper.instance.id);
  assert.equal(r.ok, true, r.reason);
});

const bad = inst.createAppFrameworkInstance({
  framework: 'nonebot2', name: 'bad-cmd', parentDir: workDir, startCommand: 'definitely-not-a-real-binary-xyz'
});
await check('C7 启动不存在的命令 → 状态 error 而不是崩', async () => {
  const r = await inst.startAppFrameworkInstance(bad.instance.id);
  assert.equal(r.ok, false);
  assert.equal(r.instance.state, 'error');
  assert.ok(String(r.instance.lastError).length > 0);
});

const noEnt = inst.createAppFrameworkInstance({ framework: 'nonebot2', name: 'no-entry', parentDir: workDir });
await check('C8 默认入口文件被删时明确报错', async () => {
  fs.unlinkSync(path.join(noEnt.instance.root, 'bot.py'));
  const r = await inst.startAppFrameworkInstance(noEnt.instance.id);
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('入口文件不存在'), r.reason);
});
await check('C8b 没有默认启动命令的框架给出可操作指引', async () => {
  const r = await inst.startAppFrameworkInstance(kr.instance.id);
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('启动命令'), r.reason);
});
await check('C9 运行中的实例不允许被移除', async () => {
  const s2 = inst.createAppFrameworkInstance({
    framework: 'nonebot2', name: 'sleeper2', parentDir: workDir,
    startCommand: `${process.execPath} ${path.join(TMP, 'sleeper.js')}`
  });
  await inst.startAppFrameworkInstance(s2.instance.id);
  const r = inst.removeAppFrameworkInstance(s2.instance.id);
  assert.equal(r.ok, false);
  assert.ok(String(r.reason).includes('先停止'));
  await inst.stopAppFrameworkInstance(s2.instance.id);
});

console.log('\n=== D 段：日志 ===');

await check('D1 启动后日志文件真实落盘且含 stdout', async () => {
  const r = await inst.startAppFrameworkInstance(sleeper.instance.id);
  assert.equal(r.ok, true, r.reason);
  await new Promise((res) => setTimeout(res, 900));
  const log = inst.appFrameworkInstanceLog(sleeper.instance.id, 300);
  assert.ok(log.file.endsWith(`${sleeper.instance.id}.log`));
  assert.ok(log.text.includes('tick'), '日志里没有 stdout 内容');
  assert.ok(log.text.includes('stderr line'), '日志里没有 stderr 内容');
});
await check('D2 日志只返回末尾 N 行', async () => {
  const log = inst.appFrameworkInstanceLog(sleeper.instance.id, 2);
  const lines = log.text.split('\n').filter((l) => l.length > 0);
  assert.ok(lines.length <= 2, `返回了 ${lines.length} 行`);
});
await check('D3 日志写在底座目录里，不污染框架项目', () => {
  const log = inst.appFrameworkInstanceLog(sleeper.instance.id, 10);
  assert.ok(log.file.includes('app-framework-logs'));
  const junk = fs.readdirSync(sleeper.instance.root).filter((f) => f.endsWith('.log'));
  assert.deepEqual(junk, [], `框架目录里有日志文件: ${junk.join(',')}`);
});
await check('D4 没启动过的实例返回占位文案而不是崩', () => {
  const log = inst.appFrameworkInstanceLog(kr.instance.id, 10);
  assert.ok(log.text.includes('还没有日志'), log.text);
});
await check('D5 查不存在的实例返回提示而不是抛异常', () => {
  const log = inst.appFrameworkInstanceLog('afw_not_exist', 10);
  assert.ok(log.text.includes('找不到实例'));
});
await check('D6 停掉后仍能读到历史日志', async () => {
  await inst.stopAppFrameworkInstance(sleeper.instance.id);
  const log = inst.appFrameworkInstanceLog(sleeper.instance.id, 300);
  assert.ok(log.text.includes('tick'));
});

console.log('\n=== E 段：持久化 ===');

await check('E1 登记表落盘', () => {
  const f = path.join(USERDATA, 'app-frameworks.json');
  assert.ok(fs.existsSync(f));
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.equal(j.version, 1);
  assert.ok(Array.isArray(j.items) && j.items.length > 0);
});
await check('E2 重载后实例仍在', () => {
  inst.initAppFrameworkInstances(USERDATA);
  const ids = inst.listAppFrameworkInstances().map((i) => i.id);
  assert.ok(ids.includes(nb.instance.id));
  assert.ok(ids.includes(sleeper.instance.id));
});
await check('E3 重载后已死进程的状态回落成 stopped', () => {
  const rec = inst.getAppFrameworkInstance(sleeper.instance.id);
  assert.equal(rec.state, 'stopped');
  assert.equal(rec.pid, undefined);
});
await check('E4 重载后自定义启动命令仍在', () => {
  const rec = inst.getAppFrameworkInstance(sleeper.instance.id);
  assert.ok(String(rec.startCommand).includes('sleeper.js'));
});
await check('E5 坏掉的登记表不会导致启动失败', () => {
  const bad2 = path.join(TMP, 'ud-bad');
  fs.mkdirSync(bad2, { recursive: true });
  fs.writeFileSync(path.join(bad2, 'app-frameworks.json'), '{ this is not json');
  inst.initAppFrameworkInstances(bad2);
  assert.deepEqual(inst.listAppFrameworkInstances(), []);
});

console.log('\n=== F 段：契约（IPC / preload / 类型） ===');

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const ipcSrc = read('src/main/ipc.ts');
const preloadSrc = read('src/preload/index.ts');
const typesSrc = read('src/shared/types.ts');
const modSrc = read('src/main/app-framework-instances.ts');
const uiSrc = read('src/renderer/pages/Components.tsx');

const CH = [
  'instancesList', 'instanceCreate', 'instanceImport',
  'instanceStart', 'instanceStop', 'instanceRemove', 'instanceLog'
];
await check('F1 IPC 注册了 7 个实例管理 handler', () => {
  for (const c of CH) {
    assert.ok(ipcSrc.includes(`appframeworks:${c}`), `缺 handler ${c}`);
  }
});
await check('F2 preload 暴露了 7 个实例管理方法', () => {
  for (const c of CH) {
    assert.ok(preloadSrc.includes(`appframeworks:${c}`), `preload 缺 ${c}`);
  }
});
await check('F3 types.ts 的 ShellApi 声明与 preload 一一对应', () => {
  for (const c of CH) {
    const m = new RegExp(`appFramework${c[0].toUpperCase()}${c.slice(1)}\\(`).test(typesSrc);
    assert.ok(m, `ShellApi 缺 appFramework${c}`);
  }
});
await check('F4 主进程初始化时调用了 initAppFrameworkInstances', () => {
  const idx = read('src/main/index.ts');
  assert.ok(idx.includes('initAppFrameworkInstances(app.getPath(\'userData\'))'));
});
await check('F5 停止只针对自己记录的 pid（不按名字乱杀）', () => {
  assert.ok(modSrc.includes('taskkill'), '未使用 taskkill 定点结束');
  assert.ok(modSrc.includes("'/PID'"), '未按 PID 结束');
  assert.ok(!/taskkill[^\n]*\/IM\s/.test(modSrc), '出现了按镜像名杀进程的写法');
});
await check('F6 新建骨架不自动装依赖', () => {
  assert.ok(!/execSync|spawnSync/.test(modSrc.replace(/import \{ spawn \}[^\n]*\n/, '')), '骨架生成里出现了执行外部命令');
});
await check('F7 组件页挂载了实例管理卡片', () => {
  assert.ok(uiSrc.includes('<AppFrameworkInstanceCard'));
});
await check('F8 日志目录名固定为 app-framework-logs', () => {
  assert.ok(modSrc.includes("'app-framework-logs'"));
});

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (failures.length) {
  console.log('失败明细：');
  for (const f of failures) console.log('  - ' + f);
}
process.exit(fail === 0 ? 0 : 1);
