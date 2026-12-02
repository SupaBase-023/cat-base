/**
 * MCP 真机验证脚本（R1）。
 *
 * 审计脚本（audit-p2-16-mcp.mjs）测的是**协议实现本身**；
 * 这个脚本测的是**装好的应用真跑起来能不能被外部 AI 客户端连上**。
 *
 * 流程：
 *   1. 备份并预置 userData 下的 mcp-auth.json（enabled=true + 固定 token）
 *   2. 启动打包好的 SnowCatQQ Desktop
 *   3. 轮询等待 MCP HTTP 端口起来
 *   4. 用**真实 MCP 客户端流程**（initialize → notifications/initialized → tools/list → tools/call）连上去
 *   5. 校验：握手成功 / 工具清单非空 / 只读工具能调 / 越权工具被拒 / 审计文件落盘
 *   6. 关掉应用，恢复原授权配置
 *
 * 用法：node scripts/real-p2-16-mcp-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const APP_DIR = 'Q:\\机器人\\SnowCatQQ-Desktop-win-x64';
const APP_EXE = path.join(APP_DIR, 'SnowCatQQ Desktop.exe');
const USER_DATA = path.join(process.env.APPDATA ?? '', 'snowcatqq-desktop');
const AUTH_FILE = path.join(USER_DATA, 'mcp-auth.json');
const AUDIT_DIR = path.join(USER_DATA, 'mcp-audit');
const PORT = 17571;
const TOKEN = 'real-check-token-0123456789abcdef';

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    failures.push(`${name}${extra ? ' :: ' + extra : ''}`);
    console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n=== MCP 真机验证（R1）===\n');

/* ---------------- 前置检查 ---------------- */
console.log('[0] 前置检查');
ok('应用存在', fs.existsSync(APP_EXE), APP_EXE);
if (!fs.existsSync(APP_EXE)) {
  console.log('\n应用不存在，无法真机验证。\n');
  process.exit(1);
}

/* ---------------- 备份并预置授权 ---------------- */
console.log('\n[1] 预置授权配置');
let backup = null;
try {
  backup = fs.readFileSync(AUTH_FILE);
  console.log('  已备份原授权配置');
} catch {
  console.log('  无原授权配置（首次验证）');
}
fs.mkdirSync(USER_DATA, { recursive: true });
fs.writeFileSync(
  AUTH_FILE,
  JSON.stringify(
    { allowed: ['readonly'], allowWithConfirm: false, enabled: true, token: TOKEN, port: PORT },
    null,
    2
  ),
  'utf8'
);
ok('已写入启用状态的授权配置', true);

/* ---------------- 启动应用 ---------------- */
console.log('\n[2] 启动应用');
let child = null;
/**
 * 必须清掉 ELECTRON_RUN_AS_NODE。
 *
 * 带这个变量启动，Electron 会退化成纯 Node 进程：
 * `app` 是 undefined，窗口不出现，进程静默退出。
 *
 * 注意：这台机器上它是**当前 shell 继承**的，不是系统级持久变量
 * （用户级 / 机器级都是空的），所以用户从资源管理器双击启动不受影响。
 * 这里清掉只是为了让脚本能正常驱动应用。
 */
const appEnv = { ...process.env };
delete appEnv.ELECTRON_RUN_AS_NODE;
try {
  child = spawn(APP_EXE, [], { detached: false, stdio: 'ignore', env: appEnv });
  ok('应用进程已拉起', child.pid > 0, `pid=${child.pid}`);
} catch (err) {
  ok('应用进程已拉起', false, err.message);
}

const cleanup = () => {
  try {
    if (backup) fs.writeFileSync(AUTH_FILE, backup);
    else if (fs.existsSync(AUTH_FILE)) fs.unlinkSync(AUTH_FILE);
  } catch {
    /* 忽略 */
  }
  try {
    if (child && !child.killed) child.kill();
  } catch {
    /* 忽略 */
  }
};
process.on('exit', cleanup);

/* ---------------- 等待端口 ---------------- */
console.log('\n[3] 等待 MCP 端口');
let reachable = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
    });
    if (res.status === 200) {
      reachable = true;
      console.log(`  端口就绪（第 ${i + 1} 秒）`);
      break;
    }
  } catch {
    /* 还没起来 */
  }
}
ok('MCP HTTP 端口可达', reachable, `127.0.0.1:${PORT}`);
if (!reachable) {
  cleanup();
  console.log('\n端口未就绪，真机验证失败。\n');
  process.exit(1);
}

/* ---------------- 真实 MCP 客户端流程 ---------------- */
console.log('\n[4] 真实 MCP 客户端握手与调用');

let rpcId = 0;
async function rpc(method, params) {
  rpcId++;
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params })
  });
  const text = await res.text();
  if (!text) return { status: res.status, body: null };
  return { status: res.status, body: JSON.parse(text) };
}

/** 发通知（**不带 id**）—— 规范里 initialized 是通知，服务端不回响应体。 */
async function notify(method, params) {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', method, params })
  });
  return { status: res.status, body: (await res.text()) || null };
}

const init = await rpc('initialize', {
  protocolVersion: '2025-06-18',
  clientInfo: { name: 'real-check', version: '1.0.0' },
  capabilities: {}
});
ok('initialize 返回 200', init.status === 200);
ok('initialize 返回 serverInfo', init.body?.result?.serverInfo?.name === 'snowcatqq-desktop', JSON.stringify(init.body).slice(0, 200));
ok('协议版本协商成功', typeof init.body?.result?.protocolVersion === 'string');

const notif = await notify('notifications/initialized', {});
ok('initialized 通知返回 202', notif.status === 202, String(notif.status));

const list = await rpc('tools/list', {});
ok('tools/list 返回工具清单', Array.isArray(list.body?.result?.tools) && list.body.result.tools.length > 0);
const tools = list.body?.result?.tools ?? [];
console.log(`  工具数：${tools.length}`);
ok('工具名唯一', new Set(tools.map((t) => t.name)).size === tools.length);
ok('每个工具有 inputSchema', tools.every((t) => t.inputSchema?.type === 'object'));

const listBots = await rpc('tools/call', { name: 'list_bots', arguments: {} });
ok('只读工具 list_bots 调用成功', listBots.body?.result?.isError !== true, JSON.stringify(listBots.body).slice(0, 200));
ok('list_bots 返回 bots 数组', Array.isArray(listBots.body?.result?.structuredContent?.bots));

const startBot = await rpc('tools/call', { name: 'start_bot', arguments: { botId: 'nonexistent-real-check' } });
ok('越权操作被拒（isError=true）', startBot.body?.result?.isError === true, JSON.stringify(startBot.body).slice(0, 200));
ok('越权操作不是协议层 error', startBot.body?.error === undefined);

const missingTool = await rpc('tools/call', { name: 'no_such_tool', arguments: {} });
ok('未知工具 → -32601', missingTool.body?.error?.code === -32601);

/* ---------------- 审计落盘 ---------------- */
console.log('\n[5] 审计落盘');
await sleep(800);
let auditFiles = [];
try {
  auditFiles = fs.readdirSync(AUDIT_DIR).filter((f) => /^mcp-audit-.*\.jsonl$/.test(f));
} catch {
  /* 目录不存在 */
}
ok('生成审计文件', auditFiles.length > 0, AUDIT_DIR);
if (auditFiles.length > 0) {
  const lines = fs
    .readFileSync(path.join(AUDIT_DIR, auditFiles[0]), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean);
  ok('审计有记录', lines.length >= 2, `${lines.length} 行`);
  const entries = lines.map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  });
  ok('审计记录可解析', entries.every(Boolean));
  ok('审计含 list_bots 调用', entries.some((e) => e?.tool === 'list_bots'));
  ok('审计记录了拒绝的 start_bot', entries.some((e) => e?.tool === 'start_bot' && e?.allowed === false));
  ok('审计记录了来源 http', entries.some((e) => e?.source === 'http'));
}

/* ---------------- 鉴权边界 ---------------- */
console.log('\n[6] 鉴权边界');
const noAuth = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
});
ok('无 token → 401', noAuth.status === 401, String(noAuth.status));

const badOrigin = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, Origin: 'https://evil.example.com' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
});
ok('跨站 Origin → 403', badOrigin.status === 403, String(badOrigin.status));

cleanup();
console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
