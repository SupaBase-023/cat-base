import fs from 'node:fs';
import path from 'node:path';
import type { ComponentInfo, Instance } from '../shared/types';
import { getActiveInstance, getInstancePaths } from './config';

/**
 * 组件检测：只读探测当前实例的运行时文件，不携带固定版本基线。
 * 支持三种运行端：NapCat（标准协议端）/ SnowCat（融合运行端）/ SnowLuma（高级 Hook 协议端）。
 */
function readVersionFile(file: string): string {
  try {
    if (!fs.existsSync(file)) return '';
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string };
    return String(json.version ?? '');
  } catch {
    return '';
  }
}

function findVersionInFile(file: string): string {
  try {
    if (!fs.existsSync(file)) return '';
    const text = fs.readFileSync(file, 'utf8').slice(0, 200000);
    const hit = text.match(/(?:version|VERSION)\s*[:=]\s*['"](\d+\.\d+\.\d+[^'"]*)['"]/)
      ?? text.match(/(\d+\.\d+\.\d+)/);
    return hit ? hit[1] : '';
  } catch {
    return '';
  }
}

export function components(instance?: Instance): ComponentInfo[] {
  const inst = instance ?? getActiveInstance();
  const dir = inst?.shellDir;
  if (!dir) {
    return [
      { name: 'NapCat 内核', installed: false, version: '未检测到', required: '由实例自行决定', path: '—' },
      { name: 'SnowCat 运行端', installed: false, version: '未检测到', required: '融合运行端，推荐', path: '—' },
      { name: 'SnowLuma 协议端', installed: false, version: '未检测到', required: '高级 Hook 协议端，可选', path: '—' },
      { name: 'QQ 运行时', installed: false, version: '未检测到', required: '由实例自行决定', path: '—' },
      { name: 'WebUI 静态资源', installed: false, version: '未检测到', required: '由内核提供', path: '—' }
    ];
  }
  const paths = getInstancePaths(inst);
  const qq = path.join(dir, 'QQ.exe');
  const mjs = path.join(dir, 'napcat.mjs');

  let napcatVersion = readVersionFile(path.join(dir, 'node_modules', 'napcat', 'package.json'));
  if (!napcatVersion) napcatVersion = findVersionInFile(mjs);

  const snowcatBoot = path.join(dir, 'snowcat-boot.js');
  const snowcatDll = path.join(dir, 'winmm.dll');
  const snowcatInstalled = fs.existsSync(snowcatBoot) && fs.existsSync(snowcatDll);
  const snowcatVersion = findVersionInFile(snowcatBoot) || readVersionFile(path.join(dir, 'versions', 'config.json'));

  const snowlumaCandidates = [
    path.join(dir, 'snowluma.mjs'),
    path.join(dir, 'snowluma.js'),
    path.join(dir, 'node_modules', 'snowluma', 'package.json'),
    path.join(dir, 'config', 'snowluma.json'),
    path.join(dir, 'config', 'snowluma', 'config.json')
  ];
  const snowlumaPath = snowlumaCandidates.find((p) => fs.existsSync(p));
  const snowlumaVersion = snowlumaPath ? (readVersionFile(snowlumaPath) || findVersionInFile(snowlumaPath)) : '';

  const qqVersion = path.basename(dir).match(/(\d+\.\d+\.\d+-\d+)/)?.[1] ?? '';

  return [
    {
      name: 'NapCat 内核',
      installed: fs.existsSync(mjs),
      version: napcatVersion || '未检测到',
      required: 'OneBot 11 协议端，Hook QQ 运行',
      path: mjs
    },
    {
      name: 'SnowCat 运行端',
      installed: snowcatInstalled,
      version: snowcatVersion || '未检测到',
      required: '融合运行端，推荐',
      path: snowcatBoot
    },
    {
      name: 'SnowLuma 协议端',
      installed: Boolean(snowlumaPath),
      version: snowlumaVersion || '未检测到',
      required: 'SnowLuma 高级 Hook 协议端，可选',
      path: snowlumaPath ?? path.join(dir, 'snowluma.mjs')
    },
    {
      name: 'QQ 运行时',
      installed: fs.existsSync(qq),
      version: qqVersion || '未检测到',
      required: '由实例自行决定',
      path: qq
    },
    {
      name: 'WebUI 静态资源',
      installed: Boolean(paths && fs.existsSync(`${paths.staticDir}/index.html`)),
      version: '随内核提供',
      required: '由内核提供',
      path: paths?.staticDir ?? '—'
    }
  ];
}
