/**
 * P2-10 审计：远端常驻监控（简化版 ncd-watch）。
 *
 *   A 段：脚本与配置生成（纯函数）
 *   B 段：**用真实 bash 校验脚本语法**（bash -n）
 *   C 段：状态解析
 *   D 段：契约一致性 + 安全约束
 *
 * 运行：node scripts/audit-p210-remote-watch.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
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

console.log('P2-10 审计：远端常驻监控');

const w = require(path.join(ROOT, 'dist', 'main', 'remote-watch.js'));

/* ------------------------------ A 段：生成 ------------------------------ */
console.log('\n[A] 脚本与配置生成');
{
  const script = w.buildWatchScript('/root/napcat-base/watch-x');
  check('A1 脚本有 shebang', script.startsWith('#!/usr/bin/env bash'));
  check('A2 脚本锚定安装目录', script.includes("ROOT='/root/napcat-base/watch-x'"), script.slice(0, 120));
  check('A3 有配置/状态/日志/pid 文件', ['nb-watch.conf', 'nb-watch.state', 'nb-watch.log', 'nb-watch.pid']
    .every((f) => script.includes(f)), '缺文件约定');
  check('A4 有心跳文件（桌面端在场抑制）', script.includes('desktop_present'), '缺心跳');
  check('A5 边沿判断存在', script.includes('STATE=') && script.includes('状态变化'), '缺边沿判断');
  check('A6 防抖存在', script.includes('debounce'), '缺防抖');
  check('A7 恢复通知可配', script.includes('notify_recovered'), '缺恢复通知');
  check('A8 webhook 投递用 POST + JSON', script.includes('-X POST') && script.includes('Content-Type: application/json'));
  check('A9 支持 Bearer 密钥', script.includes('Authorization: Bearer'));
  check('A10 三种探测方式', script.includes('container)') && script.includes('port)') && script.includes('process)'));
  check('A11 未知状态不误判为掉线', script.includes('UNKNOWN'), '缺 UNKNOWN 状态');

  const cfg = w.buildWatchConfig({ dir: '/x', check: 'port', port: 3000, interval: 20, webhook: 'https://h/x' });
  check('A12 配置是 KEY=VALUE', cfg.includes('check=port') && !cfg.includes('{'), cfg);
  check('A13 配置含间隔', cfg.includes('interval=20'), cfg);
  check('A14 端口模式写端口', cfg.includes('port=3000'), cfg);
  check('A15 容器模式写容器名',
    w.buildWatchConfig({ dir: '/x', check: 'container', container: 'ncbot-123' }).includes('container=ncbot-123'));
  check('A16 进程模式写匹配串',
    w.buildWatchConfig({ dir: '/x', check: 'process', match: 'napcat.mjs' }).includes('match=napcat.mjs'));
  check('A17 没配 webhook 时不写 webhook 行',
    !w.buildWatchConfig({ dir: '/x', check: 'port' }).includes('webhook='));
  check('A18 间隔有下限（不小于 5 秒）',
    w.buildWatchConfig({ dir: '/x', check: 'port', interval: 1 }).includes('interval=5'));
}

/* ------------------------------ B 段：真实 bash 语法校验 ------------------------------ */
console.log('\n[B] 用真实 bash 校验脚本语法');
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p210-'));
  const file = path.join(tmp, 'nb-watch.sh');
  fs.writeFileSync(file, w.buildWatchScript(tmp), 'utf8');

  // 优先用 Git 自带的 bash（Windows 自带的 bash.exe 是 WSL 的，路径翻译会炸）。
  // 注意选 usr/bin 直连的那个：bin/bash.exe 只是包装器，kill 它杀不到真正的
  // 脚本子进程，会孤儿化成无限循环拖垮机器（真实踩过）。
  let bashPath = '';
  for (const p of [
    'C:/Program Files/Git/usr/bin/bash.exe',
    'C:/Program Files/Git/bin/bash.exe',
    '/bin/bash'
  ]) {
    if (!fs.existsSync(p)) continue;
    try {
      execFileSync(p, ['--version'], { stdio: 'pipe' });
      bashPath = p;
      break;
    } catch { /* 试下一个 */ }
  }
  if (!bashPath) {
    console.log('  SKIP 找不到可用的 bash，跳过语法校验');
  } else {
    console.log(`  用 bash：${bashPath}`);
    try {
      execFileSync(bashPath, ['-n', file], { stdio: 'pipe' });
      check('B1 生成的脚本通过 bash -n 语法检查', true);
    } catch (e) {
      const err = String(e.stderr ?? e);
      check('B1 生成的脚本通过 bash -n 语法检查', false, err.slice(0, 300));
    }

    // 真跑一次：配置指向一个绝不存在的进程 → 判定应为 DOWN 并落盘
    const cfgFile = path.join(tmp, 'nb-watch.conf');
    fs.writeFileSync(cfgFile, w.buildWatchConfig({
      dir: tmp, check: 'process', match: 'zzz-no-such-proc-zzz-9c1f', interval: 5
    }), 'utf8');
    try {
      // 高负载下 bash 启动 + 首轮探测可能超过几秒（固定 timeout 曾偶发赶不上首轮落盘）。
      // 轮询直到「状态文件 + 状态变化日志」都出现（B2/B3 的判据）再收工 ——
      // 只等状态文件会恰好杀在日志行之前（真实踩过）。
      // 直接以脚本为子进程（cwd 方式）—— 不要用 `bash -c "cd … && bash nb-watch.sh"`：
      // 那样 kill 只杀外层，脚本子进程会被孤儿化成无限循环，越积越多拖垮机器（真实踩过）
      const stateFile = path.join(tmp, 'nb-watch.state');
      const logFile2 = path.join(tmp, 'nb-watch.log');
      const child2 = spawn(bashPath, ['nb-watch.sh'], { cwd: tmp, stdio: 'pipe' });
      const deadline = Date.now() + 15000;
      await new Promise((done) => {
        const poll = setInterval(() => {
          const done2 = fs.existsSync(stateFile)
            && fs.existsSync(logFile2)
            && fs.readFileSync(logFile2, 'utf8').includes('状态变化');
          if (done2 || Date.now() > deadline) {
            clearInterval(poll);
            // 杀整棵进程树（bash 包装器链条），不留孤儿
            try { execFileSync('taskkill', ['/PID', String(child2.pid), '/T', '/F'], { stdio: 'pipe' }); } catch { /* 已退出 */ }
            done();
          }
        }, 200);
      });
      await sleep(300);
    } catch { /* 脚本被杀属正常 */ }
    const stateFile = path.join(tmp, 'nb-watch.state');
    const state = fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8').trim() : '(没有状态文件)';
    check('B2 脚本真跑一轮后判定为 DOWN（进程不存在）', state === 'DOWN', `实际 ${state}`);
    const logFile = path.join(tmp, 'nb-watch.log');
    check('B3 脚本写了日志', fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('状态变化'),
      fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(0, 120) : '没有日志文件');
  }
}

/* ------------------------------ C 段：状态解析 ------------------------------ */
console.log('\n[C] 状态解析');
{
  const p = w.parseWatchState('RUNNING=1\nSTATE=UP\nLASTNOTIFY=1700000000');
  check('C1 解析运行中与状态', p.running === true && p.state === 'UP', JSON.stringify(p));
  check('C2 解析上次通知时间', p.lastNotify === 1700000000, String(p.lastNotify));
  const p2 = w.parseWatchState('RUNNING=0\nSTATE=DOWN');
  check('C3 解析停止与掉线', p2.running === false && p2.state === 'DOWN', JSON.stringify(p2));
  const p3 = w.parseWatchState('');
  check('C4 空输出不崩且判为未知', p3.running === false && p3.state === 'UNKNOWN', JSON.stringify(p3));
}

/* ------------------------------ D 段：契约与安全 ------------------------------ */
console.log('\n[D] 契约一致性与安全约束');
{
  const typesSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const watchSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'remote-watch.ts'), 'utf8');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');
  const remoteSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'Remote.tsx'), 'utf8');

  for (const m of ['remoteWatchInstall', 'remoteWatchStatus', 'remoteWatchLogs', 'remoteWatchStop', 'remoteWatchUninstall', 'remoteWatchRecords']) {
    check(`D1 ShellApi 含 ${m}`, typesSrc.includes(`${m}(`), 'types 缺');
    check(`D2 preload 暴露 ${m}`, preloadSrc.includes(`${m}:`), 'preload 缺');
  }
  for (const ch of ['remote:watch:install', 'remote:watch:status', 'remote:watch:logs', 'remote:watch:stop', 'remote:watch:uninstall', 'remote:watch:records']) {
    check(`D3 ipc 注册 ${ch}`, ipcSrc.includes(`'${ch}'`), `ipc 缺 ${ch}`);
  }
  check('D4 有 RemoteWatchRecord 类型', typesSrc.includes('interface RemoteWatchRecord'), 'types 缺');
  check('D5 远端页有安装入口', remoteSrc.includes('常驻监控'), 'Remote.tsx 缺入口');
  check('D6 远端页有状态/日志/停止/卸载',
    remoteSrc.includes('remoteWatchStatus') && remoteSrc.includes('remoteWatchLogs')
    && remoteSrc.includes('remoteWatchStop') && remoteSrc.includes('remoteWatchUninstall'), 'Remote.tsx 操作不全');
  check('D7 初始化远端监控记录', indexSrc.includes('initRemoteWatch'), 'index.ts 未初始化');
  check('D8 桌面端有心跳（在场抑制）',
    indexSrc.includes('touchWatchPresent'), 'index.ts 未写心跳');

  // 安全
  check('D9 配置里含密钥 → 文件权限 600',
    watchSrc.includes('chmod 600'), '配置文件权限不是 600');
  check('D10 webhook 密钥不写进日志',
    !/log\(.*secret/i.test(watchSrc) && !/echo.*\$secret.*>>"?\$LOG/.test(watchSrc),
    '可能把密钥写进日志');
  check('D11 卸载会删远端文件',
    watchSrc.includes('nb-watch.conf') && watchSrc.includes('rm -f'), '卸载没删文件');
  check('D12 脚本不监听任何端口',
    // 收紧匹配：只抓真正的「起个服务监听」写法。
    // 原正则里的裸 "serve" 会误伤注释里提到的上游函数名 observe_layers_prefer。
    !/(^|[\s'"])nc\s+-l\b|\bserve\s+[0-9]|python\s+-m\s+http\.server/.test(watchSrc),
    'watch 不该监听端口');
  check('D13 心跳只对密钥认证的档案生效',
    indexSrc.includes("authMethod !== 'key'"), '心跳未限制认证方式');
}

console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
