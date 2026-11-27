/**
 * 内嵌 WebUI 鉴权链路 + 端口解析 + 静态资源兜底（真实内核在线时跑）。
 *
 *   node scripts/audit-auth-port.mjs
 *
 * 链路：SHA256(token + ".napcat") → POST /api/auth/login → Credential
 *      → POST /api/QQLogin/GetQuickLoginList（需 Bearer）→ 账号列表
 * 端口：port-resolver.resolveActualPort 用 configured / config / scan 三级口径
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const userData = path.join(process.env.APPDATA, 'napcat-base');
const electronStub = {
  app: { getPath: () => userData, getVersion: () => '1.0.0', getName: () => 'NapCat Base', getAppPath: () => project, isPackaged: false, on: () => undefined, whenReady: () => Promise.resolve() }
};
const origLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const api = require(path.join(project, 'dist', 'main', 'api-client.js'));
const ports = require(path.join(project, 'dist', 'main', 'port-resolver.js'));

bots.initBots(userData);
const target = bots.listBots().find((b) => b.name.includes('SnowCat')) ?? bots.listBots()[0];
if (!target) { console.error('没有 Bot 档案'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitRunning(timeoutMs = 90000) {
  const t = Date.now();
  while (Date.now() - t < timeoutMs) {
    const st = bots.botStates()[target.id];
    if (st.state === 'running') return true;
    if (st.state === 'stopped') return false;
    await sleep(1500);
  }
  return false;
}

let failed = 0;
const check = (label, cond, extra) => {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

(async () => {
  console.log(`目标 ${target.name} port=${target.port}`);
  await bots.startBot(target.id);
  const running = await waitRunning();
  console.log('running =', running);
  if (!running) { console.log('内核未就绪，链路测试跳过'); process.exit(1); }

  const kernelWebui = JSON.parse(fs.readFileSync(path.join(target.runtimeRoot, 'config', 'webui.json'), 'utf8'));
  const realToken = kernelWebui.token;
  console.log(`  内核 token = ${realToken}；档案 token = ${target.token}；一致=${realToken === target.token}`);

  console.log('\n[1] 鉴权链路（正确 token）');
  const ok = await api.loginCredential(realToken, target.port);
  check('login 返回 code=0 且带 Credential', ok.code === 0 && Boolean(ok.data?.Credential), JSON.stringify(ok).slice(0, 160));

  console.log('\n[2] 鉴权链路（错误 token）');
  const bad = await api.loginCredential('deadbeefdeadbeef', target.port);
  check('错误 token 被拒绝（无 Credential）', !bad.data?.Credential, JSON.stringify(bad).slice(0, 160));
  const msg = String(bad.message ?? '');
  console.log(`  错误消息：「${msg}」；2FA 关键词命中=${/totp|2fa|passkey|验证码|双因素/i.test(msg)}`);

  console.log('\n[3] 凭据复用：GetQuickLoginList / GetQQLoginInfo / OneBot 列表');
  const uins = await api.fetchQuickLoginUins(target.port, ok.data?.Credential);
  check('快速登录列表非空（含 2129440169）', uins.includes('2129440169'), JSON.stringify(uins));
  const info = await api.fetchQQInfo(target.port, ok.data?.Credential);
  check('GetQQLoginInfo 返回 uin', Boolean(info?.uin), JSON.stringify(info));
  const ep = await api.fetchEndpointStatus(target.port, ok.data?.Credential);
  console.log(`  接入点：${ep.count}/${ep.total} 就绪`);
  check('OneBot 接入点接口可用（有返回结构）', ep.total > 0, JSON.stringify(ep));

  console.log('\n[4] bots.botQuickLoginList（走 readWebuiToken → runtimeRoot/config）');
  const list2 = await bots.botQuickLoginList(target.id);
  check('botQuickLoginList 能用内核真实 token 拿到账号', list2.includes('2129440169'), JSON.stringify(list2));

  console.log('\n[5] 端口解析三级口径');
  const inst = {
    id: 'audit', name: 'audit', launchType: 'onekey',
    shellDir: target.runtimeRoot, webuiPort: target.port, portSource: 'configured', createdAt: 0
  };
  const r1 = await ports.resolveActualPort(inst, target.port);
  check('configured 口径命中 confirmed', r1?.state === 'confirmed' && r1.port === target.port, JSON.stringify(r1));
  const r2 = await ports.resolveActualPort({ ...inst, webuiPort: 6500, portSource: 'configured' }, 6500);
  console.log(`  配置错误端口 6500 时解析结果：${JSON.stringify(r2)}`);
  check('配置端口与实际不符时回落到 config/scan 并给出 real port',
    r2?.port === target.port, JSON.stringify(r2));

  console.log('\n[6] 静态资源兜底');
  const staticOk = ports.staticAssetsOk(inst);
  const staticDir = path.join(target.runtimeRoot, 'static');
  console.log(`  staticAssetsOk=${staticOk}，index.html 存在=${fs.existsSync(path.join(staticDir, 'index.html'))}，assets 目录存在=${fs.existsSync(path.join(staticDir, 'assets'))}`);
  check('静态资源判定与真实目录一致', staticOk === (fs.existsSync(path.join(staticDir, 'index.html')) && fs.existsSync(path.join(staticDir, 'assets'))));

  console.log('\n清理：停止内核');
  bots.stopBot(target.id);
  await sleep(4000);
  console.log('  状态 =', bots.botStates()[target.id].state);
  console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error('crash:', e); process.exit(2); });
