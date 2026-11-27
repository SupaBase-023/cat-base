import { useEffect, useRef, useState } from 'react';
import { Modal } from '../ui';

/**
 * WebUI 双因素认证弹层（D12）。
 *
 * 以前这个组件存在但没有任何地方 import —— 主进程检测到内核要求 2FA 后只发了个事件，
 * 界面上什么都没发生，用户只会看到「鉴权失败」。现在由 App 订阅 onTotpRequired 弹出来，
 * 提交走 webui:totp 通道（authenticate 带 totpCode 重试），失败原因原样展示，不吞异常。
 */
interface TotpDialogProps {
  onCancel: () => void;
  onSubmit: (code: string) => Promise<void>;
  onOpenWebLogin: () => void;
}

export function TotpDialog({ onCancel, onSubmit, onOpenWebLogin }: TotpDialogProps): JSX.Element {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const submit = async (): Promise<void> => {
    if (!/^\d{6}$/.test(code)) {
      setError('请输入 6 位数字验证码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSubmit(code);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="WebUI 双因素认证"
      onClose={onCancel}
      footer={<>
        <button className="btn" onClick={onOpenWebLogin}>前往 Web 登录</button>
        <button className="btn" onClick={onCancel}>取消</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
          {busy ? '验证中…' : '验证并继续'}
        </button>
      </>}
    >
      <p className="small faint" style={{ margin: '0 0 12px' }}>
        该 WebUI 已开启双因素认证。外壳不会绕过验证：请输入 Authenticator 里的 6 位验证码，
        或前往 Web 登录页手动完成验证后再回来。
      </p>
      <label className="field">
        <span className="field-label">验证码</span>
        <input
          ref={inputRef}
          className="input"
          inputMode="numeric"
          maxLength={6}
          value={code}
          placeholder="6 位数字"
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        {error ? <span className="field-hint" style={{ color: 'var(--danger, #d9534f)' }}>{error}</span> : null}
      </label>
    </Modal>
  );
}
