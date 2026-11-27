/**
 * 把 npm 包直接装进 node_modules（本机没有 npm / pnpm CLI，只有 node）。
 * 用途：给主进程引入纯 JS 依赖（如 ssh2）。用法：
 *
 *   node scripts/vendor-deps.mjs ssh2
 *
 * 行为：从 registry.npmjs.org 解析依赖闭包 → 下载 tarball → 校验 shasum →
 * 解压到 node_modules/<name>/（扁平布局，和 npm 一致）。不写 package-lock。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import https from 'node:https';

const REGISTRY = 'https://registry.npmjs.org';
const nodeModules = path.resolve('node_modules');

function get(url, binary = false, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('重定向过多'));
    https.get(url, { headers: { 'User-Agent': 'napcat-base-vendor', Accept: '*/*' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        get(res.headers.location, binary, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} ${url}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve(binary ? buf : buf.toString('utf8'));
      });
    }).on('error', reject);
  });
}

/* --------------------------- 够用的 semver --------------------------- */
function parse(v) {
  const m = String(v).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  return { major: m[0] ?? 0, minor: m[1] ?? 0, patch: m[2] ?? 0 };
}

function cmp(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] - b[k];
  }
  return 0;
}

function satisfies(version, range) {
  const v = parse(version);
  const r = String(range).trim();
  const orParts = r.split('||').map((s) => s.trim());
  return orParts.some((part) => {
    const m = part.match(/^(\^|~|>=|<=|>|<|=)?\s*v?([\d.]+)(?:\.x)?$/i) || part.match(/^(\^|~)?\s*(\d+)(?:\.x)?$/i);
    if (!m) return part === '*' || part === 'latest';
    const op = m[1] ?? '=';
    const base = parse(m[2]);
    if (op === '^') {
      if (base.major > 0) return v.major === base.major && cmp(v, base) >= 0;
      if (base.minor > 0) return v.major === 0 && v.minor === base.minor && cmp(v, base) >= 0;
      return v.major === 0 && v.minor === 0 && v.patch === base.patch;
    }
    if (op === '~') return v.major === base.major && v.minor === base.minor && cmp(v, base) >= 0;
    if (op === '>=') return cmp(v, base) >= 0;
    if (op === '<=') return cmp(v, base) <= 0;
    if (op === '>') return cmp(v, base) > 0;
    if (op === '<') return cmp(v, base) < 0;
    return cmp(v, base) === 0;
  });
}

function pick(versions, range) {
  const stable = versions.filter((v) => !v.includes('-'));
  const ok = stable.filter((v) => satisfies(v, range));
  if (ok.length === 0) return null;
  return ok.sort((a, b) => cmp(parse(b), parse(a)))[0];
}

/* ------------------------------ tar 解包 ------------------------------ */
function untarGz(buffer, destDir) {
  const tar = zlib.gunzipSync(buffer);
  let off = 0;
  let count = 0;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const name = (prefix ? `${prefix}/${rawName}` : rawName).replace(/^package\//, '');
    const dataStart = off + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;

    if (['x', 'g', 'L', 'K'].includes(type)) continue; // pax / 长文件名头，跳过
    if (!name) continue;
    const target = path.join(destDir, name);
    if (type === '5') {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    if (type !== '0' && type !== '\0') continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    count++;
  }
  return count;
}

/* -------------------------------- 主流程 -------------------------------- */
const roots = process.argv.slice(2);
if (roots.length === 0) {
  console.error('用法：node scripts/vendor-deps.mjs <包名> [包名…]');
  process.exit(1);
}

const metaCache = new Map();
async function meta(name) {
  if (metaCache.has(name)) return metaCache.get(name);
  const j = JSON.parse(await get(`${REGISTRY}/${encodeURIComponent(name).replace('%40', '@')}`));
  metaCache.set(name, j);
  return j;
}

const plan = new Map(); // name -> { version, tarball, shasum }
async function resolve(name, range, depth = 0) {
  if (depth > 6) return;
  if (plan.has(name)) return; // 扁平布局：同名只装一份
  const j = await meta(name);
  const version = pick(Object.keys(j.versions ?? {}), range);
  if (!version) {
    console.warn(`  ! 找不到满足 ${name}@${range} 的版本，跳过`);
    return;
  }
  const dist = j.versions[version].dist;
  plan.set(name, { version, tarball: dist.tarball, shasum: dist.shasum });
  const deps = { ...(j.versions[version].dependencies ?? {}) };
  for (const [dep, depRange] of Object.entries(deps)) {
    await resolve(dep, depRange, depth + 1);
  }
}

for (const root of roots) {
  const [name, range = 'latest'] = root.split('@');
  console.log(`解析 ${name}…`);
  await resolve(name, range === 'latest' ? '*' : range, 0);
}

console.log(`\n需要安装 ${plan.size} 个包：`);
for (const [name, info] of plan) console.log(`  ${name}@${info.version}`);

fs.mkdirSync(nodeModules, { recursive: true });
for (const [name, info] of plan) {
  const dir = path.join(nodeModules, ...name.split('/'));
  const buf = await get(info.tarball, true);
  if (info.shasum) {
    const got = crypto.createHash('sha1').update(buf).digest('hex');
    if (got !== info.shasum) throw new Error(`${name} 校验失败：${got} != ${info.shasum}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const stage = `${dir}.tmp-${Date.now()}`;
  fs.mkdirSync(stage, { recursive: true });
  const n = untarGz(buf, stage);
  // tarball 顶层可能是 package/ 也可能带仓库名（GitHub 打包），统一抹平一层
  const tops = fs.readdirSync(stage, { withFileTypes: true });
  const root = tops.length === 1 && tops[0].isDirectory() ? path.join(stage, tops[0].name) : stage;
  fs.mkdirSync(dir, { recursive: true });
  for (const ent of fs.readdirSync(root)) {
    fs.renameSync(path.join(root, ent), path.join(dir, ent));
  }
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(`  已安装 ${name}@${info.version}（${n} 个文件）`);
}

console.log('\n完成。记得把依赖写进 package.json，否则打包不会带上。');
