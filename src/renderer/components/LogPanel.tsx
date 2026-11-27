import { useEffect, useMemo, useRef, useState } from 'react';
import type { LogEntry, LogLevel } from '../../shared/types';

type Filter = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';
const ORDER: Record<LogLevel, number> = { DEBUG: 0, INFO: 1, OK: 1, WARN: 2, ERROR: 3 };

interface LogPanelProps {
  logs: LogEntry[];
  onClear: () => void;
  onCopy: () => void;
  onOpenWebUI: () => void;
}

function HexOutline(): JSX.Element {
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <path d="M18 2 32 10v16L18 34 4 26V10Z" stroke="currentColor" strokeWidth="1.4" />
      <path d="M18 10v16M10 18h16" stroke="currentColor" strokeWidth="1" opacity=".5" />
    </svg>
  );
}

export function LogPanel({ logs, onClear, onCopy, onOpenWebUI }: LogPanelProps): JSX.Element {
  const [filter, setFilter] = useState<Filter>('INFO');
  const [atBottom, setAtBottom] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(() => {
    const min = filter === 'DEBUG' ? 0 : filter === 'INFO' ? 1 : filter === 'WARN' ? 2 : 3;
    return logs.filter((l) => ORDER[l.level] >= min);
  }, [logs, filter]);

  useEffect(() => {
    const box = boxRef.current;
    if (box && atBottom) box.scrollTop = box.scrollHeight;
  }, [visible.length, atBottom]);

  const onScroll = (): void => {
    const box = boxRef.current;
    if (!box) return;
    setAtBottom(box.scrollHeight - box.scrollTop - box.clientHeight < 24);
  };

  return (
    <section className="log-section" aria-label="运行日志">
      <div className="log-header">
        <span className="section-label">LOG <span className="log-utc">UTC+8</span></span>
        <div className="log-tools">
          <select className="log-select" aria-label="日志等级筛选" value={filter}
            onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="INFO">INFO▾</option>
            <option value="WARN">WARN▾</option>
            <option value="ERROR">ERROR▾</option>
            <option value="DEBUG">DEBUG▾</option>
          </select>
          <button className="link-btn" title="在 WebUI 打开完整日志" onClick={onOpenWebUI}>WebUI</button>
          <button className="icon-btn" aria-label="清空日志" title="清空日志" onClick={onClear}>⌫</button>
          <button className="icon-btn" aria-label="复制日志" title="复制日志" onClick={onCopy}>⧉</button>
        </div>
      </div>
      <div className="log-box" ref={boxRef} onScroll={onScroll} tabIndex={0} role="log" aria-label="运行日志内容">
        {visible.length === 0 ? (
          <div className="log-empty">
            <HexOutline />
            <span>暂无日志</span>
            <small>启动实例后显示运行日志</small>
          </div>
        ) : (
          visible.map((l) => (
            <div className={`log-row lvl-${l.level}`} key={l.id}>
              <span className="log-time">{l.time}</span>
              <span className={`log-level ${l.level}`}>[{l.level}]</span>
              <span className="log-text">{l.text}</span>
            </div>
          ))
        )}
      </div>
      {!atBottom ? (
        <button className="back-to-bottom" title="回到底部" aria-label="回到底部" onClick={() => {
          const box = boxRef.current;
          if (box) box.scrollTop = box.scrollHeight;
          setAtBottom(true);
        }}>↓</button>
      ) : null}
    </section>
  );
}
