/**
 * 远端 Bot 状态采集（P2-11）：把「远端跑着的 Bot」并入底座状态面板。
 *
 * 【为什么单独一个模块，而不是塞进 status.ts 的 1.5s 轮询】
 *   status.ts 的快照每 1.5s 刷新一次，里面全是本机取证（进程 / 端口 / 磁盘），
 *   一次几十毫秒。远端状态要走 SSH：握手 + 执行 + 关闭，实测 1~3s。
 *   把 SSH 塞进 1.5s 的循环里，等于每 1.5s 建一条 SSH 连接 —— 网络打满、
 *   面板卡住、日志刷屏。所以这里**独立慢轮询 + 缓存**，status.ts 只读缓存。
 *
 * 【新鲜度必须写清楚】
 *   远端状态天生比本机「旧」。面板上每条远端状态都带 checkedAt，
 *   渲染层按它算出「多久前取的」，超过阈值显示「已过期」而不是假装是现在。
 *
 * 【密码认证的远端不轮询】
 *   密码不落盘（安全约束），后台没法重连，所以密码认证的远端**不参与自动轮询**，
 *   面板上如实显示「需要密码，无法后台轮询」，而不是假装它是 stopped。
 *   密钥认证的档案才能无人值守。
 */
import type { RemoteBotStatusView, RemoteProfile, RemoteRunState } from '../shared/types';
import { BOT_ROW_STALE_MS } from '../shared/bot-status-view';
import { deployModeOf, listRemoteBots, remoteStatus, type RemoteBotRecord } from './remote-bot';
import { logWarn } from './log-tail';

/** 远端状态轮询间隔。SSH 一轮要几秒，15s 足够密也不会打满网络。 */
export const REMOTE_POLL_MS = 15_000;

/**
 * 超过这个时长没更新过，就认为状态「已过期」。
 *
 * 单一来源：定义在 shared/bot-status-view.ts（渲染层画「已过期」用的是同一个值）。
 * 以前这里自己写一份 45_000，两处各写一遍必然会漂 —— 漂了就会出现
 * 「主进程认为过期、界面说不过期」的矛盾。
 */
export const REMOTE_STALE_MS = BOT_ROW_STALE_MS;

/** 缓存键：同一个远端档案可能部署到多个目录。 */
function cacheKey(profileId: string, dir: string): string {
  return `${profileId}::${dir}`;
}

let getProfiles: () => RemoteProfile[] = () => [];
const cache = new Map<string, RemoteBotStatusView>();
let timer: NodeJS.Timeout | null = null;
let polling = false;

/** 注入档案来源（由 main/index.ts 传入，避免这里直接依赖 v3 造成循环引用）。 */
export function initRemoteStatus(getProfileList: () => RemoteProfile[]): void {
  getProfiles = getProfileList;
}

/* ----------------------------- 纯逻辑（可审计） ----------------------------- */

/** 把内核/远端返回的状态映射成展示用的运行态。 */
function toRunState(state: RemoteRunState, ok: boolean): RemoteRunState {
  if (!ok) return 'unknown';
  return state;
}

/**
 * 组装「远端 Bot 面板行」。
 *
 * 纯函数：给定本机的部署记录、档案列表、缓存和当前时间，
 * 产出要下发给渲染层的行数组。不做任何 IO，所以审计脚本能直接 require 它做真值测试。
 */
export function buildRemoteBotViews(
  records: RemoteBotRecord[],
  profiles: RemoteProfile[],
  cacheMap: Map<string, RemoteBotStatusView>,
  modeOf: (profileId: string) => 'native' | 'docker' = () => 'native'
): RemoteBotStatusView[] {
  const out: RemoteBotStatusView[] = [];
  for (const rec of records) {
    const profile = profiles.find((p) => p.id === rec.profileId);
    const mode = modeOf(rec.profileId);
    const key = cacheKey(rec.profileId, rec.dir);
    const cached = cacheMap.get(key);

    if (!profile) {
      // 档案被删了但部署记录还在 —— 这是真实存在的状态，要说清楚而不是显示「未运行」。
      out.push({
        profileId: rec.profileId,
        profileName: '（档案已删除）',
        dir: rec.dir,
        mode,
        state: 'unknown',
        message: '远端档案已被删除，部署记录还留着',
        checkedAt: null,
        error: '远端档案不存在'
      });
      continue;
    }

    if (profile.authMethod !== 'key') {
      // 密码认证：后台拿不到密码，不能自动轮询。
      out.push({
        profileId: rec.profileId,
        profileName: profile.name,
        dir: rec.dir,
        mode,
        state: 'unknown',
        message: '密码认证的远端无法后台轮询（密码不落盘），请到「远端」页手动查',
        checkedAt: cached?.checkedAt ?? null,
        error: '需要密码'
      });
      continue;
    }

    if (cached) {
      // 缓存命中：状态保留原样，但把「多久前取的」如实带出去。
      out.push({ ...cached, mode });
      continue;
    }

    out.push({
      profileId: rec.profileId,
      profileName: profile.name,
      dir: rec.dir,
      mode,
      state: 'unknown',
      message: '正在采集远端状态…',
      checkedAt: null
    });
  }
  return out;
}

/** 远端状态是否已过期（超过阈值没更新）。 */
export function isRemoteViewStale(view: RemoteBotStatusView, now: number): boolean {
  if (view.checkedAt === null) return true;
  return now - view.checkedAt > REMOTE_STALE_MS;
}

/* ------------------------------ 采集与缓存 ------------------------------ */

/** 采集单只远端 Bot 的状态并写缓存。 */
async function pollOne(rec: RemoteBotRecord, profile: RemoteProfile): Promise<void> {
  const key = cacheKey(rec.profileId, rec.dir);
  const prev = cache.get(key);
  try {
    const st = await remoteStatus(profile, undefined, rec.dir);
    /**
     * 【关键】采集失败 ≠ Bot 停止。
     *
     * `remoteStatus()` 在连不上时**不抛异常**，而是返回 { ok:false, state:'unknown' }。
     * 如果直接把 st.state 写进缓存，远端一台 SSH 抖一下，面板上的「运行中」就会
     * 变成 unknown —— 用户会以为 Bot 挂了，其实只是这次没连上。
     * 所以：ok=false 时保留上次的状态，另行记 error。
     */
    if (!st.ok) {
      cache.set(key, {
        profileId: rec.profileId,
        profileName: profile.name,
        dir: rec.dir,
        mode: deployModeOf(rec.profileId),
        state: prev?.state ?? 'unknown',
        message: prev?.message ?? '采集失败',
        uptime: prev?.uptime,
        lastLog: prev?.lastLog,
        checkedAt: prev?.checkedAt ?? null,
        error: st.message
      });
      return;
    }
    cache.set(key, {
      profileId: rec.profileId,
      profileName: profile.name,
      dir: rec.dir,
      mode: deployModeOf(rec.profileId),
      state: toRunState(st.state, st.ok),
      message: st.message,
      uptime: st.uptime,
      lastLog: st.lastLog,
      checkedAt: Date.now(),
      error: undefined
    });
  } catch (err) {
    cache.set(key, {
      profileId: rec.profileId,
      profileName: profile.name,
      dir: rec.dir,
      mode: deployModeOf(rec.profileId),
      // 采集失败 ≠ 停止。保留上次的状态，另行标注错误。
      state: prev?.state ?? 'unknown',
      message: prev?.message ?? '采集失败',
      uptime: prev?.uptime,
      lastLog: prev?.lastLog,
      checkedAt: prev?.checkedAt ?? null,
      error: (err as Error).message
    });
  }
}

/**
 * 立刻采集一轮所有可轮询的远端 Bot。
 *
 * 串行执行：并发建多条 SSH 连接对服务器和网络都不友好，而且慢轮询不需要快。
 */
export async function refreshRemoteStatuses(): Promise<RemoteBotStatusView[]> {
  if (polling) return getRemoteBotViews();
  polling = true;
  try {
    const profiles = getProfiles();
    const records = listRemoteBots();
    for (const rec of records) {
      const profile = profiles.find((p) => p.id === rec.profileId);
      if (!profile) continue;
      if (profile.authMethod !== 'key') continue; // 密码认证没法后台连
      await pollOne(rec, profile);
    }
  } catch (err) {
    logWarn(`远端状态采集异常：${(err as Error).message}`);
  } finally {
    polling = false;
  }
  return getRemoteBotViews();
}

/** 读缓存（不发网络请求）。status.ts 的 1.5s 快照走这里。 */
export function getRemoteBotViews(): RemoteBotStatusView[] {
  return buildRemoteBotViews(listRemoteBots(), getProfiles(), cache, deployModeOf);
}

/** 启动慢轮询。 */
export function startRemoteStatusLoop(): void {
  if (timer) return;
  void refreshRemoteStatuses();
  timer = setInterval(() => { void refreshRemoteStatuses(); }, REMOTE_POLL_MS);
  timer.unref?.();
}

/** 停止慢轮询（退出时调用，别留后台 SSH 往返）。 */
export function stopRemoteStatusLoop(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
