/**
 * 验收脚本：内嵌 WebUI 是否真的绑在「Bot 唯一实体」上（A1 的固化断言）。
 *
 *   node scripts/audit-webui-bot-binding.mjs
 *
 * 断言（每条都对应施工单里的一条验收证据）：
 *  1. 活动 Bot 映射：getActiveBotAsInstanceView() 的 id/port/shellDir 来自 bots.json，不是旧 Instance
 *  2. 鉴权：token 从 <runtimeRoot>/config/webui.json 读（不是 %APPDATA% 的副本），login 拿到 Credential
 *  3. 注入：onBeforeSendHeaders 真的给 127.0.0.1:<活动 Bot 端口> 加 Authorization: Bearer <credential>
 *  4. 入口地址：enterWebUI() 返回的 url 端口 = 活动 Bot 端口，路由 = /qq_login
 *  5. 切 Bot：把活动 Bot 换成另一只（不同 uin、不同端口、不同 token）后，再进 WebUI 用的是新端口新凭据
 *  6. 非白名单：旧 Bot 端口不再被放行（防止白名单跟着「上一个 Bot」走）
 *  7. uin:apply 通道：写的是 bots.json 的 bot.uin，并在运行时目录建出对应 onebot11 配置
 *
 * 说明：本脚本用两个假内核（只实现 /webui/ 与两个鉴权路由），全程在 %TEMP% 下造数据，
 * 不碰 %APPDATA%\napcat-base 的现网档案，也不碰 Q:\机器人\bot 的用户运行时。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-bind-'));
const userData = path.join(tmp, 'userData');
const rootA = path.join(tmp, 'runtimeA');
const rootB = path.join(tmp, 'runtimeB');
fs.mkdirSync(userData, { recursive: true });

/* ------------------------------ electron stub ------------------------------ */

const captured = { beforeSendHeaders: null, onCompleted: null };
const ipcHandlers = new Map();
const sesStub = {
  webRequest: {
    onBeforeSendHeaders: (_filter, cb) => { captured.beforeSendHeaders = cb; },
    onCompleted: (_filter, cb) => { captured.onCompleted = cb; }
  }
};
const noop = () => undefined;
const electronStub = {
  app: {
    getPath: () => userData,
    getVersion: () => '1.0.0',
    getName: () => 'NapCat Base',
    getAppPath: () => project,
    isPackaged: false,
    on: noop,
    whenReady: () => Promise.resolve(),
    quit: noop,
    setAppUserModelId: noop,
    requestSingleInstanceLock: () => true
  },
  ipcMain: { handle: (channel, fn) => { ipcHandlers.set(channel, fn); }, on: noop, removeHandler: noop },
  session: { fromPartition: () => sesStub, defaultSession: sesStub },
  clipboard: { writeText: (t) => { globalThis.__copied = t; }, readText: () => '' },
  shell: { openPath: noop, openExternal: noop, showItemInFolder: noop },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showMessageBox: async () => ({ response: 0 }) },
  Menu: { setApplicationMenu: noop, buildFromTemplate: () => ({}) },
  Tray: class { setToolTip() {} setContextMenu() {} on() {} setImage() {} destroy() {} },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  BrowserWindow: class { static getAllWindows() { return []; } },
  Notification: class { static isSupported() { return false; } show() {} on() {} },
  WebContents: class {}
};
const origLoad = Module._load;
Module._load = function patched(request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};

/**
 * 测试替身：本机没装 WebView2，webui.ts 会在鉴权前就返回 webviewMissing，
 * 那样这条链路根本跑不到。这里只把「EdgeWebView 目录存在」这一个判断改成 true，
 * 生产代码零改动（脚本内 stub，不进产物）。
 */
const origExists = fs.existsSync;
fs.existsSync = (p) => {
  if (typeof p === 'string' && p.includes('EdgeWebView')) return true;
  return origExists.call(fs, p);
};

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
const config = require(path.join(project, 'dist', 'main', 'config.js'));
const webui = require(path.join(project, 'dist', 'main', 'webui.js'));
const runtime = require(path.join(project, 'dist', 'main', 'runtime.js'));

/* -------------------------------- 假内核 -------------------------------- */

function json(res, body, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function makeKernel(token, uin, opts = {}) {
  const credential = `cred-${token}`;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      if (req.url === '/webui/' || req.url === '/webui' || req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body><div id="root"></div><script src="/assets/index.js"></script></body></html>');
        return;
      }
      if (req.url === '/api/auth/login') {
        const want = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex').toLowerCase();
        if (body.hash !== want) { json(res, { code: -1, message: 'token 无效' }); return; }
        // 假内核可选开启 2FA：没带正确验证码就回一条会被 webui.ts 判定为双因素的消息
        if (opts.totp && body.totpCode !== opts.totp) {
          json(res, { code: -1, message: '需要 TOTP 验证码（双因素认证未完成）' });
          return;
        }
        json(res, { code: 0, message: 'ok', data: { Credential: credential } });
        return;
      }
      if (req.url === '/api/QQLogin/GetQuickLoginList') {
        if ((req.headers.authorization ?? '') !== `Bearer ${credential}`) { json(res, { code: -1, message: '未授权' }, 401); return; }
        json(res, { code: 0, data: [uin] });
        return;
      }
      if (req.url === '/api/QQLogin/GetQQLoginInfo') {
        json(res, { code: 0, data: { uin, nick: `nick-${uin}` } });
        return;
      }
      json(res, { code: 0, data: null });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, token, credential }));
  });
}

function writeRuntime(root, port, token) {
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.mkdirSync(path.join(root, 'static', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'static', 'index.html'), '<div id="root"></div>', 'utf8');
  fs.writeFileSync(
    path.join(root, 'config', 'webui.json'),
    JSON.stringify({ host: '::', port, token, loginRate: 10, autoLoginAccount: '' }, null, 2),
    'utf8'
  );
}

let failed = 0;
const check = (label, cond, extra) => {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed += 1; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const TOK_A = 'aaaaaaaaaaaaaaaa';
const TOK_B = 'bbbbbbbbbbbbbbbb';
const UIN_A = '111111111';
const UIN_B = '222222222';

(async () => {
  const kernelA = await makeKernel(TOK_A, UIN_A);
  const kernelB = await makeKernel(TOK_B, UIN_B);
  writeRuntime(rootA, kernelA.port, TOK_A);
  writeRuntime(rootB, kernelB.port, TOK_B);

  bots.initBots(userData);
  config.initConfig();
  webui.initWebUI({ on: noop, isDestroyed: () => false, webContents: { send: noop } });

  console.log('\n[1] 建两只 Bot（uin / 端口 / token 各不相同）');
  const listA = await bots.saveBot({ uin: UIN_A, name: 'Bot-A', runtimeRoot: rootA, port: kernelA.port });
  const botA = listA.find((b) => b.uin === UIN_A);
  const listB = await bots.saveBot({ uin: UIN_B, name: 'Bot-B', runtimeRoot: rootB, port: kernelB.port });
  const botB = listB.find((b) => b.uin === UIN_B);
  check(`Bot-A 落盘（id=${botA?.id}, port=${botA?.port}）`, Boolean(botA) && botA.port === kernelA.port);
  check(`Bot-B 落盘（id=${botB?.id}, port=${botB?.port}）`, Boolean(botB) && botB.port === kernelB.port);

  config.setActiveBotId(botA.id);
  check('activeBotId 持久化到 config.json', JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8')).activeBotId === botA.id);

  console.log('\n[2] 活动 Bot → Instance 形状映射');
  const viewA = config.getActiveBotAsInstanceView();
  check('映射 id = bot.id（不是旧 Instance id）', viewA?.id === botA.id, String(viewA?.id));
  check('映射 webuiPort = bot.port', viewA?.webuiPort === botA.port, String(viewA?.webuiPort));
  check('映射 shellDir = bot.runtimeRoot', viewA?.shellDir === rootA, String(viewA?.shellDir));
  check('映射 uin = bot.uin', viewA?.uin === UIN_A, String(viewA?.uin));

  console.log('\n[3] 鉴权：token 取自该 Bot 运行时目录');
  const infoAuth = await webui.authenticate('/qq_login', false);
  check('authenticate 返回 ready', infoAuth.state === 'ready', `${infoAuth.state} / ${infoAuth.message}`);
  check('凭据按 Bot id 缓存（凭据=cred-<token>）',
    runtime.runtime.credentials.get(botA.id) === `cred-${TOK_A}`,
    String(runtime.runtime.credentials.get(botA.id)));

  console.log('\n[4] 请求头注入（真实 webRequest 回调）');
  const injected = await new Promise((resolve) => {
    if (!captured.beforeSendHeaders) { resolve({ requestHeaders: {} }); return; }
    captured.beforeSendHeaders(
      { url: `http://127.0.0.1:${kernelA.port}/webui/`, requestHeaders: { Accept: '*/*' } },
      resolve
    );
  });
  check('给该 Bot 端口加上 Authorization: Bearer <credential>',
    injected.requestHeaders.Authorization === `Bearer cred-${TOK_A}`,
    JSON.stringify(injected.requestHeaders));

  console.log('\n[5] 入口地址端口 = 该 Bot 端口');
  const infoA = webui.enterWebUI('/qq_login');
  check(`url = http://127.0.0.1:${kernelA.port}/webui/#/qq_login`,
    infoA.url === `http://127.0.0.1:${kernelA.port}/webui/#/qq_login`, infoA.url);
  check('状态 ready', infoA.state === 'ready', `${infoA.state} / ${infoA.message}`);
  check('白名单放行该 Bot 端口', webui.isAllowedUrl(`http://127.0.0.1:${kernelA.port}/webui/`));

  console.log('\n[6] 切到另一只 Bot：端口/凭据/白名单必须跟着走');
  config.setActiveBotId(botB.id);
  const authB = await webui.authenticate('/qq_login', false);
  check('Bot-B 鉴权 ready', authB.state === 'ready', `${authB.state} / ${authB.message}`);
  check('Bot-B 凭据独立（cred-<tokenB>）',
    runtime.runtime.credentials.get(botB.id) === `cred-${TOK_B}`,
    String(runtime.runtime.credentials.get(botB.id)));
  const infoB = webui.enterWebUI('/qq_login');
  check(`入口端口切到 ${kernelB.port}`, infoB.url === `http://127.0.0.1:${kernelB.port}/webui/#/qq_login`, infoB.url);
  check('新 Bot 端口被放行', webui.isAllowedUrl(`http://127.0.0.1:${kernelB.port}/webui/`));
  check('旧 Bot 端口不再放行（白名单不跟随上一个 Bot）',
    webui.isAllowedUrl(`http://127.0.0.1:${kernelA.port}/webui/`) === false);

  console.log('\n[7] uin:apply 通道：写 bots.json 而不是旧 Instance');
  let viaChannel = false;
  try {
    const ipc = require(path.join(project, 'dist', 'main', 'ipc.js'));
    ipc.registerIpc();
    viaChannel = ipcHandlers.has('uin:apply');
  } catch (e) {
    console.log(`  （registerIpc 在当前环境跑不起来：${e.message}；改用同函数直调）`);
  }
  const NEW_UIN = '333333333';
  const applied = viaChannel
    ? await ipcHandlers.get('uin:apply')({}, NEW_UIN)
    : bots.updateBotUin(botB.id, NEW_UIN);
  check(`uin:apply 返回 ok（${viaChannel ? '走真实 IPC 通道' : '直调 updateBotUin'}）`, applied.ok === true, JSON.stringify(applied));
  const persisted = JSON.parse(fs.readFileSync(path.join(userData, 'bots.json'), 'utf8'));
  const persistedB = persisted.bots.find((b) => b.id === botB.id);
  check('bots.json 的 bot.uin 已更新', persistedB?.uin === NEW_UIN, String(persistedB?.uin));
  check('该 uin 的 onebot11 配置已建在运行时目录',
    origExists.call(fs, path.join(rootB, 'config', `onebot11_${NEW_UIN}.json`)));
  const cfgJson = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
  check('旧 instances 字段保留但 activeBotId 指向 Bot（不再靠 Instance 驱动）',
    Array.isArray(cfgJson.instances) && cfgJson.activeBotId === botB.id);

  console.log('\n[8] 双因素（D12）：内核要求 TOTP 时要发事件，带上验证码后能连上');
  const kernelC = await makeKernel('cccccccccccccccc', '444444444', { totp: '123456' });
  const rootC = path.join(tmp, 'runtimeC');
  writeRuntime(rootC, kernelC.port, 'cccccccccccccccc');
  const listC = await bots.saveBot({ uin: '444444444', name: 'Bot-C', runtimeRoot: rootC, port: kernelC.port });
  const botC = listC.find((b) => b.uin === '444444444');
  config.setActiveBotId(botC.id);
  const events = require(path.join(project, 'dist', 'main', 'events.js'));
  let totpFired = 0;
  events.onTotpRequired(() => { totpFired += 1; });
  const authNoTotp = await webui.authenticate('/', false);
  check('未带验证码时鉴权失败（authFailed）', authNoTotp.state === 'authFailed', `${authNoTotp.state} / ${authNoTotp.message}`);
  check('onTotpRequired 已发出（渲染层可弹 TotpDialog）', totpFired === 1, String(totpFired));
  const authWithTotp = await webui.authenticate('/', true, '123456');
  check('带验证码重试后 ready（totp 通道真的接上了）', authWithTotp.state === 'ready', `${authWithTotp.state} / ${authWithTotp.message}`);
  kernelC.server.close();

  console.log('\n清理临时目录');
  kernelA.server.close();
  kernelB.server.close();
  fs.existsSync = origExists;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  console.log(failed === 0 ? '\n全部通过 ✔' : `\n${failed} 项失败 ✘`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => {
  console.error('crash:', e);
  process.exit(2);
});
