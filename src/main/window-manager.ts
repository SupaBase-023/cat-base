import { app, BrowserWindow, dialog, screen } from 'electron';
import path from 'node:path';
import { getBundle, saveSettings } from './config';
import { isPending } from './process-manager';
import { runtime } from './runtime';
import { logInfo } from './log-tail';

let mainWindow: BrowserWindow | null = null;
let activeView: 'console' | 'webui' = 'console';

const PRELOAD = path.join(__dirname, '../preload/index.js');
const INDEX_HTML = path.join(__dirname, '../renderer/index.html');
const MIN_W = 760;
const MIN_H = 520;

function safeBounds(view: 'console' | 'webui') {
  const cfg = getBundle().settings;
  const wanted = cfg.windowBounds[view];
  const def = view === 'console' ? { width: 1280, height: 840 } : { width: 1200, height: 800 };
  const fb = screen.getPrimaryDisplay().workArea;
  let width = Math.max(MIN_W, wanted?.width ?? def.width);
  let height = Math.max(MIN_H, wanted?.height ?? def.height);
  width = Math.min(width, fb.width);
  height = Math.min(height, fb.height);
  let x = wanted?.x ?? -1;
  let y = wanted?.y ?? -1;
  if (x < fb.x || y < fb.y || x + width > fb.x + fb.width || y + height > fb.y + fb.height) {
    x = Math.round(fb.x + (fb.width - width) / 2);
    y = Math.round(fb.y + (fb.height - height) / 2);
  }
  return { x, y, width, height };
}

export function createMainWindow(): BrowserWindow {
  const cfg = getBundle().settings;
  activeView = cfg.activeView === 'webui' ? 'webui' : 'console';
  const bounds = safeBounds(activeView);
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_W,
    minHeight: MIN_H,
    frame: false,
    show: true,
    backgroundColor: '#1B1F22',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false
    }
  });

  mainWindow.loadFile(INDEX_HTML).catch((e) => {
    logInfo(`控制台页面加载失败：${(e as Error).message}`);
  });

  mainWindow.on('close', (event) => {
    if (runtime.quitting || !mainWindow) return;
    event.preventDefault();
    if (isPending()) {
      mainWindow.hide();
      mainWindow.webContents.send('toast', { text: '已最小化到托盘，启停任务继续进行', kind: 'info' });
      return;
    }
    if (getBundle().settings.closeAction === 'exit') {
      void confirmExit().then((yes) => {
        if (yes) {
          runtime.quitting = true;
          app.quit();
        }
      });
      return;
    }
    mainWindow.hide();
    mainWindow.webContents.send('toast', { text: '已最小化到托盘，双击图标可显示', kind: 'info' });
  });

  mainWindow.on('resize', () => persistCurrentBounds());
  mainWindow.on('move', () => persistCurrentBounds());

  return mainWindow;
}

function persistCurrentBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  const b = mainWindow.getBounds();
  const prev = getBundle().settings.windowBounds[activeView];
  if (prev && prev.x === b.x && prev.y === b.y && prev.width === b.width && prev.height === b.height) return;
  const settings = getBundle().settings;
  settings.windowBounds[activeView] = b;
  saveSettings(settings);
}

export function setActiveView(view: 'console' | 'webui'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  persistCurrentBounds();
  activeView = view;
  const b = safeBounds(view);
  mainWindow.setBounds(b);
  saveSettings({ activeView: view });
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

export function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.show();
  mainWindow.focus();
}

export function minimizeWindow(): void {
  mainWindow?.minimize();
}

export function toggleMaximize(): void {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
}

/** 退出前安全检查：焦点在「取消」。 */
export async function confirmExit(): Promise<boolean> {
  if (!mainWindow) return true;
  const reason = isPending() ? '当前正在启停，退出将中断操作' : '当前有实例在运行，退出将中断服务';
  const r = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: '退出 SnowCatQQ Desktop',
    message: `${reason}。是否继续？`,
    buttons: ['取消', '退出'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return r.response === 1;
}

/** 重启前二次确认：与渲染层「确认重启实例」文案一致，焦点在取消。 */
export async function confirmRestart(): Promise<boolean> {
  if (!mainWindow) return true;
  const r = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: '确认重启实例',
    message: '重启将结束当前实例进程并重新拉起，期间服务短暂中断。是否继续？',
    buttons: ['取消', '确认重启'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return r.response === 1;
}

export function destroyMainWindow(): void {
  mainWindow = null;
}
