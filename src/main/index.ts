import { app, BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { initConfig, getBundle, setConfigChangeListener, isMigrated, markMigrated, migrateProfileBotIds, getActiveBotId, pinActiveBot } from './config';
import { logInfo, logStore, logWarn } from './log-tail';
import { onToast, onWebUI, onShortcut, onTotpRequired, onDiscovery, emitToast } from './events';
import { registerIpc } from './ipc';
import { startStatusLoop, stopStatusLoop, setSnapshotListener, getSnapshot } from './status';
import { initTray, updateTray, destroyTray, setTrayUnread } from './tray';
import { initWebUI, shutdownWebUI } from './webui';
import { reconcileAutoStart } from './autostart';
import * as proc from './process-manager';
import {
  createMainWindow, getMainWindow, showMainWindow, setActiveView,
  confirmExit, confirmRestart, destroyMainWindow
} from './window-manager';
import { runtime, clearAllTimers } from './runtime';
import { notify } from './notify';
import { startV3, stopV3, onV3Update, listRemotes } from './v3';
import { initBots, stopAllBots, startBot, stopBot, listBots } from './bots';
import { initComponents } from './component-manager';
import { initRemoteBots } from './remote-bot';
import { initRemoteWatch } from './remote-watch';
import {
  initRemoteStatus, startRemoteStatusLoop, stopRemoteStatusLoop
} from './remote-status';
import { startBotMetrics, stopBotMetrics } from './bot-metrics';
import { terminalEvents, shutdownTerminals } from './terminal';
import { initChat, chatEvents, chatAttachmentEvents, stopChatEvents, setBackgroundReceive, chatUnreadTotal, setAntiRecall } from './chat';
import { initGroupFiles } from './group-files';
import { initAppFrameworkInstances } from './app-framework-instances';
import { setBundleUserData } from './config-transfer';
import { ensureUserDataDir } from './userdata-migrate';
import { mcpService } from './mcp-service';
import { installAppMenu } from './app-menu';
import { migrateSecrets } from './secret-migrate';
import { localWatch } from './local-watch';
import { onboardingStore } from './onboarding';
import { startStdioServer } from './mcp-stdio';
import {
  initScreenshots, closeCaptureOverlays, registerCaptureShortcut, unregisterCaptureShortcut,
  cursorScreenSourceId, openCaptureOverlay
} from './screenshot';
import {
  initAppUpdate, applyPendingInstall, setBotRunningGuard, consumeStartupNotice
} from './app-update';
import { stopEventStreamPublic } from './debug-console';

function notifyRenderer(channel: string, payload: unknown): void {
  const win = getMainWindow();
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function switchView(view: 'console' | 'webui'): void {
  setActiveView(view);
  const webui = require('./webui') as typeof import('./webui');
  if (view === 'webui') webui.enterWebUI();
  else webui.leaveWebUI();
  notifyRenderer('view:changed', view);
}

function bootstrap(): void {
  /**
   * R0 产品改名：先确定 userData 目录（必要时把旧目录复制过来）。
   * 必须早于任何 `app.getPath('userData')` 的实际使用 —— 否则用户会看到配置全没了。
   */
  ensureUserDataDir();

  /**
   * R3 · G-1：凭据迁移（明文 → safeStorage 密文）。
   *
   * 必须在各模块 init **之前**跑 —— init 会读盘解密，迁移要先把明文转成密文。
   * 幂等：已迁移过的文件扫不到明文，直接跳过。
   */
  try {
    migrateSecrets(app.getPath('userData'));
  } catch (err) {
    logWarn(`凭据迁移失败（不影响启动）：${(err as Error).message}`);
  }

  if (!app.requestSingleInstanceLock()) {
    logWarn('已有 SnowCatQQ Desktop 实例，本实例退出');
    app.quit();
    return;
  }
  /**
   * 第二实例。
   *
   * R3 · G-9：`quit-for-uninstall` —— MSI 卸载时的退出请求。
   *
   * 卸载流程：MSI 的自定义动作（EXE 型）会再启动一份本程序并带上
   * `quit-for-uninstall`。如果**已有实例在跑**（托盘常驻，很常见），
   * 这份新进程拿不到单实例锁 —— 但 Electron 会把它的 **argv** 通过
   * `second-instance` 事件传给已在运行的实例，于是真正该退出的那个实例
   * 收到了请求。
   *
   * 所以这里收到该开关时，走**完整退出路径**（停子进程 → 退托盘 → 退出），
   * 让 MSI 随后能删掉文件。
   */
  app.on('second-instance', (_event, argv) => {
    const args = Array.isArray(argv) ? argv : [];
    if (args.includes('quit-for-uninstall')) {
      logInfo('收到卸载退出请求，正在退出以释放文件');
      publishPrimaryPid();
      quitForUninstall();
      return;
    }
    logInfo('检测到第二实例，已切换到现有窗口');
    showMainWindow();
  });

  app.setAppUserModelId('com.snowcatqq.desktop');
  /**
   * R3 · G-7：安装原生应用菜单。
   *
   * 窗口是无边框的，菜单条不会显示，但 **accelerator 仍然全局注册生效**
   * （features B 类 #2 明确要的「原生菜单 / 全局快捷键」）；
   * 菜单本体通过标题栏的「菜单」按钮用 menu.popup() 弹出。
   */
  installAppMenu();

  initConfig();
  initBots(app.getPath('userData'));
  initComponents(app.getPath('userData'));
  initRemoteBots(app.getPath('userData'));
  // P2-12：配置包导入时要把本机的 bots.json / remotes.json / app-frameworks.json 备份到包旁边
  setBundleUserData(app.getPath('userData'));
  initRemoteWatch(app.getPath('userData'));
  // P2-11：远端 Bot 状态采集（慢轮询 + 缓存）。档案来源注入，避免 remote-status 直接依赖 v3。
  initRemoteStatus(() => listRemotes());
  initChat(app.getPath('userData'));
  initGroupFiles(app.getPath('userData'));
  initAppFrameworkInstances(app.getPath('userData'));
  initScreenshots(app.getPath('userData'));
  initAppUpdate(app.getPath('userData'));
  /**
   * R3 · G-2：本地 Bot 掉线监控。
   *
   * 默认关闭；用户开了之后才启动轮询。
   * 状态跨重启保留在 `local-watch-state.json`，避免重启后把上次的离线当成新边沿。
   */
  localWatch.init(app.getPath('userData'));
  // R3 · G-4：引导与协议同意状态（首次启动时渲染层会自动弹协议与引导）
  onboardingStore.init(app.getPath('userData'));
  const lwSettings = getBundle().settings.localWatch;
  if (lwSettings?.enabled) {
    void localWatch.apply(lwSettings).then(() => {
      logInfo('本地掉线监控已启用');
    });
  }
  /**
   * R1：MCP 服务。
   *
   * 只 init（读授权配置），**不自动起 HTTP** —— 默认是关的，
   * 要用户在设置里显式开启。原因：这是「AI 能操控本机机器人」的入口。
   */
  mcpService.init(app.getPath('userData'));
  if (mcpService.state().enabled) {
    void mcpService.start().then((r) => {
      if (r.ok) logInfo(`MCP 服务已启动：http://127.0.0.1:${r.port}/mcp`);
      else logWarn(`MCP 服务启动失败：${r.reason ?? '未知原因'}`);
    });
  }
  // 更新闸门：有 Bot 在跑就不许换 asar（上游同款闸门）
  setBotRunningGuard(() => {
    try {
      const { listBots, botRunning } = require('./bots') as typeof import('./bots');
      const running = listBots().filter((b) => botRunning(b.id));
      return running.map((b) => b.name || b.id).join('、');
    } catch {
      return '';
    }
  });
  registerIpc();
  setConfigChangeListener((bundle) => notifyRenderer('config:changed', bundle));

  const win: BrowserWindow = createMainWindow();
  initWebUI(win);

  // P2-3：上次更新的结果，启动后消费一次并告诉用户
  setTimeout(() => {
    const notice = consumeStartupNotice();
    if (notice) {
      logInfo(`应用更新提示：${notice.text}`);
      notifyRenderer('update:notice', notice);
    }
  }, 2000);

  let previousAppState = getSnapshot().appState;
  setSnapshotListener((s) => {
    if (previousAppState === 'running' && s.appState === 'error' && !s.instances.some((v) => v.runtime.pending !== 'none')) {
      notify('实例离线', '内核或 WebUI 连接已断开，请查看日志。');
      emitToast('实例离线，请查看日志', 'error', 5000);
    }
    previousAppState = s.appState;
    updateTray(s);
    notifyRenderer('status:update', s);
  });
  logStore.onAppend((items) => notifyRenderer('log:append', items));
  onToast((t) => notifyRenderer('toast', t));
  onWebUI((w) => notifyRenderer('webui:update', w));
  onShortcut((s) => notifyRenderer('shortcut', s));
  onTotpRequired(() => notifyRenderer('ui:totp', true));
  onDiscovery((p) => notifyRenderer('discovery:progress', p));

  // 内嵌终端：数据流与退出事件转发渲染层（不轮询）。
  terminalEvents.on('data', (id: string, data: string) => notifyRenderer('terminal:data', { id, data }));
  terminalEvents.on('exit', (id: string, code: number | null) => notifyRenderer('terminal:exit', { id, code }));

  // 聊天工作台：实时消息与连接状态转发渲染层（不轮询）。
  chatEvents.on('message', (msg) => notifyRenderer('chat:message', msg));
  chatEvents.on('status', (s) => notifyRenderer('chat:status', s));
  // 附件事件：截图完成后把图片插进聊天草稿（P2-4）
  chatAttachmentEvents.on('attachment', (a) => notifyRenderer('chat:attachment', a));
  // P2-7 未读：转发给渲染层，同时更新托盘图标旁的数字
  chatEvents.on('unread', (u: { total: number }) => {
    setTrayUnread(u.total);
    notifyRenderer('chat:unread', u);
  });

  // 全局截图快捷键 Ctrl+Alt+S：任何页面都能唤起框选（与上游一致）。
  {
    const r = registerCaptureShortcut(() => {
      showMainWindow();
      const src = cursorScreenSourceId();
      const res = openCaptureOverlay(src, 'region');
      if (!res.ok) emitToast(`截图失败：${res.reason ?? '未知原因'}`, 'error', 4000);
    });
    if (r.ok) logInfo('全局截图快捷键已注册：Ctrl+Alt+S');
    else logWarn(`全局截图快捷键注册失败：${r.reason ?? '未知原因'}`);
  }

  initTray(
    {
      showConsole: () => { showMainWindow(); switchView('console'); },
      // D13：托盘「显示 WebUI」以前只切了主进程的 view 标记，渲染层完全不知道，
      // 所以点了没反应。现在 switchView 会 emit view:changed，渲染层据此切到 webui 路由。
      showWebUI: () => { showMainWindow(); switchView('webui'); },
      // 托盘动作也走 Bot（唯一实体），不再走旧 Instance 的 process-manager。
      start: () => {
        const id = getActiveBotId();
        if (!id) { emitToast('还没有 Bot：请先在「机器人」页新建', 'error', 4000); return; }
        void startBot(id).then((r) => emitToast(r.ok ? 'Bot 正在启动' : (r.reason ?? '启动失败'), r.ok ? 'success' : 'error', 4000));
      },
      stop: () => {
        const id = getActiveBotId();
        if (!id) return;
        void stopBot(id).then((r) => emitToast(r.ok ? 'Bot 已停止' : (r.reason ?? '停止失败'), r.ok ? 'success' : 'error', 4000));
      },
      restart: () => {
        const id = getActiveBotId();
        if (!id) return;
        void confirmRestart().then((yes) => {
          if (!yes) return;
          void stopBot(id).then((st) => {
            if (!st.ok) { emitToast(st.reason ?? '停止失败，未重启', 'error', 5000); return; }
            void startBot(id).then((r) => emitToast(r.ok ? 'Bot 正在重启' : (r.reason ?? '重启失败'), r.ok ? 'success' : 'error', 4000));
          });
        });
      },
      openWebUIExternal: () => {
        const webui = require('./webui') as typeof import('./webui');
        webui.openWebUIExternal('edge');
      },
      settings: () => notifyRenderer('ui:openSettings', '通用'),
      troubleshoot: () => notifyRenderer('ui:openSettings', '关于与排障'),
      exit: () => {
        void confirmExit().then((yes) => {
          if (yes) {
            runtime.quitting = true;
            app.quit();
          }
        });
      }
    },
    getSnapshot()
  );

  startStatusLoop();
  // P2-11：远端状态慢轮询（15s，SSH 往返很慢，独立于 1.5s 的本机快照循环）
  startRemoteStatusLoop();
  // B2：全进程唯一的资源采样器（3s，只采正在运行的 Bot），结果随 status 快照下发。
  startBotMetrics();
  startV3(app.getPath('userData'));
  onV3Update((s) => notifyRenderer('v3:update', s));
  reconcileAutoStart();

  // P2-10 桌面端心跳：远端 watch 据此判断「桌面端在场」→ 只探测不投递，避免双边重复告警。
  // 只有密钥认证的档案能无人值守地写心跳（密码不落盘，没法后台重连）。
  {
    const timer = setInterval(() => {
      const { listRemotes } = require('./v3') as typeof import('./v3');
      const { listWatchRecords, touchWatchPresent } = require('./remote-watch') as typeof import('./remote-watch');
      for (const rec of listWatchRecords()) {
        const profile = listRemotes().find((r) => r.id === rec.profileId);
        if (!profile || profile.authMethod !== 'key') continue;
        void touchWatchPresent(profile, undefined, rec.dir).catch(() => undefined);
      }
    }, 60_000);
    timer.unref?.();
  }
  // P2-7 后台接收：开启时启动即订阅内核事件流（关掉窗口也能收消息）
  setTrayUnread(chatUnreadTotal());
  if (getBundle().settings.chatBackgroundReceive) {
    const bg = setBackgroundReceive(true, getActiveBotId());
    if (!bg.ok) logWarn(`后台接收未能启动：${bg.reason ?? '未知原因'}`);
  }
  // P2-8 防撤回：内核撤回时保留本地已收到的原文
  if (getBundle().settings.chatAntiRecall) setAntiRecall(true);
  // 旧 Instance → Bot 档案的迁移只做一次：config.json 里 migrated=true 之后不再执行，
  // 否则用户删掉的旧实例会每次启动被重新「复活」成 Bot 档案。
  if (!isMigrated()) {
    try {
      const { migrateFromInstances } = require('./bots') as typeof import('./bots');
      migrateFromInstances(getBundle().instances);
      migrateProfileBotIds();
      markMigrated();
      logInfo('旧实例模型已迁移为 Bot 档案（本操作只执行一次）');
    } catch (err) {
      logWarn(`Bot 档案迁移失败，下次启动会重试：${(err as Error).message}`);
    }
  }
  // 活动 Bot 必须是持久化的事实（而不是每次靠「取第一个」兜底），否则 Bot 顺序一变就换了人。
  pinActiveBot();
  logInfo('SnowCatQQ Desktop 桌面控制台已启动');
  const bundle = getBundle();
  logInfo(`Bot ${listBots().length} 个，Profile ${bundle.profiles.length} 组，端口随 Bot 档案解析`);
  for (const w of require('./config').getConfigWarnings() as string[]) logWarn(w);

  app.on('before-quit', () => {
    runtime.quitting = true;
    stopStatusLoop();
    stopRemoteStatusLoop();
    stopBotMetrics();
    stopV3();
    // R1：MCP HTTP 监听要主动收掉，否则进程退不干净
    void mcpService.stop();
    // R3 · G-2：本地掉线监控的定时器也要收掉
    localWatch.stop();
    clearAllTimers();
    // Bot 内核是本应用拉起的 QQ 进程树，退出时必须主动收拾（挂到托盘不退出，不触发这里）。
    stopAllBots();
    proc.shutdownProcessManager();
    shutdownTerminals();
    stopChatEvents();
    stopEventStreamPublic(); // P0 调试台的 SSE 订阅也主动收掉
    closeCaptureOverlays(); // P2-2 截图覆盖层窗口
    unregisterCaptureShortcut(); // 全局快捷键必须注销，否则会残留注册
    // P2-3：退出这一刻才替换 app.asar（运行中被占用写不进去）
    applyPendingInstall();
    shutdownWebUI();
    destroyTray();
    destroyMainWindow();
  });
}

/**
 * stdio 模式入口（R1）。
 *
 * MCP 客户端（Claude Desktop / Cursor 等）拉起子进程的标准形态：
 * ```json
 * { "mcpServers": { "snowcatqq-desktop": {
 *     "command": "C:\\...\\SnowCatQQ Desktop.exe",
 *     "args": ["--mcp-stdio"] } } }
 * ```
 *
 * 走同一个 exe 而不是另外找 node.exe —— 用户不用管运行时在哪。
 * 这个模式下**不创建任何窗口**，只把 stdin/stdout 当成 JSON-RPC 管道。
 */
function bootstrapStdio(): void {
  ensureUserDataDir();
  startStdioServer(app.getPath('userData'));
  /**
   * **不要在这里 app.quit()**。
   *
   * MCP 客户端的握手是「先拉起进程 → 再往 stdin 写 initialize」，
   * 进程一启动就退出会永远等不到响应。真正的退出时机是
   * stdin 被关闭（客户端断开），由 mcp-stdio 里的 'end' 事件负责。
   */
  app.on('window-all-closed', () => {
    /* stdio 模式不建窗口；这里不退出，等 stdin 结束 */
  });
}

/**
 * 卸载用退出路径（R3 · G-9）。
 *
 * MSI 卸载前会调 `SnowCatQQ Desktop.exe quit-for-uninstall`。
 * 应用可能在托盘常驻 —— 文件被占用，MSI 就删不掉。
 * 所以这个开关要做的是：**把托盘里的实例真正停掉**，让文件释放。
 *
 * 走的清理与正常退出（before-quit）一致：停掉自己拉起的子进程 → 退托盘 → 退出。
 */
function quitForUninstall(): void {
  runtime.quitting = true;
  try {
    stopAllBots();
  } catch {
    /* 停不掉也要继续退 —— 文件占用由 MSI 报错兜底 */
  }
  try {
    destroyTray();
  } catch {
    /* 忽略 */
  }
  app.quit();
}

/**
 * 卸载请求的入口（R3 · G-9）。
 *
 * 两种情形：
 * - **已有实例在跑** → 这份进程拿不到单实例锁，
 *   但它的 argv 会通过 `second-instance` 传给真正该退的实例 → 那边退出。
 * - **没有实例在跑** → 这份进程自己就是那个实例，直接清理退出。
 *
 * **已有实例时必须等它真的退出**：
 * MSI 的自定义动作只等**这个**进程退出就往下走 RemoveFiles。
 * 如果这里发完请求立刻退，主实例还占着文件，
 * MSI 就会把文件推迟到重启时删除（msiexec 返回 3010 / 需要重启）——
 * 实测踩坑：icudtl.dat 与 v8_context_snapshot.bin 被推迟删除。
 * 所以这里轮询主实例是否已消失，等不到就一直等（最多 30s）。
 */
const UNINSTALL_WAIT_TIMEOUT_MS = 30_000;

/**
 * 交接文件：主实例把自己的 PID 写进去，第二实例据此判断「主实例退干净了没有」。
 *
 * 路径放在 userData 下（卸载不会删用户数据）。
 *
 * **用完要删**：这个文件留在用户数据里会污染「卸载前后文件数比对」，
 * 让验证脚本误判成用户数据被改动。第二实例确认主实例已死后负责清理。
 */
function primaryPidFile(): string {
  return path.join(app.getPath('userData'), 'uninstall-primary.pid');
}

/** 主实例：把 PID 写进交接文件，告诉第二实例「我正在退」。 */
function publishPrimaryPid(): void {
  try {
    fs.writeFileSync(primaryPidFile(), String(process.pid), 'utf8');
  } catch {
    /* 写不成就退回轮询进程数的方案 */
  }
}

/** 删掉交接文件（用完即清，别留在用户数据里）。 */
function removePrimaryPidFile(): void {
  try {
    fs.rmSync(primaryPidFile(), { force: true });
  } catch {
    /* 清不掉也不影响功能 */
  }
}

/** 第二实例：读交接文件里主实例的 PID；读不到说明主实例还没开始退。 */
function readPrimaryPid(): number | null {
  try {
    const raw = fs.readFileSync(primaryPidFile(), 'utf8').trim();
    const pid = Number(raw);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * 某个 PID 还活着吗。
 *
 * 用 tasklist 而不是 process.kill(pid, 0)：
 * 后者在 Windows 上只对「本进程有权限操作的目标」有效，
 * 跨会话 / 跨权限时不可靠 —— 而这里恰恰要判断的是另一个会话里的进程。
 */
function isPidAlive(pid: number): boolean {
  try {
    const out = execFileSync(
      'tasklist.exe',
      ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 }
    ) as unknown as string;
    return /"\d+"/.test(String(out)) && String(out).includes('","' + pid + '"');
  } catch {
    // 查不到就当作「还活着」：宁可多等，也不误判成「已释放」
    return true;
  }
}

function handleUninstallRequest(): void {
  if (!app.requestSingleInstanceLock()) {
    // 已有实例：argv 会送到那边，这边等它退干净再退
    logInfo('已有实例在运行，已发送卸载退出请求，等待其释放文件');
    waitForPrimaryInstanceExit();
    return;
  }
  logInfo('收到卸载退出请求，正在退出以释放文件');
  quitForUninstall();
}

/**
 * 等主实例退出后再退出本进程。
 *
 * 判据：主实例写下的 PID 消失（进程真的没了）。
 * 拿到 PID 之前先按「同名进程数」兜底 ——
 * 主实例写交接文件前，总有些别的信号能证明它还在。
 *
 * 为什么必须等：MSI 的自定义动作只等**这个**进程退出就往下走 RemoveFiles。
 * 发完请求立刻退的话，主实例还占着文件，MSI 就会把文件推迟到重启时删除
 * （msiexec 返回 3010）—— 实测踩坑：icudtl.dat 与 v8_context_snapshot.bin。
 */
function waitForPrimaryInstanceExit(): void {
  const selfPid = process.pid;
  const deadline = Date.now() + UNINSTALL_WAIT_TIMEOUT_MS;
  const tick = (): void => {
    const pid = readPrimaryPid();
    // 主实例已经写下 PID 且该进程消失 → 它退干净了
    if (pid !== null && pid !== selfPid && !isPidAlive(pid)) {
      // Chromium 映射的 icudtl.dat / v8_context_snapshot.bin 的句柄
      // 可能还没完全释放，MSI 紧接着删文件会撞上错误 32（文件正被另一进程使用），
      // 于是把删除推迟到重启。再等一会儿让句柄彻底松开。
      logInfo('主实例已退出，等待文件句柄释放…');
      setTimeout(() => {
        removePrimaryPidFile();
        app.quit();
      }, 2500);
      return;
    }
    if (Date.now() >= deadline) {
      // 超时也要退：文件占用由 MSI 报错兜底，总比 MSI 一直等着强
      logWarn('等待主实例退出超时，本进程退出');
      removePrimaryPidFile();
      app.quit();
      return;
    }
    setTimeout(tick, 500);
  };
  setTimeout(tick, 500);
}

if (process.argv.includes('quit-for-uninstall')) {
  void app.whenReady().then(handleUninstallRequest);
} else if (process.argv.includes('--mcp-stdio')) {
  void app.whenReady().then(bootstrapStdio);
} else {
  void app.whenReady().then(bootstrap);
}
