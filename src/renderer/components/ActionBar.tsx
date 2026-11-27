import type { ActionName, InstanceView } from '../../shared/types';

interface ActionProps {
  label: string;
  disabled: boolean;
  reason: string;
  busy?: boolean;
  variant?: 'primary' | 'danger' | 'secondary';
  onClick: () => void;
}

function ActionButton({ label, disabled, reason, busy, variant = 'secondary', onClick }: ActionProps): JSX.Element {
  return (
    <button
      className={`btn btn-${variant}`}
      aria-disabled={disabled}
      aria-busy={busy || undefined}
      title={disabled ? reason : label}
      onClick={disabled ? undefined : onClick}
    >
      {busy ? <span className="spinner" aria-hidden="true" /> : null}
      {busy ? `${label.slice(0, 2)}中…` : label}
    </button>
  );
}

interface ActionBarProps {
  view: InstanceView | null;
  autoStart: boolean;
  onAction: (name: ActionName) => void;
  onSelectAccount: () => void;
  onOpenWebUI: () => void;
  onOpenFolder: () => void;
  onSettings: () => void;
  onAutoStart: (enabled: boolean) => void;
  onCopyToken: () => void;
}

export function ActionBar({
  view, autoStart, onAction, onSelectAccount, onOpenWebUI, onOpenFolder,
  onSettings, onAutoStart, onCopyToken
}: ActionBarProps): JSX.Element {
  const rt = view?.runtime;
  const busy = Boolean(rt && rt.pending !== 'none');
  const canStart = Boolean(view && !busy && ['idle', 'unconfigured', 'discovered', 'error'].includes(rt!.status));
  const canStop = Boolean(view && !busy && ['running', 'needsSelection', 'portPending'].includes(rt!.status));
  const canWebUI = Boolean(view && view.signals.webui.state === 'ok' && view.staticAssetsOk);
  const canSelect = Boolean(view && canWebUI);

  return (
    <section className="action-section" aria-label="实例操作区">
      <div className="action-row">
        <ActionButton label="启动" variant="primary" disabled={!canStart} busy={rt?.pending === 'starting'}
          reason={view?.launchType === 'external' ? '外部实例请在其自身环境启动' : '当前状态不可启动'}
          onClick={() => onAction('start')} />
        <ActionButton label="停止" variant="danger" disabled={!canStop} busy={rt?.pending === 'stopping'}
          reason="实例未运行或正在启停中" onClick={() => onAction('stop')} />
        <ActionButton label="重启" disabled={!canStop} reason="实例未运行或正在启停中"
          onClick={() => onAction('restart')} />
        <ActionButton label="选号" disabled={!canSelect} reason="WebUI 就绪后可选号"
          onClick={onSelectAccount} />
        <span className="action-spacer" />
        <ActionButton label="打开 WebUI" disabled={!canWebUI} reason="WebUI 就绪后可用" onClick={onOpenWebUI} />
      </div>
      <div className="action-row">
        <ActionButton label="探测端口" disabled={!view} reason="请先选择实例" onClick={() => onAction('reconnect')} />
        <ActionButton label="打开目录" disabled={!view} reason="请先选择实例" onClick={onOpenFolder} />
        <ActionButton label="编辑实例" disabled={!view} reason="请先选择实例" onClick={onSettings} />
        <label className="checkbox">
          <input type="checkbox" checked={autoStart} onChange={(e) => onAutoStart(e.target.checked)} />
          开机自启动底座
        </label>
        <span className="action-spacer" />
        <ActionButton label="复制 Token" disabled={!view} reason="请先选择实例" onClick={onCopyToken} />
      </div>
    </section>
  );
}
