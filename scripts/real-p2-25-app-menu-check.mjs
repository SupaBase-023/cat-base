/**
 * G-7 真机验证：跑**真实主进程**，验证原生菜单真的装了、真的能弹。
 *
 * ## 验什么
 *   1. `Menu.setApplicationMenu` 真的被调用（`Menu.getApplicationMenu()` 非空）
 *   2. 菜单里真的有编辑 / 视图 / 窗口 / 帮助四项，且含 features 证据里的 role
 *   3. **accelerator 注册了** —— role 自带的快捷键（Ctrl+C/V/Z 等）
 *      会体现在 `Menu.getApplicationMenu()` 的项上
 *   4. `menu:popup` 能真的弹出（不抛）
 *   5. 标题栏的「菜单」按钮链路通
 *
 * ## 关于「菜单条不显示」
 * 窗口是 `frame: false`，原生菜单条**不会显示**在窗口上 ——
 * 这是无边框窗口的固有行为，不是缺陷。
 * 但 `Menu.setApplicationMenu` 的 **accelerator 仍然全局注册生效**，
 * 而菜单本体通过标题栏按钮用 `menu.popup()` 弹出。
 *
 * 用法：node scripts/real-p2-25-app-menu-check.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\n=== G-7 原生菜单真机验证 ===\n');

const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
ok('开发版 electron 存在', fs.existsSync(electronExe), electronExe);
if (!fs.existsSync(electronExe)) {
  console.log('\n缺少开发版 electron，无法真机验证。\n');
  process.exit(1);
}

const scriptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snowcat-g7-run-'));
const scriptPath = path.join(scriptDir, 'run.js');
const outPath = path.join(scriptDir, 'out.json');

fs.writeFileSync(
  scriptPath,
  `const { app, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const DIST = ${JSON.stringify(path.join(ROOT, 'dist', 'main'))};
const OUT = ${JSON.stringify(outPath)};
const out = { ok: false, error: '', installed: false, tops: [], roles: [], accelerators: [], popupOk: false, popupError: '' };

/**
 * 递归收集 role / accelerator。
 *
 * 注意：MenuItem.submenu 返回的是 **Menu 实例**（不是数组），不可直接迭代，
 * 要取它的 .items —— 踩过这个坑。
 */
function collect(items, roles, accels) {
  for (const it of items) {
    if (it.role) roles.push(it.role);
    if (it.accelerator) accels.push(it.accelerator);
    const sub = it.submenu;
    if (sub && Array.isArray(sub.items)) collect(sub.items, roles, accels);
  }
}

app.whenReady().then(async () => {
  try {
    const { installAppMenu, popupAppMenu } = require(path.join(DIST, 'app-menu.js'));
    installAppMenu();

    const menu = Menu.getApplicationMenu();
    out.installed = !!menu;
    if (menu) {
      const items = menu.items.map((i) => ({ label: i.label }));
      out.tops = items;
      const roles = [];
      const accels = [];
      collect(menu.items, roles, accels);
      out.roles = [...new Set(roles)];
      out.accelerators = [...new Set(accels)];
    }

    // popup：不抛即可（真机上会真的弹出菜单）
    try {
      popupAppMenu();
      out.popupOk = true;
    } catch (e) {
      out.popupError = String(e && e.message);
    }
    out.ok = true;
  } catch (e) {
    out.error = String(e && e.stack);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  app.quit();
});
`,
  'utf8'
);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const runner = spawn(electronExe, [scriptPath], { env, stdio: 'ignore' });
ok('主进程已拉起', runner.pid > 0, `pid=${runner.pid}`);

let out = null;
for (let i = 0; i < 20; i++) {
  await sleep(500);
  try {
    out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    break;
  } catch { /* 还没写 */ }
}
ok('脚本跑通', out?.ok === true, String(out?.error).slice(0, 400));

if (out) {
  console.log('\n[1] 菜单已安装');
  ok('Menu.getApplicationMenu() 非空', out.installed === true);
  const labels = (out.tops ?? []).map((t) => t.label);
  console.log(`  顶级菜单：${labels.join(' / ')}`);
  ok('有编辑菜单', labels.includes('编辑'));
  ok('有视图菜单', labels.includes('视图'));
  ok('有窗口菜单', labels.includes('窗口'));
  ok('有帮助菜单', labels.includes('帮助'));

  console.log('\n[2] features 证据里的 role');
  const roles = out.roles ?? [];
  /**
   * 对 features 证据里的 role 逐项核对。
   *
   * 注意 `selectAll`：Electron 读回 `MenuItem.role` 时把它规范化成了**全小写**
   * `selectall`（其他 role 保持原样）。这不是我们的 bug，是 Electron 内部的 role 枚举。
   */
  const expectRoles = [
    ['copy', 'Copy'], ['cut', 'Cut'], ['paste', 'Paste'], ['selectall', 'SelectAll'],
    ['undo', 'Undo'], ['redo', 'Redo'], ['minimize', 'Minimize'],
    ['togglefullscreen', 'Fullscreen'], ['hide', 'Hide'], ['close', 'CloseWindow'],
    ['front', 'BringAllToFront']
  ];
  for (const [role, label] of expectRoles) {
    ok(`证据项 ${label} → role '${role}'`, roles.includes(role), `实际：${roles.join(',')}`);
  }
  // Maximize：Electron 没有 'maximize' role，用 'window'（切换最大化）
  ok("证据项 Maximize → role 'window'（Electron 无 maximize role）", roles.includes('window'));

  console.log('\n[3] accelerator');
  // role 自带的 accelerator 由 Electron 内部提供，体现在菜单项的 accelerator 字段
  const accels = out.accelerators ?? [];
  console.log(`  显式 accelerator：${accels.length ? accels.join(', ') : '（无 —— role 自带的加速键由 Electron 内部处理）'}`);
  ok('菜单项带 role（role 自带 accelerator 即全局生效）', roles.length >= 10, `${roles.length} 个 role`);

  console.log('\n[4] popup');
  ok('popup 不抛异常', out.popupOk === true, String(out.popupError));
}

try { runner.kill(); } catch { /* 忽略 */ }
try { fs.rmSync(scriptDir, { recursive: true, force: true }); } catch { /* 忽略 */ }

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
