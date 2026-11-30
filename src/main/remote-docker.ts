/**
 * P2-9 远端 Docker 部署。
 *
 * 与原生部署（remote-deploy.ts 的 `node napcat.mjs` + start.sh）的区别：
 *   - 运行时跑在容器里（隔离、可重启、不会污染宿主机环境）
 *   - 用 docker compose 描述，靠 `docker compose up -d` 拉起
 *   - 状态/日志/启停都走 docker 命令
 *
 * ## 为什么用 compose 而不是裸 docker run
 * 裸 `docker run` 的参数在容器重启后不会保留，而且端口映射每次都要重敲。
 * compose 文件留在远端目录里，日后 `docker compose up -d` 就能复现，
 * 也方便用户自己进服务器查看与修改。
 *
 * ## 镜像选择
 * 默认 `napcat/napcat:latest`（官方镜像），但**运行时本体来自本地包**：
 * compose 把解包后的 `./app` 挂到容器 `/app`，命令是 `node /app/napcat.mjs`。
 * 这样即使官方镜像与本地包版本不同，实际跑的还是本地包 —— 行为可预期。
 */
import fs from 'node:fs';
import type {
  RemoteDeployInput, RemoteDeployResult, RemoteProfile, RemoteProgress
} from '../shared/types';
import { closeRemote, connectRemote, execRemote, shellQuote, sftpUpload } from './remote-exec';
import { logError, logInfo } from './log-tail';
import type { Client } from 'ssh2';

export type Progress = (phase: RemoteProgress['phase'], percent: number, message: string) => void;

export interface DeployContext {
  cancelled: Set<string>;
}

/** 默认镜像（用户可在部署弹窗里改）。 */
export const DEFAULT_DOCKER_IMAGE = 'napcat/napcat:latest';

/**
 * 生成 docker-compose.yml（纯函数，可被审计脚本直接 require）。
 *
 * @param opts.appDir       容器内运行时目录（挂载源是 compose 所在目录下的 ./app）
 * @param opts.webuiPort    WebUI 端口（宿主 → 容器 6099）
 * @param opts.onebotPort   OneBot action 端口（宿主 → 容器 3000）
 * @param opts.env          额外环境变量（如 NAPCAT_LOG_LEVEL）
 */
export function buildDockerCompose(opts: {
  image?: string;
  containerName?: string;
  appDir?: string;
  webuiPort?: number;
  onebotPort?: number;
  env?: Record<string, string>;
}): string {
  const image = opts.image?.trim() || DEFAULT_DOCKER_IMAGE;
  const name = opts.containerName?.trim() || 'napcat-base';
  const appDir = opts.appDir?.trim() || '/app';
  const webui = opts.webuiPort !== undefined && Number.isInteger(opts.webuiPort) && opts.webuiPort > 0
    ? opts.webuiPort : 6099;
  const onebot = opts.onebotPort !== undefined && Number.isInteger(opts.onebotPort) && opts.onebotPort > 0
    ? opts.onebotPort : 3000;
  const env = opts.env ?? {};
  const envLines = Object.entries(env)
    .filter(([, v]) => String(v).trim() !== '')
    .map(([k, v]) => `      ${k}: "${String(v).replace(/"/g, '\\"')}"`);

  return [
    'services:',
    '  napcat:',
    `    image: ${image}`,
    `    container_name: ${name}`,
    '    restart: unless-stopped',
    '    working_dir: ' + appDir,
    '    volumes:',
    '      - ./app:' + appDir,
    '    ports:',
    `      - "${webui}:6099"`,
    `      - "${onebot}:3000"`,
    ...(envLines.length ? ['    environment:', ...envLines] : []),
    '    command: ["node", "' + appDir + '/napcat.mjs"]',
    ''
  ].join('\n');
}

/** 解析 compose 文件里声明的端口（纯函数，用于体检与状态查询）。 */
export function parseComposePorts(yaml: string): number[] {
  const out: number[] = [];
  const re = /^\s*-\s*"(\d+):(\d+)"\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(yaml)) !== null) {
    const host = Number(m[1]);
    if (Number.isFinite(host) && host > 0) out.push(host);
  }
  return out;
}

/** 探测 Docker / Compose 是否可用（远端执行）。 */
export async function checkDocker(client: Client): Promise<{ ok: boolean; compose: boolean; detail: string }> {
  const r = await execRemote(client, [
    'echo "DOCKER_OK=$(command -v docker >/dev/null 2>&1 && echo yes || echo no)"',
    'echo "COMPOSE=$(docker compose version >/dev/null 2>&1 && echo yes || echo no)"',
    'echo "DAEMON=$(docker info >/dev/null 2>&1 && echo yes || echo no)"',
    'echo "DOCKER_USER=$(id -u 0 >/dev/null 2>&1 && echo root || echo normal)"'
  ].join('; '), 30_000);
  const get = (k: string): string => {
    const m = new RegExp(`^${k}=(.+)$`, 'm').exec(r.stdout);
    return m ? m[1].trim() : '';
  };
  const dockerOk = get('DOCKER_OK') === 'yes';
  const composeOk = get('COMPOSE') === 'yes';
  const daemonOk = get('DAEMON') === 'yes';
  const isRoot = get('DOCKER_USER') === 'root';
  let detail = 'Docker 可用';
  if (!dockerOk) detail = '远端没有安装 Docker';
  else if (!composeOk) detail = '远端有 Docker，但没有 compose（Docker Compose v2）';
  else if (!daemonOk) detail = 'Docker daemon 没在运行';
  else if (!isRoot) detail = 'Docker 可用（非 root 用户可能需要加入 docker 组）';
  return { ok: dockerOk && composeOk && daemonOk, compose: composeOk, detail };
}

/**
 * Docker 部署编排：连接 → 体检 → 上传 → 解压 → 写 compose → up -d → 验证。
 */
export async function deployDockerRemote(
  profile: RemoteProfile,
  input: RemoteDeployInput,
  onProgress: Progress,
  ctx: DeployContext
): Promise<RemoteDeployResult> {
  const opId = input.opId;
  const log: string[] = [];
  const note = (m: string): void => { log.push(m); };
  const checkCancel = (): void => { if (ctx.cancelled.has(opId)) throw new Error('已取消'); };

  if (!fs.existsSync(input.archivePath)) {
    return { ok: false, reason: `本地压缩包不存在：${input.archivePath}` };
  }
  const archiveSize = fs.statSync(input.archivePath).size;

  let client: Client | undefined;
  let remoteZip = '';
  try {
    onProgress('connect', 3, `连接 ${profile.username}@${profile.host}…`);
    const conn = await connectRemote(profile, input.secret);
    client = conn.client;
    checkCancel();

    onProgress('probe', 8, '检查远端 Docker 环境…');
    const docker = await checkDocker(client);
    if (!docker.ok) {
      return {
        ok: false,
        reason: `${docker.detail}。Docker 部署需要远端有 Docker + Compose v2 且 daemon 在运行；也可改用「原生部署」。`,
        log: log.join('\n')
      };
    }
    note(`Docker 环境可用：${docker.detail}`);
    checkCancel();

    const homeRes = await execRemote(client, 'echo "$HOME"', 15_000);
    const home = (homeRes.stdout || '').trim() || '/root';
    const dest = (input.remoteDir?.trim() || `${home}/napcat-base/${slug(profile.name)}`).replace(/\/+$/, '');
    const stage = `${dest}/.nb-stage`;
    const appDir = `${dest}/app`;
    const zipRemote = `/tmp/nb-docker-${Date.now().toString(36)}.zip`;
    remoteZip = zipRemote;

    onProgress('probe', 14, `准备目录 ${dest}`);
    const prep = await execRemote(
      client,
      `mkdir -p ${shellQuote(dest)} ${shellQuote(stage)} ${shellQuote(appDir)} && find ${shellQuote(stage)} -mindepth 1 -delete 2>/dev/null; echo PREP_OK`,
      30_000
    );
    if (!prep.stdout.includes('PREP_OK')) {
      return { ok: false, reason: `远端建目录失败：${(prep.stderr || prep.stdout).slice(0, 300)}`, log: log.join('\n') };
    }
    checkCancel();

    onProgress('upload', 20, `上传 ${(archiveSize / 1048576).toFixed(1)} MB…`);
    await sftpUpload(client, input.archivePath, zipRemote, (ratio, done, total) => {
      onProgress('upload', 20 + ratio * 45,
        `上传中 ${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
    });
    checkCancel();

    onProgress('extract', 68, '远端解压…');
    const extract = await execRemote(
      client,
      `cd ${shellQuote(stage)} && (unzip -oq ${shellQuote(zipRemote)} 2>/dev/null || python3 -m zipfile -e ${shellQuote(zipRemote)} . 2>/dev/null); echo "EXIT=$?"`,
      180_000
    );
    if (!extract.stdout.includes('EXIT=0')) {
      return { ok: false, reason: `解压失败：${(extract.stderr || extract.stdout).slice(0, 300)}`, log: log.join('\n') };
    }
    // 摊平：压缩包常带一层顶层目录
    const flatten = await execRemote(
      client,
      `cd ${shellQuote(stage)} && set -- * && if [ -d "$1" ] && [ "$#" = 1 ]; then cp -a "$1"/. ${shellQuote(appDir)}/; else cp -a . ${shellQuote(appDir)}/; fi; echo FLAT_OK`,
      120_000
    );
    if (!flatten.stdout.includes('FLAT_OK')) {
      return { ok: false, reason: `整理目录失败：${(flatten.stderr || flatten.stdout).slice(0, 300)}`, log: log.join('\n') };
    }
    note(`运行时已放到 ${appDir}`);
    checkCancel();

    // 写 compose
    onProgress('extract', 84, '生成 docker-compose.yml…');
    const compose = buildDockerCompose({
      image: input.dockerImage,
      containerName: `napcat-base-${slug(profile.name)}`,
      appDir: '/app',
      webuiPort: input.dockerWebuiPort,
      onebotPort: input.dockerOnebotPort
    });
    const b64 = Buffer.from(compose, 'utf8').toString('base64');
    const writeCompose = await execRemote(
      client,
      `printf %s ${shellQuote(b64)} | base64 -d > ${shellQuote(`${dest}/docker-compose.yml`)} && echo COMPOSE_OK`,
      30_000
    );
    if (!writeCompose.stdout.includes('COMPOSE_OK')) {
      return { ok: false, reason: `写 compose 文件失败：${(writeCompose.stderr || writeCompose.stdout).slice(0, 300)}`, log: log.join('\n') };
    }
    note(`compose：${dest}/docker-compose.yml`);
    note(`端口映射：WebUI ${input.dockerWebuiPort ?? 6099} → 容器 6099；OneBot ${input.dockerOnebotPort ?? 3000} → 容器 3000`);

    // up -d
    onProgress('start', 90, '拉起容器…');
    const up = await execRemote(
      client,
      `cd ${shellQuote(dest)} && docker compose up -d 2>&1 | tail -n 40; echo "EXIT=$?"`,
      600_000
    );
    const upOut = `${up.stdout}\n${up.stderr}`.replace(/\s+/g, ' ').slice(0, 500);
    const started = /EXIT=0/.test(up.stdout);
    if (!started) {
      return {
        ok: false,
        reason: `容器没能拉起：${upOut}`,
        remoteDir: dest,
        log: log.join('\n')
      };
    }
    note(`docker compose up -d 完成：${upOut}`);

    // 验证容器在跑
    const ps = await execRemote(
      client,
      `cd ${shellQuote(dest)} && docker compose ps --format "{{.Name}} {{.State}}" 2>/dev/null`,
      30_000
    );
    const running = / Up /i.test(ps.stdout) || /\bup\b/i.test(ps.stdout);
    note(`容器状态：${ps.stdout.replace(/\s+/g, ' ').slice(0, 200) || '未知'}`);

    await execRemote(client, `rm -f ${shellQuote(zipRemote)}; rm -rf ${shellQuote(stage)}; echo CLEAN_OK`, 30_000).catch(() => undefined);

    onProgress('done', 100, running ? 'Docker 部署完成，容器已运行' : 'Docker 部署完成（容器状态待确认）');
    logInfo(`远端 Docker 部署完成 ${profile.host}:${dest}`);
    return { ok: true, remoteDir: dest, log: log.join('\n') };
  } catch (err) {
    const msg = (err as Error).message;
    logError(`远端 Docker 部署失败 ${profile.host}：${msg}`);
    onProgress('error', 0, msg);
    if (remoteZip && client) {
      await execRemote(client, `rm -f ${shellQuote(remoteZip)}`, 10_000).catch(() => undefined);
    }
    return { ok: false, reason: msg, log: log.join('\n') };
  } finally {
    closeRemote(client);
  }
}

/** slug（与 remote-deploy.ts 保持一致的口径）。 */
function slug(text: string): string {
  const cleaned = text.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'runtime';
}
