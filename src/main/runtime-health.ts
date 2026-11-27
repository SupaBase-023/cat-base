/**
 * 运行时健康诊断（纯逻辑 + node:net 探端口，零 electron 依赖，可被审计脚本直接 require）。
 *
 * 为什么要有它
 * ------------
 * 这类注入式协议端的故障几乎都长得一样：进程在、WebUI 在、但「收不到消息」。
 * 用户分不清是「注入失败」「内核没起」「没登录」「鉴权失败」「QQ 版本失配」
 * 还是「压根没配 HTTP 接入点」。这个模块把每一次排查固定成一组可复现的检查项，
 * 每项都给出「证据 + 可执行的下一步」，而不是丢一句「启动失败」。
 *
 * 检查项
 * ------
 * 1. qq-version   运行时目录里的 QQ 版本（读到了没有、从哪读的）
 * 2. compat       该 QQ 版本与当前运行端的兼容结论（见 compat-matrix.ts）
 * 3. injector     注入件是否齐全（winmm.dll / 引导脚本 / 内核 bundle / WebUI 静态资源）
 * 4. deps         内核 bundle 的 Node 依赖是否装齐（缺依赖 = 注入必失败）
 * 5. injected     注入是否成功（nc-boot.log 里的成功标记）
 * 6. webui-token  WebUI token 是否存在（没 token = 调不动内核接口）
 * 7. action-ep    OneBot HTTP action 接入点（没有它 → 聊天工作台与调试台不可用）
 * 8. sse-ep       OneBot SSE 接入点（没有它 → 实时消息收不到）
 * 9. ports        action / SSE / WebUI 端口是否在监听
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { BackendId, HealthCheck, HealthCheckStatus, RuntimeHealth } from '../shared/types';
import { detectQQVersion, evaluateCompat } from './compat-matrix';

export type { HealthCheck, RuntimeHealth };

/** node 内置模块名（静态 import 与动态 import 都要排除掉）。 */
const NODE_BUILTINS = new Set([
  'assert', 'buffer', 'child_process', 'constants', 'crypto', 'events', 'fs', 'fs/promises',
  'http', 'https', 'module', 'net', 'os', 'path', 'process', 'stream', 'stream/promises',
  'stream/web', 'string_decoder', 'tls', 'tty', 'url', 'util', 'worker_threads', 'zlib',
  'electron', 'node:sqlite', 'sqlite'
]);

/**
 * 从内核 bundle 里解析出「真正的外部依赖包」。
 *
 * 不写死清单：不同版本 napcat.mjs 的依赖不一样（早期教程说要装十几个包，
 * 实际 SnowCat v6 的 bundle 静态 import 只有 express 与 ws）。
 * 写死清单会一直误报，所以改成**读文件自己解析**。
 */
export function detectExternalImports(bundleFile: string): string[] {
  const text = readText(bundleFile, 8 * 1024 * 1024);
  if (!text) return [];
  const found = new Set<string>();
  const staticRe = /(?:^|[\s;])import\s+(?:[^'";]*?from\s*)?["']([^"']+)["']/g;
  const dynamicRe = /import\(\s*["']([^"']+)["']\s*\)/g;
  for (const re of [staticRe, dynamicRe]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const spec = m[1];
      if (!spec) continue;
      if (spec.startsWith('.') || spec.startsWith('/')) continue;
      if (spec.startsWith('node:')) continue;
      if (NODE_BUILTINS.has(spec)) continue;
      found.add(spec);
    }
  }
  return Array.from(found).sort();
}

/** 包名 → node_modules 里的目录（含 @scope/pkg 形态）。 */
function packageDir(nmRoot: string, pkg: string): string {
  const parts = pkg.split('/');
  const dir = parts.length > 1 && parts[0].startsWith('@')
    ? path.join(nmRoot, parts[0], parts[1])
    : path.join(nmRoot, parts[0]);
  return dir;
}

function exists(p: string): boolean {
  try { return fs.existsSync(p); } catch { return false; }
}

function readText(file: string, maxBytes = 256 * 1024): string {
  try {
    if (!fs.existsSync(file)) return '';
    const fd = fs.openSync(file, 'r');
    try {
      const size = Math.min(fs.fstatSync(fd).size, maxBytes);
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    if (!exists(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

/** 注入件清单：不同运行端要铺的东西不一样。 */
export function injectorFiles(_runtimeRoot: string, backend: BackendId): Array<{ label: string; rel: string }> {
  if (backend === 'snowcat') {
    return [
      { label: '注入代理 winmm.dll', rel: 'winmm.dll' },
      { label: '引导脚本 snowcat-boot.js', rel: 'snowcat-boot.js' },
      { label: '内核 bundle napcat.mjs', rel: 'napcat.mjs' },
      { label: 'WebUI 静态资源', rel: 'static' }
    ];
  }
  return [
    { label: '内核 bundle napcat.mjs', rel: 'napcat.mjs' },
    { label: 'WebUI 静态资源', rel: 'static' }
  ];
}

/** 探一个 TCP 端口是否在监听（只连 127.0.0.1，超时短）。 */
export function probeTcp(port: number, timeoutMs = 800): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const done = (v: boolean): void => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch { /* ignore */ }
      resolve(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(port, '127.0.0.1');
  });
}

/** 找出运行时目录里所有 onebot11_<uin>.json。 */
export function onebotConfigFiles(runtimeRoot: string): string[] {
  const dir = path.join(runtimeRoot, 'config');
  try {
    return fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => /^onebot11_\d+\.json$/.test(f)).sort()
      : [];
  } catch {
    return [];
  }
}

export interface NetworkEndpoints {
  httpServers: Array<Record<string, unknown>>;
  httpSseServers: Array<Record<string, unknown>>;
  websocketServers: Array<Record<string, unknown>>;
  websocketClients: Array<Record<string, unknown>>;
}

function listOf(v: unknown): Array<Record<string, unknown>> {
  return Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object' && !Array.isArray(x)))
    : [];
}

/** 读一份 onebot11 配置的 network 段。 */
export function readNetwork(file: string): NetworkEndpoints {
  const doc = readJson(file);
  const net_ = (doc?.network && typeof doc.network === 'object' ? doc.network : {}) as Record<string, unknown>;
  return {
    httpServers: listOf(net_.httpServers),
    httpSseServers: listOf(net_.httpSseServers),
    websocketServers: listOf(net_.websocketServers),
    websocketClients: listOf(net_.websocketClients)
  };
}

/** 一条接入点是否「可用」：启用 + 关键字段有值。 */
export function endpointUsable(item: Record<string, unknown>, kind: 'http' | 'sse' | 'ws'): boolean {
  if (item.enable === false) return false;
  if (kind === 'http') {
    const port = Number(item.port);
    return Number.isInteger(port) && port > 0 && port <= 65535;
  }
  if (kind === 'sse') {
    const port = Number(item.port);
    return Number.isInteger(port) && port > 0 && port <= 65535;
  }
  const url = String(item.url ?? '').trim();
  return /^wss?:\/\//i.test(url);
}

/** 同步体检（只读文件系统，不联网、不改任何东西）。 */
export function inspectRuntime(runtimeRoot: string, backend: BackendId): RuntimeHealth {
  const checks: HealthCheck[] = [];
  const root = runtimeRoot || '';

  // 1. QQ 版本
  const qq = detectQQVersion(root);
  checks.push({
    id: 'qq-version',
    label: 'QQ 版本',
    status: qq ? 'ok' : 'err',
    detail: qq ? `${qq.version}（读自 ${qq.source}）` : '没有读到 versions/config.json，也没有 versions/<版本> 目录',
    action: qq ? undefined : '这个运行端需要一份解包好的 QQ 目录；去「组件」页生成或指向已有的 portable 目录'
  });

  // 2. 兼容性
  const compat = evaluateCompat(backend, qq);
  const compatStatus: HealthCheckStatus = compat.level === 'ok' ? 'ok'
    : compat.level === 'tooOld' ? 'warn'
    : compat.level === 'stopped' || compat.level === 'unknown' ? 'warn'
    : 'err';
  checks.push({
    id: 'compat',
    label: '版本兼容性',
    status: compatStatus,
    detail: compat.title,
    action: compat.actions.join('；') || undefined
  });

  // 3. 注入件
  const files = injectorFiles(root, backend);
  const missing = files.filter((f) => !exists(path.join(root, f.rel)));
  checks.push({
    id: 'injector',
    label: '注入件完整性',
    status: missing.length === 0 ? 'ok' : 'err',
    detail: missing.length === 0
      ? `${files.length} 项齐全`
      : `缺 ${missing.length} 项：${missing.map((m) => m.label).join('、')}`,
    action: missing.length === 0 ? undefined
      : '把这些文件放回运行时目录根（SnowCat 需要 winmm.dll 与 snowcat-boot.js 与 QQ.exe 同级）'
  });

  // 4. Node 依赖（从 bundle 自己解析 import，不写死清单）
  const nm = path.join(root, 'node_modules');
  const bundle = path.join(root, 'napcat.mjs');
  const externals = detectExternalImports(bundle);
  const missingDeps = externals.filter((d) => !exists(packageDir(nm, d)));
  checks.push({
    id: 'deps',
    label: '内核 Node 依赖',
    status: externals.length === 0 ? 'skip' : (missingDeps.length === 0 ? 'ok' : 'err'),
    detail: externals.length === 0
      ? '没读到 napcat.mjs（或解析不出外部依赖），跳过依赖检查'
      : missingDeps.length === 0
        ? `${externals.length} 个外部依赖齐全：${externals.join('、')}`
        : `缺 ${missingDeps.length} 个：${missingDeps.slice(0, 8).join('、')}${missingDeps.length > 8 ? ' …' : ''}`,
    action: missingDeps.length === 0 ? undefined
      : `在运行目录下执行 npm i ${missingDeps.join(' ')}（缺依赖时注入日志会报 ERR_MODULE_NOT_FOUND）`
  });

  // 5. 注入成功标记
  const bootLog = readText(path.join(root, 'nc-boot.log'));
  const injected = /napcat imported ok/.test(bootLog);
  const lastLine = bootLog.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
  checks.push({
    id: 'injected',
    label: '注入状态',
    status: injected ? 'ok' : 'warn',
    detail: injected ? `nc-boot.log 里有 "napcat imported ok"${lastLine ? ` · 最后一行：${lastLine}` : ''}` : 'nc-boot.log 里没有 "napcat imported ok"（文件不存在或本次启动未注入成功）',
    action: injected ? undefined : '启动 Bot 后看 nc-boot.log：出现 "injected" 但没有 "napcat imported ok" 说明注入成功但内核没加载起来（常见于依赖缺失）'
  });

  // 6. WebUI token
  const webui = readJson(path.join(root, 'config', 'webui.json'));
  const token = typeof webui?.token === 'string' ? webui.token.trim() : '';
  const webuiPort = Number(webui?.port) > 0 ? Number(webui?.port) : 0;
  checks.push({
    id: 'webui-token',
    label: 'WebUI token',
    status: token ? 'ok' : 'err',
    detail: token ? 'config/webui.json 里有 token' : 'config/webui.json 没有 token —— 内核接口全部调不动',
    action: token ? undefined : '删掉 config/webui.json 让内核重生成，或在配置里补一个 token'
  });

  // 7/8. 接入点
  const cfgFiles = onebotConfigFiles(root);
  const nets = cfgFiles.map((f) => ({ file: f, net: readNetwork(path.join(root, 'config', f)) }));
  const actionEps = nets.flatMap((n) => n.net.httpServers.filter((e) => endpointUsable(e, 'http')));
  const sseEps = nets.flatMap((n) => n.net.httpSseServers.filter((e) => endpointUsable(e, 'sse')));
  const wsEps = nets.flatMap((n) => n.net.websocketClients.filter((e) => endpointUsable(e, 'ws')));
  checks.push({
    id: 'action-ep',
    label: 'HTTP action 接入点',
    status: actionEps.length > 0 ? 'ok' : 'err',
    detail: actionEps.length > 0
      ? `${actionEps.length} 条可用（${actionEps.map((e) => `${String(e.name ?? '未命名')} :${Number(e.port)}`).join('、')}）`
      : `没有可用的 HTTP 服务器（配置文件：${cfgFiles.join('、') || '无'}）—— 聊天工作台与 OneBot 调试台都靠它，现在用不了`,
    action: actionEps.length > 0 ? undefined
      : '在「机器人 → 配置 → 连接」里新增一条「HTTP 服务器」（本机 127.0.0.1，端口选一个空闲的），保存后重启该 Bot'
  });
  checks.push({
    id: 'sse-ep',
    label: 'SSE 接入点',
    status: sseEps.length > 0 ? 'ok' : 'warn',
    detail: sseEps.length > 0
      ? `${sseEps.length} 条可用（${sseEps.map((e) => `${String(e.name ?? '未命名')} :${Number(e.port)}`).join('、')}）`
      : '没有可用的 HTTP SSE 服务器 —— 实时消息（聊天工作台的「实时接收」）收不到，历史补拉仍然可用',
    action: sseEps.length > 0 ? undefined
      : '在「机器人 → 配置 → 连接」里新增一条「HTTP SSE 服务器」（独立端口与 token），保存后重启该 Bot'
  });
  checks.push({
    id: 'ws-ep',
    label: '反向 WS 接入点',
    status: wsEps.length > 0 ? 'ok' : 'warn',
    detail: wsEps.length > 0
      ? `${wsEps.length} 条可用（${wsEps.map((e) => String(e.url)).join('、')}）`
      : '没有反向 WS 客户端 —— 下游框架（NoneBot / AstrBot / Karin 等）连不上这台内核',
    action: wsEps.length > 0 ? undefined : '在「机器人 → 配置 → 连接」里新增一条「WS 客户端」，填下游框架的地址'
  });

  // 9. 端口监听（同步版不联网，只列出待探测端口；真实探测走 inspectRuntimeAsync）
  const probeTargets: Array<{ label: string; port: number }> = [];
  if (webuiPort) probeTargets.push({ label: 'WebUI', port: webuiPort });
  for (const e of actionEps) probeTargets.push({ label: 'HTTP action', port: Number(e.port) });
  for (const e of sseEps) probeTargets.push({ label: 'SSE', port: Number(e.port) });
  checks.push({
    id: 'ports',
    label: '端口监听',
    status: 'skip',
    detail: probeTargets.length === 0
      ? '没有可探测的端口（内核没起，或接入点没配）'
      : `待探测 ${probeTargets.length} 个端口：${probeTargets.map((p) => `${p.label} :${p.port}`).join('、')}`,
    action: undefined
  });

  const hasErr = checks.some((c) => c.status === 'err');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const overall: RuntimeHealth['overall'] = hasErr ? 'err' : hasWarn ? 'warn' : 'ok';
  const firstProblem = checks.find((c) => c.status === 'err') ?? checks.find((c) => c.status === 'warn');
  const summary = overall === 'ok'
    ? '全部就绪：注入成功、接入点齐全、端口在监听'
    : `${firstProblem?.label ?? '存在隐患'}：${firstProblem?.detail ?? ''}`;

  return { backend, runtimeRoot: root, qq, compat, checks, overall, summary };
}

export interface PortProbeResult {
  label: string;
  port: number;
  listening: boolean;
}

/** 真实探测端口（异步）。给界面「立即体检」用。 */
export async function probeRuntimePorts(targets: Array<{ label: string; port: number }>): Promise<PortProbeResult[]> {
  const out: PortProbeResult[] = [];
  for (const t of targets) {
    out.push({ ...t, listening: await probeTcp(t.port) });
  }
  return out;
}

/** 从体检结果里挑出可探测的端口清单。 */
export function healthProbeTargets(health: RuntimeHealth): Array<{ label: string; port: number }> {
  const out: Array<{ label: string; port: number }> = [];
  const webui = readJson(path.join(health.runtimeRoot, 'config', 'webui.json'));
  const webuiPort = Number(webui?.port) > 0 ? Number(webui?.port) : 0;
  if (webuiPort) out.push({ label: 'WebUI', port: webuiPort });
  for (const f of onebotConfigFiles(health.runtimeRoot)) {
    const n = readNetwork(path.join(health.runtimeRoot, 'config', f));
    for (const e of n.httpServers) {
      if (endpointUsable(e, 'http')) out.push({ label: 'HTTP action', port: Number(e.port) });
    }
    for (const e of n.httpSseServers) {
      if (endpointUsable(e, 'sse')) out.push({ label: 'SSE', port: Number(e.port) });
    }
  }
  return out;
}

/** 异步体检：同步体检 + 真实端口探测。 */
export async function inspectRuntimeAsync(runtimeRoot: string, backend: BackendId): Promise<RuntimeHealth> {
  const base = inspectRuntime(runtimeRoot, backend);
  const targets = healthProbeTargets(base);
  if (targets.length === 0) return base;
  const probed = await probeRuntimePorts(targets);
  const checks = base.checks.filter((c) => c.id !== 'ports');
  checks.push({
    id: 'ports',
    label: '端口监听',
    status: probed.every((p) => p.listening) ? 'ok' : 'warn',
    detail: probed.map((p) => `${p.label} :${p.port} ${p.listening ? '在监听' : '未监听'}`).join('；'),
    action: probed.every((p) => p.listening) ? undefined : '未监听的端口说明内核没在跑（或改了接入点后还没重启该 Bot）'
  });
  const hasErr = checks.some((c) => c.status === 'err');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const overall: RuntimeHealth['overall'] = hasErr ? 'err' : hasWarn ? 'warn' : 'ok';
  const firstProblem = checks.find((c) => c.status === 'err') ?? checks.find((c) => c.status === 'warn');
  return {
    ...base,
    checks,
    overall,
    summary: overall === 'ok' ? '全部就绪：注入成功、接入点齐全、端口在监听' : `${firstProblem?.label ?? '存在隐患'}：${firstProblem?.detail ?? ''}`
  };
}
