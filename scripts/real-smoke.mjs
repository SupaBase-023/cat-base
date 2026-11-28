/**
 * 真机冒烟：拉起真实内核，验证 HTTP action / SSE 两条接入点真的通。
 *
 *   node scripts/real-smoke.mjs [--root <运行时目录>] [--keep] [--uin <QQ号>]
 *
 * 这补上了 P1 文档里那条「未接真机内核验证」的已知限制：
 * 之前的全部结论都来自 mock；这条脚本会真的把内核拉起来，真的调 OneBot 接口。
 *
 * 流程：
 *   1. 以**分离**方式启动 QQ.exe（detached，父进程退出也不带走它）——
 *      否则内核会被脚本退出时一起收掉。
 *   2. 等 action 端口（onebot11 配置里的 httpServers）真的开始监听。
 *   3. 真调 OneBot action：get_status / get_login_info。
 *   4. 真连 SSE 接入点，确认能收到事件帧。
 *   5. 汇报并按需收尾（--keep 保留内核，否则按运行时目录路径精准结束它）。
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const args = process.argv.slice(2);
const argVal = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const has = (flag) => args.includes(flag);

const userData = process.env.NAPCAT_BASE_USERDATA
  ?? path.join(os.homedir(), 'AppData', 'Roaming', 'napcat-base');
const rootArg = argVal('--root', 'Q:/机器人/bot/SnowCat.Portable/SnowCat.9.9.37-54395.Shell');
const uinArg = argVal('--uin', '');
const keep = has('--keep');
const timeoutMs = Number(argVal('--timeout', '120000'));

const bots = require(path.join(project, 'dist', 'main', 'bots.js'));
bots.initBots(userData);

const runtimeRoot = path.resolve(rootArg.replace(/\//g, path.sep));
const bot = bots.listBots().find((b) => b.runtimeRoot && path.resolve(b.runtimeRoot).toLowerCase() === runtimeRoot.toLowerCase());
const uin = uinArg || bot?.uin || '2129440169';
console.log(`运行时目录：${runtimeRoot}`);
console.log(`QQ 号：${uin}`);

const cfgDir = path.join(runtimeRoot, 'config');
const onebotPath = path.join(cfgDir, `onebot11_${uin}.json`);
if (!fs.existsSync(onebotPath)) {
  console.error(`找不到内核配置：${onebotPath}`);
  process.exit(1);
}
const doc = JSON.parse(fs.readFileSync(onebotPath, 'utf8'));
const net_ = doc.network ?? {};
const httpServers = (net_.httpServers ?? []).filter((x) => x.enable !== false);
const sseServers = (net_.httpSseServers ?? []).filter((x) => x.enable !== false);
if (httpServers.length === 0) {
  console.error('配置里没有可用的 httpServers：先跑 real-ensure-endpoints.mjs 补齐。');
  process.exit(1);
}
const action = httpServers[0];
const sse = sseServers[0];
console.log(`action 接入点：http://${action.host ?? '127.0.0.1'}:${action.port}`);
console.log(`SSE 接入点：${sse ? `http://${sse.host ?? '127.0.0.1'}:${sse.port}` : '（未配置）'}`);

function probe(port, timeout = 700) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const fin = (v) => { if (done) return; done = true; try { sock.destroy(); } catch { /* ignore */ } resolve(v); };
    sock.setTimeout(timeout);
    sock.once('connect', () => fin(true));
    sock.once('timeout', () => fin(false));
    sock.once('error', () => fin(false));
    sock.connect(port, '127.0.0.1');
  });
}

function postAction(port, token, actionName, params = {}) {
  return new Promise((resolve) => {
    const body = JSON.stringify(params);
    const req = http.request({
      host: '127.0.0.1', port, path: `/${actionName}`, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      timeout: 6000
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, body: raw.slice(0, 200) }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timeout' }); });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.write(body);
    req.end();
  });
}

let child = null;
if (!(await probe(action.port))) {
  const qqexe = path.join(runtimeRoot, 'QQ.exe');
  if (!fs.existsSync(qqexe)) {
    console.error(`找不到 ${qqexe}：没法拉起内核`);
    process.exit(1);
  }
  console.log('action 端口没通，正在拉起内核…');
  // 分离启动：父进程退出后内核继续活着（stdio 用 ignore，避免管道把脚本挂住）
  child = spawn(qqexe, ['--enable-logging', '-q', uin], {
    cwd: runtimeRoot, detached: true, windowsHide: true, stdio: 'ignore'
  });
  child.unref();
  const deadline = Date.now() + timeoutMs;
  let up = false;
  while (Date.now() < deadline) {
    if (await probe(action.port)) { up = true; break; }
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (!up) {
    console.error(`内核启动后 ${Math.round(timeoutMs / 1000)} 秒内 action 端口仍未监听。`);
    console.error('可能原因：① 你的日常 QQ 正在运行（QQ 单实例互斥）；② 内核没登录；③ 注入没成功（看 nc-boot.log）。');
    if (!keep && child) { try { process.kill(-child.pid); } catch { /* ignore */ } }
    process.exit(1);
  }
  console.log('内核已就绪（action 端口开始监听）');
}

const token = String(action.token ?? '').trim();
console.log('\n--- OneBot action 真调 ---');
const st = await postAction(action.port, token, 'get_status');
console.log(`get_status      → HTTP ${st.status}  ${JSON.stringify(st.body).slice(0, 200)}`);
const li = await postAction(action.port, token, 'get_login_info');
console.log(`get_login_info  → HTTP ${li.status}  ${JSON.stringify(li.body).slice(0, 200)}`);
const grp = await postAction(action.port, token, 'get_group_list');
console.log(`get_group_list  → HTTP ${grp.status}  ${JSON.stringify(grp.body).slice(0, 200)}`);

const okAction = st.status === 200 && (st.body?.status === 'ok' || st.body?.retcode === 0);
console.log(`\naction 接入点：${okAction ? '✅ 通' : '❌ 不通'}`);

if (sse) {
  console.log('\n--- SSE 真连（按底座同样的候选顺序探测）---');
  const sseToken = String(sse.token ?? '').trim();
  const CANDIDATES = ['/_events', '/events', '/api/_events', '/'];
  let hit = null;
  for (const p of CANDIDATES) {
    const probeRes = await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port: sse.port, path: p, method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          ...(sseToken ? { Authorization: `Bearer ${sseToken}` } : {})
        }, timeout: 5000
      }, (res) => {
        // SSE 是长连接：拿到响应头就能判定「这是 event-stream」，立刻收工，
        // 否则会一直等到超时（底座的 probePath 也是这个做法）。
        res.destroy();
        resolve({ path: p, status: res.statusCode, ct: res.headers['content-type'] ?? '' });
      });
      req.on('timeout', () => { req.destroy(); resolve({ path: p, status: 0, ct: '' }); });
      req.on('error', () => resolve({ path: p, status: 0, ct: '' }));
      req.end();
    });
    console.log(`  ${probeRes.path.padEnd(14)} → HTTP ${probeRes.status}  ${probeRes.ct}`);
    if (!hit && probeRes.status === 200 && /event-stream/i.test(probeRes.ct)) hit = probeRes;
  }
  if (!hit) {
    console.log('SSE 接入点：❌ 4 个候选路径里没有 event-stream（底座的探测会失败，实时消息收不到）');
  } else {
    console.log(`\nSSE 接入点：✅ 通 —— 真实路径是 ${hit.path}`);
    // 读一小段帧，确认能收到事件流（不一定马上有事件，但连接必须稳住）
    const frames = await new Promise((resolve) => {
      let raw = '';
      const req = http.request({
        host: '127.0.0.1', port: sse.port, path: hit.path, method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          ...(sseToken ? { Authorization: `Bearer ${sseToken}` } : {})
        }, timeout: 12000
      }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
        res.on('end', () => resolve(raw));
        setTimeout(() => { req.destroy(); resolve(raw); }, 8000);
      });
      req.on('timeout', () => { req.destroy(); resolve(raw); });
      req.on('error', () => resolve(raw));
      req.end();
    });
    console.log(`连接 8 秒收到 ${frames.length} 字节${frames ? `：${String(frames).slice(0, 160).replace(/\n/g, '\\n')}` : '（暂无事件，连接已稳住）'}`);
  }
}

if (!keep && child) {
  console.log('\n按 --keep 缺失处理：结束本次拉起的内核（只结束这个运行时目录下的进程）');
  try {
    const { execFileSync } = await import('node:child_process');
    const ps = `$root='${runtimeRoot.replace(/'/g, "''")}';Get-CimInstance Win32_Process -Filter "Name='QQ.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 30000 });
    console.log('已结束');
  } catch (e) {
    console.warn(`结束失败：${e.message}`);
  }
} else if (keep) {
  console.log('\n--keep：内核保持运行。');
}

process.exit(okAction ? 0 : 1);
