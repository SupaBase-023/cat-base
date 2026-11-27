import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import { getBundle } from './config';
import { logError, logInfo, logWarn } from './log-tail';
import { emitToast } from './events';

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const NAME = 'NapCatBase';

function run(args: string[]): string {
  return execFileSync('reg.exe', args, { encoding: 'utf8', timeout: 3000, windowsHide: true });
}

function currentValue(): string | null {
  try {
    const out = run(['query', KEY, '/v', NAME]);
    const m = out.match(new RegExp(`${NAME}\\s+REG_SZ\\s+(.+)`, 'i'));
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function expected(): string {
  return `"${app.getPath('exe')}"`;
}

export interface AutoStartResult {
  ok: boolean;
  reason?: string;
}

export function applyAutoStart(enabled: boolean): AutoStartResult {
  if (process.platform !== 'win32') return { ok: false, reason: '仅 Windows 支持开机自启' };
  try {
    if (enabled) run(['add', KEY, '/v', NAME, '/t', 'REG_SZ', '/d', expected(), '/f']);
    else run(['delete', KEY, '/v', NAME, '/f']);
    logInfo(enabled ? '已设置开机自启' : '已取消开机自启');
    return { ok: true };
  } catch (e) {
    const reason = `自启设置失败：${(e as Error).message}`;
    logError(reason);
    emitToast(reason, 'error', 5000);
    return { ok: false, reason };
  }
}

export function reconcileAutoStart(): void {
  if (process.platform !== 'win32') return;
  try {
    const value = currentValue();
    const want = getBundle().settings.autoStart;
    if (want && value !== expected()) {
      logWarn('开机自启路径与当前程序不符，正在自动更正');
      applyAutoStart(true);
    } else if (!want && value !== null) {
      logWarn('检测到残留的开机自启项，正在清理');
      applyAutoStart(false);
    }
  } catch (e) {
    logError(`开机自启对账失败：${(e as Error).message}`);
  }
}
