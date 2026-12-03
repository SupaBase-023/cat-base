/**
 * OneBot 动作覆盖度探测（R2）。
 *
 * ## 为什么要探测，而不是等一份清单
 * 裁决 C1 记着「SnowCat 56 项独门动作缺权威清单」。但**内核自己知道它支持什么** ——
 * WebUI 的接口调试页需要列出全部动作，那个数据源就在内核里
 * （上游 NapCat 是 `/api/Debug/schemas`）。
 *
 * 所以缺口应该是**自动算出来的**：
 * ```
 * 缺口 = 内核支持的动作 − 我们内置支持的动作
 * ```
 * 这样有几个好处：
 * - 权威：来源是内核本身，不靠人工抄
 * - 会自己更新：内核加了新动作，下次探测就能看出来
 * - 不依赖那份缺失的清单
 *
 * ## 探测不到怎么办
 * **如实说探测不到**，而不是猜。
 * 探测失败时 `kernelActions` 为 null，报告里明确写「无法枚举」并给出原因，
 * 同时保留「已知缺口」的定性说明（SnowCat 独门动作未覆盖）。
 *
 * ## 动作分级
 * OneBot v11 里 `get_*` 是查询惯例。分成两个工具：
 * - `onebot_query`：只允许 `get_` / `fetch_` 前缀（只读授权）
 * - `onebot_call`：允许任意动作（实例操作授权）
 *
 * 前缀判定是**约定**不是保证，所以 `onebot_query` 用的是**白名单前缀**，
 * 而 `onebot_call` 才是全权限入口。
 */
import { ONEBOT_ACTIONS, onebotCall } from './debug-console';
import { getBot } from './bots';
import { loginCredential, postApi } from './api-client';
import { readTokenFromRuntime } from './bots';
import { runtime } from './runtime';
import {
  SNOWCAT_ACTIONS,
  SNOWCAT_ACTION_BASELINE,
  SNOWCAT_ACTION_COUNTS,
} from './snowcat-actions';

/** 只读动作的白名单前缀。 */
export const READONLY_ACTION_PREFIXES = ['get_', 'fetch_'];

/** 判断一个动作是否属于只读查询。 */
export function isReadonlyAction(action: string): boolean {
  const a = action.trim().toLowerCase();
  return READONLY_ACTION_PREFIXES.some((p) => a.startsWith(p));
}

/** 覆盖度报告。 */
export interface CoverageReport {
  /** 调试台内置的动作清单（只有 18 个常用动作） */
  debugConsoleActions: string[];
  /** **本机动作基线**（真机实测 198 个，含 SnowCat 独门） */
  supported: string[];
  /** 基线里 v11 标准动作数 */
  v11Count: number;
  /** 基线里 SnowCat 独门动作数 */
  snowcatCount: number;
  /** 内核实际支持的动作；null = 探测不到 */
  kernelActions: string[] | null;
  /** 探测失败原因（探测不到时） */
  probeError?: string;
  /**
   * 内核支持、但**本机基线里没有**的动作。
   *
   * 注意口径：动作层面的缺口指「调不到」，而 `onebot_call` 能调任意动作，
   * 所以这个数组为**空**才是正常的（内核有的我们基线都有）。
   * 若非空，说明内核比基线新 —— 需要重跑 `scripts/gen-snowcat-actions.mjs` 更新基线。
   */
  gap: string[];
  /** 定性说明的已知缺口 */
  knownGaps: string[];
  /** 探测用的 Bot id */
  botId: string;
}

/** 定性说明的已知缺口。
 *
 * 写清楚**是什么、为什么、影响多大**，让 AI 知道自己能做什么、不能做什么。
 */
export const KNOWN_GAPS: string[] = [
  /**
   * 这里曾经有一条「SnowCat 独门动作未内置」的说明 ——
   * 那是**错的**，而且是本模块自己造成的误导。
   *
   * `onebot_call` 从一开始就能调**任意**动作（不限清单），
   * 所以「独门动作未覆盖」从来不是真的缺口 ——
   * 缺的只是「**让人知道有哪些动作**」。
   *
   * 现在那份清单已经从**真实内核**拿到了（`/api/Debug/schemas`，
   * 见 `src/main/snowcat-actions.json` 的来源说明），
   * `onebot_actions` 能报出全部动作 → **动作层面的缺口闭合**。
   *
   * 剩下的真缺口只有一条：**参数说明**。
   */
  '动作层面已无缺口：SnowCat 独门动作的权威清单已从真实内核的 /api/Debug/schemas 取到' +
    `（基线 ${SNOWCAT_ACTION_COUNTS.total} 个：v11 ${SNOWCAT_ACTION_COUNTS.v11} / 独门 ` +
    `${SNOWCAT_ACTION_COUNTS.snowcat}），onebot_actions 可报全表，onebot_call 可调任意动作。`,
  '剩余缺口是**参数说明**（payloadSchema）：清单只有动作名，参数要内核在线才探测得到。' +
    '探测不到时 onebot_action_schema 会明确说明，请参考 OneBot v11 规范或 SnowCat 源码。',
  `源码里有但当前内核未实现的 ${SNOWCAT_ACTION_BASELINE.sources.onlySource.length} 个动作` +
    `（${SNOWCAT_ACTION_BASELINE.sources.onlySource.slice(0, 6).join('、')}…）` +
    '属**版本差异**，不算缺口 —— 换更新的内核就会出现。'
];

/**
 * 容器键黑名单。
 *
 * 这些键是**结构容器**而不是动作名 —— 不能把它们收进动作列表，
 * 否则覆盖报告里会出现「内核支持 data 动作」这种假条目。
 */
const CONTAINER_KEYS = new Set([
  'actions', 'schemas', 'list', 'data', 'names', 'items', 'result', 'results',
  'action', 'name', 'action_name', 'actionName', 'code', 'status', 'retcode',
  'message', 'msg', 'echo', 'error', 'detail', 'desc', 'description'
]);

/**
 * 从内核返回的 payload 里宽松地提取动作名。
 *
 * 没实测过这个端点的确切结构（我们手上没有真实内核实例），
 * 所以这里接受几种常见形态，认不出来就返回空数组而不是瞎猜。
 */
export function extractActionNames(payload: unknown): string[] {
  const found = new Set<string>();
  /**
   * 动作名的合法性判据（**已按真实内核返回校准**）：
   * - 必须以**小写字母**开头（OneBot v11 的动作名是小写蛇形）
   * - 只含小写字母、数字、下划线
   * - 长度 3~64
   *
   * 为什么要这么严：真实内核的 `/api/Debug/schemas` 返回里混着
   * - `.ocr_image`、`.handle_quick_operation` —— 以**点**开头的内部名
   * - `ArkSharePeer`、`ArkShareGroup` —— **大写**开头的 v12 内部名
   * 这些不是对外的 OneBot 动作名，收进来会让覆盖报告出现假缺口。
   */
  const isName = (v: unknown): v is string =>
    typeof v === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(v) && !CONTAINER_KEYS.has(v);

  const walk = (node: unknown, depth: number): void => {
    if (depth > 4 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (isName(item)) {
          found.add(item);
          continue;
        }
        walk(item, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      // 形态 A：{ actions: [...] } / { schemas: [...] } / { data: [...] }
      for (const key of ['actions', 'schemas', 'list', 'data']) {
        if (key in obj) walk(obj[key], depth + 1);
      }
      // 形态 B：{ get_login_info: {...}, ... } —— 键就是动作名
      for (const [k, v] of Object.entries(obj)) {
        if (isName(k) && (v === null || typeof v === 'object')) {
          found.add(k);
        }
      }
      // 形态 C：[{ name | action | ..., ... }]
      // **只在对象自己带 name/action 键时提取，且不再深入** ——
      // 深入会把 JSON Schema 的字段名（type / properties / items …）当成动作名。
      if (!('name' in obj) && !('action' in obj) && !('action_name' in obj)) return;
      for (const key of ['name', 'action', 'action_name']) {
        if (isName(obj[key])) found.add(obj[key] as string);
      }
    }
  };
  walk(payload, 0);
  return [...found].sort();
}

/**
 * 探测内核支持的动作列表。
 *
 * 走 WebUI 端口（不是 OneBot 接入点端口）—— 动作 schema 是 WebUI 的能力。
 */
export async function probeKernelActions(
  botId: string
): Promise<{ actions: string[] | null; error?: string }> {
  const bot = getBot(botId);
  if (!bot) return { actions: null, error: 'Bot 不存在' };
  const port = bot.port;
  if (!port) return { actions: null, error: '未解析到 WebUI 端口（实例可能还没启动）' };

  // 凭据：优先复用内存里已有的（用户开过 WebUI 时会有），否则登一次
  let credential = runtime.credentials.get(botId);
  if (!credential) {
    const token = readTokenFromRuntime(bot.runtimeRoot);
    if (!token) return { actions: null, error: '读不到运行时 token，无法取得 WebUI 凭据' };
    try {
      const res = await loginCredential(token, port);
      credential = res?.data?.Credential;
      if (!credential) return { actions: null, error: `WebUI 登录未返回凭据（code=${res?.code ?? 'unknown'}）` };
    } catch (err) {
      return { actions: null, error: `WebUI 登录失败：${(err as Error).message}` };
    }
  }

  try {
    const r = await postApi<unknown>('/api/Debug/schemas', {}, port, credential, 3000);
    const body = (r.data as { data?: unknown })?.data ?? r.data;
    const names = extractActionNames(body);
    if (names.length === 0) {
      return { actions: null, error: '内核返回了无法识别的结构（可能是端点不存在或格式变了）' };
    }
    return { actions: names };
  } catch (err) {
    return { actions: null, error: `探测动作列表失败：${(err as Error).message}` };
  }
}

/** 计算覆盖度报告。 */
export async function coverageReport(botId: string): Promise<CoverageReport> {
  const probe = await probeKernelActions(botId);
  /**
   * 缺口 = 内核有、基线没有。
   *
   * 注意：`onebot_call` 能调**任意**动作，所以这个数组衡量的是
   * 「**清单**有没有跟上内核」，不是「调不调得到」。
   */
  const gap = probe.actions ? probe.actions.filter((a) => !SNOWCAT_ACTIONS.includes(a)) : [];
  return {
    debugConsoleActions: ONEBOT_ACTIONS.map((a) => a.action),
    supported: [...SNOWCAT_ACTIONS],
    v11Count: SNOWCAT_ACTION_COUNTS.v11,
    snowcatCount: SNOWCAT_ACTION_COUNTS.snowcat,
    kernelActions: probe.actions,
    probeError: probe.error,
    gap,
    knownGaps: KNOWN_GAPS,
    botId
  };
}

/**
 * 探测内核的动作 schema 表。
 *
 * 与 `probeKernelActions` 同一套连接逻辑，但把完整 payload 留下来 ——
 * `onebot_action_schema` 要用它给单个动作的参数说明。
 */
export async function probeActionSchemas(
  botId: string
): Promise<{ actions: Record<string, unknown>; error?: string }> {
  const bot = getBot(botId);
  if (!bot) return { actions: {}, error: 'Bot 不存在' };
  const port = bot.port;
  if (!port) return { actions: {}, error: '未解析到 WebUI 端口（实例可能还没启动）' };

  let credential = runtime.credentials.get(botId);
  if (!credential) {
    const token = readTokenFromRuntime(bot.runtimeRoot);
    if (!token) return { actions: {}, error: '读不到运行时 token，无法取得 WebUI 凭据' };
    try {
      const res = await loginCredential(token, port);
      credential = res?.data?.Credential;
      if (!credential) {
        return { actions: {}, error: `WebUI 登录未返回凭据（code=${res?.code ?? 'unknown'}）` };
      }
    } catch (err) {
      return { actions: {}, error: `WebUI 登录失败：${(err as Error).message}` };
    }
  }

  try {
    const r = await postApi<unknown>('/api/Debug/schemas', {}, port, credential, 5000);
    const body = (r.data as { data?: unknown })?.data ?? r.data;
    if (!body || typeof body !== 'object') {
      return { actions: {}, error: '内核返回了无法识别的结构（可能是端点不存在或格式变了）' };
    }
    return { actions: body as Record<string, unknown> };
  } catch (err) {
    return { actions: {}, error: `探测动作 schema 失败：${(err as Error).message}` };
  }
}

/** 调一个 OneBot 动作（复用调试台的通道，不重写）。 */
export async function callAction(
  botId: string,
  action: string,
  params: Record<string, unknown>
): Promise<{ ok: boolean; status: number | null; body: string; reason?: string; elapsedMs: number }> {
  return onebotCall(botId, action, params);
}
