import { useEffect, useState } from 'react';
import type { StatusSnapshot, WebUIInfo } from '../../shared/types';
import { Chip, Icon } from '../ui';

interface Props {
  status: StatusSnapshot | null;
  onClose: () => void;
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

export function WebUIPage({ status, onClose, onToast }: Props): JSX.Element {
  const [info, setInfo] = useState<WebUIInfo | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * R3 · B1：14 页快捷入口。
   *
   * features §4.3 定义的工具条六项控件里，「14 页快捷入口」是我们一直缺的第六项 ——
   * features:216 明写「14 页快捷入口已覆盖导航」。
   *
   * 放在工具条内（而不是在侧栏增设一组内核页入口）：侧栏承载的是 B 类原生能力
   * （多实例 / 发现 / 选号 / 掉线监控…），对方侧栏里没有对应物；
   * 14 个内核页则通过这里直达，把「想看内核页 → 到达内核页」的点击从 2 次降到 1 次。
   *
   * 路由名单由主进程提供（与 ALLOWED_ROUTES 同源），避免两份名单不同步。
   */
  const [shortcuts, setShortcuts] = useState<Array<{ route: string; label: string }>>([]);

  useEffect(() => {
    const api = window.shellApi;
    let mounted = true;
    void api.setActiveView('webui');
    void api.webuiEnter().then((i) => { if (mounted) setInfo(i); });
    void api.webuiShortcuts().then((list) => { if (mounted) setShortcuts(list); }).catch(() => undefined);
    const off = api.onWebUI((next) => { if (mounted) setInfo(next); });
    return () => {
      mounted = false;
      off();
      void api.webuiLeave();
      void api.setActiveView('console');
    };
  }, []);

  const ready = info?.state === 'ready';
  const active = status?.instances.find((i) => i.id === status.activeInstanceId);

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };

  return (
    <div className="webui-page">
      <div className="webui-toolbar">
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="返回控制台" title="返回控制台" onClick={onClose}>
          <Icon name="left" size={16} />
        </button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="后退" disabled={!info?.canGoBack}
          onClick={() => void window.shellApi.webuiGoBack()}><Icon name="left" size={14} /></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="前进" disabled={!info?.canGoForward}
          onClick={() => void window.shellApi.webuiGoForward()}><Icon name="right" size={14} /></button>
        <button className="btn btn-ghost btn-icon btn-sm" aria-label="刷新" title="软刷新（保护终端会话）"
          onClick={() => void window.shellApi.webuiSoftReload()}><Icon name="refresh" size={14} /></button>
        <div className="url" title="点击复制地址" onClick={() => {
          if (!info?.url) return;
          void window.shellApi.copyText(info.url).then(() => onToast('地址已复制', 'ok'));
        }}>{info?.url ?? '未连接'}</div>
        {/* R3 · B1：14 页快捷入口 —— features §4.3 工具条第六项控件 */}
        {shortcuts.length > 0 ? (
          <select
            className="webui-route-select"
            aria-label="WebUI 页面快捷入口"
            title="14 页快捷入口"
            value={shortcuts.some((s) => s.route === info?.route) ? info?.route ?? '' : ''}
            disabled={!ready}
            onChange={(e) => {
              const route = e.target.value;
              if (!route) return;
              void window.shellApi.webuiNavigate(route);
            }}
          >
            <option value="">页面…</option>
            {shortcuts.map((s) => (
              <option key={s.route} value={s.route}>{s.label}</option>
            ))}
          </select>
        ) : null}
        <Chip kind={ready ? 'ok' : 'warn'}>{ready ? `${active?.name ?? '实例'} · 已连接` : '未就绪'}</Chip>
        <button className="btn btn-sm" onClick={() => void window.shellApi.openWebUIExternal('browser')}>外开</button>
      </div>

      <div className="webui-frame">
        <webview partition="napcat-base-webui" webpreferences="contextIsolation=yes,nodeIntegration=no,webSecurity=yes" aria-label="NapCat WebUI" />
        {ready ? null : (
          <div className="webui-overlay">
            <h2>{info?.state === 'authenticating' ? '正在完成 WebUI 鉴权…' : 'WebUI 尚未就绪'}</h2>
            <p>{info?.message || '请先启动机器人实例，并等待 WebUI 探活通过。'}</p>
            <div className="row" style={{ marginTop: 6 }}>
              <button className="btn" disabled={busy} onClick={() => void act(async () => { const i = await window.shellApi.webuiRetryAuth(); setInfo(i); })}>重试鉴权</button>
              <button className="btn" disabled={busy} onClick={() => void act(() => window.shellApi.webuiEnter())}>重新连接</button>
              <button className="btn btn-ghost" onClick={onClose}>返回控制台</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
