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

  useEffect(() => {
    const api = window.shellApi;
    let mounted = true;
    void api.setActiveView('webui');
    void api.webuiEnter().then((i) => { if (mounted) setInfo(i); });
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
