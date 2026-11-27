/**
 * P0 审计：内嵌终端 + OneBot 调试台 的「三件套契约一致性」。
 *
 *   node scripts/audit-terminal-debug.mjs
 *
 * 为什么不做运行时断言：terminal.ts / debug-console.ts 依赖 Electron（app.getPath / bots 初始化），
 * 纯 node 环境无法 require。因此这里聚焦最该防回归、且能脱离 Electron 验证的契约：
 *   1. preload 暴露的 terminal:* / onebot:* channel，在 ipc.ts 里必须有对应的 ipcMain.handle（防止「改了 preload 忘了注册」）；
 *   2. types.ts 的 ShellApi 新方法，与 preload/index.ts 的实现一一对应（防止「接口声明了没实现」）；
 *   3. ONEBOT_ACTIONS 无重复 action、参数字段 key 合法、无空字段。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const read = (p) => fs.readFileSync(path.join(project, p), 'utf8');

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra !== undefined ? ` — ${extra}` : ''}`); }
}

const preload = read('src/preload/index.ts');
const ipc = read('src/main/ipc.ts');
const types = read('src/shared/types.ts');
const debugConsole = read('src/main/debug-console.ts');

/* ---------- [1] preload 的 channel 必须都在 ipc 里注册 ---------- */
console.log('\n[1] preload 与 ipc 的 channel 对齐');
const channelRe = /invoke\('([a-z-]+:[a-zA-Z]+)'/g;
const preloadChannels = new Set();
let m;
while ((m = channelRe.exec(preload)) !== null) {
  // 只关心本次 P0 新增的 terminal / onebot 通道
  if (m[1].startsWith('terminal:') || m[1].startsWith('onebot:')) preloadChannels.add(m[1]);
}
const ipcHandles = new Set();
const handleRe = /ipcMain\.handle\('([^']+)'/g;
while ((m = handleRe.exec(ipc)) !== null) ipcHandles.add(m[1]);

for (const ch of preloadChannels) {
  check(`preload invoke('${ch}') 在 ipc 有 handler`, ipcHandles.has(ch), ch);
}

/* ---------- [2] types.ts ShellApi 新方法与 preload 实现对齐 ---------- */
console.log('\n[2] types.ts ShellApi 与 preload 方法对齐');
const apiMethodRe = /^\s{2}(terminal\w+|onebotDebug\w+|onTerminal\w+|onOnebotDebug\w+)\(/gm;
const typeMethods = new Set();
while ((m = apiMethodRe.exec(types)) !== null) typeMethods.add(m[1]);

for (const name of typeMethods) {
  const inPreload = new RegExp(`\\b${name}\\s*:`).test(preload);
  check(`ShellApi.${name} 在 preload 有实现`, inPreload, name);
}

// 反向：preload 里有的 terminal/onebot 方法，types 里也声明了
const preloadMethodRe = /^\s{2}(terminal\w+|onebotDebug\w+|onTerminal\w+|onOnebotDebug\w+)\s*:/gm;
const preloadMethods = new Set();
while ((m = preloadMethodRe.exec(preload)) !== null) preloadMethods.add(m[1]);
for (const name of preloadMethods) {
  check(`preload.${name} 在 types.ts ShellApi 有声明`, typeMethods.has(name), name);
}

/* ---------- [3] ONEBOT_ACTIONS 数据合法性 ---------- */
console.log('\n[3] ONEBOT_ACTIONS 定义合法');
const actionsBlock = debugConsole.match(/export const ONEBOT_ACTIONS[\s\S]*?\n\];/);
check('能找到 ONEBOT_ACTIONS 定义', Boolean(actionsBlock), '');
  const seenActions = new Set();
  if (actionsBlock) {
  const actionRe = /action:\s*'([a-z_]+)'/g;
  let a;
  while ((a = actionRe.exec(actionsBlock[0])) !== null) {
    if (seenActions.has(a[1])) check(`action 唯一性：${a[1]}`, false, '重复 action');
    seenActions.add(a[1]);
  }
  // 注意：字段 label（如「群号」「消息内容」）跨 action 复用是正常的，不做唯一性断言。
  check('action 数量合理（≥10 个常用接口）', seenActions.size >= 10, `${seenActions.size} 个`);
  // 参数字段 key 不能为空
  const fieldKeyRe = /key:\s*'([^']*)'/g;
  let f;
  while ((f = fieldKeyRe.exec(actionsBlock[0])) !== null) {
    if (f[1] === '') check('参数字段 key 非空', false, '空 key');
  }
}

console.log(`\n${failed === 0 ? '全部通过（P0 三件套契约一致）✔' : `${failed} 项失败 ✘`}`);
process.exit(failed === 0 ? 0 : 1);
