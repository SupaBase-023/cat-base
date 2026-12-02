import { app, Menu, Tray } from 'electron';
import path from 'node:path';
import type { StatusSnapshot } from '../shared/types';

export interface TrayHandlers {
  showConsole(): void;
  showWebUI(): void;
  start(): void;
  stop(): void;
  restart(): void;
  openWebUIExternal(): void;
  settings(): void;
  troubleshoot(): void;
  exit(): void;
}

let tray: Tray | null = null;
let current: StatusSnapshot | null = null;
let handlers: TrayHandlers | null = null;
/** 未读消息总数（托盘图标旁显示）。 */
let unreadCount = 0;

function icon(state: string): string {
  // 用逐尺寸 PNG：asar 内的 ICO 在部分 Windows/Electron 组合下 nativeImage 解码失败。
  return path.join(app.getAppPath(), 'assets', `tray_${state}-16.png`);
}

/**
 * 托盘菜单。状态快照已由 Bot 派生（status.ts 直接读 bots.json + 托管进程），
 * 因此这里统计的就是「有几只 Bot 在跑」，不再是那套永远不会更新的旧 Instance。
 */
function buildMenu(): void {
  if (!tray || !handlers || !current) return;
  const s = current;
  const active = s.instances.find((v) => v.id === s.activeInstanceId);
  // 启动/停止是串行资源操作：有 Bot 处于启动中就别让用户再点（避免同运行时互踩）
  const busy = s.instances.some((v) => v.runtime.status === 'starting' || v.runtime.status === 'stopping');
  const running = s.instances.filter((v) => v.runtime.status === 'running' || v.runtime.status === 'needsSelection').length;
  const webEnabled = Boolean(active?.signals.webui.state === 'ok' && active.staticAssetsOk);
  const startEnabled = !busy && Boolean(active) && active!.runtime.status !== 'running'
    && active!.runtime.status !== 'needsSelection' && active!.runtime.status !== 'starting';
  const stopEnabled = !busy && Boolean(active) && active!.runtime.status !== 'idle';

  const menu = Menu.buildFromTemplate([
    { label: `显示控制台${running > 0 ? `（${running} 只 Bot 运行中）` : ''}`, click: handlers.showConsole },
    ...(unreadCount > 0
      ? [{ label: `${unreadCount} 条未读消息`, enabled: false }]
      : []),
    { label: '显示 WebUI', enabled: webEnabled, click: handlers.showWebUI },
    { type: 'separator' },
    { label: `启动 Bot${active ? `：${active.name}` : ''}`, enabled: startEnabled, click: handlers.start },
    { label: '停止 Bot', enabled: stopEnabled, click: handlers.stop },
    { label: '重启 Bot', enabled: stopEnabled, click: handlers.restart },
    { type: 'separator' },
    { label: '打开 WebUI（独立窗口）', enabled: webEnabled, click: handlers.openWebUIExternal },
    { label: '设置', click: handlers.settings },
    { label: '排障', click: handlers.troubleshoot },
    { type: 'separator' },
    { label: '退出', click: handlers.exit }
  ]);
  tray.setContextMenu(menu);
}

export function initTray(h: TrayHandlers, initial: StatusSnapshot): void {
  handlers = h;
  current = initial;
  tray = new Tray(icon('idle'));
  tray.setToolTip('SnowCatQQ Desktop · 桌面控制台');
  buildMenu();
  tray.on('click', () => h.showConsole());
  tray.on('double-click', () => h.showConsole());
}

export function updateTray(s: StatusSnapshot): void {
  current = s;
  if (!tray) return;
  tray.setImage(icon(s.trayState));
  const detail = s.appState === 'running' ? '运行中'
    : s.appState === 'error' ? '异常 · 查看日志'
    : s.appState === 'starting' ? '启动中…'
    : s.appState === 'stopping' ? '停止中…'
    : s.appState === 'discovering' ? '发现中…' : '就绪 · 未启动';
  const unreadPart = unreadCount > 0 ? ` · ${unreadCount} 条未读` : '';
  tray.setToolTip(`SnowCatQQ Desktop · ${detail}${unreadPart}`);
  buildMenu();
}

/** 更新未读数（聊天工作台收到新消息时调用）。 */
export function setTrayUnread(count: number): void {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (n === unreadCount) return;
  unreadCount = n;
  if (!tray) return;
  // Windows 托盘图标旁显示数字；macOS/Linux 忽略（setTitle 只在 Windows 生效）
  try { tray.setTitle(n > 0 ? (n > 99 ? '99+' : String(n)) : ''); } catch { /* ignore */ }
  if (current) updateTray(current);
}

export function destroyTray(): void {
  tray?.destroy();
  tray = null;
}
