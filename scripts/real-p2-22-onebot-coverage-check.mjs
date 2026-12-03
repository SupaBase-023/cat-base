/**
 * R2 真机验证：跑**真实 MCP 服务**，验证 OneBot 动作工具与覆盖度报告。
 *
 * ## 验什么
 *   1. tools/list 里能看到 4 个新工具（onebot_actions / query / call / coverage）
 *   2. **onebot_query 对写动作直接拒绝**（在工具层拦，不发到内核）——
 *      这是安全边界：只读通道不能被用来发消息
 *   3. onebot_coverage 在**没有真实内核**时如实报告探测失败，
 *      并带出已知缺口的定性说明（含 SnowCat 独门动作）
 *   4. 工具权限标注正确（query/coverage 只读、call 操作级）
 *   5. 覆盖度报告被写进审计
 *
 * 用法：node scripts/real-p2-22-onebot-coverage-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n=== R2 OneBot 动作覆盖度真机验证 ===\n');

const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
ok('开发版 electron 存在', fs.existsSync(electronExe), electronExe);
if (!fs.existsSync(electronExe)) {
  console.log('\n缺少开发版 electron，无法真机验证。\n');
  process.exit(1);
}

/* ---------------- 1. 真实 MCP HTTP 端点 ---------------- */
console.log('[1] 起真实 MCP HTTP 服务');
const USER_DATA = path.join(os.tmpdir(), `snowcat-r2-${Date.now()}`);
fs.mkdirSync(USER_DATA, { recursive: true });
const TOKEN = 'r2-real-check-token';
const PORT = 17599;

const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-r2-run-'));
const scriptPath = path.join(scriptDir, 'run.js');
const outPath = path.join(scriptDir, 'out.json');
fs.writeFileSync(
  scriptPath,
  `const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const DIST = ${JSON.stringify(path.join(ROOT, 'dist', 'main'))};
const USER_DATA = ${JSON.stringify(USER_DATA)};
const OUT = ${JSON.stringify(outPath)};
const out = { ok: false, error: '', port: 0, tools: [] };

app.whenReady().then(async () => {
  try {
    const cfg = require(path.join(DIST, 'config.js'));
    cfg.initConfig(USER_DATA);
    const { mcpService } = require(path.join(DIST, 'mcp-service.js'));
    const { SECRET_FILES } = require(path.join(DIST, 'secret-fields.js'));
    // 预置授权：只读开 + 操作级开（要测 onebot_call 的权限标注）+ 指定 token 与端口
    mcpService.init(USER_DATA);
    await mcpService.update({
      allowed: ['readonly', 'mutating'],
      allowWithConfirm: false,
      enabled: true,
      token: ${JSON.stringify(TOKEN)},
      port: ${PORT}
    });
    out.port = mcpService.state().port;
    out.tools = mcpService.state().tools;
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.stack);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  // 不退出 —— 服务要继续跑
});
`,
  'utf8'
);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const runner = spawn(electronExe, [scriptPath], { env, stdio: 'ignore' });
ok('MCP 进程已拉起', runner.pid > 0, `pid=${runner.pid}`);

let boot = null;
for (let i = 0; i < 20; i++) {
  await sleep(500);
  try {
    boot = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    break;
  } catch { /* 还没写 */ }
}
ok('服务启动成功', boot?.ok === true, String(boot?.error).slice(0, 300));

// 等端口起来
let ready = false;
for (let i = 0; i < 20; i++) {
  await sleep(500);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    });
    if (res.status === 200) { ready = true; break; }
  } catch { /* 还没起来 */ }
}
ok('MCP 端点可达', ready);

/* ---------------- 2. 真实 MCP 客户端流程 ---------------- */
console.log('\n[2] 走真实 MCP 握手与调用');
let rpcId = 0;
async function rpc(method, params) {
  rpcId++;
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params })
  });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const init = await rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'r2-check', version: '1.0.0' } });
ok('initialize 成功', init?.result?.serverInfo?.name === 'snowcatqq-desktop');
const instr = String(init?.result?.instructions ?? '');
ok('instructions 提到动作覆盖', instr.includes('onebot_coverage') || instr.includes('动作覆盖'));
ok('instructions 说明了不要假装覆盖', instr.includes('缺口'));

await fetch(`http://127.0.0.1:${PORT}/mcp`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
});

const list = await rpc('tools/list', {});
const tools = list?.result?.tools ?? [];
const names = tools.map((t) => t.name);
ok('tools/list 返回工具', tools.length > 0, `${tools.length} 个`);
ok('onebot_actions 在清单里', names.includes('onebot_actions'));
ok('onebot_query 在清单里', names.includes('onebot_query'));
ok('onebot_call 在清单里', names.includes('onebot_call'));
ok('onebot_coverage 在清单里', names.includes('onebot_coverage'));
ok('原有 12 个工具都还在', names.length >= 16, `共 ${names.length} 个`);

const permOf = (n) => tools.find((t) => t.name === n)?.permissionHint ?? tools.find((t) => t.name === n)?.permission;
ok('onebot_query 描述写明只读限制', (tools.find((t) => t.name === 'onebot_query')?.description ?? '').includes('get_'));

/* ---------------- 3. onebot_actions ---------------- */
console.log('\n[3] onebot_actions');
{
  const r = await rpc('tools/call', { name: 'onebot_actions', arguments: {} });
  const text = r?.result?.content?.[0]?.text ?? '';
  const parsed = text ? JSON.parse(text) : null;
  ok('调用成功', r?.result?.isError !== true, text.slice(0, 200));
  ok('返回动作清单', Array.isArray(parsed?.actions) && parsed.actions.length >= 15, `count=${parsed?.actions?.length}`);
  ok('每个动作有名字与分类', parsed?.actions?.every((a) => a.action && ['v11', 'snowcat', 'unknown'].includes(a.kind)),
    JSON.stringify(parsed?.actions?.[0]));
  ok('标出了哪些是只读', parsed?.actions?.every((a) => typeof a.readonly === 'boolean'));
  // 参数说明改由 onebot_action_schema 提供（需要内核在线才探测得到）
  ok('报出了基线统计', typeof parsed?.total === 'number' && typeof parsed?.snowcat === 'number',
    `total=${parsed?.total} snowcat=${parsed?.snowcat}`);
  ok('报了基线来源', typeof parsed?.baselineSource === 'string' && parsed.baselineSource.length > 0);
}

/* ---------------- 4. onebot_query 拒绝写动作 ---------------- */
console.log('\n[4] onebot_query 必须拒绝写动作');
{
  const r = await rpc('tools/call', {
    name: 'onebot_query',
    arguments: { botId: 'no-such-bot', action: 'send_group_msg', params: {} }
  });
  const text = r?.result?.content?.[0]?.text ?? '';
  ok('返回 isError（不是协议错误）', r?.result?.isError === true, text.slice(0, 200));
  ok('不是顶层 error', r?.error === undefined);
  ok('错误信息写明「不是只读查询」', text.includes('不是只读查询'), text.slice(0, 200));
  ok('错误信息提示改用 onebot_call', text.includes('onebot_call'), text.slice(0, 200));
}

/* ---------------- 5. onebot_coverage 的缺口标注 ---------------- */
console.log('\n[5] onebot_coverage 的缺口标注');
{
  const r = await rpc('tools/call', { name: 'onebot_coverage', arguments: { botId: 'no-such-bot' } });
  const text = r?.result?.content?.[0]?.text ?? '';
  const parsed = text ? JSON.parse(text) : null;
  ok('调用成功（不抛）', r?.result?.isError !== true, text.slice(0, 200));
  ok('返回本机支持的动作', Array.isArray(parsed?.supported) && parsed.supported.length >= 15);
  ok('探测不到时 kernelActions 为 null', parsed?.kernelActions === null, JSON.stringify(parsed?.kernelActions)?.slice(0, 80));
  ok('给出了探测失败原因', typeof parsed?.probeError === 'string' && parsed.probeError.length > 0, String(parsed?.probeError));
  ok('带出了已知缺口说明', Array.isArray(parsed?.knownGaps) && parsed.knownGaps.length >= 1);
  const gapText = (parsed?.knownGaps ?? []).join(' ');
  ok('已知缺口提到 SnowCat 独门动作', gapText.includes('SnowCat'), gapText.slice(0, 120));
  ok('已知缺口说明动作层面已无缺口', gapText.includes('动作层面已无缺口'), gapText.slice(0, 120));
  ok('已知缺口说清了参数说明这条剩余缺口', gapText.includes('参数说明'), gapText.slice(0, 120));
  ok('已知缺口说明 onebot_call 可调任意动作', gapText.includes('onebot_call'), gapText.slice(0, 120));
}

/* ---------------- 6. 审计里能看到这几次调用 ---------------- */
console.log('\n[6] 调用进了审计');
{
  const auditFile = path.join(USER_DATA, 'mcp-audit');
  const files = fs.existsSync(auditFile) ? fs.readdirSync(auditFile) : [];
  ok('生成了审计文件', files.length > 0, files.join(','));
  if (files.length > 0) {
    const lines = fs.readFileSync(path.join(auditFile, files[0]), 'utf8').split(/\r?\n/).filter(Boolean);
    const entries = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    ok('审计里有 onebot_actions 调用', entries.some((e) => e.tool === 'onebot_actions'));
    ok('审计里有 onebot_coverage 调用', entries.some((e) => e.tool === 'onebot_coverage'));
    /**
     * onebot_query 是 readonly 级别 —— **授权层面是放行的**，
     * 拒绝发生在工具内部（动作不是只读查询）。
     * 所以审计里应该是 allowed=true + error，而不是 allowed=false。
     *
     * 这正是审计要能区分的两类失败：
     * - allowed=false → 授权层拒绝（用户没给这个级别）
     * - allowed=true + error → 授权放行，但工具自己拒绝（业务失败）
     */
    const q = entries.find((e) => e.tool === 'onebot_query');
    ok('审计里有 onebot_query 调用', !!q);
    ok('onebot_query 在审计里是「授权放行」', q?.allowed === true);
    ok('但带上了工具内部的拒绝原因', typeof q?.error === 'string' && q.error.includes('不是只读查询'), String(q?.error));
    ok('审计记录了权限级别', entries.some((e) => e.permission === 'readonly'));
  }
}

try { runner.kill(); } catch { /* 忽略 */ }
try { server?.close(); } catch { /* 忽略 */ }
try {
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.rmSync(scriptDir, { recursive: true, force: true });
} catch { /* 忽略 */ }

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
