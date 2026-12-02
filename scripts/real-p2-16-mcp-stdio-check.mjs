/**
 * MCP stdio 形态真机验证（R1）。
 *
 * ## 为什么这么绕
 * 打包后的 exe 是 **GUI 子系统**（PE Subsystem = 2），
 * 这种程序在 Windows 上**没有可用的 stdout**：
 * 父进程就算重定向了管道，Electron 也不会往那里写。
 * 实测 `exe --mcp-stdio` 能起进程、stderr 有日志，但 stdout 永远没响应。
 *
 * ## 可行的终局形态（终端用户零依赖）
 * 让 exe 退回 **Electron 的 node 模式**：
 * `ELECTRON_RUN_AS_NODE=1` + 指向 asar 内的 `dist/main/mcp-stdio.js`
 * 这样 stdout 恢复，而用户**不需要另外装 Node**。
 *
 * 本脚本就按这个形态验证：spawn → 握手 → tools/list → 只读调用 → 越权拒绝 → 退出。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';

const APP_DIR = 'Q:\\机器人\\SnowCatQQ-Desktop-win-x64';
const APP_EXE = path.join(APP_DIR, 'SnowCatQQ Desktop.exe');
const ASAR_ENTRY = path.join(APP_DIR, 'resources', 'app.asar', 'dist', 'main', 'mcp-stdio.js');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };

const child = spawn(APP_EXE, [ASAR_ENTRY], { env, stdio: ['pipe', 'pipe', 'pipe'] });

let outBuf = '';
const responses = [];
child.stdout.setEncoding('utf8');
child.stdout.on('data', (c) => {
  outBuf += c;
  let i;
  while ((i = outBuf.indexOf('\n')) >= 0) {
    const line = outBuf.slice(0, i).trim();
    outBuf = outBuf.slice(i + 1);
    if (line) {
      try { responses.push(JSON.parse(line)); } catch { responses.push({ raw: line }); }
    }
  }
});
let stderrBuf = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', (c) => { stderrBuf += c; });

const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n=== MCP stdio 真机验证（R1）===\n');
console.log('[1] 拉起子进程（Electron node 模式）');
ok('进程已启动', child.pid > 0, `pid=${child.pid}`);
await sleep(3500);
ok('stderr 有就绪日志', stderrBuf.includes('MCP stdio 已就绪'), stderrBuf.slice(0, 300));

console.log('\n[2] 握手与工具调用');
send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'stdio-check', version: '1.0.0' } } });
await sleep(1500);
const init = responses.find((r) => r.id === 1);
ok('收到 initialize 响应', !!init, `responses=${JSON.stringify(responses).slice(0, 300)}`);
ok('serverInfo 正确', init?.result?.serverInfo?.name === 'snowcatqq-desktop');
ok('协议版本正确', init?.result?.protocolVersion === '2025-06-18', init?.result?.protocolVersion);

send({ jsonrpc: '2.0', method: 'notifications/initialized' });
await sleep(400);

send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
await sleep(1200);
const list = responses.find((r) => r.id === 2);
ok('收到 tools/list 响应', !!list);
ok('工具清单非空', Array.isArray(list?.result?.tools) && list.result.tools.length > 0, `count=${list?.result?.tools?.length}`);
console.log(`  工具数：${list?.result?.tools?.length ?? 0}`);

send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_bots', arguments: {} } });
await sleep(1500);
const call = responses.find((r) => r.id === 3);
ok('收到 tools/call 响应', !!call, JSON.stringify(responses).slice(0, 300));
ok('只读工具调用成功', call?.result?.isError !== true, JSON.stringify(call ?? {}).slice(0, 200));

send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'start_bot', arguments: { botId: 'nope' } } });
await sleep(1200);
const denied = responses.find((r) => r.id === 4);
ok('越权操作被拒', denied?.result?.isError === true, JSON.stringify(denied ?? {}).slice(0, 200));

console.log('\n[3] 退出');
child.stdin.end();
await sleep(2000);
ok('stdin 关闭后进程退出', child.exitCode !== null, `exitCode=${child.exitCode}`);
try { child.kill(); } catch { /* 忽略 */ }

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  console.log('stderr 片段：' + stderrBuf.slice(0, 600));
  process.exit(1);
}
