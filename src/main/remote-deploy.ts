/**
 * 远端部署：环境体检 + 把本地运行时包传到 Linux 主机并启动。
 *
 * 流程（每一步都能单独失败并给出可照做的原因）：
 *   连接 → 体检（OS/Node/Docker/unzip/磁盘） → 建目录 → 上传 zip
 *   → 解压 → 摊平套壳目录 → 写 start.sh → 可选启动
 *
 * 不做的事：不改远端系统配置、不装系统软件、不覆盖目标目录里的其它文件
 * （只往目标目录里拷贝，上传的是构建产物而不是整个磁盘）。
 */
import fs from 'node:fs';
import type {
  RemoteDeployInput, RemoteDeployResult, RemoteHostInfo, RemoteProfile, RemoteProgress, RemoteSecret
} from '../shared/types';
import { closeRemote, connectRemote, execRemote, shellQuote, sftpUpload } from './remote-exec';
import { logError, logInfo, logWarn } from './log-tail';
import type { Client } from 'ssh2';

export interface DeployOptions {
  archivePath: string;
  remoteDir?: string;
  start?: boolean;
  startCommand?: string;
}

type Progress = (phase: RemoteProgress['phase'], percent: number, message: string) => void;

/** 体检脚本：只读，不改任何东西。 */
export function buildProbeCommand(): string {
  return [
    'echo "OS=$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -s)"',
    'echo "KERNEL=$(uname -r)"',
    'echo "ARCH=$(uname -m)"',
    'echo "USER=$(whoami)"',
    'echo "HOME=$HOME"',
    'echo "NODE=$(command -v node >/dev/null 2>&1 && node -v || true)"',
    'echo "DOCKER=$(command -v docker >/dev/null 2>&1 && docker --version 2>/dev/null | sed -n "s/.*version \\([0-9][0-9.]*\\).*/\\1/p" || true)"',
    'echo "UNZIP=$(command -v unzip >/dev/null 2>&1 && echo yes || true)"',
    'echo "PY=$(command -v python3 >/dev/null 2>&1 && echo yes || true)"',
    'echo "BASH=$(command -v bash >/dev/null 2>&1 && echo yes || true)"',
    'echo "DISK_KB=$(df -Pk "$HOME" 2>/dev/null | awk \'NR==2{print $4}\')"'
  ].join('; ');
}

/** 解析 key=value 体检输出；没有的键就是空字符串。 */
export function parseProbe(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!/^[A-Z_]+$/.test(key)) continue;
    out[key] = line.slice(idx + 1).trim();
  }
  return out;
}

function toHostInfo(raw: Record<string, string>, fingerprint: string): RemoteHostInfo {
  const diskKb = Number(raw.DISK_KB ?? '');
  const unzip = raw.UNZIP === 'yes';
  const python = raw.PY === 'yes';
  const node = raw.NODE ?? '';
  const warnings: string[] = [];
  if (!unzip && !python) warnings.push('缺少 unzip / python3，无法解压');
  if (!node) warnings.push('没有 Node.js，装上了也启动不了');
  const ok = Boolean(raw.OS || raw.KERNEL);
  return {
    ok,
    message: ok
      ? `${raw.OS || raw.KERNEL} · ${raw.ARCH || ''} 体检完成${warnings.length ? `（${warnings.join('；')}）` : ''}`
      : '连接成功，但体检命令没有返回结果',
    os: raw.OS || '',
    kernel: raw.KERNEL || '',
    arch: raw.ARCH || '',
    node,
    docker: raw.DOCKER || '',
    unzip: unzip ? 'yes' : '',
    python: python ? 'yes' : '',
    user: raw.USER || '',
    home: raw.HOME || '',
    diskFreeGb: Number.isFinite(diskKb) && diskKb > 0 ? Math.round((diskKb / 1024 / 1024) * 10) / 10 : undefined,
    fingerprint
  };
}

export async function probeRemote(profile: RemoteProfile, secret?: RemoteSecret): Promise<RemoteHostInfo> {
  let client: Client | undefined;
  try {
    const conn = await connectRemote(profile, secret);
    client = conn.client;
    const res = await execRemote(client, buildProbeCommand(), 30_000);
    if (res.code !== 0 && !res.stdout.trim()) {
      return {
        ok: false,
        message: `体检命令执行失败（退出码 ${res.code}）：${(res.stderr || '').slice(0, 200)}`,
        fingerprint: conn.fingerprint
      };
    }
    const info = toHostInfo(parseProbe(res.stdout), conn.fingerprint);
    logInfo(`远端体检 ${profile.host}：${info.os || '未知系统'} · node ${info.node || '无'}`);
    return info;
  } catch (err) {
    const msg = (err as Error).message;
    logError(`远端体检失败 ${profile.host}：${msg}`);
    return { ok: false, message: msg };
  } finally {
    closeRemote(client);
  }
}

/* --------------------------------- 部署 --------------------------------- */

function slug(text: string): string {
  const cleaned = text.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'runtime';
}

export interface DeployContext {
  cancelled: Set<string>;
}

/** 生成远端 start.sh：自己拉起进程、写 pidfile、并把结果打印出来给调用方判断。 */
export function startScript(command: string): string {
  return [
    '#!/usr/bin/env bash',
    '# 由 SnowCatQQ Desktop 生成：进入运行目录、启动内核、记录 PID',
    'cd "$(dirname "$0")" || exit 1',
    'PIDFILE="napcat-base.pid"',
    'if [ -f "$PIDFILE" ]; then',
    '  OLD=$(cat "$PIDFILE" 2>/dev/null)',
    '  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then echo "ALREADY_RUNNING $OLD"; exit 0; fi',
    'fi',
    `nohup ${command} >> napcat-base.log 2>&1 &`,
    'NEW=$!',
    'echo "$NEW" > "$PIDFILE"',
    'sleep 1',
    'if kill -0 "$NEW" 2>/dev/null; then echo "STARTED $NEW"; else echo "START_FAILED"; fi',
    ''
  ].join('\n');
}

/** 解压一次，返回输出（不判断成功与否，交给调用方看文件）。 */
async function runExtract(
  client: Client, host: RemoteHostInfo, zipPath: string, stage: string
): Promise<string> {
  const cmd = host.unzip
    ? `unzip -oq ${shellQuote(zipPath)} -d ${shellQuote(stage)} 2>&1; echo "EXIT=$?"`
    : `python3 -m zipfile -e ${shellQuote(zipPath)} ${shellQuote(stage)} 2>&1; echo "EXIT=$?"`;
  const r = await execRemote(client, cmd, 180_000);
  return `${r.stdout}\n${r.stderr}`;
}

async function listRemoteFiles(client: Client, dir: string): Promise<string[]> {
  const r = await execRemote(client, `find ${shellQuote(dir)} -type f 2>/dev/null | head -n 5000`, 60_000);
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

/** 用 python3 把 zip 里的反斜杠路径重写成正斜杠（远程执行）。 */
function normalizeCommand(src: string, dst: string): string {
  return [
    `python3 - ${shellQuote(src)} ${shellQuote(dst)} <<'NBPY'`,
    'import sys, zipfile',
    'src, dst = sys.argv[1], sys.argv[2]',
    'with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:',
    '    for item in zin.infolist():',
    '        zout.writestr(item.filename.replace("\\\\", "/"), zin.read(item))',
    'NBPY',
    'echo FIXED=$?'
  ].join('\n');
}

export async function deployRemote(
  profile: RemoteProfile,
  input: RemoteDeployInput,
  onProgress: Progress,
  ctx: DeployContext
): Promise<RemoteDeployResult> {
  const opId = input.opId;
  const log: string[] = [];
  const note = (msg: string): void => { log.push(msg); };
  const checkCancel = (): void => {
    if (ctx.cancelled.has(opId)) throw new Error('已取消');
  };

  if (!fs.existsSync(input.archivePath)) {
    return { ok: false, reason: `本地压缩包不存在：${input.archivePath}` };
  }
  const archiveSize = fs.statSync(input.archivePath).size;
  if (archiveSize > 1024 * 1024 * 1024) {
    return { ok: false, reason: '压缩包超过 1 GB，远端部署请先精简运行时' };
  }

  let client: Client | undefined;
  let remoteZip = '';
  try {
    onProgress('connect', 3, `连接 ${profile.username}@${profile.host}…`);
    const conn = await connectRemote(profile, input.secret);
    client = conn.client;
    checkCancel();

    onProgress('probe', 8, '检查远端环境…');
    const probeRes = await execRemote(client, buildProbeCommand(), 30_000);
    const raw = parseProbe(probeRes.stdout);
    const host = toHostInfo(raw, conn.fingerprint);
    note(`系统：${host.os || '未知'} ${host.arch || ''}（内核 ${host.kernel || '?'}）`);
    note(`用户：${host.user || profile.username} · 家目录 ${host.home || '?'} · 可用磁盘 ${host.diskFreeGb ?? '?'} GB`);
    note(`Node：${host.node || '未安装'} · Docker：${host.docker || '未安装'}`);
    checkCancel();

    if (!host.unzip && !host.python) {
      return {
        ok: false,
        reason: '远端既没有 unzip 也没有 python3，无法解压。请先执行：sudo apt install -y unzip（或 yum install -y unzip）',
        log: log.join('\n'),
        host
      };
    }
    if (host.diskFreeGb !== undefined && host.diskFreeGb < 1) {
      return { ok: false, reason: `远端可用磁盘只剩 ${host.diskFreeGb} GB，不够放运行时`, log: log.join('\n'), host };
    }

    const home = raw.HOME || '/root';
    const dest = (input.remoteDir?.trim() || `${home}/napcat-base/${slug(profile.name)}`).replace(/\/+$/, '');
    const stage = `${dest}/.nb-stage`;
    const zipRemotePath = `/tmp/nb-deploy-${Date.now().toString(36)}.zip`;
    remoteZip = zipRemotePath;

    onProgress('probe', 14, `准备目录 ${dest}`);
    const prep = await execRemote(
      client,
      `mkdir -p ${shellQuote(dest)} ${shellQuote(stage)} && find ${shellQuote(stage)} -mindepth 1 -delete 2>/dev/null; echo PREP_OK`,
      30_000
    );
    if (!prep.stdout.includes('PREP_OK')) {
      return { ok: false, reason: `远端建目录失败：${(prep.stderr || prep.stdout).slice(0, 300)}`, log: log.join('\n'), host };
    }
    checkCancel();

    onProgress('upload', 20, `上传 ${(archiveSize / 1048576).toFixed(1)} MB…`);
    const startedUpload = Date.now();
    await sftpUpload(client, input.archivePath, zipRemotePath, (ratio, done, total) => {
      const mb = (done / 1048576).toFixed(1);
      const all = (total / 1048576).toFixed(1);
      onProgress('upload', 20 + ratio * 45, `上传中 ${mb} / ${all} MB`);
    });
    note(`上传完成：${(archiveSize / 1048576).toFixed(1)} MB，用时 ${((Date.now() - startedUpload) / 1000).toFixed(1)}s`);
    checkCancel();

    onProgress('extract', 68, '远端解压…');
    let extractOut = await runExtract(client, host, zipRemotePath, stage);
    let files = await listRemoteFiles(client, stage);

    // Windows 自带「压缩(zipped)文件夹」和 Compress-Archive 会把路径写成反斜杠，
    // Linux 的 unzip 会把它当成文件名字面量。远程有 python3 时重写一遍再解。
    if (files.some((f) => f.includes('\\'))) {
      if (!host.python) {
        return {
          ok: false,
          reason: '压缩包内的路径用了反斜杠（Windows 自带压缩常见），远端没有 python3 无法自动修复；请用 7-Zip 或本项目打包脚本重新压成 zip',
          log: log.join('\n'),
          host
        };
      }
      note('检测到反斜杠路径，正在远端重写压缩包…');
      const fixedZip = `${zipRemotePath}.fixed.zip`;
      const fix = await execRemote(client, normalizeCommand(zipRemotePath, fixedZip), 120_000);
      if (!fix.stdout.includes('FIXED=0')) {
        return { ok: false, reason: `修复压缩包失败：${(fix.stderr || fix.stdout).slice(0, 300)}`, log: log.join('\n'), host };
      }
      await execRemote(client, `rm -rf ${shellQuote(stage)} && mkdir -p ${shellQuote(stage)}`, 30_000);
      extractOut = await runExtract(client, host, fixedZip, stage);
      await execRemote(client, `rm -f ${shellQuote(fixedZip)}`, 10_000).catch(() => undefined);
      files = await listRemoteFiles(client, stage);
    }

    if (files.length === 0) {
      return {
        ok: false,
        reason: `解压后没有任何文件：${extractOut.replace(/\s+/g, ' ').slice(0, 300)}`,
        log: log.join('\n'),
        host
      };
    }
    note(`解压出 ${files.length} 个文件`);
    checkCancel();

    onProgress('extract', 80, '整理目录结构…');
    // 压缩包常带一层顶层目录，这里摊平后再拷进目标目录
    const moveCmd = [
      `cd ${shellQuote(stage)} || exit 1`,
      'set -- *',
      'if [ -d "$1" ] && [ "$#" = 1 ]; then SRC="$1"; else SRC=.; fi',
      `cp -a "$SRC"/. ${shellQuote(dest)}/`,
      'echo MOVE_OK'
    ].join(' && ');
    const moved = await execRemote(client, moveCmd, 120_000);
    if (!moved.stdout.includes('MOVE_OK')) {
      return { ok: false, reason: `拷贝到目标目录失败：${(moved.stderr || moved.stdout).slice(0, 300)}`, log: log.join('\n'), host };
    }

    onProgress('extract', 86, '写入启动脚本…');
    const script = startScript(input.startCommand?.trim() || 'node napcat.mjs');
    const b64 = Buffer.from(script, 'utf8').toString('base64');
    const writeScript = await execRemote(
      client,
      `printf %s ${shellQuote(b64)} | base64 -d > ${shellQuote(`${dest}/start.sh`)} && chmod +x ${shellQuote(`${dest}/start.sh`)} && echo SCRIPT_OK`,
      30_000
    );
    if (!writeScript.stdout.includes('SCRIPT_OK')) {
      return { ok: false, reason: `写启动脚本失败：${(writeScript.stderr || writeScript.stdout).slice(0, 300)}`, log: log.join('\n'), host };
    }
    note(`启动脚本：${dest}/start.sh → ${input.startCommand?.trim() || 'node napcat.mjs'}`);

    let started = false;
    if (input.start) {
      if (!host.node) {
        // 「已上传但没启动」不能算成功：用户勾的就是「上传后立即启动」，
        // 报 ok:true 只会让人以为 Bot 已经在服务器上跑了。
        note('远端没有 Node.js，未启动。');
        logWarn(`远端 ${profile.host} 没有 node，跳过启动`);
        return {
          ok: false,
          reason: `已上传到 ${dest}，但远端没有 Node.js，无法启动。装好 Node 后执行：bash ${dest}/start.sh`,
          remoteDir: dest,
          log: log.join('\n'),
          host
        };
      }
      onProgress('start', 93, '启动内核…');
      const run = await execRemote(client, `bash ${shellQuote(`${dest}/start.sh`)}; echo "EXIT=$?"`, 60_000);
      started = /STARTED \d+|ALREADY_RUNNING \d+/.test(run.stdout);
      const startOut = (run.stderr || run.stdout).replace(/\s+/g, ' ').slice(0, 240);
      note(started
        ? `已在后台启动（${run.stdout.match(/(?:STARTED|ALREADY_RUNNING) (\d+)/)?.[0] ?? 'PID 未取到'}），日志：${dest}/napcat-base.log`
        : `启动命令未确认：${startOut}`);
      if (!started) {
        await execRemote(client, `rm -f ${shellQuote(zipRemotePath)}; rm -rf ${shellQuote(stage)}; echo CLEAN_OK`, 30_000).catch(() => undefined);
        return {
          ok: false,
          reason: `已上传到 ${dest}，但启动没有成功：${startOut || 'start.sh 没有输出 STARTED'}。可手动执行 bash ${dest}/start.sh，或看 ${dest}/napcat-base.log`,
          remoteDir: dest,
          log: log.join('\n'),
          host
        };
      }
    }

    onProgress('start', 97, '清理临时文件…');
    await execRemote(client, `rm -f ${shellQuote(zipRemotePath)}; rm -rf ${shellQuote(stage)}; echo CLEAN_OK`, 30_000).catch(() => undefined);

    onProgress('done', 100, started ? '部署完成，已启动' : '部署完成');
    logInfo(`远端部署完成 ${profile.host}:${dest}`);
    return { ok: true, remoteDir: dest, log: log.join('\n'), host };
  } catch (err) {
    const msg = (err as Error).message;
    logError(`远端部署失败 ${profile.host}：${msg}`);
    onProgress('error', 0, msg);
    if (remoteZip && client) {
      await execRemote(client, `rm -f ${shellQuote(remoteZip)}`, 10_000).catch(() => undefined);
    }
    return { ok: false, reason: msg, log: log.join('\n') };
  } finally {
    closeRemote(client);
  }
}
