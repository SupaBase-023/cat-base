/**
 * QQ 版本兼容矩阵（纯逻辑，零 electron 依赖，可被审计脚本直接 require）。
 *
 * 背景
 * ----
 * 这一类协议端（NapCat / SnowCat / SnowLuma）都靠注入 QQ 客户端工作：
 * QQ 一升级，注入点或协议包偏移就失配，表现是「WebUI 还在线，但一条消息都收不到」。
 * 上游停更 = 没人再跟版本。所以「当前 QQ 版本还能不能用这个运行端」必须由底座回答，
 * 而不是让用户自己撞一次。
 *
 * 数据来源（截至 2026-11-28，版本号会随上游更新而变化，改这里即可）
 * ------------------------------------------------------------------
 * - SnowCat v6.0.0（社区接力，MIT）：明确适配 QQ 9.9.37-54395。
 *   底座是 NapCat 4.18.28，能力来自 SnowLuma，协议层默认 OneBot v12（带 v11 兼容层）。
 * - NapCat：2026-11-12 最后一次提交标题只有 "Ending"，仓库已清空，不再发版、不再适配新 QQ。
 * - SnowLuma：2026-11-09 收到腾讯律师函，仓库转私有，停止公开分发。
 *
 * 因此矩阵里 NapCat / SnowLuma 的「支持版本」是**历史值**，不能当作可安装来源用；
 * 它们只对「已经在跑的存量部署」有意义。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BackendId, CompatLevel, CompatMatrixRow, CompatVerdict, QQVersionInfo } from '../shared/types';

export type { BackendId, CompatLevel, CompatMatrixRow, CompatVerdict, QQVersionInfo };

export interface BackendCompatSpec {
  /** 已知可用的 QQ 版本；空数组表示「没有可靠数据」而不是「任何版本都行」 */
  versions: string[];
  /** 上游是否还在公开发布 */
  upstreamActive: boolean;
  /** 说明（会被拼进 detail） */
  note: string;
}

export const BACKEND_COMPAT: Record<BackendId, BackendCompatSpec> = {
  snowcat: {
    versions: ['9.9.37-54395'],
    upstreamActive: true,
    note: 'SnowCat 由社区接力维护（MIT），当前锁定 QQ 9.9.37-54395；换 QQ 版本需要上游更新 offset 表。'
  },
  napcat: {
    versions: [],
    upstreamActive: false,
    note: 'NapCat 已于 2026-11 停止发布（最后一次提交只有 "Ending"），不再适配新 QQ 版本。'
  },
  snowluma: {
    versions: [],
    upstreamActive: false,
    note: 'SnowLuma 已于 2026-11 转私有，停止公开分发；仅存量部署仍在用。'
  }
};

/** 把 QQ 版本拆成可比较的两段：9.9.37-54395 → [9,9,37] + build 54395。 */
export function parseQQVersion(version: string): { parts: number[]; build: number } {
  const text = String(version ?? '').trim();
  const m = text.match(/^(\d+(?:\.\d+)*)(?:-(\d+))?/);
  if (!m) return { parts: [], build: 0 };
  const parts = m[1].split('.').map((n) => Number(n) || 0);
  return { parts, build: Number(m[2] ?? 0) || 0 };
}

/** 比较两个 QQ 版本：a<b → -1，a===b → 0，a>b → 1。无法解析时返回 0 并标记。 */
export function compareQQVersion(a: string, b: string): number {
  const pa = parseQQVersion(a).parts;
  const pb = parseQQVersion(b).parts;
  if (pa.length === 0 || pb.length === 0) return 0;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  const ba = parseQQVersion(a).build;
  const bb = parseQQVersion(b).build;
  if (ba !== bb) return ba < bb ? -1 : 1;
  return 0;
}

function readJson(file: string): unknown {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * 探测运行时目录里的 QQ 版本。
 *
 * 三条来源，按可靠性排序：
 * 1. `<root>/versions/config.json` 的 curVersion（QQ 自己的版本清单，最权威）
 * 2. `<root>/versions/<ver>/resources/app/package.json` 的 version
 * 3. `<root>/versions/` 下最新的版本目录名（形如 9.9.37-54395）
 */
export function detectQQVersion(runtimeRoot: string): QQVersionInfo | null {
  if (!runtimeRoot) return null;
  const root = runtimeRoot;

  const cfg = readJson(path.join(root, 'versions', 'config.json')) as Record<string, unknown> | null;
  const cur = typeof cfg?.curVersion === 'string' ? cfg.curVersion.trim() : '';
  if (cur) {
    const { build } = parseQQVersion(cur);
    return { version: cur, source: 'versions/config.json', buildId: build ? String(build) : undefined };
  }
  const base = typeof cfg?.baseVersion === 'string' ? cfg.baseVersion.trim() : '';
  if (base) {
    const { build } = parseQQVersion(base);
    return { version: base, source: 'versions/config.json · baseVersion', buildId: build ? String(build) : undefined };
  }

  const versionsDir = path.join(root, 'versions');
  let entries: string[] = [];
  try {
    entries = fs.existsSync(versionsDir)
      ? fs.readdirSync(versionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^\d+\.\d+\.\d+/.test(e.name))
        .map((e) => e.name)
      : [];
  } catch {
    entries = [];
  }
  for (const name of entries.sort().reverse()) {
    const pkg = readJson(path.join(versionsDir, name, 'resources', 'app', 'package.json')) as Record<string, unknown> | null;
    const v = typeof pkg?.version === 'string' ? pkg.version.trim() : '';
    if (v) {
      const { build } = parseQQVersion(v);
      return { version: v, source: `versions/${name}/resources/app/package.json`, buildId: build ? String(build) : undefined };
    }
    const { build } = parseQQVersion(name);
    return { version: name, source: 'versions/ 目录名', buildId: build ? String(build) : undefined };
  }

  return null;
}

/** 运行端判定：给定 QQ 版本与运行端，给出可执行结论。 */
export function evaluateCompat(backend: BackendId, qq: QQVersionInfo | null): CompatVerdict {
  const spec = BACKEND_COMPAT[backend];
  const base = { backend, upstreamActive: spec.upstreamActive, actions: [] as string[] };

  if (!qq || !qq.version) {
    return {
      ...base,
      level: 'noQQ',
      title: '运行时目录里没有找到 QQ 版本',
      detail: '这个运行端需要一份解包好的 QQ（portable 目录）。当前目录下没有读到 versions/config.json，也没有 versions/<版本> 目录。',
      actions: [
        '去「组件」页用官方 QQ 安装包生成一份便携 QQ 目录，再把它设为运行位置',
        '或者直接指向一个已经解包好的 SnowCat.Shell 目录'
      ]
    };
  }

  if (spec.versions.length === 0) {
    return {
      ...base,
      level: 'stopped',
      title: `${backendName(backend)} 上游已停止维护，QQ ${qq.version} 属于未知兼容区`,
      detail: `${spec.note}当前 QQ 版本是 ${qq.version}，没有权威的兼容结论；能跑通说明你的版本恰好在适配范围内。`,
      actions: [
        '如果要长期使用，建议迁移到 SnowCat（社区仍在维护）',
        '升级 QQ 前先在当前版本上验证一遍，或保留一份可回退的 QQ 目录'
      ]
    };
  }

  const supported = spec.versions;
  if (supported.includes(qq.version)) {
    return {
      ...base,
      level: 'ok',
      title: `QQ ${qq.version} 与 ${backendName(backend)} 匹配`,
      detail: `${spec.note}版本读自 ${qq.source}。`,
      actions: []
    };
  }

  const cmp = compareQQVersion(qq.version, supported[supported.length - 1]);
  if (cmp < 0) {
    return {
      ...base,
      level: 'tooOld',
      title: `QQ ${qq.version} 比 ${backendName(backend)} 支持的版本旧`,
      detail: `${backendName(backend)} 当前支持 ${supported.join('、')}，你的 QQ 是 ${qq.version}（读自 ${qq.source}）。旧版本通常仍可用，但可能缺新特性。`,
      actions: ['可以先用着；若出现收不到消息，再把 QQ 升到受支持的版本']
    };
  }
  return {
    ...base,
    level: 'tooNew',
    title: `QQ ${qq.version} 太新，${backendName(backend)} 还没适配`,
    detail: `${backendName(backend)} 当前支持 ${supported.join('、')}，你的 QQ 是 ${qq.version}（读自 ${qq.source}）。QQ 升级后注入点与协议包偏移会失配，典型症状是「WebUI 在线但收不到任何消息」。`,
    actions: [
      `把 QQ 换回 ${supported[supported.length - 1]}（便携目录可以单独放一份，不影响日常 QQ）`,
      `或等 ${backendName(backend)} 上游更新 offset 表后再升级 QQ`
    ]
  };
}

export function backendName(backend: BackendId): string {
  if (backend === 'snowcat') return 'SnowCat';
  if (backend === 'snowluma') return 'SnowLuma';
  return 'NapCat';
}

/** 兼容矩阵总览（界面表格用）：每个运行端一行。 */
export function compatMatrix(qq: QQVersionInfo | null): CompatMatrixRow[] {
  return (Object.keys(BACKEND_COMPAT) as BackendId[]).map((id) => ({
    backend: id,
    name: backendName(id),
    verdict: evaluateCompat(id, qq)
  }));
}
