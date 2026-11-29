/**
 * P2-0-8 审计：QQ 便携化（官方安装包 → 便携运行时）。
 *
 *   node scripts/audit-p20-qq-portable.mjs
 *
 * 离线可验的部分都在这里；真实解包（要 300MB 安装包）放在
 * `scripts/real-qq-portable-check.mjs` 里单独跑。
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nb-audit-p208-'));
const qp = require(path.join(project, 'dist', 'main', 'qq-portable.js'));

console.log('\n[A] 7-Zip 依赖');
{
  const seven = qp.findSevenZip();
  if (seven) {
    check('找到 7z.exe', true);
    check('读到了版本号', Boolean(seven.version), seven.version);
  } else {
    check('没找到 7z.exe 时如实返回 null', seven === null);
  }
  const hint = qp.sevenZipHint();
  check('没装 7-Zip 时给出可执行的安装指引（不是只丢错误码）',
    /7-Zip/.test(hint) && /winget|7-zip\.org/.test(hint), hint);
}

console.log('\n[B] 便携化的失败路径要说人话');
{
  const r1 = await qp.makePortableQQ(path.join(tmp, 'nope.exe'), path.join(tmp, 'out'));
  check('安装包不存在 → 明确失败', r1.ok === false && /不存在/.test(r1.reason ?? ''), r1.reason);

  // 造一个不是 QQ 安装包的文件：7z 能解，但里面没有 QQ.exe
  const fake = path.join(tmp, 'fake.exe');
  fs.writeFileSync(fake, 'not a real installer', 'utf8');
  const r2 = await qp.makePortableQQ(fake, path.join(tmp, 'out2'));
  check('解包不出 QQ.exe → 明确失败', r2.ok === false, r2.reason ?? '(意外成功)');
  check('失败原因指明是「解包失败」或「没找到 QQ.exe」（二者都是诚实的失败）',
    /QQ\.exe/.test(r2.reason ?? '') || /解包失败/.test(r2.reason ?? ''), r2.reason);
}

console.log('\n[C] 官方版本信息（联网，失败只记 INFO）');
{
  try {
    const info = await qp.fetchQqOfficialInfo();
    check('取到官方版本号', Boolean(info.version), info.version);
    check('取到官方 x64 直链', /qqdl\.gtimg\.cn/.test(info.x64Url), info.x64Url);
    check('直链文件名带版本号', /QQ_\d+\.\d+\.\d+_/.test(info.x64Url), info.x64Url);
  } catch (e) {
    console.log(`  INFO  取官方信息失败（网络问题，不计入失败）：${e.message}`);
  }
}

console.log('\n[D] 社区镜像资产（联网，失败只记 INFO）');
{
  try {
    const assets = await qp.fetchQqMirrorAssets();
    if (assets.length === 0) {
      console.log('  INFO  镜像里没有匹配的 Windows x64 安装包（不计失败）');
    } else {
      check('取到镜像安装包', assets.length > 0, String(assets.length));
      check('文件名是官方命名格式', /^QQ_[\d.]+_\d+_x64_01\.exe$/i.test(assets[0].name), assets[0].name);
      check('下载地址指向 GitHub release 资产', /github\.com|release-assets/.test(assets[0].url), assets[0].url);
    }
  } catch (e) {
    console.log(`  INFO  取镜像列表失败（网络问题，不计入失败）：${e.message}`);
  }
}

console.log('\n[E] winget 官方通道（官方 CDN 对普通脚本请求 403，winget 能下）');
{
  const hasWinget = await qp.wingetAvailable();
  if (hasWinget) {
    check('winget 可用', true);
    const v = await qp.wingetQqVersion();
    check('取到 winget 上的 QQ 版本号', /^\d+\.\d+\.\d+\.\d+$/.test(v), v);
  } else {
    console.log('  INFO  本机没有 winget（该通道不可用，不计入失败）');
  }
}

console.log('\n[F] 组件管理器给「QQ 便携运行时」选出来源');
{
  const cm = require(path.join(project, 'dist', 'main', 'component-manager.js'));
  cm.initComponents(path.join(tmp, 'userdata-qq'));
  const src = await cm.componentCheck('qq-portable');
  check('能选出一个来源', Boolean(src), 'undefined');
  if (src.available) {
    check('来源可用', src.available === true, src.reason);
    check('来源带 kind 与说明', Boolean(src.kind) && Boolean(src.detail), `${src.kind} / ${src.detail}`);
    check('说明了官方版本信息', /官方/.test(src.reason ?? ''), src.reason);
  } else {
    console.log(`  INFO  来源不可用（网络/环境问题，不计入失败）：${src.reason}`);
  }
}

console.log(`\n临时目录：${tmp}`);
console.log(failed === 0 ? '\n全部通过（P2-0-8 QQ 便携化契约成立）✔' : `\n${failed} 项失败 ✘`);
process.exitCode = failed === 0 ? 0 : 1;
