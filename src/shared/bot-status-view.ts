/**
 * 「本机 + 远端 Bot 在一处看」的行模型（P2-11）。
 *
 * 【为什么要单独一层，而不是直接渲染两个数组】
 *   本机 Bot 的状态来自进程/端口取证（1.5s 一轮，几乎总是新鲜）；
 *   远端 Bot 的状态来自 SSH 往返（15s 一轮，可能几十秒前取的）。
 *   如果直接把两个数组摞在一起渲染，界面上的点看起来一样可信 —— 那就是说谎。
 *   所以这里统一成一行一个模型，但**保留「新鲜度」这个维度**：
 *   远端行会带 ageMs / stale，远端状态过期时明确标出来。
 *
 * 【纯函数，可审计】
 *   本模块零 electron / 零 fs 依赖，审计脚本可以直接 require 做真值测试。
 */
import type { InstanceView, RemoteBotStatusView } from './types';

/** 行上的运行态。统一了本机 InstanceStatus 与远端 RemoteRunState。 */
export type BotRowState = 'running' | 'starting' | 'stopped' | 'missing' | 'error' | 'unknown';

/** 圆点颜色。 */
export type BotRowDot = 'ok' | 'busy' | 'warn' | 'err' | 'idle';

export interface BotStatusRow {
  /** 行内唯一键 */
  key: string;
  /** 本机 / 远端 */
  scope: 'local' | 'remote';
  /** 主标题（Bot 名 / 远端主机昵称） */
  name: string;
  /** 副标题：本机是 QQ 号与端口，远端是部署目录 */
  subtitle: string;
  /** 统一后的运行态 */
  state: BotRowState;
  /** 圆点颜色 */
  dot: BotRowDot;
  /** 一行状态说明 */
  detail: string;
  /** 状态是多久前取得的（毫秒）。本机恒为 0（刚取的），远端为真实年龄。 */
  ageMs: number;
  /** 状态是否已过期（远端才有意义） */
  stale: boolean;
  /** 取状态本身是否失败 */
  error?: string;
  /** 远端专属：部署方式 */
  mode?: 'native' | 'docker';
  /** P2-14：远端专属：对应的 SSH 档案 id（操作入口用它发起启停） */
  profileId?: string;
  /** P2-14：远端专属：部署目录（操作入口用它定位目标） */
  dir?: string;
}

/** 远端状态过期阈值。与 main/remote-status.ts 的 REMOTE_STALE_MS 保持一致。 */
export const BOT_ROW_STALE_MS = 45_000;

/** 把本机 InstanceStatus 映射成统一态。 */
export function localStateOf(instance: InstanceView): BotRowState {
  switch (instance.runtime.status) {
    case 'running':
      return 'running';
    case 'starting':
    case 'portPending':
    case 'stopping':
      return 'starting';
    case 'error':
      return 'error';
    case 'idle':
    case 'discovered':
    case 'unconfigured':
    case 'needsSelection':
      return 'stopped';
    default:
      return 'unknown';
  }
}

/** 统一态 → 圆点颜色。 */
export function dotOf(state: BotRowState): BotRowDot {
  switch (state) {
    case 'running':
      return 'ok';
    case 'starting':
      return 'busy';
    case 'error':
      return 'err';
    case 'missing':
      return 'warn';
    case 'stopped':
      return 'idle';
    default:
      return 'idle';
  }
}

/**
 * 把本机实例视图与远端状态视图合并成一份行列表。
 *
 * 排序：本机在前（状态实时、最该关心），远端按档案名排。
 * 同名也不会混 —— key 前缀区分 scope。
 */
export function buildBotStatusRows(
  instances: InstanceView[] | undefined,
  remoteBots: RemoteBotStatusView[] | undefined,
  now: number
): BotStatusRow[] {
  const rows: BotStatusRow[] = [];

  for (const inst of instances ?? []) {
    const state = localStateOf(inst);
    const detail =
      inst.runtime.lastError
        ? inst.runtime.lastError
        : state === 'running'
          ? '本机运行中'
          : state === 'starting'
            ? '本机启动中'
            : state === 'error'
              ? '本机异常'
              : '本机未运行';
    const parts: string[] = [];
    if (inst.uin) parts.push(`QQ ${inst.uin}`);
    if (inst.webuiPort) parts.push(`端口 ${inst.webuiPort}`);
    rows.push({
      key: `local:${inst.id}`,
      scope: 'local',
      name: inst.name,
      subtitle: parts.join(' · '),
      state,
      dot: dotOf(state),
      detail,
      // 本机状态每次快照都是刚取的
      ageMs: 0,
      stale: false,
      error: inst.runtime.lastError
    });
  }

  for (const rb of remoteBots ?? []) {
    const ageMs = rb.checkedAt === null ? -1 : Math.max(0, now - rb.checkedAt);
    const stale = rb.checkedAt === null || ageMs > BOT_ROW_STALE_MS;
    rows.push({
      key: `remote:${rb.profileId}:${rb.dir}`,
      scope: 'remote',
      name: rb.profileName,
      subtitle: rb.dir,
      state: rb.state,
      dot: dotOf(rb.state),
      detail: rb.message,
      ageMs,
      stale,
      error: rb.error,
      mode: rb.mode,
      // P2-14：带上操作入口需要的两个标识（启停要用）
      profileId: rb.profileId,
      dir: rb.dir
    });
  }

  return rows;
}

/**
 * 把「多久前取的」写成人话。
 *
 * 关键：**从没有取到过**（ageMs < 0）与「取到但很旧」是两回事，不能都显示「0 秒前」。
 */
export function formatAge(ageMs: number): string {
  if (ageMs < 0) return '尚未取到';
  const sec = Math.round(ageMs / 1000);
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.round(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.round(hour / 24)} 天前`;
}

/** 汇总：给面板顶部的计数用。 */
export function summarizeBotRows(rows: BotStatusRow[]): {
  localTotal: number;
  localRunning: number;
  remoteTotal: number;
  remoteRunning: number;
  remoteStale: number;
} {
  let localTotal = 0;
  let localRunning = 0;
  let remoteTotal = 0;
  let remoteRunning = 0;
  let remoteStale = 0;
  for (const r of rows) {
    if (r.scope === 'local') {
      localTotal += 1;
      if (r.state === 'running') localRunning += 1;
    } else {
      remoteTotal += 1;
      if (r.state === 'running') remoteRunning += 1;
      if (r.stale) remoteStale += 1;
    }
  }
  return { localTotal, localRunning, remoteTotal, remoteRunning, remoteStale };
}
