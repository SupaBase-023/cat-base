/**
 * Bot 档案：一条档案 = 一个 QQ 号 + 一份 OneBot 配置。
 *
 * 口径（D17 实测后修正，别再按旧想法理解）：
 * - 同一条 runtimeRoot 下 `config/webui.json` 只有一份，所以**同一运行时只能配一个 WebUI 端口**；
 * - QQ 同目录单实例互斥，所以**同一运行时同一时间只能跑一个账号**，换号靠启停；
 * - 「每条档案独立端口/独立工作目录」是假的，独立的是 QQ 号与 `onebot11_<uin>.json`。
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import type { Bot, BotInput } from '../shared/types';
import { logInfo, logWarn, logError, logOk } from './log-tail';
import { decryptSecretsInPlace, encryptSecretsInPlace } from './secret-store';
import { resolveEntry } from './frameworks';
import { fetchQQInfo, loginCredential } from './api-client';

let baseDir = '';
let bots: Bot[] = [];
const children = new Map<string, number>();
/** 上次停止完成的时间：QQ 单实例互斥，停完立刻再拉起会顶掉自己（实测 8s 内必失败） */
const lastStopAt = new Map<string, number>();
/** 正在停止中的 Bot（停止是异步等待进程退出，期间要拒绝启动而不是说「已在运行」） */
const stopping = new Set<string>();
const RESTART_GAP_MS = 8000;
export type BotState = 'stopped' | 'starting' | 'running' | 'error';
const states = new Map<string, BotState>();
const errors = new Map<string, string>();

/** 探测 WebUI 是否已就绪（任何 HTTP 响应都算内核活着）。 */
function probeHttp(port: number, timeoutMs = 1200): Promise<boolean> {
  return new Promise((resolve) => {
    const req = require('node:http') as typeof import('node:http');
    const r = req.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    r.on('timeout', () => { r.destroy(); resolve(false); });
    r.on('error', () => resolve(false));
  });
}

function file(): string { return path.join(baseDir, 'bots.json'); }
function botDir(id: string): string { return path.join(baseDir, 'bots', id); }

/**
 * 内核真正读取配置的目录 = <runtimeRoot>/config（实机核实：内核日志
 * 「WebUi User Panel Url …/webui?token=…」里的 token 只来自这里）。
 * 早期版本写的是 %APPDATA%/bots/<id>/config —— 内核从不读取，等于配置分叉。
 */
function kernelCfgDir(bot: Pick<Bot, 'runtimeRoot'>): string {
  return path.join(bot.runtimeRoot, 'config');
}

function writeJson(p: string, v: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2), 'utf8');
}

function readJson<T>(p: string, fb: T): T {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as T; } catch { return fb; }
}

/**
 * 写盘前把凭据换成密文。
 *
 * **必须深拷贝后再加密** —— 内存态要保持明文（业务代码直接用 `bot.token`）。
 * safeStorage 不可用时保持明文（并在设置页提示），不能因为加密不可用就丢凭据。
 */
export function encryptBotSecretsForWrite(list: Bot[]): Bot[] {
  const copy = JSON.parse(JSON.stringify(list)) as Bot[];
  encryptSecretsInPlace(copy, BOT_SECRET_PATHS);
  return copy;
}

/** bots 数组里的凭据字段路径（根是 bots 数组本身）。 */
const BOT_SECRET_PATHS = [
  '$[].token',
  '$[].connect.websocketClients[].token',
  '$[].connect.websocketServers[].token'
];

function persist(): void {
  writeJson(file(), { version: 1, bots: encryptBotSecretsForWrite(bots) });
}

export function initBots(userDataDir: string): void {
  baseDir = userDataDir;
  const raw = readJson<{ bots?: Bot[] }>(file(), { bots: [] });
  bots = Array.isArray(raw.bots) ? raw.bots : [];
  /**
   * R3 · G-1：凭据解密。
   *
   * 落盘态是 `tokenEnc`（safeStorage 密文），内存态统一是明文 `token`。
   * 解不开的密文（换了用户 / 换了机器）会被清掉并提示 —— 凭据按空处理，
   * 但绝不因为一个坏密文让整个 bots.json 加载失败。
   */
  const r = decryptSecretsInPlace(bots, BOT_SECRET_PATHS);
  if (r.failed > 0) {
    logWarn(`${r.failed} 个凭据解密失败（可能换了 Windows 用户或机器），请在对应实例里重新填写 token`);
  }
  fs.mkdirSync(baseDir, { recursive: true });
}

export function listBots(): Bot[] { return bots.slice(); }

/**
 * 直接按记录写入 Bot 档案（配置包导入用）。
 *
 * 与 `saveBot()` 的区别：**保留原 id 与 createdAt**，且不碰内核配置。
 * 导入的是「别人机器上的档案」，id 必须保持一致，否则接入点对不上 Bot。
 * token 被清空了 —— 这里补一个本地生成的占位 token，内核侧真实 token 由
 * 用户在「机器人 → 接入点」里重新设置。
 */
export function importBots(records: Bot[]): { imported: number; skipped: number } {
  let imported = 0;
  let skipped = 0;
  for (const rec of records) {
    if (!rec?.id || !rec?.uin) { skipped += 1; continue; }
    if (bots.some((b) => b.id === rec.id)) { skipped += 1; continue; }
    // 同一 QQ 号在本机已有档案 → 跳过（不静默覆盖，那会改掉用户正在用的 Bot）
    if (bots.some((b) => b.uin === rec.uin)) { skipped += 1; continue; }
    bots = [
      ...bots,
      {
        ...rec,
        id: rec.id,
        createdAt: rec.createdAt || Date.now(),
        token: rec.token || makeToken()
      }
    ];
    imported += 1;
  }
  if (imported > 0) persist();
  return { imported, skipped };
}

/**
 * 端口是否真的空闲。
 *
 * 实测教训（Windows）：只做 `listen(port,'127.0.0.1')` 会把**已被占用**的端口判成空闲 ——
 * 先占 0.0.0.0:6199 的进程存在时，另一进程仍能 bind 127.0.0.1:6199（SO_REUSEADDR 语义），
 * 于是 allocatePort 分配出去的端口内核根本绑不上。
 * 因此：先 connect 探活（能连上就是有人），再用 exclusive bind 兜住「监听但不接受连接」的情况。
 */
function tcpReachable(port: number, host: string, timeout = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function bindProbe(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

async function portFree(port: number): Promise<boolean> {
  if (await tcpReachable(port, '127.0.0.1')) return false;
  if (await tcpReachable(port, '::1')) return false;
  if (!(await bindProbe(port, '0.0.0.0'))) return false;
  if (!(await bindProbe(port, '::'))) return false;
  return true;
}

/** 给界面用的端口体检（首启引导里「端口被占」要能当场换端口，而不是让他自己猜）。 */
export async function isPortFree(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return portFree(port);
}

/** 端口分配：从起点依次试，跳过已被其它 Bot 占用、以及本机真实被占用的。 */
export async function allocatePort(start: number): Promise<number> {
  const used = new Set(bots.map((b) => b.port).filter((p): p is number => Boolean(p)));
  for (let i = 0; i < 100; i += 1) {
    const p = start + i;
    if (p > 65535) break;
    if (used.has(p)) continue;
    if (await portFree(p)) return p;
  }
  return start + 100;
}

function makeToken(): string { return crypto.randomBytes(8).toString('hex'); }

/** 读已有 JSON（保留用户手配的一切字段）；不是对象就当没有。 */
function readObject(p: string): Record<string, unknown> {
  const v = readJson<unknown>(p, null);
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * 把 Bot 档案同步到「内核真正读取的那份配置」：<runtimeRoot>/config。
 *
 * 合并而非重建（关键）：
 * - webui.json：保留内核自己的 theme / 2FA / 访问控制等全部字段，只改 port 与 token；
 *   token 优先沿用内核已有值，避免作废用户已保存的 WebUI 登录态。
 * - onebot11_<uin>.json：保留用户手配的 httpServers / websocketClients 等；
 *   只按档案新增或补全接入点，绝不整段重建（否则「保存 Bot」会把用户手配的
 *   ws-client-182 + token 清掉）。
 *
 * @returns 生效的 WebUI token（内核侧实际值）
 */
function writeBotConfig(bot: Bot): string {
  const dir = kernelCfgDir(bot);
  fs.mkdirSync(dir, { recursive: true });

  const webuiPath = path.join(dir, 'webui.json');
  const webui = readObject(webuiPath);
  const existingToken = typeof webui.token === 'string' ? webui.token : '';
  const token = existingToken || bot.token || makeToken();
  const nextWebui: Record<string, unknown> = {
    ...webui,
    // host 保留内核自己的选择（实机是 '::'，不要降到 127.0.0.1，否则只有 IPv4 侧可达）
    host: typeof webui.host === 'string' ? webui.host : '::',
    port: bot.port ?? (typeof webui.port === 'number' ? webui.port : 6099),
    token
  };
  // 只在缺省时补内核默认值，不引入内核不认识的键
  if (typeof nextWebui.loginRate !== 'number') nextWebui.loginRate = 10;
  if (typeof nextWebui.autoLoginAccount !== 'string') nextWebui.autoLoginAccount = '';
  writeJson(webuiPath, nextWebui);

  if (bot.uin) {
    const onebotPath = path.join(dir, `onebot11_${bot.uin}.json`);
    const onebot = readObject(onebotPath);
    const network = (onebot.network && typeof onebot.network === 'object')
      ? { ...(onebot.network as Record<string, unknown>) }
      : {};
    const prevClients = Array.isArray(network.websocketClients)
      ? (network.websocketClients as Array<Record<string, unknown>>)
      : [];
    const clients = prevClients.slice();

    for (const c of bot.connect?.websocketClients ?? []) {
      const url = String(c.url ?? '').trim();
      if (!url) continue;
      const hit = clients.findIndex((x) => String(x.url ?? '') === url);
      if (hit >= 0) {
        // 同地址已存在：只补空 token，绝不覆盖用户手配的 token
        if (!clients[hit].token && c.token) clients[hit].token = c.token;
        continue;
      }
      clients.push({
        name: c.name || `ws-client-${clients.length + 1}`,
        enable: true,
        url,
        token: c.token ?? '',
        reportSelfMessage: false,
        messagePostFormat: 'array',
        reconnectInterval: Number(bot.advanced?.reconnect) > 0 ? Number(bot.advanced?.reconnect) : 5000,
        heartInterval: Number(bot.advanced?.heartbeat) > 0 ? Number(bot.advanced?.heartbeat) : 30000
      });
    }

    network.websocketClients = clients;

    // 正向 WS 服务端（框架来连内核）：同样合并写，绝不整段重建
    const prevServers = Array.isArray(network.websocketServers)
      ? (network.websocketServers as Array<Record<string, unknown>>)
      : [];
    const servers = prevServers.slice();
    for (const s of bot.connect?.websocketServers ?? []) {
      const port = Number(s.port);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
      const hit = servers.findIndex((x) => Number(x.port) === port);
      if (hit >= 0) {
        // 同端口已存在：只补空 token，绝不覆盖用户手配的 token
        if (!servers[hit].token && s.token) servers[hit].token = s.token;
        continue;
      }
      servers.push({
        name: s.name || `ws-server-${servers.length + 1}`,
        enable: true,
        host: '127.0.0.1',
        port,
        token: s.token ?? '',
        reportSelfMessage: false,
        messagePostFormat: 'array',
        heartInterval: 30000,
        enableForcePushEvent: true
      });
    }
    network.websocketServers = servers;

    if (!Array.isArray(network.httpServers)) network.httpServers = [];
    if (!Array.isArray(network.httpClients)) network.httpClients = [];
    if (!Array.isArray(network.websocketServers)) network.websocketServers = [];

    writeJson(onebotPath, {
      ...onebot,
      network,
      musicSignUrl: typeof onebot.musicSignUrl === 'string' ? onebot.musicSignUrl : '',
      enableLocalFile2Url: Boolean(onebot.enableLocalFile2Url),
      parseMultMsg: Boolean(onebot.parseMultMsg) || Boolean(bot.advanced?.parseMultMsg)
    });
  }
  return token;
}

/**
 * 同一 runtimeRoot 只允许一个 WebUI 端口（内核只读 <runtimeRoot>/config/webui.json 一份）。
 * 两个 Bot 对同一运行时声明不同端口时，后写的会静默改掉前一个的端口 —— 必须拒绝。
 *
 * 拒绝要说「怎么办」而不只是「不行」：多数人卡在这里是因为不知道内核只有一份 webui.json。
 */
function assertRuntimePortAgreement(bot: Bot): void {
  const norm = (p: string): string => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const mine = norm(bot.runtimeRoot);
  const port = bot.port ?? 6099;
  const clash = bots.find((o) =>
    o.id !== bot.id && Boolean(o.runtimeRoot) && norm(o.runtimeRoot) === mine && (o.port ?? 6099) !== port);
  if (clash) {
    const theirs = clash.port ?? 6099;
    throw new Error(`同一运行时只能有一个 WebUI 端口：「${clash.name}」已占用 :${theirs}，这个 Bot 写的是 :${port}。`
      + `要么把端口改回 ${theirs}，要么给这个 QQ 号单独复制一份运行时目录（内核只读该目录下的一份 config\\webui.json）`);
  }
}

/** 同一 runtimeRoot 上已有 Bot 在内核里跑着（QQ 同目录单实例互斥，再拉起会互相顶掉）。 */
function runtimeBusyBy(bot: Bot): string | null {
  const norm = (p: string): string => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const mine = norm(bot.runtimeRoot);
  const hit = bots.find((o) => o.id !== bot.id && Boolean(o.runtimeRoot) && norm(o.runtimeRoot) === mine && children.has(o.id));
  return hit?.name ?? null;
}

export async function saveBot(input: BotInput): Promise<Bot[]> {
  const uin = String(input.uin ?? '').replace(/\D/g, '');
  if (!uin) throw new Error('QQ 号必填且只能是数字');
  if (!input.runtimeRoot || !fs.existsSync(input.runtimeRoot)) {
    throw new Error('运行时目录不存在：请选一个包含 napcat.mjs（或对应运行端入口）的目录，或先到「组件」页安装运行时');
  }

  const existing = input.id ? bots.find((b) => b.id === input.id) : undefined;
  if (!existing && bots.some((b) => b.uin === uin)) {
    throw new Error(`QQ ${uin} 已经有一条档案了：同一账号只保留一条，改端口/接入点请直接编辑原档案`);
  }

  const port = Number(input.port) > 0 ? Number(input.port) : existing?.port ?? await allocatePort(6099);
  const bot: Bot = {
    id: existing?.id ?? `bot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: (input.name || `Bot-${uin.slice(-4)}`).trim(),
    uin,
    backend: input.backend ?? 'snowcat',
    runtimeRoot: input.runtimeRoot,
    port,
    token: existing?.token ?? makeToken(),
    autoStart: Boolean(input.autoStart),
    connect: {
      websocketClients: input.connect?.websocketClients ?? existing?.connect?.websocketClients ?? [
        { name: 'ws-client-1', url: 'ws://127.0.0.1:6199/ws', token: '' }
      ],
      websocketServers: input.connect?.websocketServers ?? existing?.connect?.websocketServers ?? []
    },
    advanced: { ...(existing?.advanced ?? {}), ...(input.advanced ?? {}) },
    createdAt: existing?.createdAt ?? Date.now()
  };
  // 同一运行时只能声明一个 WebUI 端口，否则后保存的会静默改掉前一个的端口。
  // 必须在写入内存列表之前校验，否则被拒绝的保存会留下半条档案。
  assertRuntimePortAgreement(bot);
  if (existing) bots = bots.map((b) => (b.id === bot.id ? bot : b));
  else bots = [...bots, bot];

  // 内核侧实际 token 回填到档案，避免「档案 token」与「WebUI 真 token」长期分叉。
  bot.token = writeBotConfig(bot);
  persist();
  logInfo(`Bot 档案已保存：${bot.name}（QQ ${bot.uin}，端口 ${bot.port}）`);
  return listBots();
}

export async function removeBot(id: string): Promise<Bot[]> {
  await stopBot(id);
  bots = bots.filter((b) => b.id !== id);
  persist();
  try { fs.rmSync(botDir(id), { recursive: true, force: true }); } catch { /* ignore */ }
  return listBots();
}

export function botStates(): Record<string, { state: BotState; error?: string }> {
  const out: Record<string, { state: BotState; error?: string }> = {};
  for (const b of bots) {
    out[b.id] = { state: states.get(b.id) ?? (children.has(b.id) ? 'starting' : 'stopped'), error: errors.get(b.id) };
  }
  return out;
}

export async function startBot(id: string): Promise<{ ok: boolean; reason?: string }> {
  const bot = bots.find((b) => b.id === id);
  if (!bot) return { ok: false, reason: 'Bot 不存在' };
  if (children.has(id)) return { ok: false, reason: '该 Bot 已在运行' };
  if (stopping.has(id)) return { ok: false, reason: '该 Bot 正在停止中，请等它停稳后再启动' };
  const busy = runtimeBusyBy(bot);
  if (busy) {
    return {
      ok: false,
      reason: `该运行时（${bot.runtimeRoot}）正在被「${busy}」使用：QQ 同目录单实例互斥，再拉起会互相顶掉。`
        + '先停止它，或为这个 Bot 使用独立运行时目录'
    };
  }
  const resolved = resolveEntry(bot.backend, bot.runtimeRoot);
  if (!resolved) {
    return {
      ok: false,
      reason: `运行时目录里找不到 ${bot.backend} 的入口文件（如 napcat.mjs）：换一个运行时目录，或去「组件」页安装/修复该运行端`
    };
  }
  // 停止后短时间内再拉起：QQ 单实例互斥还没释放，会起一个「活着但内核没加载」的 QQ。
  const cooled = (lastStopAt.get(id) ?? 0) + RESTART_GAP_MS - Date.now();
  if (cooled > 0) {
    logInfo(`等待 QQ 单实例互斥释放（${Math.ceil(cooled / 1000)}s）后再拉起 ${bot.name}…`);
    // 不 unref：这个等待是启动流程的一部分，必须撑住事件循环直到真正拉起进程。
    await new Promise<void>((r) => { setTimeout(r, cooled); });
  }
  const args = resolved.args.map((a) => a.replace('{uin}', bot.uin));
  const node = process.execPath;
  fs.mkdirSync(botDir(id), { recursive: true });
  // 启动前把档案同步到内核真正读取的配置，并把内核侧 token 回填到档案。
  bot.token = writeBotConfig(bot);
  persist();
  try {
    const logDir = path.join(botDir(id), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'napcat.log');
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    // 启动分派：优先官方引导脚本；SnowCat 用 QQ.exe + 引导注入；最后才裸跑内核。
    const launcher = path.join(bot.runtimeRoot, 'launcher.bat');
    const qqexe = path.join(bot.runtimeRoot, 'QQ.exe');
    const bootjs = path.join(bot.runtimeRoot, 'snowcat-boot.js');
    let child;
    if (fs.existsSync(launcher)) {
      child = spawn('cmd.exe', ['/c', 'launcher.bat', bot.uin], {
        cwd: bot.runtimeRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: false
      });
    } else if (fs.existsSync(qqexe) && fs.existsSync(bootjs)) {
      child = spawn(qqexe, ['--enable-logging', '-q', bot.uin], {
        cwd: bot.runtimeRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: false
      });
    } else {
      child = spawn(node, [resolved.cmd, ...args], {
        cwd: bot.runtimeRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: false,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      });
    }
    child.stdout?.pipe(logStream);
    child.stderr?.pipe(logStream);
    if (child.pid) children.set(id, child.pid);
    states.set(id, 'starting');
    errors.delete(id);
    void waitReady(bot.id);
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code ?? null));
    });
    exited.then((code) => {
      children.delete(id);
      // 进程没了就是 stopped（此前若因 WebUI 慢被判 error，也是「进程已退出」更接近事实）
      states.set(id, 'stopped');
      logInfo(`${bot.name} 内核退出（code ${code ?? '?'}）`);
    });
    child.on('error', (e) => logError(`${bot.name} 启动失败：${e.message}`));

    // 起步阶段就退出 = 内核根本没活（缺文件 / 被单实例互斥顶掉 / 配置错误），
    // 不能立刻回 ok:true 造成「假成功」。
    const early = await Promise.race([
      exited.then((code) => ({ code })),
      new Promise<null>((resolve) => {
        const t = setTimeout(() => resolve(null), 1800);
        t.unref?.();
      })
    ]);
    if (early) {
      const reason = `内核启动后立即退出（code ${early.code ?? '?'}），请查看该 Bot 日志`;
      states.set(id, 'stopped');
      errors.set(id, reason);
      logError(`${bot.name} ${reason}`);
      return { ok: false, reason };
    }
    logOk(`已启动 ${bot.name}（QQ ${bot.uin}，WebUI :${bot.port}）`);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/**
 * 启动后轮询端口：就绪才置 running，45s 未就绪先置 error。
 *
 * 但「慢」≠「错」：实测同机冷启动 12s~60s 都有（FFmpeg 下载、QQ 登录耗时不定），
 * 45s 一过就永久停在 error 会让界面显示「异常」而内核其实正在干活（实测内核已在
 * 收发群消息，界面却是异常）。因此超时后只要进程还活着就继续低频等待，一旦 WebUI
 * 起来就自动纠回 running；进程真退出时由 exit 回调落到 stopped。
 */
async function waitReady(id: string): Promise<void> {
  const bot = bots.find((b) => b.id === id);
  if (!bot) return;
  const port = bot.port ?? 6099;
  for (let i = 0; i < 30; i += 1) {
    if (!children.has(id)) return;
    if (await probeHttp(port)) {
      states.set(id, 'running');
      errors.delete(id);
      logOk(`${bot.name} WebUI 已就绪（:${port}）`);
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  states.set(id, 'error');
  errors.set(id, `WebUI :${port} 在 45 秒内未就绪，仍在后台等待（内核进程存活）`);
  logWarn(`${bot.name} 启动超过 45 秒，继续后台等待 WebUI :${port}…`);

  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5000));
    if (!children.has(id)) return;
    if (await probeHttp(port)) {
      states.set(id, 'running');
      errors.delete(id);
      logOk(`${bot.name} WebUI 延迟就绪（:${port}）`);
      return;
    }
  }
  errors.set(id, `WebUI :${port} 5 分钟内始终未就绪，请检查内核日志与端口占用`);
  logWarn(`${bot.name} 5 分钟内 WebUI 仍未就绪`);
}

/**
 * 按 PID 判断进程是否仍在（tasklist 查询失败时按「还在」处理，宁可报未停止）。
 */
function pidAlive(pid: number): boolean {
  try {
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    const out = execFileSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 4000, windowsHide: true });
    return new RegExp(`"${pid}"`).test(out);
  } catch {
    return true;
  }
}

/**
 * 按「可执行文件路径落在 runtimeRoot 目录下」精确圈定该 Bot 的进程 PID。
 *
 * 为什么不能直接 taskkill /T /F 掉 spawn 出来的那个 pid：
 * - QQ 是单实例互斥：用户自己已经开着 QQ 时，`spawn(QQ.exe)` 不会起新进程，而是把
 *   参数转发给已运行的 QQ 主进程，spawn 返回的壳很快退出。此时 children 里记的 pid
 *   要么已死、要么正指向用户正在用的那个 QQ。
 * - `taskkill /PID <pid> /T /F` 的 /T 会杀掉整棵进程树；一旦根是用户 QQ，你正用着的
 *   QQ 会被连带整棵端掉。
 * 因此停止时只按「路径归属」精确结束属于该运行时目录的进程，绝不碰用户自己的 QQNT。
 *
 * 返回 null = 探测失败/超时（未知），[] = 探测成功且确实没有该运行时目录下的进程。
 * 二者必须区分：探测失败时宁可报「无法确认」也不能退回盲杀 pid 树。
 */
async function pidsByRuntimeRoot(root: string): Promise<number[] | null> {
  const norm = root.replace(/\//g, '\\').replace(/\\+$/, '');
  if (!norm) return [];
  const encoded = Buffer.from(norm.toLowerCase(), 'utf8').toString('base64');
  const script = [
    `$root=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));`,
    `Get-CimInstance Win32_Process | Where-Object {`,
    `  $p=$_.ExecutablePath; if (-not $p) { return $false };`,
    `  $lp=$p.Replace('/','\\').TrimEnd('\\').ToLowerInvariant();`,
    `  $lp.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)`,
    `} | Select-Object -ExpandProperty ProcessId`
  ].join(' ');
  try {
    const { execFile } = require('node:child_process') as typeof import('node:child_process');
    const { promisify } = require('node:util') as typeof import('node:util');
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { timeout: 15000, windowsHide: true }
    );
    return (stdout as string).split(/\r?\n/).map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number);
  } catch {
    return null;
  }
}

/** 按精确 PID 结束单个进程；**不带 /T**（不杀树），避免波及无关进程。 */
function killPid(pid: number): void {
  try {
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    execFileSync('taskkill.exe', ['/PID', String(pid), '/F'], { timeout: 8000, windowsHide: true });
  } catch { /* 进程可能已经退出，交给存活校验判定 */ }
}

/**
 * 停止 Bot：结束进程树并**等它真的退出**再改状态。
 *
 * 旧实现 taskkill 后立刻 children.delete + 置 stopped，造成两个后果：
 * 1) 状态说谎：进程还在，界面已显示「已停止」；
 * 2) 立刻再点启动时 children.has() 已为假 → 重复拉起同一 runtimeRoot 的 QQ，
 *    单实例互斥互相顶掉，留下一堆孤儿 QQ.exe 且内核已死（必须手动 taskkill）。
 *
 * @returns ok=false 表示进程/端口没有真正释放，调用方必须如实提示用户。
 */
export async function stopBot(id: string): Promise<{ ok: boolean; reason?: string }> {
  const pid = children.get(id);
  const bot = bots.find((b) => b.id === id);
  stopping.add(id);
  try {
    const port = bot?.port ?? 6099;
    logWarn(`正在停止 Bot ${id}（PID ${pid ?? '?'}）…`);

    // 先按「运行时目录路径」精确圈定本 Bot 的进程，而不是盲杀 children 里那个 pid 树。
    const runtimeRoot = bot?.runtimeRoot;
    let targets: number[] | null = runtimeRoot ? await pidsByRuntimeRoot(runtimeRoot) : [];

    if (targets === null) {
      // 路径探测失败：绝不退回 taskkill /T /F 盲杀（会误伤用户自己的 QQ）。
      const reason = `无法确认该 Bot 的进程（进程探测失败）。为避免误杀你正在使用的 QQ，已停止强杀；请稍后重试，或确认运行时目录「${runtimeRoot ?? ''}」后手动处理`;
      states.set(id, 'error');
      errors.set(id, reason);
      logError(`停止 Bot ${id} 失败：${reason}`);
      return { ok: false, reason };
    }

    // 兜底：路径圈不到进程、但 children 里还记着一个 pid 时，只补上该 pid 本身（不带 /T）。
    if (targets.length === 0 && pid) {
      targets = [pid];
    }

    for (const t of targets) killPid(t);

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (!targets.some((t) => pidAlive(t))) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const alive = targets.some((t) => pidAlive(t));
    const portStillUp = alive ? false : await probeHttp(port, 800);
    if (alive || portStillUp) {
      const reason = alive
        ? `进程 PID [${targets.filter((t) => pidAlive(t)).join(', ')}] 未在 20 秒内退出，请手动结束`
        : `WebUI 端口 :${port} 仍在监听，进程未完全释放`;
      // 保留 children 记录，用户可再点一次停止重试；状态如实报 error。
      states.set(id, 'error');
      errors.set(id, reason);
      logError(`停止 Bot ${id} 失败：${reason}`);
      return { ok: false, reason };
    }
    children.delete(id);
    states.set(id, 'stopped');
    errors.delete(id);
    lastStopAt.set(id, Date.now());
    logWarn(`已停止 Bot ${id}`);
    return { ok: true };
  } finally {
    stopping.delete(id);
  }
}

/**
 * 退出应用时同步收拾所有 Bot 内核（before-quit 里不能 await）。
 * 只结束本应用拉起的、且可执行文件路径确实落在各自 runtimeRoot 下的进程，
 * **绝不盲杀 pid 树**——QQ 单实例互斥下盲杀会把用户自己正在用的 QQ 一起端掉。
 */
export function stopAllBots(): void {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  for (const [id, pid] of [...children.entries()]) {
    const bot = bots.find((b) => b.id === id);
    const targets: number[] = [];
    if (bot?.runtimeRoot) {
      const norm = bot.runtimeRoot.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      const encoded = Buffer.from(norm, 'utf8').toString('base64');
      const script = [
        `$root=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));`,
        `Get-CimInstance Win32_Process | Where-Object {`,
        `  $p=$_.ExecutablePath; if (-not $p) { return $false };`,
        `  $lp=$p.Replace('/','\\').TrimEnd('\\').ToLowerInvariant();`,
        `  $lp.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)`,
        `} | Select-Object -ExpandProperty ProcessId`
      ].join(' ');
      try {
        const r = spawnSync('powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
          { timeout: 15000, windowsHide: true });
        const out = r.stdout ? String(r.stdout) : '';
        for (const raw of out.split(/\r?\n/)) {
          const t = Number(raw.trim());
          if (Number.isInteger(t) && t > 0) targets.push(t);
        }
      } catch { /* 探测失败则只兜底当前 pid（不带 /T） */ }
    }
    // 路径没圈到进程时，仅兜底当前记录的 pid 本身，绝不 taskkill /T。
    if (targets.length === 0 && pid) targets.push(pid);

    for (const t of targets) killPid(t);
    children.delete(id);
    states.set(id, 'stopped');
    logWarn(`退出前已结束 Bot ${id}（PID ${targets.join(', ') || '?'}）`);
  }
}

export function botRunning(id: string): boolean { return children.has(id); }

/** 本应用托管的根进程 PID（采样器按它做进程树归属；未运行 = undefined）。 */
export function botPid(id: string): number | undefined { return children.get(id); }

export function getBot(id: string): Bot | undefined { return bots.find((b) => b.id === id); }

/**
 * 显式改某个 Bot 的 QQ 号（选号 / uin:apply 唯一入口）。
 *
 * 会自动把新 uin 的 onebot11_<uin>.json 建好（合并写），旧 uin 的配置文件原样留在运行时目录，
 * 不删用户文件。改名失败（写盘异常）时回滚内存值，避免「界面显示新号、配置还是旧号」。
 */
export function updateBotUin(id: string, uin: string): { ok: boolean; reason?: string } {
  const bot = bots.find((b) => b.id === id);
  if (!bot) return { ok: false, reason: 'Bot 不存在' };
  const clean = String(uin ?? '').replace(/\D/g, '');
  if (!clean) return { ok: false, reason: 'QQ 号必须为纯数字' };
  if (bots.some((b) => b.id !== id && b.uin === clean)) {
    return { ok: false, reason: `QQ ${clean} 已有 Bot 档案，不能重复绑定` };
  }
  const prev = bot.uin;
  bot.uin = clean;
  try {
    bot.token = writeBotConfig(bot);
    persist();
  } catch (e) {
    bot.uin = prev;
    return { ok: false, reason: `写入内核配置失败：${(e as Error).message}` };
  }
  logInfo(`Bot ${bot.name} 的 QQ 号已更新为 ${clean}`);
  return { ok: true };
}

/** 读该 Bot 的内核日志尾部。 */
export function botLogTail(id: string, lines = 120): string[] {
  const f = path.join(botDir(id), 'logs', 'napcat.log');
  try {
    const text = fs.readFileSync(f, 'utf8');
    return text.split(/\r?\n/).filter(Boolean).slice(-lines);
  } catch {
    return [];
  }
}

/**
 * 从运行时目录读取内核真实的 WebUI token：<runtimeRoot>/config/webui.json。
 * webui.ts（内嵌鉴权）与 Bot 档案共用这一份实现，避免出现「第二份读取逻辑」再次分叉。
 * 读不到就返回空串，由调用方决定报什么错。
 */
export function readTokenFromRuntime(runtimeRoot: string): string {
  if (!runtimeRoot) return '';
  try {
    const c = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'config', 'webui.json'), 'utf8'));
    if (typeof c.token === 'string' && c.token) return c.token;
  } catch { /* 文件不存在 / 不是 JSON：交给档案值兜底 */ }
  return '';
}

/** 内核实际读取的 WebUI token：注入型（SnowCat）读运行时目录 config，否则用档案里的。 */
function readWebuiToken(bot: Bot): string {
  return readTokenFromRuntime(bot.runtimeRoot) || (bot.token ?? '');
}

function napcatPost(port: number, route: string, body: unknown, credential?: string): Promise<{ code?: number; data?: unknown }> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body ?? {}));
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': data.length
    };
    if (credential) headers.Authorization = `Bearer ${credential}`;
    const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve({ code: -1 }); } });
    });
    req.on('error', () => reject(new Error('WebUI 未就绪')));
    req.write(data);
    req.end();
  });
}

/** 从内核拉取可快速登录的账号列表（需要 WebUI 已就绪）。 */
export async function botQuickLoginList(id: string): Promise<string[]> {
  const bot = bots.find((b) => b.id === id);
  if (!bot) return [];
  const token = readWebuiToken(bot);
  const hash = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex');
  const login = await napcatPost(bot.port ?? 6099, '/api/auth/login', { hash });
  const cred = (login.data as { Credential?: string } | undefined)?.Credential;
  if (!cred) return [];
  const r = await napcatPost(bot.port ?? 6099, '/api/QQLogin/GetQuickLoginList', {}, cred);
  return Array.isArray(r.data) ? (r.data as string[]) : [];
}

/**
 * 读取内核「当前已登录」的 QQ 号（不是快速登录列表、不是档案里手填的值）。
 * 只有真的拿到 WebUI 登录态 + GetQQLoginInfo 返回数字 uin 才 ok，供配置页回填并锁定。
 */
export async function botLoginInfo(id: string): Promise<{
  ok: boolean; uin?: string; nick?: string; reason?: string;
}> {
  const bot = bots.find((b) => b.id === id);
  if (!bot) return { ok: false, reason: 'Bot 不存在' };
  const port = bot.port ?? 6099;
  const token = readWebuiToken(bot);
  if (!token) return { ok: false, reason: `运行时目录 ${bot.runtimeRoot}\\config\\webui.json 里没有 token` };
  try {
    const login = await loginCredential(token, port);
    const cred = login.data?.Credential;
    if (!cred) return { ok: false, reason: 'WebUI 未就绪或鉴权失败' };
    const info = await fetchQQInfo(port, cred);
    const uin = String(info?.uin ?? '').trim();
    if (!/^\d+$/.test(uin)) return { ok: false, reason: '内核当前没有已登录的 QQ 账号，请先在 WebUI 扫码登录' };
    return { ok: true, uin, nick: info?.nick ? String(info.nick) : undefined };
  } catch (e) {
    return { ok: false, reason: `读取登录账号失败：${(e as Error).message}` };
  }
}

/** 切换内核的快速登录账号。 */
export async function botSetQuickLogin(id: string, uin: string): Promise<{ ok: boolean; reason?: string }> {
  const bot = bots.find((b) => b.id === id);
  if (!bot) return { ok: false, reason: 'Bot 不存在' };
  const token = readWebuiToken(bot);
  const hash = crypto.createHash('sha256').update(`${token}.napcat`).digest('hex');
  const login = await napcatPost(bot.port ?? 6099, '/api/auth/login', { hash });
  const cred = (login.data as { Credential?: string } | undefined)?.Credential;
  if (!cred) return { ok: false, reason: 'WebUI 未就绪或鉴权失败' };
  await napcatPost(bot.port ?? 6099, '/api/QQLogin/SetQuickLogin', { uin }, cred);
  return { ok: true };
}

export function botDirs(id: string): { work: string; config: string; log: string } {
  const bot = bots.find((b) => b.id === id);
  return {
    work: botDir(id),
    // 内核真正读取的配置目录（不是 %APPDATA% 下的副本）
    config: bot ? kernelCfgDir(bot) : path.join(botDir(id), 'config'),
    log: path.join(botDir(id), 'logs', 'napcat.log')
  };
}

/** 旧 Instance → Bot 档案的一次性迁移（保留原 Shell 目录作为运行时）。 */
export function migrateFromInstances(instances: Array<{ id: string; name: string; shellDir?: string; uin?: string; webuiPort?: number }>): void {
  if (bots.length > 0) return;
  const out: Bot[] = [];
  for (const i of instances) {
    if (!i.shellDir || !i.uin) continue;
    out.push({
      id: `bot_${i.id}`,
      name: i.name,
      uin: i.uin,
      backend: 'napcat',
      runtimeRoot: i.shellDir,
      port: i.webuiPort ?? 6099,
      token: makeToken(),
      autoStart: false,
      connect: { websocketClients: [{ name: 'ws-client-1', url: 'ws://127.0.0.1:6199/ws', token: '' }], websocketServers: [] },
      advanced: {},
      createdAt: Date.now()
    });
  }
  if (out.length === 0) return;
  bots = out;
  for (const b of bots) b.token = writeBotConfig(b);
  persist();
  logInfo(`已把 ${bots.length} 个旧实例迁移为 Bot 档案`);
}
