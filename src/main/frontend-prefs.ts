/**
 * 前端偏好（localStorage）的读写（P2-15）。
 *
 * 【为什么单独一个文件】
 *   读写 localStorage 必须通过渲染层的 `webContents.executeJavaScript`，
 *   这依赖 electron。而 `config-transfer.ts` 刻意保持零 electron 依赖（便于审计与单测），
 *   所以这里把 electron 相关的部分隔离出来，用回调注入回去。
 *
 * 【读的是哪个 localStorage】
 *   底座主窗口用 `loadFile` 加载自己的渲染层（file:// 协议）；
 *   内嵌的 WebUI 是独立的 `<webview>`，**另一个 origin**。
 *   所以底座窗口的 localStorage 里只有底座自己的偏好，不会有 WebUI 的登录凭据。
 *   即便如此，导出时仍然走白名单（`nb.` 前缀）—— 纵深防御。
 *
 * 【安全】
 *   写回时只写白名单里的键，且**不写任何凭据类键名**。
 */
import { getMainWindow } from './window-manager';
import { FRONTEND_PREFS_PREFIX, isCredentialStorageKey } from './config-bundle';
import { logWarn } from './log-tail';

/** 读出底座窗口的全部 localStorage（调用方负责过滤）。 */
export async function readAllLocalStorage(): Promise<Record<string, string>> {
  const win = getMainWindow();
  if (!win || win.isDestroyed()) return {};
  const wc = win.webContents;
  if (wc.isDestroyed()) return {};
  try {
    const raw = await wc.executeJavaScript(
      '(function(){try{var o={};for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k)o[k]=localStorage.getItem(k);}return JSON.stringify(o);}catch(e){return "{}";}})()'
    );
    const parsed = JSON.parse(String(raw ?? '{}')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch (err) {
    logWarn(`读前端偏好失败：${(err as Error).message}`);
    return {};
  }
}

/**
 * 写回前端偏好（只写白名单里的键）。
 *
 * 逐条写而不是整体覆盖 —— 只改我们认识的那几个键，不动其它（万一是别的模块写的）。
 */
export async function writeFrontendPrefs(storage: Record<string, string>): Promise<void> {
  const win = getMainWindow();
  if (!win || win.isDestroyed()) throw new Error('没有可用窗口');
  const wc = win.webContents;
  if (wc.isDestroyed()) throw new Error('窗口已关闭');
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(storage ?? {})) {
    if (!k.startsWith(FRONTEND_PREFS_PREFIX)) continue;
    if (isCredentialStorageKey(k)) continue;
    if (typeof v !== 'string') continue;
    safe[k] = v;
  }
  const payload = JSON.stringify(safe);
  await wc.executeJavaScript(
    `(function(){try{var s=${payload};for(var k in s){try{localStorage.setItem(k,s[k]);}catch(e){}}}catch(e){}})()`
  );
}
