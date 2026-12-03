/**
 * UI 响应式与侧栏可达性 —— 静态审计。
 *
 * ## 为什么要有这个脚本
 * 这一类问题（「窗口不够宽按钮就不显示」「侧栏收起后没法展开」）
 * 光看源码判断不了，判据是**渲染后的实际几何** —— 那由
 * `scripts/real-ui-layout-check.mjs`（CDP 连真跑进程量坐标）负责。
 *
 * 但有几条**结构性的坑**是可以静态卡的，它们的共同点是：
 * 写错了不会立刻报错，只会在某个窗口宽度下悄悄「东西不见了」。
 * 这个脚本就是把这些坑钉死，防止回退。
 *
 * ## 钉住的规则
 *  1. **侧栏折叠后必须还有展开入口**：
 *     不能有任何 CSS 把折叠态下的展开按钮 display:none。
 *  2. **窄屏断点必须够得着**：窗口最小宽 760px（视口约 745px），
 *     断点写 720px 就永远打不到 —— 这一档的规则全是死规则。
 *  3. **不允许「能滚但看不见滚动条」**：全局隐藏了横向滚动条
 *     （::-webkit-scrollbar:horizontal{display:none}），
 *     任何 overflow-x:auto 的区域都会把内容静默藏起来。
 *     页签条一律折行。
 *  4. 侧栏折叠状态必须持久化，且**所有入口走同一个函数**。
 *
 * 用法：node scripts/audit-ui-responsive.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

console.log('\n=== UI 响应式与侧栏可达性审计 ===\n');

const css = read('src/renderer/styles.css');
const appTsx = read('src/renderer/App.tsx');
const uiTsx = read('src/renderer/ui.tsx');
const winMgr = read('src/main/window-manager.ts');
const menuTs = read('src/main/app-menu.ts');
const webuiTs = read('src/main/webui.ts');

/* ---------------- 1. 侧栏折叠后仍有展开入口 ---------------- */
console.log('[1] 侧栏折叠后仍有展开入口');
{
  // 曾经的 bug：`.sidebar.collapsed .brand > .btn { display:none }`
  // 把折叠按钮一起藏掉 → 收起后彻底没有展开入口（死路）。
  const hidesToggle = /\.sidebar\.collapsed[^{]*\{[^}]*\.brand\s*>\s*\.btn[^}]*display\s*:\s*none/.test(css);
  ok('没有 CSS 在折叠态把侧栏里的按钮藏掉', !hidesToggle,
    '存在 .sidebar.collapsed ... display:none 的规则 —— 收起后就没法展开了');

  ok('侧栏内有折叠/展开按钮', /brand-collapse-btn/.test(appTsx) && /brand-collapse-btn/.test(css));
  ok('按钮带 aria-label（可被自动化与读屏识别）',
    /aria-label=\{collapsed \? '展开侧栏' : '收起侧栏'\}/.test(appTsx));
  ok('折叠态改成竖排，按钮不会被挤出 70px 轨道',
    /\.sidebar\.collapsed \.brand\s*\{[^}]*flex-direction\s*:\s*column/.test(css));

  ok('标题栏有侧栏切换按钮（永远不会随侧栏折叠被藏）',
    /titlebar-sidebar-btn/.test(uiTsx) && /titlebar-sidebar-btn/.test(css));
  ok('标题栏按钮已挂到 App 的侧栏状态上',
    /sidebarCollapsed=\{collapsed\}/.test(appTsx) && /onToggleSidebar=\{toggleSidebar\}/.test(appTsx));

  ok('原生菜单「视图」里有收起/展开侧栏', /收起 \/ 展开侧栏/.test(menuTs));
  ok('菜单项走既有 emitShortcut 通道（与渲染层同一路径）',
    /emitShortcut\('ctrl\+b'\)/.test(menuTs));

  ok('Ctrl+B 快捷键已接上', /'ctrl\+b'/.test(appTsx) && /runShortcut\('ctrl\+b'\)/.test(appTsx));
  ok('WebUI 覆盖层里也转发 ctrl+b', /ctrl\+b/.test(webuiTs));

  ok('折叠状态持久化在 localStorage', /localStorage\.setItem\('nb\.sidebar'/.test(appTsx));

  // 「所有入口共用同一个 toggleSidebar」的可验证形式：
  // **只有 toggleSidebar 内部**允许写 nb.sidebar / setCollapsed，
  // 别的入口不许各自维护一份状态（否则按钮和快捷键会分叉）。
  const sidebarWrites = [...appTsx.matchAll(/localStorage\.setItem\('nb\.sidebar'/g)];
  ok('只有一处写入折叠状态（所有入口共用 toggleSidebar）',
    sidebarWrites.length === 1,
    `找到 ${sidebarWrites.length} 处写入`);
  ok('toggleSidebar 是唯一的 useCallback 定义',
    (appTsx.match(/const toggleSidebar = useCallback/g) ?? []).length === 1);
  ok('三个界面入口都指向同一个 toggleSidebar',
    /onClick=\{toggleSidebar\}/.test(appTsx)
    && /onToggleSidebar=\{toggleSidebar\}/.test(appTsx)
    // 快捷键链路：DOM keydown → runShortcut('ctrl+b') → switch 分支 → toggleSidebar()
    && /case 'ctrl\+b':[\s\S]{0,200}?toggleSidebar\(\)/.test(appTsx)
    && /e\.key\.toLowerCase\(\) === 'b'[\s\S]{0,80}?runShortcut\('ctrl\+b'\)/.test(appTsx));
  ok('toggleSidebar 有去抖（同一次按键不会被两个入口处理两遍）',
    /lastSidebarToggleRef/.test(appTsx));
}

/* ---------------- 2. 断点必须够得着 ---------------- */
console.log('\n[2] 窄屏断点与真实最小窗口宽对齐');
{
  const minW = Number(/const MIN_W\s*=\s*(\d+)/.exec(winMgr)?.[1] ?? 0);
  ok('能从 window-manager 读到最小窗口宽', minW > 0, `MIN_W=${minW}`);
  // 视口宽 = 窗口宽 - 竖向滚动条（约 15px）
  const viewportMin = minW - 15;
  const breakpoints = [...css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)].map((m) => Number(m[1]));
  const unreachable = breakpoints.filter((b) => b < viewportMin);
  ok('没有够不着的 max-width 断点',
    unreachable.length === 0,
    unreachable.length
      ? `这些断点永远打不到（视口最小约 ${viewportMin}px）：${unreachable.join(', ')}`
      : `视口最小约 ${viewportMin}px，断点 ${breakpoints.join(', ')}`);

  ok('有专门处理最窄一档的断点（≤ 视口最小宽 + 余量）',
    breakpoints.some((b) => b >= viewportMin && b <= viewportMin + 120),
    `视口最小约 ${viewportMin}px`);
}

/* ---------------- 3. 不允许「能滚但看不见滚动条」 ---------------- */
console.log('\n[3] 没有静默藏内容的横向滚动区');
{
  ok('全局确实隐藏了横向滚动条（所以下面几条更要注意）',
    /::-webkit-scrollbar:horizontal\s*\{[^}]*display\s*:\s*none/.test(css));

  // 找出所有 overflow-x:auto/scroll 的声明，逐个看它所在规则有没有配套的折行或可见滚动条
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];
  const offenders = [];
  for (const [, selector, body] of rules) {
    if (!/overflow-x\s*:\s*(auto|scroll)/.test(body)) continue;
    if (/flex-wrap\s*:\s*wrap/.test(body)) continue;
    if (/scrollbar-width\s*:\s*(thin|auto)/.test(body)) continue;
    if (/::-webkit-scrollbar:horizontal\s*\{[^}]*display\s*:\s*block/.test(css)) continue;
    offenders.push(selector.trim().split('\n').pop().trim());
  }
  ok('没有「横向可滚 + 滚动条不可见 + 不折行」的容器',
    offenders.length === 0,
    offenders.length ? offenders.join(' | ') : '');

  ok('设置页签折行（窄屏时所有页签都可见）',
    /\.settings-tabs\s*\{[^}]*flex-wrap\s*:\s*wrap/.test(css));
  ok('终端页签折行', /\.term-tabs\s*\{[^}]*flex-wrap\s*:\s*wrap/.test(css));
  ok('Bot 配置页签折行', /\.config-tabs\s*\{[^}]*flex-wrap\s*:\s*wrap/.test(css));
}

/* ---------------- 4. 窄屏下容易消失的几处 ---------------- */
console.log('\n[4] 窄屏溢出高发区已加固');
{
  ok('hero 正文可收缩（min-width:0，否则会被 overflow:hidden 裁掉）',
    /\.hero-body\s*\{[^}]*min-width\s*:\s*0/.test(css));
  ok('英雄卡右侧吉祥物在窄屏隐藏（原来那一档永远打不到）',
    /@media\s*\(max-width:\s*820px\)/.test(css) && /\.hero-art\s*\{\s*display\s*:\s*none/.test(css));
  ok('Bot 卡片网格不会因最小列宽 330px 溢出',
    /minmax\(min\(330px,\s*100%\),\s*1fr\)/.test(css));
  ok('窄弹窗有 max-width 兜底', /\.modal\.narrow\s*\{[^}]*max-width/.test(css));
  ok('窄屏时抽屉里的两列改单列',
    /@media\s*\(max-width:\s*820px\)[\s\S]*?\.kv\s*\{[^}]*grid-template-columns\s*:\s*1fr/.test(css));
  ok('窄屏时配置页头改为可换行（保存按钮不会被挤出）',
    /@media\s*\(max-width:\s*820px\)[\s\S]*?\.config-head\s*\{[^}]*grid-template-columns/.test(css));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===`);
if (failed) {
  console.log('\n失败项：');
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(failed ? 1 : 0);
