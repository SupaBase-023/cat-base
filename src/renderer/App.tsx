import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppInfo, ComponentInfo, ConfigBundle, LogEntry, OnboardingSnapshot, StatusSnapshot, V3Snapshot } from '../shared/types';
import type { ToastItem } from './ui';
import { Icon, TitleBar, Toasts } from './ui';
import { OverviewPage } from './pages/Overview';
import { AgreementsModal } from './components/AgreementsModal';
import { OnboardingModal } from './components/OnboardingModal';
import { BotsPage } from './pages/BotsPage';
import { ComponentsPage } from './pages/Components';
import { RemotePage } from './pages/Remote';
import { TasksPage } from './pages/Tasks';
import { SettingsPage } from './pages/Settings';
import { WebUIPage } from './pages/WebUI';
import { TerminalPage } from './pages/TerminalPage';
import { DebugConsolePage } from './pages/DebugConsolePage';
import { ChatPage } from './pages/ChatPage';
import { CapturePage } from './pages/CapturePage';
import { TotpDialog } from './components/TotpDialog';

export type Route = 'overview' | 'bots' | 'bot-config' | 'components' | 'capture' | 'remote' | 'tasks' | 'settings' | 'webui' | 'terminal' | 'debug' | 'chat';

const NAV: Array<{ key: Route; label: string; icon: 'grid' | 'bot' | 'box' | 'server' | 'camera' }> = [
  { key: 'overview', label: '概览', icon: 'grid' },
  { key: 'bots', label: '机器人', icon: 'bot' },
  { key: 'components', label: '组件', icon: 'box' },
  { key: 'capture', label: '截图', icon: 'camera' },
  { key: 'remote', label: '远端', icon: 'server' }
];

/** 已移出侧栏但仍可到达的工具页：Bot 页「实例工具」菜单 + Ctrl+3/6/7。 */
const TOOL_ROUTES: Array<{ key: Route; label: string; combo: string }> = [
  { key: 'chat', label: '打开聊天', combo: 'Ctrl+3' },
  { key: 'terminal', label: '打开终端', combo: 'Ctrl+6' },
  { key: 'debug', label: '打开调试台', combo: 'Ctrl+7' }
];

const NAV_BOTTOM: Array<{ key: Route; label: string; icon: 'list' | 'gear' }> = [
  { key: 'tasks', label: '任务', icon: 'list' },
  { key: 'settings', label: '设置', icon: 'gear' }
];

/** Ctrl+Tab 轮转顺序：chat / terminal / debug 已移出轮转（仍由 Ctrl+3/6/7 直达）。 */
const CYCLE: Route[] = ['overview', 'bots' /* 'chat' / 'terminal' / 'debug' 不参与轮转 */, 'components', 'capture', 'remote', 'tasks', 'settings'];

/** Ctrl+1..7 的 DOM 门闸：快捷键槽位数与侧栏项数解耦（终端/调试台已不在侧栏）。 */
const SHORTCUT_SLOTS = 7;

export function App(): JSX.Element {
  const [cfg, setCfg] = useState<ConfigBundle | null>(null);
  const [status, setStatus] = useState<StatusSnapshot | null>(null);
  const [v3, setV3] = useState<V3Snapshot | null>(null);
  const [components, setComponents] = useState<ComponentInfo[]>([]);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [route, setRoute] = useState<Route>(() => {
    const saved = localStorage.getItem('nb.route') as Route | null;
    // 白名单校验：脏值（旧版本残留/手改）不能让整页空白（QA 建议项 1）
    const allowed: Route[] = [
      ...NAV.map((item) => item.key), ...NAV_BOTTOM.map((item) => item.key),
      ...TOOL_ROUTES.map((item) => item.key)
    ];
    return saved && saved !== 'webui' && allowed.includes(saved) ? saved : 'overview';
  });
  /** 整页 Bot 配置：导航层瞬态意图，不持久化（刷新回落 bots）。 */
  const [configIntent, setConfigIntent] = useState<{ mode: 'new' | 'edit'; botId?: string } | null>(null);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('nb.sidebar') === '1');  const [settingsTab, setSettingsTab] = useState<string>('外观');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  /** 未读消息总数（标题栏徽标 + 托盘数字）。 */
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [settingsKey, setSettingsKey] = useState(0);
  const [totpOpen, setTotpOpen] = useState(false);
  /** R3 · G-4：协议同意 / 引导 */
  const [onboarding, setOnboarding] = useState<OnboardingSnapshot | null>(null);
  const [agreementOpen, setAgreementOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const toastSeq = useRef(0);

  const api = window.shellApi;

  const pushToast = useCallback((text: string, kind: 'ok' | 'err' | 'info' = 'ok') => {
    const id = `toast-${++toastSeq.current}`;
    /**
     * R3 · G-5：Toast 规范（ux-spec §1.3）
     * - **最多 1 条**：新的顶掉旧的
     * - **底部居中**（样式在 styles.css 的 .toasts）
     * - **3s 自动消失；错误 5s**（错误要多留时间让人读完）
     */
    setToasts([{ id, text, kind }]);
    window.setTimeout(
      () => setToasts((prev) => prev.filter((t) => t.id !== id)),
      kind === 'err' ? 5000 : 3000
    );
  }, []);

  const refreshComponents = useCallback(() => {
    void api.components().then(setComponents).catch(() => setComponents([]));
  }, [api]);

  const go = useCallback((next: Route) => {
    setRoute(next);
    if (next !== 'webui' && next !== 'bot-config') localStorage.setItem('nb.route', next);
  }, []);

  /** 从 WebUI 覆盖层回到上次的控制台页面（托盘「显示控制台」、Ctrl+W 都走这里）。 */
  const goConsole = useCallback(() => {
    const saved = localStorage.getItem('nb.route') as Route | null;
    setRoute(saved && saved !== 'webui' ? saved : 'overview');
  }, []);

  /**
   * 侧栏收起 / 展开。
   *
   * 折叠状态持久化在 localStorage，**所有入口都走这一个函数** ——
   * 侧栏按钮、标题栏按钮、原生菜单、Ctrl+B 四处共用，避免状态分叉。
   *
   * 收起后必须**永远有办法展开**（原来收起按钮跟着折叠态一起被 display:none 藏掉，
   * 用户只能去清 localStorage 才能恢复）。现在有四个入口：
   * 侧栏内的折叠按钮（折叠态下换行显示）、标题栏左侧的按钮、原生菜单「视图」、Ctrl+B。
   *
   * **去抖**：同一次按键可能被两个入口同时响应 ——
   * 原生菜单的 accelerator 在浏览器进程里处理，渲染层的 DOM keydown 也会看到；
   * 若两者都执行，用户按一下就「切换两次 = 没反应」。
   * 所以这里做 300ms 去抖：一次按键永远只切一次。
   */
  const lastSidebarToggleRef = useRef(0);
  const toggleSidebar = useCallback(() => {
    const now = Date.now();
    if (now - lastSidebarToggleRef.current < 300) return;
    lastSidebarToggleRef.current = now;
    setCollapsed((c) => {
      const next = !c;
      localStorage.setItem('nb.sidebar', next ? '1' : '0');
      return next;
    });
  }, []);

  /**
   * 快捷键唯一实现（D11）。
   * WebView 有焦点时按键被主进程 before-input-event 截获 → 通过 onShortcut 发回渲染进程；
   * 控制台有焦点时由下面的 DOM keydown 翻译成同一套 combo。两条入口、一个 runShortcut，
   * 不再保留「渲染层一套 + 主进程一套各写一份映射」的双份实现。
   */
  const runShortcut = useCallback((combo: string) => {
    const direct: Record<string, Route> = {
      'ctrl+1': 'overview', 'ctrl+2': 'bots', 'ctrl+3': 'chat', 'ctrl+4': 'components',
      'ctrl+5': 'remote', 'ctrl+6': 'terminal', 'ctrl+7': 'debug',
      'ctrl+,': 'settings'
    };
    const target = direct[combo];
    if (target) { go(target); return; }
    switch (combo) {
      case 'ctrl+tab': {
        const i = CYCLE.indexOf(route);
        go(CYCLE[(i + 1 + CYCLE.length) % CYCLE.length]);
        break;
      }
      case 'ctrl+shift+tab': {
        const i = CYCLE.indexOf(route);
        go(CYCLE[(i - 1 + CYCLE.length) % CYCLE.length]);
        break;
      }
      case 'ctrl+w':
        if (route === 'webui') goConsole();
        break;
      case 'ctrl+l':
        if (route === 'webui') void api.webuiSoftReload();
        break;
      case 'alt+left':
        if (route === 'webui') void api.webuiGoBack();
        break;
      case 'alt+right':
        if (route === 'webui') void api.webuiGoForward();
        break;
      case 'ctrl+b':
        // 侧栏收起后唯一的兜底展开入口（按钮可能被用户找到，但快捷键永远在）
        toggleSidebar();
        break;
      default:
        break;
    }
  }, [api, go, goConsole, route, toggleSidebar]);

  useEffect(() => {
    void api.getConfig().then(setCfg);
    void api.getStatus().then(setStatus);
    void api.getLogs().then(setLogs);
    void api.v3Snapshot().then(setV3).catch(() => undefined);
    void api.v3Info().then(setInfo).catch(() => undefined);
    refreshComponents();

    /**
     * R3 · G-4：首次启动 → 协议同意 → 引导。
     *
     * 两件事是分开的：
     * - 协议**必须**同意才能继续（没同意就不能用）
     * - 引导**可以**跳过，跳过后从设置页随时能重新打开
     *
     * 协议版本变了（内容更新）→ 重新弹一次同意。
     */
    void api
      .onboardingState()
      .then((snap) => {
        setOnboarding(snap);
        if (snap.consentRequired) setAgreementOpen(true);
        else if (!snap.skipped && snap.completed < snap.total) setOnboardingOpen(true);
      })
      .catch(() => undefined);

    const offConfig = api.onConfigChange((bundle) => { setCfg(bundle); });
    const offStatus = api.onStatus(setStatus);
    const offV3 = api.onV3(setV3);
    const offLogs = api.onLogs((items) => setLogs((prev) => [...prev, ...items].slice(-600)));
    const offToast = api.onToast((t) => pushToast(t.text, t.kind === 'success' ? 'ok' : t.kind === 'error' ? 'err' : 'info'));
    const offSettings = api.onOpenSettings((group) => {
      setRoute('settings');
      if (group) setSettingsTab(group);
      setSettingsKey((n) => n + 1);
    });
    const offShortcut = api.onShortcut(({ combo }) => runShortcut(combo));
    // D12：主进程判定「内核要求 2FA」时弹验证码层，用户提交后走 totp 通道，绝不静默失败。
    const offTotp = api.onTotpRequired(() => setTotpOpen(true));
    // D13：托盘「显示 WebUI / 显示控制台」现在真的会切换界面。
    const offView = api.onViewChange((view) => {
      if (view === 'webui') setRoute('webui');
      else goConsole();
    });
    // P2-3：上次更新的结果（成功 / 失败 / 未完成），启动后提示一次
    const offUpdateNotice = api.onUpdateNotice((n) => pushToast(n.text, n.kind === 'updated' ? 'ok' : 'err'));
    // P2-7 未读：标题栏徽标（托盘数字由主进程维护）
    const offUnread = api.onChatUnread((u) => setUnreadTotal(u.total));
    return () => {
      offConfig(); offStatus(); offV3(); offLogs(); offToast(); offSettings();
      offShortcut(); offTotp(); offView(); offUpdateNotice(); offUnread();
    };
  }, [api, pushToast, refreshComponents, runShortcut, goConsole]);

  useEffect(() => { refreshComponents(); }, [status?.activeInstanceId, refreshComponents]);

  useEffect(() => {
    /** 输入控件里不抢全局快捷键（QA P1-9）：否则在聊天输入框按 Ctrl+1..7 会切页丢输入。 */
    const inEditable = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null;
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
    };
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.altKey || e.metaKey) {
        if (e.altKey && !e.ctrlKey && !e.metaKey && !inEditable(e.target)) {
          if (e.key === 'ArrowLeft') { e.preventDefault(); runShortcut('alt+left'); }
          else if (e.key === 'ArrowRight') { e.preventDefault(); runShortcut('alt+right'); }
        }
        return;
      }
      // 输入框/文本域内：只放行局部快捷键，其余一概不抢（Enter 发送等由组件自己处理）
      if (inEditable(e.target)) return;
      const idx = Number(e.key);
      if (idx >= 1 && idx <= SHORTCUT_SLOTS) { e.preventDefault(); runShortcut(`ctrl+${idx}`); return; }
      if (e.key === ',') { e.preventDefault(); runShortcut('ctrl+,'); return; }
      if (e.key === 'Tab') { e.preventDefault(); runShortcut(e.shiftKey ? 'ctrl+shift+tab' : 'ctrl+tab'); return; }
      if (e.key.toLowerCase() === 'l') { e.preventDefault(); runShortcut('ctrl+l'); return; }
      if (e.key.toLowerCase() === 'b') { e.preventDefault(); runShortcut('ctrl+b'); return; }
      if (e.key.toLowerCase() === 'w') { e.preventDefault(); runShortcut('ctrl+w'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runShortcut]);

  const theme = cfg?.settings.theme ?? 'light';
  const activeInstance = status?.instances.find((i) => i.id === status.activeInstanceId) ?? null;

  /**
   * 侧栏「运行中」角标。status.instances 现在由 Bot 派生（status.ts 直接用 bots.json + 托管进程），
   * 所以这里等价于 botsStates() 的结果 —— 再单独轮询一次 botsStates 只会多出一个会说谎的副本。
   */
  const botRunning = useMemo(
    () => Boolean(status?.instances.some((i) => i.runtime.status === 'running'
      || i.runtime.status === 'needsSelection' || i.runtime.processCount > 0)),
    [status]
  );

  const runningTasks = v3?.tasks.filter((t) => t.status === 'running').length ?? 0;

  const saveSettings = useCallback(async (patch: Parameters<typeof api.saveSettings>[0]) => {
    const next = await api.saveSettings(patch);
    setCfg(next);
    return next;
  }, [api]);

  return (
    <div className="shell" data-theme={theme}>
      <TitleBar
        onSettings={() => go('settings')}
        unread={unreadTotal}
        sidebarCollapsed={collapsed}
        onToggleSidebar={toggleSidebar}
      />
      <div className="app">
      <aside className={`sidebar${collapsed ? ' collapsed' : ''}`}>
        <div className="brand">
          <div className="brand-mark">N</div>
          {!collapsed ? (
            <div className="brand-text">
              <div className="brand-name">SnowCatQQ Desktop</div>
              <div className="brand-sub">v{info?.version ?? '3.0.0'} · 桌面控制底座</div>
            </div>
          ) : null}
          {/*
            收起 / 展开按钮。
            **折叠时也必须可见** —— 原来它挂在 .brand 里，
            被 `.sidebar.collapsed .brand > .btn { display:none }` 一起藏掉，
            导致收起后彻底没有展开入口（只能手动清 localStorage 才能恢复）。
            现在折叠态下由 CSS 改成竖排（logo 在上、按钮在下），依然可见可点。
          */}
          <button
            className="btn btn-ghost btn-icon btn-sm brand-collapse-btn"
            aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
            title={`${collapsed ? '展开侧栏' : '收起侧栏'}（Ctrl+B）`}
            aria-expanded={!collapsed}
            onClick={toggleSidebar}
          >
            <Icon name={collapsed ? 'right' : 'left'} size={15} />
          </button>
        </div>

        <nav className="nav" aria-label="主导航">
          {NAV.map((item) => (
            <button key={item.key} className={`nav-item${route === item.key ? ' active' : ''}`}
              aria-current={route === item.key ? 'page' : undefined} onClick={() => go(item.key)}>
              <span className="nav-icon"><Icon name={item.icon} /></span>
              <span className="nav-label">{item.label}</span>
              {item.key === 'bots' && botRunning ? <span className="nav-badge">运行中</span> : null}
            </button>
          ))}
          <div className="nav-spacer" />
          {NAV_BOTTOM.map((item) => (
            <button key={item.key} className={`nav-item${route === item.key ? ' active' : ''}`}
              aria-current={route === item.key ? 'page' : undefined} onClick={() => go(item.key)}>
              <span className="nav-icon"><Icon name={item.icon} /></span>
              <span className="nav-label">{item.label}</span>
              {item.key === 'tasks' && runningTasks > 0 ? <span className="nav-badge">{runningTasks}</span> : null}
            </button>
          ))}
        </nav>
      </aside>

      <main className="main">
        {route === 'overview' ? (
          <OverviewPage status={status} v3={v3} components={components} onGo={go} onToast={pushToast} />
        ) : null}
        {route === 'bots' || route === 'bot-config' ? (
          <BotsPage
            onToast={pushToast} onRefresh={refreshComponents} onGo={go} status={status}
            configIntent={configIntent} onConfigIntent={setConfigIntent}
          />
        ) : null}
        {route === 'components' ? (
          <ComponentsPage info={info} status={status} instance={activeInstance} onToast={pushToast} />
        ) : null}
        {route === 'remote' ? <RemotePage remotes={v3?.remotes ?? []} onToast={pushToast} /> : null}
        {route === 'chat' ? <ChatPage onToast={pushToast} /> : null}
        {route === 'terminal' ? <TerminalPage onToast={pushToast} /> : null}
        {route === 'debug' ? <DebugConsolePage onToast={pushToast} /> : null}
        {route === 'capture' ? <CapturePage onToast={pushToast} /> : null}
        {route === 'tasks' ? <TasksPage tasks={v3?.tasks ?? []} onToast={pushToast} /> : null}
        {route === 'settings' ? (
          <SettingsPage
            key={settingsKey}
            cfg={cfg} info={info} status={status} logs={logs}
            activeTab={settingsTab} onTab={setSettingsTab}
            onSave={saveSettings} onToast={pushToast} onGo={go}
            onOpenOnboarding={() => {
              void api.onboardingReopen().then(setOnboarding);
              setOnboardingOpen(true);
            }}
          />
        ) : null}
      </main>

      {route === 'webui' ? <WebUIPage status={status} onClose={() => go('bots')} onToast={pushToast} /> : null}

      </div>
      {totpOpen ? (
        <TotpDialog
          onCancel={() => setTotpOpen(false)}
          onOpenWebLogin={() => {
            setTotpOpen(false);
            go('webui');
            void api.webuiOpenLogin();
          }}
          onSubmit={async (code) => {
            const next = await api.webuiSubmitTotp(code);
            if (next.state === 'ready') {
              setTotpOpen(false);
              pushToast('双因素验证通过，WebUI 已连接', 'ok');
              go('webui');
              return;
            }
            // 不吞错：把内核返回的原话抛给弹层展示，用户才知道是验证码错了还是没开 2FA
            throw new Error(next.message || '验证码未被接受，请重新输入');
          }}
        />
      ) : null}
      <Toasts items={toasts} />

      {/* R3 · G-4：协议同意（必须同意才能继续） */}
      {agreementOpen && onboarding ? (
        <AgreementsModal
          documents={onboarding.documents}
          version={onboarding.agreement.version}
          onAccept={() => {
            void api.onboardingAccept().then((snap) => {
              setOnboarding(snap);
              setAgreementOpen(false);
              // 同意完才谈引导 —— 没同意不该先弹引导
              if (!snap.skipped && snap.completed < snap.total) setOnboardingOpen(true);
            });
          }}
        />
      ) : null}

      {/* R3 · G-4：首次启动引导（可跳过） */}
      {onboardingOpen && onboarding ? (
        <OnboardingModal
          steps={onboarding.steps}
          completed={onboarding.completed}
          total={onboarding.total}
          reopened={onboarding.skipped === false && onboarding.completed > 0}
          onGo={(r) => {
            setOnboardingOpen(false);
            go(r as Route);
          }}
          onComplete={(id) => {
            void api.onboardingCompleteStep(id, true).then(setOnboarding);
          }}
          onUncomplete={(id) => {
            void api.onboardingCompleteStep(id, false).then(setOnboarding);
          }}
          onSkip={() => {
            void api.onboardingSkip().then(setOnboarding);
            setOnboardingOpen(false);
          }}
          onClose={() => setOnboardingOpen(false)}
        />
      ) : null}
    </div>
  );
}
