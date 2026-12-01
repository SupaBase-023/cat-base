/**
 * P2-13 审计：WebUI 账号态探活。
 *
 *   A 段：脚本生成（账号层函数 / 文件约定 / 双层状态 / 凭据缓存 / 退避）
 *   B 段：配置生成（webui_port 才启用；token 不落进配置文件）
 *   C 段：状态解析（含账号态）
 *   D 段：契约一致性（types ↔ ipc ↔ 渲染层 ↔ 卸载清理）
 *   E 段：既有 P2-10 语义没被破坏（边沿 / 防抖 / 在场抑制 / 三种进程探测）
 *
 * 运行：node scripts/audit-p213-webui-login.mjs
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

console.log('P2-13 审计：WebUI 账号态探活');

const w = require(path.join(ROOT, 'dist', 'main', 'remote-watch.js'));

/* ------------------------------ A 段：脚本 ------------------------------ */
console.log('\n[A] 脚本生成');
{
  const s = w.buildWatchScript('/root/napcat-base/watch-x');

  check('A1 有账号态探测函数', s.includes('webui_probe()'));
  check('A2 有凭据可用性判定', s.includes('has_webui()'));
  check('A3 账号态三值齐全', s.includes('LOGGED_IN') && s.includes('LOGGED_OUT') && s.includes('UNKNOWN'));
  check('A4 账号层状态文件', s.includes('nb-watch.login'));
  check('A5 凭据缓存文件', s.includes('nb-watch.credential'));
  check('A6 登录退避文件', s.includes('nb-watch.backoff'));

  check('A7 调 auth/login', s.includes('/api/auth/login'));
  check('A8 调 CheckLoginStatus', s.includes('/api/QQLogin/CheckLoginStatus'));
  check('A9 调 GetQQLoginInfo', s.includes('/api/QQLogin/GetQQLoginInfo'));
  check('A10 用 sha256(token + ".napcat")', s.includes('.napcat') && s.includes('sha256sum'));
  check('A11 用 Bearer 传凭据', s.includes('Authorization: Bearer $cred'));

  check('A12 凭据有复用窗口（50 分钟 = 3000 秒）', s.includes('-ge 3000'));
  check('A13 登录被拒后退避 65 秒', s.includes('+ 65'));
  check('A14 401/403 时丢掉凭据', s.includes('401') && s.includes('403') && s.includes('rm -f "$CRED"'));

  check('A15 online 优先于 isLogin', s.indexOf('online') < s.indexOf('islogin'));
  check('A16 isLogin=true 判在线', s.includes('[ "$islogin" = "true" ]'));
  check('A17 isOffline=true 判离线', s.includes('[ "$isoffline" = "true" ]'));
  check('A18 isLogin=false 判离线（未登录）', s.includes('[ "$islogin" = "false" ]'));

  check('A19 进程层与账号层状态分开存', s.includes('"$STATE"') && s.includes('"$LOGIN_STATE"'));
  check('A20 账号层是主信号（进程层不参与账号态已知时的边沿）',
    s.includes('if [ "$login_state" != "UNKNOWN" ]; then'));
  check('A21 登录态未知时允许进程层回退', s.includes('按进程回退'));
  check('A22 冷启动不误报（只有 LOGGED_IN → LOGGED_OUT 才告警）',
    s.includes('[ "$prev_login" = "LOGGED_IN" ] && [ "$login_state" = "LOGGED_OUT" ]'));

  check('A23 凭据文件权限 600', s.includes('chmod 600 "$CRED"'));
  check('A24 curl 显式关闭连接（否则 keep-alive 会让 curl 挂到超时）',
    (s.match(/Connection: close/g) ?? []).length >= 3, `出现 ${(s.match(/Connection: close/g) ?? []).length} 次`);
  check('A25 MSYS 路径转换防护（Windows Git Bash 会把 URL 里的 /api 路径搞坏）',
    s.includes('MSYS_NO_PATHCONV'));
  check('A26 配置文件容忍 UTF-8 BOM', s.includes('BOM_PREFIX'));
  check('A27 支持单轮模式（排障 / 自动化验证）', s.includes('ONESHOT'));

  check('A28 token 默认从运行时目录读，不写进配置', s.includes('$webui_runtime/config/webui.json'));
}

/* ------------------------------ B 段：配置 ------------------------------ */
console.log('\n[B] 配置生成');
{
  const withUi = w.buildWatchConfig({
    dir: '/x', check: 'process', match: 'm', webuiPort: 6099, webuiRuntime: '/opt/rt'
  });
  check('B1 配了 webui_port 就写进配置', withUi.includes('webui_port=6099'), withUi);
  check('B2 运行时目录也写进配置', withUi.includes('webui_runtime=/opt/rt'), withUi);
  check('B3 没给 token 时不写 token 行（凭据不落进配置文件）', !withUi.includes('webui_token'), withUi);

  const withToken = w.buildWatchConfig({
    dir: '/x', check: 'process', match: 'm', webuiPort: 6099, webuiToken: 'tok'
  });
  check('B4 显式给了 token 才写', withToken.includes('webui_token=tok'), withToken);

  const without = w.buildWatchConfig({ dir: '/x', check: 'process', match: 'm' });
  check('B5 没配 webui_port 就不写任何 webui 行',
    !without.includes('webui_port') && !without.includes('webui_runtime') && !without.includes('webui_token'), without);
  check('B6 没配时不写空值行', !/^webui_.*=$/m.test(without), without);

  check('B7 端口为 0 视为不启用',
    !w.buildWatchConfig({ dir: '/x', check: 'process', match: 'm', webuiPort: 0 }).includes('webui_port'));
  check('B8 非法端口不启用',
    !w.buildWatchConfig({ dir: '/x', check: 'process', match: 'm', webuiPort: Number.NaN }).includes('webui_port'));
  check('B9 P2-10 原有配置项没被破坏',
    without.includes('check=process') && without.includes('match=m') && without.includes('interval=15'));
}

/* ------------------------------ C 段：状态解析 ------------------------------ */
console.log('\n[C] 状态解析');
{
  const parsed = w.parseWatchState('RUNNING=1\nSTATE=UP\nLOGIN=LOGGED_IN\nLASTNOTIFY=1700000000');
  check('C1 解析出运行中', parsed.running === true);
  check('C2 解析出进程层状态', parsed.state === 'UP');
  check('C3 解析出账号态', parsed.login === 'LOGGED_IN', String(parsed.login));
  check('C4 解析出上次通知时间', parsed.lastNotify === 1700000000);

  const noLogin = w.parseWatchState('RUNNING=1\nSTATE=DOWN');
  check('C5 没有账号态时为 undefined', noLogin.login === undefined, String(noLogin.login));
  check('C6 进程层状态照常解析', noLogin.state === 'DOWN');

  const out = w.parseWatchState('STATE=UP\nLOGIN=LOGGED_OUT');
  check('C7 账号掉线能解析出来', out.login === 'LOGGED_OUT');
}

/* ------------------------------ D 段：契约 ------------------------------ */
console.log('\n[D] 契约一致性');
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-watch.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const remote = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Remote.tsx'), 'utf8');

  check('D1 WatchOptions 有 webuiPort', src.includes('webuiPort?: number'));
  check('D2 WatchOptions 有 webuiRuntime', src.includes('webuiRuntime?: string'));
  check('D3 WatchOptions 有 webuiToken', src.includes('webuiToken?: string'));
  check('D4 WatchRecord 记录了是否启用账号态', src.includes('webui?: boolean'));
  check('D5 卸载时清理凭据 / 退避 / 账号态文件',
    src.includes('nb-watch.credential') && src.includes('nb-watch.backoff') && src.includes('nb-watch.login'));
  check('D6 watchStatus 会读账号态', src.includes('nb-watch.login'));
  check('D7 types 有 WatchLoginState', types.includes('WatchLoginState'));
  check('D8 types 有账号态字段', types.includes('login?:') || types.includes('login:'));
  check('D9 ipc 侧有 watch 安装通道', ipc.includes('remote:watch'));
  check('D10 远端页有账号态的展示或配置入口',
    remote.includes('webui') || remote.includes('账号'), '远端页未见账号态相关 UI');
}

/* ---------------------- E 段：P2-10 原有语义没被破坏 ---------------------- */
console.log('\n[E] P2-10 原有语义保持');
{
  const s = w.buildWatchScript('/root/w');
  check('E1 边沿触发仍在', s.includes('状态变化'));
  check('E2 防抖仍在', s.includes('debounce') && s.includes('防抖窗口'));
  check('E3 桌面端在场抑制仍在', s.includes('desktop_present') && s.includes('桌面端在场'));
  check('E4 webhook POST + JSON 仍在', s.includes('-X POST') && s.includes('Content-Type: application/json'));
  check('E5 Bearer 密钥仍在', s.includes('Authorization: Bearer $secret'));
  check('E6 三种进程探测仍在', s.includes('container)') && s.includes('port)') && s.includes('process)'));
  check('E7 pgrep 排除自身仍在', s.includes('grep -qv "^$$\\$"'));
  check('E8 未知状态不误判为掉线仍在', s.includes('UNKNOWN'));
  check('E9 配置项没少', (() => {
    const c = w.buildWatchConfig({ dir: '/x', check: 'port', port: 3000, interval: 20, debounce: 30, notifyRecovered: true, webhook: 'https://h/x', secret: 's' });
    return c.includes('check=port') && c.includes('port=3000') && c.includes('interval=20')
      && c.includes('debounce=30') && c.includes('notify_recovered=1') && c.includes('webhook=https://h/x');
  })());
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log('全部通过 ✅');
