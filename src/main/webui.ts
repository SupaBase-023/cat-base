import { app, session, shell, WebContents, BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { Instance, WebUIInfo, WebUIState } from '../shared/types';
import { getBundle, getActiveBotAsInstanceView } from './config';
import { readTokenFromRuntime } from './bots';
import { loginCredential } from './api-client';
import { deepLink, staticAssetsOk } from './port-resolver';
import { emitShortcut, emitToast, emitTotpRequired, emitWebUI } from './events';
import { logError, logInfo, logWarn } from './log-tail';
import { runtime } from './runtime';
import { getSnapshot } from './status';

/**
 * 内嵌 WebUI 双视图。继承旧 ux-spec §10 全部技术细节：
 * SHA256(token+".napcat") → login → Bearer 请求头注入 / 401 一次性重登 /
 * 不销毁 WebView / URL 白名单 / 白屏三级兜底 / 焦点避让 / 软刷新保护终端会话。
 *
 * 【第二轮收敛】地址、端口、白名单、token 一律来自「活动 Bot」：
 * Bot 是唯一实体，Instance 只剩 getActiveBotAsInstanceView() 给出的展示形状。
 * 之前绑 Instance 会出现两处分叉：状态页显示 Bot 已运行，而 WebUI 去读一个永远不会更新的
 * 旧 Instance 端口（于是永远「端口未确认」）。
 */

const PARTITION = 'napcat-base-webui';
const ALLOWED_ROUTES = new Set([
  '/', '/network', '/config', '/logs', '/debug/http', '/debug/ws', '/file_manager',
  '/terminal', '/plugins', '/plugin_store', '/extension', '/about', '/qq_login', '/web_login'
]);

/**
 * 14 个内核页的中文名。
 *
 * ## 为什么放主进程
 * `ALLOWED_ROUTES` 是**唯一**的路由白名单（导航拦截、deep link 都用它）。
 * 快捷入口表如果放在渲染层，就会出现第二份路由名单 —— 两份不同步的话，
 * 用户点到的入口可能被白名单拒掉。
 * 所以：路由名单在主进程，中文名也放这儿，渲染层通过 IPC 取。
 *
 * ## 命名来源
 * 与 `napcat-desktop-features.md:38` 记录的对方侧边栏菜单标签一致
 * （关于我们 / 基础信息 / 实时调试 / 扩展页面 / 接口调试 / 插件商店 / 插件管理 /
 *  文件管理 / 系统终端 / 系统配置 / 网络配置 / 雪猫日志 …）。
 */
const ROUTE_LABELS: Record<string, string> = {
  '/': '总览',
  '/network': '网络配置',
  '/config': '系统配置',
  '/logs': '雪猫日志',
  '/debug/http': '接口调试',
  '/debug/ws': '实时调试',
  '/file_manager': '文件管理',
  '/terminal': '系统终端',
  '/plugins': '插件管理',
  '/plugin_store': '插件商店',
  '/extension': '扩展页面',
  '/about': '关于我们',
  '/qq_login': 'QQ 登录',
  '/web_login': 'Web 登录'
};

/**
 * 14 页快捷入口（features §4.3 工具条要求的第六个控件）。
 *
 * 按 features:216「14 页快捷入口已覆盖导航」的分组排：
 * 核心 6（总览/网络/系统配置/日志/调试/文件）+ 登录 2 + 其余。
 */
export function webuiRouteShortcuts(): Array<{ route: string; label: string }> {
  const order = [
    '/', '/network', '/config', '/logs', '/debug/http', '/debug/ws', '/file_manager',
    '/terminal', '/plugins', '/plugin_store', '/extension', '/about', '/qq_login', '/web_login'
  ];
  return order
    .filter((r) => ALLOWED_ROUTES.has(r))
    .map((route) => ({ route, label: ROUTE_LABELS[route] ?? route }));
}

let webContentsRef: WebContents | null = null;
let info: WebUIInfo = {
  state: 'unready', message: '', route: '/', url: '', canGoBack: false, canGoForward: false
};
let pendingRoute = '/';
let everLoaded = false;
let apiSuccessAt = 0;
let blankTimer: NodeJS.Timeout | null = null;

/** 活动 Bot 的 Instance 形状视图（每次实时取，Bot 改端口立刻生效）。 */
function activeInstance(): Instance | undefined {
  return getActiveBotAsInstanceView();
}

/** 白名单：仅当前实例动态端口的 127.0.0.1 / localhost。 */
export function isAllowedUrl(url: string): boolean {
  const instance = activeInstance();
  if (!instance?.webuiPort) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:') return false;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return false;
    return Number(u.port || '80') === instance.webuiPort;
  } catch {
    return false;
  }
}

export function openExternalSafe(url: string): void {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      logWarn(`已拦截不安全外链：${url}`);
      return;
    }
    void shell.openExternal(url);
  } catch {
    logWarn(`外链格式无效：${url}`);
  }
}

function publish(state: WebUIState, message = ''): WebUIInfo {
  const link = deepLink(activeInstance(), info.route) ?? '';
  info = {
    ...info,
    state,
    message,
    url: link,
    canGoBack: webContentsRef?.canGoBack() ?? false,
    canGoForward: webContentsRef?.canGoForward() ?? false
  };
  emitWebUI(info);
  return info;
}

function normalizeRoute(route: string): string {
  if (!route) return '/';
  const clean = route.startsWith('/') ? route : `/${route}`;
  return ALLOWED_ROUTES.has(clean) ? clean : '/';
}

export function webviewRuntimeAvailable(): boolean {
  if (process.platform !== 'win32') return true;
  try {
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    execFileSync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', '/v', 'pv'],
      { stdio: 'ignore', timeout: 1500, windowsHide: true }
    );
    return true;
  } catch {
    try {
      const local = `${process.env.LOCALAPPDATA ?? ''}\\Microsoft\\EdgeWebView\\Application`;
      return fs.existsSync(local);
    } catch {
      return true;
    }
  }
}

function injectLocalStorageCredential(credential: string): void {
  const key = getBundle().settings.credentialKey.trim();
  if (!key || !webContentsRef || webContentsRef.isDestroyed()) return;
  const script = `try{localStorage.setItem(${JSON.stringify(key)},${JSON.stringify(JSON.stringify(credential))})}catch(e){}`;
  void webContentsRef.executeJavaScript(script).catch(() => undefined);
}

function scheduleBlankCheck(): void {
  if (blankTimer) clearTimeout(blankTimer);
  const startedAt = Date.now();
  blankTimer = setTimeout(() => {
    blankTimer = null;
    if (!webContentsRef || webContentsRef.isDestroyed() || info.state !== 'ready') return;
    const recentApi = apiSuccessAt >= startedAt - 500;
    void webContentsRef
      .executeJavaScript('(function(){var r=document.querySelector("#root");return r?r.childElementCount:(document.body?document.body.innerText.trim().length:-1)})()')
      .then((count) => {
        if (!recentApi && Number(count) === 0) {
          logWarn('WebUI 疑似白屏：3s 内无 API 成功响应且 #root 为空');
          publish('blank', 'WebUI 页面可能无法加载，请检查实例的 static 目录');
          emitToast('WebUI 页面可能无法加载，请检查 Shell 目录完整性', 'error', 5000);
        }
      })
      .catch(() => undefined);
  }, 3000);
  blankTimer.unref?.();
}

/** 鉴权：动态 token → hash → login → 内存凭据 + 请求头注入。 */
export async function authenticate(
  route = pendingRoute,
  reloadAfter = false,
  totpCode?: string,
  isAutoRelogin = false
): Promise<WebUIInfo> {
  const instance = activeInstance();
  if (!instance?.webuiPort) {
    return publish('unready', '还没有可用的 Bot：请先在「机器人」页新建 Bot 并启动');
  }
  if (!isAutoRelogin) runtime.autoReloginUsed.delete(instance.id);
  publish('authenticating', '正在完成 WebUI 鉴权…');
  if (!webviewRuntimeAvailable()) {
    logError('WebView2 运行时缺失，已降级外开');
    return publish('webviewMissing', '缺少 WebView2 运行时，无法内嵌 WebUI');
  }
  // token 只从该 Bot 的运行时目录读（<runtimeRoot>/config/webui.json），与 bots.ts 共用一份实现。
  const token = instance.shellDir ? readTokenFromRuntime(instance.shellDir) : '';
  if (!token) {
    const detail = `读取 token 失败：${instance.shellDir ?? '（未配置运行时目录）'}\\config\\webui.json 缺少 token`;
    logError(`WebUI 自动鉴权失败：${detail}`);
    return publish('authFailed', `WebUI 鉴权失败：${detail}`);
  }
  try {
    const res = await loginCredential(token, instance.webuiPort, totpCode);
    const credential = res?.data?.Credential;
    const message = String(res?.message ?? '');
    if (res?.code !== 0 || !credential) {
      const twoFactor = /totp|2fa|passkey|验证码|双因素/i.test(message);
      if (twoFactor) {
        logWarn('WebUI 开启了 2FA / Passkey，交由用户手动完成，不自动绕过');
        runtime.authStates.set(instance.id, 'need2fa');
        emitTotpRequired();
        return publish('authFailed', 'WebUI 已开启双因素认证，请输入验证码或前往 Web 登录完成验证');
      }
      logError(`WebUI 自动鉴权失败：${message || `code=${res?.code ?? 'unknown'}`}`);
      runtime.authStates.set(instance.id, 'failed');
      return publish('authFailed', `WebUI 鉴权失败：${message || '登录接口未返回凭据'}`);
    }
    runtime.credentials.set(instance.id, credential);
    runtime.credentialOkAt.set(instance.id, Date.now());
    runtime.authStates.set(instance.id, 'ready');
    if (getBundle().settings.credentialKey.trim()) injectLocalStorageCredential(credential);
    info.route = normalizeRoute(route);
    pendingRoute = info.route;
    const loaded = publish('ready');
    if (webContentsRef && !webContentsRef.isDestroyed() && (reloadAfter || !everLoaded)) {
      loadRoute(info.route, true);
    }
    return loaded;
  } catch (e) {
    const reason = (e as Error).message;
    logError(`WebUI 自动鉴权失败：${reason}`);
    runtime.authStates.set(instance.id, 'failed');
    return publish('authFailed', `WebUI 鉴权失败：${reason}`);
  }
}

export function loadRoute(route: string, force = false): void {
  const target = deepLink(activeInstance(), route);
  info.route = normalizeRoute(route);
  pendingRoute = info.route;
  if (!target || !webContentsRef || webContentsRef.isDestroyed()) return;
  const current = webContentsRef.getURL();
  if (!force && current === target) return;
  apiSuccessAt = 0;
  webContentsRef.loadURL(target).catch((e: Error) => {
    logError(`WebUI 加载失败：${e.message}`);
    publish('blank', `WebUI 加载失败：${e.message}`);
  });
  if (force) everLoaded = true;
}

export function enterWebUI(route?: string): WebUIInfo {
  const instance = activeInstance();
  const target = normalizeRoute(route ?? getBundle().settings.lastRoute);
  info.route = target;
  pendingRoute = target;
  if (!instance?.webuiPort) return publish('unready', '还没有可用的 Bot：请先在「机器人」页新建 Bot 并启动');
  const view = getSnapshot().instances.find((v) => v.id === instance.id);
  if (view && view.signals.webui.state !== 'ok' && view.signals.webui.state !== 'transitional') {
    return publish('unready', '该 Bot 的 WebUI 还没起来：请先启动它，等端口就绪后再进入');
  }
  if (!webviewRuntimeAvailable()) return publish('webviewMissing', '缺少 WebView2 运行时，无法内嵌 WebUI');
  const credential = runtime.credentials.get(instance.id);
  if (!credential) {
    void authenticate(target, true);
    return info;
  }
  publish('ready');
  loadRoute(target, false);
  return info;
}

export function leaveWebUI(): void {
  // 只隐藏 WebView，不销毁会话（终端 SSE / 登录态保留）。
  const settings = getBundle().settings;
  if (settings.lastRoute !== info.route) {
    const { saveSettings } = require('./config') as typeof import('./config');
    saveSettings({ lastRoute: info.route });
  }
}

export function navigateWebUI(route: string): WebUIInfo {
  const target = normalizeRoute(route);
  if (!activeInstance()?.webuiPort) return publish('unready', 'WebUI 尚未就绪');
  info.route = target;
  publish(info.state === 'ready' ? 'ready' : info.state);
  loadRoute(target, false);
  return info;
}

export function goBack(): void {
  if (webContentsRef && !webContentsRef.isDestroyed() && webContentsRef.canGoBack()) webContentsRef.goBack();
}

export function goForward(): void {
  if (webContentsRef && !webContentsRef.isDestroyed() && webContentsRef.canGoForward()) webContentsRef.goForward();
}

/** 终端会话保护：软刷新，不重建 WebView。 */
export function softReloadWebUI(): void {
  if (!webContentsRef || webContentsRef.isDestroyed()) return;
  apiSuccessAt = 0;
  void webContentsRef.executeJavaScript('location.reload()').catch(() => undefined);
}

export function reloadWebUI(): void {
  if (!webContentsRef || webContentsRef.isDestroyed()) return;
  apiSuccessAt = 0;
  void authenticate(info.route, true);
}

export function blurWebView(): void {
  if (!webContentsRef || webContentsRef.isDestroyed()) return;
  void webContentsRef
    .executeJavaScript('try{window.blur();var e=document.activeElement;if(e&&e.blur)e.blur()}catch(_){}')
    .catch(() => undefined);
}

export async function retryAuth(): Promise<WebUIInfo> {
  runtime.credentials.delete(activeInstance()?.id ?? '');
  await authenticate(info.route, true);
  return info;
}

export function openLoginPage(): void {
  publish('ready');
  loadRoute('/web_login', true);
}

export function dismissBlank(): void {
  const view = getSnapshot().instances.find((v) => v.id === activeInstance()?.id);
  if (view?.runtime.status === 'running' || view?.runtime.status === 'needsSelection') publish('ready');
  else publish('unready', 'WebUI 尚未就绪');
}

export function getWebUIInfo(): WebUIInfo {
  return {
    ...info,
    url: deepLink(activeInstance(), info.route) ?? info.url,
    canGoBack: webContentsRef?.canGoBack() ?? false,
    canGoForward: webContentsRef?.canGoForward() ?? false
  };
}

export function checkStatic(): boolean {
  return staticAssetsOk(activeInstance());
}

export function openWebUIExternal(mode: 'edge' | 'browser'): void {
  const url = deepLink(activeInstance(), info.route);
  if (!url) {
    emitToast('实例端口尚未确认', 'error');
    return;
  }
  try {
    if (mode === 'edge') {
      const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
      if (fs.existsSync(edge)) {
        spawn(edge, [`--app=${url}`, '--window-size=1280,860'], { shell: false, detached: false, windowsHide: true });
      } else {
        void shell.openExternal(url);
      }
    } else {
      void shell.openExternal(url);
    }
    logInfo(`已打开 ${url}`);
  } catch (e) {
    logError(`打开失败：${(e as Error).message}`);
    emitToast('打开失败，请检查浏览器环境', 'error');
  }
}

export function initWebUI(mainWindow: BrowserWindow): void {
  const ses = session.fromPartition(PARTITION);
  // 过滤条件用通配域，端口在回调里按当前实例动态校验 —— 端口变化无需重建过滤器。
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['http://127.0.0.1/*', 'http://localhost/*'] },
    (details, callback) => {
      const instance = activeInstance();
      if (instance?.webuiPort && isAllowedUrl(details.url)) {
        const credential = runtime.credentials.get(instance.id);
        if (credential) {
          const headers = { ...details.requestHeaders };
          headers.Authorization = `Bearer ${credential}`;
          callback({ requestHeaders: headers });
          return;
        }
      }
      callback({ requestHeaders: details.requestHeaders });
    }
  );
  ses.webRequest.onCompleted(
    { urls: ['http://127.0.0.1/*', 'http://localhost/*'] },
    (details) => {
      const instance = activeInstance();
      if (!instance?.webuiPort || !isAllowedUrl(details.url) || !details.url.includes('/api/')) return;
      if (details.statusCode >= 200 && details.statusCode < 300) apiSuccessAt = Date.now();
      if (details.statusCode !== 401 || runtime.reloginInFlight.has(instance.id)) return;
      if (!runtime.autoReloginUsed.has(instance.id)) {
        runtime.autoReloginUsed.add(instance.id);
        runtime.reloginInFlight.add(instance.id);
        publish('authenticating', '登录态失效，正在重新鉴权…');
        logWarn('WebUI 凭据失效，自动重新 login 一次');
        void authenticate(info.route, true, undefined, true).finally(() => {
          runtime.reloginInFlight.delete(instance.id);
        });
      } else if (info.state === 'ready') {
        runtime.authStates.set(instance.id, 'failed');
        publish('authFailed', 'WebUI 鉴权失败：重新登录后仍被拒绝，请检查 token 或点击重试鉴权');
      }
    }
  );

  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return;
    webContentsRef = contents;
    const guard = (url: string): boolean => {
      if (isAllowedUrl(url)) return true;
      openExternalSafe(url);
      return false;
    };
    contents.on('will-navigate', (event, url) => { if (!guard(url)) event.preventDefault(); });
    contents.on('will-redirect', (event, url) => { if (!guard(url)) event.preventDefault(); });
    contents.setWindowOpenHandler(({ url }) => {
      if (isAllowedUrl(url)) {
        loadRoute(new URL(url).hash.replace(/^#\/?/, '/') || '/', false);
      } else {
        openExternalSafe(url);
      }
      return { action: 'deny' };
    });

    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const ctrl = input.control || input.meta;
      const key = input.key.toLowerCase();
      let combo = '';
      if (ctrl && key === 'tab') combo = input.shift ? 'ctrl+shift+tab' : 'ctrl+tab';
      // 通用 ctrl+<数字>：与渲染层 NAV/direct 表同步（QA P1-9 后半）。
      // 以前只映射 1/2，WebUI 覆盖层里 Ctrl+3..7 无反应；这里统一转发，渲染层自己决定跳哪一页。
      else if (ctrl && /^[1-9]$/.test(key)) combo = `ctrl+${key}`;
      else if (ctrl && key === ',') combo = 'ctrl+,';
      else if (ctrl && key === 'w') combo = 'ctrl+w';
      else if (input.alt && input.key === 'ArrowLeft') combo = 'alt+left';
      else if (input.alt && input.key === 'ArrowRight') combo = 'alt+right';
      else if (ctrl && key === 'l') combo = 'ctrl+l';
      // 收起 / 展开侧栏：WebUI 覆盖层里焦点在 guest 页面，
      // 渲染层的 DOM keydown 收不到，必须在这里转发。
      else if (ctrl && key === 'b') combo = 'ctrl+b';
      if (combo) {
        event.preventDefault();
        emitShortcut(combo);
      }
    });

    contents.on('did-finish-load', () => {
      const credential = runtime.credentials.get(activeInstance()?.id ?? '');
      if (credential) injectLocalStorageCredential(credential);
      info.url = contents.getURL();
      const hash = new URL(info.url).hash.replace(/^#\/?/, '/');
      if (hash && ALLOWED_ROUTES.has(hash)) info.route = hash;
      everLoaded = true;
      publish(info.state === 'authenticating' ? 'ready' : info.state);
      scheduleBlankCheck();
    });
    contents.on('did-fail-load', (_e, errorCode, errorDescription) => {
      logError(`WebUI 加载失败：${errorCode} ${errorDescription}`);
      publish('blank', `WebUI 加载失败：${errorDescription}`);
    });
    contents.on('did-navigate-in-page', () => {
      info.url = contents.getURL();
      emitWebUI(getWebUIInfo());
    });
    contents.on('did-navigate', () => {
      info.url = contents.getURL();
      emitWebUI(getWebUIInfo());
    });
    contents.on('render-process-gone', () => {
      logError('WebUI 渲染进程异常退出，请重试连接');
      publish('blank', 'WebUI 页面进程异常退出，请重试连接');
    });
  });

  mainWindow.on('resize', () => emitWebUI(getWebUIInfo()));
}

export function shutdownWebUI(): void {
  if (blankTimer) clearTimeout(blankTimer);
  blankTimer = null;
  webContentsRef = null;
  runtime.credentials.clear();
}
