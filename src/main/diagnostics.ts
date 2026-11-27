/**
 * 体检与兼容矩阵的编排层：把「某个 Bot」或「某个运行时目录」翻译成体检结果。
 *
 * 分层
 * ----
 * - `compat-matrix.ts` / `runtime-health.ts`：纯逻辑，只读文件系统，可被审计脚本直接 require；
 * - 本文件：唯一依赖底座状态的地方（Bot 档案、运行时目录解析）。
 */
import type { CompatOverview, RuntimeHealth } from '../shared/types';
import { getBot, listBots } from './bots';
import { compatMatrix, detectQQVersion, evaluateCompat } from './compat-matrix';
import { inspectRuntimeAsync } from './runtime-health';
import { resolveRuntimeRoot } from './component-manager';
import type { BackendId } from '../shared/types';

function backendOf(botId: string): BackendId | null {
  const bot = getBot(botId);
  const raw = String((bot as { backend?: unknown } | undefined)?.backend ?? '').toLowerCase();
  if (raw === 'napcat' || raw === 'snowcat' || raw === 'snowluma') return raw;
  return null;
}

/** 对某只 Bot 的运行时做一次完整体检（含真实端口探测）。 */
export async function runtimeHealthForBot(botId: string): Promise<RuntimeHealth> {
  const bot = getBot(botId);
  if (!bot) {
    return {
      backend: 'napcat',
      runtimeRoot: '',
      qq: null,
      compat: evaluateCompat('napcat', null),
      checks: [{
        id: 'bot', label: 'Bot 档案', status: 'err',
        detail: `找不到 Bot：${botId}（可能已被删除，请刷新列表）`
      }],
      overall: 'err',
      summary: '找不到该 Bot 的档案'
    };
  }
  const backend = backendOf(botId) ?? 'napcat';
  return inspectRuntimeAsync(bot.runtimeRoot ?? '', backend);
}

/** 对指定运行时目录 + 运行端做体检（不依赖 Bot 档案，组件页用）。 */
export async function runtimeHealthAt(runtimeRoot: string, backend: BackendId): Promise<RuntimeHealth> {
  return inspectRuntimeAsync(runtimeRoot ?? '', backend);
}

/** 兼容矩阵总览：没有指定目录时用当前实例 / 第一个 Bot 的运行时。 */
export function compatOverviewFor(runtimeRoot?: string): CompatOverview {
  const root = resolveRuntimeRoot(runtimeRoot) || '';
  const qq = detectQQVersion(root);
  return {
    qq,
    runtimeRoot: root,
    rows: compatMatrix(qq)
  };
}

/** 所有有运行时目录的 Bot 的体检（界面可以一次看全部）。 */
export async function runtimeHealthAll(): Promise<Array<{ botId: string; name: string; health: RuntimeHealth }>> {
  const out: Array<{ botId: string; name: string; health: RuntimeHealth }> = [];
  for (const bot of listBots()) {
    out.push({ botId: bot.id, name: bot.name, health: await runtimeHealthForBot(bot.id) });
  }
  return out;
}
