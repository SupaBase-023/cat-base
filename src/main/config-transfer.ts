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
import type { AppFrameworkInstanceRecord, Bot, RemoteProfile } from '../shared/types';
import {
  applyEndpointsToBot, collectBundle, conflictKey, detectConflicts, packBundle, planImport,
  unpackBundle, type ConfigBundleData, type ConflictItem, type ExportedEndpoints,
  type ImportPreview, type ImportResult, type ImportStrategy
} from './config-bundle';
import { getBot, importBots, listBots } from './bots';
import { importRemotes, listRemotes } from './v3';
import { importAppFrameworkInstances, listAppFrameworkInstances } from './app-framework-instances';
import { logInfo, logWarn } from './log-tail';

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

/** 把配置包写到指定路径。 */
export function exportBundleTo(destPath: string, appVersion: string): ExportResult {
  try {
    const { data } = collectBundle(appVersion);
    const buf = packBundle(data);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destPath);
    logInfo(
      `已导出配置包：${destPath}（Bot ${data.bots.length} / 远端 ${data.remotes.length} / ` +
      `接入点 ${data.endpoints.length} / 框架 ${data.frameworks.length}）`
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
export function previewImport(zipPath: string): ImportPreview {
  let data: ConfigBundleData;
  try {
    const buf = fs.readFileSync(zipPath);
    data = unpackBundle(buf);
  } catch (err) {
    return { ok: false, reason: (err as Error).message, conflicts: [] };
  }
  const local = localSnapshot();
  const conflicts = detectConflicts(data, local);
  const conflictBotIds = new Set(conflicts.filter((c) => c.section === 'bots').map((c) => c.incomingId));
  const conflictRemoteIds = new Set(conflicts.filter((c) => c.section === 'remotes').map((c) => c.incomingId));
  const conflictFwIds = new Set(conflicts.filter((c) => c.section === 'frameworks').map((c) => c.incomingId));
  const conflictEpIds = new Set(conflicts.filter((c) => c.section === 'endpoints').map((c) => c.incomingId));

  return {
    ok: true,
    manifest: data.manifest,
    counts: {
      bots: data.bots.length,
      remotes: data.remotes.length,
      frameworks: data.frameworks.length,
      endpoints: data.endpoints.length
    },
    conflicts,
    cleanCounts: {
      bots: data.bots.length - conflictBotIds.size,
      remotes: data.remotes.length - conflictRemoteIds.size,
      frameworks: data.frameworks.length - conflictFwIds.size,
      endpoints: data.endpoints.length - conflictEpIds.size
    }
  };
}

/**
 * 执行导入。
 *
 * 顺序：先备份本机的三个 JSON，再写。
 * 接入点**最后**写 —— 因为它依赖 Bot 已经导入（要按 botId 找到 runtimeRoot）。
 */
export function applyImport(zipPath: string, strategy: ImportStrategy): ImportResult {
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

  const result: ImportResult = {
    ok: true,
    imported: { bots: botRes.imported, remotes: remoteRes.imported, frameworks: fwRes.imported, endpoints: epImported },
    skipped: { bots: botRes.skipped, remotes: remoteRes.skipped, frameworks: fwRes.skipped, endpoints: epSkipped },
    notes
  };
  logInfo(
    `已导入配置包：Bot ${result.imported.bots} / 远端 ${result.imported.remotes} / ` +
    `框架 ${result.imported.frameworks} / 接入点 ${result.imported.endpoints}`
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
