/**
 * 配置包（P2-12）：把「Bot 档案 / 远端档案 / 接入点 / 应用端框架实例」打包成 ZIP，
 * 导入时先给出冲突预览，再由用户决定怎么处理。
 *
 * 【包的边界 —— 为什么是这四样】
 *   用户要搬家 / 备份 / 换机器时，真正需要带走的是「我的机器人是怎么配的」：
 *   - Bot 档案（哪只 Bot、什么 QQ 号、跑在哪个运行时目录、WebUI 端口）
 *   - 远端档案（SSH 主机、用户、端口、认证方式）
 *   - 接入点（OneBot 的 httpServers / websocketServers 等 —— 框架就是靠它连上来的）
 *   - 应用端框架实例（NoneBot2 / AstrBot 这些装在哪、根目录）
 *
 * 【刻意不带走的东西】
 *   - **token / 密码**：OneBot access token、SSH 密码、私钥内容。
 *     密码本来就不落盘（安全约束），私钥只记**路径**不记内容。
 *     token 是访问凭据 —— 打进 ZIP 等于把它散落到各处。
 *     所以：包里的接入点**保留结构但清空 token**，导入后由用户在内核里重新生成或自己填。
 *     这一条在界面上明说，不静默。
 *   - **运行时本体**（QQ、SnowCat 内核）：几百 MB 的东西不该塞进配置包，用「组件安装」重新装。
 *   - **聊天记录**：是历史数据不是配置。
 *
 * 【接入点为什么特殊】
 *   接入点不在 userData 里 —— 它在内核真正读的那份配置：
 *   `<runtimeRoot>/config/onebot11_<uin>.json` 的 `network` 段。
 *   所以导出时必须**逐只 Bot 去运行时目录里读**；导入时也必须逐只写回去，
 *   而且写的是「合并」而不是「整段覆盖」（整段覆盖会把内核自己写的字段弄丢）。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AppFrameworkInstanceRecord, Bot, RemoteProfile } from '../shared/types';
import { listBots } from './bots';
import { listRemotes } from './v3';
import { listAppFrameworkInstances } from './app-framework-instances';
import { readBotEndpoints } from './bot-endpoints';
import { buildZip, readZipEntries, type ZipWriteEntry } from './zip';

/** 包格式版本。改结构时 +1，旧包会被明确拒绝而不是误读。 */
export const BUNDLE_FORMAT_VERSION = 1;

/** 包内清单文件名。 */
export const MANIFEST_NAME = 'manifest.json';

/** 一个配置包的清单。 */
export interface BundleManifest {
  formatVersion: number;
  /** 导出时间（ISO） */
  exportedAt: string;
  /** 导出时的应用版本 */
  appVersion: string;
  /** 包里有哪些内容（给人看的清单） */
  sections: string[];
  /** 各部分条数 */
  counts: {
    bots: number;
    remotes: number;
    frameworks: number;
    endpoints: number;
  };
  /**
   * 被清空的机密字段清单（诚实告知，不静默）。
   * 例如 `['bot.token', 'endpoint.httpServers[0].token']`
   */
  redacted: string[];
}

/** 接入点（network 段）的导出形态：保留结构，token 清空。 */
export interface ExportedEndpoints {
  /** 属于哪只 Bot */
  botId: string;
  botName: string;
  uin: string;
  /** 内核配置的原始相对路径提示（导入时按本机 runtimeRoot 重新拼） */
  network: Record<string, unknown>;
}

/** 一个完整的配置包（解析后）。 */
export interface ConfigBundleData {
  manifest: BundleManifest;
  bots: Bot[];
  remotes: RemoteProfile[];
  frameworks: AppFrameworkInstanceRecord[];
  endpoints: ExportedEndpoints[];
}

/* --------------------------- 纯逻辑（可审计） --------------------------- */

/** 判断一个值是不是「需要清空的机密」。 */
export function isSecretField(key: string): boolean {
  const k = key.toLowerCase();
  return k === 'token' || k === 'password' || k === 'passphrase' || k === 'secret';
}

/**
 * 深拷贝并清空所有机密字段。
 *
 * 纯函数：审计脚本能直接 require 它做真值测试。
 */
export function redactSecrets<T>(value: T, path: string, redacted: string[]): T {
  if (Array.isArray(value)) {
    return value.map((v, i) => redactSecrets(v, `${path}[${i}]`, redacted)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretField(k)) {
        redacted.push(`${path}.${k}`);
        continue; // 直接不写这个键
      }
      out[k] = redactSecrets(v, `${path}.${k}`, redacted);
    }
    return out as unknown as T;
  }
  return value;
}

/** 导出时的 Bot 形态：去掉 token（访问凭据），保留其余。 */
export function exportBot(bot: Bot, redacted: string[]): Bot {
  const copy = redactSecrets({ ...bot }, 'bot', redacted);
  return copy;
}

/**
 * 冲突类型。
 *
 * 「冲突」不等于「错误」—— 同一台机器上导出的包再导回来，条条都冲突，
 * 这时应该是提示而不是拒绝。
 */
export type ConflictKind =
  /** id 相同 → 同一条记录 */
  | 'same-id'
  /** QQ 号相同 → 同一只机器的另一个 Bot 档案 */
  | 'same-uin'
  /** 远端 host:port:username 相同 */
  | 'same-endpoint'
  /** 框架实例根目录相同 */
  | 'same-root';

export interface ConflictItem {
  kind: ConflictKind;
  /** 冲突的是哪一部分 */
  section: 'bots' | 'remotes' | 'frameworks' | 'endpoints';
  /** 本机已有的那条的标识 */
  existingId: string;
  /** 包里那条的标识 */
  incomingId: string;
  /** 人类可读的一句话 */
  detail: string;
}

/**
 * 检测包与本机的冲突。
 *
 * 纯函数：给定包数据与本机数据，算出冲突清单。
 */
export function detectConflicts(
  incoming: { bots: Bot[]; remotes: RemoteProfile[]; frameworks: AppFrameworkInstanceRecord[]; endpoints: ExportedEndpoints[] },
  existing: { bots: Bot[]; remotes: RemoteProfile[]; frameworks: AppFrameworkInstanceRecord[] }
): ConflictItem[] {
  const out: ConflictItem[] = [];

  for (const b of incoming.bots) {
    const byId = existing.bots.find((x) => x.id === b.id);
    if (byId) {
      out.push({
        kind: 'same-id',
        section: 'bots',
        existingId: byId.id,
        incomingId: b.id,
        detail: `Bot「${b.name}」的 ID 与本机已有档案相同`
      });
      continue;
    }
    const byUin = existing.bots.find((x) => x.uin && x.uin === b.uin);
    if (byUin) {
      out.push({
        kind: 'same-uin',
        section: 'bots',
        existingId: byUin.id,
        incomingId: b.id,
        detail: `Bot「${b.name}」的 QQ 号 ${b.uin} 与本机「${byUin.name}」重复`
      });
    }
  }

  for (const r of incoming.remotes) {
    const same = existing.remotes.find(
      (x) => x.host === r.host && (x.port ?? 22) === (r.port ?? 22) && x.username === r.username
    );
    if (same) {
      out.push({
        kind: 'same-endpoint',
        section: 'remotes',
        existingId: same.id,
        incomingId: r.id,
        detail: `远端「${r.name}」指向 ${r.username}@${r.host}:${r.port ?? 22}，本机已有同一台`
      });
    }
  }

  for (const f of incoming.frameworks) {
    const same = existing.frameworks.find((x) => x.root === f.root);
    if (same) {
      out.push({
        kind: 'same-root',
        section: 'frameworks',
        existingId: same.id,
        incomingId: f.id,
        detail: `框架实例「${f.name}」的目录 ${f.root} 与本机已有实例相同`
      });
    }
  }

  return out;
}

/** 导入策略。 */
export type ImportStrategy = 'skip' | 'overwrite' | 'rename';

export interface ImportPreview {
  ok: boolean;
  reason?: string;
  /** 包里的清单 */
  manifest?: BundleManifest;
  /** 各部分条数 */
  counts?: { bots: number; remotes: number; frameworks: number; endpoints: number };
  /** 冲突清单 */
  conflicts: ConflictItem[];
  /** 无冲突项的条数 */
  cleanCounts?: { bots: number; remotes: number; frameworks: number; endpoints: number };
}

export interface ImportResult {
  ok: boolean;
  reason?: string;
  /** 实际写入了多少条 */
  imported: { bots: number; remotes: number; frameworks: number; endpoints: number };
  /** 跳过了多少条（冲突或策略为 skip） */
  skipped: { bots: number; remotes: number; frameworks: number; endpoints: number };
  /** 逐条说明（给人看的） */
  notes: string[];
}

/* --------------------------- 收集本机数据 --------------------------- */

/** 收集本机的接入点（逐只 Bot 去运行时目录读）。 */
export function collectLocalEndpoints(bots: Bot[]): ExportedEndpoints[] {
  const out: ExportedEndpoints[] = [];
  for (const bot of bots) {
    const res = readBotEndpoints(bot.id);
    if (!res.ok) continue;
    const network: Record<string, unknown> = {};
    for (const [kind, list] of Object.entries(res.network)) {
      if (Array.isArray(list) && list.length > 0) network[kind] = list;
    }
    if (Object.keys(network).length === 0) continue;
    out.push({ botId: bot.id, botName: bot.name, uin: bot.uin, network });
  }
  return out;
}

/** 组装包数据（不含 ZIP 打包）。 */
export function collectBundle(appVersion: string): { data: ConfigBundleData; redacted: string[] } {
  const redacted: string[] = [];
  const bots = listBots().map((b) => exportBot(b, redacted));
  const remotes = listRemotes().map((r) => redactSecrets({ ...r }, 'remote', redacted));
  const frameworks = listAppFrameworkInstances().map((f) => redactSecrets({ ...f }, 'framework', redacted));
  const endpoints = collectLocalEndpoints(listBots()).map((e) => ({
    ...e,
    network: redactSecrets(e.network, 'endpoint', redacted)
  }));

  const manifest: BundleManifest = {
    formatVersion: BUNDLE_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion,
    sections: ['Bot 档案', '远端档案', 'OneBot 接入点', '应用端框架实例'],
    counts: {
      bots: bots.length,
      remotes: remotes.length,
      frameworks: frameworks.length,
      endpoints: endpoints.length
    },
    redacted: [...new Set(redacted)]
  };

  return {
    data: { manifest, bots, remotes, frameworks, endpoints },
    redacted: manifest.redacted
  };
}

/* --------------------------- 打包 / 拆包 --------------------------- */

/** 把包数据打成 ZIP 字节流。 */
export function packBundle(data: ConfigBundleData): Buffer {
  const entries: ZipWriteEntry[] = [];
  const push = (name: string, value: unknown): void => {
    entries.push({ name, data: Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8') });
  };
  push(MANIFEST_NAME, data.manifest);
  push('bots.json', data.bots);
  push('remotes.json', data.remotes);
  push('frameworks.json', data.frameworks);
  push('endpoints.json', data.endpoints);
  return buildZip(entries);
}

/**
 * 拆包。
 *
 * 只解析已知条目 —— 未知文件直接忽略（不执行、不落地）。
 */
export function unpackBundle(buf: Buffer): ConfigBundleData {
  const files = readZipEntries(buf);
  const map = new Map(files.map((f) => [f.name, f.data]));
  const manifestRaw = map.get(MANIFEST_NAME);
  if (!manifestRaw) throw new Error('这不是配置包：缺少 manifest.json');
  const manifest = JSON.parse(manifestRaw.toString('utf8').replace(/^\uFEFF/, '')) as BundleManifest;
  if (manifest.formatVersion !== BUNDLE_FORMAT_VERSION) {
    throw new Error(
      `配置包版本不兼容：包是 v${manifest.formatVersion}，当前应用支持 v${BUNDLE_FORMAT_VERSION}`
    );
  }
  const readJson = <T>(name: string, fallback: T): T => {
    const raw = map.get(name);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as T;
    } catch {
      return fallback;
    }
  };
  return {
    manifest,
    bots: readJson<Bot[]>('bots.json', []),
    remotes: readJson<RemoteProfile[]>('remotes.json', []),
    frameworks: readJson<AppFrameworkInstanceRecord[]>('frameworks.json', []),
    endpoints: readJson<ExportedEndpoints[]>('endpoints.json', [])
  };
}

/* --------------------------- 冲突决策 --------------------------- */

/**
 * 按策略决定每条记录怎么办。
 *
 * 纯函数：给定冲突清单 + 策略，算出「哪些 id 要跳过 / 覆盖 / 改名」。
 */
export function planImport(
  conflicts: ConflictItem[],
  strategy: ImportStrategy
): { skip: Set<string>; overwrite: Set<string>; rename: Set<string> } {
  const skip = new Set<string>();
  const overwrite = new Set<string>();
  const rename = new Set<string>();
  for (const c of conflicts) {
    const key = `${c.section}:${c.incomingId}`;
    if (strategy === 'skip') skip.add(key);
    else if (strategy === 'overwrite') overwrite.add(key);
    else rename.add(key);
  }
  return { skip, overwrite, rename };
}

/** 冲突项的键（与 planImport 一致）。 */
export function conflictKey(c: ConflictItem): string {
  return `${c.section}:${c.incomingId}`;
}

/* --------------------------- 实际写入 --------------------------- */

/** 内核配置的合并写：只覆盖包里的键，其余原样保留。 */
function mergeNetwork(target: Record<string, unknown>, incoming: Record<string, unknown>): void {
  for (const [kind, list] of Object.entries(incoming)) {
    if (!Array.isArray(list)) continue;
    const existing = Array.isArray(target[kind]) ? (target[kind] as unknown[]) : [];
    // 逐项合并：按 name 匹配则覆盖该 name 的字段，否则追加
    const merged = existing.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const obj = item as Record<string, unknown>;
      const hit = list.find(
        (v) => v && typeof v === 'object' && String((v as Record<string, unknown>).name ?? '') === String(obj.name ?? '')
      );
      if (!hit) return obj;
      return { ...obj, ...(hit as Record<string, unknown>) };
    });
    for (const v of list) {
      if (!v || typeof v !== 'object') continue;
      const name = String((v as Record<string, unknown>).name ?? '');
      if (!merged.some((m) => m && typeof m === 'object' && String((m as Record<string, unknown>).name ?? '') === name)) {
        merged.push(v);
      }
    }
    target[kind] = merged;
  }
}

/** 写接入点到某只 Bot 的内核配置（合并写 + 备份）。 */
export function applyEndpointsToBot(bot: Bot, endpoints: ExportedEndpoints): { ok: boolean; reason?: string } {
  const file = path.join(bot.runtimeRoot, 'config', `onebot11_${bot.uin}.json`);

  /**
   * 文件不存在 → **拒绝写**。
   *
   * 内核的配置不只有 network 段（还有其它内核自己写的字段）。文件不存在说明
   * 这只 Bot 从没在内核里保存过接入点 —— 这时造一个「只有 network」的残缺配置
   * 塞进去，内核读到的是个半成品配置，可能连不上框架。
   * 正确做法是让用户先在内核里保存一次（或让内核自己生成），再来导入接入点。
   */
  if (!fs.existsSync(file)) {
    return {
      ok: false,
      reason: `这只 Bot 的内核配置还不存在（${file}）：先到「机器人 → 接入点」里保存一次，或让内核先生成，再导入`
    };
  }

  let doc: Record<string, unknown>;
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw) as unknown;
    doc = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch (err) {
    return { ok: false, reason: `读不了该 Bot 的内核配置（${(err as Error).message}）：${file}` };
  }
  const network = doc.network && typeof doc.network === 'object' && !Array.isArray(doc.network)
    ? (doc.network as Record<string, unknown>)
    : {};
  mergeNetwork(network, endpoints.network);
  doc.network = network;

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, '0');
    fs.copyFileSync(file, `${file}.bak.${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    return { ok: false, reason: `写入内核配置失败：${(err as Error).message}` };
  }
  return { ok: true };
}
