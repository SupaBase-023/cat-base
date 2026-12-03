import type React from 'react';
import type { ActiveView, AppState, Profile } from '../../shared/types';
import { ProfileMenu } from './ProfileMenu';

interface TitleBarProps {
  activeView: ActiveView;
  appState: AppState;
  profiles: Profile[];
  activeProfileId: string;
  onTab: (view: ActiveView) => void;
  onSwitchProfile: (key: string) => void;
  onManageProfiles: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
  onSettings: () => void;
  alert?: string;
}

/** 六角机甲模块标识（全局唯一品牌形状）。 */
function HexMark(): JSX.Element {
  return (
    <svg className="hex-mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 1.8 21 7v10l-9 5.2L3 17V7Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M12 6.5 17 9.4v5.2L12 17.5l-5-2.9V9.4Z" fill="currentColor" opacity=".55" />
      <path d="M12 9.2v5.6M9.4 12h5.2" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  );
}

const STATE_TEXT: Record<AppState, string> = {
  idle: 'READY', discovering: 'SCAN', starting: 'BOOT',
  running: 'ONLINE', stopping: 'HALT', error: 'FAULT'
};

export function TitleBar({
  activeView, appState, profiles, activeProfileId, onTab, onSwitchProfile,
  onManageProfiles, onMinimize, onMaximize, onClose, onSettings, alert
}: TitleBarProps): JSX.Element {
  const onTabKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next: ActiveView = activeView === 'console' ? 'webui' : 'console';
    onTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  return (
    <header className="titlebar">
      {/**
       * R3 · G-7：原生菜单入口。
       *
       * 窗口是无边框的，菜单条不会显示在窗口上；
       * 这个按钮在光标处弹出**真正的原生菜单**（系统渲染、键盘可导航、
       * 项自带 role 的正确焦点行为）。
       */}
      <button
        className="icon-btn title-menu"
        aria-label="应用菜单"
        title="应用菜单（编辑 / 视图 / 窗口 / 帮助）"
        onClick={() => void window.shellApi.menuPopup()}
      >
        ☰
      </button>
      <HexMark />
      <span className="title-text">SnowCatQQ Desktop</span>
      <ProfileMenu profiles={profiles} activeProfileId={activeProfileId} onSwitch={onSwitchProfile} onManage={onManageProfiles} />
      <div className="view-tabs" role="tablist" aria-label="视图切换" onKeyDown={onTabKey}>
        <button id="tab-console" className="view-tab" role="tab" aria-selected={activeView === 'console'}
          aria-controls="panel-console" tabIndex={activeView === 'console' ? 0 : -1}
          onClick={() => onTab('console')}>控制台</button>
        <button id="tab-webui" className="view-tab" role="tab" aria-selected={activeView === 'webui'}
          aria-controls="panel-webui" tabIndex={activeView === 'webui' ? 0 : -1}
          onClick={() => onTab('webui')}>WebUI</button>
      </div>
      <span className="title-spacer" />
      {alert ? <button className="title-alert" role="status" title={alert} onClick={() => onTab('console')}>⚠ {alert}</button> : null}
      <span className={`title-state state-${appState}`}>{STATE_TEXT[appState]}</span>
      <button className="icon-btn title-gear" aria-label="设置" title="设置" onClick={onSettings}>⚙</button>
      <div className="window-controls">
        <button className="window-btn" aria-label="最小化窗口" title="最小化" onClick={onMinimize}>─</button>
        <button className="window-btn" aria-label="最大化窗口" title="最大化" onClick={onMaximize}>□</button>
        <button className="window-btn close" aria-label="关闭窗口" title="关闭（最小化到托盘）" onClick={onClose}>✕</button>
      </div>
    </header>
  );
}
