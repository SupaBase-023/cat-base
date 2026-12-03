/**
 * 真机验证 SnowCat 的 `/api/Debug/schemas` 端点。
 *
 * ## 已经在跑的内核
 * `Q:\机器人\bot\SnowCat.Portable\SnowCat.9.9.37-54395.Shell` 下 `node napcat.mjs`
 * 会拉起 WebUI 后端（监听 6099）。QQ 本体起不来（路径解析到了别的 node），
 * 但 **WebUI 后端是活的** —— 这已经足够验证端点。
 *
 * ## 验证逻辑
 * 1. `POST /api/auth/login`（hash = sha256(token + ".napcat")）→ 拿 Credential
 * 2. `GET /api/Debug/schemas` → 动作全表
 *
 * **关键**：即使没有 QQ（OneBot 上下文未初始化），端点也会返回**业务错误**
 * （"OneBot 未初始化"），而**不是 404**。业务错误本身就证明**路由存在**。
 *
 * 用法：node scripts/real-p2-27-snowcat-schemas-check.mjs [token] [port]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const TOKEN = process.argv[2] ?? '02dc9fe9c828';
const PORT = Number(process.argv[3] ?? 6099);
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

console.log(`\n=== SnowCat /api/Debug/schemas 真机验证 ===\n`);
console.log(`  目标：${BASE}`);

/* ---------------- 1. 端点可达 ---------------- */
console.log('\n[1] WebUI 是否活着');
let alive = false;
try {
  const res = await fetch(`${BASE}/api/Debug/schemas`);
  alive = res.status > 0;
  console.log(`  GET /api/Debug/schemas → HTTP ${res.status}`);
  ok('WebUI 后端在监听', alive);
  const body = await res.text();
  console.log(`  响应片段：${body.slice(0, 300)}`);
  /**
   * 关键判定：
   * - 404 → 端点**不存在**（路由没注册）
   * - 200 + 业务错误（"OneBot 未初始化"）→ 端点**存在**，只是没有 QQ 实例
   */
  ok('端点存在（不是 404）', res.status !== 404, `HTTP ${res.status}`);
  ok('返回体是 JSON', body.trim().startsWith('{') || body.trim().startsWith('['), body.slice(0, 80));
} catch (err) {
  ok('WebUI 后端在监听', false, err.message);
}

/* ---------------- 2. 鉴权 ---------------- */
console.log('\n[2] 鉴权（/api/auth/login）');
const hash = crypto.createHash('sha256').update(`${TOKEN}.napcat`).digest('hex').toLowerCase();
let credential = '';
try {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash })
  });
  const body = await res.text();
  console.log(`  login → HTTP ${res.status}：${body.slice(0, 200)}`);
  ok('登录端点可达', res.status !== 404, `HTTP ${res.status}`);
  try {
    const j = JSON.parse(body);
    credential = String(j?.data?.Credential ?? j?.Credential ?? '');
  } catch { /* 非 JSON */ }
  ok('拿到 Credential', credential.length > 0, body.slice(0, 120));
} catch (err) {
  ok('登录端点可达', false, err.message);
}

/* ---------------- 3. 带凭据取动作全表 ---------------- */
console.log('\n[3] 取动作全表');
if (credential) {
  try {
    const res = await fetch(`${BASE}/api/Debug/schemas`, {
      headers: { Authorization: `Bearer ${credential}` }
    });
    const body = await res.text();
    console.log(`  schemas → HTTP ${res.status}，${body.length} 字节`);
    ok('端点返回 200', res.status === 200, `HTTP ${res.status} ${body.slice(0, 120)}`);
    try {
      const j = JSON.parse(body);
      const data = j?.data ?? j;
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const rawNames = Object.keys(data);
        console.log(`  动作数（内核原始）：${rawNames.length}`);
        console.log(`  前 12 个：${rawNames.slice(0, 12).join(', ')}`);
        ok('返回的是「动作名 → schema」对象', rawNames.length > 0, `keys=${rawNames.length}`);
        ok('schema 结构含 description/payload', rawNames.length > 0 && 'description' in (data[rawNames[0]] ?? {}));

        /**
         * **用产品自己的解析器**抽动作名 —— 这才是「校准解析器」的真实验证。
         * 只信我们自己那份 extractActionNames 的结果，不信 Object.keys。
         */
        const cov = await import(pathToFileURL(path.join(ROOT, 'dist', 'main', 'onebot-coverage.js')).href);
        const names = cov.extractActionNames(data);
        console.log(`  解析器抽出：${names.length} 个（内核原始 ${rawNames.length} 个）`);
        const filtered = rawNames.filter((n) => !names.includes(n));
        if (filtered.length) {
          console.log(`  解析器剔除了 ${filtered.length} 个非法/内部名：${filtered.join(', ')}`);
        }
        ok('解析器抽到的数量不超过原始数量', names.length <= rawNames.length, `${names.length} vs ${rawNames.length}`);
        ok('解析器剔除了非小写开头的名字', !names.some((n) => /^[A-Z.]/.test(n)),
          names.filter((n) => /^[A-Z.]/.test(n)).join(','));
        ok('解析器结果全部是合法动作名', names.every((n) => /^[a-z][a-z0-9_]{2,63}$/.test(n)));

        // 先把真机探测结果落盘（后面的基线比对可能失败，不能连累它）
        const liveDir = path.join(ROOT, 'release');
        fs.mkdirSync(liveDir, { recursive: true });
        fs.writeFileSync(
          path.join(liveDir, 'snowcat-schemas-live.json'),
          JSON.stringify(
            { at: new Date().toISOString(), count: names.length, names, rawNames, filtered },
            null,
            2
          ),
          'utf8'
        );
        console.log('  已把真机探测结果写到 release/snowcat-schemas-live.json');

        // 与源码基线清单比对（基线可能还没生成 —— 那就跳过，不影响上面的结论）
        const baselinePath = path.join(ROOT, 'src', 'main', 'snowcat-actions.json');
        if (fs.existsSync(baselinePath)) {
          const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).actions;
          const missing = names.filter((n) => !baseline.includes(n));
          const extra = baseline.filter((n) => !names.includes(n));
          console.log(`  与源码基线比对：内核多出 ${missing.length} 个，基线多出 ${extra.length} 个`);
          if (missing.length) console.log(`    内核多出：${missing.slice(0, 12).join(', ')}`);
          if (extra.length) console.log(`    基线多出：${extra.slice(0, 12).join(', ')}`);
          ok('解析器抽到的动作名与基线一致', missing.length === 0 && extra.length === 0,
            `missing=${missing.length} extra=${extra.length}`);
        } else {
          console.log('  （基线清单还没生成，跳过比对）');
        }
      } else {
        ok('返回的是「动作名 → schema」对象', false, body.slice(0, 160));
      }
    } catch (err) {
      ok('返回体是 JSON', false, `${err && err.message} | ${body.slice(0, 120)}`);
    }
  } catch (err) {
    ok('端点返回 200', false, err.message);
  }
} else {
  console.log('  （没拿到凭据，跳过 —— 可能是 QQ 未启动导致上下文未初始化）');
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
