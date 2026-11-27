import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  Bot, BotEndpointMutation, BotEndpointsView, FrameworkInfo, StatusSnapshot
} from '../../shared/types';
import type { EndpointFieldSpec, EndpointKind } from '../../shared/endpoints';
import { ENDPOINT_SPECS, specOf, validateEndpoint } from '../../shared/endpoints';
import type { Route } from '../App';
import { AreaChart, Card, Chip, Dot, Drawer, Empty, Icon, Modal, PageHead, Switch } from '../ui';

interface ConfigIntent { mode: 'new' | 'edit'; botId?: string }

interface Props {
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
  onRefresh: () => void;
  onGo: (route: Route) => void;
  /** 状态快照：Bot 卡的资源小图（B2）来自这里，不再单独开轮询 */
  status: StatusSnapshot | null;
  /** 导航层传来的「整页 Bot 配置」意图（瞬态，不写 localStorage） */
  configIntent: ConfigIntent | null;
  onConfigIntent: (v: ConfigIntent | null) => void;
}

/** 配置页分区：纯展示壳，字段与交互仍由调用处原样提供。 */
function ConfigSection({ title, desc, aside, children }: {
  title: string; desc: string; aside?: ReactNode; children: ReactNode;
}): JSX.Element {
  return (
    <section className="card config-section">
      <div className="config-section-head">
        <h2 className="config-section-title"><span className="section-bar" />{title}</h2>
        <p className="config-section-desc">{desc}</p>
        {aside ? <span className="config-section-aside">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** 接入点在「连接」tab 的短标签：卡片徽章 + 底部新增条都用它（对齐参考图的 WS-Server 写法）。 */
const EP_BADGE: Record<EndpointKind, string> = {
  httpServers: 'HTTP-Server', httpClients: 'HTTP-Webhook', httpSseServers: 'SSE-Server',
  websocketServers: 'WS-Server', websocketClients: 'WS-Client'
};
const EP_ADD_ORDER: EndpointKind[] = ['httpServers', 'httpSseServers', 'httpClients', 'websocketServers', 'websocketClients'];
const EP_ADD_LABEL: Record<EndpointKind, string> = {
  httpServers: 'HTTP 服务器', httpSseServers: 'HTTP SSE 服务器', httpClients: 'HTTP Webhook',
  websocketServers: 'WS 正向服务器', websocketClients: 'WS 反向客户端'
};

/** 接入点卡片的目标串：<host>:<port> 或客户端 URL；与抽屉里的口径一致。 */
function epTarget(spec: ReturnType<typeof specOf>, obj: Record<string, unknown>): string {
  if (!spec) return '—';
  if (spec.shape === 'server') {
    const host = String(obj.host ?? '127.0.0.1');
    const port = obj.port === undefined ? '—' : String(obj.port);
    const scheme = spec.kind === 'websocketServers' ? 'ws' : 'http';
    return `${scheme}://${host}:${port}`;
  }
  return String(obj.url ?? '—');
}

/** 首启引导的失败分类：每一类都必须给出「具体下一步」，不许「启动失败，请重试」。 */
type FailKind = 'entry' | 'busy' | 'port' | 'timeout' | 'exit' | 'other';

interface NextStep {
  bot: Bot;
  stage: 'saved' | 'starting' | 'failed';
  kind?: FailKind;
  reason?: string;
}

const FAIL_HINT: Record<FailKind, string> = {
  entry: '运行时目录里没有这个运行端的入口文件：换一个运行时目录，或去「组件」页安装/修复运行端',
  busy: '同一个运行时目录只允许一只 Bot 在跑（QQ 单实例互斥）：先停止正在运行的那只',
  port: 'WebUI 端口被别的程序占着：换一个空闲端口再启动',
  timeout: '内核已起来但 WebUI 一直没监听：先看该 Bot 的内核日志，多半是内核启动报错',
  exit: '内核启动后立即退出：看内核日志最后几行，通常是配置或依赖问题',
  other: '启动未成功：下面是内核给出的原始原因，按它处理'
};

interface FormState {
  id?: string;
  name: string;
  uin: string;
  backend: Bot['backend'];
  runtimeRoot: string;
  port: string;
  wsUrl: string;
  heartbeat: string;
  reconnect: string;
  logLevel: string;
  autoRestart: boolean;
  parseMultMsg: boolean;
}

/** 运行端分层提示：只用于「三选一」下拉框 label，不改内部 backend 标识。 */
const BACKEND_TIER: Record<string, string> = {
  napcat: '标准',
  snowcat: '推荐',
  snowluma: '高级'
};

const EMPTY: FormState = {
  name: '', uin: '', backend: 'snowcat', runtimeRoot: '', port: '', wsUrl: 'ws://127.0.0.1:6199/ws',
  heartbeat: '30000', reconnect: '5000', logLevel: 'info', autoRestart: false, parseMultMsg: false
};

export function BotsPage({ onToast, onRefresh, onGo, status, configIntent, onConfigIntent }: Props): JSX.Element {
  const [bots, setBots] = useState<Bot[]>([]);
  const [states, setStates] = useState<Record<string, { state: string; error?: string }>>({});
  /** 每只 Bot 的「对外 N 路」（D10：读 onebot11_<uin>.json，不打 404 接口） */
  const [counts, setCounts] = useState<Record<string, { enabled: number; total: number }>>({});
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [frameworks, setFrameworks] = useState<FrameworkInfo[]>([]);
  const [detail, setDetail] = useState<Bot | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [dirs, setDirs] = useState<{ work: string; config: string; log: string } | null>(null);
  const [quickUins, setQuickUins] = useState<string[]>([]);
  const [loginBusy, setLoginBusy] = useState(false);
  /** 首启引导（保存成功后出现的「下一步」卡片），只在用户手动关掉前一直显示。 */
  const [next, setNext] = useState<NextStep | null>(null);
  /** 接入点（B1）：详情抽屉里的真实配置快照 */
  const [eps, setEps] = useState<BotEndpointsView | null>(null);
  const [epBusy, setEpBusy] = useState(false);
  /** 写盘成功但还没重启内核 —— 必须挂横幅提醒「改了但没生效」 */
  const [epDirty, setEpDirty] = useState(false);
  const [epForm, setEpForm] = useState<{
    kind: EndpointKind; index: number | null; item: Record<string, unknown>; errors: Record<string, string>;
  } | null>(null);
  const [epConfirm, setEpConfirm] = useState<{ kind: EndpointKind; index: number; name: string } | null>(null);
  /* ------------------------ 整页配置 / 实例工具（展示层） ------------------------ */
  const [configTab, setConfigTab] = useState<'identity' | 'connection' | 'advanced'>('identity');
  /** 进入配置页时的表单快照：dirty 只做本地提示，不改变保存链路。 */
  const formSnapshot = useRef<FormState | null>(null);
  const [confirmBack, setConfirmBack] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 身份页 QQ 号：只有真的读到内核登录态才锁定；null = 仍可手填 */
  const [loginLock, setLoginLock] = useState<{ uin: string; nick?: string } | null>(null);
  const [toolOpen, setToolOpen] = useState(false);
  const toolBtnRef = useRef<HTMLButtonElement | null>(null);
  const toolMenuRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const [list, st, cnt] = await Promise.all([
      window.shellApi.botsList(), window.shellApi.botsStates(), window.shellApi.botEndpointCounts()
    ]);
    setBots(list);
    setStates(st);
    setCounts(cnt);
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** 接入点操作目标：配置页优先指向正在编辑的 Bot，其次才是抽屉详情里的 Bot。 */
  const epBot = configIntent?.botId
    ? (bots.find((b) => b.id === configIntent.botId) ?? null)
    : detail;

  /** 整页配置的连接 tab 需要自己的接入点快照；与抽屉共用 epForm/epConfirm，但数据单独拉。 */
  useEffect(() => {
    if (!configIntent?.botId) { setEps(null); return; }
    void window.shellApi.botEndpoints(configIntent.botId).then(setEps).catch(() => setEps(null));
  }, [configIntent?.botId]);

  useEffect(() => {
    const root = form?.runtimeRoot?.trim();
    if (!root) { setFrameworks([]); return; }
    void window.shellApi.frameworksList(root).then(setFrameworks).catch(() => setFrameworks([]));
  }, [form?.runtimeRoot]);

  const start = async (id: string): Promise<void> => {
    setBusy(id);
    try {
      const r = await window.shellApi.botStart(id);
      onToast(r.ok ? '已启动内核' : (r.reason ?? '启动失败'), r.ok ? 'ok' : 'err');
      await load();
    } finally { setBusy(null); }
  };

  const stop = async (id: string): Promise<void> => {
    setBusy(id);
    try {
      const r = await window.shellApi.botStop(id);
      // 停止是异步的：主进程确认进程树真的退出后才回 ok，别在这里无条件说「已停止」
      onToast(r.ok ? '已停止' : (r.reason ?? '停止失败'), r.ok ? 'ok' : 'err');
      await load();
    } finally { setBusy(null); }
  };

  const openDetail = async (b: Bot): Promise<void> => {
    setDetail(b);
    setQuickUins([]);
    setEpDirty(false);
    setEps(null);
    setLogs(await window.shellApi.botLog(b.id, 150));
    setDirs(await window.shellApi.botDirs(b.id));
    window.shellApi.botQuickLoginList(b.id).then(setQuickUins).catch(() => setQuickUins([]));
  };

  /* --------------------------- 接入点（B1） --------------------------- */

  /** 写盘类操作统一收口：成功就换快照、挂「需重启生效」、刷新卡片上的对外路数。 */
  const applyMutation = async (r: BotEndpointMutation, okText: string): Promise<boolean> => {
    if (!r.ok) {
      onToast(r.reason ?? '写入失败', 'err');
      return false;
    }
    if (r.result) setEps(r.result);
    setEpDirty(true);
    onToast(`${okText}：已写入内核配置，需重启该 Bot 生效`, 'ok');
    void window.shellApi.botEndpointCounts().then(setCounts).catch(() => undefined);
    return true;
  };

  /** 同组其它条目的端口 / URL：界面侧即时校验用（主进程保存前还会再校验一次）。 */
  const siblingsOf = (kind: EndpointKind, skip: number | null): { ports: number[]; urls: string[] } => {
    const list = eps?.network?.[kind] ?? [];
    const ports: number[] = [];
    const urls: string[] = [];
    list.forEach((item, i) => {
      if (skip !== null && i === skip) return;
      const port = Number((item as Record<string, unknown>).port);
      if (Number.isInteger(port) && port > 0) ports.push(port);
      const url = String((item as Record<string, unknown>).url ?? '').trim();
      if (url) urls.push(url);
    });
    return { ports, urls };
  };

  const openEpForm = (kind: EndpointKind, index: number | null, prefill?: Record<string, unknown>): void => {
    const spec = specOf(kind);
    if (!spec) return;
    const base = index !== null ? { ...spec.defaults(), ...(eps?.network?.[kind]?.[index] ?? {}) } : spec.defaults();
    setEpForm({ kind, index, item: { ...base, ...(prefill ?? {}) }, errors: {} });
  };

  const submitEp = async (): Promise<void> => {
    if (!epForm || !epBot) return;
    const { ports, urls } = siblingsOf(epForm.kind, epForm.index);
    const errors = validateEndpoint(epForm.kind, epForm.item, {
      webuiPort: epBot.port, siblingPorts: ports, siblingUrls: urls
    });
    if (Object.keys(errors).length > 0) {
      setEpForm({ ...epForm, errors });
      return;
    }
    setEpBusy(true);
    try {
      const r = await window.shellApi.botEndpointSave(epBot.id, epForm.kind, epForm.index, epForm.item);
      if (await applyMutation(r, epForm.index === null ? '已新增接入点' : '已保存接入点')) setEpForm(null);
      else if (r.errors) setEpForm({ ...epForm, errors: r.errors });
    } finally { setEpBusy(false); }
  };

  const toggleEp = async (kind: EndpointKind, index: number, enable: boolean): Promise<void> => {
    if (!epBot) return;
    setEpBusy(true);
    try {
      const r = await window.shellApi.botEndpointToggle(epBot.id, kind, index, enable);
      await applyMutation(r, enable ? '已启用该接入点' : '已停用该接入点');
    } finally { setEpBusy(false); }
  };

  const removeEp = async (kind: EndpointKind, index: number): Promise<void> => {
    if (!epBot) return;
    setEpBusy(true);
    try {
      const r = await window.shellApi.botEndpointDelete(epBot.id, kind, index);
      await applyMutation(r, '已删除该接入点');
    } finally { setEpBusy(false); }
  };

  /** 立即重启：接入点写的是磁盘配置，内核只在启动时读一次，不重启等于没改。 */
  const restartDetail = async (bot: Bot): Promise<void> => {
    setEpBusy(true);
    try {
      const stopped = await window.shellApi.botStop(bot.id);
      if (!stopped.ok) { onToast(stopped.reason ?? '停止失败，未重启', 'err'); return; }
      const started = await window.shellApi.botStart(bot.id);
      if (!started.ok) { onToast(started.reason ?? '重启失败', 'err'); return; }
      setEpDirty(false);
      onToast('已重启，接入点配置已生效', 'ok');
      await load();
    } finally { setEpBusy(false); }
  };

  const submit = async (): Promise<void> => {
    if (!form) return;
    const r = await window.shellApi.botSave({
      id: form.id,
      name: form.name.trim() || undefined,
      uin: form.uin.trim(),
      backend: form.backend,
      runtimeRoot: form.runtimeRoot.trim(),
      port: form.port.trim() ? Number(form.port) : undefined,
      connect: {
        websocketClients: form.wsUrl.trim() ? [{ name: 'ws-client-1', url: form.wsUrl.trim(), token: '' }] : [],
        websocketServers: []
      },
      advanced: {
        heartbeat: Number(form.heartbeat) || 30000,
        reconnect: Number(form.reconnect) || 5000,
        logLevel: form.logLevel,
        autoRestart: form.autoRestart,
        parseMultMsg: form.parseMultMsg
      }
    });
    if (!r.ok) { onToast(r.reason ?? '保存失败', 'err'); return; }
    setBots(r.bots);
    const saved = r.bots.find((b) => b.id === form.id) ?? r.bots.find((b) => b.uin === form.uin.trim()) ?? r.bots[r.bots.length - 1];
    setForm(null);
    onToast('Bot 档案已保存', 'ok');
    onRefresh();
    // 保存 ≠ 能用：这里必须给出「下一步」，否则用户以为存完就完事了。
    if (saved) setNext({ bot: saved, stage: 'saved' });
  };

  /* --------------------- 整页配置：导航交互（不碰保存链路） --------------------- */

  /** dirty 只是本地提示：进入时存下同一份对象，之后任何输入都会产生新对象。 */
  const dirty = !!form && JSON.stringify(form) !== JSON.stringify(formSnapshot.current);

  const enterConfig = (nextForm: FormState, intent: ConfigIntent): void => {
    formSnapshot.current = nextForm;
    setForm(nextForm);
    setLoginLock(null);
    onConfigIntent(intent);
    onGo('bot-config');
  };

  const leaveConfig = useCallback(() => {
    setConfirmBack(false);
    setForm(null);
    formSnapshot.current = null;
    onConfigIntent(null);
    onGo('bots');
  }, [onConfigIntent, onGo]);

  const handleBack = useCallback(() => {
    if (dirty) { setConfirmBack(true); return; }
    leaveConfig();
  }, [dirty, leaveConfig]);

  /** 撤销：把本页字段回滚到进入时的快照；不碰已写盘的接入点，纯表单行为。 */
  const undoForm = useCallback((): void => {
    const snap = formSnapshot.current;
    if (snap) setForm({ ...snap });
  }, []);

  /** 主动重新读取登录账号：成功才回填并锁定，失败保留原值与手填能力。 */
  const refreshLoginUin = useCallback(async (): Promise<void> => {
    const id = configIntent?.botId;
    if (!id) return;
    setBusy('login');
    try {
      const r = await window.shellApi.botLoginInfo(id);
      if (!r.ok || !r.uin) { onToast(r.reason ?? '未读到已登录账号', 'err'); return; }
      const uin = r.uin;
      setForm((cur) => {
        if (!cur) return cur;
        if (formSnapshot.current) formSnapshot.current = { ...formSnapshot.current, uin };
        return { ...cur, uin };
      });
      setLoginLock({ uin, nick: r.nick });
      onToast(`已读取登录账号 ${uin}`, 'ok');
    } finally { setBusy(null); }
  }, [configIntent?.botId, onToast]);

  /** 解锁只放开输入，不改值；避免把档案 QQ 悄悄改掉。 */
  const unlockUin = useCallback((): void => {
    setLoginLock(null);
    onToast('已解锁 QQ 号，可手动修改', 'info');
  }, [onToast]);

  /** 删除实例：确认后走后端 botRemove，成功后回列表。 */
  const deleteBot = useCallback(async (): Promise<void> => {
    const id = configIntent?.botId;
    if (!id) return;
    setBusy('form');
    try {
      const list = await window.shellApi.botRemove(id);
      setBots(list);
      setForm(null);
      formSnapshot.current = null;
      setConfirmDelete(false);
      onConfigIntent(null);
      onGo('bots');
      onRefresh();
      onToast('已删除该 Bot 档案', 'ok');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '删除失败', 'err');
    } finally { setBusy(null); }
  }, [configIntent?.botId, onConfigIntent, onGo, onRefresh, onToast]);

  /** submit() 内部 setForm(null) 即保存成功：自动回列表并清掉瞬态意图。 */
  useEffect(() => {
    if (form === null && configIntent !== null && formSnapshot.current !== null) {
      formSnapshot.current = null;
      onConfigIntent(null);
      onGo('bots');
    }
  }, [form, configIntent, onConfigIntent, onGo]);

  useEffect(() => { if (configIntent) setConfigTab('identity'); }, [configIntent]);

  /** 进入已有 Bot 的配置页就尝试读内核登录态：读到才回填并锁定，读不到保持手填。 */
  useEffect(() => {
    const id = configIntent?.mode === 'edit' ? configIntent.botId : undefined;
    if (!id) return;
    let alive = true;
    void window.shellApi.botLoginInfo(id).then((r) => {
      const uin = r.uin;
      if (!alive || !r.ok || !uin) return;
      setForm((cur) => {
        if (!cur) return cur;
        if (formSnapshot.current) formSnapshot.current = { ...formSnapshot.current, uin };
        return { ...cur, uin };
      });
      setLoginLock({ uin, nick: r.nick });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [configIntent?.mode, configIntent?.botId]);

  useEffect(() => {
    if (!configIntent || form === null) return;
    const inEditable = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null;
      if (!el || !el.tagName) return false;
      const tag = el.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
    };
    const TABS: Array<'identity' | 'connection' | 'advanced'> = ['identity', 'connection', 'advanced'];
    const onKey = (e: KeyboardEvent): void => {
      if (confirmBack) return; // 放弃确认弹层自己处理 Esc
      if (e.key === 'Escape') { e.preventDefault(); handleBack(); return; }
      if (inEditable(e.target)) return;
      const tabsRoot = document.querySelector('.config-tabs');
      if (!tabsRoot || !tabsRoot.contains(document.activeElement)) return;
      const i = TABS.indexOf(configTab);
      let next: number | null = null;
      if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = TABS.length - 1;
      if (next === null) return;
      e.preventDefault();
      setConfigTab(TABS[next]);
      document.getElementById(`tab-${TABS[next]}`)?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [configIntent, form, confirmBack, handleBack, configTab]);

  useEffect(() => {
    if (!toolOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      setToolOpen(false);
      toolBtnRef.current?.focus();
    };
    const onDown = (e: PointerEvent): void => {
      if (!toolMenuRef.current?.contains(e.target as Node)) setToolOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [toolOpen]);

  /** 配置页里打开详情抽屉（只看内核日志 / 登录态）：接入点已在「连接」tab 里管理。 */
  const openDetailFromConfig = (): void => {
    const b = bots.find((x) => x.id === configIntent?.botId);
    if (b) void openDetail(b);
  };

  /** 失败原因 → 分类（只按 startBot / waitReady 真实返回的中文原因判定，不猜）。 */
  const classify = (reason: string): FailKind => {
    if (/找不到.*入口|入口文件|未找到入口/.test(reason)) return 'entry';
    if (/正在运行|已被 Bot|单实例|正在停止/.test(reason)) return 'busy';
    if (/端口/.test(reason)) return 'port';
    if (/未就绪|未监听|没起来/.test(reason)) return 'timeout';
    if (/立即退出/.test(reason)) return 'exit';
    return 'other';
  };

  /** 轮询到 running（最长 60s）。返回真实结果，不做「大概成功了」的猜测。 */
  const waitRunning = async (id: string): Promise<{ ok: boolean; reason?: string }> => {
    for (let i = 0; i < 40; i += 1) {
      const st = await window.shellApi.botsStates();
      setStates(st);
      const s = st[id];
      if (s?.state === 'running') return { ok: true };
      if (s?.state === 'error') return { ok: false, reason: s.error ?? 'WebUI 未就绪' };
      if (s?.state === 'stopped' && i >= 2) return { ok: false, reason: s.error ?? '内核已退出' };
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return { ok: false, reason: '60 秒内 WebUI 仍未就绪' };
  };

  /** 启动 → 等 running → 切到内嵌 WebUI 并落在扫码登录页。 */
  const startAndLogin = async (bot: Bot): Promise<void> => {
    setNext({ bot, stage: 'starting' });
    const port = bot.port ?? 6099;
    const free = await window.shellApi.botsPortFree(port);
    if (!free) {
      setNext({ bot, stage: 'failed', kind: 'port', reason: `端口 ${port} 已被其它程序占用` });
      return;
    }
    const r = await window.shellApi.botStart(bot.id);
    if (!r.ok) {
      const reason = r.reason ?? '启动失败';
      setNext({ bot, stage: 'failed', kind: classify(reason), reason });
      await load();
      return;
    }
    await load();
    const wait = await waitRunning(bot.id);
    if (!wait.ok) {
      const reason = wait.reason ?? 'WebUI 未就绪';
      setNext({ bot, stage: 'failed', kind: classify(reason), reason });
      await load();
      return;
    }
    // WebUI 入口统一读 settings.lastRoute：先把它指到扫码页，再切视图，落地页才不会是概览。
    await window.shellApi.saveSettings({ lastRoute: '/qq_login' });
    setNext(null);
    onGo('webui');
    onToast('内核已就绪，去扫码登录', 'ok');
  };

  /** 换端口：真的 allocatePort 找空闲端口 + 落盘档案，然后重试启动。 */
  const changePortAndRetry = async (bot: Bot): Promise<void> => {
    const port = await window.shellApi.botAllocatePort((bot.port ?? 6099) + 1);
    const saved = await window.shellApi.botSave({
      id: bot.id, name: bot.name, uin: bot.uin, backend: bot.backend,
      runtimeRoot: bot.runtimeRoot, port, autoStart: bot.autoStart,
      connect: bot.connect, advanced: bot.advanced
    });
    if (!saved.ok) { onToast(saved.reason ?? '换端口失败', 'err'); return; }
    setBots(saved.bots);
    const updated = saved.bots.find((b) => b.id === bot.id) ?? { ...bot, port };
    onToast(`端口已换到 ${port}`, 'ok');
    await startAndLogin(updated);
  };

  const configActive = form !== null && configIntent !== null;

  return (
    <div className={configActive ? 'config-host' : 'page'}>
      {configActive && form && configIntent ? (
        <div className="page config-page" data-mode={configIntent.mode === 'new' ? 'create' : 'edit'}>
          <div className="config-head">
            <button className="btn btn-ghost btn-icon btn-sm config-back" aria-label="返回 Bot 列表" onClick={handleBack}>
              <Icon name="left" size={16} />
            </button>
            <div className="config-heading">
              <h1 className="config-title">{configIntent.mode === 'new' ? '新建 Bot 配置' : '编辑 Bot 配置'}</h1>
              <p className="config-sub">{configIntent.mode === 'edit'
                ? `QQ ${form.uin} · ${form.backend} · :${form.port || '—'}`
                : '本地实例 · 尚未运行'}</p>
            </div>
            <div className="config-actions">
              {configIntent.mode === 'edit' ? (
                <button className="config-delete" disabled={busy === 'form'} onClick={() => setConfirmDelete(true)}>
                  <Icon name="trash" size={14} />删除实例
                </button>
              ) : null}
            </div>
          </div>

          <div className="config-tabbar">
            <div className="config-tabs" role="tablist" aria-label="Bot 配置分段">
              {([
                ['identity', '身份'], ['connection', '连接'], ['advanced', '高级']
              ] as const).map(([key, label]) => (
                <button key={key} id={`tab-${key}`} className={`config-tab${configTab === key ? ' active' : ''}`}
                  role="tab" aria-selected={configTab === key} aria-controls={`panel-${key}`}
                  tabIndex={configTab === key ? 0 : -1} onClick={() => setConfigTab(key)}>
                  {label}
                  {key === 'connection' ? <span className="config-tab-count">
                    {ENDPOINT_SPECS.reduce((n, s) => n + (eps?.network?.[s.kind]?.length ?? 0), 0)}
                  </span> : null}
                </button>
              ))}
            </div>
            <div className="config-tab-tools">
              <span className="config-status"><i className={`dot ${dirty ? 'warn' : 'ok'}`} />{dirty ? '有未保存更改' : '已是最新'}</span>
              <button className="btn btn-ghost btn-sm" disabled={!dirty} onClick={undoForm}>撤销</button>
              <button className="btn btn-primary config-save" disabled={busy === 'form'} onClick={() => void submit()}>
                {configIntent.mode === 'new' ? '创建并保存' : '保存'}
              </button>
            </div>
          </div>

          <div id="panel-identity" role="tabpanel" aria-labelledby="tab-identity" tabIndex={0}
            className="config-panel" hidden={configTab !== 'identity'}>
            {configTab === 'identity' ? (
              <>
                <ConfigSection title="账号身份" desc="QQ 账号、实例显示名与底座类型">
                  <div className="config-grid">
                    <div className={`field${loginLock ? ' config-uin-locked' : ''}`}>
                      <span className="field-label">
                        QQ 号
                        {loginLock ? <span className="config-uin-badge">登录读取 · 已锁定</span> : null}
                      </span>
                      <div className="row">
                        <input className="input" value={form.uin} placeholder="登录后自动读取，或手动输入"
                          readOnly={Boolean(loginLock)}
                          onChange={(e) => setForm({ ...form, uin: e.target.value })} />
                        {loginLock ? (
                          <button className="btn" onClick={unlockUin}>解锁</button>
                        ) : configIntent.mode === 'edit' ? (
                          <button className="btn" disabled={busy === 'login'} onClick={() => void refreshLoginUin()}>
                            <Icon name="refresh" size={13} />读取登录号
                          </button>
                        ) : null}
                      </div>
                      <span className="field-hint config-hint">
                        {loginLock
                          ? `来自内核当前登录${loginLock.nick ? `（${loginLock.nick}）` : ''}；解锁前不可手改。`
                          : configIntent.mode === 'edit'
                            ? '内核已登录时可一键读取并锁定；未登录仍可手填。'
                            : '新建档案先手填；启动并登录后会自动校正。'}
                      </span>
                    </div>
                    <label className="field">
                      <span className="field-label">显示名称</span>
                      <input className="input" value={form.name} placeholder="留空自动生成 Bot-xxxx"
                        onChange={(e) => setForm({ ...form, name: e.target.value })} />
                    </label>
                  </div>
                </ConfigSection>
                <ConfigSection title="运行场景" desc="运行端与运行时目录决定内核从哪里启动">
                  <div className="config-grid">
                    <label className="field">
                      <span className="field-label">运行端</span>
                      <select className="select" value={form.backend}
                        onChange={(e) => setForm({ ...form, backend: e.target.value as Bot['backend'] })}>
                        {(frameworks.length > 0 ? frameworks : [
                          { id: 'napcat', name: 'NapCat', available: true, version: '', entry: '', summary: '', docs: '' },
                          { id: 'snowcat', name: 'SnowCat', available: true, version: '', entry: '', summary: '', docs: '' },
                          { id: 'snowluma', name: 'SnowLuma', available: true, version: '', entry: '', summary: '', docs: '' }
                        ]).map((f) => (
                          <option key={f.id} value={f.id} disabled={frameworks.length > 0 && !f.available}>
                            {BACKEND_TIER[f.id] ? `${BACKEND_TIER[f.id]} ${f.name}` : f.name}{frameworks.length > 0 ? (f.available ? ` · ${f.version || '已检测'}` : ' · 未找到入口') : ''}
                          </option>
                        ))}
                      </select>
                      {frameworks.length > 0 ? (
                        <span className="field-hint config-hint">
                          {frameworks.find((f) => f.id === form.backend)?.summary ?? ''}
                        </span>
                      ) : null}
                    </label>
                    <label className="field config-field--wide">
                      <span className="field-label">运行时根目录</span>
                      <div className="row">
                        <input className="input" value={form.runtimeRoot} placeholder="包含 napcat.mjs 的目录"
                          onChange={(e) => setForm({ ...form, runtimeRoot: e.target.value })} />
                        <button className="btn" onClick={() => void window.shellApi.browsePath('directory', '选择运行时目录')
                          .then((p) => { if (p) setForm({ ...form, runtimeRoot: p }); })}>浏览</button>
                      </div>
                      <span className="field-hint config-hint">
                        保存时会把配置合并写到「运行时目录\config\webui.json」与该 QQ 的 onebot11_&lt;QQ&gt;.json（内核真正读取的位置）。
                        同一运行时同时只能跑一个账号，且只能有一个 WebUI 端口。
                      </span>
                    </label>
                  </div>
                </ConfigSection>
              </>
            ) : null}
          </div>

          <div id="panel-connection" role="tabpanel" aria-labelledby="tab-connection" tabIndex={0}
            className="config-panel" hidden={configTab !== 'connection'}>
            {configTab === 'connection' ? (
              <>
                <ConfigSection title="已配置的连接" desc="Bot 启动后这些通道会同时开启，可以多类型组合"
                  aside={`${ENDPOINT_SPECS.reduce((n, s) => n + (eps?.network?.[s.kind]?.length ?? 0), 0)} 项`}>
                  {epDirty && epBot ? (
                    <div className="notice ep-dirty-notice" style={{ marginBottom: 12 }}>
                      <Dot state="warn" />
                      <div className="grow">
                        <div className="notice-text">连接配置已写入内核，需重启该 Bot 生效</div>
                        <div className="notice-time">内核只在启动时读一次 onebot11 配置；不重启，改了也不会生效。</div>
                      </div>
                      <button className="btn btn-primary btn-sm" disabled={epBusy} onClick={() => void restartDetail(epBot)}>立即重启</button>
                    </div>
                  ) : null}
                  {eps && eps.ok && eps.counts.enabled === 0 ? (
                    <div className="notice" style={{ marginBottom: 12 }}>
                      <Dot state="warn" />
                      <div className="grow">
                        <div className="notice-text">当前没有已启用的连接</div>
                        <div className="notice-time">至少启用一条，你的应用端框架才连得上这只 Bot。</div>
                      </div>
                    </div>
                  ) : null}
                  {eps && !eps.ok ? (
                    <div className="notice" style={{ marginBottom: 12 }}>
                      <Dot state="err" />
                      <div className="grow">
                        <div className="notice-text">{eps.reason ?? '读取接入点失败'}</div>
                        <div className="notice-time">{eps.path || '—'}</div>
                      </div>
                    </div>
                  ) : null}
                  <div className="conn-list">
                    {ENDPOINT_SPECS.flatMap((spec) => (eps?.network?.[spec.kind] ?? []).map((raw, index) => {
                      const obj = raw as Record<string, unknown>;
                      const enabled = obj.enable !== false;
                      return (
                        <div key={`${spec.kind}-${index}`} className={`conn-row${enabled ? '' : ' off'}`}>
                          <span className="conn-badge">{EP_BADGE[spec.kind]}</span>
                          <div className="conn-main">
                            <div className="conn-name">
                              {String(obj.name || `${spec.label}-${index + 1}`)}
                              <span className={`conn-flag${enabled ? ' on' : ''}`}>{enabled ? '启用' : '停用'}</span>
                            </div>
                            <div className="conn-meta">
                              {epTarget(spec, obj)}
                              {obj.messagePostFormat ? ` · ${String(obj.messagePostFormat)}` : ''}
                              {obj.heartInterval ? ` · 心跳 ${String(obj.heartInterval)}ms` : ''}
                            </div>
                          </div>
                          <div className="conn-ops">
                            <button className="icon-action" title={enabled ? '停用此连接' : '启用此连接'} disabled={epBusy}
                              onClick={() => void toggleEp(spec.kind, index, !enabled)}>
                              <Icon name={enabled ? 'stop' : 'play'} size={14} />
                            </button>
                            <button className="icon-action" title="编辑连接" disabled={epBusy}
                              onClick={() => openEpForm(spec.kind, index)}><Icon name="edit" size={14} /></button>
                            <button className="icon-action" title="删除连接" disabled={epBusy}
                              onClick={() => setEpConfirm({ kind: spec.kind, index, name: String(obj.name ?? '') })}>
                              <Icon name="trash" size={14} />
                            </button>
                          </div>
                        </div>
                      );
                    }))}
                    {!eps || ENDPOINT_SPECS.every((s) => (eps?.network?.[s.kind]?.length ?? 0) === 0) ? (
                      <div className="conn-empty">还没有连接：用下方「新增」添加第一条</div>
                    ) : null}
                  </div>
                </ConfigSection>

                <ConfigSection title="WebUI 端口" desc="内核管理面板的监听端口，留空由底座自动分配">
                  <div className="config-grid">
                    <label className="field">
                      <span className="field-label">WebUI 端口</span>
                      <input className="input" value={form.port} placeholder="留空自动分配"
                        onChange={(e) => setForm({ ...form, port: e.target.value })} />
                    </label>
                  </div>
                </ConfigSection>
                <div className="conn-addbar">
                  <span className="conn-addbar-label">新增</span>
                  {EP_ADD_ORDER.map((kind) => (
                    <button key={kind} className="conn-add-btn" disabled={epBusy || !eps?.ok || configIntent.mode === 'new'}
                      title={configIntent.mode === 'new' ? '先保存 Bot 档案，再新增连接' : specOf(kind)?.summary}
                      onClick={() => openEpForm(kind, null)}>
                      <Icon name="plus" size={12} />{EP_ADD_LABEL[kind]}
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>

          <div id="panel-advanced" role="tabpanel" aria-labelledby="tab-advanced" tabIndex={0}
            className="config-panel" hidden={configTab !== 'advanced'}>
            {configTab === 'advanced' ? (
              <>
                <ConfigSection title="OneBot 行为" desc="协议层上报与文件转换开关">
                  <div className="switch-list">
                    <label className="switch-row">
                      <Switch on={form.parseMultMsg} label="启用合并消息上报解析"
                        onChange={(v) => setForm({ ...form, parseMultMsg: v })} />
                      <span className="switch-row-text">
                        <span className="switch-row-title">启用合并消息上报解析</span>
                        <span className="switch-row-desc">把合并转发消息展开成消息列表上报给客户端</span>
                      </span>
                    </label>
                    <label className="switch-row">
                      <Switch on={form.autoRestart} label="离线自动重启"
                        onChange={(v) => setForm({ ...form, autoRestart: v })} />
                      <span className="switch-row-text">
                        <span className="switch-row-title">离线自动重启</span>
                        <span className="switch-row-desc">Bot 档案层记录；由底座在掉线后尝试重新拉起内核</span>
                      </span>
                    </label>
                  </div>
                </ConfigSection>
                <ConfigSection title="日志" desc="控制台日志详细度；修改后需保存 Bot 档案">
                  <div className="config-grid">
                    <label className="field config-field--wide">
                      <span className="field-label">控制台日志等级</span>
                      <select className="select" value={form.logLevel} onChange={(e) => setForm({ ...form, logLevel: e.target.value })}>
                        <option value="debug">debug（排查问题用）</option>
                        <option value="info">info（默认）</option>
                        <option value="warn">warn</option>
                        <option value="error">error</option>
                      </select>
                      <span className="field-hint config-hint">心跳与重连间隔已移到「连接」tab：每条连接各自设置，不再在这里重复。</span>
                    </label>
                  </div>
                </ConfigSection>
                <div className="config-link-row">
                  <button className="config-link" onClick={openDetailFromConfig}>看内核日志 → 详情</button>
                </div>
              </>
            ) : null}
          </div>

          <div className="config-footnote">
            {configIntent.mode === 'edit' ? '连接配置写入内核后需重启该 Bot 才生效；身份与档案字段点「保存」生效' : '修改在保存前仅在本页有效，关闭窗口不会保留'}
          </div>
        </div>
      ) : (
        <>
      <PageHead
        eyebrow="BOTS"
        title="Bot 实例"
        desc="一份运行时 + 多条账号档案：每条档案有自己的 QQ 号与 OneBot 配置；同一运行时同时只能跑一个账号（QQ 单实例互斥），换号靠启停。"
        actions={
          <>
            <div className="tool-menu instance-tools" ref={toolMenuRef}>
              <button ref={toolBtnRef} className="btn btn-ghost btn-sm instance-tools-trigger"
                aria-haspopup="menu" aria-expanded={toolOpen} onClick={() => setToolOpen(!toolOpen)}>
                实例工具 <span className="instance-tools-caret"><Icon name="right" size={12} /></span>
              </button>
              {toolOpen ? (
                <div className="tool-menu-pop instance-tools-menu" role="menu">
                  <button role="menuitem" onClick={() => { setToolOpen(false); onGo('chat'); }}>
                    <span className="row" style={{ gap: 8 }}><Icon name="chat" size={13} />打开聊天</span>
                    <span className="instance-tools-shortcut">Ctrl+3</span>
                  </button>
                  <button role="menuitem" onClick={() => { setToolOpen(false); onGo('terminal'); }}>
                    <span className="row" style={{ gap: 8 }}><Icon name="terminal" size={13} />打开终端</span>
                    <span className="instance-tools-shortcut">Ctrl+6</span>
                  </button>
                  <button role="menuitem" onClick={() => { setToolOpen(false); onGo('debug'); }}>
                    <span className="row" style={{ gap: 8 }}><Icon name="debug" size={13} />打开调试台</span>
                    <span className="instance-tools-shortcut">Ctrl+7</span>
                  </button>
                </div>
              ) : null}
            </div>
            <button className="btn" onClick={() => void load()}><Icon name="refresh" size={14} />刷新</button>
            <button className="btn btn-primary" onClick={() => enterConfig(
              { ...EMPTY, runtimeRoot: bots[0]?.runtimeRoot ?? '' }, { mode: 'new' }
            )}>
              <Icon name="plus" size={14} />新建 Bot
            </button>
          </>
        }
      />

      {next ? (
        <Card pad>
          <div className="spread" style={{ alignItems: 'flex-start' }}>
            <div className="grow">
              <div className="eyebrow">NEXT STEP · 下一步</div>
              <div className="strong" style={{ marginTop: 6 }}>
                {next.stage === 'saved' ? `Bot「${next.bot.name}」已保存`
                  : next.stage === 'starting' ? `正在启动「${next.bot.name}」…`
                  : `「${next.bot.name}」没启动起来`}
              </div>
              <div className="tiny faint" style={{ marginTop: 4 }}>
                {next.stage === 'saved'
                  ? `档案已写好：QQ ${next.bot.uin} · WebUI :${next.bot.port ?? '—'}。点右边按钮启动它并扫码登录，才算真的能用。`
                  : next.stage === 'starting'
                  ? `已拉起内核，正在等 WebUI :${next.bot.port ?? '—'} 就绪（冷启动可能要几十秒，别急）。`
                  : '下面这条是内核/外壳给出的原始原因，按它给的动作处理，不用猜。'}
              </div>
            </div>
            <button className="btn btn-ghost btn-icon btn-sm" aria-label="关闭引导" title="关闭"
              onClick={() => setNext(null)}><Icon name="close" size={15} /></button>
          </div>

          {next.stage === 'failed' ? (
            <div className="notice" style={{ marginTop: 12 }}>
              <Dot state="err" />
              <div className="grow">
                <div className="notice-text">{next.reason}</div>
                <div className="notice-time">{FAIL_HINT[next.kind ?? 'other']}</div>
              </div>
            </div>
          ) : null}

          <div className="row" style={{ marginTop: 12 }}>
            {next.stage === 'saved' ? (
              <button className="btn btn-primary" onClick={() => void startAndLogin(next.bot)}>
                <Icon name="play" size={14} />立即启动并登录
              </button>
            ) : null}

            {next.stage === 'starting' ? (
              <button className="btn btn-primary" disabled>启动中…（等 WebUI 就绪）</button>
            ) : null}

            {next.stage === 'failed' ? (
              <>
                {next.kind === 'entry' ? (
                  <button className="btn btn-primary" onClick={() => onGo('components')}>去组件页安装 / 修复运行时</button>
                ) : null}
                {next.kind === 'entry' ? (
                  <button className="btn" onClick={() => enterConfig({
                    id: next.bot.id, name: next.bot.name, uin: next.bot.uin, backend: next.bot.backend,
                    runtimeRoot: next.bot.runtimeRoot, port: String(next.bot.port ?? ''),
                    wsUrl: next.bot.connect.websocketClients[0]?.url ?? 'http://127.0.0.1:3000',
                    heartbeat: String((next.bot.advanced.heartbeat as number) ?? 30000),
                    reconnect: String((next.bot.advanced.reconnect as number) ?? 5000),
                    logLevel: String((next.bot.advanced.logLevel as string) ?? 'info'),
                    autoRestart: Boolean(next.bot.advanced.autoRestart),
                    parseMultMsg: Boolean(next.bot.advanced.parseMultMsg)
                  }, { mode: 'edit', botId: next.bot.id })}>换运行时目录</button>
                ) : null}
                {next.kind === 'busy' ? (
                  <button className="btn btn-primary" onClick={() => setNext(null)}>去列表里停止正在运行的那只</button>
                ) : null}
                {next.kind === 'port' ? (
                  <button className="btn btn-primary" onClick={() => void changePortAndRetry(next.bot)}>换端口并重试</button>
                ) : null}
                {next.kind === 'timeout' || next.kind === 'exit' || next.kind === 'other' ? (
                  <button className="btn btn-primary" onClick={() => void openDetail(next.bot)}>看这个 Bot 的内核日志</button>
                ) : null}
                <button className="btn" onClick={() => void startAndLogin(next.bot)}>再试一次</button>
              </>
            ) : null}

            <button className="btn btn-ghost" onClick={() => setNext(null)}>稍后</button>
          </div>
        </Card>
      ) : null}

      {bots.length === 0 ? (
        <Card>
          <Empty icon="bot" text="还没有 Bot 档案" hint="新建 Bot 只需：运行时目录 + QQ 号，端口自动分配" />
        </Card>
      ) : (
        <div className="bot-grid">
          {bots.map((b) => {
            const st = states[b.id]?.state ?? 'stopped';
            const label = st === 'running' ? '运行中' : st === 'starting' ? '已启动' : st === 'error' ? '异常' : '已停止';
            const cnt = counts[b.id];
            const metric = status?.botMetrics?.[b.id];
            const running = st === 'running' || st === 'starting';
            // 只画真的算出来的点：null 表示「这一帧没算出来」，补 0 就是编数
            const cpuPoints = (metric?.series ?? [])
              .map((p) => p.cpu)
              .filter((v): v is number => v !== null && v !== undefined);
            const cpuText = metric?.cpu === null || metric?.cpu === undefined ? '—' : `${metric.cpu}%`;
            const memText = metric?.memMb === null || metric?.memMb === undefined ? '—' : `${Math.round(metric.memMb)}MB`;
            const metricTip = !running
              ? '该 Bot 未运行：不采样资源（灰态不画折线）'
              : metric?.sampling ?? `每 3 秒采样一次 · CPU 为整机占比`;
            return (
              <Card key={b.id} className="bot-card">
                <div className="bot-top">
                  <div className="avatar">
                    <div className="face" style={{ background: 'linear-gradient(140deg,#8f7ad6,#d07ab0)' }}>{b.uin.slice(-2)}</div>
                    <span className={`status-dot ${st === 'running' ? 'ok' : st === 'starting' ? 'busy' : st === 'error' ? 'err' : ''}`} />
                  </div>
                  <div className="grow">
                    <div className="bot-name">{b.name}</div>
                    <div className="bot-meta">
                      <span>QQ {b.uin.slice(0, 3)}****{b.uin.slice(-3)}</span>
                      <span>·</span>
                      <span className="bot-tag">{b.backend}</span>
                    </div>
                  </div>
                </div>

                <div className="bot-body">
                  <div className="wrap">
                    <Chip kind={st === 'running' ? 'ok' : st === 'error' ? 'danger' : st === 'starting' ? 'info' : 'plain'}>
                      <Icon name="link" size={12} />{label}
                    </Chip>
                    <Chip>WebUI :{b.port ?? '—'}</Chip>
                    {/* 对外 N 路：从 onebot11_<uin>.json 真实统计（D10），不再打 404 的 GetOneBotList */}
                    <Chip kind={(cnt?.enabled ?? 0) > 0 ? 'info' : 'plain'}>
                      对外 {cnt?.enabled ?? 0}/{cnt?.total ?? 0} 路
                    </Chip>
                  </div>

                  {/* B2：CPU% · 内存MB 一行 + 近 60s 折线。拿不到就显示「—」并说明原因。 */}
                  <div className={`bot-res${running ? '' : ' idle'}`} title={metricTip}>
                    <span className="bot-res-item"><Icon name="cpu" size={11} />{cpuText}</span>
                    <span className="bot-res-item"><Icon name="memory" size={11} />{memText}</span>
                    <span className="bot-res-note">{running ? '近 60s' : '未运行'}</span>
                  </div>
                  {running && cpuPoints.length >= 2 ? (
                    <div className="bot-spark">
                      <AreaChart
                        values={cpuPoints.slice(-20)}
                        color="var(--accent)"
                        height={34}
                        max={Math.max(10, Math.ceil(Math.max(...cpuPoints) * 1.25))}
                      />
                    </div>
                  ) : null}
                </div>

                <div className="bot-foot">
                  <div className="bot-actions">
                    <button className="icon-action" title="在浏览器打开 WebUI"
                      onClick={() => void window.shellApi.openExternal(`http://127.0.0.1:${b.port ?? 6099}/webui/`)}>
                      <Icon name="terminal" size={15} />
                    </button>
                    <button className="icon-action" title="编辑" onClick={() => enterConfig({
                      id: b.id, name: b.name, uin: b.uin, backend: b.backend,
                      runtimeRoot: b.runtimeRoot, port: String(b.port ?? ''),
                      wsUrl: b.connect.websocketClients[0]?.url ?? '',
                      heartbeat: String((b.advanced.heartbeat as number) ?? 30000),
                      reconnect: String((b.advanced.reconnect as number) ?? 5000),
                      logLevel: String((b.advanced.logLevel as string) ?? 'info'),
                      autoRestart: Boolean(b.advanced.autoRestart),
                      parseMultMsg: Boolean(b.advanced.parseMultMsg)
                    }, { mode: 'edit', botId: b.id })}><Icon name="gear" size={15} /></button>
                    <button className="icon-action" disabled={busy === b.id}
                      title={st === 'stopped' ? '启动' : '停止'} onClick={() => void (st === 'stopped' ? start(b.id) : stop(b.id))}>
                      <Icon name={st === 'stopped' ? 'play' : 'stop'} size={15} />
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
        </>
      )}

      {detail ? (
        <Drawer
          title={<span className="row" style={{ gap: 8 }}><Icon name="bot" size={15} />{detail.name}</span>}
          onClose={() => setDetail(null)}
          footer={
            <>
              <button className="btn" onClick={() => void window.shellApi.openExternal(`http://127.0.0.1:${detail.port ?? 6099}/webui/`)}>浏览器打开 WebUI</button>
              <button className="btn" disabled={loginBusy} onClick={() => {
                setLoginBusy(true);
                void window.shellApi.botQuickLoginList(detail.id).then(setQuickUins).finally(() => setLoginBusy(false));
              }}>刷新可登录账号</button>
              <button className="btn" onClick={() => void window.shellApi.botLog(detail.id, 150).then(setLogs)}>刷新日志</button>
            </>
          }
        >
          <dl className="kv">
            <dt>QQ</dt><dd className="mono">{detail.uin}</dd>
            <dt>运行端</dt><dd>{detail.backend}</dd>
            <dt>端口</dt><dd className="mono">{detail.port ?? '—'}</dd>
            <dt>工作目录</dt><dd className="mono tiny" title={dirs?.work}>{dirs?.work ?? '—'}</dd>
            <dt>配置目录</dt><dd className="mono tiny" title={dirs?.config}>{dirs?.config ?? '—'}</dd>
            <dt>日志文件</dt><dd className="mono tiny" title={dirs?.log}>{dirs?.log ?? '—'}</dd>
          </dl>
          <div>
            <div className="spread" style={{ marginBottom: 8 }}>
              <span className="small strong">登录</span>
              <span className="tiny faint">登录态失效时点下方扫码重新登录</span>
            </div>
            <div className="wrap" style={{ marginBottom: 14 }}>
              <button className="btn btn-primary btn-sm" onClick={() => void window.shellApi.openExternal(`http://127.0.0.1:${detail.port ?? 6099}/webui/#/qq_login`)}>
                扫码登录
              </button>
              {quickUins.length > 0 ? (
                quickUins.map((u) => (
                  <button key={u} className="btn btn-sm" title={`切换快速登录账号 ${u}`} onClick={() => {
                    void window.shellApi.botSetQuickLogin(detail.id, u).then((r) => onToast(r.ok ? `已切换到 ${u}（重启生效）` : (r.reason ?? '切换失败'), r.ok ? 'ok' : 'err'));
                  }}>
                    {u}
                  </button>
                ))
              ) : (
                <span className="tiny faint">未获取到可快速登录账号（需 WebUI 已就绪）</span>
              )}
            </div>
          </div>

          <div>
            <div className="spread" style={{ marginBottom: 8 }}>
              <span className="small strong">内核日志（尾部）</span>
              <span className="tiny faint">{logs.length} 行</span>
            </div>
            <div className="log-box">
              {logs.length === 0 ? <div className="log-line">暂无输出：启动一次 Bot 后再看</div> : logs.map((l, i) => (
                <div key={i} className={`log-line ${/error|失败|异常/i.test(l) ? 'err' : /warn/i.test(l) ? 'warn' : ''}`}>{l}</div>
              ))}
            </div>
          </div>
        </Drawer>
      ) : null}

      {!configActive && form ? (
        <Modal
          title={form.id ? '编辑 Bot' : '新建 Bot'}
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setForm(null)}>取消</button>
              <button className="btn btn-primary" onClick={() => void submit()}>保存</button>
            </>
          }
        >
          <div className="grid-2">
            <label className="field">
              <span className="field-label">显示名称</span>
              <input className="input" value={form.name} placeholder="留空自动生成 Bot-xxxx"
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">QQ 号</span>
              <input className="input" value={form.uin} placeholder="纯数字"
                onChange={(e) => setForm({ ...form, uin: e.target.value })} />
            </label>
          </div>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">运行端</span>
              <select className="select" value={form.backend}
                onChange={(e) => setForm({ ...form, backend: e.target.value as Bot['backend'] })}>
                {(frameworks.length > 0 ? frameworks : [
                  { id: 'napcat', name: 'NapCat', available: true, version: '', entry: '', summary: '', docs: '' },
                  { id: 'snowcat', name: 'SnowCat', available: true, version: '', entry: '', summary: '', docs: '' },
                  { id: 'snowluma', name: 'SnowLuma', available: true, version: '', entry: '', summary: '', docs: '' }
                ]).map((f) => (
                  <option key={f.id} value={f.id} disabled={frameworks.length > 0 && !f.available}>
                    {BACKEND_TIER[f.id] ? `${BACKEND_TIER[f.id]} ${f.name}` : f.name}{frameworks.length > 0 ? (f.available ? ` · ${f.version || '已检测'}` : ' · 未找到入口') : ''}
                  </option>
                ))}
              </select>
              {frameworks.length > 0 ? (
                <span className="field-hint">
                  {frameworks.find((f) => f.id === form.backend)?.summary ?? ''}
                </span>
              ) : null}
            </label>
            <label className="field">
              <span className="field-label">WebUI 端口</span>
              <input className="input" value={form.port} placeholder="留空自动分配"
                onChange={(e) => setForm({ ...form, port: e.target.value })} />
            </label>
          </div>
          <label className="field">
            <span className="field-label">运行时根目录</span>
            <div className="row">
              <input className="input" value={form.runtimeRoot} placeholder="包含 napcat.mjs 的目录"
                onChange={(e) => setForm({ ...form, runtimeRoot: e.target.value })} />
              <button className="btn" onClick={() => void window.shellApi.browsePath('directory', '选择运行时目录')
                .then((p) => { if (p) setForm({ ...form, runtimeRoot: p }); })}>浏览</button>
            </div>
            <span className="field-hint">
              保存时会把配置合并写到「运行时目录\config\webui.json」与该 QQ 的 onebot11_&lt;QQ&gt;.json（内核真正读取的位置）。
              同一运行时同时只能跑一个账号，且只能有一个 WebUI 端口。
            </span>
          </label>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">心跳间隔（ms）</span>
              <input className="input" value={form.heartbeat} onChange={(e) => setForm({ ...form, heartbeat: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">重连间隔（ms）</span>
              <input className="input" value={form.reconnect} onChange={(e) => setForm({ ...form, reconnect: e.target.value })} />
            </label>
          </div>
          <div className="grid-2">
            <label className="field">
              <span className="field-label">日志级别</span>
              <select className="select" value={form.logLevel} onChange={(e) => setForm({ ...form, logLevel: e.target.value })}>
                <option value="debug">debug</option>
                <option value="info">info</option>
                <option value="warn">warn</option>
                <option value="error">error</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">离线自动重启</span>
              <select className="select" value={form.autoRestart ? 'on' : 'off'}
                onChange={(e) => setForm({ ...form, autoRestart: e.target.value === 'on' })}>
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">OneBot 反向 WS 地址</span>
            <input className="input" value={form.wsUrl} placeholder="ws://127.0.0.1:6199/ws"
              onChange={(e) => setForm({ ...form, wsUrl: e.target.value })} />
          </label>
        </Modal>
      ) : null}

      {epForm ? (() => {
        const spec = specOf(epForm.kind);
        if (!spec) return null;

        const setField = (key: string, value: unknown): void => {
          const errors = { ...epForm.errors };
          delete errors[key];
          setEpForm({ ...epForm, item: { ...epForm.item, [key]: value }, errors });
        };

        /** 参考图的字段顺序：名称 / 格式 / 监听 / 端口 / 路径(URL) / 角色 / 心跳 / 上报 / 推送 / Token / 调试。 */
        const ORDER: Record<string, number> = {
          name: 1, messagePostFormat: 2, host: 3, port: 4, url: 5, heartInterval: 6,
          reportSelfMessage: 7, enableForcePushEvent: 8, token: 9, reconnectInterval: 10,
          verifyCertificate: 11, enableCors: 12, enableWebsocket: 13, debug: 20
        };
        const FORM_FIELDS = spec.fields.filter((f) => f.key !== 'enable')
          .sort((a, b) => (ORDER[a.key] ?? 50) - (ORDER[b.key] ?? 50));
        const SWITCHES = FORM_FIELDS.filter((f) => f.type === 'switch');
        const INPUTS = FORM_FIELDS.filter((f) => f.type !== 'switch');

        const fieldNode = (f: EndpointFieldSpec): JSX.Element => {
          const raw = epForm.item[f.key];
          const err = epForm.errors[f.key];
          const control = f.type === 'select' ? (
            <select className="select" value={String(raw ?? f.options?.[0] ?? '')}
              onChange={(e) => setField(f.key, e.target.value)}>
              {(f.options ?? []).map((o) => <option key={o} value={o}>
                {o === 'array' ? 'Array（结构化数组，推荐）' : o === 'string' ? 'String（字符串）' : o}
              </option>)}
            </select>
          ) : (
            <input
              className="input"
              type={f.type === 'number' ? 'number' : 'text'}
              value={String(raw ?? '')}
              placeholder={f.placeholder}
              onChange={(e) => setField(f.key, e.target.value)}
            />
          );
          return (
            <label key={f.key} className={`field${f.wide ? ' config-field--wide' : ''}`}>
              <span className="field-label">{f.label}{f.key === 'name' || f.key === 'host' || f.key === 'port' || f.key === 'url' ? ' *' : ''}</span>
              {control}
              {err
                ? <span className="field-hint" style={{ color: 'var(--danger)' }}>{err}</span>
                : f.hint ? <span className="field-hint">{f.hint}</span> : null}
            </label>
          );
        };

        const switchNode = (f: EndpointFieldSpec): JSX.Element => (
          <label key={f.key} className="ep-switch-field" title={f.hint}>
            <Switch on={Boolean(epForm.item[f.key])} label={f.label} onChange={(v) => setField(f.key, v)} />
            <span>{f.label}</span>
          </label>
        );

        return (
          <Modal
            wide
            title={`${epForm.index === null ? '新增' : '编辑'}${spec.kind === 'httpClients' ? 'HTTP Webhook' : spec.label.replace('Websocket', 'WS')}`}
            subtitle={spec.summary}
            onClose={() => { if (!epBusy) setEpForm(null); }}
            footer={
              <>
                <label className="ep-switch-field ep-enable" title="保存后是否启用这条连接">
                  <Switch on={Boolean(epForm.item.enable)} label="启用此连接" onChange={(v) => setField('enable', v)} />
                  <span>启用此连接</span>
                </label>
                <button className="btn" disabled={epBusy} onClick={() => setEpForm(null)}>取消</button>
                <button className="btn btn-primary" disabled={epBusy} onClick={() => void submitEp()}>
                  {epBusy ? '写入中…' : '保存连接'}
                </button>
              </>
            }
          >
            <div className="config-grid ep-form-grid">{INPUTS.map(fieldNode)}</div>
            {SWITCHES.length > 0 ? <div className="ep-switch-grid">{SWITCHES.map(switchNode)}</div> : null}
            <div className="ep-form-path">
              目标文件：<span className="mono">{eps?.path ?? '—'}</span>
              <span className="ep-form-note"> · 只覆盖本表单字段，其余内容原样保留并自动备份</span>
            </div>
          </Modal>
        );
      })() : null}

      {epConfirm ? (
        <Modal
          title="删除接入点"
          onClose={() => setEpConfirm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEpConfirm(null)}>取消</button>
              <button className="btn btn-primary" onClick={() => {
                const target = epConfirm;
                setEpConfirm(null);
                void removeEp(target.kind, target.index);
              }}>删除</button>
            </>
          }
        >
          <div className="small">确定删除「{epConfirm.name || '未命名'}」这条接入点？</div>
          <div className="tiny faint" style={{ marginTop: 6, lineHeight: 1.6 }}>
            只删这一条，配置里其它接入点不动；写盘前会自动备份，误删可从 <code>.bak.&lt;时间戳&gt;</code> 找回。
            删除后同样需要重启该 Bot 才生效。
          </div>
        </Modal>
      ) : null}

      {confirmBack ? (
        <Modal
          title="放弃修改？"
          onClose={() => setConfirmBack(false)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmBack(false)}>继续编辑</button>
              <button className="btn btn-primary" onClick={leaveConfig}>放弃修改</button>
            </>
          }
        >
          <div className="small">本页的改动还没有保存，返回列表后会丢失。</div>
          <div className="tiny faint" style={{ marginTop: 6 }}>已保存到内核档案的内容不受影响。</div>
        </Modal>
      ) : null}

      {confirmDelete ? (
        <Modal
          title="删除 Bot 实例"
          subtitle="只删除底座里的这条档案，运行时目录与内核配置文件不会被删除"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button className="btn" onClick={() => setConfirmDelete(false)}>取消</button>
              <button className="btn btn-danger" disabled={busy === 'form'} onClick={() => void deleteBot()}>
                {busy === 'form' ? '删除中…' : '确认删除'}
              </button>
            </>
          }
        >
          <div className="small">确定删除「{form?.name || `QQ ${form?.uin ?? '—'}`}」这条 Bot 档案？</div>
          <div className="tiny faint" style={{ marginTop: 6, lineHeight: 1.6 }}>
            档案删除后这台 Bot 不再显示在列表里；如它正在运行，请先停止再删除。运行时目录里的
            <code> onebot11_&lt;QQ&gt;.json </code>与 WebUI 配置保留，重新建档后可继续使用。
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
