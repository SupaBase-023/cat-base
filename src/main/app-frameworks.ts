/**
 * 应用端框架注册表 + OneBot 连接对接（P2-1）。
 *
 * ## 术语（别混）
 * ------
 * - **协议端 / 运行端**：NapCat / SnowCat / SnowLuma —— 负责跟 QQ 说话（见 frameworks.ts）。
 * - **应用端框架**：NoneBot2 / AstrBot / MaiBot / Karin / Koishi / 云崽 / NeoBot
 *   —— 负责处理消息、写插件、跑 AI。
 *
 * ## 两种连接方向
 * --------------
 * | 方向 | 谁连谁 | 框架侧要写什么 | 内核侧要写什么 |
 * |---|---|---|---|
 * | 正向 WS（forward-ws） | 框架 → 内核 | 框架的「WS 客户端地址」 | 内核开一条 `websocketServers` |
 * | 反向 WS（reverse-ws） | 内核 → 框架 | 框架开「WS 服务端」监听 | 内核加一条 `websocketClients` |
 *
 * ## 为什么有些框架不自动写配置
 * --------------------------
 * 配置格式**能安全机器改写**的才自动写：
 * - `.env`（key=value）→ NoneBot2 / MaiBot：安全
 * - JSON → AstrBot：安全
 *
 * YAML（Karin）、JS（Koishi）、云崽的 `config.js` 改动风险高（缩进/注释/多行），
 * **不自动写**，只把「该填什么」明确显示出来让用户自己贴 —— 写坏别人的配置比不写更糟。
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppFrameworkConnectResult, AppFrameworkId, AppFrameworkInstance, ConnectMode, OneBotConnection
} from '../shared/types';
export type { AppFrameworkConnectResult, AppFrameworkId, AppFrameworkInstance, ConnectMode, OneBotConnection };

export interface AppFrameworkSpec {
  id: AppFrameworkId;
  name: string;
  summary: string;
  /** 检测特征：目录里存在其中任一文件即认为装了这个框架 */
  detect: string[];
  /** 这个框架的连接方向（框架侧要写哪种） */
  mode: ConnectMode;
  /** 框架侧配置文件（相对框架根目录） */
  configFile?: string;
  /** 能否安全地自动改写配置 */
  autoWrite: boolean;
  /** 写入方式（与 autoWrite 一一对应） */
  writer?: 'env-onebot-ws-urls' | 'astrbot-platform';
  docs?: string;
}

export const APP_FRAMEWORKS: AppFrameworkSpec[] = [
  {
    id: 'nonebot2',
    name: 'NoneBot2',
    summary: 'Python 事件驱动框架，OneBot v11 适配器生态最全',
    detect: ['bot.py', '.env', 'pyproject.toml', 'src/plugins'],
    mode: 'forward-ws',
    configFile: '.env',
    autoWrite: true,
    writer: 'env-onebot-ws-urls',
    docs: 'https://nonebot.dev'
  },
  {
    id: 'maibot',
    name: 'MaiBot（麦麦）',
    summary: '基于 NoneBot2 的拟人化 LLM Agent',
    detect: ['bot.py', 'main.py', 'config', 'nonebot_plugin_maibot_adapters'],
    mode: 'forward-ws',
    configFile: '.env',
    autoWrite: true,
    writer: 'env-onebot-ws-urls',
    docs: 'https://github.com/Mai-with-u/MaiBot'
  },
  {
    id: 'astrbot',
    name: 'AstrBot',
    summary: '多平台 LLM Agent 运行时，插件生态大',
    detect: ['data/cmd_config.json', 'data/config/platform.json', 'astrbot'],
    mode: 'reverse-ws',
    configFile: 'data/cmd_config.json',
    autoWrite: true,
    writer: 'astrbot-platform',
    docs: 'https://astrbot.app'
  },
  {
    id: 'karin',
    name: 'Karin',
    summary: 'Miao-YaRN 系的现代机器人框架',
    detect: ['config.yml', 'packages', 'karin'],
    mode: 'reverse-ws',
    configFile: 'config.yml',
    autoWrite: false,
    docs: 'https://github.com/KarinPai/Karin'
  },
  {
    id: 'koishi',
    name: 'Koishi',
    summary: 'Node.js 插件化机器人框架',
    detect: ['.koishi/config.js', 'koishi.yml', '.koishi'],
    mode: 'reverse-ws',
    configFile: '.koishi/config.js',
    autoWrite: false,
    docs: 'https://koishi.js.org'
  },
  {
    id: 'yunzai',
    name: 'TRSS-Yunzai（云崽）',
    summary: 'Node.js 生态的群管机器人',
    detect: ['config/config.js', 'config', 'package.json'],
    mode: 'reverse-ws',
    configFile: 'config/config.js',
    autoWrite: false,
    docs: 'https://github.com/TRSS-Yunzai/Yunzai-Bot'
  },
  {
    id: 'neobot',
    name: 'NeoBot',
    summary: '新兴的多平台 Agent 框架',
    detect: ['neobot', 'config.neobot', 'NeoBot'],
    mode: 'reverse-ws',
    autoWrite: false,
    docs: 'https://github.com/NekoBot'
  }
];

export function appFrameworkSpec(id: AppFrameworkId): AppFrameworkSpec | undefined {
  return APP_FRAMEWORKS.find((f) => f.id === id);
}

/* ----------------------------- 实例检测 ----------------------------- */

/** 在一个目录里判断装了哪个框架（认不出就返回 null）。 */
export function detectFrameworkAt(root: string): { spec: AppFrameworkSpec; matched: string[] } | null {
  let best: { spec: AppFrameworkSpec; matched: string[] } | null = null;
  for (const spec of APP_FRAMEWORKS) {
    const matched = spec.detect.filter((rel) => fs.existsSync(path.join(root, rel)));
    if (matched.length === 0) continue;
    if (!best || matched.length > best.matched.length) best = { spec, matched };
  }
  return best;
}

/** 扫一个根目录下的所有框架实例（一层子目录即可，避免全盘扫描）。 */
export function scanAppFrameworks(root: string): AppFrameworkInstance[] {
  const out: AppFrameworkInstance[] = [];
  if (!root || !fs.existsSync(root)) return out;
  const dirs: string[] = [];
  try {
    dirs.push(root);
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) dirs.push(path.join(root, e.name));
    }
  } catch {
    return out;
  }
  for (const dir of dirs) {
    const hit = detectFrameworkAt(dir);
    if (!hit) continue;
    const spec = hit.spec;
    const configPath = spec.configFile ? path.join(dir, spec.configFile) : '';
    const configExists = Boolean(configPath && fs.existsSync(configPath));
    out.push({
      id: path.resolve(dir),
      framework: spec.id,
      name: path.basename(dir) || spec.name,
      root: path.resolve(dir),
      matched: hit.matched,
      current: readCurrentConnection(spec, dir),
      configExists,
      writable: spec.autoWrite && configExists,
      reason: spec.autoWrite
        ? (configExists ? undefined : `配置文件不在预期位置（${spec.configFile}），请确认这个目录确实是框架根目录`)
        : `${spec.name} 的配置是 ${path.extname(spec.configFile ?? '') || '非结构化'} 格式，自动改写风险高，改为只提示该填什么`
    });
  }
  return out;
}

/**
 * 读 JSON 配置：**容忍 UTF-8 BOM**。
 *
 * 真机坑（真实 AstrBot 4.28.0-beta.1）：`%USERPROFILE%\.astrbot\data\cmd_config.json`
 * 带 UTF-8 BOM，`JSON.parse` 直接抛 `Unexpected token '\uFEFF'`。
 * 后果不是报错好看，而是「一键对接」静默失效 —— 用户看到的是"配置文件不是合法 JSON"。
 * 写入时也要保留原来的 BOM 习惯（见 writeJsonFile）。
 */
export function parseJsonLoose(raw: string): unknown {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // 退一步：可能是 JSONL 或带尾逗号的松散 JSON，尽力而为
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{') || l.startsWith('['));
    const merged = lines.join(',').replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(merged) as unknown;
    } catch {
      return undefined;
    }
  }
}

/** 写 JSON 配置：带 BOM 的原文件继续带 BOM（避免某些解析器突然不认）。 */
export function writeJsonFile(file: string, doc: unknown, keepBom: boolean): void {
  // BOM 必须在**开头**（写在末尾会变成文件内容的一部分，JSON 直接解析失败）
  const text = `${keepBom ? '\uFEFF' : ''}${JSON.stringify(doc, null, 2)}`;
  fs.writeFileSync(file, text, 'utf8');
}

/** 读出框架侧当前配置的 OneBot 连接（读不出来就返回 undefined，不猜）。 */
export function readCurrentConnection(spec: AppFrameworkSpec, root: string): OneBotConnection | undefined {
  try {
    if (spec.writer === 'env-onebot-ws-urls' && spec.configFile) {
      const p = path.join(root, spec.configFile);
      if (!fs.existsSync(p)) return undefined;
      const urls = readEnvOnebotWsUrls(fs.readFileSync(p, 'utf8'));
      return urls.length > 0 ? { url: urls[0] } : undefined;
    }
    if (spec.writer === 'astrbot-platform' && spec.configFile) {
      const p = path.join(root, spec.configFile);
      if (!fs.existsSync(p)) return undefined;
      const doc = parseJsonLoose(fs.readFileSync(p, 'utf8'));
      return readAstrbotPlatform(doc);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * 框架运行环境的体检（只读，不改任何东西）。
 *
 * 为什么需要：真机验证时踩到 —— **只装 `nonebot2` 根本起不来**，
 * 报错是 `ImportError: Please install FastAPI first to use this driver`，
 * 要装 `nonebot2[fastapi]` 才行。这类坑不主动查出来，用户只能对着
 * 一段 Python 栈回溯发懵。
 */
export interface FrameworkRuntimeCheck {
  ok: boolean;
  /** 缺什么 / 怎么装 */
  hint?: string;
  /** 找到的虚拟环境 */
  venv?: string;
}

/** 找一个项目里的 Python 虚拟环境（Windows / Linux 都认）。 */
export function findProjectVenv(root: string): string | undefined {
  const candidates = [
    path.join(root, '.venv'), path.join(root, 'venv'),
    path.join(root, 'env'), path.join(root, '.env')
  ];
  for (const c of candidates) {
    try {
      if (!fs.existsSync(c)) continue;
      const isDir = fs.statSync(c).isDirectory();
      if (!isDir) continue;
      // 里面要有 python 可执行文件才算 venv
      const hasPy = fs.existsSync(path.join(c, 'Scripts', 'python.exe'))
        || fs.existsSync(path.join(c, 'bin', 'python'))
        || fs.existsSync(path.join(c, 'bin', 'python3'));
      if (hasPy) return c;
    } catch { /* ignore */ }
  }
  return undefined;
}

/** 虚拟环境里有没有装某个包（Windows 与 Linux 的 site-packages 路径都扫）。 */
function venvHasPackage(venv: string, pkg: string): boolean {
  const dirs = [
    path.join(venv, 'Lib', 'site-packages'),
    path.join(venv, 'lib')
  ];
  for (const d of dirs) {
    try {
      if (!fs.existsSync(d)) continue;
      const entries = fs.readdirSync(d, { withFileTypes: true });
      for (const e of entries) {
        if (e.name === pkg) return true;
        // python3.11 这样的子目录
        if (e.isDirectory() && /^python3(\.\d+)?$/.test(e.name)) {
          if (fs.existsSync(path.join(d, e.name, 'site-packages', pkg))) return true;
        }
      }
    } catch { /* ignore */ }
  }
  return false;
}

/** 检查框架实例的运行环境是否就绪。 */
export function checkFrameworkRuntime(root: string, framework: AppFrameworkId): FrameworkRuntimeCheck {
  if (framework === 'nonebot2' || framework === 'maibot') {
    const venv = findProjectVenv(root);
    if (!venv) {
      return {
        ok: false,
        hint: '没找到虚拟环境（.venv / venv）。用 uv venv 或 python -m venv 建一个，'
          + '再装 nonebot2[fastapi] —— 只装 nonebot2 起不来（缺 FastAPI driver）'
      };
    }
    if (!venvHasPackage(venv, 'fastapi')) {
      return {
        ok: false,
        venv,
        hint: '虚拟环境里没有 fastapi。执行：pip install "nonebot2[fastapi]"'
          + '（只装 nonebot2 会报 "Please install FastAPI first to use this driver"，起不来）'
      };
    }
    return { ok: true, venv };
  }
  return { ok: true };
}

/* --------------------------- 配置读写（纯函数） --------------------------- */

/** 读 `.env` 里的 `ONEBOT_WS_URLS`。 */
export function readEnvOnebotWsUrls(text: string): string[] {
  // BOM 会挡住第一行的匹配（﻿ 不是 \s），先剥掉
  const m = text.replace(/^\uFEFF/, '').match(/^\s*ONEBOT_WS_URLS\s*=\s*(.+)$/m);
  if (!m) return [];
  const raw = m[1].trim();
  const json = raw.startsWith('[') ? raw : `"${raw}"`;
  try {
    const arr = JSON.parse(json) as unknown;
    if (Array.isArray(arr)) return arr.map((x) => String(x)).filter(Boolean);
    // 单值里也可能用逗号分隔多个地址
    const one = String(arr ?? '');
    return one ? one.split(',').map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return raw.replace(/^["']|["']$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  }
}

/** 往 `.env` 写 `ONEBOT_WS_URLS`（不存在就追加；已存在就整行替换，保留其它行）。 */
export function writeEnvOnebotWsUrls(text: string, urls: string[]): string {
  const line = `ONEBOT_WS_URLS=${JSON.stringify(urls)}`;
  // BOM 要留在最前面（有些解析器认，有些不认 —— 保留原样最安全）
  const hadBom = text.startsWith('\uFEFF');
  const body = hadBom ? text.slice(1) : text;
  const re = /^\s*ONEBOT_WS_URLS\s*=.*$/m;
  if (re.test(body)) return `${hadBom ? '\uFEFF' : ''}${body.replace(re, line)}`;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const base = body.endsWith('\n') || body.length === 0 ? body : `${body}${eol}`;
  return `${hadBom ? '\uFEFF' : ''}${base}${line}${eol}`;
}

/** 从 AstrBot 的 cmd_config.json 里读出 OneBot(aiocqhttp) 平台的配置。 */
export function readAstrbotPlatform(doc: unknown): OneBotConnection | undefined {
  if (!doc || typeof doc !== 'object') return undefined;
  const platform = (doc as { platform?: unknown }).platform;
  if (!Array.isArray(platform)) return undefined;
  for (const item of platform) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (o.type !== 'aiocqhttp') continue;
    const cfg = (o.config && typeof o.config === 'object') ? o.config as Record<string, unknown> : o;
    const port = Number(cfg.ws_reverse_port ?? o.ws_reverse_port);
    return {
      host: String(cfg.ws_reverse_host ?? o.ws_reverse_host ?? '0.0.0.0'),
      port: Number.isInteger(port) && port > 0 ? port : undefined,
      token: String(cfg.ws_reverse_token ?? o.ws_reverse_token ?? '') || undefined
    };
  }
  return undefined;
}

/**
 * 往 AstrBot 的 cmd_config.json 里写（或更新）OneBot 平台配置。
 * 返回新的文档对象（不修改入参，便于审计）。
 */
export function patchAstrbotPlatform(
  doc: unknown,
  conn: { host: string; port: number; token?: string; id?: string }
): Record<string, unknown> {
  const base = (doc && typeof doc === 'object' && !Array.isArray(doc)) ? { ...doc as Record<string, unknown> } : {};
  const platform = Array.isArray(base.platform) ? base.platform.slice() : [];
  const id = conn.id ?? 'napcat-base';
  const idx = platform.findIndex((p) => p && typeof p === 'object' && (p as Record<string, unknown>).type === 'aiocqhttp');
  const entry: Record<string, unknown> = {
    id,
    type: 'aiocqhttp',
    enable: true,
    ws_reverse_host: conn.host,
    ws_reverse_port: conn.port,
    ws_reverse_token: conn.token ?? ''
  };
  if (idx >= 0) {
    const old = platform[idx] as Record<string, unknown>;
    platform[idx] = { ...old, ...entry, id: (old.id as string) ?? id };
  } else {
    platform.push(entry);
  }
  base.platform = platform;
  return base;
}

/* --------------------------- 一键对接（框架侧） --------------------------- */

export interface ApplyResult {
  ok: boolean;
  /** 实际改了哪个文件 */
  file?: string;
  /** 改了什么（给用户看的说明） */
  detail?: string;
  reason?: string;
  /** 需要用户自己动手时，给出「该填什么」 */
  manual?: { file: string; snippet: string };
}

/**
 * 把连接参数写进框架配置。
 *
 * @param instance 已检测到的框架实例
 * @param conn     连接参数（正向 WS 给 url；反向 WS 给 host/port/token）
 */
export function applyConnectionToFramework(
  instance: AppFrameworkInstance,
  conn: OneBotConnection
): ApplyResult {
  const spec = appFrameworkSpec(instance.framework);
  if (!spec) return { ok: false, reason: `未知框架：${instance.framework}` };
  if (!spec.autoWrite) {
    return {
      ok: false,
      reason: spec.name,
      manual: manualSnippet(spec, conn)
    };
  }
  const configPath = spec.configFile ? path.join(instance.root, spec.configFile) : '';
  if (!configPath || !fs.existsSync(configPath)) {
    return { ok: false, reason: `找不到配置文件：${configPath}` };
  }

  try {
    if (spec.writer === 'env-onebot-ws-urls') {
      const urls = conn.url ? [conn.url] : [];
      if (urls.length === 0) return { ok: false, reason: '没有可用的 WS 地址' };
      const before = fs.readFileSync(configPath, 'utf8');
      const after = writeEnvOnebotWsUrls(before, urls);
      if (before === after) {
        return { ok: true, file: configPath, detail: `配置已经是 ${urls[0]}，无需改动` };
      }
      // 原子写：同目录 tmp → rename
      const tmp = `${configPath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, after, 'utf8');
      fs.renameSync(tmp, configPath);
      return { ok: true, file: configPath, detail: `已写入 ONEBOT_WS_URLS = ${JSON.stringify(urls)}（改完请重启该框架）` };
    }

    if (spec.writer === 'astrbot-platform') {
      let doc: unknown = {};
      const rawText = fs.readFileSync(configPath, 'utf8');
      const hadBom = rawText.startsWith('\uFEFF');
      try {
        doc = parseJsonLoose(rawText);
      } catch (e) {
        return { ok: false, reason: `配置文件不是合法 JSON，已停止改写以免弄坏它：${(e as Error).message}` };
      }
      if (doc === undefined || typeof doc !== 'object') {
        return { ok: false, reason: '配置文件不是合法 JSON，已停止改写以免弄坏它' };
      }
      const port = Number(conn.port);
      if (!Number.isInteger(port) || port <= 0) {
        return { ok: false, reason: '反向 WS 需要一个端口（框架侧要监听，内核才会连过来）' };
      }
      const next = patchAstrbotPlatform(doc, {
        host: conn.host ?? '0.0.0.0',
        port,
        token: conn.token,
        id: 'napcat-base'
      });
      const tmp = `${configPath}.tmp-${process.pid}`;
      // 保留原来的 BOM 习惯（AstrBot 自己写出来的就是带 BOM 的）；BOM 必须在开头
      fs.writeFileSync(tmp, `${hadBom ? '\uFEFF' : ''}${JSON.stringify(next, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, configPath);
      return { ok: true, file: configPath, detail: `已写入 OneBot 平台配置（监听 ${conn.host ?? '0.0.0.0'}:${port}，改完请重启该框架）` };
    }

    return { ok: false, reason: `框架 ${spec.name} 暂不支持自动写入` };
  } catch (e) {
    return { ok: false, reason: `写入失败：${(e as Error).message}` };
  }
}

/** 不自动写时，给用户一段「自己贴」的说明。 */
function manualSnippet(spec: AppFrameworkSpec, conn: OneBotConnection): { file: string; snippet: string } {
  if (spec.mode === 'forward-ws') {
    return {
      file: spec.configFile ?? '（框架配置文件）',
      snippet: `正向 WS：让框架去连内核。\n在 ${spec.configFile ?? '框架配置文件'} 里填：\nONEBOT_WS_URLS=${JSON.stringify([conn.url ?? 'ws://127.0.0.1:6199/ws'])}`
    };
  }
  return {
    file: spec.configFile ?? '（框架配置文件）',
    snippet: `反向 WS：让内核来连框架。在 ${spec.configFile ?? '框架配置文件'} 里让框架监听 `
      + `${conn.host ?? '0.0.0.0'}:${conn.port ?? 6199}`
      + `${conn.token ? `（token：${conn.token}）` : ''}`
  };
}
