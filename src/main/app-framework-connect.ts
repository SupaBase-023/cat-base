/**
 * 「一键对接」：把某只 Bot 的 OneBot 连接与某个应用端框架实例接起来。
 *
 * 两侧同时做，缺一不可：
 * - **内核侧**：在 `<runtimeRoot>/config/onebot11_<uin>.json` 里加好接入点
 *   （正向 WS → 加 `websocketServers`；反向 WS → 加 `websocketClients`）；
 * - **框架侧**：把对应地址/端口/token 写进框架自己的配置。
 *
 * 写完都要**重启两边**才生效（内核只在启动时读一次 onebot11 配置）。
 * 这个模块不负责重启 —— 那是调用方（界面）的事，避免在这里偷偷重启用户的框架。
 */
import type { AppFrameworkConnectResult, AppFrameworkInstance, Bot } from '../shared/types';
import { applyConnectionToFramework, appFrameworkSpec, detectFrameworkAt } from './app-frameworks';
import { getBot, listBots, saveBot } from './bots';
import { isPortFree } from './bots';

/** 框架侧监听端口的默认值（OneBot 社区惯例 6199）。 */
const DEFAULT_REVERSE_PORT = 6199;

/** 在某个目录里按 id 找到框架实例（id 就是目录路径）。 */
export function findAppFrameworkInstance(instanceId: string): AppFrameworkInstance | null {
  const root = instanceId;
  const hit = detectFrameworkAt(root);
  if (!hit) return null;
  const spec = hit.spec;
  const configPath = spec.configFile ? `${root}\\${spec.configFile}` : '';
  return {
    id: root,
    framework: spec.id,
    name: root.split(/[\\/]/).pop() || spec.name,
    root,
    matched: hit.matched,
    configExists: Boolean(configPath) && existsSafe(configPath),
    writable: spec.autoWrite,
    reason: spec.autoWrite ? undefined : `${spec.name} 的配置格式不适合自动改写，改为只提示该填什么`
  };
}

function existsSafe(p: string): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('node:fs').existsSync(p);
  } catch {
    return false;
  }
}

/** 找一个空闲的 WS 服务端端口。 */
async function pickServerPort(preferred: number): Promise<number> {
  const candidates = [preferred, 6199, 6198, 6197, 6201, 6202];
  for (const p of candidates) {
    if (p <= 0 || p > 65535) continue;
    if (await isPortFree(p)) return p;
  }
  for (let p = 6199; p < 6300; p += 1) {
    if (await isPortFree(p)) return p;
  }
  return 0;
}

/**
 * 把 bot 与框架实例对接。
 *
 * @param botId      目标 Bot
 * @param instanceId 框架实例 id（= 框架根目录）
 */
export async function connectBotToFramework(
  botId: string,
  instanceId: string
): Promise<AppFrameworkConnectResult> {
  const bot = getBot(botId);
  if (!bot) return { ok: false, reason: `找不到 Bot：${botId}` };
  const inst = findAppFrameworkInstance(instanceId);
  if (!inst) return { ok: false, reason: `找不到框架实例：${instanceId}` };
  const spec = appFrameworkSpec(inst.framework);
  if (!spec) return { ok: false, reason: `未知框架：${inst.framework}` };

  // 1. 内核侧准备接入点
  const token = bot.token || '';
  let kernelDesc = '';
  let conn: { url?: string; host?: string; port?: number; token?: string };

  if (spec.mode === 'forward-ws') {
    // 框架来连内核 → 内核开一条 WS 服务端
    const existing = bot.connect.websocketServers?.[0];
    const port = existing?.port || await pickServerPort(DEFAULT_REVERSE_PORT);
    if (!port) return { ok: false, reason: '找不到空闲的 WS 服务端端口（6199~6300 都被占了）' };
    const servers = [...(bot.connect.websocketServers ?? [])];
    if (!servers.some((s) => s.port === port)) {
      servers.push({ name: `for-${inst.framework}`, port, token });
    }
    await saveBot({
      ...toBotInput(bot),
      connect: { ...bot.connect, websocketServers: servers }
    });
    conn = { url: `ws://127.0.0.1:${port}/ws`, token };
    kernelDesc = `内核已开启 WS 服务端 :${port}（框架连这个地址）`;
  } else {
    // 内核去连框架 → 内核加一条 WS 客户端；框架要监听
    const port = inst.current?.port || DEFAULT_REVERSE_PORT;
    const url = `ws://127.0.0.1:${port}/ws`;
    const clients = [...(bot.connect.websocketClients ?? [])];
    if (!clients.some((c) => c.url === url)) {
      clients.push({ name: `for-${inst.framework}`, url, token });
    }
    await saveBot({
      ...toBotInput(bot),
      connect: { ...bot.connect, websocketClients: clients }
    });
    conn = { host: inst.current?.host || '0.0.0.0', port, token: inst.current?.token || token };
    kernelDesc = `内核已添加反向 WS 客户端 → ${url}（框架要监听这个端口）`;
  }

  // 2. 框架侧写配置
  const applied = applyConnectionToFramework(inst, conn);
  if (!applied.ok && !applied.manual) {
    return { ok: false, kernel: kernelDesc, reason: applied.reason };
  }

  const result: AppFrameworkConnectResult = {
    ok: true,
    kernel: kernelDesc,
    framework: applied.ok
      ? `${applied.detail ?? '已写入框架配置'}（${applied.file ?? ''}）`
      : '未自动改写框架配置，请按下面的说明自己填',
    manual: applied.manual
  };
  if (applied.manual) result.reason = `${spec.name} 不自动改写配置（避免弄坏）`;
  return result;
}

/** Bot → saveBot 的入参。 */
function toBotInput(bot: Bot): Parameters<typeof saveBot>[0] {
  return {
    id: bot.id,
    name: bot.name,
    uin: bot.uin,
    backend: bot.backend,
    runtimeRoot: bot.runtimeRoot,
    port: bot.port,
    autoStart: bot.autoStart,
    connect: bot.connect,
    advanced: bot.advanced
  };
}

/** 当前所有 Bot（界面用：选一个来对接）。 */
export function botsForFrameworkConnect(): Array<{ id: string; name: string; uin: string }> {
  return listBots().map((b) => ({ id: b.id, name: b.name, uin: b.uin }));
}
