import type {
  DiscoveryProgressPayload, ShortcutPayload, ToastPayload, WebUIInfo
} from '../shared/types';

type ToastListener = (t: ToastPayload) => void;
type WebUIListener = (i: WebUIInfo) => void;
type ShortcutListener = (s: ShortcutPayload) => void;
type VoidListener = () => void;
type DiscoveryListener = (p: DiscoveryProgressPayload) => void;

const toastListeners = new Set<ToastListener>();
const webuiListeners = new Set<WebUIListener>();
const shortcutListeners = new Set<ShortcutListener>();
const totpListeners = new Set<VoidListener>();
const exitCheckListeners = new Set<VoidListener>();
const discoveryListeners = new Set<DiscoveryListener>();

export function emitToast(text: string, kind: ToastPayload['kind'] = 'info', duration?: number): void {
  const payload: ToastPayload = { text, kind, duration };
  toastListeners.forEach((cb) => cb(payload));
}

export function onToast(cb: ToastListener): () => void {
  toastListeners.add(cb);
  return () => toastListeners.delete(cb);
}

export function emitWebUI(info: WebUIInfo): void {
  webuiListeners.forEach((cb) => cb(info));
}

export function onWebUI(cb: WebUIListener): () => void {
  webuiListeners.add(cb);
  return () => webuiListeners.delete(cb);
}

export function emitShortcut(combo: string): void {
  const payload: ShortcutPayload = { combo };
  shortcutListeners.forEach((cb) => cb(payload));
}

export function onShortcut(cb: ShortcutListener): () => void {
  shortcutListeners.add(cb);
  return () => shortcutListeners.delete(cb);
}

export function emitTotpRequired(): void {
  totpListeners.forEach((cb) => cb());
}

export function onTotpRequired(cb: VoidListener): () => void {
  totpListeners.add(cb);
  return () => totpListeners.delete(cb);
}

/** 主进程请求渲染进程做退出前确认。 */
export function emitExitCheck(): void {
  exitCheckListeners.forEach((cb) => cb());
}

export function onExitCheck(cb: VoidListener): () => void {
  exitCheckListeners.add(cb);
  return () => exitCheckListeners.delete(cb);
}

export function emitDiscovery(progress: DiscoveryProgressPayload): void {
  discoveryListeners.forEach((cb) => cb(progress));
}

export function onDiscovery(cb: DiscoveryListener): () => void {
  discoveryListeners.add(cb);
  return () => discoveryListeners.delete(cb);
}
