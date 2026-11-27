import { Notification } from 'electron';
import { getBundle } from './config';

/** 系统通知封装：关闭时静默，异常不影响主流程。 */
export function notify(title: string, body: string): void {
  try {
    if (!getBundle().settings.notificationsEnabled || !Notification.isSupported()) return;
    new Notification({ title, body }).show();
  } catch {
    // 通知失败不影响启停主流程。
  }
}
