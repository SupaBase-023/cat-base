/**
 * 运行端注册表：可扩展的协议端/运行端描述。新增运行端只需在 LIST 里加一条。
 * 每个运行端声明：入口文件、启动参数、版本探测位置、WebUI 端口来源。
 *
 * 术语澄清：NapCat / SnowCat / SnowLuma 是「协议端/运行端」；
 * NeoBot / Karin / NoneBot2 才是「应用端框架」，二者不能混称。
 * 内部标识（FrameworkDescriptor / describeFrameworks / resolveEntry 等）本次保留原名，
 * 避免跨文件连带改动；改的是面向用户的描述口径，不是数据结构。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FrameworkInfo } from '../shared/types';

export interface FrameworkDescriptor {
  id: string;
  name: string;
  summary: string;
  /** 相对运行时根目录的入口候选，按优先级排列 */
  entries: string[];
  /** 启动参数模板，{uin} 会被替换 */
  args: string[];
  /** 版本来源文件（相对根目录） */
  versionFile?: string;
  /** 说明/文档链接（可空） */
  docs?: string;
}

const LIST: FrameworkDescriptor[] = [
  {
    id: 'napcat',
    name: 'NapCat',
    summary: '标准协议端：Hook QQ 运行，可用性取决于上游对当前 QQ 版本的适配',
    entries: ['napcat.mjs', 'napcat.js'],
    args: ['-q', '{uin}'],
    versionFile: 'package.json',
    docs: 'https://github.com/NapNeko/NapCatQQ'
  },
  {
    id: 'snowcat',
    name: 'SnowCat',
    summary: '推荐运行端：NapCat 内核 + SnowLuma 能力融合（winmm.dll 侧加载 + snowcat-boot.js 注入引导）',
    entries: ['snowcat-boot.js', 'snowcat.mjs'],
    args: ['{uin}'],
    versionFile: 'versions/config.json'
  },
  {
    id: 'snowluma',
    name: 'SnowLuma',
    summary: '高级 Hook 模式协议端（SnowLuma 能力来源）；当前运行时可能不包含独立入口',
    entries: ['snowluma.mjs', 'snowluma.js', 'loadSnowLuma.js'],
    args: ['{uin}'],
    versionFile: 'package.json'
  }
];

function readVersion(file: string): string {
  try {
    if (!fs.existsSync(file)) return '';
    const text = fs.readFileSync(file, 'utf8');
    const hit = text.match(/"(?:version)"\s*:\s*"([^"]+)"/) ?? text.match(/(\d+\.\d+\.\d+)/);
    return hit ? hit[1] : '';
  } catch {
    return '';
  }
}

/** 给定运行时目录，返回每个运行端的可用状态与入口。 */
export function describeFrameworks(runtimeRoot?: string): FrameworkInfo[] {
  return LIST.map((d) => {
    const root = runtimeRoot ?? '';
    const entry = root ? d.entries.map((e) => path.join(root, e)).find((p) => fs.existsSync(p)) : undefined;
    return {
      id: d.id,
      name: d.name,
      summary: d.summary,
      available: Boolean(entry),
      entry: entry ?? '',
      version: entry && d.versionFile ? readVersion(path.join(root, d.versionFile)) : '',
      docs: d.docs ?? ''
    };
  });
}

export function findFramework(id: string): FrameworkDescriptor | undefined {
  return LIST.find((d) => d.id === id);
}

/** 全部运行端描述（只读副本），供组件管理枚举。 */
export function listFrameworks(): FrameworkDescriptor[] {
  return LIST.slice();
}

/** 解析某运行端在某运行时下的启动入口；找不到返回 null。 */
export function resolveEntry(frameworkId: string, runtimeRoot: string): { cmd: string; args: string[] } | null {
  const d = findFramework(frameworkId);
  if (!d) return null;
  const entry = d.entries.map((e) => path.join(runtimeRoot, e)).find((p) => fs.existsSync(p));
  if (!entry) return null;
  return { cmd: entry, args: d.args };
}
