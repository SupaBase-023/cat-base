import fs from 'node:fs';
import { decryptSecretsInPlace, encryptSecretsInPlace } from './secret-store';
import path from 'node:path';
import type {
  AppConfig, ConfigBundle, Instance, LaunchType, Profile, PortSource, DiscoverySource
} from '../shared/types';
import { listBots } from './bots';

/**
 * 通用 NapCat 底座配置层。
 * 领域模型见 shared/types.ts：Instance 与 uin 解耦、端口可空可配、下游不进模型。
 * 唯一的“SnowCat”字样来自内置 preset 数据（可编辑 / 可删除 / 可覆盖），不参与任何业务判断。
 *
 * 【第二轮收敛】Bot 是唯一实体：Instance 只剩「历史档案 + 展示形状」两种用途，
 * 真正的运行时归属、端口、token 全在 bots.json。活动对象由 activeBotId 记录，
 * getActiveBotAsInstanceView() 把 Bot 映射成 webui / port-resolver 需要的形状，
 * 这样内嵌 WebUI、白名单、深链、token 注入都只认 Bot，避免两套模型各自说谎。
 */

const LAUNCH_TYPES: LaunchType[] = ['onekey', 'shell-node', 'framework', 'external'];
const BUILTIN_INSTANCE_ID = 'builtin-snowcat-01';
const BUILTIN_PROFILE_KEY = 'snowcat';

const defaultSettings = (): AppConfig => ({
  autoStart: false,
  closeAction: 'tray',
  notificationsEnabled: true,
  // 后台接收默认关闭：订阅内核事件流会持续占用资源，用户显式开启才生效
  chatBackgroundReceive: false,
  // 防撤回默认关闭（上游同款：默认关，用户显式开启）
  chatAntiRecall: false,
  credentialKey: '',
  theme: 'dark',
  lastRoute: '/',
  activeView: 'console',
  searchRoots: [],
  portStartHint: 6099, // 仅作为发现起点提示；真实端口一律由实例动态解析
  // R3 · G-2：本地掉线监控默认关闭 —— 它会周期性探测 WebUI 并可能对外发 webhook
  localWatch: {
    enabled: false,
    webhook: '',
    webhookSecret: '',
    intervalSec: 20,
    debounceSec: 300,
    notifyRecovered: false,
    desktopNotify: true,
    autoRestartEnabled: false,
    autoRestartDelaySec: 60,
    autoRestartMaxCount: 3,
    autoRestartGraceSec: 30
  },
  windowBounds: {
    console: { x: -1, y: -1, width: 900, height: 620 },
    webui: { x: -1, y: -1, width: 1200, height: 800 }
  }
});

/**
 * 内置 SnowCat preset —— 仅是一组可编辑的起始值，不是主题、不是绑定、不是默认账号。
 * 用户可在设置中修改路径 / 端口 / 启动方式，或删除该 profile 后新建任意实例。
 * 路径仅作“可选起点”，不写死在业务逻辑里；自动发现会产出其它候选。
 */
function builtinPreset(): { instances: Instance[]; profiles: Profile[] } {
  const shellDir = path.join('Q:' + path.sep, '机器人', 'bot', 'SnowCat.Portable', 'SnowCat.9.9.37-54395.Shell');
  const instance: Instance = {
    id: BUILTIN_INSTANCE_ID,
    name: 'SnowCat-QQ',
    launchType: 'onekey',
    qqPath: path.join(shellDir, 'QQ.exe'),
    shellDir,
    uin: undefined,
    webuiPort: undefined,
    portSource: undefined,
    discoverySource: 'manual',
    description: '内置预设提供的可选起点，路径与启动方式均可自由编辑',
    createdAt: Date.now()
  };
  const profile: Profile = {
    key: BUILTIN_PROFILE_KEY,
    name: 'SnowCat',
    instanceIds: [BUILTIN_INSTANCE_ID],
    description: '内置预设 · 可作为起点自行修改',
    builtin: true
  };
  return { instances: [instance], profiles: [profile] };
}

interface Persisted {
  version: 2;
  settings: AppConfig;
  instances: Instance[];
  profiles: Profile[];
  activeProfileId: string;
  activeInstanceId: string | null;
  /** 当前活动 Bot（唯一实体）。旧文件可能没有，读取时按「第一个 Bot」兜底。 */
  activeBotId?: string | null;
  /** 旧 Instance → Bot 的一次性迁移是否已执行（防止每次启动重复迁移）。 */
  migrated?: boolean;
}

let bundle: ConfigBundle = {
  settings: defaultSettings(),
  instances: [],
  profiles: [],
  activeProfileId: BUILTIN_PROFILE_KEY,
  activeInstanceId: null,
  activeBotId: null
};
let configPath = '';
/** 活动 Bot id；null 表示未指定（读取时回落到第一个 Bot）。 */
let activeBotId: string | null = null;
/** 迁移标记：只在 config.json 里落一次。 */
let migrated = false;
const warnings: string[] = [];
let configChangeListener: ((bundle: ConfigBundle) => void) | null = null;

/** 端口/账号回填等非 UI 触发的变更也要同步到渲染进程。 */
export function setConfigChangeListener(cb: (bundle: ConfigBundle) => void): void {
  configChangeListener = cb;
}

/** 读取 UTF-8 无 BOM 文本；返回 null 表示编码异常。 */
export function readUtf8(file: string): string | null {
  try {
    if (!fs.existsSync(file)) return null;
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.includes('\uFFFD')) return null;
    return text;
  } catch {
    return null;
  }
}

/** 原子写入 UTF-8 无 BOM，避免半截文件。 */
export function writeUtf8Atomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content.replace(/^\uFEFF/, ''), { encoding: 'utf8', flag: 'w' });
  fs.renameSync(tmp, file);
}

function normalizePort(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return undefined;
  return n;
}

function normalizeUin(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const s = String(value).trim();
  return /^\d+$/.test(s) ? s : undefined;
}

function sanitizeInstance(raw: Partial<Instance>, base?: Instance): Instance {
  const launchType: LaunchType = LAUNCH_TYPES.includes(raw.launchType as LaunchType)
    ? (raw.launchType as LaunchType)
    : (base?.launchType ?? 'onekey');
  const out: Instance = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : base?.id ?? newId('inst'),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : base?.name ?? 'NapCat',
    launchType,
    qqPath: raw.qqPath ?? base?.qqPath,
    shellDir: raw.shellDir ?? base?.shellDir,
    bootEntry: raw.bootEntry ?? base?.bootEntry,
    nodePath: raw.nodePath ?? base?.nodePath,
    entryFile: raw.entryFile ?? base?.entryFile,
    frameworkDir: raw.frameworkDir ?? base?.frameworkDir,
    configFile: raw.configFile ?? base?.configFile,
    host: raw.host ?? base?.host ?? '127.0.0.1',
    uin: normalizeUin(raw.uin !== undefined ? raw.uin : base?.uin),
    webuiPort: normalizePort(raw.webuiPort !== undefined ? raw.webuiPort : base?.webuiPort),
    portSource: (raw.portSource ?? base?.portSource) as PortSource | undefined,
    discoverySource: (raw.discoverySource ?? base?.discoverySource) as DiscoverySource | undefined,
    description: raw.description ?? base?.description,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : base?.createdAt ?? Date.now()
  };
  // 切换 launchType 时只保留公共字段，形态专有字段由表单重新填入（ux-spec §2.3）
  if (!base || base.launchType !== launchType) {
    if (launchType === 'onekey') {
      out.nodePath = undefined; out.entryFile = undefined; out.frameworkDir = undefined; out.configFile = undefined;
    } else if (launchType === 'shell-node') {
      out.bootEntry = undefined; out.frameworkDir = undefined; out.configFile = undefined;
    } else if (launchType === 'framework') {
      out.bootEntry = undefined; out.nodePath = undefined; out.qqPath = undefined;
    } else {
      out.bootEntry = undefined; out.nodePath = undefined; out.entryFile = undefined;
      out.frameworkDir = undefined; out.configFile = undefined; out.qqPath = undefined; out.shellDir = undefined;
    }
  }
  return out;
}

function sanitizeSettings(raw: Partial<AppConfig>, base: AppConfig): AppConfig {
  const out: AppConfig = { ...base, ...raw, windowBounds: { ...base.windowBounds, ...(raw.windowBounds ?? {}) } };
  out.autoStart = Boolean(out.autoStart);
  out.notificationsEnabled = Boolean(out.notificationsEnabled);
  out.closeAction = out.closeAction === 'exit' ? 'exit' : 'tray';
  out.theme = out.theme === 'light' || out.theme === 'system' || out.theme === 'cappuccino' ? out.theme : 'dark';
  out.activeView = out.activeView === 'webui' ? 'webui' : 'console';
  out.credentialKey = typeof out.credentialKey === 'string' ? out.credentialKey.trim() : '';
  if (out.credentialKey.toLowerCase() === 'token') out.credentialKey = '';
  out.lastRoute = typeof out.lastRoute === 'string' && out.lastRoute.startsWith('/') ? out.lastRoute : '/';
  out.searchRoots = Array.isArray(out.searchRoots) ? out.searchRoots.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];
  const hint = normalizePort(out.portStartHint);
  out.portStartHint = hint ?? 6099;
  // R3 · G-2：本地掉线监控设置的类型收敛
  const lw = out.localWatch;
  out.localWatch = {
    enabled: Boolean(lw?.enabled),
    webhook: typeof lw?.webhook === 'string' ? lw.webhook.trim() : '',
    webhookSecret: typeof lw?.webhookSecret === 'string' ? lw.webhookSecret : '',
    intervalSec: Math.min(Math.max(Math.round(Number(lw?.intervalSec) || 20), 5), 3600),
    debounceSec: Math.min(Math.max(Math.round(Number(lw?.debounceSec) || 0), 0), 86400),
    notifyRecovered: Boolean(lw?.notifyRecovered),
    desktopNotify: lw?.desktopNotify !== false,
    // R3 · G-3：离线自动重启
    autoRestartEnabled: Boolean(lw?.autoRestartEnabled),
    autoRestartDelaySec: Math.min(Math.max(Math.round(Number(lw?.autoRestartDelaySec) || 60), 0), 86400),
    autoRestartMaxCount: Math.min(Math.max(Math.round(Number(lw?.autoRestartMaxCount) || 0), 0), 50),
    autoRestartGraceSec: Math.min(Math.max(Math.round(Number(lw?.autoRestartGraceSec) || 0), 0), 3600)
  };
  for (const key of ['console', 'webui'] as const) {
    const b = out.windowBounds[key];
    if (!b || !Number.isFinite(b.width) || !Number.isFinite(b.height) || b.width < 400 || b.height < 300) {
      out.windowBounds[key] = base.windowBounds[key];
    }
  }
  return out;
}

function sanitizeBundle(raw: Partial<Persisted>): ConfigBundle {
  const base = builtinPreset();
  const settings = sanitizeSettings(raw.settings ?? {}, defaultSettings());
  const instances = Array.isArray(raw.instances)
    ? raw.instances.filter((i): i is Instance => Boolean(i && typeof i === 'object')).map((i) => sanitizeInstance(i))
    : base.instances;
  // 首次启动使用内置 preset（含可编辑起点实例）；否则尊重用户空列表
  const profiles = Array.isArray(raw.profiles)
    ? raw.profiles
        .filter((p): p is Profile => Boolean(p && typeof p === 'object' && typeof p.key === 'string'))
        .map((p) => ({
          key: String(p.key),
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Profile',
          instanceIds: Array.isArray(p.instanceIds) ? p.instanceIds.filter((id): id is string => typeof id === 'string') : [],
          // botIds 是收敛后的分组口径（instanceIds 仅作历史字段保留，不再参与业务判断）
          botIds: Array.isArray(p.botIds) ? p.botIds.filter((id): id is string => typeof id === 'string') : [],
          description: typeof p.description === 'string' ? p.description : '',
          builtin: Boolean(p.builtin)
        }))
    : base.profiles;
  const validProfiles = profiles.length > 0 ? profiles : base.profiles;
  const validInstances = raw.instances === undefined ? base.instances : instances;
  const activeProfileId = validProfiles.some((p) => p.key === raw.activeProfileId)
    ? String(raw.activeProfileId)
    : validProfiles[0].key;
  const activeInstanceId = typeof raw.activeInstanceId === 'string' && validInstances.some((i) => i.id === raw.activeInstanceId)
    ? raw.activeInstanceId
    : (validInstances[0]?.id ?? null);
  const nextActiveBotId = typeof raw.activeBotId === 'string' && raw.activeBotId ? raw.activeBotId : null;
  return {
    settings, instances: validInstances, profiles: validProfiles, activeProfileId, activeInstanceId,
    activeBotId: nextActiveBotId
  };
}

export function newId(prefix = 'inst'): string {
  const crypto = require('node:crypto') as typeof import('node:crypto');
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * 惰性拿 electron 的 app。
 *
 * 顶层 import electron 会让本模块在**纯 node 环境**里加载失败
 * （Electron 的 RUN_AS_NODE 模式不提供 'electron' 模块）。
 * MCP 的 stdio 形态就跑在那种环境里，所以这里必须惰性。
 */
function electronApp(): typeof import('electron').app | null {
  try {
    const mod = require('electron') as typeof import('electron');
    return mod?.app ?? null;
  } catch {
    return null;
  }
}

export function initConfig(userDataDir?: string): void {
  /**
   * userDataDir 可显式传入。
   *
   * 原因：MCP 的 stdio 形态会在**纯 node 环境**里跑（Windows 上 GUI 子系统的 exe
   * 没有可用的 stdout，走不了 stdio 协议），那里拿不到 electron 的 app.getPath，
   * 只能由调用方把目录传进来。不传时行为与以前完全一致。
   */
  const dir = userDataDir ?? electronApp()?.getPath('userData');
  if (!dir) throw new Error('无法确定用户数据目录：请显式传入 userDataDir');
  configPath = path.join(dir, 'config.json');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  if (!fs.existsSync(configPath)) {
    bundle = sanitizeBundle({});
    activeBotId = null;
    migrated = false;
    persist(bundle);
    return;
  }
  const text = readUtf8(configPath);
  if (text === null) {
    warnings.push(`配置文件编码错误（需 UTF-8 无 BOM）：${configPath}`);
    bundle = sanitizeBundle({});
    return;
  }
  try {
    const parsed = JSON.parse(text) as Partial<Persisted>;
    /**
     * R3 · G-1：凭据解密。
     *
     * 落盘态是 `webhookSecretEnc`，内存态统一是明文 `webhookSecret`。
     * 解不开（换用户/机器）→ 凭据按空处理，不让整个配置加载失败。
     */
    decryptSecretsInPlace(parsed, CONFIG_SECRET_PATHS);
    bundle = sanitizeBundle(parsed);
    activeBotId = bundle.activeBotId ?? null;
    migrated = parsed.migrated === true;
  } catch {
    warnings.push(`配置文件解析失败，已恢复默认通用底座配置：${configPath}`);
    bundle = sanitizeBundle({});
  }
}

/** config.json 里的凭据字段路径。 */
const CONFIG_SECRET_PATHS = ['$.settings.localWatch.webhookSecret'];

function persist(next: ConfigBundle): ConfigBundle {
  const payload: Persisted = {
    version: 2,
    settings: next.settings,
    instances: next.instances,
    profiles: next.profiles,
    activeProfileId: next.activeProfileId,
    activeInstanceId: next.activeInstanceId,
    activeBotId,
    migrated
  };
  // R3 · G-1：写盘前加密凭据（深拷贝，内存态保持明文）
  const out = JSON.parse(JSON.stringify(payload)) as Persisted;
  encryptSecretsInPlace(out, CONFIG_SECRET_PATHS);
  writeUtf8Atomic(configPath, JSON.stringify(out, null, 2));
  configChangeListener?.(clone());
  return next;
}

function clone(): ConfigBundle {
  const copy = JSON.parse(JSON.stringify(bundle)) as ConfigBundle;
  // activeBotId 是模块级实时值（可能刚被别的模块改过），clone 时必须取最新。
  copy.activeBotId = getActiveBotId();
  return copy;
}

export function getBundle(): ConfigBundle {
  return clone();
}

export function getConfig(): AppConfig {
  return clone().settings;
}

export function getConfigWarnings(): string[] {
  return [...warnings];
}

export function configFilePath(): string {
  return configPath;
}

export function saveSettings(patch: Partial<AppConfig>): ConfigBundle {
  bundle = { ...bundle, settings: sanitizeSettings(patch, bundle.settings) };
  return persist(clone());
}

/* ------------------------------ Instance ------------------------------ */

export function getInstance(id: string): Instance | undefined {
  return bundle.instances.find((i) => i.id === id);
}

export function getActiveInstance(): Instance | undefined {
  return bundle.instances.find((i) => i.id === bundle.activeInstanceId);
}

export function addInstance(input: Partial<Instance> & { name: string; launchType: LaunchType }): ConfigBundle {
  const inst = sanitizeInstance({ ...input, id: newId('inst') });
  bundle = { ...bundle, instances: [...bundle.instances, inst], activeInstanceId: inst.id };
  const profile = bundle.profiles.find((p) => p.key === bundle.activeProfileId);
  if (profile) {
    bundle = {
      ...bundle,
      profiles: bundle.profiles.map((p) => p.key === profile.key ? { ...p, instanceIds: [...p.instanceIds, inst.id] } : p)
    };
  }
  return persist(clone());
}

export function updateInstance(id: string, patch: Partial<Instance>): ConfigBundle {
  const idx = bundle.instances.findIndex((i) => i.id === id);
  if (idx < 0) return clone();
  const next = sanitizeInstance({ ...bundle.instances[idx], ...patch, id }, bundle.instances[idx]);
  const instances = [...bundle.instances];
  instances[idx] = next;
  bundle = { ...bundle, instances };
  return persist(clone());
}

export function removeInstance(id: string): ConfigBundle {
  bundle = {
    ...bundle,
    instances: bundle.instances.filter((i) => i.id !== id),
    profiles: bundle.profiles.map((p) => ({ ...p, instanceIds: p.instanceIds.filter((pid) => pid !== id) })),
    activeInstanceId: bundle.activeInstanceId === id ? null : bundle.activeInstanceId
  };
  if (bundle.activeInstanceId === null) bundle.activeInstanceId = bundle.instances[0]?.id ?? null;
  return persist(clone());
}

export function setActiveInstance(id: string): void {
  if (bundle.instances.some((i) => i.id === id)) {
    bundle = { ...bundle, activeInstanceId: id };
    persist(clone());
  }
}

/* -------------------------------- Bot 收敛 -------------------------------- */

/**
 * 当前活动 Bot id。
 * 没显式指定（或指定的 Bot 已被删除）时回落到第一个 Bot —— 单 Bot 场景下无需用户选择。
 */
export function getActiveBotId(): string | null {
  const bots = listBots();
  if (bots.length === 0) return null;
  if (activeBotId && bots.some((b) => b.id === activeBotId)) return activeBotId;
  return bots[0].id;
}

/** 切换活动 Bot（内嵌 WebUI、token、选号都跟随它）。 */
export function setActiveBotId(id: string): void {
  if (!listBots().some((b) => b.id === id)) return;
  if (activeBotId === id) return;
  activeBotId = id;
  bundle = { ...bundle, activeBotId: id };
  persist(clone());
}

/**
 * 若 config.json 里还没写活动 Bot，就把当前生效的那只固化下来。
 * 这样配置是自解释的（不必每次靠「取第一个」的回落规则猜），且 Bot 顺序变化时不会偷偷换人。
 */
export function pinActiveBot(): void {
  if (activeBotId) return;
  const id = getActiveBotId();
  if (!id) return;
  activeBotId = id;
  bundle = { ...bundle, activeBotId: id };
  persist(clone());
}

/**
 * 把活动 Bot 映射成 webui.ts / port-resolver.ts 需要的 Instance 形状。
 *
 * 为什么保留 Instance 形状而不是改签名：deepLink / 白名单 / staticAssetsOk 这些纯函数
 * 只依赖 { webuiPort, shellDir }，改签名会牵动 6 个模块；映射一层是成本最低且不易再分叉的做法。
 * 映射后不存在第二份数据 —— 每次调用都从 bots.json 的实时值取，Bot 改端口立即生效。
 */
export function getActiveBotAsInstanceView(): Instance | undefined {
  const id = getActiveBotId();
  if (!id) return undefined;
  const bot = listBots().find((b) => b.id === id);
  if (!bot) return undefined;
  return {
    id: bot.id,
    name: bot.name,
    launchType: 'onekey',
    qqPath: path.join(bot.runtimeRoot, 'QQ.exe'),
    shellDir: bot.runtimeRoot,
    uin: bot.uin || undefined,
    webuiPort: bot.port,
    portSource: 'configured',
    discoverySource: 'manual',
    description: `${bot.backend} 运行时`,
    createdAt: bot.createdAt
  };
}

/** 一次性迁移标记（见 index.ts：只有 false 时才跑 migrateFromInstances）。 */
export function isMigrated(): boolean {
  return migrated;
}

export function markMigrated(): void {
  // 顺手把「实际生效的活动 Bot」固化下来，config.json 才是自解释的（不必每次靠回落规则猜）。
  const resolved = activeBotId ?? getActiveBotId();
  const dirty = !migrated || resolved !== activeBotId;
  migrated = true;
  activeBotId = resolved;
  if (dirty) persist(clone());
}

/**
 * 旧 Profile 的 instanceIds → botIds（migrateFromInstances 生成的 Bot id 是 `bot_<instanceId>`）。
 * 保留分组能力，但不再依赖 Instance 列表。
 */
export function migrateProfileBotIds(): void {
  const botIds = new Set(listBots().map((b) => b.id));
  let dirty = false;
  const profiles = bundle.profiles.map((p) => {
    const mapped = p.instanceIds
      .map((id) => (id.startsWith('bot_') ? id : `bot_${id}`))
      .filter((id) => botIds.has(id));
    const prev = p.botIds ?? [];
    if (mapped.length === prev.length && mapped.every((v, i) => v === prev[i])) return p;
    dirty = true;
    return { ...p, botIds: mapped };
  });
  if (!dirty) return;
  bundle = { ...bundle, profiles };
  persist(clone());
}

/* ------------------------------- Profile ------------------------------- */

export function addProfile(input: {
  name: string; description?: string; instanceIds?: string[]; botIds?: string[];
}): ConfigBundle {
  const key = newId('profile');
  const profile: Profile = {
    key,
    name: String(input.name || 'New Profile').trim(),
    description: String(input.description ?? ''),
    instanceIds: Array.isArray(input.instanceIds) ? input.instanceIds : [],
    botIds: Array.isArray(input.botIds) ? input.botIds : [],
    builtin: false
  };
  bundle = { ...bundle, profiles: [...bundle.profiles, profile], activeProfileId: key };
  return persist(clone());
}

export function updateProfile(key: string, patch: Partial<Profile>): ConfigBundle {
  /**
   * R3 · G-10：内置 Profile **只读**（ux-spec §1.4「内置预设只读」）。
   *
   * 不只靠界面禁用 —— 用户可以直接调 IPC，主进程必须自己拦。
   * 内置 Profile 是出厂预设，改了会让「恢复默认」失去意义。
   */
  if (bundle.profiles.find((p) => p.key === key)?.builtin) {
    return clone();
  }
  bundle = {
    ...bundle,
    profiles: bundle.profiles.map((p) => p.key === key
      ? {
        ...p,
        name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : p.name,
        description: patch.description !== undefined ? String(patch.description) : p.description,
        instanceIds: Array.isArray(patch.instanceIds) ? patch.instanceIds : p.instanceIds,
        botIds: Array.isArray(patch.botIds) ? patch.botIds : p.botIds
      }
      : p)
    };
    return persist(clone());
  }

export function removeProfile(key: string): ConfigBundle {
  // R3 · G-10：内置 Profile 不可删除（同上，主进程兜底）
  if (bundle.profiles.find((p) => p.key === key)?.builtin) return clone();
  const remaining = bundle.profiles.filter((p) => p.key !== key);
  if (remaining.length === bundle.profiles.length) return clone();
  const profiles = remaining.length > 0 ? remaining : builtinPreset().profiles;
  bundle = {
    ...bundle,
    profiles,
    activeProfileId: bundle.activeProfileId === key ? profiles[0].key : bundle.activeProfileId
  };
  return persist(clone());
}

export function duplicateProfile(key: string): ConfigBundle {
  const source = bundle.profiles.find((p) => p.key === key);
  if (!source) return clone();
  return addProfile({ name: `${source.name} 副本`, description: source.description, instanceIds: [...source.instanceIds] });
}

export function switchProfile(key: string): ConfigBundle {
  if (!bundle.profiles.some((p) => p.key === key)) return clone();
  bundle = { ...bundle, activeProfileId: key };
  const ids = bundle.profiles.find((p) => p.key === key)?.instanceIds ?? [];
  if (!bundle.activeInstanceId || !ids.includes(bundle.activeInstanceId)) {
    bundle.activeInstanceId = ids[0] ?? null;
  }
  return persist(clone());
}

export function saveWindowBounds(view: 'console' | 'webui', bounds: WindowBoundsLike): void {
  const settings = bundle.settings;
  settings.windowBounds[view] = bounds as AppConfig['windowBounds']['console'];
  saveSettings(settings);
}

type WindowBoundsLike = NonNullable<AppConfig['windowBounds']['console']>;

/* --------------------------- 实例派生路径 --------------------------- */

export interface InstancePaths {
  shellDir: string;
  webuiConfig: string;
  staticDir: string;
  bootLog: string;
}

export function getInstancePaths(instance: Instance | undefined): InstancePaths | null {
  const shellDir = instance?.shellDir;
  if (!shellDir) return null;
  return {
    shellDir,
    webuiConfig: path.join(shellDir, 'config', 'webui.json'),
    staticDir: path.join(shellDir, 'static'),
    bootLog: path.join(shellDir, 'nc-boot.log')
  };
}

/** token 只从当前实例的 shellDir/config/webui.json 动态读，不落外壳配置、不进日志。 */
export function readWebuiToken(instance: Instance | undefined): { token: string; error?: string; source?: string } {
  const paths = getInstancePaths(instance);
  if (!paths) return { token: '', error: '实例未配置 Shell 目录，无法读取 token' };
  const text = readUtf8(paths.webuiConfig);
  if (text === null) {
    return { token: '', error: `读取 token 失败：配置文件编码错误或缺失（${paths.webuiConfig}）` };
  }
  try {
    const json = JSON.parse(text) as { token?: string };
    if (!json.token || typeof json.token !== 'string') {
      return { token: '', error: `读取 token 失败：webui.json 缺少 token 字段（${paths.webuiConfig}）` };
    }
    return { token: json.token, source: paths.webuiConfig };
  } catch (e) {
    return { token: '', error: `读取 token 失败：JSON 解析错误（${(e as Error).message}）` };
  }
}

/** 从 webui.json 读取端口候选（若存在）。 */
export function readConfiguredPort(instance: Instance | undefined): number | undefined {
  const paths = getInstancePaths(instance);
  if (!paths) return undefined;
  const text = readUtf8(paths.webuiConfig);
  if (!text) return undefined;
  try {
    const json = JSON.parse(text) as { port?: number; webuiPort?: number; httpPort?: number };
    return normalizePort(json.port ?? json.webuiPort ?? json.httpPort);
  } catch {
    return undefined;
  }
}
