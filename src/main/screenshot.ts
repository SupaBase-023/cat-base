/**
 * P2-2 原生截图。
 *
 * ## 设计要点
 * ----------
 * 1. **抓取在主进程、裁剪与标注在覆盖层渲染进程**：
 *    覆盖层拿到的是**原始像素**（不缩放），选区/标注/拼接全在 canvas 里完成，
 *    这样不会有「截图被缩放后像素对不齐」的老问题。
 * 2. **覆盖层窗口是透明置顶窗口**，加载同一份 `index.html`（`?capture=1`），
 *    不额外打包第二个前端入口。
 * 3. **长截图 = 同区域连续切片 + 纵向拼接**：覆盖层在抓下一段时**先隐藏自己**，
 *    让用户去滚动目标内容；工具条是另一个小窗口，不挡屏幕。
 * 4. **不删文件**：截图只往 `userData/screenshots/` 写，不清理。
 *
 * ## P2-4：与聊天工作台打通
 * ------------------------
 * - `Ctrl+Alt+S` **全局快捷键**（Electron globalShortcut）：任何页面都能唤起框选。
 * - 覆盖层保存时如果当前处于「发到聊天」模式，图片会落盘成聊天附件并推给聊天页草稿。
 */
import { BrowserWindow, clipboard, desktopCapturer, globalShortcut, nativeImage, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export type CaptureSourceKind = 'screen' | 'window';

export interface CaptureSourceInfo {
  id: string;
  name: string;
  kind: CaptureSourceKind;
  /** 缩略图（dataURL），列表里显示用 */
  thumb: string;
}

export interface CapturedImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface SavedScreenshot {
  file: string;
  name: string;
  bytes: number;
  /** epoch ms */
  time: number;
}

const PRELOAD = path.join(__dirname, '../preload/index.js');
const INDEX_HTML = path.join(__dirname, '../renderer/index.html');

let baseDir = '';
let overlayWin: BrowserWindow | null = null;
let toolbarWin: BrowserWindow | null = null;

export function initScreenshots(userDataDir: string): void {
  baseDir = userDataDir;
}

export function screenshotDir(): string {
  return path.join(baseDir, 'screenshots');
}

/** 屏幕源按显示器的物理像素抓（1:1，不缩放）；窗口源给一个大框，尽量拿到原始尺寸。 */
function captureSizes(): { screen: { width: number; height: number }; window: { width: number; height: number } } {
  const displays = screen.getAllDisplays();
  let maxW = 1920;
  let maxH = 1080;
  for (const d of displays) {
    const s = d.scaleFactor || 1;
    maxW = Math.max(maxW, Math.round(d.bounds.width * s));
    maxH = Math.max(maxH, Math.round(d.bounds.height * s));
  }
  return { screen: { width: maxW, height: maxH }, window: { width: maxW, height: maxH } };
}

/** 列出可截的源（屏幕 + 窗口）。 */
export async function listCaptureSources(): Promise<CaptureSourceInfo[]> {
  const sizes = captureSizes();
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 480, height: 300 }
  });
  const out: CaptureSourceInfo[] = [];
  for (const s of sources) {
    const kind: CaptureSourceKind = s.id.startsWith('screen:') ? 'screen' : 'window';
    const thumb = s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL();
    out.push({
      id: s.id,
      name: s.name || (kind === 'screen' ? '屏幕' : '窗口'),
      kind,
      thumb
    });
  }
  void sizes;
  return out;
}

/** 抓取某个源的**原始像素**。 */
export async function captureSourceImage(sourceId: string): Promise<CapturedImage> {
  // 源 id 自带类型：屏幕是 `screen:<displayId>`，窗口是 `window:<id>:<name>`。
  // 所以**不用先枚举一遍**（枚举在本机要 2 秒，比抓图本身还贵）。
  const kind: CaptureSourceKind = sourceId.startsWith('screen:') ? 'screen' : 'window';

  // 只请求**目标那一种类型**，并且按目标显示器的真实像素给尺寸：
  // 一次性渲染所有屏幕 + 所有窗口的缩略图非常慢。
  let size: { width: number; height: number };
  if (kind === 'screen') {
    const displayId = sourceId.split(':')[1] ?? '';
    const disp = screen.getAllDisplays().find((d) => String(d.id) === displayId);
    const s = disp ? (disp.scaleFactor || 1) : 1;
    const b = disp ? disp.bounds : screen.getPrimaryDisplay().bounds;
    size = { width: Math.round(b.width * s), height: Math.round(b.height * s) };
  } else {
    const sizes = captureSizes();
    size = sizes.window;
  }

  const full = await desktopCapturer.getSources({
    types: kind === 'screen' ? ['screen'] : ['window'],
    thumbnailSize: size
  });
  const src = full.find((s) => s.id === sourceId);
  // 注意：**不能回退到 full[0]** —— 源不存在时静默截别的屏幕比报错更糟
  if (!src) throw new Error(`截图源已失效：${sourceId}`);
  if (src.thumbnail.isEmpty()) throw new Error('截图源没有可用的画面');
  const img = src.thumbnail;
  return {
    dataUrl: img.toDataURL(),
    width: img.getSize().width,
    height: img.getSize().height
  };
}

/**
 * 覆盖层与工具条之间的指令路由。
 *
 * 放在模块里而不是散在 IPC 里，是为了**应用与真机验证脚本走同一套路由**
 * （否则测试会验证出一套假的转发逻辑）。
 */
export function routeCaptureCommand(cmd: string, payload?: unknown): boolean {
  if (cmd === 'capture-next') {
    // 先把工具条与覆盖层都藏起来：用户要滚动真实内容，而且它们不能入镜
    hideCaptureToolbar();
    hideCaptureOverlay();
    setTimeout(() => sendCaptureCommand('capture-next', payload), 250);
    return true;
  }
  if (cmd === 'slice-done') return showCaptureToolbar();
  if (cmd === 'slice-count') return sendCaptureToolbarCommand('slice-count', payload);
  if (cmd === 'finish-long') {
    showCaptureToolbar();
    return sendCaptureCommand('finish-long', payload);
  }
  return sendCaptureCommand(cmd, payload);
}

/** 把 dataURL 存成 PNG（只写不删）。 */
export async function saveScreenshotData(dataUrl: string, prefix = 'shot'): Promise<SavedScreenshot> {
  const m = /^data:image\/[a-z+]+;base64,(.*)$/i.exec(dataUrl);
  if (!m) throw new Error('不是合法的图片 dataURL');
  const buf = Buffer.from(m[1], 'base64');
  const dir = screenshotDir();
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const name = `${prefix}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, buf);
  return { file, name, bytes: buf.length, time: d.getTime() };
}

/** 列出已保存的截图（新的在前）。 */
export function listSavedScreenshots(limit = 30): SavedScreenshot[] {
  const dir = screenshotDir();
  try {
    const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png'));
    return files
      .map((name) => {
        const file = path.join(dir, name);
        const st = fs.statSync(file);
        return { file, name, bytes: st.size, time: st.mtimeMs };
      })
      .sort((a, b) => b.time - a.time)
      .slice(0, Math.max(1, limit));
  } catch {
    return [];
  }
}

/** 在资源管理器里定位。 */
export function revealScreenshot(file: string): void {
  if (!fs.existsSync(file)) return;
  shell.showItemInFolder(file);
}

/** 复制到剪贴板。 */
export function copyScreenshotFile(file: string): void {
  if (!fs.existsSync(file)) return;
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return;
  clipboard.writeImage(img);
}

/* --------------------------- 覆盖层 / 工具条窗口 --------------------------- */

function displayFor(sourceId: string): Electron.Display {
  const all = screen.getAllDisplays();
  if (sourceId.startsWith('screen:')) {
    const id = sourceId.split(':')[1];
    const hit = all.find((d) => String(d.id) === id);
    if (hit) return hit;
  }
  return screen.getPrimaryDisplay();
}

/** 打开覆盖层：透明置顶全屏窗口，加载同一份 index.html（?capture=1）。 */
export function openCaptureOverlay(sourceId: string, mode: 'region' | 'long'): { ok: boolean; reason?: string } {
  try {
    closeCaptureOverlays();
    const disp = displayFor(sourceId);
    const win = new BrowserWindow({
      x: disp.bounds.x,
      y: disp.bounds.y,
      width: disp.bounds.width,
      height: disp.bounds.height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        // 长截图时覆盖层是隐藏的：关掉后台节流，否则隐藏窗口里的抓取会被拖慢
        backgroundThrottling: false
      }
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.loadFile(INDEX_HTML, {
      search: `capture=1&sourceId=${encodeURIComponent(sourceId)}&mode=${encodeURIComponent(mode)}`
    }).catch(() => undefined);
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (overlayWin === win) overlayWin = null;
    });
    overlayWin = win;
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `打开覆盖层失败：${(e as Error).message}` };
  }
}

/** 打开长截图工具条（底部居中的小窗，不挡屏幕）。 */
export function openCaptureToolbar(): { ok: boolean; reason?: string } {
  try {
    if (toolbarWin && !toolbarWin.isDestroyed()) return { ok: true };
    const disp = screen.getPrimaryDisplay();
    const w = 360;
    const h = 72;
    const win = new BrowserWindow({
      x: Math.round(disp.bounds.x + (disp.bounds.width - w) / 2),
      y: Math.round(disp.bounds.y + disp.bounds.height - h - 24),
      width: w,
      height: h,
      transparent: true,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        // 长截图时覆盖层是隐藏的：关掉后台节流，否则隐藏窗口里的抓取会被拖慢
        backgroundThrottling: false
      }
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.loadFile(INDEX_HTML, { search: 'capture=1&role=toolbar' }).catch(() => undefined);
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (toolbarWin === win) toolbarWin = null;
    });
    toolbarWin = win;
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `打开工具条失败：${(e as Error).message}` };
  }
}

/** 给覆盖层发指令（工具条 → 覆盖层）。 */
export function sendCaptureCommand(cmd: string, payload?: unknown): boolean {
  if (!overlayWin || overlayWin.isDestroyed()) return false;
  overlayWin.webContents.send('capture:command', { cmd, payload });
  return true;
}

/** 给工具条发指令（覆盖层 → 工具条）。 */
export function sendCaptureToolbarCommand(cmd: string, payload?: unknown): boolean {
  if (!toolbarWin || toolbarWin.isDestroyed()) return false;
  toolbarWin.webContents.send('capture:command', { cmd, payload });
  return true;
}

/**
 * 隐藏覆盖层。
 *
 * 长截图的关键：抓下一段之前**必须把覆盖层藏起来** ——
 * 否则抓到的是覆盖层自己（那张冻结的画面），用户根本没机会滚动目标内容。
 */
export function hideCaptureOverlay(): boolean {
  if (!overlayWin || overlayWin.isDestroyed()) return false;
  overlayWin.hide();
  return true;
}

/** 隐藏工具条（抓图时别让它入镜）。 */
export function hideCaptureToolbar(): boolean {
  if (!toolbarWin || toolbarWin.isDestroyed()) return false;
  toolbarWin.hide();
  return true;
}

/** 重新显示工具条。 */
export function showCaptureToolbar(): boolean {
  if (!toolbarWin || toolbarWin.isDestroyed()) return false;
  toolbarWin.show();
  toolbarWin.focus();
  return true;
}

/** 关闭覆盖层与工具条。 */
export function closeCaptureOverlays(): void {
  for (const w of [overlayWin, toolbarWin]) {
    try {
      if (w && !w.isDestroyed()) w.destroy();
    } catch { /* ignore */ }
  }
  overlayWin = null;
  toolbarWin = null;
}

/** 覆盖层是否还活着。 */
export function captureOverlayAlive(): boolean {
  return Boolean(overlayWin && !overlayWin.isDestroyed());
}

/** 取覆盖层窗口句柄（供真机验证脚本驱动 UI）。 */
export function getCaptureOverlay(): BrowserWindow | null {
  return overlayWin && !overlayWin.isDestroyed() ? overlayWin : null;
}

/** 取工具条窗口句柄（供真机验证脚本驱动 UI）。 */
export function getCaptureToolbar(): BrowserWindow | null {
  return toolbarWin && !toolbarWin.isDestroyed() ? toolbarWin : null;
}

/* --------------------------- 全局快捷键（P2-4） --------------------------- */

/** 默认截图快捷键（与上游 NapCatQQ-Desktop 一致）。 */
export const DEFAULT_CAPTURE_SHORTCUT = 'Ctrl+Alt+S';

/**
 * 全局快捷键唤起截图：抓**当前鼠标所在显示器**。
 * 用 globalShortcut（系统级）而不是渲染层键盘事件：聊天页没打开时也要能截。
 */
export function registerCaptureShortcut(onTrigger: () => void): { ok: boolean; reason?: string } {
  try {
    const ok = globalShortcut.register(DEFAULT_CAPTURE_SHORTCUT, () => {
      try { onTrigger(); } catch { /* ignore */ }
    });
    if (!ok) {
      return { ok: false, reason: `快捷键 ${DEFAULT_CAPTURE_SHORTCUT} 已被其他程序占用` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/** 注销全局快捷键（退出时必须调，否则会残留注册）。 */
export function unregisterCaptureShortcut(): void {
  try {
    if (globalShortcut.isRegistered(DEFAULT_CAPTURE_SHORTCUT)) {
      globalShortcut.unregister(DEFAULT_CAPTURE_SHORTCUT);
    }
  } catch { /* ignore */ }
}

/** 鼠标当前所在显示器的抓屏源 id（`screen:<displayId>`）。 */
export function cursorScreenSourceId(): string {
  const pt = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(pt);
  return `screen:${disp.id}`;
}
