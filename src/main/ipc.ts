import { mcpService } from './mcp-service';
import { countEncryptedSecrets, findSecretSlots, getSecretWarnings, isSecretStorageAvailable } from './secret-store';
import { SECRET_FILES } from './secret-fields';
import { localWatch, postWebhook, DEFAULT_LOCAL_WATCH } from './local-watch';
import { onboardingSnapshot, onboardingStore, ONBOARDING_STEPS } from './onboarding';
import { coverageReport, KNOWN_GAPS } from './onebot-coverage';
import { popupAppMenu } from './app-menu';
import type { LocalWatchSettings } from '../shared/types';
import type { StoredAuth } from './mcp-auth';
import { app, ipcMain, clipboard, dialog, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ActionName, AppConfig, ConfigBundle, Instance, Profile, RemoteInput, RemoteWatchInstallInput,
  TaskKind, TaskStatus, WebUIInfo
} from '../shared/types';
import {
  addTask, appInfo, clearTasks, getMetricsSeries, getV3Snapshot, listRemotes, listTasks,
  removeRemote, saveRemote, setTaskProgress, setTaskStatus, testRemote
} from './v3';
import {
  getBundle, saveSettings, configFilePath,
  addInstance, updateInstance, removeInstance, setActiveInstance,
  addProfile, updateProfile, removeProfile, duplicateProfile, switchProfile,
  getActiveBotId, setActiveBotId
} from './config';
import { logError, logInfo, logStore, logWarn } from './log-tail';
import { exportBundleTo, previewImport, applyImport } from './config-transfer';
import { readAllLocalStorage, writeFrontendPrefs } from './frontend-prefs';
import { getSnapshot, refreshNow, maskUin } from './status';
import { performAction } from './process-manager';
import * as webui from './webui';
import { applyAutoStart } from './autostart';
import { components } from './components';
import { getMainWindow, showMainWindow, minimizeWindow, toggleMaximize, setActiveView as wmSetView, confirmExit } from './window-manager';
import {
  startDiscovery, cancelDiscovery, getCandidates, getDiscoveryState
} from './discovery';
import {
  listBots, saveBot, removeBot, startBot, stopBot, botRunning, botStates, botLogTail, botDirs,
  botQuickLoginList, botSetQuickLogin, botLoginInfo, getBot, readTokenFromRuntime, updateBotUin,
  isPortFree, allocatePort
} from './bots';
import { describeFrameworks } from './frameworks';
import {
  deleteBotEndpoint, endpointCounts, readBotEndpoints, saveBotEndpoint, toggleBotEndpoint
} from './bot-endpoints';
import { compatOverviewFor, resolveBotIdForRoot, runtimeHealthAt, runtimeHealthForBot } from './diagnostics';
import { ensureCoreEndpoints } from './endpoint-doctor';
import { fetchQqOfficialInfo } from './qq-portable';
import {
  checkAppUpdate, consumeStartupNotice, downloadAppUpdate, installAppUpdate,
  readUpdateSource, writeUpdateSource, lastDownloadPath, relaunchApp,
  isInstalledByMsi, MSI_UPDATE_HINT
} from './app-update';
import { checkFrameworkRuntime, scanAppFrameworks } from './app-frameworks';
import { connectBotToFramework } from './app-framework-connect';
import {
  appFrameworkInstanceLog, createAppFrameworkInstance, importAppFrameworkInstance,
  listAppFrameworkInstances, removeAppFrameworkInstance,
  startAppFrameworkInstance, stopAppFrameworkInstance
} from './app-framework-instances';
import type { AppFrameworkId } from '../shared/types';
import {
  captureSourceImage, closeCaptureOverlays, copyScreenshotFile, listCaptureSources,
  listSavedScreenshots, openCaptureOverlay, openCaptureToolbar, revealScreenshot,
  routeCaptureCommand, saveScreenshotData
} from './screenshot';
import {
  componentCheck, componentRoots, componentSources, componentStatuses, installComponent,
  localPackageFor, localPackages, openBackupDir, rememberSource, rememberedSource,
  restoreComponent, setUpdateSettings, uninstallComponent, updateSettings
} from './component-manager';
import type {
  ComponentAction, ComponentInstallInput, ComponentPhase, ComponentProgress,
  RemoteDeployInput, RemotePhase, RemoteSecret
} from '../shared/types';
import { deployRemote, probeRemote } from './remote-deploy';
import { deployDockerRemote } from './remote-docker';
import { listTunnels, startTunnel, stopTunnel } from './remote-tunnel';
import {
  getWatchRecord, installWatch, listWatchRecords, remoteHome, stopWatch, uninstallWatch,
  watchDirFor, watchLogs, watchStatus
} from './remote-watch';
import { sshCapability } from './remote-exec';
import {
  clearRemoteBot, getRemoteBot, remoteControl, remoteLogs, remoteStatus, saveRemoteBot
} from './remote-bot';
import { getRemoteBotViews, refreshRemoteStatuses } from './remote-status';
import {
  listTerminals, createTerminal, writeTerminal, killTerminal,
  type TerminalCwdKind
} from './terminal';
import {
  ONEBOT_ACTIONS, onebotTarget, onebotCall, startEventStream, stopEventStreamPublic
} from './debug-console';
import {
  chatConversations, chatHistory, chatSend, chatRecall, chatForward, chatSearch,
  chatClear, chatStoreDir, startChatEvents, stopChatEvents,
  chatAttachBytes, chatPickFiles, chatMediaDataUrl, chatSaveImageAttachment,
  chatUnread, chatUnreadTotal, chatMarkRead, chatSetActiveConv, setBackgroundReceive, setAntiRecall
} from './chat';
import {
  fetchChatMedia, pickMediaSource, defaultKernelCacheDirs, initChatMedia
} from './chat-media';
import {
  groupFilesList, groupFilesUpload, groupFilesDownload, groupFilesCreateFolder,
  groupFilesRename, groupFilesDelete
} from './group-files';

function send(channel: string, payload: unknown): void {
  const win = getMainWindow();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);}

function changed(bundle: ConfigBundle): ConfigBundle {
  send('config:changed', bundle);
  refreshNow();
  return bundle;
}

/** 组件安装进度 → 渲染层事件（不轮询、不写日志噪音）。 */
function phaseFor(percent: number): ComponentPhase {
  if (percent >= 100) return 'done';
  if (percent >= 95) return 'cleanup';
  if (percent >= 78) return 'install';
  if (percent >= 70) return 'backup';
  if (percent >= 60) return 'extract';
  if (percent >= 55) return 'verify';
  if (percent >= 5) return 'download';
  return 'resolve';
}

function pushProgress(
  opId: string, componentId: string, action: ComponentAction,
  percent: number, message: string, override?: ComponentPhase
): void {
  const payload: ComponentProgress = {
    opId, componentId, action,
    phase: override ?? phaseFor(percent),
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    message
  };
  send('component:progress', payload);
}

function componentLabel(id: string): string {
  if (id === 'qq') return 'QQ 运行时';
  if (id === 'napcat') return 'NapCat 标准协议端';
  if (id === 'snowcat') return 'SnowCat 融合运行端';
  if (id === 'snowluma') return 'SnowLuma 高级 Hook 协议端';
  return id;
}

/**
 * 重新计算「允许读取的媒体根目录」。
 *
 * Bot 档案可以在运行中被改（runtimeRoot 变了），所以白名单要现算，
 * 不能只在启动时算一次 —— 否则新 Bot 的媒体读不到。
 */
function refreshMediaRoots(): void {
  try {
    const { listBots } = require('./bots') as typeof import('./bots');
    const roots = listBots().flatMap((b) => [
      b.runtimeRoot,
      ...defaultKernelCacheDirs(b.runtimeRoot)
    ]).filter(Boolean);
    initChatMedia(app.getPath('userData'), roots);
  } catch (e) {
    logWarn(`媒体白名单刷新失败：${(e as Error).message}`);
  }
}

export function registerIpc(): void {
  /* ------------------------------- 配置 ------------------------------- */
  ipcMain.handle('config:get', () => getBundle());  ipcMain.handle('config:settings', (_e, patch: Partial<AppConfig>) => {
    const next = saveSettings(patch);
    logInfo('设置已保存');
    return changed(next);
  });

  ipcMain.handle('instance:add', (_e, input: Partial<Instance> & { name: string; launchType: Instance['launchType'] }) =>
    changed(addInstance(input)));
  ipcMain.handle('instance:update', (_e, id: string, patch: Partial<Instance>) =>
    changed(updateInstance(id, patch)));
  ipcMain.handle('instance:remove', (_e, id: string) => changed(removeInstance(id)));
  ipcMain.handle('instance:activate', (_e, id: string) => {
    setActiveInstance(id);
    send('config:changed', getBundle());
    webui.leaveWebUI();
    refreshNow();
    return true;
  });

  ipcMain.handle('profile:add', (_e, input: { name: string; description?: string; instanceIds?: string[] }) =>
    changed(addProfile(input)));
  ipcMain.handle('profile:update', (_e, key: string, patch: Partial<Profile>) =>
    changed(updateProfile(key, patch)));
  ipcMain.handle('profile:remove', (_e, key: string) => changed(removeProfile(key)));
  ipcMain.handle('profile:duplicate', (_e, key: string) => changed(duplicateProfile(key)));
  ipcMain.handle('profile:switch', (_e, key: string) => {
    const next = switchProfile(key);
    webui.leaveWebUI();
    return changed(next);
  });

  /* ------------------------------- 发现 ------------------------------- */
  ipcMain.handle('discovery:start', () => startDiscovery());
  ipcMain.handle('discovery:cancel', () => cancelDiscovery());
  ipcMain.handle('discovery:candidates', () => getCandidates());
  ipcMain.handle('discovery:state', () => getDiscoveryState());
  ipcMain.handle('discovery:addFrom', (_e, candidateKey: string) => {
    const candidate = getCandidates().find((c) => c.candidateKey === candidateKey);
    if (!candidate) return changed(getBundle());
    return changed(addInstance({
      name: candidate.name,
      launchType: candidate.launchType,
      qqPath: candidate.qqPath,
      shellDir: candidate.shellDir,
      nodePath: candidate.nodePath,
      entryFile: candidate.entryFile,
      webuiPort: candidate.webuiPort,
      portSource: candidate.webuiPort ? 'discovered' : undefined,
      discoverySource: candidate.sources[0] ?? 'auto:path'
    }));
  });

  /* --------------------------- 状态 / 日志 --------------------------- */
  ipcMain.handle('status:get', () => getSnapshot());
  ipcMain.handle('status:refresh', () => { refreshNow(); return getSnapshot(); });
  ipcMain.handle('logs:get', () => logStore.all());
  ipcMain.handle('logs:clear', () => { logStore.clear(); return true; });
  ipcMain.handle('clipboard:write', (_e, text: string) => { clipboard.writeText(text); return true; });
  ipcMain.handle('action', async (_e, name: ActionName, instanceId?: string) => {
    const bundle = getBundle();
    const id = instanceId ?? bundle.activeInstanceId ?? undefined;
    const inst = bundle.instances.find((i) => i.id === id);
    const verb: Record<ActionName, string> = {
      start: '启动', stop: '停止', restart: '重启', reconnect: '重连', abort: '中止'
    };
    const task = inst ? addTask(`${verb[name]} ${inst.name}`, 'bot', undefined, inst.id) : null;
    if (task) setTaskStatus(task.id, 'running');
    try {
      const result = await performAction(name, instanceId);
      if (task) {
        setTaskStatus(task.id, result.ok ? 'done' : 'failed', result.ok ? undefined : result.reason);
      }
      return result;
    } catch (err) {
      if (task) setTaskStatus(task.id, 'failed', (err as Error).message);
      throw err;
    }
  });

  /* ------------------------------ v3 数据 ------------------------------ */
  ipcMain.handle('v3:snapshot', () => getV3Snapshot());
  ipcMain.handle('v3:series', () => getMetricsSeries());
  ipcMain.handle('v3:tasks', () => listTasks());
  ipcMain.handle('v3:task:add', (_e, title: string, kind?: TaskKind, detail?: string) => {
    addTask(title, kind ?? 'system', detail);
    return listTasks();
  });
  ipcMain.handle('v3:task:status', (_e, id: string, status: TaskStatus, detail?: string) =>
    setTaskStatus(id, status, detail));
  ipcMain.handle('v3:task:clear', () => clearTasks());
  ipcMain.handle('v3:remotes', () => listRemotes());
  ipcMain.handle('v3:remote:save', (_e, input: RemoteInput) => saveRemote(input));
  ipcMain.handle('v3:remote:remove', (_e, id: string) => removeRemote(id));
  ipcMain.handle('v3:remote:test', (_e, id: string) => testRemote(id));

  /* ----------------------------- 远端部署（SSH） ----------------------------- */
  const remoteOps = { cancelled: new Set<string>() };

  // A4：远端功能可用性自检 —— 不可用就直说原因，别让用户在连接阶段反复失败。
  ipcMain.handle('remote:capability', () => sshCapability());

  ipcMain.handle('remote:probe', async (_e, id: string, secret?: RemoteSecret) => {
    const profile = listRemotes().find((r) => r.id === id);
    if (!profile) return { ok: false, message: '远端档案不存在' };
    const info = await probeRemote(profile, secret);
    if (info.ok && info.fingerprint && !profile.knownFingerprint) {
      saveRemote({ ...profile, knownFingerprint: info.fingerprint });
      logInfo(`已记录主机指纹 ${profile.name}：${info.fingerprint}`);
    }
    return info;
  });

  ipcMain.handle('remote:deploy', async (_e, input: RemoteDeployInput) => {
    const profile = listRemotes().find((r) => r.id === input.id);
    if (!profile) return { ok: false, reason: '远端档案不存在' };
    const task = addTask(`部署到 ${profile.name}`, 'remote', input.remoteDir);
    setTaskStatus(task.id, 'running', '准备中');
    remoteOps.cancelled.delete(input.opId);
    const emit = (phase: RemotePhase, percent: number, message: string): void => {
      setTaskProgress(task.id, percent, message);
      send('remote:progress', {
        opId: input.opId, remoteId: input.id, phase, percent: Math.round(percent), message
      });
    };
    // P2-9：Docker 部署走独立编排；其余走原生部署
    const result = input.mode === 'docker'
      ? await deployDockerRemote(profile, input, emit, remoteOps)
      : await deployRemote(profile, input, emit, remoteOps);
    if (result.host?.fingerprint && !profile.knownFingerprint) {
      saveRemote({ ...profile, knownFingerprint: result.host.fingerprint });
    }
    // 只要文件真的落到远端就记录部署位置：这样「已上传但启动失败」也能在远端页直接重试启动，
    // 而不是让用户再去翻日志找目录。
    if (result.remoteDir) {
      saveRemoteBot({
        profileId: input.id,
        dir: result.remoteDir,
        startCommand: input.startCommand?.trim() || 'node napcat.mjs',
        deployedAt: Date.now(),
        // P2-9：记录部署方式，启停/日志据此走 compose 还是 start.sh
        mode: input.mode === 'docker' ? 'docker' : 'native'
      });
    }
    setTaskStatus(task.id, result.ok ? 'done' : 'failed', result.ok ? (result.remoteDir ?? '完成') : result.reason);
    if (!result.ok) {
      send('remote:progress', { opId: input.opId, remoteId: input.id, phase: 'error', percent: 0, message: result.reason ?? '失败' });
    }
    return result;
  });

  ipcMain.handle('remote:cancel', (_e, opId: string) => {
    remoteOps.cancelled.add(opId);
    setTimeout(() => remoteOps.cancelled.delete(opId), 60_000);
    return true;
  });

  /* -------------------------- 远端运行时：启停/状态/日志 -------------------------- */
  ipcMain.handle('remote:bot:record', (_e, profileId: string) => getRemoteBot(profileId) ?? null);
  ipcMain.handle('remote:bot:status', async (_e, profileId: string, dir: string, secret?: RemoteSecret) => {
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!profile) return { ok: false, state: 'unknown' as const, dir, message: '远端档案不存在' };
    return remoteStatus(profile, secret, dir);
  });
  ipcMain.handle('remote:bot:control', async (
    _e, profileId: string, dir: string, action: 'start' | 'stop' | 'restart', secret?: RemoteSecret
  ) => {
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!profile) return { ok: false, reason: '远端档案不存在' };
    const verb = action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启';
    const task = addTask(`${verb}远端 ${profile.name}`, 'remote', dir);
    setTaskStatus(task.id, 'running', '连接中');
    const result = await remoteControl(profile, secret, dir, action);
    setTaskStatus(task.id, result.ok ? 'done' : 'failed', result.ok ? (result.status?.message ?? '完成') : result.reason);
    const record = getRemoteBot(profileId);
    if (record) saveRemoteBot({ ...record, lastActionAt: Date.now() });
    return result;
  });
  ipcMain.handle('remote:bot:logs', async (
    _e, profileId: string, dir: string, lines: number, secret?: RemoteSecret
  ) => {
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!profile) return { ok: false, text: '', reason: '远端档案不存在' };
    return remoteLogs(profile, secret, dir, lines);
  });
  ipcMain.handle('remote:forget', (_e, profileId: string) => {
    clearRemoteBot(profileId);
    return true;
  });

  /* ---- P2-11：远端 Bot 状态并入状态面板 ---- */
  // 读缓存（不发网络请求）—— 面板的 1.5s 快照靠它渲染远端行
  ipcMain.handle('remote:status:views', () => getRemoteBotViews());
  // 手动刷新：立刻跑一轮 SSH 采集（面板上「刷新远端状态」按钮）
  ipcMain.handle('remote:status:refresh', async () => {
    const views = await refreshRemoteStatuses();
    // 采集完推一次状态快照，让面板立刻拿到新值（不等下一个 1.5s 周期）
    refreshNow();
    return views;
  });

  /* ---- P2-9 跨机端口转发（SSH 隧道） ---- */
  ipcMain.handle('remote:tunnel:start', async (_e, profileId: string, remotePort: number, secret?: RemoteSecret) => {
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!profile) return { ok: false, reason: `找不到远端档案：${profileId}` };
    return startTunnel(profile, secret, Number(remotePort));
  });
  ipcMain.handle('remote:tunnel:stop', (_e, id: string) => stopTunnel(String(id ?? '')));
  ipcMain.handle('remote:tunnel:list', () => listTunnels());

  /* ---- P2-10 远端常驻监控 ---- */
  ipcMain.handle('remote:watch:install', async (_e, input: RemoteWatchInstallInput) => {
    const profile = listRemotes().find((r) => r.id === input.profileId);
    if (!profile) return { ok: false, reason: '远端档案不存在' };
    const home = await remoteHome(profile, input.secret);
    const dir = input.dir?.trim() || watchDirFor(profile, home);
    const r = await installWatch(profile, input.secret, {
      dir,
      check: input.check,
      match: input.match,
      container: input.container,
      port: input.port,
      interval: input.interval,
      debounce: input.debounce,
      notifyRecovered: input.notifyRecovered,
      webhook: input.webhook,
      secret: input.secretKey,
      // P2-13：账号态探活（webuiPort > 0 才启用；token 由脚本从运行时目录读，不经本进程）
      webuiPort: input.webuiPort,
      webuiRuntime: input.webuiRuntime
    });
    return r;
  });
  ipcMain.handle('remote:watch:status', async (_e, profileId: string) => {
    const rec = getWatchRecord(profileId);
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!rec || !profile) return { ok: false, reason: '没有安装监控组件' };
    return watchStatus(profile, undefined, rec.dir);
  });
  ipcMain.handle('remote:watch:logs', async (_e, profileId: string, lines?: number) => {
    const rec = getWatchRecord(profileId);
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!rec || !profile) return { ok: false, text: '', reason: '没有安装监控组件' };
    return watchLogs(profile, undefined, rec.dir, lines ?? 200);
  });
  ipcMain.handle('remote:watch:stop', async (_e, profileId: string) => {
    const rec = getWatchRecord(profileId);
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!rec || !profile) return { ok: false, reason: '没有安装监控组件' };
    return stopWatch(profile, undefined, rec.dir);
  });
  ipcMain.handle('remote:watch:uninstall', async (_e, profileId: string) => {
    const rec = getWatchRecord(profileId);
    const profile = listRemotes().find((r) => r.id === profileId);
    if (!rec || !profile) return { ok: false, reason: '没有安装监控组件' };
    return uninstallWatch(profile, undefined, rec.dir);
  });
  ipcMain.handle('remote:watch:records', () => listWatchRecords());

  ipcMain.handle('v3:info', () => appInfo());

  /* ----------------------------- Bot 档案 ----------------------------- */
  ipcMain.handle('bots:list', () => listBots());
  ipcMain.handle('bots:save', async (_e, input: Parameters<typeof saveBot>[0]) => {
    try {
      const bots = await saveBot(input);
      refreshNow();
      return { ok: true, bots };
    } catch (err) {
      return { ok: false, reason: (err as Error).message, bots: listBots() };
    }
  });
  ipcMain.handle('bots:remove', async (_e, id: string) => removeBot(id));
  ipcMain.handle('bots:start', async (_e, id: string) => {
    const r = await startBot(id);
    const bot = listBots().find((b) => b.id === id);
    // 启动成功即把内嵌 WebUI 绑定到这个 Bot：用户刚点的那个 Bot 才是他要看的那个。
    if (r.ok) setActiveBotId(id);
    const task = addTask(`启动 ${bot?.name ?? id}`, 'bot', undefined, id);
    setTaskStatus(task.id, r.ok ? 'done' : 'failed', r.reason);
    refreshNow();
    return r;
  });
  ipcMain.handle('bots:activate', (_e, id: string) => {
    setActiveBotId(id);
    webui.leaveWebUI();
    return changed(getBundle());
  });
  ipcMain.handle('bots:stop', async (_e, id: string) => {
    // 必须等进程真的退出再回报，否则界面显示「已停止」而 QQ 还在（状态说谎）。
    const r = await stopBot(id);
    const bot = listBots().find((b) => b.id === id);
    const task = addTask(`停止 ${bot?.name ?? id}`, 'bot', undefined, id);
    setTaskStatus(task.id, r.ok ? 'done' : 'failed', r.reason);
    refreshNow();
    return r;
  });
  ipcMain.handle('bots:states', () => botStates());
  ipcMain.handle('bots:portFree', async (_e, port: number) => isPortFree(Number(port)));
  ipcMain.handle('bots:allocatePort', async (_e, start?: number) =>
    allocatePort(Number(start) > 0 ? Number(start) : 6099));
  ipcMain.handle('bots:log', (_e, id: string, lines?: number) => botLogTail(id, lines));
  ipcMain.handle('bots:dirs', (_e, id: string) => botDirs(id));
  ipcMain.handle('bots:quickLogin', (_e, id: string) => botQuickLoginList(id));
  ipcMain.handle('bots:loginInfo', (_e, id: string) => botLoginInfo(id));
  ipcMain.handle('bots:setQuickLogin', (_e, id: string, uin: string) => botSetQuickLogin(id, uin));

  /* --------------------- 运行时体检 + QQ 版本兼容矩阵（P2-0） --------------------- */
  ipcMain.handle('diagnostics:runtimeHealth', (_e, id: string) => runtimeHealthForBot(id));
  ipcMain.handle('diagnostics:runtimeHealthAt', (_e, root: string, backend: string) =>
    runtimeHealthAt(String(root ?? ''), (backend === 'snowcat' || backend === 'snowluma' ? backend : 'napcat') as 'napcat' | 'snowcat' | 'snowluma'));
  ipcMain.handle('diagnostics:ensureEndpoints', (_e, botId: string, restart?: boolean, startIfStopped?: boolean) => {
    // 允许传 Bot id，也允许传运行时目录（组件页是按目录体检的）
    const raw = String(botId ?? '');
    const id = getBot(raw) ? raw : (resolveBotIdForRoot(raw) ?? raw);
    return ensureCoreEndpoints(id, { restart: restart !== false, startIfStopped: startIfStopped === true });
  });
  ipcMain.handle('diagnostics:compatOverview', (_e, runtimeRoot?: string) => compatOverviewFor(runtimeRoot));

  /* --------------------- OneBot 11 接入点（B1：真实配置文件） --------------------- */
  // 唯一操作对象：<runtimeRoot>/config/onebot11_<uin>.json 的 network 段。
  // 写入层已经做了「合并写 + .bak 备份 + 原子写」，这里只负责转发与刷新状态。
  ipcMain.handle('bots:endpoints', (_e, id: string) => readBotEndpoints(id));
  ipcMain.handle('bots:endpointCounts', () => endpointCounts());
  ipcMain.handle('bots:endpointSave', (
    _e, id: string, kind: string, index: number | null, item: Record<string, unknown>
  ) => {
    const r = saveBotEndpoint(id, kind, index, item ?? {});
    if (r.ok) refreshNow();
    return r;
  });
  ipcMain.handle('bots:endpointDelete', (_e, id: string, kind: string, index: number) => {
    const r = deleteBotEndpoint(id, kind, index);
    if (r.ok) refreshNow();
    return r;
  });
  ipcMain.handle('bots:endpointToggle', (_e, id: string, kind: string, index: number, enable: boolean) => {
    const r = toggleBotEndpoint(id, kind, index, Boolean(enable));
    if (r.ok) refreshNow();
    return r;
  });
  ipcMain.handle('frameworks:list', (_e, root?: string) => describeFrameworks(root));
  ipcMain.handle('bots:running', () => {
    const out: Record<string, boolean> = {};
    for (const b of listBots()) out[b.id] = botRunning(b.id);
    return out;
  });
  ipcMain.handle('components:list', () => components());

  /* ----------------------------- 组件管理 v3.1 ----------------------------- */
  ipcMain.handle('components:managed', (_e, root?: string) => componentStatuses(root));
  ipcMain.handle('components:sources', () => componentSources());
  ipcMain.handle('components:check', (_e, id: string) => componentCheck(id));
  ipcMain.handle('components:roots', () => componentRoots());
  ipcMain.handle('components:restore', async (_e, id: string, root?: string) => {
    const opId = `op_${Date.now().toString(36)}`;
    const label = componentLabel(id);
    const task = addTask(`回滚 ${label}`, 'component');
    setTaskStatus(task.id, 'running', '准备中');
    let last = 0;
    const emit = (percent: number, message: string): void => {
      last = percent;
      setTaskProgress(task.id, percent, message);
      pushProgress(opId, id, 'install', percent, message);
    };
    const result = await restoreComponent(id, root, emit);
    setTaskStatus(task.id, result.ok ? 'done' : 'failed', result.ok ? '已回滚' : result.reason);
    if (!result.ok) pushProgress(opId, id, 'install', last, result.reason ?? '回滚失败', 'error');
    refreshNow();
    return result;
  });

  ipcMain.handle('components:backupDir', (_e, id?: string) => { void shell.openPath(openBackupDir(id)); return true; });
  ipcMain.handle('appframeworks:scan', (_e, root: string) => scanAppFrameworks(String(root ?? '')));
  ipcMain.handle('appframeworks:runtimeCheck', (_e, root: string, framework: string) =>
    checkFrameworkRuntime(String(root ?? ''), (framework === 'nonebot2' || framework === 'maibot' ? framework : 'astrbot') as 'nonebot2' | 'maibot' | 'astrbot'));
  ipcMain.handle('appframeworks:instancesList', () => listAppFrameworkInstances());
  ipcMain.handle('appframeworks:instanceCreate', (_e, input: { framework: string; name: string; parentDir: string; startCommand?: string }) =>
    createAppFrameworkInstance({
      framework: (input?.framework === 'maibot' || input?.framework === 'astrbot' || input?.framework === 'karin'
        || input?.framework === 'koishi' || input?.framework === 'yunzai' || input?.framework === 'neobot'
        ? input.framework : 'nonebot2') as AppFrameworkId,
      name: String(input?.name ?? ''),
      parentDir: String(input?.parentDir ?? ''),
      startCommand: String(input?.startCommand ?? '')
    }));
  ipcMain.handle('appframeworks:instanceImport', (_e, dir: string) => importAppFrameworkInstance(String(dir ?? '')));
  ipcMain.handle('appframeworks:instanceStart', (_e, id: string) => startAppFrameworkInstance(String(id ?? '')));
  ipcMain.handle('appframeworks:instanceStop', (_e, id: string) => stopAppFrameworkInstance(String(id ?? '')));
  ipcMain.handle('appframeworks:instanceRemove', (_e, id: string) => removeAppFrameworkInstance(String(id ?? '')));
  ipcMain.handle('appframeworks:instanceLog', (_e, id: string, lines?: number) =>
    appFrameworkInstanceLog(String(id ?? ''), Number(lines) > 0 ? Number(lines) : 200));
  ipcMain.handle('appframeworks:connect', (_e, botId: string, instanceId: string) =>
    connectBotToFramework(String(botId ?? ''), String(instanceId ?? '')));

  /* ---- P2-2 原生截图 ---- */
  ipcMain.handle('screenshot:sources', () => listCaptureSources());
  ipcMain.handle('screenshot:capture', (_e, sourceId: string) => captureSourceImage(String(sourceId ?? '')));
  ipcMain.handle('screenshot:save', async (_e, dataUrl: string, prefix?: string) => {
    try {
      const saved = await saveScreenshotData(String(dataUrl ?? ''), prefix ? String(prefix) : undefined);
      // 通知主窗口（截图在覆盖层窗口里保存的，主窗口并不知道）
      const win = getMainWindow();
      if (win && !win.isDestroyed()) win.webContents.send('screenshot:saved', saved);
      return saved;
    } catch (err) {
      logError(`截图保存失败：${(err as Error).message}`);
      throw err;
    }
  });
  ipcMain.handle('screenshot:list', () => listSavedScreenshots());
  ipcMain.handle('screenshot:reveal', (_e, file: string) => revealScreenshot(String(file ?? '')));
  ipcMain.handle('screenshot:copy', (_e, file: string) => copyScreenshotFile(String(file ?? '')));
  ipcMain.handle('screenshot:openOverlay', (_e, sourceId: string, mode: 'region' | 'long') =>
    openCaptureOverlay(String(sourceId ?? ''), mode === 'long' ? 'long' : 'region'));
  ipcMain.handle('screenshot:openToolbar', () => openCaptureToolbar());
  ipcMain.handle('screenshot:sendCommand', (_e, cmd: string, payload?: unknown) =>
    routeCaptureCommand(String(cmd ?? ''), payload));
  ipcMain.handle('screenshot:closeOverlay', () => {
    closeCaptureOverlays();
    return true;
  });
  ipcMain.handle('components:qqOfficial', async () => {
    try {
      const info = await fetchQqOfficialInfo();
      return { version: info.version, updateDate: info.updateDate, x64Url: info.x64Url };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
  ipcMain.handle('components:openPath', (_e, target: string) => {
    if (!target || !fs.existsSync(target)) return false;
    void shell.openPath(fs.statSync(target).isDirectory() ? target : path.dirname(target));
    return true;
  });
  ipcMain.handle('components:sourceGet', (_e, id: string) => rememberedSource(id));
  ipcMain.handle('components:sourceSet', (_e, id: string, url: string) => { rememberSource(id, url); return true; });
  // B3：三级来源的用户配置（本地包目录 → 自定义 URL → GitHub Release）
  ipcMain.handle('components:updateSettings', () => updateSettings());
  ipcMain.handle('components:setUpdateSettings', (_e, patch: { localDir?: string; customUrl?: string }) =>
    setUpdateSettings(patch ?? {}));
  ipcMain.handle('components:localPackages', () => localPackages());
  ipcMain.handle('components:localPackageFor', (_e, id: string) => localPackageFor(id));

  ipcMain.handle('components:install', async (_e, input: ComponentInstallInput) => {
    const opId = `op_${Date.now().toString(36)}`;
    const label = componentLabel(input.componentId);
    const task = addTask(`安装 ${label}`, 'component');
    setTaskStatus(task.id, 'running', '准备中');
    let last = 0;
    const emit = (percent: number, message: string): void => {
      last = percent;
      setTaskProgress(task.id, percent, message);
      pushProgress(opId, input.componentId, 'install', percent, message);
    };
    try {
      const result = await installComponent(input, emit);
      if (result.ok) {
        setTaskStatus(task.id, 'done', '安装完成');
        pushProgress(opId, input.componentId, 'install', 100, '安装完成', 'done');
      } else {
        setTaskStatus(task.id, 'failed', result.reason);
        pushProgress(opId, input.componentId, 'install', last, result.reason ?? '安装失败', 'error');
      }
      refreshNow();
      return result;
    } catch (err) {
      setTaskStatus(task.id, 'failed', (err as Error).message);
      pushProgress(opId, input.componentId, 'install', last, (err as Error).message, 'error');
      return { ok: false, reason: (err as Error).message };
    }
  });

  ipcMain.handle('components:uninstall', async (_e, id: string, root?: string) => {
    const opId = `op_${Date.now().toString(36)}`;
    const label = componentLabel(id);
    const task = addTask(`卸载 ${label}`, 'component');
    setTaskStatus(task.id, 'running', '准备中');
    let last = 0;
    const emit = (percent: number, message: string): void => {
      last = percent;
      setTaskProgress(task.id, percent, message);
      pushProgress(opId, id, 'uninstall', percent, message);
    };
    try {
      const result = await uninstallComponent(id, root, emit);
      if (result.ok) {
        setTaskStatus(task.id, 'done', '已卸载');
        pushProgress(opId, id, 'uninstall', 100, '已卸载', 'done');
      } else {
        setTaskStatus(task.id, 'failed', result.reason);
        pushProgress(opId, id, 'uninstall', last, result.reason ?? '卸载失败', 'error');
      }
      refreshNow();
      return result;
    } catch (err) {
      setTaskStatus(task.id, 'failed', (err as Error).message);
      return { ok: false, reason: (err as Error).message };
    }
  });


  /* ----------------------------- 系统能力 ----------------------------- */
  ipcMain.handle('folder:open', (_e, kind: 'logs' | 'userData' | 'shell') => {
    const bot = getBot(getActiveBotId() ?? '');
    const dataDir = path.dirname(configFilePath());
    // 「日志 / Shell 目录」现在指活动 Bot 的运行时目录；没有 Bot 时才回落到数据目录。
    const target = kind === 'userData' ? dataDir : (bot?.runtimeRoot ?? dataDir);
    void shell.openPath(target);
    return true;
  });
  ipcMain.handle('dialog:browse', async (_e, kind: 'file' | 'directory', title: string) => {
    const win = getMainWindow();
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, {
      title,
      properties: kind === 'directory' ? ['openDirectory', 'createDirectory'] : ['openFile'],
      filters: kind === 'file'
        ? [{ name: '安装包 / 压缩包', extensions: ['zip', 'exe', 'msi', '7z'] }, { name: '全部文件', extensions: ['*'] }]
        : undefined
    });
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
  });
  ipcMain.handle('external:open', (_e, url: string) => { webui.openExternalSafe(url); return true; });
  ipcMain.handle('webui:external', (_e, mode: 'edge' | 'browser') => { webui.openWebUIExternal(mode); return true; });
  ipcMain.handle('autostart:set', (_e, enabled: boolean) => applyAutoStart(enabled));

  /* ---------------- P2-12 配置包导出 / 导入 ---------------- */
  ipcMain.handle('config:export', async (_e, destPath: string) => {
    const win = getMainWindow();
    // 没给路径就让用户选保存位置（渲染层一般会先弹对话框；这里是兜底）
    let target = destPath;
    if (!target) {
      if (!win) return { ok: false, reason: '没有可用窗口' };
      const r = await dialog.showSaveDialog(win, {
        title: '导出配置包',
        defaultPath: path.join(app.getPath('documents'), `napcat-base-config-${new Date().toISOString().slice(0, 10)}.zip`),
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
      });
      if (r.canceled || !r.filePath) return { ok: false, reason: '已取消' };
      target = r.filePath;
    }
    const res = await exportBundleTo(target, app.getVersion(), {
      // P2-15：前端偏好走底座窗口的 localStorage
      readLocalStorage: readAllLocalStorage
    });
    if (res.ok) refreshNow();
    return res;
  });
  // 预览：只读，一个字节都不写
  ipcMain.handle('config:import:preview', (_e, zipPath: string) => previewImport(zipPath, {
    readLocalStorage: readAllLocalStorage
  }));
  // 执行：先备份再写
  ipcMain.handle('config:import:apply', async (_e, zipPath: string, strategy: 'skip' | 'overwrite' | 'rename') => {
    const res = await applyImport(zipPath, strategy, {
      readLocalStorage: readAllLocalStorage,
      // P2-15：前端偏好写回底座窗口的 localStorage
      writeLocalStorage: writeFrontendPrefs
    });
    if (res.ok) refreshNow();
    return res;
  });

  /* ---------------- token / 选号：一律跟随活动 Bot ---------------- */
  ipcMain.handle('token:masked', () => {
    const bot = getBot(getActiveBotId() ?? '');
    const token = bot ? (readTokenFromRuntime(bot.runtimeRoot) || bot.token || '') : '';
    return token ? `••••${token.slice(-2)}` : '••••';
  });
  ipcMain.handle('token:copy', () => {
    const bot = getBot(getActiveBotId() ?? '');
    if (!bot) return { ok: false, reason: '还没有机器人：请先在「机器人」页新建 Bot' };
    // 只从内核真正读取的位置取（<runtimeRoot>/config/webui.json），不拿档案里的旧值糊弄用户。
    const token = readTokenFromRuntime(bot.runtimeRoot);
    if (!token) {
      return { ok: false, reason: `读取 token 失败：${bot.runtimeRoot}\\config\\webui.json 缺少 token` };
    }
    clipboard.writeText(token);
    logInfo('已复制 WebUI token（用户主动触发）');
    return { ok: true };
  });
  ipcMain.handle('uins:quick', async () => {
    const id = getActiveBotId();
    if (!id) return [];
    try {
      return await botQuickLoginList(id);
    } catch (err) {
      logError(`读取快速登录账号失败：${(err as Error).message}`);
      return [];
    }
  });
  ipcMain.handle('uin:apply', (_e, uin: string) => {
    const id = getActiveBotId();
    if (!id) return { ok: false, reason: '还没有机器人：请先在「机器人」页新建 Bot' };
    // 写 bots.json 的 bot.uin（唯一实体），同时把该 uin 的 onebot11 配置建好。
    const r = updateBotUin(id, String(uin));
    if (!r.ok) return r;
    refreshNow();
    return { ok: true, reason: `已选择 ${maskUin(String(uin))}` };
  });

  /* ---------------------------- WebUI 视图 ---------------------------- */
  ipcMain.handle('webui:enter', (_e, route?: string) => webui.enterWebUI(route));
  ipcMain.handle('webui:leave', () => { webui.leaveWebUI(); return true; });
  ipcMain.handle('webui:navigate', (_e, route: string) => webui.navigateWebUI(route));
  ipcMain.handle('webui:back', () => { webui.goBack(); return true; });
  ipcMain.handle('webui:forward', () => { webui.goForward(); return true; });
  ipcMain.handle('webui:reload', () => { webui.reloadWebUI(); return true; });
  ipcMain.handle('webui:softReload', () => { webui.softReloadWebUI(); return true; });
  ipcMain.handle('webui:blur', () => { webui.blurWebView(); return true; });
  ipcMain.handle('webui:retryAuth', async () => webui.retryAuth());
  ipcMain.handle('webui:openLogin', () => { webui.openLoginPage(); return true; });
  ipcMain.handle('webui:info', () => webui.getWebUIInfo() as WebUIInfo);
  ipcMain.handle('webui:checkStatic', () => webui.checkStatic());
  /** R3 · B1：14 页快捷入口（features §4.3 工具条的第六个控件）。 */
  ipcMain.handle('webui:shortcuts', () => webui.webuiRouteShortcuts());
  ipcMain.handle('webui:totp', (_e, code: string) => webui.authenticate(webui.getWebUIInfo().route, true, code));
  ipcMain.handle('webui:dismissBlank', () => { webui.dismissBlank(); return true; });

  /* ------------------------------- 窗口 ------------------------------- */
  ipcMain.handle('window:minimize', () => { minimizeWindow(); return true; });
  ipcMain.handle('window:maximize', () => { toggleMaximize(); return true; });
  ipcMain.handle('window:close', () => { getMainWindow()?.close(); return true; });
  ipcMain.handle('view:set', (_e, view: 'console' | 'webui') => {
    wmSetView(view);
    if (view === 'webui') webui.enterWebUI();
    else webui.leaveWebUI();
    // 统一口径：任何视图切换都通知渲染层（托盘与渲染层走同一条事件，不再两套语义）。
    send('view:changed', view);
    return true;
  });
  ipcMain.handle('window:show', () => { showMainWindow(); return true; });
  ipcMain.handle('window:exitCheck', async () => confirmExit());

  ipcMain.handle('debug:warn', (_e, text: string) => { logError(text); return true; });

  /* ----------------------------- 内嵌终端（P0） ----------------------------- */
  ipcMain.handle('terminal:list', () => listTerminals());
  ipcMain.handle('terminal:create', (_e, kind: TerminalCwdKind, botId?: string) => {
    const r = createTerminal(kind, botId);
    if ('error' in r) logInfo(`终端创建被拒绝：${r.error}`);
    return r;
  });
  ipcMain.handle('terminal:write', (_e, id: string, data: string) => writeTerminal(id, String(data ?? '')));
  ipcMain.handle('terminal:kill', (_e, id: string) => killTerminal(id));

  /* --------------------------- OneBot 调试台（P0） --------------------------- */
  ipcMain.handle('onebot:actions', () => ONEBOT_ACTIONS);
  ipcMain.handle('onebot:target', (_e, botId: string) => onebotTarget(botId));
  ipcMain.handle('onebot:call', (_e, req: { botId: string; action: string; params: Record<string, unknown> }) =>
    onebotCall(req.botId, req.action, req.params ?? {}));
  ipcMain.handle('onebot:eventsStart', (_e, botId: string) =>
    startEventStream(botId, (text) => send('onebot-debug:event', { text })));
  ipcMain.handle('onebot:eventsStop', () => { stopEventStreamPublic(); return true; });

  /* --------------------------- 聊天工作台（P1） --------------------------- */
  ipcMain.handle('chat:conversations', (_e, botId: string) => chatConversations(botId));
  ipcMain.handle('chat:history', (_e, botId: string, convKey: string, limit?: number, fromKernel?: boolean) =>
    chatHistory(botId, convKey, limit ?? 200, fromKernel ?? false));
  ipcMain.handle('chat:send', (_e, botId: string, convKey: string, text: string, replyTo?: number, atUserId?: number, attachments?: unknown) =>
    chatSend(botId, convKey, text, replyTo, atUserId, (attachments ?? []) as Parameters<typeof chatSend>[5]));
  ipcMain.handle('chat:recall', (_e, botId: string, messageId: number, convKey?: string) =>
    chatRecall(botId, messageId, convKey));
  ipcMain.handle('chat:forward', (_e, botId: string, resId: string) => chatForward(botId, String(resId ?? '')));
  ipcMain.handle('chat:search', (_e, botId: string, keyword: string, convKey?: string, limit?: number) =>
    chatSearch(botId, keyword, convKey, limit ?? 200));
  ipcMain.handle('chat:clear', (_e, botId: string, convKey?: string) => chatClear(botId, convKey));
  ipcMain.handle('chat:storeInfo', () => ({ dir: chatStoreDir() }));
  ipcMain.handle('chat:eventsStart', (_e, botId: string) => startChatEvents(botId));
  ipcMain.handle('chat:eventsStop', () => { stopChatEvents(); return true; });

  /* ---- P2-7 未读计数 / 后台接收 ---- */
  ipcMain.handle('chat:unread', () => ({
    unread: chatUnread(),
    total: chatUnreadTotal()
  }));
  ipcMain.handle('chat:markRead', (_e, convKey: string) => {
    const unread = chatMarkRead(String(convKey ?? ''));
    return { unread, total: chatUnreadTotal() };
  });
  ipcMain.handle('chat:setActiveConv', (_e, convKey: string) => {
    chatSetActiveConv(String(convKey ?? ''));
    return true;
  });
  ipcMain.handle('chat:setBackground', (_e, enabled: boolean) => {
    const r = setBackgroundReceive(Boolean(enabled), getActiveBotId());
    if (r.ok) saveSettings({ chatBackgroundReceive: Boolean(enabled) });
    return r;
  });
  ipcMain.handle('chat:setAntiRecall', (_e, enabled: boolean) => {
    setAntiRecall(Boolean(enabled));
    saveSettings({ chatAntiRecall: Boolean(enabled) });
    return { ok: true };
  });

  /* ---- P2-4 附件（发图 / 发文件） ---- */
  ipcMain.handle('chat:pickFiles', () => chatPickFiles());
  ipcMain.handle('chat:attachBytes', (_e, items: unknown) =>
    chatAttachBytes((items ?? []) as Array<{ name: string; bytes: ArrayBuffer }>));
  ipcMain.handle('chat:mediaDataUrl', (_e, p: string) => chatMediaDataUrl(String(p ?? '')));

  /* ---- P2-5 聊天媒体（语音 / 图片）---- */
  // 每次现算白名单：Bot 档案的 runtimeRoot 可能被改，不能只在启动时算一次
  ipcMain.handle('chat:mediaFetch', (_e, input: string, kind: 'image' | 'audio') => {
    refreshMediaRoots();
    return fetchChatMedia(String(input ?? ''), kind === 'audio' ? 'audio' : 'image');
  });
  ipcMain.handle('chat:mediaSource', (_e, data: unknown) => {
    const src = pickMediaSource((data ?? {}) as Record<string, unknown>);
    return src ? { ok: true, source: src } : { ok: false, reason: '这段消息里没有可用的媒体地址' };
  });
  // 截图直接进聊天草稿（与「保存到截图目录」并列的第二个出口）
  ipcMain.handle('chat:saveImageAttachment', (_e, dataUrl: string, prefix?: string) =>
    chatSaveImageAttachment(String(dataUrl ?? ''), prefix ? String(prefix) : undefined));

  /* ---- P2-6 群文件（浏览 / 上传 / 下载 / 新建目录 / 重命名 / 删除） ---- */
  ipcMain.handle('groupfiles:list', (_e, botId: string, convKey: string, folderId?: string) =>
    groupFilesList(botId, convKey, folderId ? String(folderId) : undefined));
  ipcMain.handle('groupfiles:upload', (_e, botId: string, convKey: string, filePath: string, name: string, folderId?: string) =>
    groupFilesUpload(botId, convKey, String(filePath ?? ''), String(name ?? ''), folderId ? String(folderId) : undefined));
  ipcMain.handle('groupfiles:download', (_e, botId: string, convKey: string, item: unknown) =>
    groupFilesDownload(botId, convKey, (item ?? {}) as Parameters<typeof groupFilesDownload>[2]));
  ipcMain.handle('groupfiles:createFolder', (_e, botId: string, convKey: string, name: string, parentFolderId?: string) =>
    groupFilesCreateFolder(botId, convKey, String(name ?? ''), parentFolderId ? String(parentFolderId) : undefined));
  ipcMain.handle('groupfiles:rename', (_e, botId: string, convKey: string, fileId: string, newName: string) =>
    groupFilesRename(botId, convKey, String(fileId ?? ''), String(newName ?? '')));
  ipcMain.handle('groupfiles:delete', (_e, botId: string, convId: string, fileId: string) =>
    groupFilesDelete(botId, String(convId ?? ''), String(fileId ?? '')));

  /* ---- P2-3 应用内更新 ---- */
  ipcMain.handle('update:source', () => readUpdateSource());
  ipcMain.handle('update:setSource', (_e, src: unknown) =>
    writeUpdateSource((src ?? {}) as Parameters<typeof writeUpdateSource>[0]));
  ipcMain.handle('update:check', () => checkAppUpdate());
  ipcMain.handle('update:download', (_e, url: string, sha256?: string) =>
    downloadAppUpdate(String(url ?? ''), sha256 ? String(sha256) : undefined));
  ipcMain.handle('update:install', (_e, file: string, sha256?: string) =>
    installAppUpdate(String(file ?? ''), sha256 ? String(sha256) : undefined));
  ipcMain.handle('update:consumeNotice', () => consumeStartupNotice());
  /** R3 · G-9：本机是不是「安装包安装」的实例（决定能否用应用内自更新）。 */
  ipcMain.handle('update:installedByMsi', () => ({ installedByMsi: isInstalledByMsi(), hint: MSI_UPDATE_HINT }));
  ipcMain.handle('update:lastDownload', () => lastDownloadPath());
  ipcMain.handle('update:restart', () => { relaunchApp(); return true; });

  /* ------------------------------ R1：MCP ------------------------------ */
  ipcMain.handle('mcp:state', () => mcpService.state());
  ipcMain.handle('mcp:update', (_e, patch: unknown) =>
    mcpService.update((patch ?? {}) as Partial<StoredAuth>)
  );
  ipcMain.handle('mcp:token', () => mcpService.token());
  ipcMain.handle('mcp:rotateToken', () => mcpService.rotateToken());
  ipcMain.handle('mcp:audit', (_e, limit?: number) => mcpService.recentAudit(limit ?? 200));
  ipcMain.handle('mcp:clearAudit', () => mcpService.clearAudit());
  ipcMain.handle('mcp:exportClientConfig', () => mcpService.exportClientConfig());

  /* ---------------------- R3 · G-7：原生菜单 ---------------------- */
  /** 在光标处弹出原生应用菜单（标题栏「菜单」按钮）。 */
  ipcMain.handle('menu:popup', () => {
    popupAppMenu();
    return true;
  });

  /* ---------------------- R3 · G-2：本地掉线监控 ---------------------- */
  ipcMain.handle('localWatch:state', () => localWatch.snapshot());
  ipcMain.handle('localWatch:settings', () => getBundle().settings.localWatch ?? { ...DEFAULT_LOCAL_WATCH });
  ipcMain.handle('localWatch:update', async (_e, patch: unknown) => {
    const cur = getBundle().settings.localWatch ?? { ...DEFAULT_LOCAL_WATCH };
    const merged = { ...cur, ...((patch ?? {}) as Partial<LocalWatchSettings>) };
    // 设置本身落 config.json（secret 会被加密）
    saveSettings({ localWatch: merged });
    // 同步给监控器（可能启停）
    await localWatch.apply(merged);
    return { settings: merged, state: localWatch.snapshot() };
  });
  /** 立刻跑一轮（用户点「立即检测」用）。 */
  ipcMain.handle('localWatch:checkNow', async () => {
    await localWatch.tick();
    return localWatch.snapshot();
  });
  /** 测试 webhook 能不能通（不发真实事件）。 */
  ipcMain.handle('localWatch:testWebhook', async (_e, url: unknown, secret: unknown) => {
    const target = typeof url === 'string' ? url.trim() : '';
    if (!target) return { ok: false, reason: 'webhook 地址为空' };
    const body = JSON.stringify({
      event: 'test',
      time: new Date().toISOString(),
      host: os.hostname(),
      source: 'local-watch',
      target: 'SnowCatQQ Desktop',
      message: '这是一条来自 SnowCatQQ Desktop 的测试通知'
    });
    const ok = await postWebhook(target, typeof secret === 'string' ? secret : '', body);
    return { ok, reason: ok ? undefined : '投递失败（地址不通、超时或返回非 2xx）' };
  });

  /* ---------------------- R3 · G-4：首次启动引导 + 协议同意 ---------------------- */
  ipcMain.handle('onboarding:state', () => onboardingSnapshot());
  ipcMain.handle('onboarding:accept', () => {
    onboardingStore.accept();
    return onboardingSnapshot();
  });
  ipcMain.handle('onboarding:completeStep', (_e, id: unknown, done: unknown) => {
    const step = ONBOARDING_STEPS.find((s) => s.id === id);
    if (!step) return onboardingSnapshot();
    if (done) onboardingStore.completeStep(step.id);
    else onboardingStore.uncompleteStep(step.id);
    return onboardingSnapshot();
  });
  ipcMain.handle('onboarding:skip', () => {
    onboardingStore.skip();
    return onboardingSnapshot();
  });
  ipcMain.handle('onboarding:reopen', () => {
    onboardingStore.reopen();
    return onboardingSnapshot();
  });

  /* ---------------------- R2：OneBot 动作覆盖度 ---------------------- */
  /**
   * 动作覆盖度报告。设置页要能直接看到「SnowCat 独门动作差哪些」，
   * 而不是只能通过 AI 调 onebot_coverage 才看得到。
   */
  ipcMain.handle('onebot:coverage', async (_e, botId: unknown) => {
    const id = typeof botId === 'string' ? botId : '';
    if (!id) return { ok: false, reason: '缺少实例 ID', supported: [], gap: [], knownGaps: KNOWN_GAPS };
    try {
      const r = await coverageReport(id);
      return { ok: true, ...r };
    } catch (err) {
      return { ok: false, reason: (err as Error).message, supported: [], gap: [], knownGaps: KNOWN_GAPS };
    }
  });
  /** 内置动作清单已有 onebot:actions 通道（调试台同款），不重复注册。 */

  /* ---------------------- R3 · G-1：凭据加密状态 ---------------------- */
  /**
   * 凭据存储状态。设置页要能看到「现在凭据是不是加密的」，
   * 否则 safeStorage 不可用时用户只能发现「token 又变回明文了」。
   */
  ipcMain.handle('secret:status', () => {
    const available = isSecretStorageAvailable();
    return {
      available,
      /** 降级原因（不可用时说明为什么） */
      warnings: getSecretWarnings(),
      /** 各凭据文件的当前状态 */
      files: SECRET_FILES.map((spec) => {
        const p = path.join(app.getPath('userData'), spec.file);
        let plain = 0;
        let enc = 0;
        let exists = false;
        try {
          exists = fs.existsSync(p);
          const raw = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as unknown;
          plain = spec.paths.reduce(
            (n, sPath) => n + findSecretSlots(raw, sPath).filter((h) => Boolean(h.value)).length,
            0
          );
          enc = countEncryptedSecrets(raw, spec.paths);
        } catch {
          /* 文件不存在或不是合法 JSON */
        }
        return { file: spec.file, exists, plain, enc };
      })
    };
  });
}
export function emitToRenderer(channel: string, payload: unknown): void {
  send(channel, payload);
}

export type { WebUIInfo };
