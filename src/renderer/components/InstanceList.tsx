import type { DiscoveryCandidate, DiscoveryState, InstanceView, SignalState } from '../../shared/types';
import { statusLabel } from './status-util';

interface InstanceListProps {
  views: InstanceView[];
  activeId: string | null;
  discoveryState: DiscoveryState;
  discoveryProgress: number;
  discoveryTotal: number;
  candidates: DiscoveryCandidate[];
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDiscover: () => void;
  onCancelDiscover: () => void;
  onAddCandidate: (candidateKey: string) => void;
}

function lightClass(state: SignalState): string {
  return `hud-light ${state === 'ok' ? 'l-ok' : state === 'error' ? 'l-error'
    : state === 'transitional' || state === 'discovering' ? 'l-busy' : 'l-idle'}`;
}

export function InstanceList({
  views, activeId, discoveryState, discoveryProgress, discoveryTotal, candidates,
  onSelect, onAdd, onDiscover, onCancelDiscover, onAddCandidate
}: InstanceListProps): JSX.Element {
  const scanning = discoveryState === 'scanning';
  const unconfigured = candidates.filter((c) => !c.matchedInstanceId);
  return (
    <aside className="instance-rail" aria-label="实例列表">
      <div className="rail-head">
        <span className="section-label">实例 <span className="rail-count">{views.length}</span></span>
        <button className="icon-btn" aria-label="新增实例" title="新增实例" onClick={onAdd}>＋</button>
      </div>

      <div className="rail-list" role="list">
        {views.length === 0 ? (
          <div className="rail-empty">
            <span>未添加实例</span>
            <small>可自动发现或手动指定</small>
          </div>
        ) : null}
        {views.map((v, idx) => {
          const selected = v.id === activeId;
          const state = v.runtime.status;
          return (
            <div
              key={v.id}
              role="listitem"
              tabIndex={0}
              className={`hud-panel inst-card${selected ? ' selected' : ''}`}
              aria-current={selected ? 'true' : undefined}
              onClick={() => onSelect(v.id)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(v.id); } }}
            >
              <div className="hud-panel__body inst-card__body">
                <div className="inst-line">
                  <span className={lightClass(v.signals.process.state)} aria-hidden="true" />
                  <span className="inst-name">{String(idx + 1).padStart(2, '0')} · {v.name}</span>
                </div>
                <div className="inst-meta">
                  <span className="mono">{v.launchType}</span>
                  <span className="mono">{v.webuiPort ? `:${v.webuiPort}` : 'AUTO'}</span>
                </div>
                <div className={`inst-status ${state === 'error' ? 'v-error' : state === 'running' ? 'v-ok' : 'v-idle'}`}>
                  {v.conflict ? '⚠ 端口冲突' : statusLabel(state)}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {scanning ? (
        <div className="discovery-bar" role="status">
          <span className="hud-light l-busy" aria-hidden="true" />
          <span>发现中 {discoveryProgress}/{discoveryTotal}</span>
          <span className="tick-bar"><span style={{ width: `${(discoveryProgress / discoveryTotal) * 100}%` }} /></span>
          <button className="link-btn" onClick={onCancelDiscover}>停止</button>
        </div>
      ) : null}

      {discoveryState === 'needsManual' ? (
        <div className="discovery-hint">未发现运行时，可<span className="link-btn" onClick={onAdd}>手动指定</span></div>
      ) : null}

      {discoveryState === 'conflict' && unconfigured.length > 0 ? (
        <div className="candidate-list">
          <div className="candidate-title">发现 {unconfigured.length} 个候选（冲突需确认）</div>
          {unconfigured.slice(0, 4).map((c) => (
            <div className="candidate-row" key={c.candidateKey}>
              <span className="mono" title={c.shellDir}>{c.name}</span>
              <button className="link-btn" onClick={() => onAddCandidate(c.candidateKey)}>添加</button>
            </div>
          ))}
        </div>
      ) : null}

      <button className="btn btn-secondary rail-discover" onClick={onDiscover} disabled={scanning}>
        {scanning ? '扫描中…' : '+ 自动发现'}
      </button>
    </aside>
  );
}
