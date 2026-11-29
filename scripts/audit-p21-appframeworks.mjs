/**
 * P2-1 审计：应用端框架注册表 + OneBot 连接对接。
 *
 *   node scripts/audit-p21-appframeworks.mjs
 *
 * 全程在临时目录里造假框架实例，不碰真实框架与 Q:\ 上的数据。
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-p21-'));
const af = require(path.join(project, 'dist', 'main', 'app-frameworks.js'));

console.log('\n[A] 框架注册表');
{
  check('覆盖 7 个应用端框架', af.APP_FRAMEWORKS.length === 7, String(af.APP_FRAMEWORKS.length));
  const ids = af.APP_FRAMEWORKS.map((f) => f.id);
  check('含 NoneBot2 / AstrBot / MaiBot', ids.includes('nonebot2') && ids.includes('astrbot') && ids.includes('maibot'));
  check('每个框架都标了连接方向', af.APP_FRAMEWORKS.every((f) => f.mode === 'forward-ws' || f.mode === 'reverse-ws'));
  check('自动可写的框架必须指定 writer',
    af.APP_FRAMEWORKS.filter((f) => f.autoWrite).every((f) => Boolean(f.writer)),
    af.APP_FRAMEWORKS.filter((f) => f.autoWrite && !f.writer).map((f) => f.id).join('、'));
  check('不能自动写的框架不许有 writer',
    af.APP_FRAMEWORKS.filter((f) => !f.autoWrite).every((f) => !f.writer));
  check('YAML/JS 类框架被标成不可自动写',
    af.appFrameworkSpec('karin')?.autoWrite === false
    && af.appFrameworkSpec('koishi')?.autoWrite === false
    && af.appFrameworkSpec('yunzai')?.autoWrite === false);
}

console.log('\n[B] 实例检测');
{
  const root = path.join(tmp, 'frameworks');
  const nb = path.join(root, 'my-nonebot');
  fs.mkdirSync(path.join(nb, 'src', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(nb, 'bot.py'), 'import nonebot', 'utf8');
  fs.writeFileSync(path.join(nb, 'pyproject.toml'), '[tool.nonebot]', 'utf8');
  fs.writeFileSync(path.join(nb, '.env'), 'DRIVER=~fastapi\n', 'utf8');

  const ab = path.join(root, 'my-astrbot');
  fs.mkdirSync(path.join(ab, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ab, 'data', 'cmd_config.json'), JSON.stringify({ platform: [] }), 'utf8');

  const kr = path.join(root, 'my-karin');
  fs.mkdirSync(path.join(kr, 'packages'), { recursive: true });
  fs.writeFileSync(path.join(kr, 'config.yml'), 'bot: {}\n', 'utf8');

  fs.mkdirSync(path.join(root, 'not-a-framework'), { recursive: true });

  const list = af.scanAppFrameworks(root);
  const byId = (id) => list.find((x) => x.framework === id);
  check('认出了 NoneBot2', Boolean(byId('nonebot2')), list.map((x) => x.framework).join('、'));
  check('认出了 AstrBot', Boolean(byId('astrbot')));
  check('认出了 Karin', Boolean(byId('karin')));
  check('不把普通目录当框架', !list.some((x) => x.name === 'not-a-framework'));
  check('检测结果带上了命中的特征', (byId('nonebot2')?.matched ?? []).includes('bot.py'));
  check('NoneBot2 标为可自动写', byId('nonebot2')?.writable === true, byId('nonebot2')?.reason);
  check('Karin 标为不可自动写并说明原因',
    byId('karin')?.writable === false && /风险高/.test(byId('karin')?.reason ?? ''), byId('karin')?.reason);
}

console.log('\n[C] .env 读写（NoneBot2 / MaiBot）');
{
  const readUrls = af.readEnvOnebotWsUrls;
  const writeUrls = af.writeEnvOnebotWsUrls;

  check('读 JSON 数组形式', JSON.stringify(readUrls('ONEBOT_WS_URLS=["ws://a/ws","ws://b/ws"]')) === JSON.stringify(['ws://a/ws', 'ws://b/ws']));
  check('读单值形式', JSON.stringify(readUrls('ONEBOT_WS_URLS="ws://a/ws"')) === JSON.stringify(['ws://a/ws']));
  check('读逗号形式', JSON.stringify(readUrls('ONEBOT_WS_URLS=ws://a/ws,ws://b/ws')) === JSON.stringify(['ws://a/ws', 'ws://b/ws']));
  check('没有该键时返回空', readUrls('DRIVER=~fastapi\n').length === 0);

  const added = writeUrls('DRIVER=~fastapi\n', ['ws://127.0.0.1:6199/ws']);
  check('没有就追加', added.includes('ONEBOT_WS_URLS=["ws://127.0.0.1:6199/ws"]'), added);
  check('追加时保留原有行', added.includes('DRIVER=~fastapi'));

  const replaced = writeUrls('DRIVER=~fastapi\nONEBOT_WS_URLS=["ws://old/ws"]\nFOO=1\n', ['ws://new/ws']);
  check('已有就整行替换', replaced.includes('ONEBOT_WS_URLS=["ws://new/ws"]') && !replaced.includes('ws://old/ws'), replaced);
  check('替换时不动别的行', replaced.includes('DRIVER=~fastapi') && replaced.includes('FOO=1'));

  const again = writeUrls(replaced, ['ws://new/ws']);
  check('幂等：同样内容再写一次不产生第二行',
    again.split('\n').filter((l) => l.startsWith('ONEBOT_WS_URLS')).length === 1, again);
}

console.log('\n[D] AstrBot 平台配置读写');
{
  const doc = {
    platform: [
      { id: 'feishu', type: 'lark', enable: true, app_id: 'x' },
      { id: 'old-qq', type: 'aiocqhttp', enable: false, ws_reverse_port: 1234 }
    ],
    provider: [{ id: 'p', type: 'openai_chat_completion' }],
    log_level: 'INFO'
  };
  const patched = af.patchAstrbotPlatform(doc, { host: '0.0.0.0', port: 6199, token: 'tk', id: 'napcat-base' });
  const qq = patched.platform.find((p) => p.type === 'aiocqhttp');
  check('更新了已存在的 OneBot 平台项', qq?.ws_reverse_port === 6199 && qq?.ws_reverse_token === 'tk', JSON.stringify(qq));
  check('保留了它原来的 id', qq?.id === 'old-qq', qq?.id);
  check('保留了其它平台项', patched.platform.some((p) => p.type === 'lark'));
  check('保留了其它顶层键', patched.provider !== undefined && patched.log_level === 'INFO');
  check('没有改动入参（原文档不被污染）', doc.platform[1].ws_reverse_port === 1234);

  const empty = af.patchAstrbotPlatform({}, { host: '0.0.0.0', port: 6199, token: '' });
  check('空文档也能新增平台项', empty.platform?.length === 1 && empty.platform[0].type === 'aiocqhttp');

  const readBack = af.readAstrbotPlatform(patched);
  check('能读回刚写的配置', readBack?.port === 6199 && readBack?.token === 'tk', JSON.stringify(readBack));
}

console.log('\n[E] 一键对接（写框架配置）');
{
  const root = path.join(tmp, 'apply');
  const nb = path.join(root, 'nb');
  fs.mkdirSync(nb, { recursive: true });
  fs.writeFileSync(path.join(nb, 'bot.py'), '', 'utf8');
  fs.writeFileSync(path.join(nb, '.env'), 'DRIVER=~fastapi\n', 'utf8');
  const nbInst = af.scanAppFrameworks(root).find((x) => x.framework === 'nonebot2');
  const r1 = af.applyConnectionToFramework(nbInst, { url: 'ws://127.0.0.1:6199/onebot/v11/ws' });
  check('NoneBot2 写入成功', r1.ok === true, r1.reason);
  check('写进了 ONEBOT_WS_URLS',
    af.readEnvOnebotWsUrls(fs.readFileSync(path.join(nb, '.env'), 'utf8')).includes('ws://127.0.0.1:6199/onebot/v11/ws'));
  check('保留了原有 DRIVER 行', fs.readFileSync(path.join(nb, '.env'), 'utf8').includes('DRIVER=~fastapi'));
  check('没留下 tmp 文件', !fs.readdirSync(nb).some((f) => f.includes('.tmp-')), fs.readdirSync(nb).join(','));

  const ab = path.join(root, 'ab');
  fs.mkdirSync(path.join(ab, 'data'), { recursive: true });
  fs.writeFileSync(path.join(ab, 'data', 'cmd_config.json'), JSON.stringify({ platform: [], log_level: 'INFO' }), 'utf8');
  const abInst = af.scanAppFrameworks(root).find((x) => x.framework === 'astrbot');
  const r2 = af.applyConnectionToFramework(abInst, { host: '0.0.0.0', port: 6199, token: 'tk' });
  check('AstrBot 写入成功', r2.ok === true, r2.reason);
  const abDoc = JSON.parse(fs.readFileSync(path.join(ab, 'data', 'cmd_config.json'), 'utf8'));
  check('AstrBot 里写进了 OneBot 平台项',
    abDoc.platform.some((p) => p.type === 'aiocqhttp' && p.ws_reverse_port === 6199 && p.ws_reverse_token === 'tk'),
    JSON.stringify(abDoc.platform));

  const kr = path.join(root, 'kr');
  fs.mkdirSync(kr, { recursive: true });
  fs.writeFileSync(path.join(kr, 'config.yml'), 'bot: {}\n', 'utf8');
  const krInst = af.scanAppFrameworks(root).find((x) => x.framework === 'karin');
  const r3 = af.applyConnectionToFramework(krInst, { host: '0.0.0.0', port: 6199 });
  check('Karin 不自动改写（返回失败而不是硬改）', r3.ok === false);
  check('Karin 给出「自己填什么」的说明', Boolean(r3.manual?.snippet) && /6199/.test(r3.manual.snippet), r3.manual?.snippet);
  check('Karin 的配置文件没被动过', fs.readFileSync(path.join(kr, 'config.yml'), 'utf8') === 'bot: {}\n');
}

console.log('\n[F] 内核侧：正向 WS 服务端要能写进 onebot11 配置');
{
  const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
  const userDir = path.join(tmp, 'userdata');
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(path.join(runtimeRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(runtimeRoot, 'config', 'webui.json'), JSON.stringify({
    host: '127.0.0.1', port: 6099, token: 'tk', loginRate: 10, autoLoginAccount: '',
    theme: { fontMode: 'system', dark: {}, light: {} }, disableWebUI: false, enable2FA: false, totpSecret: ''
  }), 'utf8');
  fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), '// audit', 'utf8');
  bots.initBots(userDir);
  await bots.saveBot({
    name: 'AuditBot', uin: '2129440169', backend: 'snowcat', runtimeRoot, port: 6099,
    connect: {
      websocketClients: [],
      websocketServers: [{ name: 'for-framework', port: 6199, token: 'ws-token' }]
    }
  });
  const doc = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'config', 'onebot11_2129440169.json'), 'utf8'));
  const srv = doc.network.websocketServers ?? [];
  check('正向 WS 服务端写进了内核配置', srv.length === 1, JSON.stringify(srv));
  check('端口正确', srv[0]?.port === 6199);
  check('启用了', srv[0]?.enable === true);
  check('token 写进去了', srv[0]?.token === 'ws-token');
  check('host 绑回环', srv[0]?.host === '127.0.0.1');
}

console.log('\n[G] 框架运行环境体检（真机踩过的坑：只装 nonebot2 起不来）');
{
  const root = path.join(tmp, 'venvcase');
  const venv = path.join(root, '.venv');
  fs.mkdirSync(path.join(venv, 'Scripts'), { recursive: true });
  fs.writeFileSync(path.join(venv, 'Scripts', 'python.exe'), '', 'utf8');

  const noPkg = af.checkFrameworkRuntime(root, 'nonebot2');
  check('找到虚拟环境', noPkg.venv === venv, noPkg.venv);
  check('缺 fastapi → 判定未就绪', noPkg.ok === false);
  check('提示里点名 nonebot2[fastapi]', /nonebot2\[fastapi\]/.test(noPkg.hint ?? ''), noPkg.hint);

  fs.mkdirSync(path.join(venv, 'Lib', 'site-packages', 'fastapi'), { recursive: true });
  const withPkg = af.checkFrameworkRuntime(root, 'nonebot2');
  check('装了 fastapi → 判定就绪', withPkg.ok === true, withPkg.hint);

  const noVenv = af.checkFrameworkRuntime(path.join(tmp, 'nothing'), 'nonebot2');
  check('没有虚拟环境 → 判定未就绪并给指引',
    noVenv.ok === false && /venv/.test(noVenv.hint ?? ''), noVenv.hint);

  // 真实项目（这台机器上真机验证时装的）
  const realRoot = 'Q:\\机器人\\_real-nonebot';
  if (fs.existsSync(realRoot)) {
    const real = af.checkFrameworkRuntime(realRoot, 'nonebot2');
    check('真机 NoneBot2 项目体检通过', real.ok === true, real.hint ?? '');
  } else {
    console.log('  INFO  本机没有真实 NoneBot2 项目，跳过真机体检');
  }
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（P2-1 应用端框架注册表与对接契约成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
