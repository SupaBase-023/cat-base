import type { ChildProcess } from 'node:child_process';
import type { AuthState, InstanceRuntime } from '../shared/types';

/** 进程内共享的可变运行态，避免 status / process / webui 之间循环依赖。全部按实例隔离。 */
export function emptyRuntime(): InstanceRuntime {
  return {
    status: 'unconfigured',
    pending: 'none',
    desiredRunning: false,
    portState: 'pending',
    authState: 'unknown',
    processCount: 0,
    zombiePids: [],
    endpointCount: 0,
    endpointTotal: 0,
    startTimedOut: false,
    stopTimedOut: false,
    queued: false
  };
}

export const runtime = {
  /** 每实例运行态（会话内，不持久化） */
  states: new Map<string, InstanceRuntime>(),
  /** 每实例启动 / 停止 / 重启计时器 */
  startTimers: new Map<string, NodeJS.Timeout>(),
  stopTimers: new Map<string, NodeJS.Timeout>(),
  gapTimers: new Map<string, NodeJS.Timeout>(),
  /** 每实例由外壳拉起的进程（用于精确结束，不误杀其它实例） */
  children: new Map<string, ChildProcess[]>(),
  /** 每实例内存凭据，绝不写盘、不写日志 */
  credentials: new Map<string, string>(),
  credentialOkAt: new Map<string, number>(),
  authStates: new Map<string, AuthState>(),
  autoReloginUsed: new Set<string>(),
  reloginInFlight: new Set<string>(),
  /** 选号回填的脱敏账号信息 */
  accounts: new Map<string, { uin: string; nick: string }>(),
  webviewFocused: false,
  quitting: false,
  cpuPrevious: [] as number[]
};

export function getRuntime(id: string): InstanceRuntime {
  let state = runtime.states.get(id);
  if (!state) {
    state = emptyRuntime();
    runtime.states.set(id, state);
  }
  return state;
}

export function clearInstanceTimers(id: string): void {
  for (const map of [runtime.startTimers, runtime.stopTimers, runtime.gapTimers]) {
    const timer = map.get(id);
    if (timer) clearInterval(timer);
    map.delete(id);
  }
}

export function clearAllTimers(): void {
  for (const id of [...runtime.startTimers.keys(), ...runtime.stopTimers.keys(), ...runtime.gapTimers.keys()]) {
    clearInstanceTimers(id);
  }
}
