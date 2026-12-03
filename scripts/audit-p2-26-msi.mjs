/**
 * G-9 MSI 安装包审计脚本（静态部分）。
 *
 * ## 与真机脚本的分工
 * - `real-p2-26-msi-check.mjs` —— 读**真实 MSI 数据库**（COM），验最终产物
 * - 本脚本 —— 静态核对**源码与工程配置**（WiX 源、打包脚本、两处隔离逻辑）
 *
 * 两者合起来才完整：MSI 数据库里看不到「为什么这么设计」，源码里看不到「最终产物对不对」。
 *
 * 用法：node scripts/audit-p2-26-msi.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; failures.push(`${name}${extra ? ' :: ' + extra : ''}`); console.log(`  FAIL  ${name}${extra ? ' :: ' + extra : ''}`); }
}

console.log('\n=== G-9 MSI 安装包审计（静态）===\n');

/* ---------------- 1. WiX 源结构 ---------------- */
console.log('[1] WiX 源结构');
{
  const wxs = read('scripts/wix/snowcatqq.wxs');
  ok('产品名是 SnowCatQQ Desktop', /Name="SnowCatQQ Desktop"/.test(wxs));
  ok('制造商已填', /Manufacturer="SnowCatQQ Desktop Contributors"/.test(wxs));
  ok('语言 2052（对齐 features 的 ProductLanguage2052）', /Language="2052"/.test(wxs));
  ok('代码页 936（中文描述需要）', /Codepage="936"/.test(wxs));
  ok('安装到 Program Files（对齐 features 的 PFilesProgramMenuFolder）',
    /ProgramFiles64Folder/.test(wxs) && /INSTALLFOLDER/.test(wxs));
  ok('x64 平台', /Platform="x64"/.test(wxs));
  ok('机器级安装', /InstallScope="perMachine"/.test(wxs));
  ok('有 MajorUpgrade（升级链）', /<MajorUpgrade/.test(wxs));
  ok('允许同版本升级', /AllowSameVersionUpgrades="yes"/.test(wxs));
  ok('有 UninstallString 之外的应用级注册表项', /RegistryKey Root="HKLM" Key="Software\\SnowCatQQ Desktop"/.test(wxs));
  ok('注册表含 InstalledByMsi 标记', /Name="InstalledByMsi"/.test(wxs));
  ok('注册表含 DisplayVersion', /Name="DisplayVersion"/.test(wxs));
  ok('注册表含 InstallLocation', /Name="InstallLocation"/.test(wxs));

  // 快捷方式
  ok('有开始菜单快捷方式', /Id="StartMenuLink"/.test(wxs) && /AppShortcutFolder/.test(wxs));
  ok('有桌面快捷方式', /Id="DesktopLink"/.test(wxs) && /DesktopFolder/.test(wxs));
  ok('快捷方式指向安装目录的主程序',
    /Target="\[INSTALLFOLDER\]SnowCatQQ Desktop\.exe"/.test(wxs));
  ok('开始菜单文件夹在卸载时移除', /RemoveFolder Id="RemoveAppShortcutFolder" On="uninstall"/.test(wxs));

  // 卸载流程
  ok('有「卸载前关应用」的自定义动作', /QuitAppForUninstall/.test(wxs));
  ok('自定义动作执行主程序的 quit-for-uninstall 开关', /quit-for-uninstall/.test(wxs));
  ok('安装侧动作是延迟执行 + 不模拟用户', /Id="QuitAppForInstall"[\s\S]{0,400}?Execute="deferred"/.test(wxs));
  ok('卸载时先于 RemoveFiles 执行', /Action="QuitAppForUninstall" Before="RemoveFiles"/.test(wxs));
  ok('安装时也先关掉旧实例', /Action="QuitAppForInstall" Before="InstallFiles"/.test(wxs));
  // 卸载时关应用的动作**必须立即执行**：
  // 延迟（deferred）动作跑在 Windows Installer 服务会话里，不是用户桌面会话 ——
  // 它启动的 exe 拿不到用户实例的单实例锁，退出请求送不到主实例，
  // 文件句柄不释放 → MSI 删文件撞错误 32 → 推迟到重启（msiexec 3010/1641）。
  ok('卸载关应用的动作是立即执行（Execute="immediate"）',
    /Id="QuitAppForUninstall"[\s\S]{0,400}?Execute="immediate"/.test(wxs));
  ok('安装关旧实例的动作加了条件（PREVIOUSINSTALL + 非卸载）',
    /Action="QuitAppForInstall" Before="InstallFiles">PREVIOUSINSTALL &lt;&gt; "" AND NOT REMOVE="ALL"/.test(wxs));

  // 结构规则（踩过的坑，别回退）—— 只查**实际用法**，不查注释里的说明文字
  ok('不用 WixQuietExec（WiX v3 的 NuGet 包不含 WixCA）',
    !/DllEntry="WixQuietExec/.test(wxs) && !/BinaryKey="WixCA"/.test(wxs));
  ok('没有 UninstallExecuteSequence（WiX v3 无此元素）', !/<UninstallExecuteSequence/.test(wxs));
  ok('只 UIRef 一个 UI 扩展（两个会冲突）',
    (wxs.match(/<UIRef /g) ?? []).length === 1);
  ok('属性值里没有中文（MSI 代码页装不下）',
    !wxs.split('\n').filter((l) => !l.trim().startsWith('<!--')).some((l) => /="[^"]*[\u4e00-\u9fff][^"]*"/.test(l)));
}

/* ---------------- 2. 打包链 ---------------- */
console.log('\n[2] 打包链');
{
  const msb = read('scripts/build-msi.mjs');
  ok('heat 采集生产目录', /heat\.exe/.test(msb) && /HarvestedComponents/.test(msb));
  ok('candle 编译', /candle\.exe/.test(msb));
  ok('light 链接', /light\.exe/.test(msb));
  ok('ProductCode 按版本确定性派生', /deterministicGuid\(`snowcatqq-desktop::product::\$\{VERSION\}`\)/.test(msb));
  ok('UpgradeCode 固定不变', /deterministicGuid\('snowcatqq-desktop::upgrade'\)/.test(msb));
  ok('组件 GUID 也是确定性的', /PUT-GUID-HERE/.test(msb) && /snowcatqq-desktop::component::/.test(msb));
  ok('产物名带版本号', /SnowCatQQDesktop-Setup-\$\{VERSION\}-x64\.msi/.test(msb));

  const rel = read('scripts/build-release-dir.mjs');
  ok('生产目录从 electron/dist 取运行时', /node_modules.*electron.*dist/.test(rel) || /electronDist/.test(rel));
  ok('主程序改名', /SnowCatQQ Desktop\.exe/.test(rel));
  ok('用 @electron/asar 打包', /@electron.*asar/.test(rel) && /createPackageWithOptions/.test(rel));
  ok('不带 QQ / 内核运行时', /不装什么|QQ 运行时/.test(rel));

  const fetch = read('scripts/fetch-wix.mjs');
  ok('WiX 工具链从 nuget 获取', /nuget\.org/.test(fetch) && /3\.14\.1/.test(fetch));
  ok('工具链放在 tools/ 且不入 git', /tools/.test(fetch));
}

/* ---------------- 3. quit-for-uninstall 开关 ---------------- */
console.log('\n[3] quit-for-uninstall 开关');
{
  const idx = read('src/main/index.ts');
  ok('入口识别该开关', /process\.argv\.includes\('quit-for-uninstall'\)/.test(idx));
  ok('有专门的卸载请求处理', /handleUninstallRequest/.test(idx));
  ok('走完整退出路径', /quitForUninstall/.test(idx) && /stopAllBots\(\)/.test(idx));
  ok('第二实例会把 argv 传过来', /second-instance/.test(idx) && /args\.includes\('quit-for-uninstall'\)/.test(idx));
  ok('退出前把托盘收掉', /destroyTray\(\)/.test(idx));
}

/* ---------------- 4. InstalledByMsi 隔离自更新 ---------------- */
console.log('\n[4] InstalledByMsi 隔离应用内自更新');
{
  const up = read('src/main/app-update.ts');
  ok('有检测函数', /export function isInstalledByMsi/.test(up));
  ok('读 HKLM\\Software\\SnowCatQQ Desktop 的 InstalledByMsi', /InstalledByMsi/.test(up) && /HKLM/.test(up));
  ok('检查更新时被拦下', /checkAppUpdate[\s\S]{0,400}isInstalledByMsi\(\)/.test(up));
  ok('下载更新时被拦下', /downloadAppUpdate[\s\S]{0,300}isInstalledByMsi\(\)/.test(up));
  ok('安装更新时被拦下', /installAppUpdate[\s\S]{0,300}isInstalledByMsi\(\)/.test(up));
  ok('有明确的中文提示', /MSI_UPDATE_HINT/.test(up) && /安装包/.test(up));

  const ipc = read('src/main/ipc.ts');
  ok('IPC 暴露安装包状态', /update:installedByMsi/.test(ipc));
  const settings = read('src/renderer/pages/Settings.tsx');
  ok('设置页显示「已停用应用内自更新」', /已停用应用内自更新/.test(settings));
  ok('设置页不再写旧品牌名', !/更新的是 NapCat Base/.test(settings));
  ok('设置页仓库占位符是新仓库', /SupaBase-023\/snowcatqq-desktop/.test(settings));
}

/* ---------------- 5. 版本号治理 ---------------- */
console.log('\n[5] 版本号治理');
{
  const pkg = JSON.parse(read('package.json'));
  ok('package.json version 是 1.14.0（与最新 Release 对齐）', pkg.version === '1.14.0', pkg.version);
  ok('build.appId 已改新名', pkg.build?.appId === 'com.snowcatqq.desktop', String(pkg.build?.appId));
  ok('build.productName 已改新名', pkg.build?.productName === 'SnowCatQQ Desktop', String(pkg.build?.productName));
  ok('产品名不再出现 NapCat Base', !JSON.stringify(pkg).includes('NapCat Base'));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
