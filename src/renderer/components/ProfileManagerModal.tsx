import { useState } from 'react';
import { Modal } from './Modal';
import type { Instance, Profile } from '../../shared/types';

interface ProfileManagerModalProps {
  profiles: Profile[];
  instances: Instance[];
  activeProfileId: string;
  onClose: () => void;
  onAdd: (name: string) => void;
  onRename: (key: string, name: string) => void;
  onDuplicate: (key: string) => void;
  onRemove: (key: string) => void;
  onSwitch: (key: string) => void;
  onSetInstances: (key: string, ids: string[]) => void;
}

export function ProfileManagerModal({
  profiles, instances, activeProfileId, onClose,
  onAdd, onRename, onDuplicate, onRemove, onSwitch, onSetInstances
}: ProfileManagerModalProps): JSX.Element {
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <Modal title="Profile 管理" onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>关闭</button></>}>
      <p className="field-hint" style={{ marginTop: 0 }}>
        Profile 只是实例集合，不是主题也不是账号。切换后实例列表重排，视觉规范不变。
      </p>
      <div className="profile-list">
        {profiles.map((p) => (
          <div className={`profile-card${p.key === activeProfileId ? ' active' : ''}`} key={p.key}>
            <div className="profile-card-head">
              {editing === p.key ? (
                <input className="field-input" value={draftName} autoFocus
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={() => { if (draftName.trim()) onRename(p.key, draftName.trim()); setEditing(null); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { if (draftName.trim()) onRename(p.key, draftName.trim()); setEditing(null); } }} />
              ) : (
                <button className="profile-name" onClick={() => setExpanded(expanded === p.key ? null : p.key)}>
                  {p.name} {p.key === activeProfileId ? <span className="hud-badge accent">当前</span> : null}
                </button>
              )}
              <span className="profile-actions">
                {/* R3 · G-10：内置 Profile 只读 —— 禁止重命名 / 删除，可复制为自定义 */}
                <button className="link-btn" disabled={p.builtin}
                  title={p.builtin ? '内置预设不可重命名（可复制一份再改）' : undefined}
                  onClick={() => { setEditing(p.key); setDraftName(p.name); }}>重命名</button>
                <button className="link-btn" onClick={() => onDuplicate(p.key)}>复制</button>
                <button className="link-btn" onClick={() => onRemove(p.key)}
                  disabled={p.builtin || profiles.length <= 1}
                  title={p.builtin ? '内置预设不可删除' : undefined}>删除</button>
                {p.key !== activeProfileId ? <button className="link-btn" onClick={() => onSwitch(p.key)}>切换</button> : null}
              </span>
            </div>
            <div className="profile-sub">{p.description || '无描述'} · {p.instanceIds.length} 实例</div>
            {expanded === p.key ? (
              <div className="profile-instances">
                {instances.length === 0 ? <div className="field-hint">暂无实例可加入</div> : null}
                {instances.map((i) => {
                  const checked = p.instanceIds.includes(i.id);
                  return (
                    <label className="checkbox" key={i.id}>
                      <input type="checkbox" checked={checked} onChange={(e) => {
                        const next = e.target.checked ? [...p.instanceIds, i.id] : p.instanceIds.filter((x) => x !== i.id);
                        onSetInstances(p.key, next);
                      }} />
                      {i.name}
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="field" style={{ marginTop: 16 }}>
        <label className="field-label">新增 Profile</label>
        <div className="field-row">
          <input className="field-input" value={newName} placeholder="输入名称" onChange={(e) => setNewName(e.target.value)} />
          <button className="btn btn-secondary" disabled={!newName.trim()}
            onClick={() => { onAdd(newName.trim()); setNewName(''); }}>新增</button>
        </div>
      </div>
    </Modal>
  );
}
