/**
 * OneBot 11 接入点（network）读写层。
 *
 * 唯一操作对象是内核真正读取的那份：`<runtimeRoot>/config/onebot11_<uin>.json`（D01 已统一路径）。
 *
 * 三条硬规矩：
 * 1. **合并写**：只覆盖用户在表单里动过的字段；旧对象里的未知键（内核自己写的 `role` 等）原样保留。
 *    历史上整段重建把用户手配的 ws-client-182 + token 写没了（D02），不能重犯。
 * 2. **先备份再改**：每次写盘前复制 `xxx.json.bak.<时间戳>`，用户随时能翻回去。
 * 3. **原子写**：同目录 tmp → rename，避免半截文件把内核配置弄坏。
 *
 * 校验在主进程再跑一次（不信任界面传来的值）；写入后必须由调用方提示「需重启该 Bot 生效」。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Bot } from '../shared/types';
import {
  countUsableEndpoints, isEndpointKind, normalizeEndpoint, READONLY_KINDS, specOf, validateEndpoint
} from '../shared/endpoints';
import type { EndpointKind } from '../shared/endpoints';
import { getBot, listBots } from './bots';
import { logInfo, logWarn } from './log-tail';

export interface BotEndpointsResult {
  ok: boolean;
  reason?: string;
  /** 内核真正读取的那份配置的绝对路径（界面直接显示，排障时用户能自己打开） */
  path: string;
  /** 配置文件当前是否存在；不存在时 network 全为空、保存时会新建 */
  exists: boolean;
  network: Partial<Record<EndpointKind, Array<Record<string, unknown>>>>;
  /** mcpServers / plugins：只读展示 */
  readonlyItems: Array<{ kind: string; index: number; name: string; detail: string }>;
  counts: { enabled: number; total: number };
  backupPath?: string;
  /** 保存后这条记录在组内的下标（新增时是追加后的下标） */
  savedIndex?: number;
}

type Json = Record<string, unknown>;

function cfgFile(bot: Bot): string {
  return path.join(bot.runtimeRoot, 'config', `onebot11_${bot.uin}.json`);
}

function asObject(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

/** 读文档；文件不存在返回 null；解析失败抛错（绝不覆盖一份读不懂的配置）。 */
function readDoc(file: string): Json | null {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(text) as unknown;
  return asObject(parsed);
}

function stamp(): string {
  const d = new Date();
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 先备份、再原子写。返回备份文件路径（便于界面显示「已备份到 …」）。 */
function writeDocAtomic(file: string, doc: Json): string | undefined {
  let backupPath: string | undefined;
  if (fs.existsSync(file)) {
    backupPath = `${file}.bak.${stamp()}`;
    fs.copyFileSync(file, backupPath);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return backupPath;
}

function emptyResult(botPath: string, reason?: string): BotEndpointsResult {
  return {
    ok: false, reason, path: botPath, exists: false, network: {}, readonlyItems: [],
    counts: { enabled: 0, total: 0 }
  };
}

/** 把文档整理成界面要的形状（只保留对象项，垃圾数据不展示也不删）。 */
function buildResult(doc: Json | null, file: string, backupPath?: string): BotEndpointsResult {
  const network = asObject(doc?.network);
  const groups: Partial<Record<EndpointKind, Array<Json>>> = {};
  for (const spec of ['httpServers', 'httpClients', 'httpSseServers', 'websocketServers', 'websocketClients'] as EndpointKind[]) {
    const list = network[spec];
    groups[spec] = Array.isArray(list) ? list.filter((v): v is Json => Boolean(v && typeof v === 'object' && !Array.isArray(v))) : [];
  }
  const readonlyItems: BotEndpointsResult['readonlyItems'] = [];
  for (const kind of READONLY_KINDS) {
    const list = network[kind];
    if (!Array.isArray(list)) continue;
    list.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      const obj = item as Json;
      readonlyItems.push({
        kind,
        index,
        name: String(obj.name ?? obj.id ?? `${kind}-${index + 1}`),
        detail: kind === 'mcpServers'
          ? `${obj.enable === false ? '已停用' : '已启用'}${obj.port ? ` · :${obj.port}` : ''}${obj.token ? ' · 有 token' : ''}`
          : `${obj.enable === false ? '已停用' : '已启用'}${obj.version ? ` · v${obj.version}` : ''}`
      });
    });
  }
  return {
    ok: true,
    path: file,
    exists: doc !== null,
    network: groups,
    readonlyItems,
    counts: countUsableEndpoints(network),
    backupPath
  };
}

function resolveBot(botId: string): { bot?: Bot; error?: BotEndpointsResult } {
  const bot = getBot(botId);
  if (!bot) return { error: emptyResult('', 'Bot 不存在：可能已被删除，请刷新列表') };
  if (!bot.uin) return { error: emptyResult(cfgFile(bot), '这只 Bot 还没有 QQ 号：先选号，才知道该读写哪份 onebot11 配置') };
  return { bot };
}

/* --------------------------------- 读 --------------------------------- */

export function readBotEndpoints(botId: string): BotEndpointsResult {
  const { bot, error } = resolveBot(botId);
  if (!bot) return error!;
  const file = cfgFile(bot);
  try {
    return buildResult(readDoc(file), file);
  } catch (e) {
    return {
      ...emptyResult(file, `配置文件不是合法 JSON，已停止读写以免覆盖你的配置：${(e as Error).message}`),
      path: file,
      exists: true
    };
  }
}

/* --------------------------------- 写 --------------------------------- */

interface WriteContext {
  bot: Bot;
  file: string;
  doc: Json;
  network: Json;
}

function openForWrite(botId: string): { ctx?: WriteContext; error?: BotEndpointsResult } {
  const { bot, error } = resolveBot(botId);
  if (!bot) return { error: error! };
  const file = cfgFile(bot);
  try {
    const doc = readDoc(file) ?? {};
    const network = asObject(doc.network);
    return { ctx: { bot, file, doc, network } };
  } catch (e) {
    return {
      error: {
        ...emptyResult(file, `配置文件不是合法 JSON，已停止写入以免覆盖你的配置：${(e as Error).message}`),
        path: file, exists: true
      }
    };
  }
}

function groupOf(network: Json, kind: EndpointKind): Json[] {
  if (!Array.isArray(network[kind])) network[kind] = [];
  const list = network[kind] as unknown[];
  // 非对象项（理论上不会有）不参与编辑，但整条保留在原数组里
  return list as Json[];
}

/** 同组其它条目的端口/URL（用于「不能重复」校验）。 */
function siblings(items: Json[], skipIndex: number | null): { ports: number[]; urls: string[] } {
  const ports: number[] = [];
  const urls: string[] = [];
  items.forEach((item, i) => {
    if (skipIndex !== null && i === skipIndex) return;
    if (!item || typeof item !== 'object') return;
    const port = Number((item as Json).port);
    if (Number.isInteger(port) && port > 0) ports.push(port);
    const url = String((item as Json).url ?? '').trim();
    if (url) urls.push(url);
  });
  return { ports, urls };
}

function autoName(kind: EndpointKind, items: Json[]): string {
  const spec = specOf(kind);
  const prefix = kind === 'websocketClients' ? 'ws-client'
    : kind === 'websocketServers' ? 'ws-server'
    : kind === 'httpClients' ? 'http-client'
    : kind === 'httpSseServers' ? 'sse-server' : 'http-server';
  const used = new Set(items.map((i) => String((i as Json)?.name ?? '')));
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `${prefix}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${prefix}-${spec?.label ?? 'endpoint'}`;
}

export interface EndpointSaveResult {
  ok: boolean;
  reason?: string;
  errors?: Record<string, string>;
  result?: BotEndpointsResult;
}

export function saveBotEndpoint(
  botId: string, kind: unknown, index: number | null, item: Record<string, unknown>
): EndpointSaveResult {
  if (!isEndpointKind(kind)) return { ok: false, reason: '未知的接入点类型' };
  if (READONLY_KINDS.includes(kind as never)) return { ok: false, reason: '这一类只读，不提供编辑' };
  const { ctx, error } = openForWrite(botId);
  if (!ctx) return { ok: false, reason: error?.reason ?? '无法写入配置' };

  const items = groupOf(ctx.network, kind);
  const target = index !== null && index !== undefined ? index : null;
  if (target !== null && (target < 0 || target >= items.length)) {
    return { ok: false, reason: `第 ${target + 1} 条接入点不存在：列表可能已被外部修改，请刷新` };
  }
  const { ports, urls } = siblings(items, target);
  const errors = validateEndpoint(kind, item, { webuiPort: ctx.bot.port, siblingPorts: ports, siblingUrls: urls });
  if (Object.keys(errors).length > 0) {
    return { ok: false, reason: Object.values(errors)[0], errors };
  }

  const normalized = normalizeEndpoint(kind, item);
  let savedIndex: number;
  if (target === null) {
    if (!normalized.name) normalized.name = autoName(kind, items);
    items.push(normalized);
    savedIndex = items.length - 1;
  } else {
    // 合并写：旧值在前，只覆盖表单里管的那几个键；未知键（role 等）自动保留
    const merged = { ...items[target], ...normalized };
    if (!String(merged.name ?? '').trim()) merged.name = autoName(kind, items);
    items[target] = merged;
    savedIndex = target;
  }

  const doc: Json = { ...ctx.doc, network: { ...ctx.network, [kind]: items } };
  try {
    const backupPath = writeDocAtomic(ctx.file, doc);
    logInfo(`接入点已写入 ${ctx.file}（${kind} #${savedIndex + 1}）`);
    return {
      ok: true,
      result: { ...buildResult(doc, ctx.file, backupPath), savedIndex }
    };
  } catch (e) {
    return { ok: false, reason: `写盘失败：${(e as Error).message}` };
  }
}

export function deleteBotEndpoint(botId: string, kind: unknown, index: number): EndpointSaveResult {
  if (!isEndpointKind(kind)) return { ok: false, reason: '未知的接入点类型' };
  if (READONLY_KINDS.includes(kind as never)) return { ok: false, reason: '这一类只读，不提供删除' };
  const { ctx, error } = openForWrite(botId);
  if (!ctx) return { ok: false, reason: error?.reason ?? '无法写入配置' };
  const items = groupOf(ctx.network, kind);
  if (!Number.isInteger(index) || index < 0 || index >= items.length) {
    return { ok: false, reason: `第 ${index + 1} 条接入点不存在：列表可能已被外部修改，请刷新` };
  }
  const removed = items.splice(index, 1)[0] as Json | undefined;
  const doc: Json = { ...ctx.doc, network: { ...ctx.network, [kind]: items } };
  try {
    const backupPath = writeDocAtomic(ctx.file, doc);
    logWarn(`已删除接入点 ${kind} #${index + 1}（${String(removed?.name ?? '未命名')}）`);
    return { ok: true, result: buildResult(doc, ctx.file, backupPath) };
  } catch (e) {
    return { ok: false, reason: `写盘失败：${(e as Error).message}` };
  }
}

export function toggleBotEndpoint(botId: string, kind: unknown, index: number, enable: boolean): EndpointSaveResult {
  if (!isEndpointKind(kind)) return { ok: false, reason: '未知的接入点类型' };
  if (READONLY_KINDS.includes(kind as never)) return { ok: false, reason: '这一类只读，不提供启停' };
  const { ctx, error } = openForWrite(botId);
  if (!ctx) return { ok: false, reason: error?.reason ?? '无法写入配置' };
  const items = groupOf(ctx.network, kind);
  if (!Number.isInteger(index) || index < 0 || index >= items.length) {
    return { ok: false, reason: `第 ${index + 1} 条接入点不存在：列表可能已被外部修改，请刷新` };
  }
  const current = items[index] as Json;
  if (!enable) {
    // 停用不校验目标：用户可能就是想先关掉一条写错的配置
    items[index] = { ...current, enable: false };
  } else {
    const { ports, urls } = siblings(items, index);
    const errors = validateEndpoint(kind, current, { webuiPort: ctx.bot.port, siblingPorts: ports, siblingUrls: urls });
    if (Object.keys(errors).length > 0) {
      return { ok: false, reason: `这条接入点本身不合法，改好再启用：${Object.values(errors)[0]}`, errors };
    }
    items[index] = { ...current, enable: true };
  }
  const doc: Json = { ...ctx.doc, network: { ...ctx.network, [kind]: items } };
  try {
    const backupPath = writeDocAtomic(ctx.file, doc);
    return { ok: true, result: buildResult(doc, ctx.file, backupPath) };
  } catch (e) {
    return { ok: false, reason: `写盘失败：${(e as Error).message}` };
  }
}

/* ------------------------------- 计数（D10） ------------------------------- */

/**
 * 每只 Bot 的「对外 N 路」。直接读磁盘上的 onebot11 配置，
 * 不再打 `/api/OneBot/GetOneBotList`（本内核 404，永远 0/0）。
 */
export function endpointCounts(): Record<string, { enabled: number; total: number }> {
  const out: Record<string, { enabled: number; total: number }> = {};
  for (const bot of listBots()) {
    if (!bot.uin) { out[bot.id] = { enabled: 0, total: 0 }; continue; }
    try {
      const doc = readDoc(cfgFile(bot));
      out[bot.id] = countUsableEndpoints(asObject(doc?.network));
    } catch {
      // 读不懂就当「未知」以外的安全值：0/0，并在界面用 tooltip 说明
      out[bot.id] = { enabled: 0, total: 0 };
    }
  }
  return out;
}

/** 单只 Bot 的计数（给详情/卡片局部刷新用）。 */
export function endpointCountOf(bot: Bot): { enabled: number; total: number } {
  if (!bot.uin) return { enabled: 0, total: 0 };
  try {
    return countUsableEndpoints(asObject(readDoc(cfgFile(bot))?.network));
  } catch {
    return { enabled: 0, total: 0 };
  }
}
