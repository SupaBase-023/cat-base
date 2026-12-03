/**
 * 发布 GitHub Release（用 Node fetch，避免 Windows 路径里的中文与 curl 的坑）。
 *
 * 用法：
 *   node scripts/release-github.mjs --tag v1.0.0 --notes "..." [--file <路径> --name <资产名>]
 *
 * 凭证来源：git credential（系统里已有的 GitHub token，不落盘、不打印）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');

const args = process.argv.slice(2);
function arg(name, def = undefined) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
}
/**
 * 取某个参数的所有出现（可重复传）。
 *
 * R3 · G-9：Release 要同时发两个资产（asar + msi），
 * 所以 `--file` / `--name` 需要能重复，按出现顺序配对。
 */
function argAll(name) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && args[i + 1]) out.push(args[i + 1]);
  }
  return out;
}

const REPO = process.env.RELEASE_REPO ?? 'SupaBase-023/snowcatqq-desktop';
const TAG = arg('tag', 'v1.0.0');
const NOTES = arg('notes', 'NapCat Base 发布');
/** 资产列表：[路径, 资产名][]（--file / --name 按出现顺序配对）。 */
const ASSETS = argAll('file').map((file, i) => ({
  file,
  name: argAll('name')[i] ?? (file.endsWith('.msi') ? path.basename(file) : 'snowcatqq-desktop-win-x64.asar')
}));

/** 从 git credential 取 token（不打印、不落盘）。 */
function tokenFromGitCredential() {
  const r = spawnSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8'
  });
  const out = String(r.stdout ?? '');
  const m = /^password=(.+)$/m.exec(out);
  if (!m) throw new Error('拿不到 GitHub 凭证（git credential fill 无输出）');
  return m[1].trim();
}

const token = tokenFromGitCredential();
const H = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'SnowCatQQ-Desktop'
};
const API = `https://api.github.com/repos/${REPO}`;

async function api(pathname, options = {}) {
  const res = await fetch(`${API}${pathname}`, { ...options, headers: { ...H, ...(options.headers ?? {}) } });
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, json: j, text };
}

/* ---------------- 1. 找到或创建 release ---------------- */
const rels = await api('/releases');
let release = rels.json?.find((r) => r.tag_name === TAG);
if (!release) {
  /**
   * 先确保 GitHub 上有这个 tag。
   *
   * 之前所有 Release 都只建了 release、没建 tag（GitHub API 建 release 时若 tag 不存在
   * 会自动建一个指向 default branch 的「轻 tag」—— 但那不带版本说明、也不在
   * `git ls-remote --tags` 里能稳定查到）。这里显式建一个**带说明的注释 tag**，
   * 指向 main 的当前提交，版本历史在远端可查。
   */
  const head = await api('/commits/main');
  const headSha = head.json?.sha;
  if (headSha) {
    const tagRef = await api(`/git/ref/tags/${encodeURIComponent(TAG)}`);
    if (tagRef.status === 404) {
      const createdTag = await api('/git/tags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag: TAG,
          message: NOTES || TAG,
          object: headSha,
          type: 'commit'
        })
      });
      if (createdTag.status === 201) {
        const ref = await api(`/git/refs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: `refs/tags/${TAG}`, sha: createdTag.json.sha })
        });
        console.log(ref.status === 201 ? `已创建注释 tag ${TAG}` : `tag 引用创建失败（HTTP ${ref.status}）`);
      }
    } else {
      console.log(`tag ${TAG} 已存在`);
    }
  }

  const created = await api('/releases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag_name: TAG, name: TAG, body: NOTES, draft: false, prerelease: false })
  });
  if (created.status !== 201) {
    console.error(`创建 release 失败：HTTP ${created.status} ${created.text.slice(0, 300)}`);
    process.exit(1);
  }
  release = created.json;
  console.log(`已创建 release ${TAG}（id=${release.id}）`);
} else {
  console.log(`已存在 release ${TAG}（id=${release.id}），资产 ${release.assets.length} 个`);
}

/* ---------------- 2. 上传资产 ---------------- */
for (const { file, name: assetName } of ASSETS) {
  const existing = (release.assets ?? []).find((a) => a.name === assetName);
  if (existing) {
    // 同名资产要删掉才能重新上传
    await api(`/releases/assets/${existing.id}`, { method: 'DELETE' });
    console.log(`已删除同名旧资产 ${assetName}`);
  }
  const buf = fs.readFileSync(file);
  // 注意：资产上传必须走 release.upload_url（uploads.github.com）。
  // 用 api.github.com 的 POST assets 端点会返回 404。
  const uploadUrl = String(release.upload_url ?? '').replace('{?name,label}', '');
  const target = uploadUrl
    ? `${uploadUrl}?name=${encodeURIComponent(assetName)}`
    : `${API}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`;
  const res = await fetch(target, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/octet-stream' },
    body: buf
  });
  const text = await res.text();
  if (res.status !== 201) {
    console.error(`上传资产 ${assetName} 失败：HTTP ${res.status} ${text.slice(0, 400)}`);
    process.exit(1);
  }
  const asset = JSON.parse(text);
  console.log(`已上传资产：${asset.name}（${asset.size} B）`);
  console.log(`  digest: ${asset.digest ?? '(无)'}`);
  console.log(`  下载直链: ${asset.browser_download_url}`);
  // 资产进列表后，后续同名查找要能命中
  release.assets = [...(release.assets ?? []), asset];
}
if (ASSETS.length === 0) {
  console.log('（未指定 --file，跳过资产上传）');
}

/* ---------------- 3. 汇总 ---------------- */
const final = await api(`/releases/${release.id}`);
console.log(`release ${final.json?.tag_name} 资产数=${final.json?.assets?.length ?? 0}`);
console.log(`页面：${final.json?.html_url}`);
