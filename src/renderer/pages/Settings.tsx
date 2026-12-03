import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  AppConfig, AppInfo, AppUpdateCheck, AppUpdateProgress, ComponentSource, ConfigBundle,
  ConfigExportResult, ConfigImportPreview, ConfigImportResult, ConfigImportStrategy,
  LocalPackageScan, LogEntry, StatusSnapshot, UpdateSettings
} from '../../shared/types';
import type { Route } from '../App';
import { Card, PageHead, Switch, fmtTime } from '../ui';
import { McpPanel } from '../components/McpPanel';
import { SecretPanel } from '../components/SecretPanel';
import { LocalWatchPanel } from '../components/LocalWatchPanel';
import { OnboardingPanel } from '../components/OnboardingPanel';

interface Props {
  cfg: ConfigBundle | null;
  info: AppInfo | null;
  status: StatusSnapshot | null;
  logs: LogEntry[];
  activeTab: string;
  onTab: (tab: string) => void;
  onSave: (patch: Partial<AppConfig>) => Promise<ConfigBundle>;
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
  onGo: (r: Route) => void;
  /** R3 · G-4：打开首次启动引导 */
  onOpenOnboarding: () => void;
}

const TABS = ['外观', '窗口', '运行', '监控', '更新', '通知', 'AI 调用', '掉线监控', '凭据', '引导', '日志', '数据', '关于'];

function Group({ title, desc, children }: { title: string; desc?: string; children: ReactNode }): JSX.Element {
  return (
    <section className="setting-group">
      <div className="setting-group-title">{title}</div>
      {desc ? <p className="setting-group-desc">{desc}</p> : null}
      <Card pad>{children}</Card>
    </section>
  );
}

function Row({ name, hint, children }: { name: string; hint?: string; children: ReactNode }): JSX.Element {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-name">{name}</div>
        {hint ? <div className="setting-hint">{hint}</div> : null}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function SettingsPage({ cfg, info, status, logs, activeTab, onTab, onSave, onToast, onGo, onOpenOnboarding }: Props): JSX.Element {
  const [roots, setRoots] = useState((cfg?.settings.searchRoots ?? []).join('\n'));
  const [port, setPort] = useState(String(cfg?.settings.portStartHint ?? 6099));
  const settings = cfg?.settings;

  /* ------------------------ 组件与更新（B3） ------------------------ */
  const [upd, setUpd] = useState<UpdateSettings | null>(null);
  const [scan, setScan] = useState<LocalPackageScan | null>(null);
  const [updDir, setUpdDir] = useState('');
  const [updUrl, setUpdUrl] = useState('');
  const [checking, setChecking] = useState(false);
  const [srcInfo, setSrcInfo] = useState<ComponentSource | null>(null);

  /* ------------------------ 配置包导出 / 导入（P2-12） ------------------------ */
  const [bundleBusy, setBundleBusy] = useState(false);
  const [bundlePreview, setBundlePreview] = useState<ConfigImportPreview | null>(null);
  const [bundleZip, setBundleZip] = useState('');
  const [bundleStrategy, setBundleStrategy] = useState<ConfigImportStrategy>('skip');
  const [bundleResult, setBundleResult] = useState<ConfigImportResult | null>(null);
  const [bundleExport, setBundleExport] = useState<ConfigExportResult | null>(null);

  useEffect(() => {
    void window.shellApi.componentUpdateSettings().then((v) => {
      setUpd(v);
      setUpdDir(v.localDir);
      setUpdUrl(v.customUrl);
    }).catch(() => undefined);
    void window.shellApi.componentLocalPackages().then(setScan).catch(() => undefined);
    // R3 · G-9：本机是不是安装包安装
    void window.shellApi.updateInstalledByMsi()
      .then((r) => setMsiInstalled(r.installedByMsi))
      .catch(() => undefined);
  }, []);

  const saveUpdateSettings = async (): Promise<void> => {
    const v = await window.shellApi.componentSetUpdateSettings({ localDir: updDir, customUrl: updUrl });
    setUpd(v);
    setScan(await window.shellApi.componentLocalPackages());
    onToast('「组件与更新」设置已保存', 'ok');
  };

  const checkUpdates = async (): Promise<void> => {
    setChecking(true);
    try {
      const src = await window.shellApi.componentCheck('napcat');
      setSrcInfo(src);
      setUpd(await window.shellApi.componentUpdateSettings());
      onToast(
        src.available ? `当前来源：${src.label}${src.latest ? ` · 最新 ${src.latest}` : ''}` : (src.reason ?? '来源不可用'),
        src.available ? 'ok' : 'info'
      );
    } finally {
      setChecking(false);
    }
  };

  /* ------------------------ 应用自身更新（P2-3） ------------------------ */
  const [appSrc, setAppSrc] = useState<{ repo: string; manifestUrl: string; assetPattern: string }>({
    repo: '', manifestUrl: '', assetPattern: ''
  });
  const [appCheck, setAppCheck] = useState<AppUpdateCheck | null>(null);
  const [appChecking, setAppChecking] = useState(false);
  /** R3 · G-9：本机是不是安装包安装（决定自更新通道）。 */
  const [msiInstalled, setMsiInstalled] = useState(false);
  const [appBusy, setAppBusy] = useState('');
  const [appProgress, setAppProgress] = useState<AppUpdateProgress | null>(null);

  useEffect(() => {
    void window.shellApi.updateSource().then((s) => {
      setAppSrc({
        repo: s.repo ?? '',
        manifestUrl: s.manifestUrl ?? '',
        assetPattern: s.assetPattern ?? ''
      });
    }).catch(() => undefined);
    const off = window.shellApi.onUpdateProgress((p) => setAppProgress(p));
    return off;
  }, []);

  const saveAppSource = async (): Promise<void> => {
    const r = await window.shellApi.updateSetSource(appSrc);
    onToast(r.ok ? '更新源已保存' : (r.reason ?? '保存失败'), r.ok ? 'ok' : 'err');
  };

  const checkAppUpdate = async (): Promise<void> => {
    setAppChecking(true);
    setAppProgress(null);
    try {
      const r = await window.shellApi.updateCheck();
      setAppCheck(r);
      if (!r.ok) onToast(r.reason ?? '检查失败', 'err');
      else if (r.latest && r.current && r.latest !== r.current) onToast(`发现新版本 ${r.latest}`, 'ok');
      else onToast('已是最新版本', 'info');
    } catch (e) {
      onToast((e as Error).message, 'err');
    } finally {
      setAppChecking(false);
    }
  };

  const downloadAndInstall = async (): Promise<void> => {
    if (!appCheck?.url) return;
    setAppBusy('下载中');
    setAppProgress(null);
    try {
      const d = await window.shellApi.updateDownload(appCheck.url, appCheck.sha256);
      if (!d.ok) { onToast(d.reason ?? '下载失败', 'err'); setAppBusy(''); return; }
      setAppBusy('安装中');
      const dl = await lastDownloadPath();
      const i = await window.shellApi.updateInstall(dl, appCheck.sha256);
      if (!i.ok) { onToast(i.reason ?? '安装失败', 'err'); setAppBusy(''); return; }
      onToast('更新已就绪，应用将重启', 'ok');
      setAppBusy('重启中');
      // 主进程在 before-quit 完成替换，这里请求重启
      setTimeout(() => window.shellApi.updateRestart?.(), 400);
    } catch (e) {
      onToast((e as Error).message, 'err');
      setAppBusy('');
    }
  };

  /* 下载文件路径由主进程记住，这里通过一次轻量调用取回 */
  const lastDownloadPath = async (): Promise<string> => {
    const r = await window.shellApi.updateLastDownload();
    return r ?? '';
  };

  const save = async (patch: Partial<AppConfig>): Promise<void> => {
    await onSave(patch);
    onToast('设置已保存', 'ok');
  };

  /** 后台接收开关：主进程负责订阅内核事件流，失败要如实告知。 */
  const toggleBackground = async (enabled: boolean): Promise<void> => {
    try {
      const r = await window.shellApi.chatSetBackground(enabled);
      if (!r.ok) { onToast(r.reason ?? '开启失败', 'err'); return; }
      await onSave({ chatBackgroundReceive: enabled });
      onToast(enabled ? '已开启后台接收（关掉窗口也能收消息）' : '已关闭后台接收', 'ok');
    } catch (err) {
      onToast((err as Error).message, 'err');
    }
  };

  /** 防撤回开关：撤回后保留本地原文。 */
  const toggleAntiRecall = async (enabled: boolean): Promise<void> => {
    try {
      await window.shellApi.chatSetAntiRecall(enabled);
      await onSave({ chatAntiRecall: enabled });
      onToast(enabled ? '已开启防撤回（撤回后保留本地原文）' : '已关闭防撤回', 'ok');
    } catch (err) {
      onToast((err as Error).message, 'err');
    }
  };

  return (
    <div className="page">
      <PageHead eyebrow="SETTINGS" title="设置" desc="外观、窗口、运行与通知修改后请保存；数据页中目录与导入导出可即时操作。" />

      <div className="settings-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={activeTab === t}
            className={`settings-tab${activeTab === t ? ' active' : ''}`} onClick={() => onTab(t)}>{t}</button>
        ))}
      </div>

      {activeTab === '外观' ? (
        <>
          <Group title="界面" desc="保存后生效；编辑过程中不会预览主题切换">
            <Row name="主题" hint="系统跟随 / 浅色 / 深色 / Cappuccino 风味">
              <div className="seg">
                {([['system', '系统'], ['light', '浅色'], ['dark', '深色'], ['cappuccino', 'Cappuccino']] as const).map(([v, label]) => (
                  <button key={v} className={settings?.theme === v ? 'active' : ''} onClick={() => void save({ theme: v })}>{label}</button>
                ))}
              </div>
            </Row>
            <Row name="关闭窗口时" hint="关窗后进入托盘，Bot 继续在后台运行">
              <div className="seg">
                <button className={settings?.closeAction === 'tray' ? 'active' : ''} onClick={() => void save({ closeAction: 'tray' })}>最小化到托盘</button>
                <button className={settings?.closeAction === 'exit' ? 'active' : ''} onClick={() => void save({ closeAction: 'exit' })}>退出程序</button>
              </div>
            </Row>
          </Group>
        </>
      ) : null}

      {activeTab === '窗口' ? (
        <Group title="启动与窗口" desc="开机自启写入当前用户注册表 Run 项">
          <Row name="开机自启" hint="登录 Windows 后自动启动 NapCat Base">
            <Switch on={Boolean(settings?.autoStart)} label="开机自启"
              onChange={(v) => { void window.shellApi.setAutoStart(v).then(() => save({ autoStart: v })); }} />
          </Row>
          <Row name="托盘常驻" hint="关闭窗口后程序驻留托盘，可从托盘菜单显示">
            <span className="chip chip-ok">已启用</span>
          </Row>
          <Row name="单实例锁" hint="重复启动会聚焦已有窗口">
            <span className="chip chip-ok">已启用</span>
          </Row>
        </Group>
      ) : null}

      {activeTab === '运行' ? (
        <>
          <Group title="端口" desc="端口起点只是发现提示，真实端口始终来自实例探活">
            <Row name="WebUI 端口起点提示" hint="按实例显式端口 → config/webui.json → 连续 100 个端口特征探测">
              <input className="input" style={{ width: 120 }} value={port} onChange={(e) => setPort(e.target.value)} />
              <button className="btn" onClick={() => void save({ portStartHint: Number(port) || 6099 })}>保存</button>
            </Row>
          </Group>
          <Group title="自动发现" desc="限定扫描范围，避免遍历整盘">
            <Row name="搜索根目录" hint="每行一个目录；非系统盘运行时可在此添加盘符根目录">
              <textarea className="textarea" style={{ width: 420, minHeight: 90 }} value={roots} onChange={(e) => setRoots(e.target.value)} />
            </Row>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 10 }}>
              <button className="btn" onClick={() => void window.shellApi.browsePath('directory', '添加搜索根目录')
                .then((p) => { if (p) setRoots((r) => `${r}${r ? '\n' : ''}${p}`); })}>添加目录…</button>
              <button className="btn btn-primary" onClick={() => void save({ searchRoots: roots.split('\n').map((s) => s.trim()).filter(Boolean) })}>保存</button>
            </div>
          </Group>
          <Group title="探测节奏" desc="状态簇 1.5s 轮询；进程探测失败时保留上次结果，不会误报停止">
            <Row name="状态轮询" hint="进程 / WebUI / 接入点 / 选号四格">
              <span className="chip">1.5 秒</span>
            </Row>
          </Group>
        </>
      ) : null}

      {activeTab === '监控' ? (
        <Group title="资源监控" desc="概览页的 CPU / RAM 曲线来自外壳采样">
          <Row name="采样间隔"><span className="chip">2 秒</span></Row>
          <Row name="保留点数"><span className="chip">90 点 · 约 3 分钟</span></Row>
          <Row name="宿主信息"><span className="tiny faint mono">{info?.platform ?? '—'}</span></Row>
        </Group>
      ) : null}

      {activeTab === '更新' ? (
        <>
          <Group title="组件与更新" desc="来源按优先级三级：本地包目录 → 自定义源 → GitHub Release。前两级由你决定，GitHub 只作兜底。">
            <Row name="本地包目录" hint="优先级最高：目录里放了 napcat-shell-*.zip，就直接用它，连不上 GitHub 也能装">
              <input className="input" style={{ width: 300 }} value={updDir} placeholder="例如 D://packages"
                onChange={(e) => setUpdDir(e.target.value)} />
              <button className="btn" onClick={() => void window.shellApi.browsePath('directory', '选择本地包目录')
                .then((p) => { if (p) setUpdDir(p); })}>浏览</button>
            </Row>
            <Row name="自定义更新源" hint="优先级第二：可用 {id} 占位，例如 https://mirror.example.com/napcat/{id}.zip">
              <input className="input" style={{ width: 300 }} value={updUrl} placeholder="https://mirror.example.com/{id}.zip"
                onChange={(e) => setUpdUrl(e.target.value)} />
            </Row>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 10 }}>
              <button className="btn btn-primary" onClick={() => void saveUpdateSettings()}>保存来源设置</button>
            </div>
          </Group>

          <Group title="本地包扫描结果" desc="只读扫描：证明「这个目录里到底有没有能用的包」，不移动文件">
            <Row name="目录">
              <span className="mono tiny">{scan?.dir || '未设置'}</span>
              {scan?.dir ? (
                <button className="btn btn-sm" onClick={() => void window.shellApi.componentOpenPath(scan.dir)}>打开</button>
              ) : null}
            </Row>
            <Row name="状态">
              <span className={`chip${scan?.exists ? ' chip-ok' : ''}`}>
                {!scan?.dir ? '未设置' : scan.exists ? '目录存在' : '目录不存在'}
              </span>
            </Row>
            <Row name="可用压缩包" hint="按文件名匹配（napcat / snowcat / snowluma / qq）">
              <span className="tiny faint">
                {!scan || scan.files.length === 0 ? '目录里没有 zip' : `${scan.files.length} 个：${scan.files.map((f) => f.name).join('、')}`}
              </span>
            </Row>
          </Group>

          <Group title="检查更新" desc="点一次就按三级顺序探一遍，结果如实显示走的是哪一级">
            <Row name="上次检查">
              <span className="chip">{upd?.lastCheckAt ? fmtTime(upd.lastCheckAt) : '从未检查'}</span>
              <button className="btn btn-sm" disabled={checking} onClick={() => void checkUpdates()}>
                {checking ? '检查中…' : '检查更新'}
              </button>
            </Row>
            {srcInfo ? (
              <Row name="当前来源">
                <div style={{ maxWidth: 460 }}>
                  <div className="small">{srcInfo.label}{srcInfo.available ? '' : ' · 不可用'}</div>
                  <div className="tiny faint" style={{ marginTop: 3, wordBreak: 'break-all' }}>
                    {srcInfo.available ? srcInfo.detail : (srcInfo.reason ?? '未知原因')}
                  </div>
                </div>
              </Row>
            ) : null}
            <Row name="本地包 / 直链安装">
              <button className="btn btn-sm" onClick={() => onGo('components')}>去组件页</button>
            </Row>
          </Group>

          <Group title="应用自身更新"
            desc="更新的是 SnowCatQQ Desktop 自己（替换 app.asar）。需要一个更新源：GitHub 仓库 owner/repo，或一个 JSON 清单地址。">
            <Row name="当前版本">
              <span className="chip">{appCheck?.current ?? '—'}</span>
            </Row>
            {msiInstalled ? (
              <Row name="安装包实例" hint="本机是通过安装包安装的 —— 应用内自更新会破坏 Windows Installer 的文件校验，已停用；请下载新的安装包升级。">
                <span className="chip chip-warn">已停用应用内自更新</span>
              </Row>
            ) : null}
            <Row name="更新源 · GitHub 仓库" hint="写法 owner/repo，取该仓库最新 Release 里匹配 win-x64 的 .asar / .zip">
              <input className="input" style={{ width: 260 }} value={appSrc.repo}
                placeholder="例如 SupaBase-023/snowcatqq-desktop"
                onChange={(e) => setAppSrc({ ...appSrc, repo: e.target.value })} />
            </Row>
            <Row name="更新源 · 自定义清单" hint="优先级高于 GitHub。JSON 里要有 version 与 url（可选 sha256 / notes）">
              <input className="input" style={{ width: 260 }} value={appSrc.manifestUrl}
                placeholder="https://…/update.json"
                onChange={(e) => setAppSrc({ ...appSrc, manifestUrl: e.target.value })} />
            </Row>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 10 }}>
              <button className="btn" onClick={() => void saveAppSource()}>保存更新源</button>
              <button className="btn btn-primary" disabled={appChecking} onClick={() => void checkAppUpdate()}>
                {appChecking ? '检查中…' : '检查应用更新'}
              </button>
            </div>
            {appCheck?.ok && appCheck.latest && appCheck.current !== appCheck.latest ? (
              <Row name="可更新">
                <div style={{ maxWidth: 460 }}>
                  <div className="small">发现新版本 {appCheck.latest}
                    {appCheck.size ? `（${(appCheck.size / 1024 / 1024).toFixed(1)} MB）` : ''}</div>
                  {appCheck.notes ? (
                    <div className="tiny faint" style={{ marginTop: 4, whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto' }}>
                      {appCheck.notes.slice(0, 600)}
                    </div>
                  ) : null}
                  {appProgress ? (
                    <div className="tiny faint" style={{ marginTop: 4 }}>
                      {appBusy || '下载'} {appProgress.percent}%{appProgress.message ? ` · ${appProgress.message}` : ''}
                    </div>
                  ) : null}
                </div>
                <button className="btn btn-primary" disabled={appBusy !== ''} onClick={() => void downloadAndInstall()}>
                  {appBusy || '下载并安装'}
                </button>
              </Row>
            ) : null}
            {appCheck?.ok && appCheck.current === appCheck.latest ? (
              <Row name="状态"><span className="chip chip-ok">已是最新版本</span></Row>
            ) : null}
            {appCheck && !appCheck.ok ? (
              <Row name="检查结果"><span className="tiny faint">{appCheck.reason}</span></Row>
            ) : null}
          </Group>
        </>
      ) : null}

      {activeTab === '通知' ? (
        <Group title="通知" desc="实例离线、组件异常与任务失败会写入通知">
          <Row name="桌面通知" hint="系统级提示，需要系统允许通知">
            <Switch on={Boolean(settings?.notificationsEnabled)}
              onChange={(v) => void save({ notificationsEnabled: v })} label="桌面通知" />
          </Row>
          <Row name="后台接收" hint="关掉窗口也持续订阅内核消息流；未读数会显示在标题栏与托盘图标旁">
            <Switch on={Boolean(settings?.chatBackgroundReceive)}
              onChange={(v) => void toggleBackground(v)} label="后台接收" />
          </Row>
          <Row name="防撤回" hint="别人撤回消息时，本地已收到的原文会保留下来（默认关闭）">
            <Switch on={Boolean(settings?.chatAntiRecall)}
              onChange={(v) => void toggleAntiRecall(v)} label="防撤回" />
          </Row>
          <Row name="离线提示" hint="内核或 WebUI 连接断开时提示">
            <span className="chip chip-ok">已启用</span>
          </Row>
        </Group>
      ) : null}

      {activeTab === 'AI 调用' ? (
        <McpPanel onToast={onToast} />
      ) : null}
      {activeTab === '掉线监控' ? (
        <LocalWatchPanel onToast={onToast} />
      ) : null}
      {activeTab === '凭据' ? (
        <SecretPanel onToast={onToast} />
      ) : null}
      {activeTab === '引导' ? (
        <OnboardingPanel onToast={onToast} onOpenOnboarding={onOpenOnboarding} />
      ) : null}
      {activeTab === '日志' ? (
        <Group title="日志" desc="外壳日志与内核启动日志分开保存">
          <Row name="打开日志目录">
            <button className="btn" onClick={() => void window.shellApi.openFolder('logs')}>打开目录</button>
          </Row>
          <Row name="清空会话日志">
            <button className="btn" onClick={() => void window.shellApi.clearLogs().then(() => onToast('日志已清空', 'ok'))}>清空</button>
          </Row>
          <div className="log-box" style={{ marginTop: 10, height: 260 }}>
            {logs.slice(-80).map((l) => (
              <div key={l.id} className={`log-line ${l.level === 'ERROR' ? 'err' : l.level === 'WARN' ? 'warn' : ''}`}>
                <span className="t">{l.time}</span> {l.text}
              </div>
            ))}
          </div>
        </Group>
      ) : null}

      {activeTab === '数据' ? (
        <Group title="数据与目录" desc="配置与任务数据保存在用户目录，全部 UTF-8 无 BOM">
          <Row name="应用数据目录"><span className="mono tiny">{info?.dataDir ?? '—'}</span><button className="btn btn-sm" onClick={() => void window.shellApi.openFolder('userData')}>打开</button></Row>
          <Row name="实例与配置" hint="config.json：设置、实例、Profile">
            <button className="btn btn-sm" onClick={() => void window.shellApi.openFolder('userData')}>查看</button>
          </Row>
          <Row name="任务队列" hint="tasks.json：跨页面任务记录">
            <button className="btn btn-sm" onClick={() => onGo('tasks')}>去任务页</button>
          </Row>
        </Group>
      ) : null}

      {activeTab === '数据' ? (
        <>
          <Group
            title="配置包导出 / 导入"
            desc="把「Bot 档案 / 远端档案 / OneBot 接入点 / 应用端框架实例」打包成一个 ZIP，换机器或备份时用。导入会先给你看冲突，再由你决定怎么处理。"
          >
            <Row
              name="导出配置包"
              hint="只带走配置，不带运行时本体（QQ / 内核要另装）、不带聊天记录。token 与密码会被清空 —— 这是有意的，写进 ZIP 等于把凭据散落到各处。"
            >
              <button
                className="btn btn-sm"
                disabled={bundleBusy}
                onClick={() => {
                  setBundleBusy(true);
                  setBundleExport(null);
                  void window.shellApi
                    .configExport('')
                    .then((r) => {
                      setBundleExport(r);
                      if (r.ok) onToast(`已导出配置包：${r.exportPath ?? ''}`, 'ok');
                      else onToast(r.reason ?? '导出失败', 'err');
                    })
                    .catch((e: Error) => onToast(`导出失败：${e.message}`, 'err'))
                    .finally(() => setBundleBusy(false));
                }}
              >
                导出
              </button>
            </Row>
            <Row name="导入配置包" hint="先预览冲突，再执行。执行前会自动备份本机的现有配置。">
              <button
                className="btn btn-sm"
                disabled={bundleBusy}
                onClick={() => {
                  setBundleBusy(true);
                  setBundlePreview(null);
                  setBundleResult(null);
                  void window.shellApi
                    .browsePath('file', '选择配置包（.zip）')
                    .then((p) => {
                      if (!p) return null;
                      setBundleZip(p);
                      return window.shellApi.configImportPreview(p);
                    })
                    .then((pv) => {
                      if (!pv) return;
                      setBundlePreview(pv);
                      if (!pv.ok) onToast(pv.reason ?? '无法读取配置包', 'err');
                    })
                    .catch((e: Error) => onToast(`读取失败：${e.message}`, 'err'))
                    .finally(() => setBundleBusy(false));
                }}
              >
                选择并预览
              </button>
            </Row>
            {bundleExport?.ok && bundleExport.manifest ? (
              <Row name="上次导出" hint={`${bundleExport.bytes ?? 0} 字节 · ${bundleExport.exportPath ?? ''}`}>
                <span className="tiny faint">
                  Bot {bundleExport.manifest.counts.bots} · 远端 {bundleExport.manifest.counts.remotes} · 接入点{' '}
                  {bundleExport.manifest.counts.endpoints} · 框架 {bundleExport.manifest.counts.frameworks}
                </span>
              </Row>
            ) : null}            {bundleExport?.manifest?.redacted?.length ? (
              <Row name="已清空的机密" hint="这些字段没有写进包里（导入后需要自己重新设置）">
                <span className="tiny faint mono">{bundleExport.manifest.redacted.join('、')}</span>
              </Row>
            ) : null}
          </Group>

          {bundlePreview ? (
            <Group
              title="导入预览"
              desc={bundlePreview.ok
                ? `包里有 Bot ${bundlePreview.counts?.bots ?? 0} / 远端 ${bundlePreview.counts?.remotes ?? 0} / 接入点 ${bundlePreview.counts?.endpoints ?? 0} / 框架 ${bundlePreview.counts?.frameworks ?? 0}`
                  + ` / 框架连接 ${bundlePreview.counts?.frameworkConnections ?? 0} / 前端偏好 ${bundlePreview.counts?.frontendPrefs ?? 0}`
                : '这个文件读不出配置内容'}
            >
              {bundlePreview.conflicts.length > 0 ? (
                <>
                  <Row name="冲突" hint="与本机已有记录重复。选一种处理方式：">
                    <span className="row" style={{ gap: 6 }}>
                      {(['skip', 'overwrite', 'rename'] as ConfigImportStrategy[]).map((s) => (
                        <button
                          key={s}
                          className={`btn btn-sm${bundleStrategy === s ? ' btn-primary' : ''}`}
                          onClick={() => setBundleStrategy(s)}
                        >
                          {s === 'skip' ? '跳过冲突' : s === 'overwrite' ? '覆盖' : '改名'}
                        </button>
                      ))}
                    </span>
                  </Row>
                  <div style={{ padding: '4px 0 10px' }}>
                    {bundlePreview.conflicts.map((c, i) => (
                      <div className="tiny" key={`${c.section}-${c.incomingId}-${i}`} style={{ padding: '3px 0' }}>
                        <span className="chip chip-warn">{c.section}</span> {c.detail}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <Row name="冲突"><span className="chip chip-ok">无冲突</span></Row>
              )}
              {/* P2-15：前端偏好是低风险冲突（改坏了也只是界面状态），只提示不阻止 */}
              {bundlePreview.frontendPrefConflicts && bundlePreview.frontendPrefConflicts.length > 0 ? (
                <div className="tiny faint" style={{ padding: '4px 0 10px' }}>
                  前端偏好有 {bundlePreview.frontendPrefConflicts.length} 项与本机不同
                  （{bundlePreview.frontendPrefConflicts.join('、')}），导入时会按上面选的方式处理。
                </div>
              ) : null}
              <Row name="执行">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={!bundlePreview.ok || bundleBusy}
                  onClick={() => {
                    setBundleBusy(true);
                    void window.shellApi
                      .configImportApply(bundleZip, bundleStrategy)
                      .then((r) => {
                        setBundleResult(r);
                        if (r.ok) {
                          const imp = r.imported;
                          onToast(
                            `已导入：Bot ${imp.bots} / 远端 ${imp.remotes} / 框架 ${imp.frameworks} / 接入点 ${imp.endpoints}`
                            + ` / 框架连接 ${imp.frameworkConnections ?? 0} / 前端偏好 ${imp.frontendPrefs ?? 0}`,
                            'ok'
                          );
                        } else {
                          onToast(r.reason ?? '导入失败', 'err');
                        }
                      })
                      .catch((e: Error) => onToast(`导入失败：${e.message}`, 'err'))
                      .finally(() => setBundleBusy(false));
                  }}
                >
                  执行导入
                </button>
              </Row>
              {bundleResult ? (
                <div style={{ padding: '4px 0 0' }}>
                  {bundleResult.notes.map((n, i) => (
                    <div className="tiny faint" key={i} style={{ padding: '2px 0' }}>{n}</div>
                  ))}
                </div>
              ) : null}
            </Group>
          ) : null}
        </>
      ) : null}

      {activeTab === '关于' ? (
        <Group title="关于 SnowCatQQ Desktop">
          <Row name="版本"><span className="mono">v{info?.version ?? '—'}</span></Row>
          <Row name="运行环境"><span className="tiny faint mono">Electron {info?.electron} · Chromium {info?.chrome} · Node {info?.node}</span></Row>
          <Row name="当前 Bot"><span className="tiny faint">{status?.instances.find((i) => i.id === status.activeInstanceId)?.name ?? '还没有 Bot 档案'}</span></Row>
          <Row name="上游项目">
            <button className="btn btn-sm" onClick={() => void window.shellApi.openExternal('https://github.com/NapNeko/NapCatQQ')}>NapCatQQ</button>
          </Row>
          <Row name="最近事件"><span className="tiny faint">{logs.length ? fmtTime(Date.now()) : '—'}</span></Row>
        </Group>
      ) : null}

      {activeTab === '关于' ? (
        <Group title="新手常见问题" desc="最短路径跑通；遇到问题先看这里">
          <Row name="启动按钮是灰的" hint="实例的 Shell 目录或入口文件失效。到机器人页点齿轮编辑，重新选目录。">
            <button className="btn btn-sm" onClick={() => onGo('bots')}>去检查</button>
          </Row>
          <Row name="WebUI 一直未就绪" hint="内核没起来或端口被占用。先看实例状态簇的「进程 / WebUI」，再点「探测端口」。">
            <span className="chip">看组件页</span>
          </Row>
          <Row name="端口冲突" hint="两个实例用了同一端口。编辑其中一个，端口留空让它自动发现。">
            <span className="chip">自动发现</span>
          </Row>
          <Row name="鉴权失败 / 401" hint="内核 token 变了。外壳每次进入 WebUI 都动态读取，仍失败就点「重试鉴权」。">
            <span className="chip">自动重试</span>
          </Row>
          <Row name="中文路径乱码" hint="所有配置按 UTF-8 无 BOM 读写；不要用旧版 PowerShell 直接改配置文件。">
            <span className="chip chip-ok">已规避</span>
          </Row>
        </Group>
      ) : null}
    </div>
  );
}
