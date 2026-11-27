import type { StatusSnapshot, WebUIInfo } from '../../shared/types';

const ROUTES = [
  ['/', '总览'], ['/network', '网络'], ['/config', '配置'], ['/logs', '日志'],
  ['/debug/http', 'HTTP'], ['/debug/ws', 'WS'], ['/file_manager', '文件'],
  ['/terminal', '终端'], ['/plugins', '插件'], ['/plugin_store', '商店'],
  ['/extension', '扩展'], ['/about', '关于'], ['/qq_login', 'QQ 登录'], ['/web_login', 'Web 登录']
] as const;

interface WebWebViewProps {
  visible: boolean;
  info: WebUIInfo | null;
  status: StatusSnapshot | null;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onNavigate: (route: string) => void;
  onExternal: () => void;
  onBrowser: () => void;
  onCopyAddress: () => void;
  onGoStart: () => void;
  onRetry: () => void;
  onRetryAuth: () => void;
  onOpenLogin: () => void;
  onInstallWebview2: () => void;
  onCheckStatic: () => void;
  onViewLogs: () => void;
}

interface PlaceholderProps {
  info: WebUIInfo;
  status: StatusSnapshot | null;
  onGoStart: () => void;
  onRetry: () => void;
  onRetryAuth: () => void;
  onOpenLogin: () => void;
  onInstallWebview2: () => void;
  onCheckStatic: () => void;
  onViewLogs: () => void;
  onBrowser: () => void;
  onExternal: () => void;
}

function Placeholder({
  info, status, onGoStart, onRetry, onRetryAuth, onOpenLogin,
  onInstallWebview2, onCheckStatic, onViewLogs, onBrowser, onExternal
}: PlaceholderProps): JSX.Element | null {
  const active = status?.instances.find((v) => v.id === status.activeInstanceId);
  const line = status
    ? `当前实例：${active?.name ?? '—'} · 进程 ${active?.signals.process.value ?? '—'} / WebUI ${active?.signals.webui.value ?? '—'}`
    : '当前：检测中…';

  if (info.state === 'unready' || info.state === 'portProbing') {
    return (
      <div className="webui-placeholder" role="status">
        <h2>WebUI 尚未就绪</h2>
        <p>{info.message || '请等待端口探活完成或启动实例后重试'}</p>
        <p className="mono">{line}</p>
        <div className="actions">
          <button className="btn btn-primary" onClick={onGoStart}>去启动</button>
          <button className="btn btn-secondary" onClick={onRetry}>重试连接</button>
        </div>
      </div>
    );
  }
  if (info.state === 'authenticating') {
    return (
      <div className="webui-placeholder" role="status">
        <div className="auth-spinner" aria-hidden="true" />
        <h2>正在完成 WebUI 鉴权…</h2>
        <p>动态读取 token 并建立安全会话，凭据仅保存在内存</p>
      </div>
    );
  }
  if (info.state === 'authFailed') {
    return (
      <div className="webui-placeholder" role="alert">
        <h2>{info.message || 'WebUI 鉴权失败'}</h2>
        <p>请检查实例的 config/webui.json；开启双因素时请前往 Web 登录完成验证</p>
        <div className="actions">
          <button className="btn btn-primary" onClick={onRetryAuth}>重试鉴权</button>
          <button className="btn btn-secondary" onClick={onOpenLogin}>前往 Web 登录</button>
          <button className="btn btn-secondary" onClick={onBrowser}>在浏览器中打开</button>
        </div>
      </div>
    );
  }
  if (info.state === 'webviewMissing') {
    return (
      <div className="webui-placeholder" role="alert">
        <h2>缺少 WebView2 运行时，无法内嵌 WebUI</h2>
        <p>控制台原生能力不受影响，可安装运行时或改用独立窗口</p>
        <div className="actions">
          <button className="btn btn-primary" onClick={onInstallWebview2}>安装 WebView2</button>
          <button className="btn btn-secondary" onClick={onExternal}>改用独立窗口</button>
        </div>
      </div>
    );
  }
  if (info.state === 'blank') {
    return (
      <div className="webui-placeholder" role="alert">
        <h2>WebUI 页面可能无法加载</h2>
        <p>{info.message || '页面空白或资源加载失败，外壳其它功能仍可使用'}</p>
        <div className="actions">
          <button className="btn btn-primary" onClick={onRetry}>重试</button>
          <button className="btn btn-secondary" onClick={onCheckStatic}>检查配置目录</button>
          <button className="btn btn-secondary" onClick={onViewLogs}>查看日志</button>
        </div>
      </div>
    );
  }
  return null;
}

export function WebWebView({
  visible, info, status, onBack, onForward, onReload, onNavigate, onExternal, onBrowser,
  onCopyAddress, onGoStart, onRetry, onRetryAuth, onOpenLogin, onInstallWebview2, onCheckStatic, onViewLogs
}: WebWebViewProps): JSX.Element {
  const route = info?.route ?? '/';
  const url = info?.url ?? '';
  return (
    <section className={`webui-view${visible ? '' : ' hidden'}`} id="panel-webui" role="tabpanel"
      aria-labelledby="tab-webui" aria-label="WebUI 内容">
      <div className="webui-toolbar">
        <button className="icon-btn" aria-label="返回" title={info?.canGoBack ? '返回' : '没有更早的页面'}
          aria-disabled={!info?.canGoBack} onClick={info?.canGoBack ? onBack : undefined}>◀</button>
        <button className="icon-btn" aria-label="前进" title={info?.canGoForward ? '前进' : '没有更新的页面'}
          aria-disabled={!info?.canGoForward} onClick={info?.canGoForward ? onForward : undefined}>▶</button>
        <button className="icon-btn" aria-label="刷新视图" title="软刷新（保护终端会话）" onClick={onReload}>↻</button>
        <input className="address-bar" readOnly value={url} aria-label="当前 WebUI 地址（只读）"
          onClick={onCopyAddress} title="点击复制地址（只读）" />
        <span className="hud-badge">只读</span>
        <button className="btn btn-secondary" title="外开独立窗口，外部浏览器需重新登录" onClick={onExternal}>↗ 外开</button>
      </div>
      <div className="webui-body">
        <nav className="route-rail" aria-label="WebUI 路由快捷入口">
          {ROUTES.map(([path, label]) => (
            <button key={path} className={`route-btn${route === path ? ' active' : ''}`}
              aria-label={label} title={label} aria-current={route === path ? 'page' : undefined}
              onClick={() => onNavigate(path)}>
              <span aria-hidden="true">{path === '/' ? '⌂' : path === '/config' ? '⚙' : path === '/logs' ? '▤' : '◈'}</span>
            </button>
          ))}
        </nav>
        <div className="webview-host" role="document" aria-label="WebUI 内容" tabIndex={0}>
          <webview partition="napcat-base-webui" webpreferences="contextIsolation=yes,nodeIntegration=no,webSecurity=yes" aria-label="NapCat WebUI" />
          {info ? (
            <Placeholder info={info} status={status} onGoStart={onGoStart} onRetry={onRetry}
              onRetryAuth={onRetryAuth} onOpenLogin={onOpenLogin} onInstallWebview2={onInstallWebview2}
              onCheckStatic={onCheckStatic} onViewLogs={onViewLogs} onBrowser={onBrowser} onExternal={onExternal} />
          ) : null}
        </div>
      </div>
      <div className="webui-route-strip" aria-label="路由快捷入口">
        {ROUTES.map(([path, label]) => (
          <button key={path} className={route === path ? 'active' : ''} onClick={() => onNavigate(path)}>{label}</button>
        ))}
      </div>
    </section>
  );
}
