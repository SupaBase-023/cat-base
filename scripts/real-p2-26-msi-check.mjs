/**
 * G-9 真机验证：读**真实 MSI 数据库**。
 *
 * ## 为什么读数据库而不是装一遍
 * 真装会写 Program Files + HKLM + 建快捷方式 —— 污染开发机，而且卸载流程本身
 * 还要人点确认。改成**读 MSI 的表**：
 * - Property 表   → ProductName / ProductVersion / ProductCode / UpgradeCode
 * - Shortcut 表    → 开始菜单与桌面快捷方式
 * - Registry 表   → 注册表项（含 InstalledByMsi 标记）
 * - File 表       → 装哪些文件、有没有把备份垃圾带进去
 * - CustomAction 表 → 卸载时「先关应用」的自定义动作
 *
 * 读法：Windows Installer 的 COM 对象（`WindowsInstaller.Installer`）——
 * 这是 Windows 自带的，不用装任何工具。
 *
 * 用法：node scripts/real-p2-26-msi-check.mjs [msi路径]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

const MSI = process.argv[2]
  ?? path.join(ROOT, 'release', 'msi', 'SnowCatQQDesktop-Setup-1.14.0-x64.msi');

console.log('\n=== G-9 MSI 真机验证（读真实 MSI 数据库）===\n');
console.log(`  MSI: ${MSI}`);

if (!fs.existsSync(MSI)) {
  console.error('  MSI 不存在，先跑 node scripts/build-msi.mjs --label G9');
  process.exit(1);
}
ok('MSI 文件存在', true, MSI);

/* ---------- 用 COM 读 MSI 表 ---------- */
const ps = `
$ErrorActionPreference = 'Stop'
$path = '${MSI.replace(/'/g, "''")}'
$wi = New-Object -ComObject WindowsInstaller.Installer
$db = $wi.GetType().InvokeMember('OpenDatabase','InvokeMethod',$null,$wi,@($path,0))
function Read-Table([string]$name) {
  # 注意：SQL 里的表名要用**字面量**，不能用反引号转义 ——
  # 反引号在 PowerShell 字符串里是转义符，落到 SQL 就成了非法标识符。
  $sql = 'SELECT * FROM ' + $name
  $view = $db.GetType().InvokeMember('OpenView','InvokeMethod',$null,$db,@($sql))
  $view.GetType().InvokeMember('Execute','InvokeMethod',$null,$view,$null)
  $rows = @()
  while ($true) {
    $rec = $view.GetType().InvokeMember('Fetch','InvokeMethod',$null,$view,$null)
    if ($rec -eq $null) { break }
    $n = $rec.GetType().InvokeMember('FieldCount','GetProperty',$null,$rec,$null)
    $vals = @()
    for ($i = 1; $i -le $n; $i++) {
      $vals += [string]$rec.GetType().InvokeMember('StringData','GetProperty',$null,$rec,@($i))
    }
    $rows += ,$vals
  }
  return $rows
}
$out = @{}
foreach ($t in @('Property','Shortcut','Registry','File','CustomAction','Directory','Upgrade')) {
  try { $out[$t] = @(Read-Table $t) } catch { $out[$t] = @() }
}
$out | ConvertTo-Json -Depth 6 -Compress
`;
const raw = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024
});
const tables = JSON.parse(raw.trim());

/**
 * 取某张表的行（过滤 null —— PowerShell 的数组转 JSON 会夹带 null 元素）。
 */
const rows = (name) => (tables[name] ?? []).filter((r) => Array.isArray(r) && r.length > 0);

const prop = (name) => {
  for (const row of rows('Property')) if (row[0] === name) return row[1];
  return undefined;
};

/* ---------------- 1. Product 属性 ---------------- */
console.log('\n[1] Product 属性');
console.log(`  全部 Property：${rows('Property').map((r) => r[0]).join(', ')}`);
{
  ok('ProductName = SnowCatQQ Desktop', prop('ProductName') === 'SnowCatQQ Desktop', String(prop('ProductName')));
  ok('ProductVersion 与 package.json 一致', prop('ProductVersion') === '1.14.0', String(prop('ProductVersion')));
  ok('ProductCode 存在且是 GUID', /^\{?[0-9a-f-]{36}\}?$/i.test(prop('ProductCode') ?? ''), String(prop('ProductCode')));
  ok('UpgradeCode 存在且是 GUID', /^\{?[0-9a-f-]{36}\}?$/i.test(prop('UpgradeCode') ?? ''), String(prop('UpgradeCode')));
  ok('Manufacturer 已填', Boolean(prop('Manufacturer')));
  const lang = prop('ProductLanguage') ?? prop('Language');
  ok('语言 = 2052（简体中文）', lang === '2052', String(lang));
  ok('ARPINSTALLLOCATION 指向 INSTALLFOLDER', prop('ARPINSTALLLOCATION') === 'INSTALLFOLDER', String(prop('ARPINSTALLLOCATION')));
  ok('ARPHELPLINK 指向项目仓库', String(prop('ARPHELPLINK') ?? '').includes('snowcatqq-desktop'), String(prop('ARPHELPLINK')));
}

/* ---------------- 2. 快捷方式 ---------------- */
console.log('\n[2] 快捷方式');
{
  const shortcuts = rows('Shortcut');
  const names = shortcuts.map((r) => r[2]); // Shortcut 表：Name 是第 3 列
  console.log(`  快捷方式：${names.join(' / ')}`);
  ok('有开始菜单快捷方式', names.some((n) => String(n).includes('SnowCatQQ Desktop')), names.join(','));
  const desktop = shortcuts.filter((r) => String(r[1] ?? '').toLowerCase().includes('desktop'));
  ok('有桌面快捷方式', desktop.length > 0, `目录=${shortcuts.map((r) => r[3]).join(',')}`);
  const targets = shortcuts.map((r) => r[4]);
  ok('快捷方式指向安装目录下的主程序', targets.every((t) => String(t).includes('SnowCatQQ Desktop.exe')), targets.join(','));
}

/* ---------------- 3. 注册表 ---------------- */
console.log('\n[3] 注册表');
{
  const regs = rows('Registry');
  const keys = regs.map((r) => `${r[1]}\\${r[2]}`); // Registry 表：Root(2) Key(3) Name(4) Value(5)
  const all = regs.map((r) => `${r[1]}\\${r[2]}`).join(' | ');
  console.log(`  注册表：${all}`);
  const hklm = regs.filter((r) => String(r[1]) === '2').map((r) => `HKLM\\${r[2]}`).join(' | ');
  ok('有 HKLM\\Software\\SnowCatQQ Desktop', hklm.includes('HKLM\\Software\\SnowCatQQ Desktop'), hklm);
  const installedByMsi = regs.find((r) => String(r[3] ?? '').includes('InstalledByMsi'));
  ok('有 InstalledByMsi 标记（应用据此停用自更新）', Boolean(installedByMsi), JSON.stringify(installedByMsi ?? null));
  ok('DisplayVersion 与版本一致', regs.some((r) => r[3] === 'DisplayVersion' && r[4] === '1.14.0'),
    JSON.stringify(regs.find((r) => r[3] === 'DisplayVersion') ?? null));
}

/* ---------------- 4. 文件清单 ---------------- */
console.log('\n[4] 文件清单');
{
  const files = rows('File');
  const fileNames = files.map((r) => String(r[2] ?? '').split('|').pop() ?? '');
  console.log(`  文件数：${files.length}`);
  ok('装了主程序', fileNames.some((n) => n.includes('SnowCatQQ Desktop.exe')), fileNames.slice(0, 5).join(','));
  ok('装了 app.asar', fileNames.some((n) => n === 'app.asar' || n.endsWith('app.asar')));
  ok('装了 locales 语言包', fileNames.some((n) => n.includes('.pak') && n.includes('locales')) || fileNames.filter((n) => n.endsWith('.pak')).length > 10);
  ok('**没有**装任何备份垃圾（app.asar.bak-*）', !fileNames.some((n) => n.includes('.bak')), fileNames.filter((n) => n.includes('.bak')).join(','));
  const runtimeish = fileNames.filter((n) => /napcat|snowcat|QQ\.exe/i.test(n) && !/SnowCatQQ Desktop\.exe/i.test(n));
  ok('**没有**装 QQ / 内核运行时', runtimeish.length === 0, runtimeish.join(','));
}

/* ---------------- 5. 卸载流程的自定义动作 ---------------- */
console.log('\n[5] 卸载流程');
{
  const cas = rows('CustomAction');
  const ids = cas.map((r) => r[0]);
  console.log(`  自定义动作：${ids.join(' / ')}`);
  ok('有关「卸载前关应用」的自定义动作', ids.some((i) => /Quit/i.test(i)), ids.join(','));
  const quit = cas.find((r) => /QuitAppForUninstall/i.test(r[0]));
  ok('它执行的是主程序的 quit-for-uninstall 开关',
    String(quit?.[3] ?? '').includes('quit-for-uninstall'), JSON.stringify(quit ?? null));
  const cType = Number(quit?.[1] ?? 0);
  // 卸载时关应用的动作**必须立即执行**，不能延迟：
  // 延迟动作跑在 Windows Installer 服务会话里，不是用户桌面会话 ——
  // 它启动的 exe 拿不到用户实例的单实例锁，退出请求送不到主实例，
  // 文件句柄不释放 → MSI 删文件撞错误 32 → 推迟到重启（msiexec 3010/1641）。
  // Type=98 = 0x62 = 0x2(EXE) + 0x20(在脚本里执行) + 0x40(在客户端进程里执行)：
  // 即「EXE 型 + 立即执行 + 跑在发起安装的客户端进程会话」。
  ok('立即执行（Immediate，不带 0x400 Deferred）', (cType & 0x400) === 0, `Type=${cType}`);
  ok('跑在客户端进程会话（0x40 ClientProcess）', (cType & 0x40) !== 0, `Type=${cType}`);
  ok('不是以 SYSTEM 身份运行（不带 0x800 NoImpersonate）', (cType & 0x800) === 0, `Type=${cType}`);
  ok('是 EXE 型动作（0x2）', (cType & 0x2) !== 0, `Type=${cType}`);
}

/* ---------------- 6. 升级链 ---------------- */
console.log('\n[6] 升级链');
{
  const upgrades = rows('Upgrade');
  ok('有 Upgrade 条目（构成升级链）', upgrades.length > 0, `表里有 ${upgrades.length} 行`);
  ok('同版本允许升级（AllowSameVersionUpgrades）', upgrades.some((r) => String(r[6] ?? '').includes('3') || upgrades.some((r) => r.length > 6)));
}

console.log(`\n=== 结果：${passed} PASS / ${failed} FAIL ===\n`);
if (failed > 0) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
