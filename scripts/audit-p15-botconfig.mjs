/**
 * P1.5 回归审计：P1「已交付」之后追加的 4 轮配置页重构（ia / ref / dedup / noscroll）。
 *
 *   node scripts/audit-p15-botconfig.mjs
 *
 * 背景：这 4 轮改动落在 src/ 与 Q 盘产物里，但当时没有补任何断言 —— 现有 audit 脚本
 * 最后修改于 2026-11-27 15:13，早于全部 4 轮改动（17:30 / 18:13 / 19:27 / 21:42）。
 * 本脚本把这 4 轮的关键契约固化下来，防止后续回归悄悄打掉：
 *
 *   [A] 渲染层导航契约（侧栏收敛 + 工具页移出侧栏 + Ctrl+1..7 槽位）
 *   [B] bots:loginInfo 三件套（types / preload / ipc）
 *   [C] 主进程 botLoginInfo 行为级（真调生产函数 + 本地 mock WebUI）
 *   [D] 整页配置契约（身份/连接/高级 三段 + QQ 号登录读取锁定 + dirty 守卫）
 *   [E] noscroll 修复（侧栏横向滚动条）
 *
 * 全程在临时目录 + 本地 mock 端口里跑，不碰 %APPDATA% 与 Q:\ 上的真实数据。
 */
import fs from 'node:fs';
import http from 'node:http';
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

const readSrc = (rel) => fs.readFileSync(path.join(project, rel), 'utf8');

const appSrc = readSrc('src/renderer/App.tsx');
const botsPageSrc = readSrc('src/renderer/pages/BotsPage.tsx');
const typesSrc = readSrc('src/shared/types.ts');
const preloadSrc = readSrc('src/preload/index.ts');
const ipcSrc = readSrc('src/main/ipc.ts');
const cssSrc = readSrc('src/renderer/styles.css');

/** 取某个顶层 const 声明的源码片段（到下一个顶层 const / 导出为止）。 */
function constBlock(src, decl) {
  const start = src.indexOf(decl);
  if (start < 0) return '';
  const rest = src.slice(start);
  const m = rest.slice(decl.length).search(/\n(?:const|export|function|type|interface)\s/);
  return m >= 0 ? rest.slice(0, m + decl.length) : rest;
}

console.log('\n[A] 渲染层导航契约（侧栏收敛 / 工具页移出侧栏 / Ctrl+1..7）');
{
  const nav = constBlock(appSrc, 'const NAV:');
  const navBottom = constBlock(appSrc, 'const NAV_BOTTOM:');
  const toolRoutes = constBlock(appSrc, 'const TOOL_ROUTES:');
  const cycle = constBlock(appSrc, 'const CYCLE:');

  check('Route 含 bot-config（整页 Bot 配置是独立路由）',
    /export type Route =[^;]*'bot-config'/.test(appSrc));
  check('侧栏 NAV 恰 5 项（概览/机器人/组件/截图/远端）',
    (nav.match(/key: '/g) ?? []).length === 5, `实际 ${(nav.match(/key: '/g) ?? []).length}`);
  for (const k of ["'overview'", "'bots'", "'components'", "'capture'", "'remote'"]) {
    check(`侧栏 NAV 含 ${k}`, nav.includes(`key: ${k}`));
  }
  check('侧栏不再有 terminal/debug/chat（已移出）',
    !nav.includes("'terminal'") && !nav.includes("'debug'") && !nav.includes("'chat'"));
  check('侧栏底部 NAV_BOTTOM 恰 2 项（任务/设置）',
    (navBottom.match(/key: '/g) ?? []).length === 2, `实际 ${(navBottom.match(/key: '/g) ?? []).length}`);
  check('TOOL_ROUTES 恰 3 项（聊天/终端/调试台）',
    (toolRoutes.match(/key: '/g) ?? []).length === 3, `实际 ${(toolRoutes.match(/key: '/g) ?? []).length}`);
  check('TOOL_ROUTES 绑定 Ctrl+3 / Ctrl+6 / Ctrl+7',
    toolRoutes.includes("combo: 'Ctrl+3'") && toolRoutes.includes("combo: 'Ctrl+6'") && toolRoutes.includes("combo: 'Ctrl+7'"));
  check('TOOL_ROUTES 与 direct 快捷键映射一致（chat=3 / terminal=6 / debug=7）',
    appSrc.includes("'ctrl+3': 'chat'") && appSrc.includes("'ctrl+6': 'terminal'") && appSrc.includes("'ctrl+7': 'debug'"));
  check('Ctrl+1..7 七个槽位都有 direct 映射',
    Array.from({ length: 7 }, (_, i) => appSrc.includes(`'ctrl+${i + 1}':`)).every(Boolean));
  check('SHORTCUT_SLOTS = 7（与侧栏项数解耦）',
    /const SHORTCUT_SLOTS = 7;/.test(appSrc));
  check('Ctrl+Tab 轮转顺序里不含 chat/terminal/debug',
    !/\[\s*'chat'/.test(cycle) && !/\[\s*'terminal'/.test(cycle) && !/\[\s*'debug'/.test(cycle));
  check('初始 route 白名单包含 TOOL_ROUTES（刷新后仍可直达工具页）',
    /allowed: Route\[\] = \[[\s\S]*?TOOL_ROUTES\.map/.test(appSrc));
  check('bot-config 是瞬态路由，不写入 localStorage',
    appSrc.includes("next !== 'bot-config'") && appSrc.includes("localStorage.setItem('nb.route', next)"));
  check('输入框豁免全局快捷键仍在（不抢 Ctrl+1..7）',
    appSrc.includes('inEditable(e.target)') && appSrc.includes("tag === 'input'"));
}

console.log('\n[B] bots:loginInfo 三件套（types / preload / ipc）');
{
  check('types.ts 声明 botLoginInfo',
    /botLoginInfo\(id: string\): Promise<\{ ok: boolean; uin\?: string; nick\?: string; reason\?: string \}>;/.test(typesSrc));
  check('preload 暴露 botLoginInfo → invoke("bots:loginInfo")',
    /botLoginInfo: \(id\) => invoke\('bots:loginInfo', id\)/.test(preloadSrc));
  check('ipc 注册 bots:loginInfo handler',
    ipcSrc.includes("ipcMain.handle('bots:loginInfo'"));
  check('ipc 从 bots 模块导入 botLoginInfo',
    /import\s*\{[^}]*botLoginInfo[^}]*\}\s*from\s*'\.\/bots'/.test(ipcSrc));
}

console.log('\n[C] 主进程 botLoginInfo 行为级（真调生产函数 + 本地 mock WebUI）');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-p15-'));
  const userDir = path.join(tmp, 'userdata');
  const runtimeRoot = path.join(tmp, 'runtime');
  const cfgDir = path.join(runtimeRoot, 'config');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'webui.json'), JSON.stringify({
    host: '127.0.0.1', port: 6099, token: 'audit-token', loginRate: 10,
    autoLoginAccount: '', theme: { fontMode: 'system', dark: {}, light: {} },
    disableWebUI: false, enable2FA: false, totpSecret: ''
  }), 'utf8');
  fs.writeFileSync(path.join(runtimeRoot, 'napcat.mjs'), '// audit', 'utf8');

  /** mock 内核 WebUI：登录换 Credential，GetQQLoginInfo 返回可编排的登录态。 */
  let loginInfo = { uin: '2129440169', nick: 'AuditBot' };
  let authCalls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/auth/login') {
        authCalls += 1;
        res.end(JSON.stringify({ code: 0, message: 'ok', data: { Credential: 'CRED-1' } }));
        return;
      }
      if (req.url === '/api/QQLogin/GetQQLoginInfo') {
        res.end(JSON.stringify({ code: 0, data: loginInfo }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ code: 404 }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const mockPort = server.address().port;

  const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
  bots.initBots(userDir);
  const saved = await bots.saveBot({
    name: 'AuditBot', uin: '2129440169', backend: 'napcat',
    runtimeRoot, port: mockPort,
    connect: { websocketClients: [], websocketServers: [] }
  });
  const bot = saved.find((b) => b.uin === '2129440169');

  check('Bot 档案已建立（审计前置）', Boolean(bot), 'saveBot 未返回该 uin');

  // 1) 内核已登录 → 读到数字 uin
  let r1 = await bots.botLoginInfo(bot.id);
  check('已登录时返回 ok:true 且 uin 为数字串',
    r1.ok === true && /^\d+$/.test(String(r1.uin ?? '')), JSON.stringify(r1));
  check('已登录时一并返回 nick', r1.nick === 'AuditBot', String(r1.nick));
  check('读取过程确实先过了 WebUI 登录鉴权（/api/auth/login 被调用）',
    authCalls >= 1, `authCalls=${authCalls}`);

  // 2) 内核未登录（uin 非数字）→ 明确失败，不谎报
  loginInfo = { uin: '', nick: '' };
  let r2 = await bots.botLoginInfo(bot.id);
  check('未登录时返回 ok:false', r2.ok === false, JSON.stringify(r2));
  check('未登录时给出「没有已登录账号」的中文原因',
    /已登录/.test(String(r2.reason ?? '')) && /扫码登录/.test(String(r2.reason ?? '')), String(r2.reason));

  // 3) 内核回了个非数字 uin → 同样判失败
  loginInfo = { uin: 'abc', nick: 'x' };
  let r3 = await bots.botLoginInfo(bot.id);
  check('非数字 uin 被判失败（不把脏值回填进档案）',
    r3.ok === false && !r3.uin, JSON.stringify(r3));

  // 4) 另一个运行时目录（没有 webui.json）→ 同样不允许谎报 uin
  const bareRoot = path.join(tmp, 'bare');
  fs.mkdirSync(path.join(bareRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(bareRoot, 'napcat.mjs'), '// audit', 'utf8');
  const bare = await bots.saveBot({
    name: 'BareBot', uin: '10002', backend: 'napcat',
    runtimeRoot: bareRoot, port: mockPort,
    connect: { websocketClients: [], websocketServers: [] }
  });
  const bareBot = bare.find((b) => b.uin === '10002');
  let r4 = await bots.botLoginInfo(bareBot.id);
  check('读取失败时永远不返回 uin（不把脏值回填进档案）',
    r4.ok === false && !r4.uin, JSON.stringify(r4));
  check('读取失败时给出非空中文原因（用户看得懂为什么没读到）',
    typeof r4.reason === 'string' && r4.reason.trim().length > 0, String(r4.reason));

  // 5) 不存在的 Bot
  let r5 = await bots.botLoginInfo('bot_not_exist');
  check('不存在的 Bot 返回 ok:false', r5.ok === false, JSON.stringify(r5));

  server.close();
  console.log(`临时目录：${tmp}`);
}

console.log('\n[D] 整页 Bot 配置契约（三段式 / 登录读取锁定 / dirty 守卫）');
{
  check('配置页分三段：identity / connection / advanced',
    botsPageSrc.includes("['identity', '身份']")
    && botsPageSrc.includes("['connection', '连接']")
    && botsPageSrc.includes("['advanced', '高级']"));
  check('进入配置页自动切到身份段',
    botsPageSrc.includes("if (configIntent) setConfigTab('identity')"));
  check('进入已有 Bot 配置页会读内核登录态',
    botsPageSrc.includes('window.shellApi.botLoginInfo(id)'));
  check('读到登录号后回填 QQ 号字段',
    botsPageSrc.includes('return { ...cur, uin };'));
  check('回填同时同步快照（不误报「有未保存更改」）',
    botsPageSrc.includes('formSnapshot.current = { ...formSnapshot.current, uin };'));
  check('读取成功才锁定（读不到保持手填）',
    botsPageSrc.includes('if (!alive || !r.ok || !uin) return;'));
  check('锁定态展示「登录读取 · 已锁定」徽章',
    botsPageSrc.includes('登录读取 · 已锁定'));
  check('锁定态 QQ 号输入框 readOnly',
    botsPageSrc.includes('readOnly={Boolean(loginLock)}'));
  check('锁定态提供「解锁」入口', botsPageSrc.includes('onClick={unlockUin}'));
  check('未锁定且为编辑态提供「读取登录号」按钮',
    botsPageSrc.includes('onClick={() => void refreshLoginUin()}'));
  check('dirty 判定基于 form 与快照的深比较',
    botsPageSrc.includes('JSON.stringify(form) !== JSON.stringify(formSnapshot.current)'));
  check('dirty 状态驱动状态灯文案',
    botsPageSrc.includes("{dirty ? '有未保存更改' : '已是最新'}"));
  check('「撤销」按钮仅在 dirty 时可用', botsPageSrc.includes('disabled={!dirty} onClick={undoForm}'));
  check('离开配置页有未保存确认（confirmBack）',
    botsPageSrc.includes('setConfirmBack(true)'));
  check('接入点编辑有独立的 dirty 标记',
    botsPageSrc.includes('setEpDirty(true)') && botsPageSrc.includes('setEpDirty(false)'));
  check('接入点变更提示需重启该 Bot 才生效',
    botsPageSrc.includes('需重启该 Bot 生效'));
}

console.log('\n[E] noscroll 修复（侧栏底部横向滚动条）');
{
  check('全局隐藏横向滚动条',
    /::-webkit-scrollbar:horizontal\s*\{\s*display:\s*none;\s*height:\s*0;\s*\}/.test(cssSrc));
  check('.nav 显式 overflow-x:hidden（不再由 overflow-y 计算出 auto）',
    /\.nav\s*\{[^}]*overflow-x:\s*hidden/.test(cssSrc));
}

console.log(failed === 0 ? '\n全部通过（P1.5 四轮配置页重构契约成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
