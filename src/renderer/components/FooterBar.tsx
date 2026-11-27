import { useEffect, useState } from 'react';
import type { AppState, StatusSnapshot } from '../../shared/types';
import { statusLabel } from './status-util';

const STATE_TEXT: Record<AppState, string> = {
  idle: 'READY', discovering: 'DISCOVER', starting: 'STARTING',
  running: 'ONLINE', stopping: 'STOPPING', error: 'FAULT'
};

export function FooterBar({ status }: { status: StatusSnapshot | null }): JSX.Element {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const running = status?.instances.filter((v) => v.runtime.status === 'running').length ?? 0;
  const total = status?.instances.length ?? 0;
  const ports = Array.from(new Set((status?.instances ?? []).map((v) => v.webuiPort).filter((p): p is number => Boolean(p))));
  const cpu = status?.resources.cpu;
  const mem = status?.resources.memory;
  const active = status?.instances.find((v) => v.id === status.activeInstanceId);
  return (
    <footer className="footer" role="status">
      <span className="footer-cell"><b>{running}</b> RUNNING / <b>{total}</b> TOTAL</span>
      <span className="footer-cell mono">PORTS {ports.length ? ports.map((p) => `:${p}`).join(' ') : '—'}</span>
      <span className="footer-cell mono">{active ? statusLabel(active.runtime.status) : 'NO INSTANCE'}</span>
      <span className="footer-spacer" />
      {cpu !== null && cpu !== undefined && mem !== null && mem !== undefined
        ? <span className="footer-cell mono">CPU {cpu}% · MEM {mem}%</span> : null}
      <span className="footer-cell mono">{now.toLocaleTimeString('zh-CN', { hour12: false })}</span>
      <span className={`footer-cell footer-state state-${status?.appState ?? 'idle'}`}>● {STATE_TEXT[status?.appState ?? 'idle']}</span>
    </footer>
  );
}
