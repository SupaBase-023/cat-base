/**
 * R3 · B1「14 页快捷入口」审计脚本。
 *
 * ## 为什么要有这个脚本
 * features §4.3 把工具条定义了**六个**控件：
 * 「返回 / 前进 / 刷新 / 只读地址栏 / 外开 / **14 页快捷入口**」，
 * 而 features:216 明写「14 页快捷入口已覆盖导航」。
 *
 * 我们的工具条一直**独缺第六项** —— 这是一条可在源码里逐行验证的明确缺口。
 * 本脚本把这个缺口钉死，防止以后回退。
 *
 * 测什么：
 *   1. 快捷入口数量 = 14，且与内核路由白名单**完全一致**
 *   2. 每条都有中文名（不是裸路径）
 *   3. 路由能过白名单（点得进去）
 *   4. 工具条真的有这个控件（源码静态核对）
 *   5. 快捷入口表与主进程 ALLOWED_ROUTES 是**同一份来源**（不同步会点空）
 *
 * 用法：node scripts/audit-p2-23-webui-shortcuts.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist', 'main');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

console.log('\n=== R3 · B1 14 页快捷入口审计 ===\n');

/* ---------------- 1. 主进程快捷入口表 ---------------- */
console.log('[1] 主进程快捷入口表');
const webui = await import(pathToFileURL(path.join(DIST, 'webui.js')).href);
const shortcuts = webui.webuiRouteShortcuts();
{
  ok('有 14 条快捷入口', shortcuts.length === 14, `实际 ${shortcuts.length}`);
  ok('路由不重复', new Set(shortcuts.map((s) => s.route)).size === shortcuts.length);
  ok('每条都有中文名', shortcuts.every((s) => s.label && s.label.length > 0));
  ok('每条都有中文名（不是裸路径）', shortcuts.every((s) => !/^\//.test(s.label)));
  ok('中文名不重复', new Set(shortcuts.map((s) => s.label)).size === shortcuts.length);

  // features §1.A 记录的 14 路由
  const expected = [
    '/', '/network', '/config', '/logs', '/debug/http', '/debug/ws', '/file_manager',
    '/terminal', '/plugins', '/plugin_store', '/extension', '/about', '/qq_login', '/web_login'
  ];
  const got = shortcuts.map((s) => s.route).sort();
  ok('路由集合与 features §1.A 的 14 路由完全一致', JSON.stringify(got) === JSON.stringify([...expected].sort()),
    got.join(','));
  ok('关键路由都在', ['/network', '/config', '/logs', '/debug/ws', '/debug/http', '/about'].every((r) => got.includes(r)));
}

/* ---------------- 2. 与白名单同源 ---------------- */
console.log('\n[2] 与导航白名单同源');
{
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'webui.ts'), 'utf8');
  // ALLOWED_ROUTES 与 webuiRouteShortcuts 必须在同一个文件里（单一来源）
  const hasAllowed = /const ALLOWED_ROUTES = new Set\(\[/.test(src);
  const hasFn = /export function webuiRouteShortcuts\(\)/.test(src);
  ok('ALLOWED_ROUTES 与快捷入口表同文件', hasAllowed && hasFn);
  ok('快捷入口表只过滤 ALLOWED_ROUTES（不另立名单）', /\.filter\(\(r\) => ALLOWED_ROUTES\.has\(r\)\)/.test(src));

  // 白名单必须仍然拦得住：路由表里不能出现白名单外的路径
  const allowedMatch = src.match(/const ALLOWED_ROUTES = new Set\(\[([\s\S]*?)\]\)/);
  const allowed = [...(allowedMatch?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  ok('白名单仍是 14 条', allowed.length === 14, `${allowed.length}`);
  ok('快捷入口里的每条都在白名单内', shortcuts.every((s) => allowed.includes(s.route)));
  ok('白名单里的每条都有快捷入口', allowed.every((r) => shortcuts.some((s) => s.route === r)));
}

/* ---------------- 3. 工具条真的有这个控件 ---------------- */
console.log('\n[3] 工具条控件');
{
  const page = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'WebUI.tsx'), 'utf8');

  ok('工具条里有快捷入口控件', /webui-route-select/.test(page));
  ok('用的是原生 select（键盘可达）', /<select[\s\S]{0,200}webui-route-select/.test(page));
  ok('有 aria-label', /aria-label="WebUI 页面快捷入口"/.test(page));
  ok('有 title 提示', /title="14 页快捷入口"/.test(page));
  ok('选项按中文名渲染', /\{s\.label\}/.test(page));
  ok('选择后调用 webuiNavigate', /webuiNavigate\(route\)/.test(page));
  ok('未就绪时禁用', /disabled=\{!ready\}/.test(page));

  // 工具条六项控件：返回/后退/前进/刷新/地址栏/外开/快捷入口 —— 逐项查整页
  ok('返回控制台仍在', /返回控制台/.test(page));
  ok('后退仍在', /webuiGoBack/.test(page));
  ok('前进仍在', /webuiGoForward/.test(page));
  ok('刷新仍在', /webuiSoftReload/.test(page));
  ok('只读地址栏仍在', /className="url"/.test(page));
  ok('外开仍在', /openWebUIExternal/.test(page));
}

/* ---------------- 4. IPC 链路 ---------------- */
console.log('\n[4] IPC 链路');
{
  const ipc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src', 'preload', 'index.ts'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'types.ts'), 'utf8');
  ok('主进程有 webui:shortcuts 通道', /ipcMain\.handle\('webui:shortcuts'/.test(ipc));
  ok('preload 暴露 webuiShortcuts', /webuiShortcuts: \(\) => invoke\('webui:shortcuts'\)/.test(preload));
  ok('ShellApi 类型里有 webuiShortcuts', /webuiShortcuts\(\): Promise<Array<\{ route: string; label: string \}>>/.test(types));
  ok('preload 已有 webuiNavigate（导航通道现成）', /webuiNavigate: \(route\) => invoke\('webui:navigate'/.test(preload));
}

/* ---------------- 5. 样式 ---------------- */
console.log('\n[5] 样式');
{
  const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'styles.css'), 'utf8');
  ok('有 .webui-route-select 样式', /\.webui-route-select\s*\{/.test(css));
  ok('option 有背景色（深色主题下可读）', /\.webui-route-select option\s*\{[^}]*background/.test(css));
  ok('有禁用态样式', /\.webui-route-select:disabled/.test(css));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
