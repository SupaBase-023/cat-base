/**
 * R3 差距清单 P1/P2 批次的审计脚本（G-5 / G-6 / G-8 / G-10 / G-11 + B1）。
 *
 * ## 为什么用静态核对而不是运行时断言
 * 这批改动大多是**样式与界面行为**（Toast 位置、模态尺寸、日志列宽、
 * 窗口材质、内置 Profile 只读）。渲染层样式无法在纯 node 下断言，
 * 所以这里做**源码级静态核对** —— 每一项都指向具体文件与具体属性，
 * 改动会被看见，回退也会被看见。
 *
 * 用法：node scripts/audit-p2-24-r3-polish.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

console.log('\n=== R3 打磨批次审计（G-5/G-6/G-8/G-10/G-11）===\n');

/* ---------------- G-5：Toast 规范 ---------------- */
console.log('[G-5] Toast：底部居中 / 最多 1 条 / 3s·错误 5s');
{
  const app = read('src/renderer/App.tsx');
  const css = read('src/renderer/styles.css');
  ok('入队只保留最新一条（最多 1 条）', /setToasts\(\[\{ id, text, kind \}\]\)/.test(app));
  ok('按类型定时：普通 3000ms', /kind === 'err' \? 5000 : 3000/.test(app));
  ok('错误 5000ms', /kind === 'err' \? 5000/.test(app));
  ok('不再是固定的 3600ms', !/3600/.test(app));

  const toasts = css.match(/\.toasts\s*\{([^}]*)\}/);
  ok('样式里有 .toasts 块', !!toasts);
  const body = toasts?.[1] ?? '';
  ok('底部居中：left 50% + translateX(-50%)', /left:\s*50%/.test(body) && /translateX\(-50%\)/.test(body));
  ok('不再靠右（去掉 right:20px）', !/right:\s*20px/.test(body));
  ok('仍有 bottom 定位', /bottom:\s*20px/.test(body));
  ok('加了 align-items:center（居中排列）', /align-items:\s*center/.test(body));
}

/* ---------------- G-6：模态固定宽度 ---------------- */
console.log('\n[G-6] 选号模态 480×360 / 设置模态 560px');
{
  const css = read('src/renderer/styles.css');
  const modal = css.match(/\.modal\s*\{([^}]*)\}/);
  ok('有 .modal 块', !!modal);
  ok('设置模态宽 560px', /width:\s*560px/.test(modal?.[1] ?? ''), (modal?.[1] ?? '').slice(0, 80));
  ok('不再是 540px', !/width:\s*540px/.test(modal?.[1] ?? ''));
  ok('有 .modal.narrow（选号模态）', /\.modal\.narrow\s*\{/.test(css));
  const narrow = css.match(/\.modal\.narrow\s*\{([^}]*)\}/);
  ok('选号模态宽 480px', /width:\s*480px/.test(narrow?.[1] ?? ''));
  ok('选号模态高 360px', /height:\s*360px/.test(narrow?.[1] ?? ''));
  ok('narrow 内部可滚动', /\.modal\.narrow \.modal-body\s*\{[^}]*overflow:\s*auto/.test(css));
}

/* ---------------- G-8：Mica 窗口材质 ---------------- */
console.log('\n[G-8] Windows 11 Mica 材质');
{
  const wm = read('src/main/window-manager.ts');
  ok('有 Windows 11 判定（build >= 22000）', /22000/.test(wm));
  ok('判定函数存在', /function supportsMica\(\)/.test(wm));
  ok('只在 win32 上启用', /process\.platform !== 'win32'/.test(wm));
  ok('构造时传 backgroundMaterial: mica', /backgroundMaterial:\s*'mica'/.test(wm));
  ok('配 visualEffectState: active', /visualEffectState:\s*'active'/.test(wm));
  ok('材质生效前设透明底色', /setBackgroundColor\('#00000000'\)/.test(wm));
  // 注释里提到历史色值是合理的（记录变更），只看代码里不再用它
  ok('代码里不再用 Mecha HUD 底色 #1B1F22', !/backgroundColor:\s*'#1B1F22'/.test(wm));
  ok('底色改成我们体系的深色底 #0e1a22', /backgroundColor:\s*'#0e1a22'/.test(wm));

  // 我们的深色底必须与 CSS 变量一致
  const css = read('src/renderer/styles.css');
  const dark = css.match(/\[data-theme='dark'\]\s*\{([^}]*)\}/);
  ok('与 CSS 的 --bg 一致', /--bg:\s*#0e1a22/.test(dark?.[1] ?? ''));
}

/* ---------------- G-10：内置 Profile 只读 ---------------- */
console.log('\n[G-10] 内置 Profile 只读');
{
  const cfg = read('src/main/config.ts');
  const modal = read('src/renderer/components/ProfileManagerModal.tsx');
  ok('主进程 updateProfile 拦内置', /updateProfile[\s\S]{0,300}builtin[\s\S]{0,200}return clone\(\)/.test(cfg));
  ok('主进程 removeProfile 拦内置', /removeProfile[\s\S]{0,200}builtin[\s\S]{0,120}return clone\(\)/.test(cfg));
  ok('渲染层重命名按钮对 builtin 禁用', /disabled=\{p\.builtin\}/.test(modal));
  ok('渲染层删除按钮对 builtin 禁用', /disabled=\{p\.builtin \|\| profiles\.length <= 1\}/.test(modal));
  ok('复制按钮仍可用（可复制为自定义）', /onDuplicate\(p\.key\)/.test(modal));
  ok('有 title 说明为什么禁用', /内置预设不可重命名/.test(modal) && /内置预设不可删除/.test(modal));
}

/* ---------------- G-11：日志区三列 Grid ---------------- */
console.log('\n[G-11] 日志区三列 Grid');
{
  const css = read('src/renderer/styles.css');
  const panel = read('src/renderer/components/LogPanel.tsx');
  ok('行 DOM 是三段式（时间/等级/正文）',
    /className="log-time"/.test(panel) && /log-level/.test(panel) && /className="log-text"/.test(panel));
  const row = css.match(/\.log-row\s*\{([^}]*)\}/);
  ok('有 .log-row 样式', !!row);
  ok('用 grid 布局', /display:\s*grid/.test(row?.[1] ?? ''));
  ok('三列：64px / 52px / flex', /grid-template-columns:\s*64px 52px minmax\(0, 1fr\)/.test(row?.[1] ?? ''));
  ok('WARN 行着色', /\.log-row\.lvl-WARN/.test(css));
  ok('ERROR 行着色', /\.log-row\.lvl-ERROR/.test(css));
  ok('只有异常行着色（INFO 不着色）', !/\.log-row\.lvl-INFO/.test(css));
  ok('正文用 overflow-wrap 防长行撑破', /overflow-wrap:\s*anywhere/.test(css));
}

/* ---------------- B1：14 页快捷入口 ---------------- */
console.log('\n[B1] 14 页快捷入口');
{
  const webui = await import(pathToFileURL(path.join(ROOT, 'dist', 'main', 'webui.js')).href);
  const shortcuts = webui.webuiRouteShortcuts();
  ok('14 条快捷入口', shortcuts.length === 14, `${shortcuts.length}`);
  ok('与 features §1.A 的 14 路由一致',
    JSON.stringify(shortcuts.map((s) => s.route).sort()) ===
    JSON.stringify(['/', '/network', '/config', '/logs', '/debug/http', '/debug/ws', '/file_manager',
      '/terminal', '/plugins', '/plugin_store', '/extension', '/about', '/qq_login', '/web_login'].sort()));
  ok('每条有中文名', shortcuts.every((s) => s.label && !/^\//.test(s.label)));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
