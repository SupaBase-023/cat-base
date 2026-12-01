/**
 * 通过 GitHub git data API 推送（备用通道）。
 *
 * 【为什么需要这个】
 *   本机到 `github.com:443`（web 域 + HTTPS git 协议）经常不可达，
 *   但 `api.github.com:443` 稳定可达。
 *   `git push` 走的是 github.com，所以经常连续失败。
 *   而 GitHub 的 git data API（blobs / trees / commits / refs）全在 api.github.com 上 ——
 *   所以改走 API 就能绕过这个网络问题。
 *
 * 【为什么不用 `git diff origin/main..HEAD`】
 *   API 建的 commit 不在本地对象库里，`git update-ref` 写不了本地 origin/main
 *   （object 不存在）。所以**不能**依赖本地远端引用。
 *   改成：直接 GET 远端 tree，与本地 HEAD 的文件列表逐个比对 blob sha，
 *   只上传**真正不同**的文件。
 *   好处：不依赖本地状态、不会误覆盖远端有而本地没有的文件。
 *
 * 【安全】
 *   凭证从 `git credential fill` 取（不落盘、不打印），与 release-github.mjs 同一套做法。
 *
 * 运行：node scripts/push-via-api.mjs [--branch=main]
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const OWNER = 'SupaBase-023';
const REPO = 'cat-base';
const API = 'https://api.github.com';
const BRANCH = (process.argv.find((a) => a.startsWith('--branch=')) ?? '--branch=main').split('=')[1];

/** 从 git credential 里取凭证（不落盘、不打印）。 */
function credential() {
  const raw = execFileSync('git', ['credential', 'fill'], {
    input: 'protocol=https\nhost=github.com\n\n',
    encoding: 'utf8'
  });
  const get = (k) => (raw.split(/\r?\n/).find((l) => l.startsWith(`${k}=`)) ?? '').slice(k.length + 1);
  const password = get('password');
  if (!password) throw new Error('没有取到 GitHub 凭证（git credential 里没有 github.com 的条目）');
  return { username: get('username'), password };
}

const auth = credential();

async function api(method, endpoint, body) {
  const res = await fetch(`${API}${endpoint}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${auth.password}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'napcat-base-push',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  if (!res.ok) {
    throw new Error(`${method} ${endpoint} → HTTP ${res.status}：${(json?.message ?? text).slice(0, 300)}`);
  }
  return json;
}

/** 本地 git 命令 */
function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
}

/** 本地 HEAD 的所有文件（路径 → {mode, sha}），sha 是 git blob sha。 */
function localTree() {
  const out = new Map();
  const raw = git('ls-tree', '-r', '-z', 'HEAD');
  for (const rec of raw.split('\0').filter(Boolean)) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [meta, filePath] = [rec.slice(0, tab), rec.slice(tab + 1)];
    const [mode, , sha] = meta.split(/\s+/);
    out.set(filePath, { mode, sha });
  }
  return out;
}

console.log(`准备通过 API 推送到 ${OWNER}/${REPO}（分支 ${BRANCH}）`);

/* 1. 远端当前状态 */
const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
const remoteCommitSha = ref.object.sha;
const remoteCommit = await api('GET', `/repos/${OWNER}/${REPO}/git/commits/${remoteCommitSha}`);
const remoteTreeSha = remoteCommit.tree.sha;
console.log(`  · 远端 ${BRANCH} = ${remoteCommitSha.slice(0, 8)}（tree ${remoteTreeSha.slice(0, 8)}）`);

/* 2. 远端 tree（递归）→ 路径 → sha */
const remoteTree = new Map();
{
  let tree = await api('GET', `/repos/${OWNER}/${REPO}/git/trees/${remoteTreeSha}?recursive=1`);
  for (const e of tree.tree ?? []) {
    if (e.type === 'blob') remoteTree.set(e.path, e.sha);
  }
  while (tree.truncated) {
    // 树太大被截断 → 分批拉
    tree = await api('GET', `/repos/${OWNER}/${REPO}/git/trees/${tree.sha}?recursive=1`);
    for (const e of tree.tree ?? []) {
      if (e.type === 'blob') remoteTree.set(e.path, e.sha);
    }
  }
}

/* 3. 与本地 HEAD 比对：只上传不同的 */
const local = localTree();
const toUpload = [];
for (const [filePath, info] of local) {
  const remoteSha = remoteTree.get(filePath);
  if (remoteSha === info.sha) continue;
  toUpload.push({ path: filePath, ...info });
}
const localOnly = [...local.keys()].filter((p) => !remoteTree.has(p));
const remoteOnly = [...remoteTree.keys()].filter((p) => !local.has(p));
console.log(`  · 本地文件 ${local.size} 个，远端 ${remoteTree.size} 个`);
console.log(`  · 需要上传 ${toUpload.length} 个；本地独有 ${localOnly.length} 个；远端独有 ${remoteOnly.length} 个`);
if (remoteOnly.length > 0) {
  console.log(`  · 远端有而本地没有的文件（不会被删除）：${remoteOnly.slice(0, 8).join(', ')}${remoteOnly.length > 8 ? ' …' : ''}`);
}

if (toUpload.length === 0) {
  console.log('  · 内容已一致，无需推送');
  process.exit(0);
}

/* 4. 上传 blob */
const treeEntries = [];
for (const f of toUpload) {
  const content = execFileSync('git', ['cat-file', 'blob', `HEAD:${f.path}`], {
    cwd: ROOT,
    encoding: 'base64',
    maxBuffer: 256 * 1024 * 1024
  });
  const blob = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content, encoding: 'base64' });
  treeEntries.push({ path: f.path, mode: f.mode, type: 'blob', sha: blob.sha });
  console.log(`    blob ${f.path} → ${blob.sha.slice(0, 8)}`);
}

/* 5. 建 tree（base_tree = 远端当前 tree，未列出的路径保持不变） */
const newTree = await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, {
  base_tree: remoteTreeSha,
  tree: treeEntries
});
console.log(`  · 新 tree ${newTree.sha.slice(0, 8)}`);

/* 6. 建 commit */
const message = git('log', '-1', '--pretty=%B', 'HEAD').trim();
const commit = await api('POST', `/repos/${OWNER}/${REPO}/git/commits`, {
  message,
  tree: newTree.sha,
  parents: [remoteCommitSha]
});
console.log(`  · 新 commit ${commit.sha.slice(0, 8)}`);

/* 7. 更新 ref */
await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, {
  sha: commit.sha,
  force: false
});
console.log(`✅ 已推送：${remoteCommitSha.slice(0, 8)} → ${commit.sha.slice(0, 8)}`);
