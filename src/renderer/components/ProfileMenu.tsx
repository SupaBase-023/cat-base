import { useEffect, useRef, useState } from 'react';
import type { Profile } from '../../shared/types';

interface ProfileMenuProps {
  profiles: Profile[];
  activeProfileId: string;
  onSwitch: (key: string) => void;
  onManage: () => void;
}

export function ProfileMenu({ profiles, activeProfileId, onSwitch, onManage }: ProfileMenuProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = profiles.find((p) => p.key === activeProfileId);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div className="profile-menu" ref={ref}>
      <button
        className="profile-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        title="切换配置集合（Profile）"
        onClick={() => setOpen((v) => !v)}
      >
        PROFILE: {active?.name ?? '—'} <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div className="profile-popover" role="menu">
          {profiles.map((p) => (
            <button
              key={p.key}
              role="menuitemradio"
              aria-checked={p.key === activeProfileId}
              className={`profile-item${p.key === activeProfileId ? ' active' : ''}`}
              onClick={() => { onSwitch(p.key); setOpen(false); }}
            >
              <span className="mono">{p.name}</span>
              {p.builtin ? <span className="hud-badge accent">内置预设</span> : null}
              <small>{p.instanceIds.length} 实例</small>
            </button>
          ))}
          <div className="profile-divider" />
          <button role="menuitem" className="profile-item" onClick={() => { setOpen(false); onManage(); }}>
            ＋ 管理 Profile
          </button>
        </div>
      ) : null}
    </div>
  );
}
