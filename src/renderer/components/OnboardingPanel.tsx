/**
 * 设置页的「首次启动引导与协议」面板（R3 · G-4）。
 *
 * ## 为什么要在设置里能看到
 * - 协议**同意状态**必须可查：同意的是哪一版、什么时候同意的。
 *   协议版本更新后会要求重新同意 —— 用户得知道为什么又要点一次。
 * - 引导要能**重新打开**：很多用户第一次没看懂引导，
 *   几天后想再看一遍时，不该只能靠「删配置重来」。
 */
import { useEffect, useState } from 'react';
import type { OnboardingSnapshot } from '../../shared/types';
import { AgreementsModal } from './AgreementsModal';

interface Props {
  onToast: (msg: string, kind?: 'ok' | 'info' | 'err') => void;
  /** 打开引导（复用 App 的引导模态） */
  onOpenOnboarding: () => void;
}

function Group({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }): JSX.Element {
  return (
    <section className="setting-group">
      <div className="setting-group-title">{title}</div>
      {desc ? <p className="setting-group-desc">{desc}</p> : null}
      <div className="card pad">{children}</div>
    </section>
  );
}

function Row({ name, hint, children }: { name: string; hint?: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-name">{name}</div>
        {hint ? <div className="setting-hint">{hint}</div> : null}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

function fmtTs(ts?: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function OnboardingPanel({ onToast, onOpenOnboarding }: Props): JSX.Element {
  const [snap, setSnap] = useState<OnboardingSnapshot | null>(null);
  const [agreementOpen, setAgreementOpen] = useState(false);

  const refresh = async (): Promise<void> => {
    try {
      setSnap(await window.shellApi.onboardingState());
    } catch (err) {
      onToast(`读取引导状态失败：${(err as Error).message}`, 'err');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  if (!snap) return <div className="tiny">正在读取引导状态…</div>;

  const agreed = Boolean(snap.agreement.acceptedAt);

  return (
    <>
      <Group title="首次启动引导与协议" desc="协议同意状态与使用引导。">
        <Row name="协议同意状态" hint={`协议版本 ${snap.agreement.version}`}>
          {agreed ? (
            <span className="chip chip-ok">已同意 · {fmtTs(snap.agreement.acceptedAt)}</span>
          ) : (
            <span className="chip chip-warn">未同意</span>
          )}
        </Row>
        <Row name="查看协议" hint="协议内容更新后会要求重新同意。">
          <button className="btn" onClick={() => setAgreementOpen(true)}>查看</button>
        </Row>
        <Row name="引导进度" hint="步骤会随实际状态自动打勾，也可以手动标记。">
          <span className="tiny">
            {snap.completed} / {snap.total} 步已完成
            {snap.skipped ? ' · 已跳过引导' : ''}
          </span>
        </Row>
        <Row name="重新打开引导" hint="从头再看一遍使用步骤。">
          <button
            className="btn"
            onClick={() => {
              void window.shellApi.onboardingReopen().then(setSnap);
              onOpenOnboarding();
            }}
          >
            重新打开
          </button>
        </Row>
      </Group>

      <Group title="引导步骤" desc="当前状态。">
        {snap.steps.map((s) => (
          <div key={s.id} style={{ padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,.05)' }}>
            <span className={`chip ${s.done ? 'chip-ok' : 'chip-warn'}`}>
              {s.done ? '已完成' : '待办'}
            </span>{' '}
            <span style={{ fontSize: 12.5 }}>{s.title}</span>
            {s.required ? '' : <span className="tiny">（可选）</span>}
          </div>
        ))}
      </Group>

      {agreementOpen ? (
        <AgreementsModal
          documents={snap.documents}
          version={snap.agreement.version}
          closable
          onClose={() => setAgreementOpen(false)}
          onAccept={() => {
            void window.shellApi.onboardingAccept().then((next) => {
              setSnap(next);
              setAgreementOpen(false);
              onToast('已重新确认协议', 'ok');
            });
          }}
        />
      ) : null}
    </>
  );
}
