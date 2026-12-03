/**
 * 主进程 / preload / 渲染进程共享的领域模型（仅类型，无运行时代码）。
 * v2 · 通用 NapCat 底座：Instance 与 uin 解耦、launchType 策略化、端口不写死、下游不进模型。
 */
import type { EndpointKind } from './endpoints';

/* ============================ 枚举联合 ============================ */

export type LaunchType = 'onekey' | 'shell-node' | 'framework' | 'external';

export type AppState = 'idle' | 'discovering' | 'starting' | 'running' | 'stopping' | 'error';

export type InstanceStatus =
  | 'unconfigured' | 'discovered' | 'idle' | 'needsSelection'
  | 'starting' | 'portPending' | 'running' | 'stopping' | 'error';

export type Pending = 'none' | 'starting' | 'stopping';

export type DiscoveryState = 'idle' | 'scanning' | 'found' | 'needsManual' | 'conflict' | 'failed' | 'cancelled';

export type DiscoverySource = 'manual' | 'auto:path' | 'auto:process' | 'auto:config' | 'auto:port';

export type PortState = 'pending' | 'probing' | 'shifted' | 'confirmed' | 'conflict';

export type PortSource = 'configured' | 'discovered';

export type AuthState = 'unknown' | 'ready' | 'need2fa' | 'failed';

export type TrayState = 'idle' | 'running' | 'error';

export type LogLevel = 'INFO' | 'OK' | 'WARN' | 'ERROR' | 'DEBUG';

export type ActiveView = 'console' | 'webui';

export type WebUIState =
  | 'unready' | 'portProbing' | 'authenticating' | 'ready'
  | 'authFailed' | 'webviewMissing' | 'blank';

/** 状态灯形状 + 颜色 + 文字三重编码；形状由 state 决定。 */
export type SignalState = 'ok' | 'transitional' | 'idle' | 'unconfigured' | 'discovering' | 'error';

export type ActionName = 'start' | 'stop' | 'restart' | 'reconnect' | 'abort';

/* ============================ 领域实体 ============================ */

/** 一个可管理的 NapCat 运行时单元，身份由 id 而非账号决定。 */
export interface Instance {
  id: string;
  name: string;
  launchType: LaunchType;
  /** onekey 引导入口（exe / 脚本），相对 shellDir 或绝对路径 */
  bootEntry?: string;
  /** onekey / 通用：QQ 可执行文件，仅作线索，不写死 */
  qqPath?: string;
  /** NapCat Shell 目录；token / config / static 相对它解析 */
  shellDir?: string;
  /** shell-node：Node 运行时可执行文件路径 */
  nodePath?: string;
  /** shell-node / framework：入口文件 */
  entryFile?: string;
  /** framework：框架根目录 */
  frameworkDir?: string;
  /** framework：框架配置文件 */
  configFile?: string;
  /** external：外部实例主机，默认 127.0.0.1 */
  host?: string;
  /** 可选，运行时选择、脱敏展示，无预填 */
  uin?: string;
  /** 可配置 / 自动发现；所有地址由它动态生成 */
  webuiPort?: number;
  portSource?: PortSource;
  discoverySource?: DiscoverySource;
  description?: string;
  createdAt: number;
}

/** 会话内运行态（不持久化）。 */
export interface InstanceRuntime {
  status: InstanceStatus;
  pending: Pending;
  desiredRunning: boolean;
  portState: PortState;
  authState: AuthState;
  processCount: number;
  pid?: number;
  zombiePids: number[];
  endpointCount: number;
  endpointTotal: number;
  lastError?: string;
  startTimedOut: boolean;
  stopTimedOut: boolean;
  queued: boolean;
}

/** 状态簇四格。 */
export interface SignalInfo {
  state: SignalState;
  label: string;
  value: string;
  detail?: string;
}

export interface InstanceSignals {
  process: SignalInfo;
  webui: SignalInfo;
  endpoints: SignalInfo;
  account: SignalInfo;
}

/** 渲染进程消费的实例视图 = 持久化字段 + 派生运行态。 */
export interface InstanceView extends Instance {
  runtime: InstanceRuntime;
  signals: InstanceSignals;
  staticAssetsOk: boolean;
  conflict: boolean;
}

/** Instance 集合与排序；SnowCat 只是内置的一个名称。 */
export interface Profile {
  key: string;
  name: string;
  /** 历史字段：收敛到 Bot 后仅作兼容保留，不再参与业务判断 */
  instanceIds: string[];
  /** 分组口径（Bot 唯一实体） */
  botIds?: string[];
  description: string;
  builtin?: boolean;
}

/** 自动发现候选。 */
export interface DiscoveryCandidate {
  candidateKey: string;
  name: string;
  launchType: LaunchType;
  qqPath?: string;
  shellDir?: string;
  nodePath?: string;
  entryFile?: string;
  webuiPort?: number;
  sources: DiscoverySource[];
  conflict: boolean;
  matchedInstanceId?: string;
}

/* ============================ 全局配置 ============================ */

/** 应用级设置（不含任何账号 / 下游 / 固定安装根）。 */
export interface AppConfig {
  autoStart: boolean;
  closeAction: 'tray' | 'exit';
  notificationsEnabled: boolean;
  /** 后台接收：关掉窗口也持续订阅内核事件流（聊天工作台） */
  chatBackgroundReceive?: boolean;
  /** 防撤回：内核撤回消息时保留本地已收到的原文 */
  chatAntiRecall?: boolean;
  /** 前端 localStorage 鉴权键名；留空表示仅请求头注入；禁止字面量 "token" */
  credentialKey: string;
  theme: 'dark' | 'light' | 'system' | 'cappuccino';
  lastRoute: string;
  activeView: ActiveView;
  /** 用户可配置的发现搜索根目录 */
  searchRoots: string[];
  /** 内核默认端口起点提示（可改）；真实端口一律由实例动态解析 */
  portStartHint: number;
  /**
   * R3 · G-2：本地 Bot 掉线监控。
   *
   * 默认**关闭** —— 它会周期性探测 WebUI 并可能对外发 webhook，
   * 该由用户显式开启。
   */
  localWatch?: LocalWatchSettings;
  windowBounds: {
    console: WindowBounds | null;
    webui: WindowBounds | null;
  };
}

/** R3 · G-2：本地掉线监控设置。 */
export interface LocalWatchSettings {
  /** 总开关 */
  enabled: boolean;
  /** webhook 地址（空 = 只走桌面通知） */
  webhook: string;
  /** webhook 的 Bearer 密钥（**加密存储**，不外传） */
  webhookSecret: string;
  /** 探测间隔（秒） */
  intervalSec: number;
  /** 掉线通知的最小间隔（秒），0 = 不防抖 */
  debounceSec: number;
  /** 掉线后恢复时是否也通知 */
  notifyRecovered: boolean;
  /** 是否弹桌面通知 */
  desktopNotify: boolean;
  /** 掉线后自动重启（会真的拉起 QQ 进程，默认关） */
  autoRestartEnabled: boolean;
  /** 掉线后等多久再重启（秒） */
  autoRestartDelaySec: number;
  /** 连续最多重启几次；超过就放弃并通知 */
  autoRestartMaxCount: number;
  /** 重启后的宽限期（秒）：期内不判定「又掉线」 */
  autoRestartGraceSec: number;
}

/** 主进程交给渲染进程的完整配置快照。 */
export interface ConfigBundle {
  settings: AppConfig;
  instances: Instance[];
  profiles: Profile[];
  activeProfileId: string;
  activeInstanceId: string | null;
  /** 当前活动 Bot（唯一实体）；null = 还没有 Bot 档案 */
  activeBotId: string | null;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/* ============================ 状态快照 ============================ */

export interface StatusSnapshot {
  appState: AppState;
  instances: InstanceView[];
  activeProfileId: string;
  activeInstanceId: string | null;
  discoveryState: DiscoveryState;
  discoveryProgress: number;
  discoveryTotal: number;
  trayState: TrayState;
  resources: { cpu: number | null; memory: number | null };
  /** 每只「正在运行」的 Bot 的资源采样（B2）；未运行 / 未采到 = 没有这个 key */
  botMetrics?: Record<string, BotMetricInfo>;
  /** 远端 Bot 的实时状态（P2-11）：本机档案 + 远端档案统一在一处看 */
  remoteBots?: RemoteBotStatusView[];
  updatedAt: number;
}

/* --------------------------- 远端 Bot 状态（P2-11） --------------------------- */

/**
 * 一只远端 Bot 的展示形状。
 *
 * 与本机 InstanceView 并列但**刻意不合并成同一个类型**：本机 Bot 的状态来自
 * 进程/端口取证（可高频轮询），远端 Bot 的状态来自 SSH 往返（一次要几秒），
 * 两者的新鲜度与可信度完全不同。混成一个类型会让 UI 不知道该不该信任它。
 */
export interface RemoteBotStatusView {
  /** 对应的远端 SSH 档案 id */
  profileId: string;
  /** 档案名（远端主机昵称） */
  profileName: string;
  /** 远端部署目录 */
  dir: string;
  /** 部署方式：原生 / Docker */
  mode: 'native' | 'docker';
  /** 运行态：running / stopped / missing / unknown */
  state: RemoteRunState;
  /** 人类可读状态说明 */
  message: string;
  /** 已运行时长（原生模式有，Docker 模式没有） */
  uptime?: string;
  /** 最后一行日志 */
  lastLog?: string;
  /** 本次状态是多久前取得的（毫秒）；null = 从没取到过 */
  checkedAt: number | null;
  /** 取状态本身是否失败（连接不上 / 认证失败等） */
  error?: string;
}

/* ---------------------------- Bot 资源采样（B2） ---------------------------- */

export interface BotMetricPoint {
  t: number;
  /** 整机占比 0~100；null = 这一帧没算出来（不是 0） */
  cpu: number | null;
  memMb: number | null;
}

export interface BotMetricInfo {
  cpu: number | null;
  memMb: number | null;
  /** 最近 60s（3s × 20 点） */
  series: BotMetricPoint[];
  /** 拿不到数据时的原因：界面显示「—」并把这段放进 tooltip，绝不编数 */
  sampling?: string;
  updatedAt: number;
}

export interface LogEntry {
  id: number;
  time: string;
  level: LogLevel;
  text: string;
}

export interface WebUIInfo {
  state: WebUIState;
  message: string;
  route: string;
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface ComponentInfo {
  name: string;
  installed: boolean;
  version: string;
  required: string;
  path: string;
}

export interface ActionResult {
  ok: boolean;
  reason?: string;
}

export interface ToastPayload {
  text: string;
  kind: 'success' | 'error' | 'info';
  duration?: number;
}

export interface ShortcutPayload {
  combo: string;
}

export interface DiscoveryProgressPayload {
  state: DiscoveryState;
  progress: number;
  total: number;
}

/* ============ 运行时体检 + QQ 版本兼容矩阵（P2-0） ============ */

/** 协议端 id：NapCat / SnowCat / SnowLuma */
export type BackendId = 'napcat' | 'snowcat' | 'snowluma';

export interface QQVersionInfo {
  /** 形如 9.9.37-54395 */
  version: string;
  /** 版本号是怎么读到的（界面如实显示来源） */
  source: string;
  buildId?: string;
}

export type CompatLevel = 'ok' | 'tooOld' | 'tooNew' | 'unsupported' | 'stopped' | 'noQQ' | 'unknown';

export interface CompatVerdict {
  backend: BackendId;
  level: CompatLevel;
  /** 一句话结论 */
  title: string;
  /** 展开说明 */
  detail: string;
  /** 用户可以做什么 */
  actions: string[];
  /** 该运行端是否还有公开的二进制来源 */
  upstreamActive: boolean;
}

export interface CompatMatrixRow {
  backend: BackendId;
  name: string;
  verdict: CompatVerdict;
}

export interface CompatOverview {
  /** 检测到的 QQ 版本；没有则 null */
  qq: QQVersionInfo | null;
  /** 运行时目录（检测 QQ 版本用的那个） */
  runtimeRoot: string;
  rows: CompatMatrixRow[];
}

export type HealthCheckStatus = 'ok' | 'warn' | 'err' | 'skip';

export type AppFrameworkId = 'nonebot2' | 'maibot' | 'astrbot' | 'karin' | 'koishi' | 'yunzai' | 'neobot';
export type ConnectMode = 'forward-ws' | 'reverse-ws';

export interface OneBotConnection {
  /** 正向 WS：框架要连的地址 */
  url?: string;
  /** 反向 WS：框架要监听的地址与端口 */
  host?: string;
  port?: number;
  token?: string;
}

export interface AppFrameworkInstance {
  id: string;
  framework: AppFrameworkId;
  name: string;
  root: string;
  matched: string[];
  current?: OneBotConnection;
  configExists: boolean;
  writable: boolean;
  reason?: string;
}

export interface FrameworkRuntimeCheck {
  ok: boolean;
  hint?: string;
  venv?: string;
}

export type AppFrameworkInstanceState = 'stopped' | 'starting' | 'running' | 'error';

export interface AppFrameworkInstanceRecord {
  id: string;
  name: string;
  framework: AppFrameworkId;
  root: string;
  createdAt: number;
  startCommand?: string;
  pid?: number;
  state: AppFrameworkInstanceState;
  lastError?: string;
  startedAt?: number;
}

export interface AppFrameworkInstanceOpResult {
  ok: boolean;
  reason?: string;
  instance?: AppFrameworkInstanceRecord;
}

export type CaptureSourceKind = 'screen' | 'window';

export interface CaptureSourceInfo {
  id: string;
  name: string;
  kind: CaptureSourceKind;
  /** 列表用的缩略图（dataURL） */
  thumb: string;
}

export interface CapturedImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface SavedScreenshot {
  file: string;
  name: string;
  bytes: number;
  /** epoch ms */
  time: number;
}

export interface AppFrameworkConnectResult {
  ok: boolean;
  /** 内核侧做了什么 */
  kernel?: string;
  /** 框架侧做了什么 */
  framework?: string;
  /** 需要用户自己动手时给��说明 */
  manual?: { file: string; snippet: string };
  reason?: string;
}

export interface HealthCheck {
  id: string;
  label: string;
  status: HealthCheckStatus;
  /** 证据（读到了什么 / 缺什么） */
  detail: string;
  /** 用户该做什么 */
  action?: string;
}

export interface RuntimeHealth {
  backend: BackendId;
  runtimeRoot: string;
  qq: QQVersionInfo | null;
  compat: CompatVerdict;
  checks: HealthCheck[];
  overall: 'ok' | 'warn' | 'err';
  summary: string;
}

/** 「一键补齐接入点」的结果（P2-0-6） */
export interface EnsureEndpointItem {
  kind: 'httpServers' | 'httpSseServers';
  name: string;
  host: string;
  port: number;
  /** true = 这次新建的；false = 本来就有 / 失败 */
  created: boolean;
  reason?: string;
}

export interface EnsureEndpointsResult {
  ok: boolean;
  reason?: string;
  items: EnsureEndpointItem[];
  restart?: { attempted: boolean; ok: boolean; reason?: string };
}

/* ============================ preload API ============================ */

export interface ShellApi {
  // 配置与实体
  getConfig(): Promise<ConfigBundle>;
  saveSettings(patch: Partial<AppConfig>): Promise<ConfigBundle>;
  addInstance(input: Partial<Instance> & { name: string; launchType: LaunchType }): Promise<ConfigBundle>;
  updateInstance(id: string, patch: Partial<Instance>): Promise<ConfigBundle>;
  removeInstance(id: string): Promise<ConfigBundle>;
  addProfile(input: { name: string; description?: string; instanceIds?: string[]; botIds?: string[] }): Promise<ConfigBundle>;
  updateProfile(key: string, patch: Partial<Profile>): Promise<ConfigBundle>;
  removeProfile(key: string): Promise<ConfigBundle>;
  duplicateProfile(key: string): Promise<ConfigBundle>;
  switchProfile(key: string): Promise<ConfigBundle>;
  setActiveInstance(id: string): Promise<void>;

  // 自动发现
  startDiscovery(): Promise<DiscoveryState>;
  cancelDiscovery(): Promise<DiscoveryState>;
  getCandidates(): Promise<DiscoveryCandidate[]>;
  addFromCandidate(candidateKey: string): Promise<ConfigBundle>;

  // 状态与日志
  getStatus(): Promise<StatusSnapshot>;
  refreshStatus(): Promise<void>;
  getLogs(): Promise<LogEntry[]>;
  clearLogs(): Promise<void>;
  copyText(text: string): Promise<void>;
  action(name: ActionName, instanceId?: string): Promise<ActionResult>;

  // 系统能力
  openFolder(kind: 'logs' | 'userData' | 'shell'): Promise<void>;
  browsePath(kind: 'file' | 'directory', title: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;

  /* ---------------- P2-12 配置包导出 / 导入 ---------------- */
  /** 导出配置包到指定路径（.zip）。 */
  configExport(destPath: string): Promise<ConfigExportResult>;
  /** 预览配置包（只读，不写任何东西）。 */
  configImportPreview(zipPath: string): Promise<ConfigImportPreview>;
  /** 执行导入（按策略处理冲突）。 */
  configImportApply(zipPath: string, strategy: ConfigImportStrategy): Promise<ConfigImportResult>;
  openWebUIExternal(mode: 'edge' | 'browser'): Promise<void>;
  setAutoStart(enabled: boolean): Promise<ActionResult>;
  components(): Promise<ComponentInfo[]>;
  getMaskedToken(instanceId?: string): Promise<string>;
  copyToken(instanceId?: string): Promise<ActionResult>;

  // 选号（能力来自 WebUI，外壳只回填 uin）
  quickLoginUins(instanceId?: string): Promise<string[]>;

  // WebUI 双视图
  webuiEnter(route?: string): Promise<WebUIInfo>;
  webuiLeave(): Promise<void>;
  webuiNavigate(route: string): Promise<WebUIInfo>;
  webuiGoBack(): Promise<void>;
  webuiGoForward(): Promise<void>;
  webuiReload(): Promise<void>;
  webuiSoftReload(): Promise<void>;
  webuiBlur(): Promise<void>;
  webuiRetryAuth(): Promise<WebUIInfo>;
  webuiOpenLogin(): Promise<void>;
  webuiGetInfo(): Promise<WebUIInfo>;
  webuiCheckStatic(): Promise<boolean>;
  webuiSubmitTotp(code: string): Promise<WebUIInfo>;
  webuiDismissBlank(): Promise<void>;

  // 窗口
  windowMinimize(): Promise<void>;
  windowMaximize(): Promise<void>;
  windowClose(): Promise<void>;
  setActiveView(view: ActiveView): Promise<void>;

  // 事件订阅
  onStatus(cb: (s: StatusSnapshot) => void): () => void;
  onLogs(cb: (entries: LogEntry[]) => void): () => void;
  onToast(cb: (t: ToastPayload) => void): () => void;
  onWebUI(cb: (info: WebUIInfo) => void): () => void;
  onShortcut(cb: (s: ShortcutPayload) => void): () => void;
  onTotpRequired(cb: () => void): () => void;
  onExitCheck(cb: () => void): () => void;
  onViewChange(cb: (view: ActiveView) => void): () => void;
  onOpenSettings(cb: (group: string) => void): () => void;
  onConfigChange(cb: (bundle: ConfigBundle) => void): () => void;
  onDiscovery(cb: (p: DiscoveryProgressPayload) => void): () => void;

  /* ---------------- v3：概览 / 任务 / 远端 / 系统指标 ---------------- */
  v3Snapshot(): Promise<V3Snapshot>;
  v3Tasks(): Promise<TaskRecord[]>;
  v3TaskAdd(title: string, kind?: TaskKind, detail?: string): Promise<TaskRecord[]>;
  v3TaskSetStatus(id: string, status: TaskStatus, detail?: string): Promise<TaskRecord[]>;
  v3TasksClear(): Promise<TaskRecord[]>;
  v3Remotes(): Promise<RemoteProfile[]>;
  v3RemoteSave(input: RemoteInput): Promise<RemoteProfile[]>;
  v3RemoteRemove(id: string): Promise<RemoteProfile[]>;
  v3RemoteTest(id: string): Promise<RemoteTestResult>;
  v3Info(): Promise<AppInfo>;

  /* ---------------- Bot 档案（一份运行时 + N 条账号） ---------------- */
  botsList(): Promise<Bot[]>;
  botSave(input: BotInput): Promise<{ ok: boolean; reason?: string; bots: Bot[] }>;
  botRemove(id: string): Promise<Bot[]>;
  botStart(id: string): Promise<ActionResult>;
  botStop(id: string): Promise<ActionResult>;
  /** 切换活动 Bot（内嵌 WebUI / token / 选号跟随它） */
  botActivate(id: string): Promise<ConfigBundle>;
  botsRunning(): Promise<Record<string, boolean>>;
  frameworksList(runtimeRoot?: string): Promise<FrameworkInfo[]>;
  botsStates(): Promise<Record<string, { state: string; error?: string }>>;
  /** 端口体检：true = 真的空闲（connect 探活 + 双栈 exclusive bind 双重判定） */
  botsPortFree(port: number): Promise<boolean>;
  /** 从起点往后找一个真的空闲端口（遇占用自动跳过） */
  botAllocatePort(start?: number): Promise<number>;
  botLog(id: string, lines?: number): Promise<string[]>;
  botDirs(id: string): Promise<{ work: string; config: string; log: string }>;
  botQuickLoginList(id: string): Promise<string[]>;
  /** 只读：内核当前已登录的 QQ（拿到才算，失败给 reason），供配置页回填并锁定 */
  botLoginInfo(id: string): Promise<{ ok: boolean; uin?: string; nick?: string; reason?: string }>;
  botSetQuickLogin(id: string, uin: string): Promise<{ ok: boolean; reason?: string }>;

  /* ---------------- 运行时体检 + QQ 版本兼容矩阵（P2-0） ---------------- */
  /** 对某只 Bot 的运行时做一次完整体检（版本 / 注入件 / 依赖 / 接入点 / 端口） */
  runtimeHealth(botId: string): Promise<RuntimeHealth>;
  /** 兼容矩阵总览：给定运行时目录，返回检测到的 QQ 版本与各运行端的兼容结论 */
  compatOverview(runtimeRoot?: string): Promise<CompatOverview>;
  /** 对指定运行时目录做体检（组件页用，不依赖 Bot 档案） */
  runtimeHealthAt(root: string, backend: BackendId): Promise<RuntimeHealth>;
  /** 一键补齐 HTTP action + SSE 两条接入点，并重启该 Bot 让配置生效 */
  ensureEndpoints(botId: string, restart?: boolean, startIfStopped?: boolean): Promise<EnsureEndpointsResult>;

  /* ---------------- OneBot 11 接入点（读 / 增 / 改 / 删 / 启停） ---------------- */
  /** 读 `<runtimeRoot>/config/onebot11_<uin>.json` 的 network（含只读的 mcpServers / plugins） */
  botEndpoints(id: string): Promise<BotEndpointsView>;
  /** 每只 Bot 的「对外 N 路」（D10：读磁盘配置，不再打 404 的 GetOneBotList） */
  botEndpointCounts(): Promise<Record<string, { enabled: number; total: number }>>;
  /** index=null 表示新增；写入前主进程会再校验一次字段 */
  botEndpointSave(
    id: string, kind: EndpointKind, index: number | null, item: Record<string, unknown>
  ): Promise<BotEndpointMutation>;
  botEndpointDelete(id: string, kind: EndpointKind, index: number): Promise<BotEndpointMutation>;
  botEndpointToggle(id: string, kind: EndpointKind, index: number, enable: boolean): Promise<BotEndpointMutation>;
  onV3(cb: (s: V3Snapshot) => void): () => void;

  /* ---------------- 组件管理（安装 / 更新 / 卸载） ---------------- */
  componentsManaged(runtimeRoot?: string): Promise<ManagedComponent[]>;
  componentSources(): Promise<ComponentSource[]>;
  componentCheck(componentId: string): Promise<ComponentSource>;
  componentInstall(input: ComponentInstallInput): Promise<ComponentOpResult>;
  componentUninstall(componentId: string, runtimeRoot?: string): Promise<ComponentOpResult>;
  componentRestore(componentId: string, runtimeRoot?: string): Promise<ComponentOpResult>;
  componentOpenBackup(componentId?: string): Promise<void>;
  componentOpenPath(target: string): Promise<boolean>;
  /** 扫描应用端框架实例（NoneBot2 / AstrBot / …） */
  appFrameworksScan(root: string): Promise<AppFrameworkInstance[]>;
  /** 检查框架实例的运行环境是否就绪（只读） */
  appFrameworkRuntimeCheck(root: string, framework: AppFrameworkId): Promise<FrameworkRuntimeCheck>;
  /** 应用端框架实例管理（新建 / 导入 / 启停 / 日志） */
  appFrameworkInstancesList(): Promise<AppFrameworkInstanceRecord[]>;
  appFrameworkInstanceCreate(input: { framework: AppFrameworkId; name: string; parentDir: string; startCommand?: string }): Promise<AppFrameworkInstanceOpResult>;
  appFrameworkInstanceImport(dir: string): Promise<AppFrameworkInstanceOpResult>;
  appFrameworkInstanceStart(id: string): Promise<AppFrameworkInstanceOpResult>;
  appFrameworkInstanceStop(id: string): Promise<AppFrameworkInstanceOpResult>;
  appFrameworkInstanceRemove(id: string): Promise<AppFrameworkInstanceOpResult>;
  appFrameworkInstanceLog(id: string, lines?: number): Promise<{ file: string; text: string }>;
  /** 一键对接：把某只 Bot 的 OneBot 连接写进框架配置（内核侧接入点同步写好） */
  appFrameworkConnect(botId: string, instanceId: string): Promise<AppFrameworkConnectResult>;
  /* ---- P2-2 原生截图 ---- */
  /** 列出可截的源（屏幕 / 窗口） */
  screenshotSources(): Promise<CaptureSourceInfo[]>;
  /** 抓取某个源的原始像素 */
  screenshotCapture(sourceId: string): Promise<CapturedImage>;
  /** 把 dataURL 存成 PNG（返回落盘信息） */
  screenshotSave(dataUrl: string, prefix?: string): Promise<SavedScreenshot>;
  /** 已保存的截图列表（新的在前） */
  screenshotList(): Promise<SavedScreenshot[]>;
  screenshotReveal(file: string): Promise<void>;
  screenshotCopy(file: string): Promise<void>;
  /** 打开选区覆盖层（mode: region 普通区域截图 / long 长截图拼接） */
  screenshotOpenOverlay(sourceId: string, mode: 'region' | 'long'): Promise<{ ok: boolean; reason?: string }>;
  /** 打开长截图工具条 */
  screenshotOpenToolbar(): Promise<{ ok: boolean; reason?: string }>;
  /** 给覆盖层发指令（工具条 → 覆盖层） */
  screenshotSendCommand(cmd: string, payload?: unknown): Promise<boolean>;
  screenshotCloseOverlay(): Promise<void>;
  /** 覆盖层完成 → 主窗口收到通知 */
  onScreenshotSaved(cb: (s: SavedScreenshot) => void): () => void;
  /** 覆盖层发给工具条的状态 */
  onCaptureCommand(cb: (p: { cmd: string; payload?: unknown }) => void): () => void;
  /** 官方 QQ 的最新版本与直链（官方 CDN 对脚本下载 403，只用于展示与浏览器打开） */
  componentQqOfficial(): Promise<{ version?: string; updateDate?: string; x64Url?: string; error?: string }>;
  /** 可选的运行根目录来源（已配置的 Bot 运行时） */
  componentRoots(): Promise<Array<{ path: string; label: string }>>;
  componentSourceGet(componentId: string): Promise<string>;
  componentSourceSet(componentId: string, url: string): Promise<boolean>;
  /** 「组件与更新」：本地包目录 / 自定义源 / 上次检查时间 */
  componentUpdateSettings(): Promise<UpdateSettings>;
  componentSetUpdateSettings(patch: { localDir?: string; customUrl?: string }): Promise<UpdateSettings>;
  /** 扫一遍本地包目录里的 zip（只读） */
  componentLocalPackages(): Promise<LocalPackageScan>;
  onComponentProgress(cb: (p: ComponentProgress) => void): () => void;

  /* ---------------- 远端部署（SSH） ---------------- */
  /** 远端功能能力自检：ok=false 时 reason 说明为什么不可用 */
  remoteCapability(): Promise<{ ok: boolean; detail: string; reason?: string }>;
  remoteProbe(id: string, secret?: RemoteSecret): Promise<RemoteHostInfo>;
  remoteDeploy(input: RemoteDeployInput): Promise<RemoteDeployResult>;
  remoteCancel(opId: string): Promise<boolean>;
  onRemoteProgress(cb: (p: RemoteProgress) => void): () => void;

  /* ---------------- 远端运行时：启停 / 状态 / 日志 ---------------- */
  remoteBotRecord(profileId: string): Promise<RemoteBotRecord | null>;
  remoteBotStatus(profileId: string, dir: string, secret?: RemoteSecret): Promise<RemoteRuntimeStatus>;
  remoteBotControl(profileId: string, dir: string, action: 'start' | 'stop' | 'restart', secret?: RemoteSecret): Promise<RemoteControlResult>;
  remoteBotLogs(profileId: string, dir: string, lines: number, secret?: RemoteSecret): Promise<RemoteLogsResult>;
  remoteForget(profileId: string): Promise<boolean>;
  /** P2-11：远端 Bot 状态行（读缓存，不发网络请求） */
  remoteStatusViews(): Promise<RemoteBotStatusView[]>;
  /** P2-11：立刻跑一轮远端状态采集并返回最新结果 */
  remoteStatusRefresh(): Promise<RemoteBotStatusView[]>;

  /* ---- P2-9 远端 Docker 部署 + 跨机端口转发 ---- */
  /** 建立跨机端口转发（本地 127.0.0.1:<local> → 远端 127.0.0.1:<remote>）。 */
  remoteTunnelStart(profileId: string, remotePort: number, secret?: RemoteSecret): Promise<{ ok: boolean; reason?: string; info?: RemoteTunnelInfo }>;
  /** 停止一条转发。 */
  remoteTunnelStop(id: string): Promise<boolean>;
  /** 当前所有转发。 */
  remoteTunnelList(): Promise<RemoteTunnelInfo[]>;

  /* ---- P2-10 远端常驻监控（watch） ---- */
  /** 安装远端监控组件（上传脚本 + 配置 + 启动）。 */
  remoteWatchInstall(input: RemoteWatchInstallInput): Promise<{ ok: boolean; reason?: string; dir?: string }>;
  /** 查询监控状态（进程是否在跑 / 上次判定 / 上次通知时间）。 */
  remoteWatchStatus(profileId: string): Promise<{
    ok: boolean;
    reason?: string;
    state?: 'UP' | 'DOWN' | 'UNKNOWN';
    /** P2-13：账号态（QQ 是不是真的还在线） */
    login?: WatchLoginState;
    running?: boolean;
    lastNotify?: number;
  }>;
  /** 读取监控日志。 */
  remoteWatchLogs(profileId: string, lines?: number): Promise<{ ok: boolean; text: string; reason?: string }>;
  /** 停止监控（保留文件）。 */
  remoteWatchStop(profileId: string): Promise<{ ok: boolean; reason?: string }>;
  /** 卸载监控（停止 + 删远端文件 + 删本机记录）。 */
  remoteWatchUninstall(profileId: string): Promise<{ ok: boolean; reason?: string }>;
  /** 已安装的监控记录。 */
  remoteWatchRecords(): Promise<RemoteWatchRecord[]>;

  /* ---------------- 内嵌终端（P0） ---------------- */
  terminalList(): Promise<TerminalSession[]>;
  terminalCreate(kind: TerminalCwdKind, botId?: string): Promise<TerminalSession | { error: string }>;
  terminalWrite(id: string, data: string): Promise<boolean>;
  terminalKill(id: string): Promise<boolean>;
  onTerminalData(cb: (p: { id: string; data: string }) => void): () => void;
  onTerminalExit(cb: (p: { id: string; code: number | null }) => void): () => void;

  /* ---------------- OneBot 调试台（P0） ---------------- */
  onebotDebugActions(): Promise<OneBotActionDef[]>;
  onebotDebugTarget(botId: string): Promise<OneBotDebugTarget>;
  onebotDebugCall(req: OneBotDebugRequest): Promise<OneBotDebugResult>;
  /** 订阅内核事件流（HTTP SSE，转发回渲染层）。返回取消函数由 preload 管理。 */
  onebotDebugEventsStart(botId: string): Promise<{ ok: boolean; reason?: string }>;
  onebotDebugEventsStop(): Promise<void>;
  onOnebotDebugEvent(cb: (p: { text: string }) => void): () => void;

  /* ---------------- 聊天工作台（P1） ---------------- */
  /** 拉取会话列表（群 + 好友），合并本地存储的最近消息摘要 */
  chatConversations(botId: string): Promise<ChatConversationList>;
  /** 读某个会话的历史：优先本地 JSONL，可选从内核补拉并合并去重 */
  chatHistory(botId: string, convKey: string, limit?: number, fromKernel?: boolean): Promise<ChatHistoryResult>;
  /** 发送文字消息（replyTo→[CQ:reply]，atUserId→[CQ:at]），均用数组段规避 CQ 转义 */
  chatSend(botId: string, convKey: string, text: string, replyTo?: number, atUserId?: number, attachments?: ChatAttachment[]): Promise<ChatSendResult>;

  /** 主进程打开系统文件选择框，返回落盘后的附件（可多选）。 */
  chatPickFiles(): Promise<{ ok: boolean; reason?: string; attachments: ChatAttachment[] }>;

  /** 渲染层拖拽/粘贴得到的字节，交主进程落盘成附件。 */
  chatAttachBytes(items: Array<{ name: string; bytes: ArrayBuffer }>): Promise<{ ok: boolean; reason?: string; attachments: ChatAttachment[] }>;

  /** 读取本地图片并转成 dataURL（渲染层显示内核发来的图片用）。 */
  chatMediaDataUrl(path: string): Promise<{ ok: boolean; reason?: string; dataUrl?: string }>;

  /** 取媒体（语音 / 图片）并转成 dataURL。 */
  chatMediaFetch(input: string, kind: 'image' | 'audio'): Promise<ChatMediaResult>;

  /** 从内核消息段挑出可用的媒体地址。 */
  chatMediaSource(data: Record<string, unknown>): Promise<{ ok: boolean; source?: string; reason?: string }>;

  /** 把一张 dataURL 图片存成聊天附件（截图后直接进草稿）。 */
  chatSaveImageAttachment(dataUrl: string, prefix?: string): Promise<{ ok: boolean; reason?: string; attachment?: ChatAttachment }>;

  /** 截图完成时主进程推送（用于把截图插进聊天草稿）。 */
  onChatAttachmentAvailable(cb: (a: ChatAttachment) => void): () => void;

  /* ---- P2-7 未读计数 / 后台接收 ---- */

  /** 查询各会话未读数。 */
  chatUnread(): Promise<{ unread: Record<string, number>; total: number }>;
  /** 标记某会话已读（渲染层切到该会话时调用）。 */
  chatMarkRead(convKey: string): Promise<{ unread: Record<string, number>; total: number }>;
  /** 渲染层告知当前正在看的会话（决定新消息是否计未读）。 */
  chatSetActiveConv(convKey: string): Promise<void>;
  /** 开关后台接收（关掉窗口也收消息）。 */
  chatSetBackground(enabled: boolean): Promise<{ ok: boolean; reason?: string }>;
  /** 开关防撤回（撤回后保留本地原文）。 */
  chatSetAntiRecall(enabled: boolean): Promise<{ ok: boolean }>;
  /** 未读变化事件。 */
  onChatUnread(cb: (u: { unread: Record<string, number>; total: number }) => void): () => void;

  /* ---- P2-3 应用内更新 ---- */

  /** 读更新源配置。 */
  updateSource(): Promise<AppUpdateSource>;
  /** 写更新源配置。 */
  updateSetSource(src: AppUpdateSource): Promise<{ ok: boolean; reason?: string }>;
  /** 检查应用更新。 */
  updateCheck(): Promise<AppUpdateCheck>;
  /** 下载更新包（进度走 onUpdateProgress）。 */
  updateDownload(url: string, sha256?: string): Promise<{ ok: boolean; reason?: string; bytes?: number }>;
  /** 安装更新包（备份旧 asar，退出前完成替换）。 */
  updateInstall(file: string, sha256?: string): Promise<{ ok: boolean; reason?: string; backup?: string }>;
  /** 下载进度订阅。 */
  onUpdateProgress(cb: (p: AppUpdateProgress) => void): () => void;
  /** 消费一次启动提示（上次更新结果）。 */
  updateConsumeNotice(): Promise<AppUpdateNotice | null>;
  /** 最近一次下载的更新包路径。 */
  updateLastDownload(): Promise<string>;
  /** 重启应用（更新替换在退出时完成）。 */
  updateRestart(): Promise<void>;
  /** 上次更新结果的启动提示。 */
  onUpdateNotice(cb: (n: AppUpdateNotice) => void): () => void;
  /** 撤回自己发送的消息（可带 convKey 缩小本地标记扫描范围） */
  chatRecall(botId: string, messageId: number, convKey?: string): Promise<ChatActionResult>;
  /** 读取合并转发内容（传转发资源 ID / resid 字符串，不是 message_id） */
  chatForward(botId: string, resId: string): Promise<ChatForwardResult>;
  /** 搜索聊天记录（默认全会话，可限定 convKey） */
  chatSearch(botId: string, keyword: string, convKey?: string, limit?: number): Promise<ChatSearchResult>;
  /** 清空本地聊天记录（可限定会话；不删内核消息） */
  chatClear(botId: string, convKey?: string): Promise<ChatActionResult>;
  /** 本地存储目录（界面「存储位置」展示用） */
  chatStoreInfo(): Promise<{ dir: string }>;
  /** 订阅内核实时消息事件（SSE），落盘后推送给渲染层 */
  chatEventsStart(botId: string): Promise<{ ok: boolean; reason?: string }>;
  chatEventsStop(): Promise<void>;
  onChatMessage(cb: (m: ChatMessage) => void): () => void;
  onChatEventStatus(cb: (s: ChatEventStatus) => void): () => void;

  /* ---------------- 群文件（P2-6） ---------------- */
  /** 列群文件（folderId 不传 = 根目录；传 '0' 也算根目录）。私聊会被拒绝。 */
  groupFilesList(botId: string, convKey: string, folderId?: string): Promise<GroupFileListResult>;
  /** 上传本机文件到群文件（filePath 是主进程可读的绝对路径）。 */
  groupFilesUpload(botId: string, convKey: string, filePath: string, name: string, folderId?: string): Promise<ChatActionResult>;
  /** 下载群文件到本地（<userData>/group-files/），返回落盘路径。 */
  groupFilesDownload(botId: string, convKey: string, item: GroupFileItem): Promise<{ ok: boolean; reason?: string; savedPath?: string; bytes?: number }>;
  /** 新建群文件目录。 */
  groupFilesCreateFolder(botId: string, convKey: string, name: string, parentFolderId?: string): Promise<ChatActionResult>;
  /** 重命名群文件 / 目录。 */
  groupFilesRename(botId: string, convKey: string, fileId: string, newName: string): Promise<ChatActionResult>;
  /** 删除群文件 / 目录。 */
  groupFilesDelete(botId: string, convId: string, fileId: string): Promise<ChatActionResult>;

  /* ------------------------------ R1：MCP ------------------------------ */
  /** MCP 服务当前状态。 */
  mcpState(): Promise<McpServiceState>;
  /** 更新 MCP 授权配置（授权级别 / 需确认 / 启用开关 / 端口）。 */
  mcpUpdate(patch: Partial<McpAuthSettings>): Promise<McpServiceState>;
  /** 取当前 Bearer token。 */
  mcpToken(): Promise<string>;
  /** 重新生成 Bearer token。 */
  mcpRotateToken(): Promise<string>;
  /** 最近的 AI 调用审计记录。 */
  mcpAudit(limit?: number): Promise<McpAuditEntry[]>;
  /** 清空审计记录，返回清掉的文件数。 */
  mcpClearAudit(): Promise<number>;
  /** R3 · G-7：在光标处弹出原生应用菜单。 */
  menuPopup(): Promise<boolean>;
  /** 14 页快捷入口（R3 · B1）。 */
  webuiShortcuts(): Promise<Array<{ route: string; label: string }>>;
  /** 导出给外部 MCP 客户端用的配置文件。 */
  mcpExportClientConfig(): Promise<{ path: string; content: string }>;
  /** R3 · G-9：本机是否安装包安装（决定自更新通道）。 */
  updateInstalledByMsi(): Promise<{ installedByMsi: boolean; hint: string }>;

  /** R3 · G-1：凭据加密状态。 */
  secretStatus(): Promise<SecretStatus>;

  /* ---------------------- R3 · G-2：本地掉线监控 ---------------------- */
  /** 监控快照（各 Bot 的当前状态、上次投递结果）。 */
  localWatchState(): Promise<LocalWatchSnapshot>;
  /** 当前设置。 */
  localWatchSettings(): Promise<LocalWatchSettings>;
  /** 更新设置（会落盘并按需启停监控）。 */
  localWatchUpdate(patch: Partial<LocalWatchSettings>): Promise<{ settings: LocalWatchSettings; state: LocalWatchSnapshot }>;
  /** 立刻跑一轮探测。 */
  localWatchCheckNow(): Promise<LocalWatchSnapshot>;
  /** 测试 webhook 能不能通。 */
  localWatchTestWebhook(url: string, secret: string): Promise<{ ok: boolean; reason?: string }>;

  /* ---------------------- R3 · G-4：首次启动引导 + 协议同意 ---------------------- */
  /** 引导与协议状态快照。 */
  onboardingState(): Promise<OnboardingSnapshot>;
  /** 记录同意协议。 */
  onboardingAccept(): Promise<OnboardingSnapshot>;
  /** 标记一步完成 / 取消完成。 */
  onboardingCompleteStep(id: string, done: boolean): Promise<OnboardingSnapshot>;
  /** 跳过引导。 */
  onboardingSkip(): Promise<OnboardingSnapshot>;
  /** 重新打开引导（设置页）。 */
  onboardingReopen(): Promise<OnboardingSnapshot>;

  /* ---------------------- R2：OneBot 动作覆盖度 ---------------------- */
  /** 动作覆盖度报告（内核支持 vs 本机内置，差集就是缺口）。 */
  onebotCoverage(botId: string): Promise<{
    ok: boolean;
    reason?: string;
    botId?: string;
    /** 调试台内置的动作清单（常用子集） */
    debugConsoleActions: string[];
    /** 本机动作基线（真机实测，含 SnowCat 独门） */
    supported: string[];
    /** 基线里 v11 标准动作数 */
    v11Count: number;
    /** 基线里 SnowCat 独门动作数 */
    snowcatCount: number;
    /** 内核实际支持的动作；null = 探测不到 */
    kernelActions: string[] | null;
    /** 探测失败原因 */
    probeError?: string;
    /** 内核有、基线没有的动作（清单落后于内核） */
    gap: string[];
    /** 定性说明的已知缺口 */
    knownGaps: string[];
  }>;
}

/** R3 · G-4：引导步骤。 */
export interface OnboardingStep {
  id: string;
  title: string;
  desc: string;
  /** 是否必需 */
  required: boolean;
  /** 完成后建议去哪个页面 */
  route?: string;
  /** 是否已完成 */
  done: boolean;
}

/** R3 · G-4：协议文档。 */
export interface AgreementDocument {
  id: string;
  title: string;
  body: string;
}

/** R3 · G-4：引导与协议状态。 */
export interface OnboardingSnapshot {
  /** 是否需要用户同意协议（未同意，或协议版本变了） */
  consentRequired: boolean;
  agreement: { version: string; acceptedAt?: number };
  documents: AgreementDocument[];
  steps: OnboardingStep[];
  completed: number;
  total: number;
  skipped: boolean;
}

/** R3 · G-2：监控快照。 */
export interface LocalWatchSnapshot {
  running: boolean;
  lastRunAt: number;
  bots: Record<string, LocalBotState>;
  /** 待执行 / 执行中的自动重启计划 */
  pending: Record<string, { dueAt: number; attempts: number; graceUntil: number; exhausted?: boolean }>;
  lastDelivery?: {
    at: number;
    event: 'offline' | 'recovered' | 'autoRestartExhausted';
    bot: string;
    ok: boolean;
    detail?: string;
  };
}

/** R3 · G-2：单个 Bot 的监控状态。 */
export interface LocalBotState {
  proc: 'UP' | 'DOWN';
  login: 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN';
  lastNotifyAt: number;
}

/** 凭据存储状态（R3 · G-1）。 */
export interface SecretStatus {
  /** 系统凭据加密是否可用 */
  available: boolean;
  /** 不可用时的原因 */
  warnings: string[];
  /** 各凭据文件的现状 */
  files: Array<{ file: string; exists: boolean; plain: number; enc: number }>;
}

/* ============================ R1：MCP 模型 ============================ */

/** 工具授权级别。 */
export type McpPermission = 'readonly' | 'mutating' | 'config';

/** MCP 服务状态（渲染层用）。 */
export interface McpServiceState {
  /** 用户是否开启了 MCP 服务 */
  enabled: boolean;
  /** HTTP 端点是否在跑 */
  running: boolean;
  port: number;
  /** 固定 127.0.0.1 */
  host: string;
  /** 已授权的级别 */
  allowed: McpPermission[];
  /** 操作级是否每次都要确认 */
  allowWithConfirm: boolean;
  /** 工具数量统计 */
  tools: { total: number; readonly: number; mutating: number; config: number };
  /** token 是否已生成（不返回 token 本体） */
  tokenSet: boolean;
}

/** 可修改的授权配置。 */
export interface McpAuthSettings {
  allowed: McpPermission[];
  allowWithConfirm: boolean;
  enabled: boolean;
  port?: number;
}

/** 一条 AI 调用审计记录。 */
export interface McpAuditEntry {
  ts: number;
  tool: string;
  permission: McpPermission;
  args: Record<string, unknown>;
  allowed: boolean;
  needsConfirm: boolean;
  result?: string;
  error?: string;
  durationMs: number;
  source: 'stdio' | 'http';
}

/* ============================ v3 扩展模型 ============================ */

export type TaskKind = 'bot' | 'component' | 'remote' | 'system';
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** 后台任务（跨页面任务队列）。 */
export interface TaskRecord {
  id: string;
  title: string;
  kind: TaskKind;
  status: TaskStatus;
  detail?: string;
  progress?: number;
  instanceId?: string;
  createdAt: number;
  updatedAt: number;
}

/** SSH 服务器档案；密码/私钥口令不落盘。 */
export interface RemoteProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: 'password' | 'key';
  privateKeyPath?: string;
  note?: string;
  /** 首次连接后记录的主机指纹；再连时不一致会拒绝 */
  knownFingerprint?: string;
  createdAt: number;
}

export interface FrameworkInfo {
  id: string;
  name: string;
  summary: string;
  available: boolean;
  entry: string;
  version: string;
  docs: string;
}

export interface BotConnectClient {
  name?: string;
  url: string;
  token?: string;
}

export interface BotConnectServer {
  name?: string;
  port: number;
  token?: string;
}

export interface Bot {
  id: string;
  name: string;
  uin: string;
  backend: 'napcat' | 'snowcat' | 'snowluma';
  /** 运行时根目录（一份运行时被多个 Bot 共用） */
  runtimeRoot: string;
  port?: number;
  token?: string;
  autoStart?: boolean;
  connect: {
    websocketClients: BotConnectClient[];
    websocketServers: BotConnectServer[];
  };
  advanced: Record<string, unknown>;
  createdAt: number;
}

export interface BotInput {
  id?: string;
  name?: string;
  uin: string;
  backend?: Bot['backend'];
  runtimeRoot: string;
  port?: number;
  autoStart?: boolean;
  connect?: Bot['connect'];
  advanced?: Bot['advanced'];
}

/* --------------------- OneBot 11 接入点（B1：可读写） --------------------- */

/**
 * 接入点快照 = 内核真正读取的 `onebot11_<uin>.json` 的 `network` 段。
 * `path` 一定回给界面：排障时用户要知道自己该去看哪个文件。
 */
export interface BotEndpointsView {
  ok: boolean;
  reason?: string;
  path: string;
  exists: boolean;
  network: Partial<Record<EndpointKind, Array<Record<string, unknown>>>>;
  /** mcpServers / plugins：只读展示 */
  readonlyItems: Array<{ kind: string; index: number; name: string; detail: string }>;
  /** 对外 N 路：enable 且目标有效（端口 / URL）的条数 */
  counts: { enabled: number; total: number };
  /** 本次写盘前的备份文件（`.bak.<时间戳>`） */
  backupPath?: string;
  /** 保存后这条记录在组内的下标 */
  savedIndex?: number;
}

export interface BotEndpointMutation {
  ok: boolean;
  reason?: string;
  /** 字段级错误：`{字段名: 中文原因}`，界面直接标在输入框下 */
  errors?: Record<string, string>;
  /** 每次都回最新快照，界面不用再拉一次 */
  result?: BotEndpointsView;
}

export interface RemoteTestResult {
  ok: boolean;
  message: string;
}

export interface RemoteInput {
  id?: string;
  name: string;
  host: string;
  port?: number;
  username: string;
  authMethod?: 'password' | 'key';
  privateKeyPath?: string;
  note?: string;
  /** 首次连接后回填的主机指纹 */
  knownFingerprint?: string;
}

export interface MetricsPoint {
  t: number;
  cpu: number;
  mem: number;
}

export interface MetricsSnapshot {
  cpu: number;
  memPercent: number;
  memUsed: number;
  memTotal: number;
  diskPercent: number | null;
  diskUsed: number | null;
  diskTotal: number | null;
  uptime: number;
  hostname: string;
  platform: string;
  cpuCount: number;
  cpuModel: string;
}

export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  dataDir: string;
}

export interface V3Snapshot {
  metrics: MetricsSnapshot;
  series: MetricsPoint[];
  tasks: TaskRecord[];
  remotes: RemoteProfile[];
}

/* ============================ 内嵌终端（P0） ============================ */

export type TerminalCwdKind = 'bot' | 'logs' | 'home';

export interface TerminalSession {
  id: string;
  title: string;
  cwd: string;
  alive: boolean;
  exitCode: number | null;
  createdAt: number;
}

/* ============================ OneBot 调试台（P0） ============================ */

/** 一条可调用的 OneBot 11 Action（动作）定义。 */
export interface OneBotActionDef {
  /** 动作名，如 send_private_msg */
  action: string;
  /** 中文说明 */
  label: string;
  /** 参数字段定义（调试台据此渲染表单） */
  fields: OneBotActionField[];
}

export interface OneBotActionField {
  key: string;
  label: string;
  required: boolean;
  hint?: string;
  /** 默认值（可空） */
  placeholder?: string;
}

/** 一次调试台调用请求。 */
export interface OneBotDebugRequest {
  botId: string;
  action: string;
  params: Record<string, unknown>;
}

/** 一次调用的结果（含回包原文 + 状态）。 */
export interface OneBotDebugResult {
  ok: boolean;
  status: number | null;
  body: string;
  reason?: string;
  elapsedMs: number;
}

/** 调试台连到内核接入点的目标信息（HTTP 地址 + 是否带 token）。 */
export interface OneBotDebugTarget {
  ok: boolean;
  reason?: string;
  /** 内核 HTTP 服务地址，如 http://127.0.0.1:3000 */
  baseUrl?: string;
  hasToken?: boolean;
}

/* ============================ 组件管理（v3.1） ============================ */

export type ComponentKind = 'framework' | 'runtime' | 'static';

export type ComponentAction = 'install' | 'update' | 'uninstall' | 'check';

export type ComponentPhase =
  | 'resolve' | 'download' | 'verify' | 'extract'
  | 'backup' | 'install' | 'cleanup' | 'done' | 'error';

/** 一个可管理组件的状态（检测结果 + 安装记录合并）。 */
export interface ManagedComponent {
  id: string;
  name: string;
  kind: ComponentKind;
  summary: string;
  installed: boolean;
  version: string;
  path: string;
  /** 该组件是否支持从来源安装 */
  installable: boolean;
  /** 是否由本应用安装（有文件清单，可安全卸载） */
  removable: boolean;
  /** 安装时覆盖过旧文件 → 可以回滚到安装前 */
  backupAvailable?: boolean;
  /** 已安装记录的来源描述 */
  sourceLabel?: string;
  installedAt?: number;
  /** 已记录的更新目标版本（checkSource 之后填） */
  latest?: string;
  updateAvailable?: boolean;
  /** 为什么不能操作 / 检测说明 */
  note?: string;
  /** QQ 等外部组件：卸载入口 */
  uninstaller?: string;
}

/** 一个安装来源的探测结果。 */
export interface ComponentSource {
  id: string;
  kind: 'github' | 'url' | 'local' | 'winget';
  label: string;
  detail: string;
  available: boolean;
  latest: string;
  /** 可直接下载的地址（自动源探测到时给出） */
  sourceUrl?: string;
  /** GitHub 仓库型来源：只下真正要的文件，比整包 zipball 快得多 */
  repo?: { owner: string; repo: string; branch: string };
  /** 不可用时的原因 */
  reason?: string;
}

/** 安装请求。 */
export interface ComponentInstallInput {
  componentId: string;
  source:
    | { kind: 'archive'; path: string }
    | { kind: 'folder'; path: string }
    | { kind: 'url'; url: string; sha256?: string }
    /** 按文件从 GitHub 仓库取（只下 release-tools 里真正要的文件，比整包 zipball 快） */
    | { kind: 'repo-files'; owner: string; repo: string; branch: string }
    /** 通过 winget 下载官方安装包（官方 CDN 对普通脚本请求 403，winget 可用） */
    | { kind: 'winget'; version?: string };
  runtimeRoot?: string;
}

/** 安装/卸载进度事件。 */
export interface ComponentProgress {
  opId: string;
  componentId: string;
  action: ComponentAction;
  phase: ComponentPhase;
  percent: number;
  message: string;
}

/** 「组件与更新」设置（三级来源里前两级的用户配置）。 */
export interface UpdateSettings {
  /** 本地包目录：放了 zip 就优先用它（离线/内网场景） */
  localDir: string;
  /** 自定义 URL 模板，可用 {id} 占位 */
  customUrl: string;
  /** 上次检查更新的时间；0 = 从未检查 */
  lastCheckAt: number;
}

/** 本地包目录扫描结果（只读展示，证明真的扫到了）。 */
export interface LocalPackageScan {
  dir: string;
  exists: boolean;
  files: Array<{ name: string; size: number; path: string }>;
}

export interface ComponentOpResult {
  ok: boolean;
  reason?: string;
  components?: ManagedComponent[];
  backupDir?: string;
}

/* ============================ 远端部署（v3.2） ============================ */

/** 连接时临时提供的凭据，不落盘。 */
export interface RemoteSecret {
  password?: string;
  passphrase?: string;
}

/** 远端环境体检结果。 */
export interface RemoteHostInfo {
  ok: boolean;
  message: string;
  os?: string;
  kernel?: string;
  arch?: string;
  node?: string;
  docker?: string;
  unzip?: string;
  python?: string;
  user?: string;
  home?: string;
  diskFreeGb?: number;
  fingerprint?: string;
}

export type RemotePhase = 'connect' | 'probe' | 'upload' | 'extract' | 'start' | 'done' | 'error';

export interface RemoteProgress {
  opId: string;
  remoteId: string;
  phase: RemotePhase;
  percent: number;
  message: string;
}

export interface RemoteDeployInput {
  opId: string;
  id: string;
  secret?: RemoteSecret;
  /** 本地运行时压缩包（zip） */
  archivePath: string;
  /** 远端目标目录，留空用 ~/napcat-base/<档案名> */
  remoteDir?: string;
  /** 上传完是否立刻启动 */
  start?: boolean;
  /** 启动命令，默认 node napcat.mjs */
  startCommand?: string;
  /** 部署模式：原生（start.sh + node）或 Docker（compose） */
  mode?: 'native' | 'docker';
  /** Docker 镜像，默认 napcat/napcat:latest */
  dockerImage?: string;
  /** 宿主侧 WebUI 端口（映射到容器 6099） */
  dockerWebuiPort?: number;
  /** 宿主侧 OneBot 端口（映射到容器 3000） */
  dockerOnebotPort?: number;
}

export interface RemoteDeployResult {
  ok: boolean;
  reason?: string;
  remoteDir?: string;
  log?: string;
  host?: RemoteHostInfo;
}

/** 跨机端口转发（SSH 隧道）。 */
export interface RemoteTunnelInfo {
  id: string;
  profileId: string;
  /** 本机监听端口（127.0.0.1） */
  localPort: number;
  /** 远端目标端口 */
  remotePort: number;
  startedAt: number;
}

/* ---------------------------- 远端常驻监控（P2-10） ---------------------------- */

/** 探测方式：进程 / 容器 / 端口。 */
export type RemoteWatchCheck = 'process' | 'container' | 'port';

/** 已安装的远端监控记录。 */
export interface RemoteWatchRecord {
  profileId: string;
  dir: string;
  check: RemoteWatchCheck;
  /** 探测目标（容器名 / 匹配串 / 端口） */
  target: string;
  installedAt: number;
  /** P2-13：是否启用了 WebUI 账号态探活 */
  webui?: boolean;
  /** P2-13：WebUI 端口 */
  webuiPort?: number;
}

/**
 * P2-13：账号态（QQ 是不是真的还在线）。
 *
 * 独立于进程态：进程活着 ≠ QQ 在线。QQ 被踢下线时进程照样活着，
 * 只看端口/进程会漏报最常见的那类故障。
 */
export type WatchLoginState = 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN';

/** 安装远端监控的输入。 */
export interface RemoteWatchInstallInput {
  profileId: string;
  secret?: RemoteSecret;
  /** 远端目录，留空用默认 */
  dir?: string;
  check: RemoteWatchCheck;
  /** process 模式：pgrep 匹配串 */
  match?: string;
  /** container 模式：容器名 */
  container?: string;
  /** port 模式：OneBot 端口 */
  port?: number;
  /** 探测间隔（秒） */
  interval?: number;
  /** 两次掉线通知的最小间隔（秒） */
  debounce?: number;
  /** 掉线后是否发恢复通知 */
  notifyRecovered?: boolean;
  /** Webhook 地址（空 = 只记录不投递） */
  webhook?: string;
  /** Webhook Bearer 密钥 */
  secretKey?: string;
  /** P2-13：WebUI 端口（> 0 启用账号态探活）。 */
  webuiPort?: number;
  /** P2-13：运行时目录（脚本从 <dir>/config/webui.json 读 token）。 */
  webuiRuntime?: string;
}

/* ---------------------------- 远端运行时控制 ---------------------------- */

export type RemoteRunState = 'running' | 'stopped' | 'missing' | 'unknown';

export interface RemoteRuntimeStatus {
  ok: boolean;
  state: RemoteRunState;
  dir: string;
  message: string;
  pid?: number;
  uptime?: string;
  logSize?: number;
  lastLog?: string;
}

/** 本机记录的「某台远端部署到哪个目录」。 */
export interface RemoteBotRecord {
  profileId: string;
  dir: string;
  startCommand: string;
  deployedAt: number;
  lastActionAt?: number;
}

export interface RemoteControlResult {
  ok: boolean;
  reason?: string;
  status?: RemoteRuntimeStatus;
}

export interface RemoteLogsResult {
  ok: boolean;
  text: string;
  reason?: string;
}

/* ============================ 聊天媒体（P2-5） ============================ */

/** 媒体获取结果（主进程把媒体转成 dataURL 交给渲染层）。 */
export interface ChatMediaResult {
  ok: boolean;
  reason?: string;
  /** dataURL（image/* 或 audio/*），可直接给 <img src> / <audio src> */
  dataUrl?: string;
  kind?: 'image' | 'audio';
  bytes?: number;
  name?: string;
}
/* ============================ 应用内更新（P2-3） ============================ */

/** 更新源配置。 */
export interface AppUpdateSource {
  /** GitHub 仓库 owner/repo（用官方 Releases） */
  repo?: string;
  /** 自定义清单 URL（JSON），优先级高于 repo */
  manifestUrl?: string;
  /** 资产名匹配（默认按 win-x64 + .asar/.zip 匹配） */
  assetPattern?: string;
}

/** 检查更新结果。 */
export interface AppUpdateCheck {
  ok: boolean;
  reason?: string;
  current?: string;
  latest?: string;
  notes?: string;
  publishedAt?: string;
  assetName?: string;
  url?: string;
  size?: number;
  sha256?: string;
}

/** 下载进度。 */
export interface AppUpdateProgress {
  received: number;
  total: number;
  percent: number;
  speed: number;
  message?: string;
}

/** 启动时消费的一次性提示。 */
export interface AppUpdateNotice {
  kind: 'updated' | 'failed' | 'incomplete';
  text: string;
}
/* ============================ 聊天工作台（P1） ============================ */

/** 聊天附件类型。 */
export type ChatConvKind = 'group' | 'private';

/**
 * 聊天附件（P2-4）。
 *
 * image 走 send_msg 的 image 段（内核支持 base64:// 与本地路径）；
 * file 走 upload_group_file / upload_private_file（内核接口，必须给本地路径）。
 */
export interface ChatAttachment {
  kind: 'image' | 'file';
  /** 显示名（含扩展名） */
  name: string;
  /** 本机绝对路径；主进程会校验存在性与大小 */
  path: string;
  /** 字节数 */
  size: number;
  /** 图片的 dataURL 预览（可选） */
  preview?: string;
}

/** 附件校验结果。 */
export interface ChatAttachmentCheck {
  ok: boolean;
  reason?: string;
  attachment?: ChatAttachment;
}

/**
 * 会话唯一键，形如 `group:123456` / `private:10001`。
 * 由 chat-normalize.ts 的 convKey() 统一生成，禁止渲染层自行拼字符串。
 */
export interface ChatConversation {
  key: string;
  kind: ChatConvKind;
  /** 群号或对方 QQ 号 */
  targetId: number;
  name: string;
  /** 群人数（私聊无此字段） */
  memberCount?: number;
  /** 最近一条消息的文本摘要（来自本地存储，可空） */
  lastMessage?: string;
  lastAt?: number;
  /** 本地未读数（P1 只做展示，不做复杂已读同步） */
  unread?: number;
}

/** 结构化消息段（CQ 码 / 数组消息归一化后的结果）。 */
export interface ChatSegment {
  type: 'text' | 'at' | 'image' | 'record' | 'face' | 'reply' | 'forward' | 'json' | 'xml' | 'other';
  /** 展示用文本（富媒体段为占位符，如 [图片]） */
  text: string;
  /** 原始 data（at 的 qq、image 的 file 等），供将来富媒体渲染 */
  data?: Record<string, unknown>;
}

/** 一条聊天消息（本地存储与界面共用的统一模型）。 */
export interface ChatMessage {
  /** 本地唯一 id：`<botId>:<messageId>` 或事件去重后生成的 id */
  id: string;
  botId: string;
  convKey: string;
  kind: ChatConvKind;
  /** OneBot message_id（撤回 / 回复 / 去重依据）；事件可能缺失 */
  messageId: number | null;
  /** 发送者 QQ 号；自己发送时为登录号 */
  userId: number;
  /** 是否自己发送（self_id 对比，或 send_msg 回包标记） */
  self: boolean;
  senderName: string;
  /** 群名片（群消息 sender.card 优先） */
  senderCard?: string;
  /** 归一化后的消息段 */
  segments: ChatSegment[];
  /** 展示文本（segments 的 text 拼接） */
  text: string;
  /** 原始消息（CQ 字符串或数组 JSON），调试用 */
  raw: string;
  /** 秒级时间戳 */
  time: number;
  /** 是否已被撤回 */
  recalled?: boolean;
  /** 被回复的 message_id */
  replyTo?: number;
}

export interface ChatConversationList {
  ok: boolean;
  reason?: string;
  conversations: ChatConversation[];
  /** 内核不支持某个列表接口时的降级说明 */
  warnings?: string[];
}

export interface ChatHistoryResult {
  ok: boolean;
  reason?: string;
  messages: ChatMessage[];
  /** 内核补拉是否成功（false 时只回了本地记录） */
  kernelSynced?: boolean;
}

export interface ChatSendResult {
  ok: boolean;
  reason?: string;
  message?: ChatMessage;
  /** 发送失败时的可重试载荷（界面据此显示「重试」按钮） */
  failed?: ChatRetryPayload;
}

/** 发送失败后可重试的载荷。 */
export interface ChatRetryPayload {
  text: string;
  replyTo?: number;
  atUserId?: number;
  attachments: ChatAttachment[];
}

export interface ChatActionResult {
  ok: boolean;
  reason?: string;
  /** 受影响的 message_id（撤回时回带） */
  messageId?: number;
}

export interface ChatForwardNode {
  senderName: string;
  userId: number;
  text: string;
  time: number;
}

export interface ChatForwardResult {
  ok: boolean;
  reason?: string;
  nodes?: ChatForwardNode[];
}

export interface ChatSearchResult {
  ok: boolean;
  reason?: string;
  messages: ChatMessage[];
}

/** 实时事件流连接状态（界面状态灯）。 */
export interface ChatEventStatus {
  on: boolean;
  text: string;
}

/* ============================ 群文件（P2-6） ============================ */

/**
 * 群文件条目（归一化后的统一形态）。
 * 内核原始字段名不统一（file_id / folder_id、file_name / folder_name …），
 * 归一化在主进程 `group-files.normalizeGroupFiles` 里做。
 */
export interface GroupFileItem {
  /** file_id / folder_id */
  id: string;
  name: string;
  /** 字节数（目录取 total_size，取不到为 0） */
  size: number;
  /** true = 目录 */
  isDir: boolean;
  /** 可下载直链（内核给了才有） */
  url?: string;
}

/** 群文件容量（内核 get_group_file_system_info）。 */
export interface GroupFileCapacity {
  used?: number;
  total?: number;
}

export interface GroupFileListResult {
  ok: boolean;
  reason?: string;
  items: GroupFileItem[];
  capacity?: GroupFileCapacity;
}

/* ------------------------- P2-12 配置包导出 / 导入 ------------------------- */

/** 冲突处理策略。 */
export type ConfigImportStrategy = 'skip' | 'overwrite' | 'rename';

/** 一个冲突项。 */
export interface ConfigConflict {
  /** 冲突类型 */
  kind: 'same-id' | 'same-uin' | 'same-endpoint' | 'same-root' | 'same-framework-connection';
  /** 哪一部分 */
  section: 'bots' | 'remotes' | 'frameworks' | 'endpoints' | 'frameworkConnections';
  /** 本机已有那条的标识 */
  existingId: string;
  /** 包里那条的标识 */
  incomingId: string;
  /** 一句话说明 */
  detail: string;
}

/** 配置包清单。 */
export interface ConfigBundleManifest {
  formatVersion: number;
  exportedAt: string;
  appVersion: string;
  sections: string[];
  counts: { bots: number; remotes: number; frameworks: number; endpoints: number };
  /** 被清空的机密字段（诚实告知，不静默） */
  redacted: string[];
}

export interface ConfigExportResult {
  ok: boolean;
  reason?: string;
  exportPath?: string;
  manifest?: ConfigBundleManifest;
  bytes?: number;
}

export interface ConfigImportPreview {
  ok: boolean;
  reason?: string;
  manifest?: ConfigBundleManifest;
  counts?: {
    bots: number; remotes: number; frameworks: number; endpoints: number;
    /** P2-15：框架侧连接配置条数 */
    frameworkConnections?: number;
    /** P2-15：前端偏好键数 */
    frontendPrefs?: number;
  };
  conflicts: ConfigConflict[];
  cleanCounts?: {
    bots: number; remotes: number; frameworks: number; endpoints: number;
    frameworkConnections?: number;
    frontendPrefs?: number;
  };
  /** P2-15：前端偏好的同名不同值键（低风险，只提示） */
  frontendPrefConflicts?: string[];
}

export interface ConfigImportResult {
  ok: boolean;
  reason?: string;
  imported: {
    bots: number; remotes: number; frameworks: number; endpoints: number;
    frameworkConnections?: number;
    frontendPrefs?: number;
  };
  skipped: {
    bots: number; remotes: number; frameworks: number; endpoints: number;
    frameworkConnections?: number;
    frontendPrefs?: number;
  };
  notes: string[];
}
