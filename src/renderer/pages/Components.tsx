import { useCallback, useEffect, useState } from 'react';
import type {
  AppFrameworkId, AppFrameworkInstance, AppFrameworkInstanceRecord, AppInfo, ComponentInstallInput,
  ComponentProgress, ComponentSource, CompatOverview,
  InstanceView, ManagedComponent, RuntimeHealth, StatusSnapshot
} from '../../shared/types';
import { Card, Chip, Dot, Icon, Modal, PageHead, fmtTime } from '../ui';

interface Props {
  info: AppInfo | null;
  status: StatusSnapshot | null;
  instance: InstanceView | null;
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

const KIND_STATE: Record<string, 'ok' | 'plain' | 'warn'> = { framework: 'ok', runtime: 'ok', static: 'plain' };

function ProgressBar({ p }: { p: ComponentProgress }): JSX.Element {
  const state = p.phase === 'error' ? 'err' : p.phase === 'done' ? 'ok' : 'busy';
  return (
    <div className="comp-progress">
      <div className="comp-progress-top">
        <Dot state={state} />
        <span className="tiny strong">{p.message}</span>
        <span className="tiny faint mono" style={{ marginLeft: 'auto' }}>{p.percent}%</span>
      </div>
      <div className="comp-bar"><i style={{ width: `${Math.max(3, p.percent)}%` }} data-error={p.phase === 'error' ? '1' : undefined} /></div>
    </div>
  );
}

interface RowProps {
  item: ManagedComponent;
  source?: ComponentSource;
  progress?: ComponentProgress;
  onInstall: () => void;
  onUninstall: () => void;
  onRestore: () => void;
  onCheck: () => void;
  onOpen: () => void;
  /** 直接用探测到的本地包安装（走 {kind:'archive', path}） */
  onQuickLocal: (path: string) => void;
  /** 从网络源（GitHub 源码包 / 直链）直接下载安装 */
  onDownloadInstall: (source: ComponentSource) => void;
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

function CompRow({
  item, source, progress, onInstall, onUninstall, onRestore, onCheck, onOpen, onQuickLocal, onDownloadInstall, onToast
}: RowProps): JSX.Element {
  const [pending, setPending] = useState<null | 'uninstall' | 'restore'>(null);
  const busy = progress && (progress.phase !== 'done' && progress.phase !== 'error');

  return (
    <Card className="comp-card">
      <div className="spread" style={{ alignItems: 'flex-start', gap: 16 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="row" style={{ gap: 8 }}>
            <span className="name">{item.name}</span>
            <Chip kind={item.installed ? KIND_STATE[item.kind] ?? 'ok' : 'plain'}>
              <Dot state={item.installed ? 'ok' : 'idle'} />
              {item.installed ? '已安装' : '未安装'}
            </Chip>
            {item.updateAvailable ? <Chip kind="warn">有更新</Chip> : null}
          </div>
          <div className="desc">{item.summary}</div>
          <div className="comp-meta mono" title={item.path}>
            {item.installed ? `版本 ${item.version || '未知'}` : '未检测到'}
            {item.sourceLabel ? ` · ${item.sourceLabel}` : ''}
            {item.installedAt ? ` · ${fmtTime(item.installedAt)}` : ''}
            {item.path ? ` · ${item.path}` : ''}
          </div>
          {item.note ? <div className="comp-note">{item.note}</div> : null}
          {source && !source.available ? (
            <div className="comp-note warn">
              自动源不可用：{source.reason ?? '未知原因'}
              {/* B3：上游没有 Release 时不能只报告失败 —— 必须给出可走的那条路 */}
              {item.installable ? (
                <div style={{ marginTop: 8 }}>
                  <button className="btn btn-sm" onClick={onInstall}>选择本地包</button>
                </div>
              ) : null}
            </div>
          ) : null}
          {source && source.available && source.detail ? (
            <div className="comp-note">
              来源：{source.label} · {source.detail}
              {source.kind === 'local' && source.sourceUrl ? (
                <div style={{ marginTop: 8 }}>
                  <button className="btn btn-sm" onClick={() => onQuickLocal(source.sourceUrl as string)}>
                    用这个本地包安装
                  </button>
                </div>
              ) : null}
              {(source.kind === 'github' || source.kind === 'url' || source.kind === 'winget') && (source.sourceUrl || source.repo || source.kind === 'winget') ? (
                <div style={{ marginTop: 8 }}>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => onDownloadInstall(source)}
                  >
                    下载并安装
                  </button>
                  <span className="tiny faint" style={{ marginLeft: 8 }}>
                    直接从 {source.label} 下载到运行时目录
                  </span>
                </div>
              ) : null}
              {source.reason ? (
                <div className="tiny faint" style={{ marginTop: 6 }}>{source.reason}</div>
              ) : null}
              {item.id === 'qq-portable' ? (
                <QqPortableNote onToast={onToast} />
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="comp-actions">
          {item.installable ? (
            <button className="btn btn-sm" disabled={Boolean(busy)} onClick={onInstall}>
              {item.installed ? '更新 / 重装' : '安装'}
            </button>
          ) : null}
          {item.kind !== 'runtime' && item.kind !== 'static' ? (
            <button className="btn btn-sm btn-ghost" onClick={onCheck} title="探测可用的安装来源">检查来源</button>
          ) : null}
          {item.removable ? (
            pending === 'uninstall' ? (
              <>
                <button className="btn btn-sm btn-danger" onClick={() => { setPending(null); onUninstall(); }}>确认卸载</button>
                <button className="btn btn-sm btn-ghost" onClick={() => setPending(null)}>取消</button>
              </>
            ) : (
              <button className="btn btn-sm btn-danger" disabled={Boolean(busy)} onClick={() => setPending('uninstall')}>卸载</button>
            )
          ) : null}
          {item.backupAvailable ? (
            pending === 'restore' ? (
              <>
                <button className="btn btn-sm btn-primary" onClick={() => { setPending(null); onRestore(); }}>确认回滚</button>
                <button className="btn btn-sm btn-ghost" onClick={() => setPending(null)}>取消</button>
              </>
            ) : (
              <button className="btn btn-sm" disabled={Boolean(busy)} title="把安装时被覆盖的文件放回去，回到安装前"
                onClick={() => setPending('restore')}>回滚</button>
            )
          ) : null}
          {item.path && item.installed ? (
            <button className="btn btn-sm btn-ghost" onClick={onOpen}>打开目录</button>
          ) : null}
          {item.id === 'qq' ? (
            <button className="btn btn-sm btn-ghost" onClick={() => onToast('QQ 由系统安装器管理：设置 → 应用 → 已安装的应用 中卸载', 'info')}>
              卸载说明
            </button>
          ) : null}
        </div>
      </div>

      {progress ? <ProgressBar p={progress} /> : null}
    </Card>
  );
}

/**
 * QQ 便携运行时卡片上的官方信息条。
 *
 * 官方 CDN（qqdl.gtimg.cn）对**脚本下载**返回 403，所以自动下载走「社区镜像里的官方安装包」；
 * 官方直链仍然如实展示，用系统浏览器打开让用户自己下 —— 不假装能自动下载。
 */
function QqPortableNote({ onToast }: { onToast: Props['onToast'] }): JSX.Element {
  const api = window.shellApi;
  const [info, setInfo] = useState<{ version?: string; updateDate?: string; x64Url?: string; error?: string } | null>(null);

  useEffect(() => {
    void api.componentQqOfficial().then(setInfo).catch(() => setInfo({ error: '取不到官方版本信息' }));
  }, [api]);

  const open = async (): Promise<void> => {
    if (!info?.x64Url) {
      onToast(info?.error ?? '取不到官方下载地址', 'err');
      return;
    }
    await api.openExternal(info.x64Url);
    onToast('已在浏览器打开官方下载页（下载完回到这里选这个安装包即可）', 'info');
  };

  return (
    <div className="tiny faint" style={{ marginTop: 8 }}>
      {info?.error ? `官方版本信息：${info.error}` : `官方最新版本：${info?.version ?? '未知'}${info?.updateDate ? `（${info.updateDate}）` : ''}`}
      <span style={{ marginLeft: 8 }}>
        · 官方 CDN 对脚本下载返回 403，自动下载走社区镜像（同名同版本的官方安装包）
      </span>
      <div style={{ marginTop: 6 }}>
        <button className="btn btn-sm btn-ghost" onClick={() => void open()}>用浏览器打开官方下载页</button>
      </div>
    </div>
  );
}

/**
 * 应用端框架卡片（P2-1）：扫描目录里的框架实例，一键把某只 Bot 的 OneBot 连接对接上去。
 *
 * 「一键对接」会同时做两件事：内核侧在 onebot11 配置里加好接入点，框架侧把地址写进框架配置。
 * 两边都要重启才生效，所以提示里会说清楚。
 */
function AppFrameworkCard({
  defaultRoot, onToast
}: { defaultRoot: string; onToast: Props['onToast'] }): JSX.Element {
  const api = window.shellApi;
  const [scanRoot, setScanRoot] = useState(defaultRoot);
  const [list, setList] = useState<AppFrameworkInstance[]>([]);
  const [scanning, setScanning] = useState(false);
  const [bots, setBots] = useState<Array<{ id: string; name: string; uin: string }>>([]);
  const [botId, setBotId] = useState('');
  const [busy, setBusy] = useState('');
  const [runtime, setRuntime] = useState<Record<string, { ok: boolean; hint?: string }>>({});

  useEffect(() => { setScanRoot((cur) => cur || defaultRoot); }, [defaultRoot]);
  useEffect(() => {
    void api.botsList().then((list2) => {
      setBots(list2.map((b) => ({ id: b.id, name: b.name, uin: b.uin })));
      setBotId((cur) => cur || list2[0]?.id || '');
    }).catch(() => undefined);
  }, [api]);

  const scan = async (): Promise<void> => {
    if (!scanRoot.trim()) { onToast('先填应用端框架所在目录', 'info'); return; }
    setScanning(true);
    try {
      const found = await api.appFrameworksScan(scanRoot.trim());
      setList(found);
      const checks: Record<string, { ok: boolean; hint?: string }> = {};
      for (const inst of found) {
        try {
          const r = await api.appFrameworkRuntimeCheck(inst.root, inst.framework);
          checks[inst.id] = { ok: r.ok, hint: r.hint };
        } catch { /* 体检失败不阻断 */ }
      }
      setRuntime(checks);
      onToast(found.length > 0 ? `找到 ${found.length} 个框架实例` : '这个目录里没认出应用端框架', found.length > 0 ? 'ok' : 'info');
    } catch (e) {
      onToast(`扫描失败：${(e as Error).message}`, 'err');
    } finally {
      setScanning(false);
    }
  };

  const connect = async (inst: AppFrameworkInstance): Promise<void> => {
    if (!botId) { onToast('先选一只 Bot', 'info'); return; }
    setBusy(inst.id);
    try {
      const r = await api.appFrameworkConnect(botId, inst.id);
      if (r.ok) {
        onToast(`已对接：${r.kernel ?? ''}${r.framework ? `；${r.framework}` : ''}`, 'ok');
      } else {
        onToast(r.reason ?? '对接失败', 'err');
      }
      if (r.manual) {
        onToast(`请手动改 ${r.manual.file}：${r.manual.snippet}`, 'info');
      }
    } catch (e) {
      onToast(`对接失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  return (
    <Card className="comp-compat" style={{ marginTop: 14 }}>
      <div className="section-head" style={{ marginBottom: 10 }}>
        <span className="section-bar" />
        <span className="section-title">应用端框架</span>
        <span className="tiny faint" style={{ marginLeft: 'auto' }}>
          NoneBot2 / AstrBot / MaiBot / Karin / Koishi / 云崽 · 一键对接 OneBot
        </span>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input
          className="input mono"
          value={scanRoot}
          onChange={(e) => setScanRoot(e.target.value)}
          placeholder="应用端框架所在目录（会看它的下一层子目录）"
          style={{ minWidth: 320, flex: 1 }}
        />
        {bots.length > 0 ? (
          <select className="select" value={botId} onChange={(e) => setBotId(e.target.value)} style={{ minWidth: 180 }}>
            {bots.map((b) => <option key={b.id} value={b.id}>{b.name} · {b.uin}</option>)}
          </select>
        ) : null}
        <button className="btn btn-sm" onClick={() => void scan()} disabled={scanning}>
          {scanning ? '扫描中…' : '扫描框架'}
        </button>
      </div>

      {list.length > 0 ? (
        <div style={{ marginTop: 10 }}>
          {list.map((inst) => (
            <div key={inst.id} className="compat-row" style={{ marginTop: 6 }}>
              <span className="strong" style={{ minWidth: 130 }}>{inst.name}</span>
              <Chip kind={inst.writable ? 'ok' : 'plain'}>
                <Dot state={inst.writable ? 'ok' : 'idle'} />
                {inst.writable ? '可自动对接' : '需手动填'}
              </Chip>
              {runtime[inst.id] && !runtime[inst.id].ok ? (
                <Chip kind="warn"><Dot state="warn" />环境未就绪</Chip>
              ) : null}
              <span className="tiny faint" style={{ flex: 1, minWidth: 160 }}>
                {inst.root}
                {inst.current?.url ? ` · 已连 ${inst.current.url}` : ''}
                {inst.current?.port ? ` · 已监听 ${inst.current.port}` : ''}
                {inst.reason ? ` · ${inst.reason}` : ''}
              </span>
              <button className="btn btn-sm btn-primary" disabled={Boolean(busy)} onClick={() => void connect(inst)}>
                {busy === inst.id ? '对接中…' : '一键对接'}
              </button>
            </div>
          ))}
          <div className="tiny faint" style={{ marginTop: 8 }}>
            对接会同时改两处：内核的 onebot11 接入点与框架自己的配置；改完**两边都要重启**才生效。
          </div>
        </div>
      ) : null}
    </Card>
  );
}

/**
 * 应用端框架**实例管理**卡片（P2-1）：新建 / 导入 / 启停 / 看日志。
 *
 * 与上面「应用端框架」卡的区别：那张卡管的是「找到目录并对接」，
 * 这张卡管的是「把框架实例当进程一样管起来」——启停和日志都归底座。
 */
const FW_CHOICES: Array<{ id: AppFrameworkId; name: string }> = [
  { id: 'nonebot2', name: 'NoneBot2' },
  { id: 'astrbot', name: 'AstrBot' },
  { id: 'maibot', name: 'MaiBot' },
  { id: 'karin', name: 'Karin' },
  { id: 'koishi', name: 'Koishi' },
  { id: 'yunzai', name: '云崽' },
  { id: 'neobot', name: 'Neobot' }
];

function stateChip(state: AppFrameworkInstanceRecord['state']): JSX.Element {
  if (state === 'running') return <Chip kind="ok"><Dot state="ok" />运行中</Chip>;
  if (state === 'starting') return <Chip kind="plain"><Dot state="busy" />启动中</Chip>;
  if (state === 'error') return <Chip kind="warn"><Dot state="err" />异常</Chip>;
  return <Chip kind="plain"><Dot state="idle" />已停止</Chip>;
}

function AppFrameworkInstanceCard({
  defaultRoot, onToast
}: { defaultRoot: string; onToast: Props['onToast'] }): JSX.Element {
  const api = window.shellApi;
  const [items, setItems] = useState<AppFrameworkInstanceRecord[]>([]);
  const [framework, setFramework] = useState<AppFrameworkId>('nonebot2');
  const [name, setName] = useState('');
  const [parentDir, setParentDir] = useState(defaultRoot);
  const [importDir, setImportDir] = useState('');
  const [busy, setBusy] = useState('');
  const [logFor, setLogFor] = useState('');
  const [logText, setLogText] = useState('');

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setItems(await api.appFrameworkInstancesList());
    } catch { /* 读不到就保持空列表 */ }
  }, [api]);

  useEffect(() => { setParentDir((cur) => cur || defaultRoot); }, [defaultRoot]);
  useEffect(() => { void refresh(); }, [refresh]);

  const create = async (): Promise<void> => {
    if (!name.trim()) { onToast('给实例起个名字', 'info'); return; }
    if (!parentDir.trim()) { onToast('填一下实例要建在哪个目录', 'info'); return; }
    setBusy('create');
    try {
      const r = await api.appFrameworkInstanceCreate({ framework, name: name.trim(), parentDir: parentDir.trim() });
      if (r.ok) {
        onToast(`已创建：${r.instance?.root ?? ''}（依赖要自己装，见下方提示）`, 'ok');
        setName('');
        await refresh();
      } else {
        onToast(r.reason ?? '创建失败', 'err');
      }
    } catch (e) {
      onToast(`创建失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  const doImport = async (): Promise<void> => {
    if (!importDir.trim()) { onToast('填要导入的目录', 'info'); return; }
    setBusy('import');
    try {
      const r = await api.appFrameworkInstanceImport(importDir.trim());
      if (r.ok) {
        onToast(`已登记：${r.instance?.name ?? ''}`, 'ok');
        setImportDir('');
        await refresh();
      } else {
        onToast(r.reason ?? '导入失败', 'err');
      }
    } catch (e) {
      onToast(`导入失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  const toggle = async (rec: AppFrameworkInstanceRecord): Promise<void> => {
    setBusy(rec.id);
    try {
      const running = rec.state === 'running' || rec.state === 'starting';
      const r = running
        ? await api.appFrameworkInstanceStop(rec.id)
        : await api.appFrameworkInstanceStart(rec.id);
      if (!r.ok) onToast(r.reason ?? '操作失败', 'err');
      else onToast(running ? '已停止' : '已启动', 'ok');
      await refresh();
    } catch (e) {
      onToast(`操作失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  const remove = async (rec: AppFrameworkInstanceRecord): Promise<void> => {
    setBusy(rec.id);
    try {
      const r = await api.appFrameworkInstanceRemove(rec.id);
      if (r.ok) {
        onToast('已从列表移除（目录和文件都保留）', 'ok');
        if (logFor === rec.id) { setLogFor(''); setLogText(''); }
        await refresh();
      } else {
        onToast(r.reason ?? '移除失败', 'err');
      }
    } catch (e) {
      onToast(`移除失败：${(e as Error).message}`, 'err');
    } finally {
      setBusy('');
    }
  };

  const showLog = async (rec: AppFrameworkInstanceRecord): Promise<void> => {
    setLogFor(rec.id);
    setBusy(rec.id);
    try {
      const r = await api.appFrameworkInstanceLog(rec.id, 300);
      setLogText(r.text);
    } catch (e) {
      setLogText(`读日志失败：${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  return (
    <Card className="comp-compat" style={{ marginTop: 14 }}>
      <div className="section-head" style={{ marginBottom: 10 }}>
        <span className="section-bar" />
        <span className="section-title">框架实例管理</span>
        <span className="tiny faint" style={{ marginLeft: 'auto' }}>
          新建 / 导入 / 启停 / 日志
        </span>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select className="select" value={framework} onChange={(e) => setFramework(e.target.value as AppFrameworkId)} style={{ minWidth: 150 }}>
          {FW_CHOICES.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <input
          className="input" value={name} onChange={(e) => setName(e.target.value)}
          placeholder="实例名（如 my-bot）" style={{ minWidth: 170 }}
        />
        <input
          className="input mono" value={parentDir} onChange={(e) => setParentDir(e.target.value)}
          placeholder="建在哪个目录下" style={{ minWidth: 260, flex: 1 }}
        />
        <button className="btn btn-sm btn-primary" onClick={() => void create()} disabled={busy === 'create'}>
          {busy === 'create' ? '创建中…' : '新建实例'}
        </button>
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <input
          className="input mono" value={importDir} onChange={(e) => setImportDir(e.target.value)}
          placeholder="导入已有框架目录（绝对路径）" style={{ minWidth: 320, flex: 1 }}
        />
        <button className="btn btn-sm" onClick={() => void doImport()} disabled={busy === 'import'}>
          {busy === 'import' ? '导入中…' : '导入目录'}
        </button>
      </div>

      {items.length > 0 ? (
        <div style={{ marginTop: 12 }}>
          {items.map((rec) => (
            <div key={rec.id} className="compat-row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
              {stateChip(rec.state)}
              <span className="strong" style={{ minWidth: 130 }}>{rec.name}</span>
              <Chip kind="plain">{FW_CHOICES.find((f) => f.id === rec.framework)?.name ?? rec.framework}</Chip>
              <span className="tiny faint mono" style={{ flex: 1, minWidth: 200 }}>{rec.root}</span>
              {rec.pid ? <span className="tiny faint mono">pid {rec.pid}</span> : null}
              <button
                className="btn btn-sm"
                disabled={Boolean(busy)}
                onClick={() => void toggle(rec)}
              >
                {busy === rec.id ? '处理中…' : (rec.state === 'running' || rec.state === 'starting' ? '停止' : '启动')}
              </button>
              <button className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void showLog(rec)}>日志</button>
              <button className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void remove(rec)}>移除</button>
              {rec.lastError ? (
                <span className="tiny" style={{ color: 'var(--danger)' }}>{rec.lastError}</span>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="tiny faint" style={{ marginTop: 10 }}>
          还没有登记过实例。可以「新建实例」生成骨架，或「导入目录」登记一个已有的框架项目。
        </div>
      )}

      {logFor ? (
        <div style={{ marginTop: 10 }}>
          <div className="tiny faint" style={{ marginBottom: 4 }}>实例日志（最后 300 行）</div>
          <pre className="log-box mono" style={{ maxHeight: 260, overflow: 'auto', margin: 0 }}>{logText}</pre>
        </div>
      ) : null}

      <div className="tiny faint" style={{ marginTop: 10 }}>
        新建只生成**能识别的最小骨架**，不替你装依赖（很慢，你自己决定何时跑）。Karin / Koishi / 云崽 的配置是 YAML 或 JS，
        底座不自动改写，只会把「该填什么」显示出来让你自己贴。
      </div>
    </Card>
  );
}

interface InstallProps {
  component: ManagedComponent;
  root: string;
  onClose: () => void;
  onDone: () => void;
  onToast: Props['onToast'];
}

function InstallDialog({ component, root, onClose, onDone, onToast }: InstallProps): JSX.Element {
  const api = window.shellApi;
  const isQQ = component.id === 'qq';
  const [kind, setKind] = useState<'archive' | 'folder' | 'url'>('archive');
  const [file, setFile] = useState('');
  const [url, setUrl] = useState('');
  const [sha, setSha] = useState('');
  const [remember, setRemember] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ComponentProgress | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    void api.componentSourceGet(component.id).then((v) => setUrl(v)).catch(() => undefined);
  }, [api, component.id]);

  useEffect(() => {
    const off = api.onComponentProgress((p) => {
      if (p.componentId === component.id) setProgress(p);
    });
    return off;
  }, [api, component.id]);

  const choose = async (): Promise<void> => {
    const picked = await api.browsePath(isQQ ? 'file' : kind === 'folder' ? 'directory' : 'file',
      isQQ ? '选择 QQ 安装包（.exe / .msi）' : kind === 'folder' ? '选择已解压的组件目录' : '选择组件压缩包（.zip）');
    if (picked) setFile(picked);
  };

  const submit = async (): Promise<void> => {
    setError('');
    let source: ComponentInstallInput['source'];
    if (kind === 'url') {
      if (!url.trim()) { setError('请填写下载地址'); return; }
      source = { kind: 'url', url: url.trim(), sha256: sha.trim() || undefined };
    } else if (kind === 'folder') {
      if (!file) { setError('请选择目录'); return; }
      source = { kind: 'folder', path: file };
    } else {
      if (!file) { setError(isQQ ? '请选择 QQ 安装包' : '请选择压缩包'); return; }
      source = { kind: 'archive', path: file };
    }

    setRunning(true);
    const r = await api.componentInstall({ componentId: component.id, source, runtimeRoot: root || undefined });
    setRunning(false);
    if (r.ok) {
      if (remember && kind === 'url') await api.componentSourceSet(component.id, url.trim());
      onToast(`${component.name} 安装完成`, 'ok');
      onDone();
      onClose();
    } else {
      setError(r.reason ?? '安装失败');
      onToast(r.reason ?? '安装失败', 'err');
    }
  };

  return (
    <Modal
      title={`${component.installed ? '更新' : '安装'} · ${component.name}`}
      onClose={running ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={running}>取消</button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={running}>
            {running ? '进行中…' : '开始安装'}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="field">
          <span className="field-label">目标运行时</span>
          <span className="mono tiny">{root || '未指定（将使用当前实例的运行时）'}</span>
        </div>

        {isQQ ? (
          <div className="field">
            <span className="field-label">QQ 安装包</span>
            <div className="row">
              <input className="input mono" readOnly value={file} placeholder="选择本地 .exe / .msi" style={{ flex: 1 }} />
              <button className="btn" onClick={() => void choose()} disabled={running}>浏览…</button>
            </div>
            <span className="field-hint">静默安装（/S 或 msiexec /qn），安装完成会自动重新检测版本。</span>
          </div>
        ) : (
          <>
            <div className="row" style={{ gap: 6 }}>
              {(['archive', 'folder', 'url'] as const).map((k) => (
                <button
                  key={k}
                  className={`btn btn-sm${kind === k ? '' : ' btn-ghost'}`}
                  onClick={() => { setKind(k); setError(''); }}
                  disabled={running}
                >
                  {k === 'archive' ? '本地压缩包' : k === 'folder' ? '已解压目录' : '网络地址'}
                </button>
              ))}
            </div>

            {kind === 'url' ? (
              <>
                <div className="field">
                  <span className="field-label">下载地址</span>
                  <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/NapCat.Shell.zip" disabled={running} />
                </div>
                <div className="field">
                  <span className="field-label">SHA256（可选）</span>
                  <input className="input mono" value={sha} onChange={(e) => setSha(e.target.value)} placeholder="留空则不校验" disabled={running} />
                </div>
                <label className="row tiny faint" style={{ gap: 6 }}>
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} disabled={running} />
                  记住这个地址，下次安装预填
                </label>
              </>
            ) : (
              <div className="field">
                <span className="field-label">{kind === 'folder' ? '组件目录' : '压缩包'}</span>
                <div className="row">
                  <input className="input mono" readOnly value={file} placeholder={kind === 'folder' ? '选择包含入口文件的目录' : '选择 .zip'} style={{ flex: 1 }} />
                  <button className="btn" onClick={() => void choose()} disabled={running}>浏览…</button>
                </div>
                <span className="field-hint">
                  需要包含 {component.id === 'napcat' ? 'napcat.mjs' : component.id === 'snowcat' ? 'snowcat-boot.js + winmm.dll' : 'snowluma.mjs'}；
                  安装前会把将被覆盖的文件备份到数据目录的 component-backups。
                </span>
              </div>
            )}
          </>
        )}

        {progress ? <ProgressBar p={progress} /> : null}
        {error ? <div className="comp-note warn">{error}</div> : null}
        {running ? <div className="tiny faint">安装期间请勿关闭窗口；正在运行的 Bot 会锁住文件，如遇占用请先停止。</div> : null}
      </div>
    </Modal>
  );
}

export function ComponentsPage({ info, status, instance, onToast }: Props): JSX.Element {
  const api = window.shellApi;
  const [root, setRoot] = useState('');
  const [roots, setRoots] = useState<Array<{ path: string; label: string }>>([]);
  const [items, setItems] = useState<ManagedComponent[]>([]);
  const [sources, setSources] = useState<Record<string, ComponentSource>>({});
  const [progress, setProgress] = useState<Record<string, ComponentProgress>>({});
  const [dialog, setDialog] = useState<ManagedComponent | null>(null);
  const [loading, setLoading] = useState(true);
  /** P2-0：QQ 版本兼容矩阵 + 运行时体检 */
  const [overview, setOverview] = useState<CompatOverview | null>(null);
  const [health, setHealth] = useState<{ backend: string; data: RuntimeHealth } | null>(null);
  const [checking, setChecking] = useState(false);

  const reload = useCallback((): void => {
    setLoading(true);
    void api.componentsManaged(root || undefined)
      .then((list) => setItems(list))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [api, root]);

  useEffect(() => {
    void api.componentRoots().then((rs) => {
      setRoots(rs);
      setRoot((cur) => (cur || rs[0]?.path || instance?.shellDir || ''));
    }).catch(() => undefined);
  }, [api, instance?.shellDir]);

  useEffect(() => { reload(); }, [reload]);

  /** 运行时目录变化时重算兼容矩阵（QQ 版本从目录里读，读不到就如实说读不到）。 */
  useEffect(() => {
    setHealth(null);
    void api.compatOverview(root || undefined)
      .then(setOverview)
      .catch(() => setOverview(null));
  }, [api, root]);

  /** 对当前运行时目录做一次完整体检（注入件 / 依赖 / 接入点 / 端口）。 */
  const runHealth = async (backend: string): Promise<void> => {
    if (!root) { onToast('先选一个运行时目录', 'info'); return; }
    setChecking(true);
    try {
      const data = await api.runtimeHealthAt(root, backend as 'napcat' | 'snowcat' | 'snowluma');
      setHealth({ backend, data });
      onToast(data.overall === 'ok' ? '体检通过：全部就绪' : data.summary, data.overall === 'ok' ? 'ok' : 'info');
    } catch (e) {
      onToast(`体检失败：${(e as Error).message}`, 'err');
    } finally {
      setChecking(false);
    }
  };

  /** 一键补齐 HTTP action + SSE 接入点，并重启该 Bot 让配置生效。 */
  const [fixing, setFixing] = useState(false);
  const fixEndpoints = async (): Promise<void> => {
    if (!root) { onToast('先选一个运行时目录', 'info'); return; }
    setFixing(true);
    try {
      const r = await api.ensureEndpoints(root, true, true);
      const added = r.items.filter((i) => i.created).map((i) => `${i.kind === 'httpServers' ? 'HTTP' : 'SSE'} :${i.port}`);
      const kept = r.items.filter((i) => !i.created && !i.reason).map((i) => `${i.kind === 'httpServers' ? 'HTTP' : 'SSE'} :${i.port}`);
      if (!r.ok) {
        onToast(`补齐未完全成功：${r.reason ?? '未知原因'}`, 'err');
      } else if (added.length === 0) {
        onToast(`接入点本来就齐全${kept.length ? `（${kept.join('、')}）` : ''}，没有改动`, 'info');
      } else {
        onToast(`已补齐 ${added.join('、')}${r.restart?.reason ? `；${r.restart.reason}` : ''}`, 'ok');
      }
      await runHealth('snowcat');
    } catch (e) {
      onToast(`补齐失败：${(e as Error).message}`, 'err');
    } finally {
      setFixing(false);
    }
  };

  useEffect(() => {
    const off = api.onComponentProgress((p) => {
      setProgress((prev) => ({ ...prev, [p.componentId]: p }));
      if (p.phase === 'done' || p.phase === 'error') reload();
    });
    return off;
  }, [api, reload]);

  const check = async (id: string): Promise<void> => {
    const src = await api.componentCheck(id);
    setSources((prev) => ({ ...prev, [id]: src }));
    onToast(src.available ? `来源可用${src.latest ? ` · 最新 ${src.latest}` : ''}` : src.reason ?? '来源不可用', src.available ? 'ok' : 'info');
  };

  const uninstall = async (c: ManagedComponent): Promise<void> => {
    const r = await api.componentUninstall(c.id, root || undefined);
    if (r.ok) {
      onToast(`${c.name} 已卸载（文件已移入备份目录）`, 'ok');
      setProgress((prev) => {
        const next = { ...prev };
        delete next[c.id];
        return next;
      });
    } else {
      onToast(r.reason ?? '卸载失败', 'err');
    }
    reload();
  };

  const install = async (c: ManagedComponent): Promise<void> => {
    setDialog(c);
  };

  /**
   * 直接吃探测到的本地包（B3 第三级兜底）：source 是文件夹安装包路径，按 archive 装上。
   * 与「选择本地包」走同一条 IPC 分支，只是路径由扫描结果给出，用户不用再选一次。
   */
  const quickLocal = async (c: ManagedComponent, file: string): Promise<void> => {
    const r = await api.componentInstall({
      componentId: c.id,
      source: { kind: 'archive', path: file },
      runtimeRoot: root || undefined
    });
    onToast(r.ok ? `${c.name} 已用本地包安装` : (r.reason ?? '安装失败'), r.ok ? 'ok' : 'err');
    reload();
  };

  /** 从网络源下载并安装（GitHub 仓库文件 / 整包 zipball / 直链）。 */
  const downloadInstall = async (c: ManagedComponent, src: ComponentSource): Promise<void> => {
    onToast(`正在从网络源下载 ${c.name}…`, 'info');
    const source: ComponentInstallInput['source'] = src.repo
      ? { kind: 'repo-files', owner: src.repo.owner, repo: src.repo.repo, branch: src.repo.branch }
      : src.kind === 'winget'
        ? { kind: 'winget', version: src.latest || undefined }
        : { kind: 'url', url: src.sourceUrl ?? '' };
    const r = await api.componentInstall({
      componentId: c.id,
      source,
      runtimeRoot: root || undefined
    });
    onToast(r.ok ? `${c.name} 已从网络源安装完成` : (r.reason ?? '安装失败'), r.ok ? 'ok' : 'err');
    reload();
  };

  const restore = async (c: ManagedComponent): Promise<void> => {
    const r = await api.componentRestore(c.id, root || undefined);
    if (r.ok) {
      onToast(`${c.name} 已回滚到安装前`, 'ok');
      setProgress((prev) => { const next = { ...prev }; delete next[c.id]; return next; });
    } else {
      onToast(r.reason ?? '回滚失败', 'err');
    }
    reload();
  };

  const framework = items.filter((c) => c.kind === 'framework');
  const runtime = items.filter((c) => c.kind !== 'framework');
  const anyProgress = Object.values(progress).some((p) => p.phase !== 'done' && p.phase !== 'error');

  return (
    <div className="page">
      <PageHead
        eyebrow="COMPONENTS"
        title="组件管理"
        desc="检测并管理运行时上的 Bot 运行端与 QQ：安装、更新、卸载都留备份，不会误删手动部署的文件。"
        actions={
          <div className="row">
            <button className="btn btn-sm" onClick={() => void api.componentOpenBackup()}>备份目录</button>
            <button className="btn btn-sm" onClick={reload} disabled={loading || anyProgress}>
              <Icon name="refresh" size={15} />重新检测
            </button>
          </div>
        }
      />

      <Card className="comp-target">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <span className="tiny faint">目标运行时</span>
          {roots.length > 0 ? (
            <select className="select" value={root} onChange={(e) => setRoot(e.target.value)} style={{ minWidth: 280 }}>
              {roots.map((r) => <option key={r.path} value={r.path}>{r.label} · {r.path}</option>)}
            </select>
          ) : (
            <input
              className="input mono"
              value={root}
              onChange={(e) => setRoot(e.target.value)}
              placeholder="尚未配置运行时；到「机器人」页添加，或直接填目录"
              style={{ minWidth: 320, flex: 1 }}
            />
          )}
          <span className="tiny faint">共 {items.filter((c) => c.installed).length}/{items.length} 项已就绪</span>
        </div>
      </Card>

      <Card className="comp-compat">
        <div className="section-head" style={{ marginBottom: 10 }}>
          <span className="section-bar" />
          <span className="section-title">QQ 版本兼容矩阵 &amp; 运行时体检</span>
          <span className="tiny faint" style={{ marginLeft: 'auto' }}>
            {overview?.qq ? `检测到 QQ ${overview.qq.version}` : '未检测到 QQ 版本'}
          </span>
        </div>

        {overview?.qq ? (
          <div className="tiny faint" style={{ marginBottom: 8 }}>
            版本读自 {overview.qq.source}
            {overview.runtimeRoot ? ` · ${overview.runtimeRoot}` : ''}
          </div>
        ) : (
          <div className="tiny faint" style={{ marginBottom: 8 }}>
            这个运行时目录里没有读到 QQ 版本（找的是 versions/config.json 或 versions/&lt;版本&gt;/resources/app/package.json）。
            注入式协议端必须配一份解包好的 QQ，否则 WebUI 起不来。
          </div>
        )}

        <div className="compat-rows">
          {overview?.rows.map((row) => (
            <div key={row.backend} className="compat-row">
              <span className="strong">{row.name}</span>
              <Chip kind={row.verdict.level === 'ok' ? 'ok' : row.verdict.upstreamActive ? 'warn' : 'plain'}>
                <Dot state={row.verdict.level === 'ok' ? 'ok' : row.verdict.upstreamActive ? 'warn' : 'idle'} />
                {row.verdict.title}
              </Chip>
              <button
                className="btn btn-sm btn-ghost"
                disabled={checking || !root}
                onClick={() => void runHealth(row.backend)}
              >
                {checking && health?.backend === row.backend ? '体检中…' : '体检'}
              </button>
            </div>
          ))}
        </div>

        {overview?.rows.some((r) => r.verdict.actions.length > 0) ? (
          <div className="comp-note" style={{ marginTop: 10 }}>
            {overview.rows.filter((r) => r.verdict.actions.length > 0).map((r) => (
              <div key={r.backend} style={{ marginTop: 4 }}>
                <strong>{r.name}</strong>：{r.verdict.actions.join('；')}
              </div>
            ))}
          </div>
        ) : null}

        {health ? (
          <div className="comp-note" style={{ marginTop: 10 }}>
            <div className="strong" style={{ marginBottom: 6 }}>
              体检结果（{health.backend}）：{health.data.summary}
            </div>
            {health.data.checks.map((c) => (
              <div key={c.id} className="health-line">
                <Dot state={c.status === 'ok' ? 'ok' : c.status === 'warn' ? 'warn' : c.status === 'err' ? 'err' : 'idle'} />
                <span className="strong" style={{ minWidth: 120 }}>{c.label}</span>
                <span className="tiny">{c.detail}</span>
                {c.action ? <div className="tiny faint" style={{ marginLeft: 20 }}>→ {c.action}</div> : null}
              </div>
            ))}
            {health.data.checks.some((c) => c.id === 'action-ep' || c.id === 'sse-ep') ? (
              <div style={{ marginTop: 10 }}>
                <button className="btn btn-sm btn-primary" disabled={fixing || !root} onClick={() => void fixEndpoints()}>
                  {fixing ? '补齐中…' : '一键补齐 HTTP + SSE 接入点并重启该 Bot'}
                </button>
                <div className="tiny faint" style={{ marginTop: 6 }}>
                  只补底座自己用的这两类接入点；反向 WS（下游框架连过来）不归这里管，不会擅自添加。
                  内核只在启动时读一次 onebot11 配置，所以补完必须重启该 Bot。
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>

      <AppFrameworkCard defaultRoot={root} onToast={onToast} />
      <AppFrameworkInstanceCard defaultRoot={root} onToast={onToast} />

      <div className="section" style={{ marginTop: 14 }}>
        <div className="section-head">
          <span className="section-bar" />
          <span className="section-title">运行端</span>
          <span className="section-desc">协议端 / 运行端（NapCat / SnowCat / SnowLuma）；安装后可直接在「机器人」页选用</span>
        </div>
        <div className="stack">
          {framework.map((c) => (
            <CompRow
              key={c.id}
              item={c}
              source={sources[c.id]}
              progress={progress[c.id]}
              onInstall={() => void install(c)}
              onUninstall={() => void uninstall(c)}
              onRestore={() => void restore(c)}
              onCheck={() => void check(c.id)}
              onOpen={() => void api.componentOpenPath(c.path)}
              onQuickLocal={(p) => void quickLocal(c, p)}
        onDownloadInstall={(s) => void downloadInstall(c, s)}
              onToast={onToast}
            />
          ))}
          {framework.length === 0 ? <Card className="comp-card"><span className="tiny faint">正在检测…</span></Card> : null}
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <span className="section-bar" />
          <span className="section-title">运行时与静态资源</span>
          <span className="section-desc">QQ 由腾讯安装器管理；WebUI 静态资源随内核提供</span>
        </div>
        <div className="stack">
          {runtime.map((c) => (
            <CompRow
              key={c.id}
              item={c}
              source={sources[c.id]}
              progress={progress[c.id]}
              onInstall={() => void install(c)}
              onUninstall={() => void uninstall(c)}
              onRestore={() => void restore(c)}
              onCheck={() => void check(c.id)}
              onOpen={() => void api.componentOpenPath(c.path)}
              onQuickLocal={(p) => void quickLocal(c, p)}
        onDownloadInstall={(s) => void downloadInstall(c, s)}
              onToast={onToast}
            />
          ))}
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <span className="section-bar" />
          <span className="section-title">桌面端</span>
          <span className="section-desc">外壳自身与运行环境</span>
        </div>
        <Card className="comp-card">
          <div className="name">SnowCatQQ Desktop</div>
          <div className="desc">SnowCat 的桌面控制台：多实例、动态端口、内嵌 WebUI、任务与远端管理</div>
          <div className="comp-foot">
            <span className="comp-ver mono">
              v{info?.version ?? '—'} · Electron {info?.electron ?? '—'} · Chromium {info?.chrome?.split('.')[0] ?? '—'}
            </span>
            <div className="row">
              <button className="btn btn-sm" onClick={() => void api.openFolder('userData')}>数据目录</button>
              <button className="btn btn-sm" onClick={() => void api.openFolder('logs')}>日志目录</button>
            </div>
          </div>
        </Card>
        <Card className="comp-card" style={{ marginTop: 12 }}>
          <div className="name">系统环境</div>
          <div className="desc">
            {status?.resources ? `外壳采样：CPU ${status.resources.cpu ?? '—'}% · 内存 ${status.resources.memory ?? '—'}% · ` : ''}
            {info?.platform ?? '—'}
          </div>
          <div className="comp-foot">
            <span className="comp-ver mono">数据目录 {info?.dataDir ?? '—'}</span>
          </div>
        </Card>
      </div>

      {dialog ? (
        <InstallDialog
          component={dialog}
          root={root}
          onClose={() => setDialog(null)}
          onDone={reload}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}
