/**
 * 本地 Bot 掉线监控（G-2）。
 *
 * ## 为什么需要它
 * 审计结论（B 类 #4）：远端有 webhook 通道，**本地 Bot 掉线却没有任何通知**。
 * 用户关掉应用窗口（挂托盘）后，Bot 掉了线他完全不知道，直到发现机器人不回了。
 *
 * ## 语义对齐 remote-watch.ts
 * 本地版复刻远端 `ncd-watch` 的核心语义，但**不复刻它的实现**（那边是远端 shell 脚本）：
 *
 * 1. **双层边沿**
 *    - 账号态（QQ 是否真的登录）是**主信号** —— 进程活着不代表 QQ 在线。
 *      QQ 被踢下线、账号在别的设备登录、内核起来了但没扫码，这三种情况进程都活着、端口都通，
 *      但机器人**根本收不到消息**。只看进程会漏报最常见的那类故障。
 *    - 账号态 `UNKNOWN` → 允许**进程层作回退边沿**（进程与 WebUI 同死时仍能告警）。
 * 2. **冷启动不告警**
 *    从未在线过（`None → OFFLINE`）不通知。刚装上就报假警会让人直接关掉这个功能。
 * 3. **边沿触发**
 *    只在 `ONLINE → OFFLINE` 通知，`OFFLINE → ONLINE` 可选发恢复通知。
 *    不然每 20 秒探一次会把你刷屏。
 * 4. **防抖**
 *    同一 Bot 两次掉线通知的最小间隔。
 *
 * ## 与远端的两点差异（有意为之）
 * - **不做「桌面端在场抑制」**：远端 watch 抑制是因为桌面端开着时会自己提示，避免双边重复告警。
 *   本地通知就是桌面端发的，没有「另一边」，不需要抑制。
 * - **默认间隔更长**（20s vs 远端 15s）：本地探活走的是用户本机的 WebUI，
 *   太频繁会占资源。
 *
 * ## 凭据约束（硬约束，来自 remote-watch 的教训）
 * `/api/auth/login` 按来源 IP 限流（3 次 / 60 秒）。反复登录会把用户浏览器和
 * WebUI 自己的额度一起吃光，连带把用户踢下线。所以：
 * - **优先复用**已经在内存里的 credential（用户开过 WebUI 时会有）
 * - 否则用 runtime 目录里的 token 登一次，**缓存复用**（默认 50 分钟）
 * - 登录失败 → 退避，不硬试
 *
 * 状态跨重启保留在 `local-watch-state.json`：否则每次重启应用都会「从未在线过」，
 * 或者反过来把上次的离线当成新的边沿。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { Bot } from '../shared/types';
import { listBots, botRunning, readTokenFromRuntime, startBot } from './bots';
import { loginCredential, postApi } from './api-client';
import { notify } from './notify';
import { logInfo, logWarn } from './log-tail';
import { runtime } from './runtime';

/* ============================== 类型 ============================== */

/** 进程层状态。 */
export type LocalProcState = 'UP' | 'DOWN';

/** 账号层状态（对齐远端的 LoginStatus）。 */
export type LocalLoginState = 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN';

/** 单个 Bot 的监控状态。 */
export interface LocalBotState {
  proc: LocalProcState;
  login: LocalLoginState;
  /** 上次掉线通知的时间戳（防抖用） */
  lastNotifyAt: number;
}

export interface LocalWatchSettings {
  /** 总开关 */
  enabled: boolean;
  /** webhook 地址（空 = 只走桌面通知） */
  webhook: string;
  /** webhook 的 Bearer 密钥（空 = 不带鉴权头） */
  webhookSecret: string;
  /** 探测间隔（秒） */
  intervalSec: number;
  /** 掉线通知的最小间隔（秒），0 = 不防抖 */
  debounceSec: number;
  /** 掉线后恢复时是否也通知 */
  notifyRecovered: boolean;
  /** 是否弹桌面通知 */
  desktopNotify: boolean;
  /* ------------------------- 离线自动重启（G-3） ------------------------- */
  /** 掉线后自动重启（默认关 —— 会真的拉起 QQ 进程） */
  autoRestartEnabled: boolean;
  /** 掉线后等多久再重启（秒） */
  autoRestartDelaySec: number;
  /** 连续最多重启几次；超过就放弃并通知 */
  autoRestartMaxCount: number;
  /** 重启后的宽限期（秒）：期内不判定「又掉线」 */
  autoRestartGraceSec: number;
}

export const DEFAULT_LOCAL_WATCH: LocalWatchSettings = {
  enabled: false,
  webhook: '',
  webhookSecret: '',
  intervalSec: 20,
  debounceSec: 300,
  notifyRecovered: false,
  desktopNotify: true,
  autoRestartEnabled: false,
  autoRestartDelaySec: 60,
  autoRestartMaxCount: 3,
  autoRestartGraceSec: 30
};

/** 对外暴露的监控快照（设置页显示用）。 */
export interface LocalWatchSnapshot {
  running: boolean;
  lastRunAt: number;
  bots: Record<string, LocalBotState>;
  /** 待执行 / 执行中的自动重启计划 */
  pending: Record<string, PendingRestart>;
  /** 最近一次投递结果（给用户看「到底发出去没有」） */
  lastDelivery?: { at: number; event: 'offline' | 'recovered' | 'autoRestartExhausted'; bot: string; ok: boolean; detail?: string };
}

/* ============================== 纯函数 ============================== */

/**
 * 边沿判定（纯函数，可单测）。
 *
 * @param prev 上一轮状态（`null` = 从未见过 = 冷启动）
 * @param cur  本轮状态
 * @returns 'offline' | 'recovered' | null
 */
export function detectEdge(
  prev: LocalBotState | undefined,
  cur: { proc: LocalProcState; login: LocalLoginState }
): 'offline' | 'recovered' | null {
  if (!prev) return null; // 冷启动：从没在线过 → 不告警

  // 账号态已知 → 账号层是主信号，进程层不参与边沿
  if (cur.login !== 'UNKNOWN') {
    if (prev.login === 'LOGGED_IN' && cur.login === 'LOGGED_OUT') return 'offline';
    if (prev.login === 'LOGGED_OUT' && cur.login === 'LOGGED_IN') return 'recovered';
    return null;
  }

  // 账号态未知 → 进程层作回退边沿
  if (prev.proc === 'UP' && cur.proc === 'DOWN') return 'offline';
  if (prev.proc === 'DOWN' && cur.proc === 'UP') return 'recovered';
  return null;
}

/**
 * 防抖判定（纯函数）。
 *
 * @param lastNotifyAt 上次通知时间戳（0 = 从未通知过）
 * @param debounceSec  最小间隔（秒），0 = 不防抖
 */
export function debounceAllows(lastNotifyAt: number, debounceSec: number, now = Date.now()): boolean {
  if (debounceSec <= 0) return true;
  if (!lastNotifyAt) return true;
  return now - lastNotifyAt >= debounceSec * 1000;
}

/**
 * 把登录态判定规则抽成纯函数（对齐 remote-watch 的判定顺序）。
 */
export function classifyLogin(
  info: Record<string, unknown> | null | undefined,
  status: Record<string, unknown> | null | undefined
): LocalLoginState {
  // 1. GetQQLoginInfo.online 优先
  const online = info?.online;
  if (typeof online === 'boolean') return online ? 'LOGGED_IN' : 'LOGGED_OUT';
  if (info?.isOffline === true) return 'LOGGED_OUT';
  if (info?.isLogin === true) return 'LOGGED_IN';
  if (info?.isLogin === false) return 'LOGGED_OUT';

  // 2. 退化到 CheckLoginStatus
  const sOnline = status?.online;
  if (typeof sOnline === 'boolean') return sOnline ? 'LOGGED_IN' : 'LOGGED_OUT';
  if (status?.isLogin === true) return 'LOGGED_IN';
  if (status?.isLogin === false) return 'LOGGED_OUT';

  // 3. 都拿不到 → UNKNOWN（此时由进程层兜底）
  return 'UNKNOWN';
}

/* ============================== 监控器 ============================== */

interface CredentialCache {
  credential: string;
  at: number;
}

/** credential 缓存时长：50 分钟（上游凭据最长 1 小时，留 10 分钟余量）。 */
const CREDENTIAL_TTL_MS = 50 * 60 * 1000;
/** 登录失败后的退避：65 秒（上游限流窗口 60 秒）。 */
const LOGIN_BACKOFF_MS = 65 * 1000;

/** 探测一个 Bot 的两层状态。 */
export type LocalProbe = (bot: Bot) => Promise<{ proc: LocalProcState; login: LocalLoginState }>;

/** Bot 列表来源。 */
export type LocalBotSource = () => Bot[];

/**
 * 绝对兜底上限。
 *
 * 用户把「最大重启次数」设成 0（不限）时，用它兜底 ——
 * 内核起不来时无限重启会把机器打满，这是不能接受的。
 */
export const ABSOLUTE_MAX_RESTARTS = 50;

/**
 * 判定「该不该安排一次自动重启」（纯函数）。
 *
 * ## 为什么要这么多条件
 * 自动重启会**真的拉起 QQ 进程**，所以必须收紧：
 * - 没开启 → 不做
 * - 这个 Bot **本来就在运行**（掉线前 proc=UP）→ 才重启。
 *   从没启动过的 Bot（用户没点过启动）不该被自动拉起来。
 * - 连续重启次数已达上限 → 放弃。
 *   否则内核起不来时会无限重启，把机器打满。
 * - 还在宽限期内 → 不重复安排（刚重启完，别再排一次）
 */
export function shouldScheduleRestart(
  settings: Pick<
    LocalWatchSettings,
    'autoRestartEnabled' | 'autoRestartDelaySec' | 'autoRestartMaxCount' | 'autoRestartGraceSec'
  >,
  prev: LocalBotState | undefined,
  pending: PendingRestart | undefined,
  now = Date.now()
): { ok: boolean; reason?: string } {
  if (!settings.autoRestartEnabled) return { ok: false, reason: '未开启自动重启' };
  if (!prev || prev.proc !== 'UP') return { ok: false, reason: '该 Bot 本来就没在运行' };
  if (pending && now < pending.graceUntil) return { ok: false, reason: '仍在重启宽限期内' };
  const attempts = pending?.attempts ?? 0;
  // 上限为 0 = 不限，但仍有绝对兜底（防无限重启）
  const limit = settings.autoRestartMaxCount > 0 ? settings.autoRestartMaxCount : ABSOLUTE_MAX_RESTARTS;
  if (attempts >= limit) {
    return { ok: false, reason: `连续重启已达上限（${limit} 次）` };
  }
  if (settings.autoRestartDelaySec < 0) return { ok: false, reason: '重启延迟不合法' };
  return { ok: true };
}

/** 待执行的重启计划。 */
export interface PendingRestart {
  /** 到期时间（已执行过时为 Infinity —— 等下一次掉线边沿再重新安排） */
  dueAt: number;
  /** 已尝试次数 */
  attempts: number;
  /** 宽限期结束时间（期内不判定「又掉线」） */
  graceUntil: number;
  /** 已执行过、正在等宽限期结束判定 */
  executed?: boolean;
  /** 已经用尽次数（不再安排） */
  exhausted?: boolean;
}

export class LocalWatch {
  private settings: LocalWatchSettings = { ...DEFAULT_LOCAL_WATCH };
  private timer: NodeJS.Timeout | null = null;
  private states: Record<string, LocalBotState> = {};
  private credentials = new Map<string, CredentialCache>();
  private loginBackoffUntil = new Map<string, number>();
  private lastRunAt = 0;
  private lastDelivery?: LocalWatchSnapshot['lastDelivery'];
  private statePath = '';
  private busy = false;
  /** 待执行的重启计划（按 Bot id） */
  private pending = new Map<string, PendingRestart>();
  /**
   * 测试接缝：注入 Bot 来源与探测器。
   *
   * 生产路径永远走默认值（`listBots` + 真实 HTTP 探活）。
   * 真机验证脚本用注入来构造「上轮在线、这轮离线」——
   * 因为真机上没有真的 QQ 实例在跑，而边沿判定必须拿到真实的前后两轮状态。
   */
  private botSource: LocalBotSource | null = null;
  private probeFn: LocalProbe | null = null;

  /** 注入 Bot 来源（测试用）。 */
  setBotSource(fn: LocalBotSource | null): void {
    this.botSource = fn;
  }

  /** 注入探测器（测试用）。 */
  setProbe(fn: LocalProbe | null): void {
    this.probeFn = fn;
  }

  /** 当前快照。 */
  snapshot(): LocalWatchSnapshot {
    return {
      running: this.timer !== null,
      lastRunAt: this.lastRunAt,
      bots: { ...this.states },
      pending: Object.fromEntries(this.pending),
      lastDelivery: this.lastDelivery
    };
  }

  /** 初始化（读状态文件）。 */
  init(userDataDir: string): void {
    this.statePath = path.join(userDataDir, 'local-watch-state.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8').replace(/^\uFEFF/, '')) as {
        bots?: Record<string, LocalBotState>;
        /** 重启计划也要跨重启保留 —— 否则重启计数会被清零，变成无限重启 */
        pending?: Record<string, PendingRestart>;
      };
      this.states = raw.bots ?? {};
      this.pending = new Map(Object.entries(raw.pending ?? {}));
    } catch {
      this.states = {};
      this.pending = new Map();
    }
  }

  /** 应用设置并按需启停。 */
  async apply(settings: LocalWatchSettings): Promise<void> {
    const wasRunning = this.timer !== null;
    this.settings = { ...DEFAULT_LOCAL_WATCH, ...settings };
    if (this.settings.enabled && !wasRunning) {
      await this.start();
    } else if (!this.settings.enabled && wasRunning) {
      this.stop();
    }
  }

  /** 启动轮询。 */
  async start(): Promise<void> {
    if (this.timer) return;
    const interval = Math.max(5, this.settings.intervalSec) * 1000;
    // 立刻跑一轮，不要等第一个间隔
    void this.tick();
    this.timer = setInterval(() => void this.tick(), interval);
    logInfo(`本地掉线监控已启动（间隔 ${this.settings.intervalSec}s）`);
  }

  /** 停止轮询。 */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logInfo('本地掉线监控已停止');
    }
  }

  /** 跑一轮探测 + 边沿判断 + 投递 + 重启调度。 */
  async tick(): Promise<void> {
    if (this.busy) return; // 上一轮还没跑完
    this.busy = true;
    try {
      const bots = this.botSource ? this.botSource() : listBots();
      // 先处理到期���重启（放前面：重启后本轮探测就能看到新状态）
      await this.runDueRestarts(bots);

      const next: Record<string, LocalBotState> = {};
      for (const bot of bots) {
        const prev = this.states[bot.id];
        const cur = await this.probe(bot);
        const pend = this.pending.get(bot.id);
        // 宽限期内不判定边沿 —— 刚重启完，不能因为「还没起来」就再判一次掉线
        const inGrace = Boolean(pend && Date.now() < pend.graceUntil);
        const edge = inGrace ? null : detectEdge(prev, cur);
        next[bot.id] = { ...cur, lastNotifyAt: prev?.lastNotifyAt ?? 0 };

        if (edge) {
          await this.fire(bot, edge, next[bot.id]);
          if (edge === 'offline') this.scheduleRestart(bot, prev);
        }

        /**
         * 宽限期结束 → 判定这次重启到底有没有救回来。
         *
         * 没有这一步会出大问题：重启后如果还是掉线，状态没变化（LOGGED_OUT→LOGGED_OUT），
         * 就**不会再产生掉线边沿**，于是没人去安排下一次重启 ——
         * 计划永远停在 pending 里，每到期就重复执行一次，变成**无限重启**。
         *
         * 所以这里显式做判定：宽限期到了还不在线 → 这次重启没成功 → 安排下一次
         * （attempts 沿用，所以连续失败会累加，达到上限就停）。
         */
        const pendNow = this.pending.get(bot.id);
        if (pendNow?.executed && Date.now() >= pendNow.graceUntil) {
          if (cur.login === 'LOGGED_IN') {
            logInfo(`「${bot.name}」已恢复在线，自动重启计数清零`);
            this.pending.delete(bot.id);
          } else {
            // 重启没救回来 → 再试一次（次数沿用）
            this.scheduleRestart(bot, prev, true);
          }
        }
      }
      // 只保留还在的 Bot 的状态
      this.states = next;
      this.lastRunAt = Date.now();
      this.persist();
    } catch (err) {
      logWarn(`本地掉线监控本轮失败：${(err as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /**
   * 安排一次自动重启。
   *
   * 不立刻重启 —— 掉线瞬间重启往往没用（内核可能正在启动、
   * 或者问题需要时间自愈），所以先等 `autoRestartDelaySec`。
   *
   * @param assumeRunning 这是**我们自己**重启过的 Bot —— 它的进程可能已经挂了，
   *                      不该被「本来就没在运行」这条规则拦下。
   */
  private scheduleRestart(bot: Bot, prev: LocalBotState | undefined, assumeRunning = false): void {
    const pend = this.pending.get(bot.id);
    const effectivePrev: LocalBotState | undefined = assumeRunning
      ? { proc: 'UP', login: prev?.login ?? 'UNKNOWN', lastNotifyAt: prev?.lastNotifyAt ?? 0 }
      : prev;
    const check = shouldScheduleRestart(this.settings, effectivePrev, pend);
    if (!check.ok) {
      if (check.reason?.includes('上限')) {
        // 次数用尽：只通知一次，不重复打扰
        if (!pend?.exhausted) {
          this.pending.set(bot.id, {
            ...(pend ?? { dueAt: 0, attempts: 0, graceUntil: 0 }),
            exhausted: true
          });
          void this.notifyAutoRestartExhausted(bot, pend?.attempts ?? 0);
        }
      }
      return;
    }
    const attempts = pend?.attempts ?? 0;
    const dueAt = Date.now() + Math.max(0, this.settings.autoRestartDelaySec) * 1000;
    this.pending.set(bot.id, { dueAt, attempts, graceUntil: 0, exhausted: false });
    logInfo(`「${bot.name}」掉线，${this.settings.autoRestartDelaySec}s 后自动重启（第 ${attempts + 1}/${this.settings.autoRestartMaxCount} 次）`);
  }

  /** 执行到期的重启计划。 */
  private async runDueRestarts(bots: Bot[]): Promise<void> {
    if (!this.settings.autoRestartEnabled) return;
    const now = Date.now();
    for (const [id, pend] of [...this.pending]) {
      if (pend.exhausted) continue;
      if (pend.executed) continue; // 已执行过，在等宽限期判定
      if (now < pend.dueAt) continue;
      const bot = bots.find((b) => b.id === id);
      if (!bot) {
        this.pending.delete(id);
        continue;
      }
      const attempts = pend.attempts + 1;
      const graceUntil = Date.now() + Math.max(0, this.settings.autoRestartGraceSec) * 1000;
      /**
       * 执行后把 dueAt 推到无穷 —— **不再自动重复执行**。
       *
       * 下一次重启必须由「宽限期结束仍未恢复」或「新的掉线边沿」来触发。
       * 否则计划会一直停在 pending 里，每到期就重启一次，变成无限重启。
       */
      this.pending.set(id, {
        dueAt: Number.MAX_SAFE_INTEGER,
        attempts,
        graceUntil,
        executed: true,
        exhausted: false
      });

      const r = await startBot(id).catch((err) => ({ ok: false, reason: (err as Error).message }));
      if (r.ok) {
        logInfo(`「${bot.name}」已自动重启（第 ${attempts}/${this.settings.autoRestartMaxCount} 次）`);
      } else {
        // 失败原因通常是「正在停止中」或「运行时被别的 Bot 占用」——
        // 属于可恢复的，等下一轮 delay 再试，不立刻重试
        logWarn(`「${bot.name}」自动重启失败：${r.reason ?? '未知原因'}`);
      }
    }
  }

  /** 连续重启用尽 → 通知用户（否则用户不知道为什么 Bot 不再被拉起）。 */
  private async notifyAutoRestartExhausted(bot: Bot, attempts: number): Promise<void> {
    const text = `机器人 ${bot.name}${bot.uin ? `（${bot.uin}）` : ''} 连续自动重启 ${attempts} 次仍未上线，已停止自动重启`;
    if (this.settings.desktopNotify) {
      try {
        notify('自动重启已停止', text);
      } catch {
        /* 忽略 */
      }
    }
    await this.deliverWebhook('autoRestartExhausted', bot, text);
    logWarn(text);
  }

  /** 探测单个 Bot 的两层状态。 */
  private async probe(bot: Bot): Promise<{ proc: LocalProcState; login: LocalLoginState }> {
    if (this.probeFn) return this.probeFn(bot);
    const proc: LocalProcState = botRunning(bot.id) ? 'UP' : 'DOWN';
    // 进程都没了，账号态无从谈起（省一次 HTTP）
    if (proc === 'DOWN') return { proc, login: 'UNKNOWN' };

    const port = bot.port;
    if (!port) return { proc, login: 'UNKNOWN' };

    const credential = await this.credentialFor(bot, port);
    if (!credential) return { proc, login: 'UNKNOWN' };

    try {
      const [infoRes, statusRes] = await Promise.all([
        postApi<Record<string, unknown>>('/api/QQLogin/GetQQLoginInfo', {}, port, credential, 2500).catch(() => null),
        postApi<Record<string, unknown>>('/api/QQLogin/CheckLoginStatus', {}, port, credential, 2500).catch(() => null)
      ]);
      const info = (infoRes?.data?.data ?? infoRes?.data ?? null) as Record<string, unknown> | null;
      const status = (statusRes?.data?.data ?? statusRes?.data ?? null) as Record<string, unknown> | null;
      return { proc, login: classifyLogin(info, status) };
    } catch {
      return { proc, login: 'UNKNOWN' };
    }
  }

  /**
   * 取该 Bot 的 WebUI credential。
   *
   * 优先复用内存里已有的（用户开过 WebUI 时 webui.ts 会放进去），
   * 否则用 runtime 目录里的 token 登一次并缓存。
   */
  private async credentialFor(bot: Bot, port: number): Promise<string | null> {
    // 1. 已有缓存且没过期
    const cached = this.credentials.get(bot.id);
    if (cached && Date.now() - cached.at < CREDENTIAL_TTL_MS) return cached.credential;

    // 2. 复用 WebUI 会话里的 credential（不额外消耗登录配额）
    const shared = runtime.credentials.get(bot.id);
    if (shared) {
      this.credentials.set(bot.id, { credential: shared, at: Date.now() });
      return shared;
    }

    // 3. 登录退避中 → 本轮不试
    const until = this.loginBackoffUntil.get(bot.id) ?? 0;
    if (Date.now() < until) return null;

    // 4. 登一次
    const token = readTokenFromRuntime(bot.runtimeRoot);
    if (!token) return null;
    try {
      const res = await loginCredential(token, port);
      const credential = res?.data?.Credential;
      if (res?.code !== 0 || !credential) {
        this.loginBackoffUntil.set(bot.id, Date.now() + LOGIN_BACKOFF_MS);
        return null;
      }
      this.credentials.set(bot.id, { credential, at: Date.now() });
      return credential;
    } catch {
      this.loginBackoffUntil.set(bot.id, Date.now() + LOGIN_BACKOFF_MS);
      return null;
    }
  }

  /** 触发通知。 */
  private async fire(bot: Bot, edge: 'offline' | 'recovered', state: LocalBotState): Promise<void> {
    if (edge === 'recovered' && !this.settings.notifyRecovered) return;
    if (edge === 'offline') {
      if (!debounceAllows(state.lastNotifyAt, this.settings.debounceSec)) {
        logInfo(`「${bot.name}」掉线通知在防抖窗口内，暂不投递`);
        return;
      }
      state.lastNotifyAt = Date.now();
    }

    const label = `${bot.name}${bot.uin ? `（${bot.uin}）` : ''}`;
    const text =
      edge === 'offline'
        ? `机器人 ${label} 已掉线`
        : `机器人 ${label} 已恢复上线`;

    if (this.settings.desktopNotify) {
      try {
        notify('Bot 状态变化', text);
      } catch {
        /* 桌面通知失败不影响 webhook */
      }
    }

    const ok = await this.deliverWebhook(edge, bot, text);
    this.lastDelivery = { at: Date.now(), event: edge, bot: label, ok, detail: ok ? undefined : 'webhook 投递失败' };
    logInfo(`${text}${ok ? '（webhook 已投递）' : this.settings.webhook ? '（webhook 投递失败）' : ''}`);
  }

  /**
   * 投递 webhook。
   *
   * payload 对齐远端 watch 的格式（`event` / `time` / `host` / `source` / `target`），
   * 额外带上本地特有的 bot 字段。
   */
  private async deliverWebhook(event: 'offline' | 'recovered' | 'autoRestartExhausted', bot: Bot, text: string): Promise<boolean> {
    const url = this.settings.webhook.trim();
    if (!url) return false;
    const body = JSON.stringify({
      event,
      time: new Date().toISOString(),
      host: os.hostname(),
      source: 'local-watch',
      target: bot.name,
      bot: { id: bot.id, name: bot.name, uin: bot.uin, backend: bot.backend },
      message: text
    });
    return postWebhook(url, this.settings.webhookSecret, body);
  }

  /** 状态落盘（跨重启保留边沿基准与重启计数）。 */
  private persist(): void {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(
        this.statePath,
        JSON.stringify({ bots: this.states, pending: Object.fromEntries(this.pending) }, null, 2),
        'utf8'
      );
    } catch {
      /* 存不了不影响监控 */
    }
  }
}

/**
 * POST 一个 webhook（10 秒超时，失败不抛）。
 *
 * 与远端 watch 的 curl 行为对齐：`POST` + `Content-Type: application/json`，
 * 可选 `Authorization: Bearer`。
 */
export function postWebhook(url: string, secret: string, body: string): Promise<boolean> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      resolve(false);
      return;
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body))
    };
    if (secret) headers.Authorization = `Bearer ${secret}`;
    const req = http.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        method: 'POST',
        headers,
        timeout: 10_000
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    req.write(body);
    req.end();
  });
}

/** 全局单例。 */
export const localWatch = new LocalWatch();
