/**
 * 构建 MSI 安装包（R3 · G-9 阶段 ③）。
 *
 * ## 流程
 *   1. heat   ：采集生产目录 → harvest.wxs（文件清单自动生成，不手写每个 File）
 *   2. 改写   ：根目录组件挂到 INSTALLFOLDER；GUID 从 PUT-GUID-HERE 换成确定性 GUID
 *   3. candle ：.wxs（含 harvest）→ .wixobj
 *   4. light  ：.wixobj → .msi
 *
 * ## 为什么用 heat 而不是手写 File 清单
 * Electron 的运行时文件有 70+ 个，locales 还有 50 多个语言包 —— 手写既长又易漏，
 * 而且漏了就是「装上去跑不起来」。heat 自动采集，**漏不了**。
 *
 * ## 为什么 GUID 要换成确定性的
 * heat 产出的是 `Guid="PUT-GUID-HERE"`（编译期占位）。若每次构建都随机生成，
 * 同版本重打包会得到不同的组件 GUID → MSI 认为组件变了 → 升级链与修复行为都不稳。
 * 这里按 Component Id 派生确定性 GUID。
 *
 * ## 前置
 * - `node scripts/build-release-dir.mjs --label <tag>` 产出干净生产目录
 * - `node scripts/fetch-wix.mjs` 拿到 WiX 工具链（tools/wix/）
 * - 构建需管理员权限（写 Program Files + HKLM）
 *
 * 用法：node scripts/build-msi.mjs [--src <生产目录>] [--label <tag>] [--out <目录>]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const LABEL = argOf('--label', 'dev');
const SRC = path.resolve(argOf('--src', path.join(ROOT, 'release', `win-x64-${LABEL}`)));
const OUT = path.resolve(argOf('--out', path.join(ROOT, 'release', 'msi')));
const WIX = path.join(ROOT, 'tools', 'wix');
const ICON_DIR = path.join(ROOT, 'assets');

console.log('\n=== 构建 MSI 安装包（R3 · G-9 阶段 ③）===\n');

/* ------------------------------ 前置检查 ------------------------------ */
for (const [label, p] of [
  ['WiX 工具链', path.join(WIX, 'candle.exe')],
  ['生产目录', path.join(SRC, 'SnowCatQQ Desktop.exe')],
  ['app.asar', path.join(SRC, 'resources', 'app.asar')],
  ['图标', path.join(ICON_DIR, 'app-icon.ico')]
]) {
  if (!fs.existsSync(p)) {
    console.error(`  缺少${label}：${p}`);
    if (label === 'WiX 工具链') console.error('  → node scripts/fetch-wix.mjs');
    if (label === '生产目录' || label === 'app.asar') console.error(`  → node scripts/build-release-dir.mjs --label ${LABEL}`);
    process.exit(1);
  }
}

/* ------------------------------ 版本与 GUID ------------------------------ */
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;

/** 确定性 GUID：SHA-256 前 16 字节，置 version 4 / variant 位。 */
function deterministicGuid(seed) {
  const b = Buffer.from(crypto.createHash('sha256').update(seed).digest().subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** UpgradeCode 固定不变 —— 跨版本构成升级链的依据。 */
const UPGRADE_CODE = deterministicGuid('snowcatqq-desktop::upgrade');
/** ProductCode 按版本派生 —— 同版本永远同一个。 */
const PRODUCT_CODE = deterministicGuid(`snowcatqq-desktop::product::${VERSION}`);

console.log(`  版本        : ${VERSION}`);
console.log(`  ProductCode : ${PRODUCT_CODE}`);
console.log(`  UpgradeCode : ${UPGRADE_CODE}  （固定，跨版本构成升级链）`);
console.log(`  生产目录    : ${SRC}`);

const work = path.join(ROOT, 'release', `msi-build-${LABEL}-${Date.now()}`);
fs.mkdirSync(work, { recursive: true });

/* ------------------------------ 1. heat 采集 ------------------------------ */
console.log('\n  [1/4] heat：采集生产目录 → harvest.wxs');
const harvestPath = path.join(work, 'harvest.wxs');
try {
  execFileSync(
    path.join(WIX, 'heat.exe'),
    ['dir', SRC, '-cg', 'HarvestedComponents', '-var', 'var.HarvestedDir', '-out', harvestPath],
    { stdio: 'pipe' }
  );
} catch (err) {
  console.error('  heat 失败：');
  console.error(String(err.stderr ?? '').slice(0, 800));
  process.exit(1);
}

/* ------------------------------ 2. 改写 harvest ------------------------------ */
console.log('  [2/4] 改写 harvest：挂到 INSTALLFOLDER + 确定性 GUID');
let harvest = fs.readFileSync(harvestPath, 'utf8');

/**
 * heat 生成的目录结构是「父目录 id」式的：
 *   <DirectoryRef Id="TARGETDIR"><Directory Id="dirROOT" Name="源目录名" /></DirectoryRef>
 *   <DirectoryRef Id="dirROOT"><Directory Id="dirSUB" Name="locales" /></DirectoryRef>
 *   <Component Directory="dirROOT">…</Component>
 *   <Component Directory="dirSUB">…</Component>
 *
 * 我们要的是「文件直接装进 INSTALLFOLDER」，所以：
 *   1. 删掉根目录那层声明（否则会多装一层同名目录）
 *   2. 根目录的组件 → 挂 INSTALLFOLDER
 *   3. **子目录的 DirectoryRef 指向的是父目录 id** → 也要改成 INSTALLFOLDER
 *      （漏掉这条就会出现「Unresolved reference to symbol 'Directory:dirROOT…'」）
 *   4. 其余 DirectoryRef 从 TARGETDIR 改成 INSTALLFOLDER
 */
const rootDirMatch = harvest.match(/<Directory Id="(dir[0-9A-F]+)" Name="[^"]*"\s*\/>/);
const rootDirId = rootDirMatch?.[1] ?? null;
if (!rootDirId) {
  console.error('  harvest 里找不到根目录声明');
  process.exit(1);
}
// 1) 删掉根目录的 DirectoryRef 片段
harvest = harvest.replace(
  new RegExp(`<DirectoryRef Id="TARGETDIR">\\s*<Directory Id="${rootDirId}"[^>]*\\/>\\s*</DirectoryRef>`),
  ''
);
// 2) 根目录的组件 → INSTALLFOLDER
harvest = harvest.split(`Directory="${rootDirId}"`).join('Directory="INSTALLFOLDER"');
// 3) 子目录的 DirectoryRef（指向父目录 id）→ INSTALLFOLDER
harvest = harvest.split(`<DirectoryRef Id="${rootDirId}">`).join('<DirectoryRef Id="INSTALLFOLDER">');
// 4) 其余 DirectoryRef
harvest = harvest.split('<DirectoryRef Id="TARGETDIR">').join('<DirectoryRef Id="INSTALLFOLDER">');

/**
 * heat 用的是 `$(var.HarvestedDir)` 预处理器变量。
 *
 * 这里**直接换成路径字面量**而不是用 candle 的 `-d` 定义 ——
 * 定义写法对空格与反斜杠很敏感，字面量没有这个问题，
 * 也少一层「构建期变量没定义」的失败模式。
 */
harvest = harvest.split('$(var.HarvestedDir)').join(SRC);

// GUID：PUT-GUID-HERE → 按 Component Id 派生的确定性 GUID
//
// 注意：要用**最近**的 <Component Id>，不是第一个 ——
// String.match 只返回首个匹配，会让所有组件都用同一个 Component Id 派生出同一个 GUID，
// light 随后报「has a @Guid value that duplicates another component」。
harvest = harvest.replace(/Guid="PUT-GUID-HERE"/g, (_m, offset, full) => {
  const before = full.slice(0, offset);
  const ids = [...before.matchAll(/<Component Id="([^"]+)"/g)].map((m) => m[1]);
  const id = ids[ids.length - 1] ?? `offset-${offset}`;
  return `Guid="${deterministicGuid(`snowcatqq-desktop::component::${id}`)}"`;
});
const guidLeft = (harvest.match(/PUT-GUID-HERE/g) ?? []).length;
if (guidLeft > 0) {
  console.error(`  harvest 里还有 ${guidLeft} 个未替换的 GUID 占位`);
  process.exit(1);
}
fs.writeFileSync(harvestPath, harvest, 'utf8');
const compCount = (harvest.match(/<Component Id=/g) ?? []).length;
console.log(`        采集到 ${compCount} 个组件`);

/* ------------------------------ 3. candle ------------------------------ */
console.log('  [3/4] candle：.wxs → .wixobj');
const template = fs.readFileSync(path.join(ROOT, 'scripts', 'wix', 'snowcatqq.wxs'), 'utf8');
const wxs = template
  .replaceAll('@@VERSION@@', VERSION)
  .replaceAll('@@PRODUCTCODE@@', PRODUCT_CODE)
  .replaceAll('@@UPGRADECODE@@', UPGRADE_CODE)
  .replaceAll('@@ICONDIR@@', ICON_DIR);

// 插入 harvest
//
// WiX v3 的结构规则（用 scripts/probe-wix-schema.mjs 实证得出 —— 之前连踩好几条）：
// 1. harvest 文件带 `<Wix>` 根 → 插进主文档时**只取 Fragment 部分**（一个文档只能一个 Wix 根）。
// 2. DirectoryRef 里**不能**放 ComponentGroupRef，也不能放带 @Directory 的 Component。
// 3. `<Fragment>` 不能放进 Product → ComponentGroup 那段放**顶层**（</Product> 之后）。
// 4. 每个 Component 必须归属某个 Feature，否则 ICE21 报
//    「Component does not belong to any Feature」→ 主 wxs 的 Feature 里用
//    ComponentGroupRef 引用顶层那个 ComponentGroup。
const fragments = [...harvest.matchAll(/<Fragment>([\s\S]*?)<\/Fragment>/g)].map((m) => m[1]);
let componentFrag = '';
let dirFrag = '';
for (const frag of fragments) {
  if (frag.includes('<ComponentGroup')) componentFrag += frag;
  else dirFrag += frag;
}
if (!componentFrag) {
  console.error('  harvest 里没有采集到组件');
  process.exit(1);
}

const withHarvest = wxs
  // 目录声明片段（locales / resources 的 Directory）放 Product 里
  .replace('</Product>', `${dirFrag}\n</Product>`)
  // ComponentGroup 放顶层 Fragment（Product 之后），由 Feature 里的 ComponentGroupRef 引用
  .replace('</Wix>', `  <Fragment>\n${componentFrag}\n  </Fragment>\n</Wix>`);
const wxsPath = path.join(work, 'snowcatqq.wxs');
fs.writeFileSync(wxsPath, withHarvest, 'utf8');

const wixobj = path.join(work, 'snowcatqq.wixobj');
try {
  execFileSync(
    path.join(WIX, 'candle.exe'),
    [
      '-nologo',
      '-arch', 'x64',
      '-ext', path.join(WIX, 'WixUIExtension.dll'),
      // harvest 生成的 Source 用的是 $(var.HarvestedDir) 预处理器变量，必须定义。
      // 注意格式是 -dname=value（不能是 -d name=value）
      `-dvar.HarvestedDir=${SRC}`,
      '-out', wixobj,
      wxsPath
    ],
    { stdio: 'inherit' }
  );
} catch (err) {
  console.error(`\n  candle 失败（退出码 ${err.status}）：`);
  process.exit(1);
}

/* ------------------------------ 4. light ------------------------------ */
console.log('  [4/4] light ：.wixobj → .msi');
fs.mkdirSync(OUT, { recursive: true });
const msi = path.join(OUT, `SnowCatQQDesktop-Setup-${VERSION}-x64.msi`);
try {
  execFileSync(
    path.join(WIX, 'light.exe'),
    [
      '-nologo',
      '-ext', path.join(WIX, 'WixUIExtension.dll'),
      // 版本已由 Product/@Version 决定；ProductVersion 是只读属性，不能用 -sval 设
      '-out', msi,
      wixobj
    ],
    { stdio: 'inherit', env: { ...process.env, WIXSDKDIR: path.join(WIX, 'sdk') } }
  );
} catch (err) {
  console.error(`\n  light 失败（退出码 ${err.status}）：`);
  process.exit(1);
}

const size = fs.statSync(msi).size;
const sha = crypto.createHash('sha256').update(fs.readFileSync(msi)).digest('hex').toUpperCase();
console.log('\n=== 结果 ===');
console.log(`  MSI     : ${msi}`);
console.log(`  体积    : ${(size / 1024 / 1024).toFixed(2)} MB`);
console.log(`  sha256  : ${sha}`);
console.log('\n  ⚠ 不含 QQ / 内核运行时（禁商用授权 + 体积），组件页提供官方来源下载。');
console.log('  ⚠ 构建产物与中间文件留在 release/（零删除策略），可安全手动清理。');
console.log('');
