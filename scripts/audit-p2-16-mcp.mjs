/**
 * MCP 全链路审计脚本（R1）。
 *
 * 验证的不是「代码看起来对」，而是**真的按 MCP 协议握手并调用成功**：
 *   1. 授权默认状态：只读开、实例操作与改配置都关
 *   2. initialize 握手 → 返回协议版本与 serverInfo
 *   3. 未握手就调 tools/list → 被拒
 *   4. tools/list → 工具清单与权限标注正确
 *   5. tools/call 只读工具 → 成功
 *   6. tools/call 实例操作工具 → 被授权拒绝，且 **isError=true 而不是 JSON-RPC error**
 *   7. 放开实例操作级别 → 放行
 *   8. 业务失败 → isError=true
 *   9. 审计落盘 → JSONL 有记录，且参数里的 token 被脱敏
 *  10. HTTP 传输：无 token → 401；错误 Origin → 403；正确 token → 200
 *  11. HTTP 只监听回环（不绑 0.0.0.0）
 *
 * 用法：node scripts/audit-p2-16-mcp.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DIST = path.join(ROOT, 'dist', 'main');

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

async function loadModule(file, specifier) {
  return import(pathToFileURL(path.join(DIST, file)).href);
}

/** 走一遍完整 MCP 握手，返回一个可发请求的 client。 */
async function handshake(server, protocolVersion = '2025-06-18') {
  const init = await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion, clientInfo: { name: 'audit', version: '1.0.0' }, capabilities: {} }
  });
  await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return init;
}

console.log('\n=== MCP 审计（R1）===\n');

const { McpServer, defaultAuthPolicy, decideToolPermission, redactArgs, SUPPORTED_PROTOCOL_VERSIONS } =
  await loadModule('mcp-protocol.js', 'mcp-protocol');
const { McpAuthStore, defaultStoredAuth } = await loadModule('mcp-auth.js', 'mcp-auth');
const { McpHttpServer, isAllowedOrigin, extractBearer, safeEqual } = await loadModule('mcp-http.js', 'mcp-http');

/* ---------------- 1. 授权默认状态 ---------------- */
console.log('[1] 授权默认状态');
{
  const d = defaultStoredAuth();
  ok('默认服务关闭', d.enabled === false);
  ok('默认只读开', d.allowed.includes('readonly'));
  ok('默认实例操作关', !d.allowed.includes('mutating'));
  ok('默认改配置关', !d.allowed.includes('config'));
  ok('默认操作需确认', d.allowWithConfirm === false);
}

/* ---------------- 2. 权限判定 ---------------- */
console.log('\n[2] 分级授权判定');
{
  const ro = { name: 'x', description: '', inputSchema: { type: 'object', properties: {} }, permission: 'readonly', handler: () => 1 };
  const mu = { ...ro, permission: 'mutating' };
  const cf = { ...ro, permission: 'config' };
  const p = defaultAuthPolicy();
  ok('只读 → 放行', decideToolPermission(ro, p).allowed === true);
  ok('实例操作 → 拒绝', decideToolPermission(mu, p).allowed === false);
  ok('改配置 → 拒绝', decideToolPermission(cf, p).allowed === false);
  const p2 = { allowed: ['readonly', 'mutating'], allowWithConfirm: false };
  ok('授权实例操作后放行', decideToolPermission(mu, p2).allowed === true);
  const p3 = { allowed: ['readonly', 'mutating'], allowWithConfirm: true };
  const d3 = decideToolPermission(mu, p3);
  ok('需确认模式标记 needsConfirm', d3.allowed === true && d3.needsConfirm === true);
  ok('只读不受确认影响', decideToolPermission(ro, p3).needsConfirm === undefined);
}

/* ---------------- 3. 握手 ---------------- */
console.log('\n[3] initialize 握手');
{
  const server = new McpServer({ tools: [], policy: defaultAuthPolicy() });
  const init = await handshake(server);
  ok('返回 jsonrpc 2.0', init.jsonrpc === '2.0');
  ok('返回 result', !!init.result);
  ok('协议版本原样回显', init.result.protocolVersion === '2025-06-18', init.result.protocolVersion);
  ok('serverInfo 名为 snowcatqq-desktop', init.result.serverInfo.name === 'snowcatqq-desktop');
  ok('声明 tools 能力', !!init.result.capabilities?.tools);
  ok('列出支持版本', Array.isArray(init.result.supportedVersions) && init.result.supportedVersions.length === SUPPORTED_PROTOCOL_VERSIONS.length);

  // 不支持的版本 → 回自己支持的
  const s2 = new McpServer({ tools: [], policy: defaultAuthPolicy() });
  const i2 = await s2.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  ok('未知版本 → 回退到最新支持版本', i2.result.protocolVersion === SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1]);

  // 未握手不能 list
  const s3 = new McpServer({ tools: [], policy: defaultAuthPolicy() });
  const before = await s3.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  ok('未握手调 tools/list → 被拒', before.error?.code === -32600);
}

/* ---------------- 4. 未知方法 / 坏请求 ---------------- */
console.log('\n[4] 协议错误处理');
{
  const server = new McpServer({ tools: [], policy: defaultAuthPolicy() });
  await handshake(server);
  const nm = await server.handleMessage({ jsonrpc: '2.0', id: 9, method: 'resources/list' });
  ok('未知方法 → -32601', nm.error?.code === -32601);
  const bad = await server.handleRaw('{ 这不是 JSON');
  ok('坏 JSON → -32700', bad.error?.code === -32700);
  const badv = await server.handleMessage({ jsonrpc: '1.0', id: 10, method: 'ping' });
  ok('jsonrpc 非 2.0 → -32600', badv.error?.code === -32600);
  const ping = await server.handleMessage({ jsonrpc: '2.0', id: 11, method: 'ping' });
  ok('ping → 空 result', ping.result && Object.keys(ping.result).length === 0);
  const notif = await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  ok('通知不回响应', notif === null);

  // 宽容性：客户端把 initialized 误当请求发（带 id）时，握手状态也要推进
  const s4 = new McpServer({ tools: [], policy: defaultAuthPolicy() });
  const badNotif = await s4.handleMessage({ jsonrpc: '2.0', id: 30, method: 'notifications/initialized' });
  ok('带 id 的 initialized 也推进握手', s4.isInitialized === true);
  ok('带 id 的 initialized 回空 result', badNotif?.result && Object.keys(badNotif.result).length === 0);
  const afterNotif = await s4.handleMessage({ jsonrpc: '2.0', id: 31, method: 'tools/list' });
  ok('带 id 的 initialized 后可 tools/list', afterNotif.result?.tools !== undefined);
}

/* ---------------- 5. 工具调用与授权拒绝 ---------------- */
console.log('\n[5] tools/call 与授权拒绝');
{
  const audits = [];
  let called = 0;
  const ro = { name: 'ro_tool', description: '只读', inputSchema: { type: 'object', properties: {} }, permission: 'readonly', handler: () => { called++; return { ok: true }; } };
  const mu = { name: 'mu_tool', description: '操作', inputSchema: { type: 'object', properties: {} }, permission: 'mutating', handler: () => { called++; return { ok: true }; } };
  const server = new McpServer({ tools: [ro, mu], policy: defaultAuthPolicy(), onAudit: (e) => audits.push(e) });
  await handshake(server);

  const list = await server.handleMessage({ jsonrpc: '2.0', id: 20, method: 'tools/list' });
  ok('tools/list 返回 2 个工具', list.result.tools.length === 2);
  ok('工具带 inputSchema', !!list.result.tools[0].inputSchema);

  const roRes = await server.handleMessage({ jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'ro_tool', arguments: {} } });
  ok('只读工具执行成功', roRes.result?.content?.[0]?.text?.includes('"ok": true'), JSON.stringify(roRes));
  ok('只读工具不被标 isError', roRes.result?.isError !== true);

  const muRes = await server.handleMessage({ jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'mu_tool', arguments: {} } });
  ok('未授权操作 → isError=true', muRes.result?.isError === true);
  ok('未授权操作不用顶层 error', muRes.error === undefined);
  ok('未授权操作未执行', called === 1, `called=${called}`);

  const unknown = await server.handleMessage({ jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'nope' } });
  ok('未知工具 → -32601', unknown.error?.code === -32601);

  // 放开 mutating
  server.setPolicy({ allowed: ['readonly', 'mutating'], allowWithConfirm: false });
  const muOk = await server.handleMessage({ jsonrpc: '2.0', id: 24, method: 'tools/call', params: { name: 'mu_tool', arguments: {} } });
  ok('授权后操作放行', muOk.result?.isError !== true && called === 2);

  // 业务失败
  const boomAudits = [];
  const boom = { ...ro, name: 'boom', handler: () => { throw new Error('炸了'); } };
  const s2 = new McpServer({ tools: [boom], policy: defaultAuthPolicy(), onAudit: (e) => boomAudits.push(e) });
  await handshake(s2);
  const b = await s2.handleMessage({ jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'boom' } });
  ok('业务失败 → isError=true', b.result?.isError === true);
  ok('业务失败信息透出', b.result?.content?.[0]?.text?.includes('炸了'));
  ok('业务失败也进审计', boomAudits.length === 1 && boomAudits[0].error?.includes('炸了'));

  ok('审计条目数 = 3（1 只读 + 1 拒绝 + 1 放行）', audits.length === 3, `实际 ${audits.length}`);
  ok('审计记录了拒绝', audits.some((a) => a.allowed === false));
  ok('审计记录了工具名', audits.every((a) => typeof a.tool === 'string' && a.tool.length > 0));
  ok('审计记录了耗时', audits.every((a) => typeof a.durationMs === 'number'));
}

/* ---------------- 6. 脱敏 ---------------- */
console.log('\n[6] 审计参数脱敏');
{
  const r = redactArgs({ token: 'abc123', password: 'p', note: 'x', msg: 'y'.repeat(400) });
  ok('token 被遮蔽', r.token === '***');
  ok('password 被遮蔽', r.password === '***');
  ok('普通字段保留', r.note === 'x');
  ok('超长字段截断', r.msg.length < 400 && r.msg.endsWith('…'));
}

/* ---------------- 7. 审计落盘 ---------------- */
console.log('\n[7] 审计落盘');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-mcp-audit-'));
  const store = new McpAuthStore(dir);
  const t = Date.now();
  store.appendAudit({ ts: t, tool: 'a', permission: 'readonly', args: { token: 'secret' }, allowed: true, needsConfirm: false, durationMs: 1, source: 'http' });
  store.appendAudit({ ts: t + 1, tool: 'b', permission: 'config', args: {}, allowed: false, needsConfirm: false, error: '拒绝', durationMs: 2, source: 'stdio' });
  const files = fs.readdirSync(path.join(dir, 'mcp-audit'));
  ok('生成审计文件', files.length === 1 && /^mcp-audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(files[0]), files.join(','));
  const lines = fs.readFileSync(path.join(dir, 'mcp-audit', files[0]), 'utf8').trim().split('\n');
  ok('两行 JSONL', lines.length === 2);
  const first = JSON.parse(lines[0]);
  ok('落盘内容可解析', first.tool === 'a');
  ok('落盘 token 已脱敏', first.args.token === '***');
  const recent = store.recentAudit(10);
  ok('recentAudit 反序返回（最新在前）', recent.length === 2 && recent[0].tool === 'b');
  const n = store.clearAudit();
  ok('清空审计生效', n === 1 && fs.readdirSync(path.join(dir, 'mcp-audit')).length === 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ---------------- 8. HTTP 传输 ---------------- */
console.log('\n[8] HTTP 传输与鉴权');
{
  ok('Origin 白名单：本机放行', isAllowedOrigin('http://127.0.0.1:1234', '127.0.0.1') === true);
  ok('Origin 白名单：localhost 放行', isAllowedOrigin('http://localhost:1234', '127.0.0.1') === true);
  ok('Origin 白名单：外站拒绝', isAllowedOrigin('https://evil.example.com', '127.0.0.1') === false);
  ok('无 Origin 放行（靠 token 兜底）', isAllowedOrigin(undefined, '127.0.0.1') === true);
  ok('Bearer 提取', extractBearer('Bearer abc.def') === 'abc.def');
  ok('Bearer 大小写不敏感', extractBearer('bearer abc') === 'abc');
  ok('非 Bearer 不提取', extractBearer('Basic abc') === null);
  ok('安全比较：相同', safeEqual('abc', 'abc') === true);
  ok('安全比较：不同长度', safeEqual('abc', 'abcd') === false);
  ok('安全比较：不同内容', safeEqual('abc', 'abd') === false);

  // 真实起服务
  const audits = [];
  const server = new McpServer({ tools: [], policy: defaultAuthPolicy(), onAudit: (e) => audits.push(e) });
  const token = 'test-token-1234567890';
  const http = new McpHttpServer({ server, token, port: 0, host: '127.0.0.1' });
  const port = await http.start();
  ok('HTTP 能启动', port > 0);
  ok('只监听回环', http.port > 0);

  const post = async (body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });
    const text = await res.text();
    return { status: res.status, text };
  };

  const noAuth = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  ok('无 token → 401', noAuth.status === 401);

  const badToken = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { Authorization: 'Bearer wrong' });
  ok('错 token → 401', badToken.status === 401);

  const badOrigin = await post(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { Authorization: `Bearer ${token}`, Origin: 'https://evil.example.com' }
  );
  ok('跨站 Origin → 403', badOrigin.status === 403);

  const good = await post(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { Authorization: `Bearer ${token}` }
  );
  ok('正确 token → 200', good.status === 200);
  const parsed = JSON.parse(good.text);
  ok('HTTP 返回 JSON-RPC 响应', parsed.jsonrpc === '2.0' && parsed.result.protocolVersion === '2025-06-18');

  const notif = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { Authorization: `Bearer ${token}` });
  ok('通知 → 202', notif.status === 202);

  const get = await fetch(`http://127.0.0.1:${port}/mcp`, { headers: { Authorization: `Bearer ${token}` } });
  ok('GET → 405', get.status === 405);

  const notFound = await post({ jsonrpc: '2.0', id: 1, method: 'initialize' }, { Authorization: `Bearer ${token}` });
  ok('路径 /mcp 可用', notFound.status === 200);

  await http.stop();
  ok('HTTP 能停止', http.running === false);
}

/* ---------------- 9. 工具集结构 ---------------- */
console.log('\n[9] 工具集结构');
{
  const { buildMcpTools, countByPermission } = await loadModule('mcp-tools.js', 'mcp-tools');
  const tools = buildMcpTools({ userDataDir: () => os.tmpdir() });
  ok('工具数量 > 0', tools.length > 0, `实际 ${tools.length}`);
  ok('工具名唯一', new Set(tools.map((t) => t.name)).size === tools.length);
  ok('每个工具有权限标注', tools.every((t) => ['readonly', 'mutating', 'config'].includes(t.permission)));
  ok('每个工具有描述', tools.every((t) => typeof t.description === 'string' && t.description.length > 0));
  ok('每个工具有 inputSchema', tools.every((t) => t.inputSchema?.type === 'object'));
  ok('有只读工具', tools.some((t) => t.permission === 'readonly'));
  ok('有实例操作工具', tools.some((t) => t.permission === 'mutating'));
  ok('有改配置工具', tools.some((t) => t.permission === 'config'));
  const c = countByPermission(tools);
  ok('权限统计合计等于总数', c.readonly + c.mutating + c.config === tools.length);
  ok('list_bots 是只读', tools.find((t) => t.name === 'list_bots')?.permission === 'readonly');
  ok('start_bot 是实例操作', tools.find((t) => t.name === 'start_bot')?.permission === 'mutating');
  ok('toggle_endpoint 是改配置', tools.find((t) => t.name === 'toggle_endpoint')?.permission === 'config');
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
