/**
 * QQ 运行时探测与安装。
 * QQ NT 由腾讯安装器写入系统卸载表，这里只读注册表 + 校验 exe 是否存在，
 * 不猜路径优先级：注册表命中且文件存在才算「已安装」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export interface QQInstall {
  found: boolean;
  version: string;
  exePath: string;
  installDir: string;
  uninstaller: string;
  /** 探测来源，便于界面上解释「为什么说没装」 */
  source: 'runtime' | 'registry' | 'path' | 'none';
}

const UNINSTALL_ROOTS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
];

/** reg.exe 在中文系统上输出 GBK；逐字节解码，避免中文安装路径变成乱码。 */
function decodeAnsi(buf: Buffer): string {
  try {
    return new TextDecoder('gbk', { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

function reg(args: string[]): string {
  try {
    const r = spawnSync('reg.exe', args, { windowsHide: true, timeout: 15000 });
    if (!r.stdout) return '';
    return decodeAnsi(r.stdout as Buffer);
  } catch {
    return '';
  }
}

interface RegBlock {
  key: string;
  values: Record<string, string>;
}

/** 解析 `reg query` 输出：HKEY 行开始一个块，`名字  REG_SZ  值` 是值。 */
function parseRegQuery(text: string): RegBlock[] {
  const blocks: RegBlock[] = [];
  let cur: RegBlock | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;
    if (/^HKEY_/i.test(line)) {
      cur = { key: line.trim(), values: {} };
      blocks.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = line.match(/^\s{2,}(.+?)\s{4,}REG_\w+\s{4,}(.*)$/) ?? line.match(/^\s{2,}(\S+)\s{4,}REG_\w+\s{4,}(.*)$/);
    if (m) cur.values[m[1].trim()] = m[2].trim();
  }
  return blocks;
}

function pickQQKey(): RegBlock | null {
  for (const root of UNINSTALL_ROOTS) {
    const text = reg(['query', root, '/s', '/v', 'DisplayName']);
    if (!text) continue;
    const hits = parseRegQuery(text).filter((b) => {
      const name = b.values.DisplayName ?? '';
      return /^QQ(\s|$)/i.test(name) || /QQNT/i.test(name) || /腾讯QQ/.test(name);
    });
    if (hits.length === 0) continue;
    // 有多条时取版本号最高的（QQ 常残留旧版卸载项）
    const withVersion = hits
      .map((h) => ({ block: h, version: h.values.DisplayVersion ?? '' }))
      .sort((a, b) => compareVersion(b.version, a.version));
    return withVersion[0].block;
  }
  return null;
}

function compareVersion(a: string, b: string): number {
  const pa = a.split(/[.\-_]/).map((n) => Number(n) || 0);
  const pb = b.split(/[.\-_]/).map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function stripIconPath(value: string): string {
  let v = value.trim();
  if (v.startsWith('"')) {
    const end = v.indexOf('"', 1);
    v = end > 0 ? v.slice(1, end) : v.slice(1);
  } else {
    v = v.replace(/,\s*-?\d+\s*$/, '');
  }
  return v.trim();
}

const PROBE_DIRS = [
  path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Tencent', 'QQNT'),
  path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Tencent', 'QQNT'),
  path.join(process.env['LOCALAPPDATA'] ?? '', 'Programs', 'Tencent', 'QQNT'),
  path.join(process.env['LOCALAPPDATA'] ?? '', 'Tencent', 'QQNT')
].filter(Boolean);

function versionFromDir(dir: string): string {
  // QQ NT 把真实版本写在 versions/config.json，目录名常常只是 QQNT
  try {
    const p = path.join(dir, 'versions', 'config.json');
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, 'utf8')) as { curVersion?: string; baseVersion?: string };
      const v = String(j.curVersion || j.baseVersion || '');
      if (v) return v;
    }
  } catch {
    /* 继续用目录名兜底 */
  }
  const hit = path.basename(dir).match(/(\d+\.\d+\.\d+-\d+)/);
  return hit ? hit[1] : '';
}

/** 探测本机 QQ NT。优先运行时自带的 QQ，其次注册表，最后默认安装路径。 */
export function detectQQ(runtimeDir?: string): QQInstall {
  const empty: QQInstall = { found: false, version: '', exePath: '', installDir: '', uninstaller: '', source: 'none' };

  if (runtimeDir) {
    const local = path.join(runtimeDir, 'QQ.exe');
    if (fs.existsSync(local)) {
      const dir = path.dirname(local);
      return {
        found: true,
        version: versionFromDir(dir) || '未知版本',
        exePath: local,
        installDir: dir,
        uninstaller: '',
        source: 'runtime'
      };
    }
  }

  const block = pickQQKey();
  if (block) {
    const installDir = block.values.InstallLocation ?? '';
    const icon = block.values.DisplayIcon ? stripIconPath(block.values.DisplayIcon) : '';
    const candidates = [
      installDir ? path.join(installDir, 'QQ.exe') : '',
      icon && /\.exe$/i.test(icon) ? icon : ''
    ].filter(Boolean);
    const exe = candidates.find((p) => fs.existsSync(p));
    if (exe) {
      const dir = path.dirname(exe);
      return {
        found: true,
        version: block.values.DisplayVersion || versionFromDir(dir) || '未知版本',
        exePath: exe,
        installDir: dir,
        uninstaller: block.values.UninstallString ?? '',
        source: 'registry'
      };
    }
  }
  for (const dir of PROBE_DIRS) {
    const exe = path.join(dir, 'QQ.exe');
    if (fs.existsSync(exe)) {
      return {
        found: true,
        version: versionFromDir(dir) || '未知版本',
        exePath: exe,
        installDir: dir,
        uninstaller: block?.values.UninstallString ?? '',
        source: 'path'
      };
    }
  }
  return empty;
}

export interface QQInstallProgress {
  (message: string, percent: number): void;
}

/** 用本地安装包静默安装 QQ NT；已安装时直接返回。 */
export async function installQQ(installerPath: string, onProgress: QQInstallProgress): Promise<{ ok: boolean; reason?: string; qq?: QQInstall }> {
  if (!installerPath || !fs.existsSync(installerPath)) {
    return { ok: false, reason: '安装包不存在：' + (installerPath || '（未选择）') };
  }
  if (!/\.(exe|msi)$/i.test(installerPath)) {
    return { ok: false, reason: '请选择 QQ 的 .exe 或 .msi 安装包' };
  }
  const existing = detectQQ();
  if (existing.found) {
    onProgress(`已检测到 QQ ${existing.version}，无需重复安装`, 100);
    return { ok: true, qq: existing };
  }

  onProgress('正在启动安装程序（静默模式），可能需要 1–5 分钟…', 10);
  const isMsi = /\.msi$/i.test(installerPath);
  const args = isMsi ? ['/i', installerPath, '/qn', '/norestart'] : ['/S'];
  const cmd = isMsi ? 'msiexec.exe' : installerPath;

  const child = spawn(cmd, args, { windowsHide: true, detached: false, stdio: 'ignore' });
  const started = Date.now();
  const timeoutMs = 10 * 60 * 1000;

  return await new Promise<{ ok: boolean; reason?: string; qq?: QQInstall }>((resolve) => {
    let settled = false;
    const finish = (r: { ok: boolean; reason?: string; qq?: QQInstall }): void => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      resolve(r);
    };
    const poll = setInterval(() => {
      const qq = detectQQ();
      const elapsed = Date.now() - started;
      if (qq.found) {
        onProgress(`安装完成：QQ ${qq.version}`, 100);
        finish({ ok: true, qq });
        return;
      }
      if (elapsed > timeoutMs) {
        finish({ ok: false, reason: '安装超时（10 分钟）；请确认安装包是否需要交互或手动完成安装' });
        return;
      }
      onProgress(`等待安装完成…（${Math.round(elapsed / 1000)}s）`, Math.min(90, 10 + (elapsed / timeoutMs) * 80));
    }, 2000);

    child.on('error', (err) => finish({ ok: false, reason: `无法启动安装程序：${err.message}` }));
    child.on('exit', (code) => {
      const qq = detectQQ();
      if (qq.found) {
        onProgress(`安装完成：QQ ${qq.version}`, 100);
        finish({ ok: true, qq });
        return;
      }
      if (code !== 0) finish({ ok: false, reason: `安装程序退出码 ${code}，未检测到 QQ` });
    });
  });
}
