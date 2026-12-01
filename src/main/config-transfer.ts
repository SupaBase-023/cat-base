/**
 * 配置包编排层（P2-12）：把 `config-bundle.ts` 的纯逻辑接到实际动作上。
 *
 * 分工：
 *   - `config-bundle.ts`：纯逻辑（收集 / 脱敏 / 冲突检测 / 合并算法），可审计、可单测
 *   - 本文件：真正动文件系统的部分（写 ZIP、读 ZIP、写回各存储）
 *
 * 【导入的三步式】
 *   1. **预览**（`previewImport`）：只读。解析包 → 检测冲突 → 告诉用户会冲突什么。
 *   2. **用户决策**：界面让用户选策略（跳过 / 覆盖 / 改名）。
 *   3. **执行**（`applyImport`）：按策略写入。**先备份，再写**。
 *
 * 分两步是为了「导错了别把本机配置搞乱」—— 预览阶段一个字节都不写。
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppFrameworkInstanceRecord, Bot, OneBotConnection, RemoteProfile
} from '../shared/types';
import {
  applyEndpointsToBot, collectBundle, conflictKey, detectConflicts,
  detectFrameworkConnectionConflicts, detectFrontendPrefsConflicts, packBundle, pickFrontendPrefs,
  planImport, redactConnection, unpackBundle, type ConfigBundleData, type ConflictItem,
  type ExportedEndpoints, type ExportedFrameworkConnection, type ImportPreview, type ImportResult,
  type ImportStrategy
} from './config-bundle';
import { getBot, importBots, listBots } from './bots';
import { importRemotes, listRemotes } from './v3';
import {
  importAppFrameworkInstances, listAppFrameworkInstances
} from './app-framework-instances';
import {
  appFrameworkSpec, applyConnectionToFramework, readCurrentConnection
} from './app-frameworks';
import { logInfo, logWarn } from './log-tail';

/**
 * 读前端 localStorage 的回调（由主进程注入）。
 *
 * 做成注入而不是在这里直接 require electron，有两个原因：
 *   1. 这个文件保持**零 electron 依赖**，审计脚本能直接 require 做真值测试；
 *   2. 读写 localStorage 需要窗口就绪，属于「主进程才知道」的事。
 */
export type LocalStorageReader = () => Promise<Record<string, string>>;
/** 写前端 localStorage 的回调（由主进程注入）。 */
export type LocalStorageWriter = (storage: Record<string, string>) => Promise<void>;

/** 导出 / 导入的可选外部依赖。 */
export interface TransferOptions {
  /** 读前端 localStorage（不提供则不导出前端偏好） */
  readLocalStorage?: LocalStorageReader;
  /** 写前端 localStorage（不提供则不导入前端偏好） */
  writeLocalStorage?: LocalStorageWriter;
}

/** 导出结果。 */
export interface ExportResult {
  ok: boolean;
  reason?: string;
  /** 写出的 ZIP 绝对路径 */
  exportPath?: string;
  /** 包里有什么（给人看） */
  manifest?: ConfigBundleData['manifest'];
  /** 文件字节数 */
  bytes?: number;
}

/**
 * 收集框架侧连接配置（P2-15）。
 *
 * 逐个框架实例读它自己的配置文件（NoneBot2 的 `.env`、AstrBot 的 `data/cmd_config.json`），
 * 取出「框架怎么连内核」那一半。token 会脱敏。
 */
export function collectFrameworkConnections(): {
  items: ExportedFrameworkConnection[];
  redacted: string[];
} {
  const redacted: string[] = [];
  const items: ExportedFrameworkConnection[] = [];
  for (const inst of listAppFrameworkInstances()) {
    const spec = appFrameworkSpec(inst.framework);
    if (!spec) continue;
    let connection: OneBotConnection | undefined;
    try {
      connection = readCurrentConnection(spec, inst.root);
    } catch {
      connection = undefined;
    }
    items.push({
      instanceId: inst.id,
      framework: inst.framework,
      name: inst.name,
      root: inst.root,
      connection: connection ? redactConnection(connection, redacted) : undefined,
      autoWrite: spec.autoWrite,
      manualHint: spec.autoWrite ? undefined : spec.name
    });
  }
  return { items, redacted };
}

/** 把配置包写到指定路径。 */
export async function exportBundleTo(
  destPath: string,
  appVersion: string,
  opts: TransferOptions = {}
): Promise<ExportResult> {
  try {
    const { data } = collectBundle(appVersion);
    // P2-15：框架侧连接配置
    const fw = collectFrameworkConnections();
    data.frameworkConnections = fw.items;
    for (const r of fw.redacted) {
      if (!data.manifest.redacted.includes(r)) data.manifest.redacted.push(r);
    }
    // P2-15：前端偏好（localStorage 白名单）
    if (opts.readLocalStorage) {
      try {
        const all = await opts.readLocalStorage();
        const picked = pickFrontendPrefs(all);
        if (Object.keys(picked).length > 0) data.frontend = { storage: picked };
      } catch (err) {
        logWarn(`读取前端偏好失败（不影响其余内容）：${(err as Error).message}`);
      }
    }
    const buf = packBundle(data);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destPath);
    logInfo(
      `已导出配置包：${destPath}（Bot ${data.bots.length} / 远端 ${data.remotes.length} / ` +
      `接入点 ${data.endpoints.length} / 框架 ${data.frameworks.length} / ` +
      `框架连接 ${data.frameworkConnections?.length ?? 0} / ` +
      `前端偏好 ${Object.keys(data.frontend?.storage ?? {}).length}）`
    );
    return { ok: true, exportPath: destPath, manifest: data.manifest, bytes: buf.length };
  } catch (err) {
    return { ok: false, reason: `导出失败：${(err as Error).message}` };
  }
}

/** 本机现有的四类记录（用于冲突检测）。 */
function localSnapshot(): {
  bots: Bot[]; remotes: RemoteProfile[]; frameworks: AppFrameworkInstanceRecord[];
} {
  return {
    bots: listBots(),
    remotes: listRemotes(),
    frameworks: listAppFrameworkInstances()
  };
}

/**
 * 预览导入（只读）。
 *
 * 解析失败、包版本不对、条目名不安全 —— 都在这里拦住，一个字节都不写。
 */
export async function previewImport(zipPath: string, opts: TransferOptions = {}): Promise<ImportPreview> {
  let data: ConfigBundleData;
  try {
    const buf = fs.readFileSync(zipPath);
    data = unpackBundle(buf);
  } catch (err) {
    return { ok: false, reason: (err as Error).message, conflicts: [] };
  }
  const local = localSnapshot();
  const conflicts = detectConflicts(data, local);

  // P2-15：框架连接配置的冲突
  const fwConflicts = detectFrameworkConnectionConflicts(
    data.frameworkConnections ?? [],
    local.frameworks.map((f) => ({ id: f.id, framework: f.framework, root: f.root }))
  );
  for (const c of fwConflicts) {
    conflicts.push({
      kind: 'same-framework-connection',
      section: 'frameworkConnections',
      existingId: c.existingId,
      incomingId: c.incomingId,
      detail: c.detail
    });
  }

  const conflictBotIds = new Set(conflicts.filter((c) => c.section === 'bots').map((c) => c.incomingId));
  const conflictRemoteIds = new Set(conflicts.filter((c) => c.section === 'remotes').map((c) => c.incomingId));
  const conflictFwIds = new Set(conflicts.filter((c) => c.section === 'frameworks').map((c) => c.incomingId));
  const conflictEpIds = new Set(conflicts.filter((c) => c.section === 'endpoints').map((c) => c.incomingId));
  const conflictFwConnIds = new Set(
    conflicts.filter((c) => c.section === 'frameworkConnections').map((c) => c.incomingId)
  );

  // P2-15：前端偏好的同名不同值（只提示，不阻止 —— 改坏了也只是界面状态）
  let frontendPrefConflicts: string[] = [];
  if (data.frontend && opts.readLocalStorage) {
    try {
      frontendPrefConflicts = detectFrontendPrefsConflicts(data.frontend.storage, await opts.readLocalStorage());
    } catch {
      frontendPrefConflicts = [];
    }
  }

  const frontendCount = Object.keys(data.frontend?.storage ?? {}).length;
  const fwConnCount = data.frameworkConnections?.length ?? 0;

  return {
    ok: true,
    manifest: data.manifest,
    counts: {
      bots: data.bots.length,
      remotes: data.remotes.length,
      frameworks: data.frameworks.length,
      endpoints: data.endpoints.length,
      frameworkConnections: fwConnCount,
      frontendPrefs: frontendCount
    },
    conflicts,
    cleanCounts: {
      bots: data.bots.length - conflictBotIds.size,
      remotes: data.remotes.length - conflictRemoteIds.size,
      frameworks: data.frameworks.length - conflictFwIds.size,
      endpoints: data.endpoints.length - conflictEpIds.size,
      frameworkConnections: fwConnCount - conflictFwConnIds.size,
      frontendPrefs: frontendCount - frontendPrefConflicts.length
    },
    frontendPrefConflicts
  };
}

/**
 * 执行导入。
 *
 * 顺序：先备份本机的三个 JSON，再写。
 * 接入点**最后**写 —— 因为它依赖 Bot 已经导入（要按 botId 找到 runtimeRoot）。
 */
export async function applyImport(
  zipPath: string,
  strategy: ImportStrategy,
  opts: TransferOptions = {}
): Promise<ImportResult> {
  let data: ConfigBundleData;
  try {
    data = unpackBundle(fs.readFileSync(zipPath));
  } catch (err) {
    return {
      ok: false,
      reason: (err as Error).message,
      imported: { bots: 0, remotes: 0, frameworks: 0, endpoints: 0 },
      skipped: { bots: 0, remotes: 0, frameworks: 0, endpoints: 0 },
      notes: []
    };
  }

  const local = localSnapshot();
  const conflicts = detectConflicts(data, local);
  // P2-15：框架连接配置的冲突也进同一套策略
  for (const c of detectFrameworkConnectionConflicts(
    data.frameworkConnections ?? [],
    local.frameworks.map((f) => ({ id: f.id, framework: f.framework, root: f.root }))
  )) {
    conflicts.push({
      kind: 'same-framework-connection',
      section: 'frameworkConnections',
      existingId: c.existingId,
      incomingId: c.incomingId,
      detail: c.detail
    });
  }
  const plan = planImport(conflicts, strategy);
  const notes: string[] = [];

  /* -------- 1. 备份本机存储 -------- */
  const backupDir = path.join(path.dirname(zipPath), 'config-backup');
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const [src, name] of [
      ['bots.json', 'bots.json'],
      ['remotes.json', 'remotes.json'],
      ['app-frameworks.json', 'app-frameworks.json']
    ] as const) {
      const p = path.join(backupDir, `${stamp}.${name}`);
      // 本机文件可能不存在（全新安装）—— 不存在就跳过，不算失败
      const origin = path.join(userDataDir(), src);
      if (fs.existsSync(origin)) fs.copyFileSync(origin, p);
    }
    notes.push(`已把本机现有配置备份到 ${backupDir}`);
  } catch (err) {
    logWarn(`导入前备份失败：${(err as Error).message}`);
    notes.push(`⚠️ 备份失败（${(err as Error).message}），导入仍继续`);
  }

  /* -------- 2. Bot 档案 -------- */
  const botsToImport = data.bots.filter((b) => !plan.skip.has(`bots:${b.id}`));
  const botRes = importBots(botsToImport);
  for (const b of data.bots) {
    if (plan.skip.has(`bots:${b.id}`)) notes.push(`跳过 Bot「${b.name}」：${conflictDetail(conflicts, b.id)}`);
  }
  if (botRes.skipped > 0) {
    notes.push(`跳过 ${botRes.skipped} 条 Bot 档案（QQ 号在本机已存在）`);
  }
  /**
   * 运行时目录是**绝对路径** —— 包里带的是原机器的路径。
   * 换机器后这个目录大概率不存在：Bot 档案本身还有价值（QQ 号、端口），
   * 所以照样导入，但必须明说「目录不在，去机器人页重选」——
   * 否则 Bot 列表里会出现一只永远起不来的 Bot，而用户不知道为什么。
   */
  for (const b of data.bots) {
    if (!fs.existsSync(b.runtimeRoot)) {
      notes.push(`Bot「${b.name}」的运行时目录在本机不存在（${b.runtimeRoot}）：请到「机器人」页重新选择目录`);
    }
  }

  /* -------- 3. 远端档案 -------- */
  const remotesToImport = data.remotes.filter((r) => !plan.skip.has(`remotes:${r.id}`));
  const remoteRes = importRemotes(remotesToImport);
  for (const r of data.remotes) {
    if (plan.skip.has(`remotes:${r.id}`)) notes.push(`跳过远端「${r.name}」：${conflictDetail(conflicts, r.id)}`);
  }

  /* -------- 4. 框架实例 -------- */
  const fwToImport = data.frameworks.filter((f) => !plan.skip.has(`frameworks:${f.id}`));
  const fwRes = importAppFrameworkInstances(fwToImport);
  for (const f of data.frameworks) {
    if (plan.skip.has(`frameworks:${f.id}`)) notes.push(`跳过框架实例「${f.name}」：${conflictDetail(conflicts, f.id)}`);
  }

  /* -------- 5. 接入点（最后写，依赖 Bot 已导入） -------- */
  let epImported = 0;
  let epSkipped = 0;
  for (const ep of data.endpoints) {
    if (plan.skip.has(`endpoints:${ep.botId}`)) {
      epSkipped += 1;
      notes.push(`跳过「${ep.botName}」的接入点：${conflictDetail(conflicts, ep.botId)}`);
      continue;
    }
    const bot = getBot(ep.botId) ?? findBotByUin(ep);
    if (!bot) {
      epSkipped += 1;
      notes.push(`跳过「${ep.botName}」的接入点：本机没有这只 Bot（QQ ${ep.uin}），没有运行时目录可写`);
      continue;
    }
    // 运行时目录不在本机 → 接入点无处可写。明确说，不假装成功。
    if (!fs.existsSync(bot.runtimeRoot)) {
      epSkipped += 1;
      notes.push(`跳过「${ep.botName}」的接入点：运行时目录不在本机（${bot.runtimeRoot}），先在「机器人」页把目录指对`);
      continue;
    }
    const res = applyEndpointsToBot(bot, ep);
    if (res.ok) {
      epImported += 1;
      notes.push(`已写入「${bot.name}」的接入点到 ${bot.runtimeRoot}\\config（需重启该 Bot 生效）`);
    } else {
      epSkipped += 1;
      notes.push(`写入「${bot.name}」的接入点失败：${res.reason}`);
    }
  }

  /* -------- 6. P2-15：框架侧连接配置 -------- */
  let fwConnImported = 0;
  let fwConnSkipped = 0;
  for (const fc of data.frameworkConnections ?? []) {
    if (plan.skip.has(`frameworkConnections:${fc.instanceId}`)) {
      fwConnSkipped += 1;
      notes.push(`跳过框架「${fc.name}」的连接配置：${conflictDetail(conflicts, fc.instanceId)}`);
      continue;
    }
    if (!fc.connection) {
      fwConnSkipped += 1;
      notes.push(`跳过框架「${fc.name}」的连接配置：包里没有它的连接信息`);
      continue;
    }
    // 找到本机对应的框架实例（优先按 id，其次按 framework + root）
    const inst = listAppFrameworkInstances().find((x) => x.id === fc.instanceId)
      ?? listAppFrameworkInstances().find(
        (x) => x.framework === fc.framework && x.root.toLowerCase() === fc.root.toLowerCase()
      );
    if (!inst) {
      fwConnSkipped += 1;
      notes.push(`跳过框架「${fc.name}」的连接配置：本机没有对应的框架实例（项目目录 ${fc.root}）`);
      continue;
    }
    if (!fc.autoWrite) {
      fwConnSkipped += 1;
      notes.push(`框架「${fc.name}」的连接配置不能自动改写（${fc.manualHint ?? '该框架'}），请手工填：${fc.connection.url ?? `${fc.connection.host ?? ''}:${fc.connection.port ?? ''}`}`);
      continue;
    }
    const res = applyConnectionToFramework(
      {
        id: inst.id,
        framework: inst.framework,
        name: inst.name,
        root: inst.root,
        matched: [],
        configExists: true,
        writable: true
      },
      fc.connection
    );
    if (res.ok) {
      fwConnImported += 1;
      notes.push(`已写入框架「${inst.name}」的连接配置：${res.detail ?? res.file ?? ''}`);
    } else {
      fwConnSkipped += 1;
      notes.push(`写入框架「${inst.name}」的连接配置失败：${res.reason ?? '未知原因'}`);
    }
  }

  /* -------- 7. P2-15：前端偏好（localStorage） -------- */
  let prefsImported = 0;
  let prefsSkipped = 0;
  const prefStorage = data.frontend?.storage ?? {};
  if (Object.keys(prefStorage).length > 0) {
    if (!opts.writeLocalStorage) {
      prefsSkipped = Object.keys(prefStorage).length;
      notes.push('跳过前端偏好：本次没有可用的窗口通道（localStorage 写不进去）');
    } else {
      try {
        await opts.writeLocalStorage(prefStorage);
        prefsImported = Object.keys(prefStorage).length;
        notes.push(`已恢复前端偏好 ${prefsImported} 项（${Object.keys(prefStorage).join('、')}）`);
      } catch (err) {
        prefsSkipped = Object.keys(prefStorage).length;
        notes.push(`写入前端偏好失败：${(err as Error).message}`);
      }
    }
  }

  const result: ImportResult = {
    ok: true,
    imported: {
      bots: botRes.imported,
      remotes: remoteRes.imported,
      frameworks: fwRes.imported,
      endpoints: epImported,
      frameworkConnections: fwConnImported,
      frontendPrefs: prefsImported
    },
    skipped: {
      bots: botRes.skipped,
      remotes: remoteRes.skipped,
      frameworks: fwRes.skipped,
      endpoints: epSkipped,
      frameworkConnections: fwConnSkipped,
      frontendPrefs: prefsSkipped
    },
    notes
  };
  logInfo(
    `已导入配置包：Bot ${result.imported.bots} / 远端 ${result.imported.remotes} / ` +
    `框架 ${result.imported.frameworks} / 接入点 ${result.imported.endpoints} / ` +
    `框架连接 ${result.imported.frameworkConnections} / 前端偏好 ${result.imported.frontendPrefs}`
  );
  return result;
}

/** 按 QQ 号找 Bot（导入的 Bot 若 id 变了仍能对上）。 */
function findBotByUin(ep: ExportedEndpoints): Bot | undefined {
  return listBots().find((b) => b.uin === ep.uin);
}

/** 冲突的一句话说明。 */
function conflictDetail(conflicts: ConflictItem[], incomingId: string): string {
  const c = conflicts.find((x) => conflictKey(x) === `${x.section}:${incomingId}` && x.incomingId === incomingId);
  return c?.detail ?? '与本机已有记录冲突';
}

/** userData 目录（由 main/index.ts 注入，避免这里依赖 electron app）。 */
let userDataPath = '';
export function setBundleUserData(dir: string): void {
  userDataPath = dir;
}
function userDataDir(): string {
  return userDataPath || process.cwd();
}
