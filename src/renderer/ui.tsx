import { useEffect, useId, useMemo, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

/* ------------------------------- 图标 ------------------------------- */

export type IconName =
  | 'grid' | 'bot' | 'box' | 'server' | 'list' | 'gear'
  | 'plus' | 'refresh' | 'play' | 'stop' | 'left' | 'right'
  | 'close' | 'star' | 'cpu' | 'memory' | 'folder' | 'trash'
  | 'edit' | 'check' | 'alert' | 'cloud' | 'terminal' | 'link' | 'info' | 'debug'
  | 'chat' | 'send' | 'camera' | 'paperclip';

const PATHS: Record<IconName, string> = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  bot: 'M12 3v3M6 8h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM9 13h.01M15 13h.01M9.5 16.5h5',
  box: 'M12 3 3 7.5v9L12 21l9-4.5v-9L12 3zM3 7.5 12 12l9-4.5M12 12v9',
  server: 'M4 5h16v5H4zM4 14h16v5H4zM7 7.5h.01M7 16.5h.01',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  gear: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M21 12a9 9 0 1 1-3-6.7M21 4v5h-5',
  play: 'M8 5v14l11-7z',
  stop: 'M7 7h10v10H7z',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  star: 'M12 3l2.6 5.6 6.1.7-4.5 4.1 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.3l6.1-.7z',
  cpu: 'M9 3v2M15 3v2M9 19v2M15 19v2M3 9h2M3 15h2M19 9h2M19 15h2M6 6h12v12H6z',
  memory: 'M3 8h18v8H3zM7 16v3M12 16v3M17 16v3M7 8V5M12 8V5M17 8V5',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  trash: 'M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6',
  edit: 'M4 20h4L20 8l-4-4L4 16zM14 6l4 4',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.6h.01',
  check: 'M4 12l5 5L20 6',
  alert: 'M12 3 2 21h20L12 3zM12 9v6M12 18h.01',
  cloud: 'M6 18a4 4 0 0 1 .6-8 6 6 0 0 1 11.3 1.7A3.5 3.5 0 0 1 17.5 18z',
  terminal: 'M4 5h16v14H4zM8 9l3 3-3 3M13 15h4',
  link: 'M10 14a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1',
  debug: 'M8 4 4 9l4 5M16 4l4 5-4 5M13 3l-2 18',
  chat: 'M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3zM8 9h8M8 13h5',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
  camera: 'M4 8h3l2-2h6l2 2h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  paperclip: 'M20 11.5 12.3 19a4.6 4.6 0 0 1-6.5-6.5l8-8a3.1 3.1 0 0 1 4.4 4.4l-8 8a1.6 1.6 0 0 1-2.2-2.2l7.3-7.3'
};

export function Icon({ name, size = 18 }: { name: IconName; size?: number }): JSX.Element {
  const filled = name === 'play' || name === 'stop' || name === 'star';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={filled ? 0 : 1.7}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}

/* ------------------------------- 标题栏 ------------------------------- */

export function TitleBar({ onSettings, unread = 0, sidebarCollapsed = false, onToggleSidebar }: {
  onSettings: () => void;
  unread?: number;
  /** 侧栏是否已收起 —— 决定切换按钮的图标与提示。 */
  sidebarCollapsed?: boolean;
  /** 侧栏收起 / 展开（Ctrl+B 走同一条路径）。 */
  onToggleSidebar?: () => void;
}): JSX.Element {
  const api = window.shellApi;
  return (
    <header className="titlebar">
      {/*
        侧栏切换按钮：放在标题栏最左侧，**永远可见**。
        侧栏收起后，侧栏内部那个按钮虽然也保留，但顶栏这个是绝对不会被藏掉的入口。
      */}
      {onToggleSidebar ? (
        <button
          className="winbtn titlebar-sidebar-btn"
          title={`${sidebarCollapsed ? '展开侧栏' : '收起侧栏'}（Ctrl+B）`}
          aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
          aria-expanded={!sidebarCollapsed}
          onClick={onToggleSidebar}
        >
          <Icon name={sidebarCollapsed ? 'right' : 'left'} size={14} />
        </button>
      ) : null}
      <span className="titlebar-title">SNOWCATQQ DESKTOP</span>
      <span className="titlebar-sub">桌面控制底座 · 多实例 / 多运行端</span>
      {unread > 0 ? (
        <span className="titlebar-unread" title={`${unread} 条未读消息`}>
          {unread > 99 ? '99+' : unread}
        </span>
      ) : null}
      <div className="titlebar-spacer" />
      <button className="winbtn" title="设置" aria-label="设置" onClick={onSettings}>
        <Icon name="gear" size={13} />
      </button>
      <button className="winbtn" title="最小化" aria-label="最小化" onClick={() => void api.windowMinimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 5h6" stroke="currentColor" strokeWidth="1.4" /></svg>
      </button>
      <button className="winbtn" title="最大化 / 还原" aria-label="最大化" onClick={() => void api.windowMaximize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="2" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
      <button className="winbtn winbtn-close" title="关闭（到托盘）" aria-label="关闭" onClick={() => void api.windowClose()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke="currentColor" strokeWidth="1.3" /></svg>
      </button>
    </header>
  );
}

/* ------------------------------- 基础件 ------------------------------- */

export function Card({ children, className = '', pad = false, style }: {
  children: ReactNode; className?: string; pad?: boolean; style?: CSSProperties;
}): JSX.Element {
  return <div className={`card${pad ? ' pad' : ''}${className ? ` ${className}` : ''}`} style={style}>{children}</div>;
}

export function PageHead({ eyebrow, title, desc, actions }: {
  eyebrow: string; title: string; desc?: string; actions?: ReactNode;
}): JSX.Element {
  return (
    <div className="page-head">
      <div className="head-row">
        <div>
          <div className="eyebrow">{eyebrow}</div>
          <h1 className="page-title">{title}</h1>
          {desc ? <p className="page-desc">{desc}</p> : null}
        </div>
        {actions ? <div className="head-actions">{actions}</div> : null}
      </div>
    </div>
  );
}

export function Chip({ kind = 'plain', children }: {
  kind?: 'plain' | 'accent' | 'ok' | 'warn' | 'danger' | 'info'; children: ReactNode;
}): JSX.Element {
  return <span className={`chip${kind === 'plain' ? '' : ` chip-${kind}`}`}>{children}</span>;
}

export function Dot({ state }: { state: 'ok' | 'warn' | 'err' | 'busy' | 'idle' }): JSX.Element {
  return <span className={`dot ${state === 'idle' ? '' : state}`} />;
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }): JSX.Element {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
  );
}

export function Empty({ icon = 'box', text, hint }: { icon?: IconName; text: string; hint?: string }): JSX.Element {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} size={30} /></span>
      <div className="strong" style={{ color: 'var(--text-2)', fontWeight: 550 }}>{text}</div>
      {hint ? <div className="tiny">{hint}</div> : null}
    </div>
  );
}

/* ------------------------------- 图表 ------------------------------- */

export function AreaChart({ values, color, height = 128, max = 100 }: {
  values: number[]; color: string; height?: number; max?: number;
}): JSX.Element {
  const gid = useId().replace(/:/g, '');
  const w = 320;
  const h = height;
  const pts = values.length >= 2 ? values : [0, 0];
  const step = w / (pts.length - 1);
  const coords = pts.map((v, i) => {
    const clamped = Math.max(0, Math.min(max, v));
    return [i * step, h - (clamped / max) * (h - 10) - 4] as const;
  });
  const line = coords.map(([x, y], i) => (i === 0 ? `M${x},${y}` : `L${x},${y}`)).join(' ');
  const area = `${line} L${w},${h} L0,${h} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" role="img" aria-label="资源趋势">
      <defs>
        <linearGradient id={`g${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((r) => (
        <line key={r} x1="0" x2={w} y1={h * r} y2={h * r} stroke="var(--line)" strokeDasharray="3 5" strokeWidth="1" />
      ))}
      <path d={area} fill={`url(#g${gid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/* ------------------------------- 吉祥物 ------------------------------- */

export function Mascot(): JSX.Element {
  return (
    <svg className="mascot" viewBox="0 0 220 220" role="img" aria-label="SnowCatQQ Desktop 吉祥物 · 粉毛机甲猫娘">
      <defs>
        <linearGradient id="hair" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffe3ef" />
          <stop offset="52%" stopColor="#ffb9d6" />
          <stop offset="100%" stopColor="#f283b1" />
        </linearGradient>
        <linearGradient id="hairBack" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f9b0ce" />
          <stop offset="100%" stopColor="#e4699c" />
        </linearGradient>
        <linearGradient id="coat" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#f7dce8" />
        </linearGradient>
        <linearGradient id="armorEdge" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ecA6c4" />
          <stop offset="100%" stopColor="#c85e90" />
        </linearGradient>
        <radialGradient id="core" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="38%" stopColor="#a6f2ea" />
          <stop offset="100%" stopColor="#5bc9d6" />
        </radialGradient>
        <linearGradient id="skin" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fffafc" />
          <stop offset="100%" stopColor="#ffe7ef" />
        </linearGradient>
      </defs>

      {/* 后发 */}
      <path d="M62 92C58 150 66 186 84 198H136C154 186 162 150 158 92Z" fill="url(#hairBack)" />

      {/* 机甲猫耳 */}
      <g className="mascot-ear">
        <path d="M74 52 60 12Q59 8 64 11L100 40Z" fill="url(#armorEdge)" />
        <path d="M78 46 68 22 94 42Z" fill="url(#hair)" />
        <path d="M72 30 84 40" stroke="#fff" strokeWidth="1.5" opacity=".65" fill="none" />
      </g>
      <g className="mascot-ear">
        <path d="M146 52 160 12Q161 8 156 11L120 40Z" fill="url(#armorEdge)" />
        <path d="M142 46 152 22 126 42Z" fill="url(#hair)" />
        <path d="M148 30 136 40" stroke="#fff" strokeWidth="1.5" opacity=".65" fill="none" />
      </g>

      {/* 身体与肩甲 */}
      <path d="M52 168Q46 132 78 120H142Q174 132 168 168L160 198H60Z" fill="url(#coat)" stroke="#e7bacf" strokeWidth="1.2" />
      <path d="M52 166Q44 134 76 122L74 150Q58 154 58 176Z" fill="url(#armorEdge)" opacity=".9" />
      <path d="M168 166Q176 134 144 122L146 150Q162 154 162 176Z" fill="url(#armorEdge)" opacity=".9" />
      {/* 胸口装甲 + 反应堆 */}
      <path d="M84 132 110 148 136 132 132 180 110 194 88 180Z" fill="#fff" stroke="#e3b2c8" strokeWidth="1" />
      <circle className="mascot-core" cx="110" cy="158" r="15" fill="url(#core)" />
      <circle cx="110" cy="158" r="15" fill="none" stroke="#fff" strokeWidth="2" opacity=".9" />
      <path d="M110 143V150M110 166V173M95 158H102M118 158H125" stroke="#fff" strokeWidth="1.6" opacity=".8" fill="none" />

      {/* 颈 */}
      <rect x="100" y="106" width="20" height="22" rx="6" fill="url(#skin)" />

      {/* 脸 */}
      <ellipse cx="110" cy="82" rx="41" ry="38" fill="url(#skin)" />
      <path d="M70 78 64 84 70 98 78 96Z" fill="url(#coat)" stroke="#e3b2c8" strokeWidth=".8" />
      <path d="M150 78 156 84 150 98 142 96Z" fill="url(#coat)" stroke="#e3b2c8" strokeWidth=".8" />

      {/* 刘海 + 机甲发饰 */}
      <path d="M66 74C66 42 86 28 110 28C134 28 154 42 154 74C146 60 136 54 126 54C118 54 114 62 110 64C106 62 102 54 94 54C84 54 74 60 66 74Z" fill="url(#hair)" />
      <path d="M138 40 156 34 158 46 144 52Z" fill="url(#armorEdge)" />
      <circle className="mascot-core" cx="148" cy="43" r="3" fill="url(#core)" />
      <path d="M103 44 110 52 117 44" stroke="#fff" strokeWidth="2" fill="none" opacity=".8" />

      {/* 眉 */}
      <path d="M83 74Q91 70 99 74M121 74Q129 70 137 74" stroke="#d9679b" strokeWidth="1.8" fill="none" strokeLinecap="round" />
      {/* 眼 */}
      <ellipse cx="91" cy="88" rx="10" ry="12" fill="#fff" />
      <ellipse cx="129" cy="88" rx="10" ry="12" fill="#fff" />
      <ellipse cx="92" cy="89" rx="7" ry="9" fill="#b23c72" />
      <ellipse cx="128" cy="89" rx="7" ry="9" fill="#b23c72" />
      <ellipse cx="92" cy="91" rx="4" ry="5" fill="#e86098" />
      <ellipse cx="128" cy="91" rx="4" ry="5" fill="#e86098" />
      <circle cx="89" cy="85" r="2.6" fill="#fff" />
      <circle cx="125" cy="85" r="2.6" fill="#fff" />
      <circle cx="95" cy="93" r="1.2" fill="#fff" opacity=".8" />
      <circle cx="131" cy="93" r="1.2" fill="#fff" opacity=".8" />
      <path d="M81 84Q91 76 101 84M119 84Q129 76 139 84" stroke="#7a2b50" strokeWidth="2" fill="none" strokeLinecap="round" />
      {/* HUD 扫描线 */}
      <path d="M78 82V94M142 82V94" stroke="#f39cbe" strokeWidth="1.4" opacity=".7" />
      {/* 腮红 + 嘴 */}
      <ellipse cx="78" cy="100" rx="6" ry="3.2" fill="#ff9ec1" opacity=".7" />
      <ellipse cx="142" cy="100" rx="6" ry="3.2" fill="#ff9ec1" opacity=".7" />
      <path d="M105 101Q110 106 115 101" stroke="#b23c72" strokeWidth="1.8" fill="none" strokeLinecap="round" />
      {/* 机甲颈环 */}
      <path d="M96 112Q110 120 124 112V118Q110 126 96 118Z" fill="url(#armorEdge)" />
      <circle className="mascot-core" cx="110" cy="119" r="2.5" fill="url(#core)" />
    </svg>
  );
}

/* ------------------------------- 弹窗 / 抽屉 ------------------------------- */

export function Modal({ title, subtitle, children, footer, onClose, wide }: {
  title: string; subtitle?: string; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean;
}): JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={wide ? { width: 720 } : undefined}>
        <div className="modal-head">
          <div className="modal-heading">
            <div className="modal-title">{title}</div>
            {subtitle ? <div className="modal-subtitle">{subtitle}</div> : null}
          </div>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭" onClick={onClose}><Icon name="close" size={15} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </>
  );
}

export function Drawer({ title, children, footer, onClose }: {
  title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void;
}): JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="详情">
        <div className="drawer-head">
          <div className="strong">{title}</div>
          <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭" onClick={onClose}><Icon name="close" size={15} /></button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer ? <div className="drawer-foot">{footer}</div> : null}
      </aside>
    </>
  );
}

/* ------------------------------- 格式化 ------------------------------- */

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hh = `${d.getHours()}`.padStart(2, '0');
  const mm = `${d.getMinutes()}`.padStart(2, '0');
  return sameDay ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function fmtUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}

/* ------------------------------- Toast ------------------------------- */

export interface ToastItem { id: string; text: string; kind: 'ok' | 'err' | 'info' }

export function Toasts({ items }: { items: ToastItem[] }): JSX.Element {
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <Icon name={t.kind === 'ok' ? 'check' : t.kind === 'err' ? 'alert' : 'link'} size={16} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------- 小工具 ------------------------------- */

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useStable<T>(value: T | null): T | null {
  return useMemo(() => value, [value]);
}
