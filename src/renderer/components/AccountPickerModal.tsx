import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { maskUin } from './status-util';

interface AccountPickerModalProps {
  instanceName: string;
  currentUin?: string;
  onClose: () => void;
  onLoad: () => Promise<string[]>;
  onApply: (uin: string) => Promise<void>;
  onOpenWebLogin: () => void;
}

export function AccountPickerModal({
  instanceName, currentUin, onClose, onLoad, onApply, onOpenWebLogin
}: AccountPickerModalProps): JSX.Element {
  const [uins, setUins] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void onLoad().then((list) => { if (alive) setUins(list); })
      .catch((e) => { if (alive) setError((e as Error).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [onLoad]);

  const pick = async (uin: string): Promise<void> => {
    setBusy(true);
    setError('');
    try { await onApply(uin); onClose(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Modal title={`选择运行账号 · ${instanceName}`} onClose={onClose} narrow
      initialFocus="#uin-manual"
      footer={<>
        <button className="btn btn-secondary" onClick={onOpenWebLogin}>前往 Web 登录</button>
        <button className="btn btn-secondary" onClick={onClose}>跳过</button>
        <button className="btn btn-primary" disabled={busy || !/^\d+$/.test(manual.trim())}
          onClick={() => void pick(manual.trim())}>确认</button>
      </>}>
      <p className="field-hint" style={{ marginTop: 0 }}>
        账号由 WebUI 快速登录列表提供，外壳不预填、不预设任何号码；选择结果仅作为实例的可选字段保存。
      </p>
      <div className="account-list">
        {loading ? [0, 1, 2].map((i) => <div className="account-skeleton" key={i} />) : null}
        {!loading && uins.length === 0 ? (
          <div className="account-empty">未获取到快速登录账号，请在 WebUI 完成登录后重试</div>
        ) : null}
        {uins.map((uin) => (
          <div className="account-row" key={uin}>
            <span className="hex-avatar" aria-hidden="true">⬡</span>
            <span className="mono">{maskUin(uin)}</span>
            {currentUin === uin ? <span className="hud-badge accent">当前</span> : null}
            <button className="btn btn-secondary" disabled={busy} onClick={() => void pick(uin)}>快速登录</button>
          </div>
        ))}
      </div>
      <div className="field" style={{ marginTop: 12 }}>
        <label className="field-label" htmlFor="uin-manual">手动输入 UIN（可选）</label>
        <input id="uin-manual" className="field-input" inputMode="numeric" value={manual}
          placeholder="请输入 UIN（可选）" onChange={(e) => setManual(e.target.value.replace(/\D/g, ''))} />
      </div>
      {error ? <div className="field-error" role="alert">{error}</div> : null}
    </Modal>
  );
}
