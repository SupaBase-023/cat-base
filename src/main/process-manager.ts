import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { ActionName, ActionResult, Instance } from '../shared/types';
import { getBundle, getInstance, updateInstance } from './config';
import { logError, logInfo, logOk, logWarn } from './log-tail';
import { notify } from './notify';
import { emitToast } from './events';
import { runtime, getRuntime, clearInstanceTimers } from './runtime';
import { refreshNow, instanceProcessPids, pidsListeningOnPort } from './status';
import { resolveActualPort, webuiFeatureProbe } from './port-resolver';
import { fetchQQInfo } from './api-client';

/**
 * 启动器策略分派（ux-spec §4）：按 launchType 选择不同实现。
 * 账号不预设；external 只做探活管理；僵尸兜底与 45s 超时沿用旧逻辑但不含任何账号判断。
 */

const START_TIMEOUT_S = 45;
const STOP_TIMEOUT_S = 20;
const RESTART_GAP_MS = 1500;
/** 两次启动之间的最小间隔：QQ 冷启动互斥，串行排队避免互相抢锁。 */
const LAUNCH_GAP_MS = 8000;
let nextLaunchAt = 0;

function resolveEntry(instance: Instance): { cmd: string; args: string[]; cwd?: string } | null {
  switch (instance.launchType) {
    case 'onekey': {
      if (instance.bootEntry && fs.existsSync(instance.bootEntry)) {
        return { cmd: instance.bootEntry, args: [], cwd: instance.shellDir };
      }
      if (instance.qqPath && fs.existsSync(instance.qqPath)) {
        return { cmd: instance.qqPath, args: [], cwd: path.dirname(instance.qqPath) };
      }
      return null;
    }
    case 'shell-node': {
      const node = instance.nodePath ?? 'node';
      const entry = instance.entryFile ?? (instance.shellDir ? path.join(instance.shellDir, 'napcat.mjs') : '');
      if (!entry || !fs.existsSync(entry)) return null;
      return { cmd: node, args: [entry], cwd: instance.shellDir ?? path.dirname(entry) };
    }
    case 'framework': {
      const entry = instance.entryFile;
      if (!entry || !fs.existsSync(entry)) return null;
      const cmd = instance.nodePath ?? process.execPath;
      return { cmd, args: [entry], cwd: instance.frameworkDir ?? path.dirname(entry) };
    }
    case 'external':
      return null; // 外部实例由用户自行启动，外壳只探活与管理
  }
}

function launch(instance: Instance): ActionResult {
  if (instance.launchType === 'external') {
    return { ok: true }; // 纯管理，等待探活
  }
  const entry = resolveEntry(instance);
  if (!entry) {
    return { ok: false, reason: `未找到有效的启动入口（${instance.launchType}），请在设置中检查路径` };
  }
  try {
    const child: ChildProcess = spawn(entry.cmd, entry.args, {
      cwd: entry.cwd,
      windowsHide: true,
      shell: false,
      stdio: 'ignore',
      detached: false
    });
    const list = runtime.children.get(instance.id) ?? [];
    list.push(child);
    runtime.children.set(instance.id, list);
    child.on('error', (err) => logError(`启动 ${instance.name} 失败：${err.message}`));
    child.on('exit', () => {
      const cur = runtime.children.get(instance.id) ?? [];
      runtime.children.set(instance.id, cur.filter((c) => c !== child));
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `启动失败：${(e as Error).message}` };
  }
}

/** 按精确 PID 结束进程树；只作用于本实例的进程，不碰用户的 QQNT。 */
function killPids(pids: number[]): Promise<void> {
  const valid = Array.from(new Set(pids.filter((p) => Number.isInteger(p) && p > 0)));
  return valid.reduce(
    (chain, pid) => chain.then(() => new Promise<void>((resolve) => {
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 4000, windowsHide: true }, () => resolve());
    })),
    Promise.resolve()
  );
}

/** 同 Shell 目录只能跑一个账号：QQ 单实例互斥，抢先启动只会互相杀掉。 */
function shellDirConflict(instance: Instance): Instance | undefined {
  const norm = (p?: string): string => (p ?? '').replace(/[\\/]+$/, '').toLowerCase();
  const mine = norm(instance.shellDir);
  if (!mine) return undefined;
  return getBundle().instances.find((o) =>
    o.id !== instance.id && norm(o.shellDir) === mine && getRuntime(o.id).status === 'running'
  );
}

function precheck(instance: Instance): ActionResult {
  const state = getRuntime(instance.id);
  if (state.pending !== 'none') return { ok: false, reason: '该实例正在进行中，已忽略重复操作' };
  if (instance.launchType !== 'external' && !resolveEntry(instance)) {
    return { ok: false, reason: '启动入口缺失或路径失效，请检查实例配置' };
  }
  return { ok: true };
}

/** 启动后动态解析端口并写回实例（不写死 6099）。 */
function attachPort(instance: Instance): void {
  const state = getRuntime(instance.id);
  state.portState = 'probing';
  void resolveActualPort(instance, getBundle().settings.portStartHint).then((result) => {
    if (!result) {
      state.portState = 'pending';
      return;
    }
    state.portState = result.state;
    if (instance.webuiPort !== result.port) {
      updateInstance(instance.id, { webuiPort: result.port, portSource: 'discovered' });
      logInfo(`${instance.name} 实际 WebUI 端口 ${result.port}${result.offset ? `（+${result.offset}）` : ''}`);
      refreshNow();
    }
  });
}

function beginStart(instance: Instance, silent: boolean): ActionResult {
  const state = getRuntime(instance.id);
  const check = precheck(instance);
  if (!check.ok) return check;

  const clash = shellDirConflict(instance);
  if (clash) {
    return {
      ok: false,
      reason: `与「${clash.name}」共用同一 Shell 目录；QQ 单实例互斥，请先停止它，或为该账号复制一份 Shell 目录`
    };
  }

  clearInstanceTimers(instance.id);
  state.pending = 'starting';
  state.desiredRunning = true;
  state.startTimedOut = false;
  state.zombiePids = [];
  state.status = 'starting';
  state.lastError = undefined;

  if (instance.launchType === 'external') {
    logInfo(`管理外部实例 ${instance.name}（不启动进程，等待探活）…`);
  } else {
    logInfo(`启动 ${instance.name}（${instance.launchType}）…`);
    const wait = Math.max(0, nextLaunchAt - Date.now());
    nextLaunchAt = Date.now() + wait + LAUNCH_GAP_MS;
    const doLaunch = (): void => {
      state.queued = false;
      const r = launch(instance);
      if (!r.ok) {
        state.pending = 'none';
        state.status = 'error';
        state.lastError = r.reason;
        logError(`启动失败：${r.reason}`);
        refreshNow();
        return;
      }
      logInfo(`${instance.name} 进程已拉起`);
      refreshNow();
    };
    if (wait > 0) {
      state.queued = true;
      logInfo(`${instance.name} 排队启动（约 ${Math.round(wait / 1000)}s 后执行，多账号串行）`);
      const t = setTimeout(doLaunch, wait);
      t.unref?.();
    } else {
      doLaunch();
    }
  }
  attachPort(instance);
  refreshNow();

  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
    const port = getInstance(instance.id)?.webuiPort;
    void (async () => {
      const ready = port ? await webuiFeatureProbe(port) : false;
      const probed = await instanceProcessPids(instance);
      const count = probed === null ? state.processCount : probed.length;
      const online = ready || (instance.launchType === 'external' && count > 0);
      if (online || ticks >= START_TIMEOUT_S) {
        const t = runtime.startTimers.get(instance.id);
        if (t) clearInterval(t);
        runtime.startTimers.delete(instance.id);
        state.pending = 'none';
        if (online) {
          logOk(`${instance.name} 已就绪${port ? `，WebUI :${port}` : ''}`);
          if (!silent) {
            emitToast(`${instance.name} 启动完成`, 'success');
            notify(`${instance.name} 已启动`, `WebUI${port ? ` :${port}` : ''} 已就绪。`);
          }
        } else {
          state.startTimedOut = true;
          const p = port ? ` :${port}` : '';
          logError(`启动超时：${instance.name} WebUI${p} 未在 ${START_TIMEOUT_S}s 内就绪`);
          if (!silent) {
            emitToast('启动超时，请查看日志', 'error', 5000);
            notify(`${instance.name} 启动超时`, `WebUI${p} 未在 ${START_TIMEOUT_S} 秒内就绪。`);
          }
        }
        refreshNow();
      }
    })();
  }, 1000);
  runtime.startTimers.set(instance.id, timer);
  timer.unref?.();
  return { ok: true };
}

function beginStop(instance: Instance, silent: boolean): void {
  const state = getRuntime(instance.id);
  if (state.pending !== 'none') return;
  clearInstanceTimers(instance.id);
  state.pending = 'stopping';
  state.desiredRunning = false;
  state.stopTimedOut = false;
  state.zombiePids = [];
  state.status = 'stopping';
  logInfo(`停止 ${instance.name}…`);

  if (instance.launchType === 'external') {
    state.pending = 'none';
    state.processCount = 0;
    state.status = 'idle';
    logOk(`${instance.name} 已标记为未运行（外部实例不再管理）`);
    refreshNow();
    return;
  }

  const children = runtime.children.get(instance.id) ?? [];
  for (const child of children) {
    try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
  }

  const finish = (cleared: boolean, remaining: number[]): void => {
    const t = runtime.stopTimers.get(instance.id);
    if (t) clearInterval(t);
    runtime.stopTimers.delete(instance.id);
    state.pending = 'none';
    state.stopTimedOut = !cleared;
    state.zombiePids = remaining;
    state.status = cleared ? 'idle' : 'error';
    if (cleared) {
      state.processCount = 0;
      runtime.children.set(instance.id, []);
      logOk(`${instance.name} 已停止`);
      if (!silent) emitToast(`${instance.name} 已停止`, 'success');
    } else {
      logError(`${instance.name} 停止失败：仍有 ${remaining.length} 个进程未结束（PID ${remaining.join(', ')}）`);
      if (!silent) emitToast('停止失败，仍有残留进程，请查看日志', 'error', 5000);
      notify(`${instance.name} 停止失败`, `仍有 ${remaining.length} 个进程未结束。`);
    }
    refreshNow();
  };

  // 关键修复：按实例路径定位真实 QQ 进程（可能是上次运行留下的、并非本会话子进程），
  // 用 taskkill /T /F 结束整棵进程树。只有「探测明确成功且进程为 0 且端口已关闭」
  // 才报“已停止”。探测失败(null)绝不当成 0 进程——那正是假停止的根因。
  const finishWithProbe = (probed: number[] | null, portPids: number[]): void => {
    if (probed === null) {
      // 探测手段都失败：如实报错，保持 error 状态，绝不误报已停止。
      const fallback = portPids.length ? `，端口占用 PID [${portPids.join(', ')}]` : '';
      logError(`${instance.name} 停止状态无法确认（进程探测失败）${fallback}，请查看进程管理器`);
      finish(false, portPids);
      return;
    }
    const effective = Array.from(new Set([...probed, ...portPids]));
    if (effective.length === 0) {
      finish(true, []);
    } else {
      logError(`${instance.name} 仍有 ${effective.length} 个进程未结束（PID ${effective.join(', ')}）`);
      finish(false, effective);
    }
  };

  void (async () => {
    const port = getInstance(instance.id)?.webuiPort;
    // 两路探测并行：CIM 按路径（准）+ netstat 按端口（快、可兜底 CIM 超时）。
    const [initial, portPids] = await Promise.all([
      instanceProcessPids(instance),
      port ? pidsListeningOnPort(port) : Promise.resolve([] as number[])
    ]);
    const childPids = children.map((c) => c.pid ?? 0).filter((p) => Number.isInteger(p) && p > 0);
    const targets = Array.from(new Set([
      ...(initial ?? []), // 探测失败时也要把端口反查到的 PID 纳入
      ...portPids,
      ...childPids
    ]));
    if (targets.length > 0) {
      logInfo(`结束 ${targets.length} 个进程（PID ${targets.join(', ')}）`);
      await killPids(targets);
    } else if (initial === null) {
      logWarn('进程探测超时且端口无占用，继续观察确认…');
    }

    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      void (async () => {
        const [probed, owners] = await Promise.all([
          instanceProcessPids(instance),
          port ? pidsListeningOnPort(port) : Promise.resolve([] as number[])
        ]);
        const effective = probed === null ? owners : Array.from(new Set([...probed, ...owners]));
        const portClosed = !port || !(await webuiFeatureProbe(port));

        if (effective.length === 0 && portClosed) {
          // 进程清空 且 端口关闭 → 确认已停止
          finishWithProbe(probed, owners);
          return;
        }
        if (effective.length > 0 && ticks >= STOP_TIMEOUT_S) {
          // 超时：对仍存在的进程强制再杀一次，然后做最终判定
          logWarn(`停止超时，强制结束剩余 ${effective.length} 个进程…`);
          await killPids(effective);
          const [after, ownersAfter] = await Promise.all([
            instanceProcessPids(instance),
            port ? pidsListeningOnPort(port) : Promise.resolve([] as number[])
          ]);
          finishWithProbe(after, ownersAfter);
          return;
        }
        if (ticks >= STOP_TIMEOUT_S) {
          // 进程探测一直失败但端口已关：如实报无法确认，不误报成功
          logWarn('停止确认超时：进程探测持续失败');
          finishWithProbe(probed, owners);
        }
      })();
    }, 1000);
    runtime.stopTimers.set(instance.id, timer);
    timer.unref?.();
  })();
}

async function beginRestart(instance: Instance): Promise<ActionResult> {
  const state = getRuntime(instance.id);
  if (state.pending !== 'none') return { ok: false, reason: '正在进行中' };
  if (instance.launchType === 'external') return { ok: false, reason: '外部实例请在其自身环境重启' };
  logInfo(`重启 ${instance.name}…`);
  state.queued = true;
  beginStop(instance, true);
  await new Promise<void>((resolve) => {
    const watcher = setInterval(() => {
      if (getRuntime(instance.id).pending !== 'none') return;
      clearInterval(watcher);
      resolve();
    }, 700);
    watcher.unref?.();
  });
  state.queued = false;
  // 停止阶段是否成功看明确的 error 状态（进程探测可能失败，processCount 不可靠）。
  if (state.status === 'error' || state.stopTimedOut || state.zombiePids.length > 0) {
    logError('重启失败：停止阶段未完成，已取消启动');
    emitToast('重启失败，请查看日志', 'error', 5000);
    refreshNow();
    return { ok: false, reason: '停止阶段未完成' };
  }
  await new Promise((resolve) => setTimeout(resolve, RESTART_GAP_MS));
  const r = beginStart(instance, true);
  if (r.ok) {
    logOk(`${instance.name} 重启完成`);
    emitToast(`${instance.name} 重启完成`, 'success');
  }
  return r;
}

export async function performAction(name: ActionName, instanceId?: string): Promise<ActionResult> {
  const id = instanceId ?? getBundle().activeInstanceId;
  const instance = id ? getInstance(id) : undefined;
  if (!instance) return { ok: false, reason: '未选中实例' };
  const state = getRuntime(instance.id);

  switch (name) {
    case 'start': {
      const r = beginStart(instance, false);
      if (r.ok) refreshNow();
      return r;
    }
    case 'stop': {
      // 不再用缓存的 processCount 判断是否可停止：进程可能是上次运行留下的，
      // 交给 beginStop 按实例路径实际探测并终结，避免“假停止”。
      beginStop(instance, false);
      return { ok: true };
    }
    case 'restart':
      return beginRestart(instance);
    case 'reconnect': {
      attachPort(instance);
      emitToast('正在重新探测端口', 'info');
      return { ok: true };
    }
    case 'abort': {
      clearInstanceTimers(instance.id);
      state.pending = 'none';
      state.startTimedOut = false;
      state.stopTimedOut = false;
      state.zombiePids = [];
      state.status = 'idle';
      logInfo(`${instance.name} 已清除错误状态`);
      refreshNow();
      return { ok: true };
    }
  }
}

export function isPending(id?: string): boolean {
  if (!id) return Array.from(runtime.states.values()).some((s) => s.pending !== 'none');
  return getRuntime(id).pending !== 'none';
}

export function shutdownProcessManager(): void {
  for (const id of runtime.children.keys()) {
    const children = runtime.children.get(id) ?? [];
    for (const child of children) {
      try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
    }
  }
  runtime.children.clear();
}

/** 低频回填选号结果：只把 WebUI 已登录账号写入 Instance.uin（可选字段）。 */
export async function syncAccount(instance: Instance): Promise<void> {
  const port = instance.webuiPort;
  if (!port) return;
  const info = await fetchQQInfo(port, runtime.credentials.get(instance.id));
  if (!info) return;
  if (info.uin && /^\d+$/.test(String(info.uin)) && info.uin !== instance.uin) {
    updateInstance(instance.id, { uin: String(info.uin) });
  }
  runtime.accounts.set(instance.id, { uin: String(info.uin ?? instance.uin ?? ''), nick: String(info.nick ?? '') });
}
