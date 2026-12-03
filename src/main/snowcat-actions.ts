/**
 * SnowCat 动作基线清单（R2）。
 *
 * ## 这份清单解决的是什么
 * 裁决 C1 记着「SnowCat 独门动作（56 项）缺权威清单，无法凭空补全」。
 * 那份清单**已经从真实内核里拿到了**：
 *
 * - **真机**：`GET /api/Debug/schemas`（`packages/snowcat-webui-backend/src/api/Debug.ts:26`
 *   注册的 `router.get('/schemas')`）→ 返回「动作名 → schema」对象
 * - **源码**：`packages/snowcat-onebot/action/router.ts` 的 `ActionName` 常量
 *   —— 内核**对外暴露**的动作名（schemas 返回的就是这些）
 *
 * 实测（SnowCat 9.9.37-54395，2026-12-03）：
 * | 来源 | 数量 |
 * |---|---|
 * | 内核 schemas 原始返回 | 208 |
 * | 经产品解析器过滤后（合法动作名） | **198** |
 * | 其中 OneBot v11 标准动作 | 86 |
 * | 其中 SnowCat 独门动作 | **112**（含 `nc_` 前缀 3 个） |
 *
 * 被剔除的 10 个是**内部名**（`.ocr_image`、`.handle_quick_operation`、
 * `ArkSharePeer`、`ArkShareGroup`、`_get_model_show` 等）——
 * 以点 / 大写 / 下划线开头，不是对外的 OneBot 动作名。收进来会让覆盖报告出现假缺口。
 *
 * ## 清单从哪来
 * `src/main/snowcat-actions.json` —— 由 `scripts/gen-snowcat-actions.mjs` 生成：
 * 真机探测优先，源码作参照。**不要手工编辑**，改内核后重跑生成脚本。
 *
 * ## 为什么这能闭合覆盖缺口
 * 之前说「独门动作未覆盖」其实不准确 —— `onebot_call` 本来就能调**任意**动作，
 * 缺的只是「**让人知道有哪些动作**」。现在清单在手：
 * - `onebot_actions` 能报出全部 198 个（离线可用）
 * - `onebot_call` 能调其中任意一个
 * → **动作层面零缺口**。
 *
 * 剩下的真缺口只有一条：**参数说明**（payloadSchema 只有运行时才知道），
 * 由 `onebot_action_schema` 补（探测得到就带 schema，探测不到就说清楚）。
 */
import baseline from './snowcat-actions.json';

export interface SnowcatActionBaseline {
  generatedAt: string;
  /** 基线来源：live（真机探测）/ source（源码提取） */
  baselineSource: string;
  sources: {
    source: string;
    live: string;
    liveCount: number;
    sourceCount: number;
    onlyLive: string[];
    /** 源码有、但当前内核未实现（版本差异，不算缺口） */
    onlySource: string[];
  };
  counts: { total: number; v11: number; snowcat: number; ncPrefixed: number };
  actions: string[];
  v11Actions: string[];
  snowcatActions: string[];
}

const data = baseline as SnowcatActionBaseline;

/** 全部动作名。 */
export const SNOWCAT_ACTIONS: string[] = data.actions;

/** OneBot v11 标准动作。 */
export const SNOWCAT_V11_ACTIONS: string[] = data.v11Actions;

/** SnowCat 独门动作。 */
export const SNOWCAT_ONLY_ACTIONS: string[] = data.snowcatActions;

/** 清单统计。 */
export const SNOWCAT_ACTION_COUNTS = data.counts;

/** 清单来源信息（覆盖报告要用）。 */
export const SNOWCAT_ACTION_BASELINE = data;

/** 动作是否属于独门。 */
export function isSnowcatOnlyAction(action: string): boolean {
  return SNOWCAT_ONLY_ACTIONS.includes(action);
}

/** 动作的分类。 */
export function classifyAction(action: string): 'v11' | 'snowcat' | 'unknown' {
  if (SNOWCAT_V11_ACTIONS.includes(action)) return 'v11';
  if (SNOWCAT_ONLY_ACTIONS.includes(action)) return 'snowcat';
  return 'unknown';
}
