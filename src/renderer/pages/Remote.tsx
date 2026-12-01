import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  RemoteBotRecord, RemoteDeployResult, RemoteHostInfo, RemoteProfile,
  RemoteProgress, RemoteRuntimeStatus, RemoteSecret, RemoteTunnelInfo, RemoteWatchRecord
} from '../../shared/types';
import { Card, Chip, Empty, Icon, Modal, PageHead } from '../ui';

interface Props {
  remotes: RemoteProfile[];
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

interface FormState {
  id?: string;
  name: string;
  host: string;
  port: string;
  username: string;
  authMethod: 'password' | 'key';
  privateKeyPath: string;
  note: string;
}

const EMPTY: FormState = {
  name: '', host: '', port: '22', username: 'root', authMethod: 'password', privateKeyPath: '', note: ''
};

const PHASE_LABEL: Record<RemoteProgress['phase'], string> = {
  connect: '连接',
  probe: '检查环境',
  upload: '上传',
  extract: '解压整理',
  start: '启动',
  done: '完成',
  error: '失败'
};

/* ------------------------------ 密码 / 口令 ------------------------------ */

interface SecretRequest {
  profile: RemoteProfile;
  purpose: 'probe' | 'deploy' | 'control' | 'logs';
  resolve: (secret: RemoteSecret | null) => void;
}

function SecretModal({ req, onClose }: { req: SecretRequest; onClose: () => void }): JSX.Element {
  const [password, setPassword] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const isKey = req.profile.authMethod === 'key';

  const submit = (): void => {
    req.resolve(isKey ? { passphrase: passphrase || undefined } : { password });
    onClose();
  };
  const cancel = (): void => {
    req.resolve(null);
    onClose();
  };

  return (
    <Modal
      title={`连接 ${req.profile.name}`}
      onClose={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel}>取消</button>
          <button className="btn btn-primary" onClick={submit}>{isKey ? '用这个密钥连接' : '连接'}</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="tiny faint mono">{req.profile.username}@{req.profile.host}:{req.profile.port}</div>
        {isKey ? (
          <>
            <label className="field">
              <span className="field-label">私钥口令（没有就留空）</span>
              <input className="input" type="password" value={passphrase} autoFocus
                onChange={(e) => setPassphrase(e.target.value)} placeholder="生成密钥时设的口令" />
              <span className="field-hint">私钥文件：{req.profile.privateKeyPath || '（未设置）'}</span>
            </label>
          </>
        ) : (
          <label className="field">
            <span className="field-label">密码</span>
            <input className="input" type="password" value={password} autoFocus
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
              placeholder="服务器登录密码" />
            <span className="field-hint">只用于这一次连接，不会写入磁盘、不会进日志。</span>
          </label>
        )}
      </div>
    </Modal>
  );
}

/* -------------------------------- 部署弹窗 -------------------------------- */

interface DeployProps {
  profile: RemoteProfile;
  secret: RemoteSecret;
  onClose: () => void;
  onDone: (remoteDir: string) => void;
  onToast: Props['onToast'];
}

interface TunnelRequest {
  profile: RemoteProfile;
}

/**
 * 端口转发弹窗：把远端端口（如 OneBot 的 3000）通过 SSH 隧道映射到本机 127.0.0.1，
 * 这样本机的应用端框架就能安全地连远端 Bot，不必把远端端口暴露到公网。
 */
function TunnelModal({ req, onClose, onToast }: {
  req: TunnelRequest;
  onClose: () => void;
  onToast: Props['onToast'];
}): JSX.Element {
  const api = window.shellApi;
  const [port, setPort] = useState('3000');
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<RemoteSecret | null>(null);

  const start = async (): Promise<void> => {
    const p = Number(port);
    if (!Number.isInteger(p) || p <= 0 || p > 65535) { onToast('端口不合法', 'err'); return; }
    setBusy(true);
    try {
      const r = await api.remoteTunnelStart(req.profile.id, p, secret ?? undefined);
      if (!r.ok) { onToast(r.reason ?? '转发启动失败', 'err'); return; }
      onToast(`已建立转发：127.0.0.1:${r.info!.localPort} → ${req.profile.host}:${p}`, 'ok');
      onClose();
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`端口转发 · ${req.profile.name}`}
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn btn-primary" onClick={() => void start()} disabled={busy}>
            {busy ? '建立中…' : '建立转发'}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="field">
          <span className="field-label">远端端口</span>
          <input className="input mono" value={port} onChange={(e) => setPort(e.target.value)} disabled={busy}
            placeholder="3000" />
          <span className="field-hint">
            OneBot 的 action 端口通常是 3000，SSE 是 3002。本机会随机挑一个空闲端口，只监听 127.0.0.1。
          </span>
        </div>
        {req.profile.authMethod === 'password' ? (
          <div className="field">
            <span className="field-label">SSH 密码（不落盘）</span>
            <input className="input" type="password" value={secret?.password ?? ''}
              onChange={(e) => setSecret({ password: e.target.value })} disabled={busy} />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/**
 * 远端常驻监控安装弹窗（简化版 ncd-watch）。
 *
 * 装上去之后：桌面端关掉，服务器上仍然在探活，掉了就发 webhook。
 */
function WatchModal({ req, onClose, onToast }: {
  req: { profile: RemoteProfile };
  onClose: () => void;
  onToast: Props['onToast'];
}): JSX.Element {
  const api = window.shellApi;
  const [check, setCheck] = useState<'process' | 'container' | 'port'>('port');
  const [target, setTarget] = useState('3000');
  const [webhook, setWebhook] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [interval, setIntervalSec] = useState('15');
  const [webuiPort, setWebuiPort] = useState('');
  const [webuiRuntime, setWebuiRuntime] = useState('');
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<RemoteSecret | null>(null);

  const install = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await api.remoteWatchInstall({
        profileId: req.profile.id,
        secret: secret ?? undefined,
        check,
        ...(check === 'process' ? { match: target } : {}),
        ...(check === 'container' ? { container: target } : {}),
        ...(check === 'port' ? { port: Number(target) || 3000 } : {}),
        interval: Number(interval) || 15,
        webhook: webhook.trim() || undefined,
        secretKey: secretKey.trim() || undefined,
        // P2-13：账号态探活（WebUI 端口填了才启用）
        ...(Number(webuiPort) > 0 ? { webuiPort: Number(webuiPort) } : {}),
        ...(webuiRuntime.trim() ? { webuiRuntime: webuiRuntime.trim() } : {})
      });
      if (!r.ok) { onToast(r.reason ?? '安装失败', 'err'); return; }
      onToast(`远端监控已安装：${r.dir}`, 'ok');
      onClose();
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const hint = check === 'port' ? '填远端 OneBot 端口（一般是 3000）'
    : check === 'container' ? '填容器名（docker compose 起的容器）'
      : '填进程匹配串（pgrep -f 的模式，例如 napcat.mjs）';

  return (
    <Modal
      title={`远端常驻监控 · ${req.profile.name}`}
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn btn-primary" onClick={() => void install()} disabled={busy}>
            {busy ? '安装中…' : '安装并启动'}
          </button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="field">
          <span className="field-label">探测方式</span>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            {([['port', '端口探活'], ['process', '进程探活'], ['container', '容器探活']] as const).map(([k, label]) => (
              <label key={k} className="row tiny" style={{ gap: 6 }}>
                <input type="radio" checked={check === k} onChange={() => { setCheck(k); setTarget(k === 'port' ? '3000' : ''); }} disabled={busy} />
                {label}
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">探测目标</span>
          <input className="input mono" value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy} placeholder={hint} />
          <span className="field-hint">{hint}</span>
        </div>
        <div className="field">
          <span className="field-label">探测间隔（秒）</span>
          <input className="input mono" value={interval} onChange={(e) => setIntervalSec(e.target.value)} disabled={busy} style={{ width: 90 }} />
        </div>
        <div className="field">
          <span className="field-label">WebUI 账号态探活（可选）</span>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input className="input mono" value={webuiPort} onChange={(e) => setWebuiPort(e.target.value)}
              disabled={busy} placeholder="6099" style={{ width: 90 }} />
            <input className="input mono grow" value={webuiRuntime} onChange={(e) => setWebuiRuntime(e.target.value)}
              disabled={busy} placeholder="运行时目录（脚本从这里读 config/webui.json 拿 token）" />
          </div>
          <span className="field-hint">
            进程活着 ≠ QQ 在线。填了 WebUI 端口就会额外探账号登录态：QQ 被踢下线时
            进程照样活着，只有账号态能发现。留空则只看端口/进程/容器。
          </span>
        </div>
        <div className="field">
          <span className="field-label">Webhook（留空则只记录日志，不投递）</span>
          <input className="input mono" value={webhook} onChange={(e) => setWebhook(e.target.value)} disabled={busy}
            placeholder="https://example.com/hook" />
        </div>
        <div className="field">
          <span className="field-label">Webhook 密钥（可选，写成 Bearer 头）</span>
          <input className="input" type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} disabled={busy} />
        </div>
        {req.profile.authMethod === 'password' ? (
          <div className="field">
            <span className="field-label">SSH 密码（不落盘）</span>
            <input className="input" type="password" value={secret?.password ?? ''}
              onChange={(e) => setSecret({ password: e.target.value })} disabled={busy} />
          </div>
        ) : null}
        <div className="tiny faint">
          装上后：桌面端关掉，服务器仍在探活；掉线时 POST 一条 JSON 到你的 webhook。
          桌面端开着时（密钥认证的机器会写心跳）只在桌面端不在场时投递，避免重复告警。
        </div>
      </div>
    </Modal>
  );
}

function DeployModal({ profile, secret, onClose, onDone, onToast }: DeployProps): JSX.Element {
  const api = window.shellApi;
  const [archive, setArchive] = useState('');
  const [remoteDir, setRemoteDir] = useState('');
  const [start, setStart] = useState(true);
  const [startCommand, setStartCommand] = useState('node napcat.mjs');
  const [mode, setMode] = useState<'native' | 'docker'>('native');
  const [dockerImage, setDockerImage] = useState('napcat/napcat:latest');
  const [dockerWebui, setDockerWebui] = useState('6099');
  const [dockerOnebot, setDockerOnebot] = useState('3000');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<RemoteProgress | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [result, setResult] = useState<RemoteDeployResult | null>(null);
  const opRef = useRef<string>('');
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const off = api.onRemoteProgress((p) => {
      if (p.opId !== opRef.current) return;
      setProgress(p);
      setLines((prev) => [...prev.slice(-200), `[${PHASE_LABEL[p.phase]}] ${p.message}`]);
    });
    return off;
  }, [api]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  const pick = async (): Promise<void> => {
    const p = await api.browsePath('file', '选择运行时压缩包（.zip）');
    if (p) setArchive(p);
  };

  const run = async (): Promise<void> => {
    if (!archive) { onToast('先选一个运行时压缩包', 'err'); return; }
    const opId = `op_${Date.now().toString(36)}`;
    opRef.current = opId;
    setRunning(true);
    setResult(null);
    setLines([`目标：${profile.username}@${profile.host}:${profile.port}`, `来源：${archive}`]);
    const r = await api.remoteDeploy({
      opId,
      id: profile.id,
      secret,
      archivePath: archive,
      remoteDir: remoteDir.trim() || undefined,
      start,
      startCommand: startCommand.trim() || undefined,
      mode,
      ...(mode === 'docker'
        ? {
          dockerImage: dockerImage.trim() || undefined,
          dockerWebuiPort: Number(dockerWebui) || undefined,
          dockerOnebotPort: Number(dockerOnebot) || undefined
        }
        : {})
    });
    setRunning(false);
    setResult(r);
    if (r.log) setLines((prev) => [...prev, ...r.log!.split('\n').filter(Boolean)]);
    if (r.ok && r.remoteDir) onDone(r.remoteDir);
    onToast(r.ok ? '部署完成' : (r.reason ?? '部署失败'), r.ok ? 'ok' : 'err');
  };

  return (
    <Modal
      title={`部署到 ${profile.name}`}
      onClose={() => { if (!running) onClose(); }}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={running}>关闭</button>
          {running ? (
            <button className="btn btn-danger" onClick={() => { void api.remoteCancel(opRef.current); setLines((p) => [...p, '已请求取消，当前步骤结束后停止']); }}>
              取消部署
            </button>
          ) : (
            <button className="btn btn-primary" onClick={() => void run()}>{result?.ok ? '再来一次' : '开始部署'}</button>
          )}
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <div className="field">
          <span className="field-label">1 · 要上传的运行时压缩包</span>
          <div className="row">
            <input className="input mono" readOnly value={archive} placeholder="选择一个 .zip（例如 NapCat.Shell.zip）" style={{ flex: 1 }} />
            <button className="btn" onClick={() => void pick()} disabled={running}>浏览…</button>
          </div>
          <span className="field-hint">上传的是这个包，不会动远端其它文件；包内若有一层目录会自动摊平。</span>
        </div>

        <div className="field">
          <span className="field-label">2 · 远端目录（可留空）</span>
          <input className="input mono" value={remoteDir} onChange={(e) => setRemoteDir(e.target.value)}
            placeholder={`默认 ~/napcat-base/${profile.name}`} disabled={running} />
        </div>

        <div className="field">
          <span className="field-label">3 · 部署方式</span>
          <div className="row" style={{ gap: 10 }}>
            <label className="row tiny" style={{ gap: 6 }}>
              <input type="radio" checked={mode === 'native'} onChange={() => setMode('native')} disabled={running} />
              原生（start.sh + node）
            </label>
            <label className="row tiny" style={{ gap: 6 }}>
              <input type="radio" checked={mode === 'docker'} onChange={() => setMode('docker')} disabled={running} />
              Docker（compose）
            </label>
          </div>
          <span className="field-hint">
            原生：直接在远端跑进程，需要远端有 Node.js。Docker：跑在容器里，需要远端有 Docker + Compose v2 且 daemon 在运行。
          </span>
        </div>

        {mode === 'docker' ? (
          <div className="field">
            <span className="field-label">4 · Docker 参数</span>
            <div className="row" style={{ gap: 10 }}>
              <input className="input mono" value={dockerImage} onChange={(e) => setDockerImage(e.target.value)}
                disabled={running} placeholder="napcat/napcat:latest" style={{ flex: 1 }} />
              <input className="input mono" value={dockerWebui} onChange={(e) => setDockerWebui(e.target.value)}
                disabled={running} style={{ width: 90 }} title="宿主侧 WebUI 端口" />
              <input className="input mono" value={dockerOnebot} onChange={(e) => setDockerOnebot(e.target.value)}
                disabled={running} style={{ width: 90 }} title="宿主侧 OneBot 端口" />
            </div>
            <span className="field-hint">
              镜像只提供运行环境；实际跑的仍是上传的本地包（compose 把 ./app 挂到容器 /app）。
              两个端口分别是宿主侧 WebUI 与 OneBot 端口。
            </span>
          </div>
        ) : null}

        <div className="field">
          <span className="field-label">{mode === 'docker' ? '5' : '4'} · 上传后怎么办</span>
          <div className="row" style={{ gap: 10 }}>
            <label className="row tiny" style={{ gap: 6 }}>
              <input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} disabled={running} />
              立即在后台启动
            </label>
            <input className="input mono" value={startCommand} onChange={(e) => setStartCommand(e.target.value)}
              disabled={running || !start || mode === 'docker'} style={{ flex: 1 }} placeholder="node napcat.mjs" />
          </div>
          <span className="field-hint">
            {mode === 'docker'
              ? 'Docker 模式始终执行 docker compose up -d（不写 start.sh）。'
              : '启动会写一个 start.sh 到目标目录，日志在同目录 napcat-base.log。'}
          </span>
        </div>

        {progress ? (
          <div className="comp-progress">
            <div className="comp-progress-top">
              <span className="tiny strong">{PHASE_LABEL[progress.phase]} · {progress.message}</span>
              <span className="tiny faint mono" style={{ marginLeft: 'auto' }}>{progress.percent}%</span>
            </div>
            <div className="comp-bar"><i style={{ width: `${Math.max(3, progress.percent)}%` }} data-error={progress.phase === 'error' ? '1' : undefined} /></div>
          </div>
        ) : null}

        {lines.length > 0 ? (
          <div className="remote-log mono" ref={logRef}>
            {lines.map((l, i) => <div key={i}>{l}</div>)}
          </div>
        ) : null}

        {result && !result.ok ? <div className="comp-note warn">{result.reason}</div> : null}
        {result?.ok ? (
          <div className="comp-note">
            已部署到 <span className="mono">{result.remoteDir}</span>
            {result.log?.includes('已在后台启动') ? '，并已在远端启动' : ''}（日志在同目录 napcat-base.log）
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function LogsModal({ title, text, loading, onRefresh, onClose }: {
  title: string; text: string; loading: boolean; onRefresh: () => void; onClose: () => void;
}): JSX.Element {
  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn btn-primary" onClick={onRefresh} disabled={loading}>{loading ? '读取中…' : '刷新'}</button>
        </>
      }
    >
      <div className="remote-log mono" style={{ maxHeight: 460 }}>{loading ? '读取中…' : (text || '（空）')}</div>
      <div className="tiny faint" style={{ marginTop: 8 }}>显示最后 300 行，来自远端目标目录的 napcat-base.log。</div>
    </Modal>
  );
}

/* ---------------------------------- 页面 ---------------------------------- */

export function RemotePage({ remotes, onToast }: Props): JSX.Element {
  const api = window.shellApi;
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [probing, setProbing] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [hosts, setHosts] = useState<Record<string, RemoteHostInfo>>({});
  const [secretReq, setSecretReq] = useState<SecretRequest | null>(null);
  const [deploy, setDeploy] = useState<{ profile: RemoteProfile; secret: RemoteSecret } | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [records, setRecords] = useState<Record<string, RemoteBotRecord | null>>({});
  const [statuses, setStatuses] = useState<Record<string, RemoteRuntimeStatus>>({});
  const [busyOp, setBusyOp] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ profile: RemoteProfile; dir: string; text: string; loading: boolean } | null>(null);
  /** P2-9：端口转发 */
  const [tunnelTarget, setTunnelTarget] = useState<RemoteProfile | null>(null);
  const [tunnels, setTunnels] = useState<RemoteTunnelInfo[]>([]);
  /** P2-10：远端常驻监控 */
  const [watchTarget, setWatchTarget] = useState<RemoteProfile | null>(null);
  const [watchRecords, setWatchRecords] = useState<RemoteWatchRecord[]>([]);
  const [watchStatus, setWatchStatus] = useState<Record<string, {
    ok: boolean; reason?: string; state?: string;
    /** P2-13：账号态 */
    login?: 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN';
    running?: boolean;
  }>>({});
  /** 远端能力自检（A4）：本机能不能用远端功能、为什么不能用，开页就说清楚 */
  const [cap, setCap] = useState<{ ok: boolean; detail: string; reason?: string } | null>(null);
  /** 本次运行期间记住密码：只在内存里，关掉应用就没了 */
  const secrets = useRef<Record<string, RemoteSecret>>({});

  useEffect(() => {
    void api.remoteCapability().then(setCap).catch((e: Error) => {
      setCap({ ok: false, detail: '', reason: `能力自检失败：${e.message}` });
    });
    void api.remoteTunnelList().then(setTunnels).catch(() => undefined);
    void api.remoteWatchRecords().then(setWatchRecords).catch(() => undefined);
  }, [api]);

  /** 查询远端监控状态。 */
  const refreshWatchStatus = useCallback(async (profileId: string): Promise<void> => {
    try {
      const r = await api.remoteWatchStatus(profileId);
      setWatchStatus((prev) => ({ ...prev, [profileId]: r }));
    } catch (e) {
      setWatchStatus((prev) => ({ ...prev, [profileId]: { ok: false, reason: (e as Error).message } }));
    }
  }, [api]);

  /** 关闭一条端口转发。 */
  const closeTunnel = async (id: string): Promise<void> => {
    await api.remoteTunnelStop(id);
    setTunnels(await api.remoteTunnelList());
    onToast('已关闭转发', 'ok');
  };

  const askSecret = useCallback((profile: RemoteProfile, purpose: 'probe' | 'deploy' | 'control' | 'logs'): Promise<RemoteSecret | null> =>
    new Promise((resolve) => {
      setSecretReq({ profile, purpose, resolve });
    }), []);

  /** 已缓存就直接用，避免每次查状态都让用户重新输密码。 */
  const needSecret = useCallback(async (profile: RemoteProfile): Promise<RemoteSecret | null> => {
    const cached = secrets.current[profile.id];
    if (cached) return cached;
    const secret = await askSecret(profile, 'control');
    if (secret) secrets.current[profile.id] = secret;
    return secret;
  }, [askSecret]);

  const startProbe = useCallback(async (profile: RemoteProfile, purpose: 'probe' | 'deploy'): Promise<void> => {
    const secret = await askSecret(profile, purpose);
    if (!secret) return;
    secrets.current[profile.id] = secret;
    if (purpose === 'deploy') {
      setDeploy({ profile, secret });
      return;
    }
    setProbing(profile.id);
    try {
      const info = await api.remoteProbe(profile.id, secret);
      setHosts((prev) => ({ ...prev, [profile.id]: info }));
      setResults((prev) => ({ ...prev, [profile.id]: { ok: info.ok, message: info.message } }));
      setExpanded(profile.id);
      onToast(info.ok ? '体检完成' : info.message, info.ok ? 'ok' : 'err');
    } finally {
      setProbing(null);
    }
  }, [api, askSecret, onToast]);

  const remoteKey = remotes.map((r) => `${r.id}:${r.host}`).join('|');

  const refreshRecords = useCallback(async (): Promise<void> => {
    const pairs = await Promise.all(remotes.map(async (r) => [r.id, await api.remoteBotRecord(r.id)] as const));
    setRecords(Object.fromEntries(pairs));
  }, [api, remotes]);

  useEffect(() => {
    void refreshRecords();
  }, [remoteKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadStatus = async (profile: RemoteProfile, dir: string): Promise<void> => {
    const secret = await needSecret(profile);
    if (!secret) return;
    setBusyOp(`${profile.id}:status`);
    try {
      const s = await api.remoteBotStatus(profile.id, dir, secret);
      setStatuses((prev) => ({ ...prev, [profile.id]: s }));
      onToast(s.message, s.ok && s.state === 'running' ? 'ok' : 'info');
    } finally {
      setBusyOp(null);
    }
  };

  const control = async (profile: RemoteProfile, dir: string, action: 'start' | 'stop' | 'restart'): Promise<void> => {
    const secret = await needSecret(profile);
    if (!secret) return;
    const verb = action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启';
    setBusyOp(`${profile.id}:${action}`);
    try {
      const r = await api.remoteBotControl(profile.id, dir, action, secret);
      if (r.status) setStatuses((prev) => ({ ...prev, [profile.id]: r.status! }));
      onToast(r.ok ? `已${verb}` : (r.reason ?? `${verb}失败`), r.ok ? 'ok' : 'err');
      void refreshRecords();
    } finally {
      setBusyOp(null);
    }
  };

  const openLogs = async (profile: RemoteProfile, dir: string): Promise<void> => {
    setLogs({ profile, dir, text: '', loading: true });
    const secret = await needSecret(profile);
    if (!secret) {
      setLogs(null);
      return;
    }
    const r = await api.remoteBotLogs(profile.id, dir, 300, secret);
    setLogs({ profile, dir, text: r.ok ? r.text : (r.reason ?? '读取失败'), loading: false });
  };

  const refreshLogs = async (): Promise<void> => {
    if (!logs) return;
    setLogs({ ...logs, loading: true });
    const secret = await needSecret(logs.profile);
    if (!secret) return;
    const r = await api.remoteBotLogs(logs.profile.id, logs.dir, 300, secret);
    setLogs({ profile: logs.profile, dir: logs.dir, text: r.ok ? r.text : (r.reason ?? '读取失败'), loading: false });
  };

  const forget = async (profile: RemoteProfile): Promise<void> => {
    if (!window.confirm('只是本机不再记录这台主机的部署位置，不会删除服务器上的文件。继续？')) return;
    await api.remoteForget(profile.id);
    setRecords((prev) => ({ ...prev, [profile.id]: null }));
    setStatuses((prev) => { const next = { ...prev }; delete next[profile.id]; return next; });
    onToast('已忘记本机的部署记录', 'ok');
  };

  const test = async (profile: RemoteProfile): Promise<void> => {
    setTesting(profile.id);
    try {
      const r = await api.v3RemoteTest(profile.id);
      setResults((prev) => ({ ...prev, [profile.id]: r }));
      onToast(r.ok ? '连接成功' : r.message, r.ok ? 'ok' : 'err');
    } finally {
      setTesting(null);
    }
  };

  const submit = async (): Promise<void> => {
    if (!form) return;
    if (!form.host.trim() || !form.username.trim()) {
      onToast('主机与用户名必填', 'err');
      return;
    }
    setSaving(true);
    try {
      await api.v3RemoteSave({
        id: form.id,
        name: form.name.trim() || form.host.trim(),
        host: form.host.trim(),
        port: Number(form.port) || 22,
        username: form.username.trim(),
        authMethod: form.authMethod,
        privateKeyPath: form.privateKeyPath.trim() || undefined,
        note: form.note.trim() || undefined
      });
      setForm(null);
      onToast('远端档案已保存', 'ok');
    } finally {
      setSaving(false);
    }
  };

  const help = useMemo(() => (
    <div className="stack" style={{ gap: 8 }}>
      <p className="tiny" style={{ margin: 0 }}>
        <span className="strong">一句话：</span>把你电脑上装好的 Bot 运行时，复制到另一台 Linux 机器上去跑。适合「24 小时开机」「网站服务器顺便挂个机器人」这类场景。
      </p>
      <p className="tiny" style={{ margin: 0 }}>
        <span className="strong">你需要准备：</span>一台能 SSH 登录的 Linux 服务器（云服务器都自带），以及它的 IP、用户名、密码（或私钥文件）。端口默认 22，没改过就不用动。
      </p>
      <p className="tiny" style={{ margin: 0 }}>
        <span className="strong">它不会做什么：</span>不改服务器系统配置、不装系统软件、不只删你自己的东西。部署只往你指定的目录里放文件；缺 unzip 或 Node.js 会直接告诉你，而不是装作成功。
      </p>
      <p className="tiny faint" style={{ margin: 0 }}>
        第一次连接会记下服务器指纹，以后指纹变了会拒绝连接（防止连到冒充的机器）。密码只在连接时用一次，不落盘。
      </p>
    </div>
  ), []);

  return (
    <div className="page">
      <PageHead
        eyebrow="SERVERS"
        title="远端主机"
        desc="把运行时部署到另一台 Linux 机器：连接 → 体检 → 上传 → 启动，每一步都会说清楚在干什么。"
        actions={
          <div className="row">
            <button className="btn btn-sm" onClick={() => setShowHelp((v) => !v)}>
              <Icon name="info" size={15} />{showHelp ? '收起说明' : '这是什么？'}
            </button>
            <button className="btn" onClick={() => setForm({ ...EMPTY })}><Icon name="plus" size={15} />添加 SSH</button>
          </div>
        }
      />

      {showHelp ? <Card className="comp-target" style={{ marginBottom: 12 }}>{help}</Card> : null}

      {cap && !cap.ok ? (
        <Card className="comp-target" style={{ marginBottom: 12 }}>
          <div className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
            <Chip kind="danger">远端功能不可用</Chip>
            <div className="grow tiny">
              <div className="strong">{cap.reason ?? '未知原因'}</div>
              <div className="faint" style={{ marginTop: 4 }}>
                这一页的连接、体检、部署、启停都依赖内置 SSH 客户端；在它恢复之前请不要重试，重试也不会成功。
              </div>
            </div>
          </div>
        </Card>
      ) : null}

      {cap?.ok ? (
        <div className="tiny faint" style={{ marginBottom: 10 }}>
          {cap.detail}；密码方式还要求服务器允许 PasswordAuthentication，只允许密钥的服务器会在连接时提示你改用私钥。
        </div>
      ) : null}

      {tunnels.length > 0 ? (
        <Card style={{ marginBottom: 12 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="strong">端口转发</span>
            {tunnels.map((t) => (
              <span key={t.id} className="chat-attach" style={{ borderColor: 'var(--accent-3)' }}>
                127.0.0.1:{t.localPort} → {remotes.find((r) => r.id === t.profileId)?.name ?? t.profileId}:{t.remotePort}
                <button onClick={() => void closeTunnel(t.id)} aria-label="关闭转发"><Icon name="close" size={11} /></button>
              </span>
            ))}
          </div>
          <div className="tiny faint" style={{ marginTop: 6 }}>
            本机框架连 <span className="mono">127.0.0.1:{tunnels[0].localPort}</span> 即可访问远端 Bot，不需要把远端端口暴露到公网。
          </div>
        </Card>
      ) : null}

      {remotes.length === 0 ? (
        <Card>
          <Empty icon="server" text="还没有远端主机" hint="如果你只在当前这台电脑上跑 Bot，这一步可以跳过；要把 Bot 放到服务器上再添加" />
          <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 18px 16px' }}>
            <button className="btn btn-primary" onClick={() => setForm({ ...EMPTY })}><Icon name="plus" size={15} />添加一台 SSH 服务器</button>
          </div>
        </Card>
      ) : (
        <div className="stack">
          {remotes.map((r) => {
            const host = hosts[r.id];
            const res = results[r.id];
            const open = expanded === r.id;
            return (
              <Card key={r.id} className="comp-card">
                <div className="spread" style={{ alignItems: 'flex-start', gap: 12 }}>
                  <div className="row" style={{ alignItems: 'flex-start', gap: 12 }}>
                    <span className="comp-chip-icon" style={{ color: 'var(--cyan)' }}>
                      <Icon name="server" size={18} />
                    </span>
                    <div>
                      <div className="row" style={{ gap: 8 }}>
                        <span className="strong">{r.name}</span>
                        <Chip>{r.authMethod === 'key' ? '密钥' : '密码'}</Chip>
                        {r.knownFingerprint ? <Chip kind="ok">已记录指纹</Chip> : <Chip kind="warn">首次连接</Chip>}
                      </div>
                      <div className="tiny faint mono" style={{ marginTop: 3 }}>
                        {r.username}@{r.host}:{r.port}{r.note ? ` · ${r.note}` : ''}
                      </div>
                      {res ? (
                        <div style={{ marginTop: 6 }}>
                          <Chip kind={res.ok ? 'ok' : 'danger'}>{res.message}</Chip>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <button className="btn btn-sm" disabled={testing === r.id} onClick={() => void test(r)}>
                      {testing === r.id ? '测试中…' : '测试连接'}
                    </button>
                    <button className="btn btn-sm" disabled={probing === r.id} onClick={() => void startProbe(r, 'probe')}>
                      {probing === r.id ? '体检中…' : '环境体检'}
                    </button>
                    <button className="btn btn-sm btn-primary" onClick={() => void startProbe(r, 'deploy')}>部署到这里</button>
                    <button className="btn btn-sm" onClick={() => setTunnelTarget(r)} title="把远端端口通过 SSH 隧道映射到本机">
                      <Icon name="link" size={13} /> 端口转发
                    </button>
                    <button className="btn btn-sm" onClick={() => setWatchTarget(r)} title="安装常驻监控：桌面端关掉后远端仍探活并告警">
                      <Icon name="alert" size={13} /> 常驻监控
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => setForm({
                      id: r.id, name: r.name, host: r.host, port: String(r.port),
                      username: r.username, authMethod: r.authMethod,
                      privateKeyPath: r.privateKeyPath ?? '', note: r.note ?? ''
                    })}>编辑</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => {
                      if (!window.confirm(`删除远端档案「${r.name}」？（不会动服务器上的文件）`)) return;
                      void api.v3RemoteRemove(r.id).then(() => onToast('已删除', 'ok'));
                    }}>删除</button>
                  </div>
                </div>

                {watchRecords.some((w) => w.profileId === r.id) ? (
                  <div className="remote-panel">
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Chip kind={watchStatus[r.id]?.state === 'UP' ? 'ok' : watchStatus[r.id]?.state === 'DOWN' ? 'danger' : 'plain'}>
                        {watchStatus[r.id]?.state === 'UP' ? '监控中 · 运行正常'
                          : watchStatus[r.id]?.state === 'DOWN' ? '监控中 · 目标已掉线'
                            : watchStatus[r.id]?.running ? '监控中' : '监控已安装'}
                      </Chip>
                      {/* P2-13：账号态单独一个芯片 —— 进程活着不等于 QQ 在线 */}
                      {watchRecords.find((w) => w.profileId === r.id)?.webui ? (
                        <Chip kind={
                          watchStatus[r.id]?.login === 'LOGGED_IN' ? 'ok'
                            : watchStatus[r.id]?.login === 'LOGGED_OUT' ? 'danger' : 'plain'
                        }>
                          {watchStatus[r.id]?.login === 'LOGGED_IN' ? '账号在线'
                            : watchStatus[r.id]?.login === 'LOGGED_OUT' ? '账号已掉线'
                              : '账号态未知'}
                        </Chip>
                      ) : null}
                      <span className="tiny mono faint">
                        {watchRecords.find((w) => w.profileId === r.id)?.dir}
                      </span>
                    </div>
                    <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                      <button className="btn btn-sm" onClick={() => void refreshWatchStatus(r.id)}>刷新状态</button>
                      <button className="btn btn-sm" onClick={() => void api.remoteWatchLogs(r.id, 200).then((res) => {
                        onToast(res.ok ? '日志已取回（见下方提示）' : (res.reason ?? '没有日志'), res.ok ? 'ok' : 'err');
                        if (res.ok) setLogs({ profile: r, dir: 'watch', text: res.text, loading: false });
                      })}>看日志</button>
                      <button className="btn btn-sm" onClick={() => void api.remoteWatchStop(r.id).then((res) => {
                        onToast(res.ok ? '已停止监控' : (res.reason ?? '停止失败'), res.ok ? 'ok' : 'err');
                        void refreshWatchStatus(r.id);
                      })}>停止</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => {
                        if (!window.confirm('卸载远端监控？（会删掉远端的脚本与配置）')) return;
                        void api.remoteWatchUninstall(r.id).then((res) => {
                          onToast(res.ok ? '已卸载' : (res.reason ?? '卸载失败'), res.ok ? 'ok' : 'err');
                          void api.remoteWatchRecords().then(setWatchRecords);
                        });
                      }}>卸载</button>
                    </div>
                  </div>
                ) : null}

                {records[r.id] ? (
                  <div className="remote-panel">
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Chip kind="ok">已部署</Chip>
                      <span className="tiny mono faint">{records[r.id]!.dir}</span>
                      {statuses[r.id] ? (
                        <Chip kind={statuses[r.id]!.state === 'running' ? 'ok' : statuses[r.id]!.state === 'missing' ? 'danger' : 'plain'}>
                          {statuses[r.id]!.message}
                        </Chip>
                      ) : <Chip kind="plain">状态未检查</Chip>}
                      {statuses[r.id]?.uptime ? <span className="tiny faint">已运行 {statuses[r.id]!.uptime}</span> : null}
                    </div>
                    <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                      <button className="btn btn-sm" disabled={busyOp === `${r.id}:status`}
                        onClick={() => void loadStatus(r, records[r.id]!.dir)}>
                        {busyOp === `${r.id}:status` ? '查询中…' : '刷新状态'}
                      </button>
                      <button className="btn btn-sm btn-primary"
                        disabled={busyOp === `${r.id}:start` || statuses[r.id]?.state === 'running'}
                        onClick={() => void control(r, records[r.id]!.dir, 'start')}>启动</button>
                      <button className="btn btn-sm"
                        disabled={busyOp === `${r.id}:stop` || statuses[r.id]?.state !== 'running'}
                        onClick={() => void control(r, records[r.id]!.dir, 'stop')}>停止</button>
                      <button className="btn btn-sm" disabled={busyOp === `${r.id}:restart`}
                        onClick={() => void control(r, records[r.id]!.dir, 'restart')}>重启</button>
                      <button className="btn btn-sm" onClick={() => void openLogs(r, records[r.id]!.dir)}>日志</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => void forget(r)}>忘记</button>
                    </div>
                  </div>
                ) : null}

                {host?.ok ? (
                  <div style={{ marginTop: 10 }}>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => setExpanded(open ? null : r.id)}>
                        {open ? '收起体检结果' : '查看体检结果'}
                      </button>
                    </div>
                    {open ? (
                      <div className="remote-grid">
                        <div><span className="tiny faint">系统</span><div className="tiny strong">{host.os || '—'}</div></div>
                        <div><span className="tiny faint">内核 / 架构</span><div className="tiny mono">{host.kernel || '—'} · {host.arch || '—'}</div></div>
                        <div><span className="tiny faint">Node.js</span><div className="tiny mono">{host.node || '未安装'}</div></div>
                        <div><span className="tiny faint">Docker</span><div className="tiny mono">{host.docker || '未安装'}</div></div>
                        <div><span className="tiny faint">解压工具</span><div className="tiny mono">{host.unzip ? 'unzip' : host.python ? 'python3' : '无（无法部署）'}</div></div>
                        <div><span className="tiny faint">可用磁盘</span><div className="tiny mono">{host.diskFreeGb ?? '—'} GB</div></div>
                        <div><span className="tiny faint">家目录</span><div className="tiny mono">{host.home || '—'}</div></div>
                        <div><span className="tiny faint">主机指纹</span><div className="tiny mono" title={host.fingerprint}>{host.fingerprint?.slice(0, 24) ?? '—'}…</div></div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      {form ? (
        <Modal
          title={form.id ? '编辑远端主机' : '添加远端主机'}
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setForm(null)}>取消</button>
              <button className="btn btn-primary" disabled={saving} onClick={() => void submit()}>保存</button>
            </>
          }
        >
          <div className="grid-2">
            <label className="field">
              <span className="field-label">名称</span>
              <input className="input" value={form.name} placeholder="例如 生产服务器"
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">登录方式</span>
              <select className="select" value={form.authMethod}
                onChange={(e) => setForm({ ...form, authMethod: e.target.value as 'password' | 'key' })}>
                <option value="password">密码（每次连接时输入）</option>
                <option value="key">私钥文件</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">主机地址</span>
            <input className="input" value={form.host} placeholder="服务器 IP 或域名，例如 1.2.3.4"
              onChange={(e) => setForm({ ...form, host: e.target.value })} />
            <span className="field-hint">云服务器的公网 IP，控制台首页能看到。</span>
          </label>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">端口</span>
              <input className="input" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} />
              <span className="field-hint">没改过就是 22。</span>
            </label>
            <label className="field">
              <span className="field-label">用户名</span>
              <input className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              <span className="field-hint">常见是 root；Ubuntu 云镜像常是 ubuntu。</span>
            </label>
          </div>
          {form.authMethod === 'key' ? (
            <label className="field">
              <span className="field-label">私钥文件</span>
              <div className="row">
                <input className="input" value={form.privateKeyPath} placeholder="选择 .pem / id_rsa 私钥"
                  onChange={(e) => setForm({ ...form, privateKeyPath: e.target.value })} />
                <button className="btn" onClick={() => void api.browsePath('file', '选择私钥')
                  .then((p) => { if (p) setForm({ ...form, privateKeyPath: p }); })}>浏览</button>
              </div>
              <span className="field-hint">选私钥本体，不是 .pub 公钥；有口令的话连接时会问。</span>
            </label>
          ) : null}
          <label className="field">
            <span className="field-label">备注</span>
            <input className="input" value={form.note} placeholder="可选" onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
          <div className="tiny faint">密码不落盘；第一次连接会记录主机指纹，之后指纹变化会拒绝连接。</div>
        </Modal>
      ) : null}

      {secretReq ? <SecretModal req={secretReq} onClose={() => setSecretReq(null)} /> : null}

      {deploy ? (
        <DeployModal
          profile={deploy.profile}
          secret={deploy.secret}
          onClose={() => { setDeploy(null); void refreshRecords(); }}
          onDone={(dir) => {
            const profile = deploy.profile;
            void refreshRecords();
            void loadStatus(profile, dir);
          }}
          onToast={onToast}
        />
      ) : null}

      {logs ? (
        <LogsModal
          title={`日志 · ${logs.profile.name}`}
          text={logs.text}
          loading={logs.loading}
          onRefresh={() => void refreshLogs()}
          onClose={() => setLogs(null)}
        />
      ) : null}

      {tunnelTarget ? (
        <TunnelModal
          req={{ profile: tunnelTarget }}
          onClose={() => {
            setTunnelTarget(null);
            void api.remoteTunnelList().then(setTunnels).catch(() => undefined);
          }}
          onToast={onToast}
        />
      ) : null}

      {watchTarget ? (
        <WatchModal
          req={{ profile: watchTarget }}
          onClose={() => {
            setWatchTarget(null);
            void api.remoteWatchRecords().then(setWatchRecords).catch(() => undefined);
            void refreshWatchStatus(watchTarget.id);
          }}
          onToast={onToast}
        />
      ) : null}
    </div>
  );
}
