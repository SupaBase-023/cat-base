import type { InstanceSignals, SignalInfo, SignalState } from '../../shared/types';

const VALUE_CLASS: Record<SignalState, string> = {
  ok: 'v-ok',
  transitional: 'v-warn',
  idle: 'v-idle',
  unconfigured: 'v-idle',
  discovering: 'v-info',
  error: 'v-error'
};

function Tile({ sig, code }: { sig: SignalInfo; code: string }): JSX.Element {
  return (
    <div className={`signal-tile sig-${sig.state}`} role="status" aria-label={`${sig.label}，${sig.value}`}>
      <div className="signal-tick" aria-hidden="true" />
      <div className="signal-top">
        <span className={`sig-shape ${sig.state}`} aria-hidden="true" />
        <span className="signal-code">{code}</span>
        <span className="signal-label">{sig.label}</span>
      </div>

      <div className={`signal-value ${VALUE_CLASS[sig.state]}`}>{sig.value}</div>
      {sig.detail ? <div className="signal-detail">{sig.detail}</div> : null}
    </div>
  );
}

export function StatusCluster({ signals }: { signals: InstanceSignals | null }): JSX.Element {
  const empty = (label: string): SignalInfo => ({ state: 'unconfigured', label, value: '检测中…' });
  return (
    <section className="status-cluster" aria-label="实例状态簇">
      <Tile sig={signals?.process ?? empty('进程')} code="PRC" />
      <Tile sig={signals?.webui ?? empty('WebUI')} code="WEB" />
      <Tile sig={signals?.endpoints ?? empty('接入点')} code="EP" />
      <Tile sig={signals?.account ?? empty('选号')} code="UIN" />
    </section>
  );
}
