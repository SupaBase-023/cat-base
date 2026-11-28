/**
 * P2-0-7 审计：SnowCat 源码包源（GitHub zipball → 运行时目录）。
 *
 *   node scripts/audit-p20-snowcat-source.mjs
 *
 * 全程在临时目录里构造假的源码包，不碰 Q:\ 与 %APPDATA%，也不联网（联网段可选且失败不算错）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');
const require = Module.createRequire(import.meta.url);

let failed = 0;
function check(label, cond, extra) {
  if (cond) console.log(`  PASS  ${label}`);
  else { failed++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-p207-'));
const userDir = path.join(tmp, 'userdata');
const runtimeRoot = path.join(tmp, 'runtime');
fs.mkdirSync(runtimeRoot, { recursive: true });

const src = require(path.join(project, 'dist', 'main', 'snowcat-source.js'));
const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));

/** 造一个假的 SnowCat 源码包（结构和真仓库一致：产物在 release-tools/ 里）。 */
function makeSourcePkg(withPayload = true) {
  const pkg = path.join(tmp, `pkg-${withPayload ? 'ok' : 'bad'}-${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'LICENSE'), 'Limited Redistribution License for NapCat\n', 'utf8');
  fs.writeFileSync(path.join(pkg, 'README.md'), '# SnowCat\n', 'utf8');
  fs.mkdirSync(path.join(pkg, 'packages', 'snowcat-webui-frontend'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'packages', 'snowcat-webui-frontend', 'app.tsx'), '// 前端源码，不该被铺进运行时\n', 'utf8');
  if (withPayload) {
    const build = path.join(pkg, 'release-tools', 'build');
    fs.mkdirSync(build, { recursive: true });
    fs.writeFileSync(path.join(build, 'winmm-v8.dll'), 'WINMM-PLACEHOLDER', 'utf8');
    fs.writeFileSync(path.join(build, 'snowcat-boot.js'), '// boot', 'utf8');
    fs.writeFileSync(path.join(build, 'napcat.mjs'), '// kernel bundle', 'utf8');
    fs.writeFileSync(path.join(build, 'snowcat-run.ps1'), '# run', 'utf8');
    const webui = path.join(pkg, 'release-tools', 'webui-static');
    fs.mkdirSync(path.join(webui, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(webui, 'index.html'), '<html>webui</html>', 'utf8');
    fs.writeFileSync(path.join(webui, 'assets', 'index-abc.js'), '// asset', 'utf8');
    fs.writeFileSync(path.join(pkg, 'release-tools', 'snowcat-launch.ps1'), '# launch', 'utf8');
  }
  return pkg;
}

console.log('\n[A] 产物映射表');
{
  const by = (from) => src.SNOWCAT_PAYLOAD.find((p) => p.from === from);
  check('winmm-v8.dll 落地后改名成 winmm.dll（QQ 侧加载同名 DLL）',
    by('release-tools/build/winmm-v8.dll')?.to === 'winmm.dll');
  check('snowcat-boot.js 原名落地',
    by('release-tools/build/snowcat-boot.js')?.to === 'snowcat-boot.js');
  check('napcat.mjs 原名落地',
    by('release-tools/build/napcat.mjs')?.to === 'napcat.mjs');
  check('webui-static 整体铺成 static/',
    by('release-tools/webui-static')?.to === 'static' && by('release-tools/webui-static')?.isDir === true);
  check('四个必需项都标了 required',
    ['release-tools/build/winmm-v8.dll', 'release-tools/build/snowcat-boot.js',
      'release-tools/build/napcat.mjs', 'release-tools/webui-static']
      .every((f) => by(f)?.required === true));
  check('LICENSE 会被复制（再分发必须附完整许可文本）',
    by('LICENSE')?.to === 'LICENSE-SnowCat.txt');
  check('许可摘要说明了「非商用」与「不打包进安装包」',
    /商业/.test(src.SNOWCAT_LICENSE_NOTE) && /打进/.test(src.SNOWCAT_LICENSE_NOTE),
    src.SNOWCAT_LICENSE_NOTE);
}

console.log('\n[B] 解析源码包');
{
  const pkg = makeSourcePkg(true);
  const plan = src.resolveSnowcatPayload(pkg);
  check('必需文件一个不缺', plan.missing.length === 0, plan.missing.join('、'));
  check('映射到的文件数 ≥ 5', plan.files.length >= 5, String(plan.files.length));

  const bad = makeSourcePkg(false);
  const planBad = src.resolveSnowcatPayload(bad);
  check('缺 release-tools 时能报出缺什么',
    planBad.missing.length === 4 && planBad.missing.some((m) => m.includes('napcat.mjs')),
    planBad.missing.join('、'));
}

console.log('\n[C] 端到端安装（走组件管理器）');
cm.initComponents(userDir);
{
  const pkg = makeSourcePkg(true);
  // 先放一个旧的 winmm.dll，验证「覆盖前会备份」
  fs.writeFileSync(path.join(runtimeRoot, 'winmm.dll'), 'OLD-WINMM', 'utf8');

  const r = await cm.installComponent({
    componentId: 'snowcat',
    source: { kind: 'folder', path: pkg },
    runtimeRoot
  }, () => undefined);

  check('安装成功', r.ok === true, r.reason);
  check('winmm.dll 落地（内容是成品件，不是旧文件）',
    fs.readFileSync(path.join(runtimeRoot, 'winmm.dll'), 'utf8') === 'WINMM-PLACEHOLDER');
  check('snowcat-boot.js 落地', fs.existsSync(path.join(runtimeRoot, 'snowcat-boot.js')));
  check('napcat.mjs 落地', fs.existsSync(path.join(runtimeRoot, 'napcat.mjs')));
  check('WebUI 静态资源铺成 static/（含子目录）',
    fs.existsSync(path.join(runtimeRoot, 'static', 'index.html'))
    && fs.existsSync(path.join(runtimeRoot, 'static', 'assets', 'index-abc.js')));
  check('LICENSE 被复制到运行时目录', fs.existsSync(path.join(runtimeRoot, 'LICENSE-SnowCat.txt')));
  check('辅助脚本铺到 tools/', fs.existsSync(path.join(runtimeRoot, 'tools', 'snowcat-launch.ps1')));
  check('**没有**把 release-tools/ 整个目录铺进去（只要成品件）',
    !fs.existsSync(path.join(runtimeRoot, 'release-tools')));
  check('**没有**把仓库源码（packages/）铺进去',
    !fs.existsSync(path.join(runtimeRoot, 'packages')));
  check('旧的 winmm.dll 被备份到备份目录',
    Boolean(r.backupDir) && fs.existsSync(path.join(r.backupDir, 'winmm.dll'))
    && fs.readFileSync(path.join(r.backupDir, 'winmm.dll'), 'utf8') === 'OLD-WINMM',
    r.backupDir ?? '(无)');
}

console.log('\n[D] 装了但源码包不对时，要说清楚而不是装一半');
{
  const badRoot = path.join(tmp, 'runtime-bad');
  fs.mkdirSync(badRoot, { recursive: true });
  const pkg = makeSourcePkg(false);
  const r = await cm.installComponent({
    componentId: 'snowcat', source: { kind: 'folder', path: pkg }, runtimeRoot: badRoot
  }, () => undefined);
  check('明确失败', r.ok === false);
  check('原因里说清「不是 SnowCat 源码包」并列出缺什么',
    /不是 SnowCat 源码包/.test(r.reason ?? '') && /napcat\.mjs/.test(r.reason ?? ''), r.reason);
  check('失败时没有往运行时目录里写任何东西',
    fs.readdirSync(badRoot).length === 0, fs.readdirSync(badRoot).join('、'));
}

console.log('\n[E] 按文件取（比整包 zipball 快）——文件清单是纯函数，可离线验证');
{
  const tree = [
    { path: 'LICENSE', size: 100, type: 'blob' },
    { path: 'README.md', size: 200, type: 'blob' },
    { path: 'packages/snowcat-webui-frontend/src/App.tsx', size: 3000, type: 'blob' },
    { path: 'release-tools/build/winmm-v8.dll', size: 171008, type: 'blob' },
    { path: 'release-tools/build/snowcat-boot.js', size: 1465, type: 'blob' },
    { path: 'release-tools/build/napcat.mjs', size: 3254827, type: 'blob' },
    { path: 'release-tools/build/snowcat-run.ps1', size: 6533, type: 'blob' },
    { path: 'release-tools/build/winmm-v8.c', size: 17004, type: 'blob' },
    { path: 'release-tools/webui-static/index.html', size: 1513, type: 'blob' },
    { path: 'release-tools/webui-static/assets/index-abc.js', size: 69376, type: 'blob' },
    { path: 'release-tools/webui-static/fonts/AaCute.woff', size: 298512, type: 'blob' },
    { path: 'release-tools/snowcat-launch.ps1', size: 9003, type: 'blob' }
  ];
  const plan = src.planRepoFiles(tree);
  check('必选的三个成品件都在清单里',
    ['release-tools/build/winmm-v8.dll', 'release-tools/build/snowcat-boot.js', 'release-tools/build/napcat.mjs']
      .every((f) => plan.files.includes(f)), plan.files.join('、'));
  check('webui-static 目录被展开成一个个文件',
    plan.files.includes('release-tools/webui-static/index.html')
    && plan.files.includes('release-tools/webui-static/assets/index-abc.js')
    && plan.files.includes('release-tools/webui-static/fonts/AaCute.woff'));
  check('LICENSE 也在清单里（要附完整许可文本）', plan.files.includes('LICENSE'));
  check('**不**包含仓库源码（packages/）',
    !plan.files.some((f) => f.startsWith('packages/')));
  check('**不**包含 .c 源码等无关文件',
    !plan.files.some((f) => f.endsWith('.c')));
  check('总大小统计正确（只算清单里的文件）',
    plan.totalBytes === 171008 + 1465 + 3254827 + 6533 + 1513 + 69376 + 298512 + 100 + 9003,
    String(plan.totalBytes));
  check('清单比整包小得多（按文件取的意义）',
    plan.totalBytes < 4 * 1024 * 1024, `${(plan.totalBytes / 1048576).toFixed(1)} MB`);
}

console.log('\n[F] 联网探测源码包源（失败只记 INFO，不算错）');
{
  const s = await src.snowcatGithubSource();
  if (s.available) {
    check('源码包源可用', true);
    check('指向 codeload 的 zipball', /codeload\.github\.com/.test(s.sourceUrl ?? ''), s.sourceUrl);
    check('标明了来源仓库', /GitHub 源码包/.test(s.label), s.label);
    check('附带了许可提示', /许可|商用/.test(s.reason ?? ''), s.reason);
    check('zipball 地址指向真实仓库',
      /LightSofa\/SnowCat|Fuduji95\/SnowCatQQ95/.test(s.sourceUrl ?? ''), s.sourceUrl);
  } else {
    console.log(`  INFO  探测不可用（网络问题，不计入失败）：${s.reason}`);
  }

  const repoSrc = await src.snowcatRepoSource();
  if (repoSrc.available) {
    check('按文件取可用', true);
    check('按文件取带上了仓库信息（owner/repo/branch）',
      Boolean(repoSrc.repo?.owner && repoSrc.repo?.repo && repoSrc.repo?.branch), JSON.stringify(repoSrc.repo));
  } else {
    check('按文件取不可用时给出可读原因',
      Boolean(repoSrc.reason) && repoSrc.reason.length > 10, repoSrc.reason);
    check('不可用时说清是 raw 域名不通', /raw/.test(repoSrc.reason ?? ''), repoSrc.reason);
    check('并说明已降级到整包 zipball',
      /zipball|codeload/.test(repoSrc.reason ?? ''), repoSrc.reason);
  }

  // 组件管理器最终一定要给出一个可用的 SnowCat 来源（两条路至少通一条）
  cm.initComponents(path.join(tmp, 'userdata-src'));
  const picked = await cm.componentCheck('snowcat');
  check('组件管理器能选出一个可用的 SnowCat 来源', picked.available === true, picked.reason);
  check('选中的来源带下载地址或仓库信息',
    Boolean(picked.sourceUrl || picked.repo), JSON.stringify({ url: picked.sourceUrl, repo: picked.repo }));
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（P2-0-7 SnowCat 源码包源成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
