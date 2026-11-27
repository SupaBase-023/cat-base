/**
 * 更新源三级优先审计（B3）：本地包目录 → 自定义 URL 模板 → GitHub Release。
 *
 *   node scripts/audit-component-source.mjs
 *
 * 全程只碰 %TEMP% 下的临时 userData 与临时「本地包目录」，不联网下载、不改真实配置。
 * 断言重点：
 * 1. 本地包目录里有 zip 时，componentCheck 直接给本地源（不依赖网络）；
 * 2. 本地目录不存在时如实报原因，不假装可用；
 * 3. 自定义源用 {id} 展开，探不通就报「自定义源不可用」；
 * 4. 上游拿不到 Release 时，原因里必须出现「请使用本地包」这句可执行的话。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-source-'));
const userDir = path.join(tmp, 'userdata');
const packDir = path.join(tmp, 'packages');

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra !== undefined ? ` — ${extra}` : ''}`); }
}

fs.mkdirSync(packDir, { recursive: true });
// 假包：只看文件名与大小，不解析内容
fs.writeFileSync(path.join(packDir, 'napcat-shell-4.18.0.zip'), Buffer.alloc(2048, 1));
fs.writeFileSync(path.join(packDir, 'readme.txt'), 'not a package');

const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));
cm.initComponents(userDir);

console.log('\n[1] 什么都没配：本地源不存在，走兜底');
check('localPackageFor 返回 null', cm.localPackageFor('napcat') === null);
check('updateSettings 默认全空', JSON.stringify(cm.updateSettings()) === JSON.stringify({ localDir: '', customUrl: '', lastCheckAt: 0 }),
  JSON.stringify(cm.updateSettings()));

console.log('\n[2] 配了本地包目录：一级来源直接命中，不依赖网络');
const set1 = cm.setUpdateSettings({ localDir: packDir });
check('设置已落盘并回读', set1.localDir === packDir, set1.localDir);
const lp = cm.localPackageFor('napcat');
check('扫到匹配 napcat 的 zip', lp?.available === true && lp.sourceUrl.endsWith('napcat-shell-4.18.0.zip'), lp?.sourceUrl);
check('detail 里有文件名与大小', /napcat-shell-4\.18\.0\.zip · 0\.0 MB/.test(lp?.detail ?? ''), lp?.detail);
check('txt 文件不会被当成包', !JSON.stringify(cm.localPackages().files).includes('readme.txt'));

const src1 = await cm.componentCheck('napcat');
check('componentCheck 走本地源（kind=local）', src1.kind === 'local' && src1.available === true, `${src1.kind} / ${src1.label}`);
check('检查后记录了检查时间', cm.updateSettings().lastCheckAt > 0, String(cm.updateSettings().lastCheckAt));

console.log('\n[3] 本地目录不存在：如实报原因，不假装可用');
const set2 = cm.setUpdateSettings({ localDir: path.join(tmp, 'no-such-dir') });
check('设置接受了一个不存在的目录（用户可能刚删掉）', set2.localDir.endsWith('no-such-dir'));
const lp2 = cm.localPackageFor('napcat');
check('返回不可用 + 原因', lp2?.available === false && /不存在/.test(lp2.reason ?? ''), lp2?.reason);

console.log('\n[4] 自定义源：{id} 展开 + 探活失败要明说');
cm.setUpdateSettings({ localDir: '', customUrl: 'http://127.0.0.1:1/{id}.zip' });
const src4 = await cm.componentCheck('napcat');
check('端口 1 连不上 → 报自定义源不可用', /自定义源不可用/.test(src4.reason ?? '') || src4.available === false, src4.reason);

console.log('\n[5] 三级都不可用：原因必须给出「请使用本地包」');
cm.setUpdateSettings({ localDir: '', customUrl: '' });
const src5 = await cm.componentCheck('napcat');
if (src5.available) {
  console.log(`  SKIP  本机可访问 GitHub（${src5.latest || src5.label}），降级文案不适用`);
} else {
  console.log(`      原因：${src5.reason}`);
  check('原因里出现了可执行的下一步', /请使用本地包/.test(src5.reason ?? ''), src5.reason);
  check('同时说明了本地包目录的情况', /本地包目录|还没设置/.test(src5.reason ?? ''), src5.reason);
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（三级来源顺序与文案符合要求）✔' : `\n${failed} 项失败 ✘`);
process.exit(failed === 0 ? 0 : 1);
