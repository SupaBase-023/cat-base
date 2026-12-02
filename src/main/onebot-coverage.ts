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

/** 只读动作的白名单前缀。 */
export const READONLY_ACTION_PREFIXES = ['get_', 'fetch_'];

/** 判断一个动作是否属于只读查询。 */
export function isReadonlyAction(action: string): boolean {
  const a = action.trim().toLowerCase();
  return READONLY_ACTION_PREFIXES.some((p) => a.startsWith(p));
}

/** 覆盖度报告。 */
export interface CoverageReport {
  /** 我们内置支持的通用 OneBot v11 动作 */
  supported: string[];
  /** 内核实际支持的动作；null = 探测不到 */
  kernelActions: string[] | null;
  /** 探测失败原因（探测不到时） */
  probeError?: string;
  /** 内核支持但我们未内置的动作 —— 这就是缺口 */
  gap: string[];
  /** 定性说明的已知缺口（即使探测成功也要保留） */
  knownGaps: string[];
  /** 探测用的 Bot id */
  botId: string;
}

/** 定性说明的已知缺口。
 *
 * 写清楚**是什么、为什么、影响多大**，让 AI 知道自己能做什么、不能做什么。
 */
export const KNOWN_GAPS: string[] = [
  'SnowCat 独门动作（裁决 C1 记录为 56 项）未内置：它们的权威清单（动作名 / 参数 / 回包）仍然缺失，' +
    '无法凭空补全。若本次探测成功，缺口会列在 gap 字段里；探测不到则只能定性说明。',
  '调试台的内置动作表是「调试最常用」的子集，不是完整 OneBot v11 实现 —— ' +
    '内核支持的其余通用动作可以通过 onebot_call 直接调用（不需要先在清单里）。'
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
  const isName = (v: unknown): v is string =>
    typeof v === 'string' && /^[a-z][a-z0-9_]{2,63}$/i.test(v) && !CONTAINER_KEYS.has(v);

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
      if (!('name' in obj) && !('action' in obj)) {
        for (const v of Object.values(obj)) {
          if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, depth + 1);
        }
        return;
      }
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
  const supported = ONEBOT_ACTIONS.map((a) => a.action);
  const probe = await probeKernelActions(botId);
  const gap = probe.actions ? probe.actions.filter((a) => !supported.includes(a)) : [];
  return {
    supported,
    kernelActions: probe.actions,
    probeError: probe.error,
    gap,
    knownGaps: KNOWN_GAPS,
    botId
  };
}

/** 调一个 OneBot 动作（复用调试台的通道，不重写）。 */
export async function callAction(
  botId: string,
  action: string,
  params: Record<string, unknown>
): Promise<{ ok: boolean; status: number | null; body: string; reason?: string; elapsedMs: number }> {
  return onebotCall(botId, action, params);
}
