/**
 * R3 体验对标审计 · 机械可核对部分。
 *
 * ## 为什么用脚本而不是人肉读
 * 视觉规范 `docs/reference/visual-spec-v2.md` §8 给了一份**可直接落地的 CSS 变量清单**
 * （含精确 HEX）。这类「有没有、值对不对」的核对可以完全自动化，
 * 结论可复现、不依赖人的记性。
 *
 * ## 门禁项 vs 差距项 —— 为什么要分开
 * 脚本的退出码只能表达「有没有回归」，不能表达「现状离规范有多远」。
 *
 * - **门禁项（gate）**：可访问性底线、双主题存在性等**不应回退**的性质。
 *   任何一条挂掉 → 退出码 1 → 挂进 `npm test` 当回归门。
 * - **差距项（gap）**：与规范的具体差异。这些是**已知事实**，写在
 *   `docs/R3-体验对标审计.md` 里，**待裁决**（见该文档 §5）。
 *   差距项挂掉不返回非零 —— 否则 test 永远红，就没人愿意跑它了。
 *
 * 行为类、流程类条目（状态机、发现流程、按钮矩阵）无法机械判定，
 * 在 `docs/R3-体验对标审计.md` 里人工核对并标注证据。
 *
 * 用法：node scripts/audit-p2-17-visual-spec.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SPEC = path.join(ROOT, 'docs', 'reference', 'visual-spec-v2.md');
const CSS = path.join(ROOT, 'src', 'renderer', 'styles.css');

let gatePass = 0;
let gateFail = 0;
let gapCount = 0;
const gateFailures = [];
const gapItems = [];

/** 门禁项：不通过即视为回归。 */
function gate(name, cond, extra = '') {
  if (cond) { gatePass++; console.log(`  PASS  ${name}`); }
  else { gateFail++; gateFailures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

/** 差距项：如实记录，不影响退出码。 */
function gap(name, detail = '') {
  gapCount++;
  gapItems.push(`${name}${detail ? ' :: ' + detail : ''}`);
  console.log(`  GAP   ${name}${detail ? ' :: ' + detail : ''}`);
}

console.log('\n=== R3 视觉规范对标审计（机械项）===\n');
console.log('说明：PASS/FAIL = 门禁项（回归）；GAP = 与规范的已知差距（待裁决，见 docs/R3-体验对标审计.md）\n');

const spec = fs.readFileSync(SPEC, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');

/* ---------- 1. 从规范 §8 提取 CSS 变量清单 ---------- */
console.log('[1] 提取规范 §8 令牌清单');
const section8 = spec.split('## 8. 给 Phase 3 的直接可执行 CSS 变量清单')[1] ?? '';
const darkBlock = (section8.split('html[data-theme="light"]')[0].match(/:root\s*\{([\s\S]*?)\n\}/) ?? [])[1] ?? '';
const lightBlock = (section8.match(/html\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/) ?? [])[1] ?? '';

/** 解析 `--name: value;` */
function parseVars(block) {
  const out = new Map();
  const re = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(block))) out.set(m[1], m[2].trim().replace(/\s+/g, ' '));
  return out;
}
const specDark = parseVars(darkBlock);
const specLight = parseVars(lightBlock);
gate('规范 §8 深色令牌可解析', specDark.size > 60, `${specDark.size} 个`);
gate('规范 §8 浅色令牌可解析', specLight.size > 20, `${specLight.size} 个`);

/* ---------- 2. 读出项目实际 CSS 变量 ---------- */
console.log('\n[2] 读出项目 CSS 变量');
/**
 * 项目的写法是 `:root, [data-theme='light']` + `[data-theme='dark']`，
 * 不是规范的 `:root` + `html[data-theme="light"]`。
 * 两套命名也不同（--bg/--panel vs --canvas/--surface）。
 */
const projectDarkBlock = (css.match(/\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/) ?? [])[1] ?? '';
const projectLightBlock = (css.match(/:root,\s*\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/) ?? [])[1] ?? '';
const cssRoot = parseVars(projectDarkBlock);
const cssLight = parseVars(projectLightBlock);
gate('项目有深色主题变量块', cssRoot.size > 0, `${cssRoot.size} 个`);
gate('项目有浅色主题变量块', cssLight.size > 0, `${cssLight.size} 个`);

/* ---------- 3. 深色令牌比对 ---------- */
console.log('\n[3] 深色令牌比对');
/**
 * 项目用的是**另一套命名**（--bg / --panel / --line / --ok ...），
 * 与规范的 --canvas / --surface / --border / --success ... 不是同名。
 * 所以「规范变量在项目里找不到」通常不是「漏配」，而是「命名体系不同」。
 */
const missing = [];
const mismatched = [];
const present = [];
for (const [name, want] of specDark) {
  const got = cssRoot.get(name);
  if (got === undefined) { missing.push(name); continue; }
  present.push(name);
  if (got.toLowerCase().replace(/\s/g, '') !== want.toLowerCase().replace(/\s/g, '')) {
    mismatched.push({ name, want, got });
  }
}
console.log(`  规范令牌 ${specDark.size} 个 · 同名命中 ${present.length} 个 · 同名缺失 ${missing.length} 个 · 同名值不一致 ${mismatched.length} 个`);
if (mismatched.length > 0) {
  gap('深色：同名命中令牌的值与规范不一致',
    mismatched.slice(0, 6).map((m) => `${m.name}(规范 ${m.want} / 实际 ${m.got})`).join('; '));
}
if (missing.length > 0) {
  gap('深色：规范令牌未采用同名命名', `${missing.length} 个：${missing.slice(0, 14).join(', ')}${missing.length > 14 ? ' …' : ''}`);
}

/* ---------- 4. 浅色主题 ---------- */
console.log('\n[4] 浅色主题');
const lightMissing = [];
const lightMismatched = [];
const lightPresent = [];
for (const [name, want] of specLight) {
  const got = cssLight.get(name);
  if (got === undefined) { lightMissing.push(name); continue; }
  lightPresent.push(name);
  if (got.toLowerCase().replace(/\s/g, '') !== want.toLowerCase().replace(/\s/g, '')) {
    lightMismatched.push({ name, want, got });
  }
}
console.log(`  规范浅色令牌 ${specLight.size} 个 · 同名命中 ${lightPresent.length} 个 · 同名缺失 ${lightMissing.length} 个 · 值不一致 ${lightMismatched.length} 个`);
if (lightMismatched.length > 0) {
  gap('浅色：同名命中令牌的值与规范不一致',
    lightMismatched.slice(0, 6).map((m) => `${m.name}(规范 ${m.want} / 实际 ${m.got})`).join('; '));
}
if (lightMissing.length > 0) {
  gap('浅色：规范令牌未采用同名命名', `${lightMissing.length} 个：${lightMissing.slice(0, 14).join(', ')}`);
}

/* ---------- 5. 可访问性底线（门禁） ---------- */
console.log('\n[5] 可访问性底线（门禁）');
gate('clip-path 切角存在', /clip-path:\s*polygon/.test(css));
gate(':focus-visible 焦点环存在', /:focus-visible/.test(css));
gate('prefers-reduced-motion 降级存在', /prefers-reduced-motion/.test(css));
gate('等宽字体含 Cascadia Mono', /Cascadia/i.test(cssRoot.get('mono') ?? cssRoot.get('font-mono') ?? ''),
  `mono=${cssRoot.get('mono') ?? cssRoot.get('font-mono') ?? '(未定义)'}`);
gate('等宽字体变量实际被使用', /var\(--mono\)|var\(--font-mono\)/.test(css));

/* ---------- 6. Mecha HUD 工具类（差距项） ---------- */
console.log('\n[6] Mecha HUD 工具类');
if (!/\.hud-cut\b/.test(css)) gap('.hud-cut 切角工具类不存在（项目用圆角 --r-lg）');
if (!/\.hud-panel\b/.test(css)) gap('.hud-panel 面板工具类不存在');
if (!/\.hud-panel--cut-sm/.test(css) || !/\.hud-panel--cut-md/.test(css) || !/\.hud-panel--cut-lg/.test(css)) {
  gap('.hud-panel--cut-sm/md/lg 三档切角不存在');
}
if (!/\.hud-panel::before/.test(css) || !/\.hud-panel::after/.test(css)) gap('铆钉伪元素不存在');
if (!/var\(--focus-ring\)/.test(css)) gap('focus-ring 令牌未被使用');

/* ---------- 7. 尺寸 / 排印阶梯（差距项） ---------- */
console.log('\n[7] 尺寸与排印阶梯');
const sizeNames = ['win-console-w', 'win-console-h', 'win-webui-w', 'win-webui-h', 'win-min-w',
  'win-min-h', 'titlebar-h', 'footer-h', 'webui-toolbar-h', 'webui-rail-w',
  'sidebar-w', 'sidebar-collapsed-w', 'status-cluster-h', 'runtime-h', 'action-h',
  'log-min-h', 'log-line-h', 'btn-h', 'content-pad-x'];
const fsNames = ['fs-brand', 'lh-brand', 'fs-section', 'lh-section', 'fs-body', 'lh-body',
  'fs-value', 'lh-value', 'fs-caption', 'lh-caption', 'fs-mono', 'lh-mono', 'fs-num', 'lh-num'];
const spNames = ['sp-1', 'sp-2', 'sp-3', 'sp-4', 'sp-5', 'sp-6'];
const cutNames = ['cut-sm', 'cut-md', 'cut-lg', 'r-dot'];
const sizeHit = sizeNames.filter((n) => cssRoot.has(n));
const typoHit = fsNames.filter((n) => cssRoot.has(n));
const spHit = spNames.filter((n) => cssRoot.has(n));
const cutHit = cutNames.filter((n) => cssRoot.has(n));
console.log(`  尺寸命中 ${sizeHit.length}/${sizeNames.length} · 字号阶梯命中 ${typoHit.length}/${fsNames.length} · 间距阶梯命中 ${spHit.length}/${spNames.length} · 切角令牌命中 ${cutHit.length}/${cutNames.length}`);
if (typoHit.length < fsNames.length) gap('字号/行高阶梯未采用规范命名', `${fsNames.length - typoHit.length} 个缺失`);
if (spHit.length < spNames.length) gap('4px 间距标尺未采用规范命名', `${spNames.length - spHit.length} 个缺失`);
if (cutHit.length < cutNames.length) gap('切角半径令牌未采用规范命名', `${cutNames.length - cutHit.length} 个缺失`);
if (sizeHit.length < sizeNames.length) {
  gap('布局尺寸令牌未采用规范命名', `${sizeNames.length - sizeHit.length} 个缺失（命中 ${sizeHit.join(', ') || '无'}）`);
}

/* ---------- 8. 主色方向 ---------- */
console.log('\n[8] 主色方向');
const specAccent = specDark.get('accent') ?? '(未定义)';
const ourAccent = cssRoot.get('accent') ?? '(未定义)';
console.log(`  规范 --accent = ${specAccent}   （Mecha HUD 橙红）`);
console.log(`  项目 --accent = ${ourAccent}   （Sakura Circuit）`);
gap('主强调色与 Mecha HUD 规范不同', `规范 ${specAccent} / 项目 ${ourAccent}`);

console.log(`\n=== 门禁：${gatePass} PASS / ${gateFail} FAIL ｜ 已知差距：${gapCount} 项 ===\n`);
if (gapCount > 0) {
  console.log('已知差距清单（不阻塞测试，供裁决参考）：');
  for (const g of gapItems) console.log('  · ' + g);
  console.log('');
}
if (gateFail > 0) {
  console.log('门禁失败项：');
  for (const f of gateFailures) console.log('  - ' + f);
  console.log('');
  process.exit(1);
}
console.log('【说明】GAP 项属「现状与规范的差异」，不是回归；是否整改见 docs/R3-体验对标审计.md §5 裁决。\n');
