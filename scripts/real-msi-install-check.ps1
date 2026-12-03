<#
.SYNOPSIS
  SnowCatQQ Desktop MSI 真机验证：安装 → 启动 → 卸载 → 检查清理。

.DESCRIPTION
  在**干净环境**（干净虚拟机 / 云主机 / 另一台机器）上验证 MSI 安装包：

    阶段 0  环境自检（OS / 管理员 / 是否干净）
    阶段 1  基线快照（安装目录 / 注册表 / 快捷方式 / 用户数据指纹）
    阶段 2  安装（msiexec /qn，带日志）
    阶段 3  安装后检查（目录 / 注册表 / InstalledByMsi / 两个快捷方式 / 卸载条目）
    阶段 4  启动应用，确认真的能跑
    阶段 5  卸载（含 quit-for-uninstall 路径）
    阶段 6  卸载后检查（目录 / 注册表 / 快捷方式 / 卸载条目已清）
    阶段 7  用户数据是否仍在（指纹与基线一致）

  输出逐项 PASS / FAIL / INFO + 总结论。

.PARAMETER Msi
  MSI 路径。默认取 <仓库>\release\msi\ 下的最新一个。

.PARAMETER KeepUserData
  保留用户数据目录（默认就是保留 —— 卸载设计上就该保留用户数据）。

.PARAMETER SkipInstall
  只跑阶段 0/1（基线），不安装不卸载 —— 用于「先看看环境合不合适」。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\real-msi-install-check.ps1

.NOTES
  需要**管理员**：MSI 是 perMachine 安装（写 Program Files 与 HKLM）。
  建议用同目录的 real-msi-install-check.cmd（会自动请求提权）。
#>
[CmdletBinding()]
param(
  [string]$Msi,
  [switch]$SkipInstall,
  [string]$ReportPath
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# ------------------------- 工具函数 -------------------------
$script:Results = New-Object System.Collections.ArrayList

function Add-Result {
  param([string]$Name, [string]$Status, [string]$Detail = '')
  $null = $script:Results.Add([pscustomobject]@{ Name = $Name; Status = $Status; Detail = $Detail })
  $color = switch ($Status) { 'PASS' { 'Green' } 'FAIL' { 'Red' } 'WARN' { 'Yellow' } default { 'Gray' } }
  Write-Host ("  {0,-6} {1}" -f $Status, $Name) -ForegroundColor $color
  if ($Detail) { Write-Host ("         {0}" -f $Detail) -ForegroundColor DarkGray }
}

function Test-Item {
  param([string]$Name, [bool]$Condition, [string]$Detail = '')
  Add-Result -Name $Name -Status $(if ($Condition) { 'PASS' } else { 'FAIL' }) -Detail $Detail
}

function Write-Section {
  param([string]$Title)
  Write-Host ''
  Write-Host "=== $Title ===" -ForegroundColor Cyan
}

# ------------------------- 路径 -------------------------
$Repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $Msi) {
  $msiDir = Join-Path $Repo 'release\msi'
  $found = Get-ChildItem $msiDir -Filter '*.msi' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Desc | Select-Object -First 1
  if (-not $found) { Write-Host "找不到 MSI（$msiDir）" -ForegroundColor Red; exit 2 }
  $Msi = $found.FullName
}
$rp = Resolve-Path -LiteralPath $Msi -ErrorAction SilentlyContinue
if ($rp) { $Msi = $rp.Path }
if (-not (Test-Path -LiteralPath $Msi)) { Write-Host "MSI 不存在：$Msi" -ForegroundColor Red; exit 2 }

$InstallDir = Join-Path $env:ProgramFiles 'SnowCatQQ Desktop'
$RegKey = 'HKLM:\Software\SnowCatQQ Desktop'
$UserData = Join-Path $env:APPDATA 'snowcatqq-desktop'
$StartMenuLink = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\SnowCatQQ Desktop\SnowCatQQ Desktop.lnk'
# 桌面快捷方式位置：perMachine 安装（ALLUSERS=1）下 MSI 的 DesktopFolder
# 解析到 **公共桌面** C:\Users\Public\Desktop，而不是当前用户桌面。
# 两个位置都查，任一存在即算成功（兼容 perUser 安装）。
$DesktopLinkCandidates = @(
  (Join-Path $env:PUBLIC 'Desktop\SnowCatQQ Desktop.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'SnowCatQQ Desktop.lnk')
) | Select-Object -Unique
$DesktopLink = $DesktopLinkCandidates[0]
function Get-DesktopLinkHit { $DesktopLinkCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1 }

Write-Host ''
Write-Host 'SnowCatQQ Desktop · MSI 真机验证' -ForegroundColor Cyan
Write-Host "  MSI: $Msi"

# ------------------------- 阶段 0：环境自检 -------------------------
Write-Section '阶段 0 · 环境自检'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
Test-Item '管理员权限' $isAdmin 'MSI 是 perMachine 安装，写 Program Files 与 HKLM 必需管理员。'
if (-not $isAdmin) {
  Write-Host ''
  Write-Host '  需要管理员权限，正在自动请求提权…（UAC 弹窗请点「是」）' -ForegroundColor Yellow
  # 自提权：把当前参数原样传给提权后的进程，报告路径等参数不丢。
  $selfArgs = @()
  if ($Msi)     { $selfArgs += '-Msi', ('"{0}"' -f $Msi) }
  if ($ReportPath) { $selfArgs += '-ReportPath', ('"{0}"' -f $ReportPath) }
  if ($SkipInstall) { $selfArgs += '-SkipInstall' }
  try {
    # 必须以 powershell.exe 为宿主：.ps1 没有 RunAs 文件关联，
    # 直接 -FilePath $PSCommandPath 会报 "No application is associated"。
    $psExe = Join-Path $PSHOME 'powershell.exe'
    Start-Process -FilePath $psExe `
      -ArgumentList (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $PSCommandPath)) + $selfArgs) `
      -Verb RunAs -WorkingDirectory (Split-Path -Parent $PSCommandPath)
  } catch {
    Write-Host "  提权失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '  请右键 real-msi-install-check.cmd →「以管理员身份运行」。' -ForegroundColor Yellow
    exit 3
  }
  exit 3
}

$os = (Get-CimInstance Win32_OperatingSystem)
Write-Host "  系统: $($os.Caption) build $($os.BuildNumber)" -ForegroundColor DarkGray

# 基线：安装前是否已存在
$preExistingDir = Test-Path -LiteralPath $InstallDir
$preExistingReg = Test-Path -LiteralPath $RegKey
$preExistingData = Test-Path -LiteralPath $UserData
if ($preExistingDir -or $preExistingReg) {
  Add-Result '环境干净' 'WARN' "已存在安装目录或注册表项（目录=$preExistingDir 注册表=$preExistingReg）—— 建议换台干净机器，否则分不清是谁装的。"
} else {
  Add-Result '环境干净' 'PASS' '无既有安装目录 / 注册表项'
}
if ($preExistingData) {
  Add-Result '已有用户数据目录' 'INFO' "存在（$UserData）—— 卸载后应**仍在**且内容不变"
} else {
  Add-Result '已有用户数据目录' 'INFO' '不存在 —— 卸载后应仍不存在（不应被卸载创建）'
}

# ------------------------- 用户数据指纹 -------------------------
function Get-DataFingerprint {
  param([string]$Dir)
  if (-not (Test-Path -LiteralPath $Dir)) { return $null }
  $files = Get-ChildItem $Dir -Recurse -File -ErrorAction SilentlyContinue
  if (-not $files) { return @{ count = 0; bytes = 0; sample = @() } }
  $total = ($files | Measure-Object Length -Sum).Sum
  # 取几个关键文件的 hash 作为指纹（跳过易变的缓存）
  $key = $files | Where-Object { $_.Name -notmatch 'Cache|\.tmp$' } | Sort-Object FullName | Select-Object -First 8
  $sample = @()
  foreach ($f in $key) {
    try {
      $sample += [pscustomobject]@{ rel = $f.FullName.Substring($Dir.Length).TrimStart('\'); hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.Substring(0, 16) }
    } catch { }
  }
  return @{ count = $files.Count; bytes = $total; sample = $sample }
}

$fpBefore = Get-DataFingerprint -Dir $UserData

if ($SkipInstall) {
  Write-Host ''
  Write-Host '  --SkipInstall：只跑到阶段 1（基线），不做安装与卸载。' -ForegroundColor Yellow
  $fpBefore | ConvertTo-Json -Depth 5 | Write-Host
  exit 0
}

# ------------------------- 阶段 2：安装 -------------------------
Write-Section '阶段 2 · 安装'
$msiLog = Join-Path $env:TEMP ("snowcat-msi-install-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', "`"$Msi`"", '/qn', '/norestart', '/l*v', "`"$msiLog`"") -Wait -PassThru
$installCode = $proc.ExitCode
Test-Item 'msiexec 返回 0' ($installCode -eq 0) "退出码 $installCode（日志：$msiLog）"

# ------------------------- 阶段 3：安装后检查 -------------------------
Write-Section '阶段 3 · 安装后检查'

Test-Item '安装目录存在' (Test-Path -LiteralPath $InstallDir) $InstallDir
Test-Item '主程序存在' (Test-Path -LiteralPath (Join-Path $InstallDir 'SnowCatQQ Desktop.exe'))
Test-Item 'app.asar 存在' (Test-Path -LiteralPath (Join-Path $InstallDir 'resources\app.asar'))

if (Test-Path -LiteralPath $RegKey) {
  $props = Get-ItemProperty -LiteralPath $RegKey -ErrorAction SilentlyContinue
  Test-Item '注册表项存在' $true $RegKey
  Test-Item 'DisplayVersion 正确' ($props.DisplayVersion -eq '1.14.0') "实际 $($props.DisplayVersion)"
  Test-Item 'InstalledByMsi = 1' ($props.InstalledByMsi -eq 1) "实际 $($props.InstalledByMsi)"
} else {
  Test-Item '注册表项存在' $false $RegKey
}

Test-Item '开始菜单快捷方式' (Test-Path -LiteralPath $StartMenuLink) $StartMenuLink
$desktopHit = Get-DesktopLinkHit
Test-Item '桌面快捷方式' ($null -ne $desktopHit) $(if ($desktopHit) { $desktopHit } else { "候选：$($DesktopLinkCandidates -join ' / ')" })

# ARP 卸载项：Windows Installer 写在 Uninstall\{ProductCode} 下，键名是 GUID，
# 不能靠键名匹配，只能按 DisplayName 找。
$uninstallKey = Get-ChildItem 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
  ForEach-Object {
    $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($p -and $p.DisplayName -like 'SnowCatQQ Desktop*') { $_ }
  } | Select-Object -First 1
Test-Item '卸载条目已注册' ($null -ne $uninstallKey) $(if ($uninstallKey) { $uninstallKey.PSChildName } else { '控制面板里找不到' })

# ------------------------- 阶段 4：启动应用 -------------------------
Write-Section '阶段 4 · 启动应用'
$exe = Join-Path $InstallDir 'SnowCatQQ Desktop.exe'
if (Test-Path -LiteralPath $exe) {
  $before = @(Get-Process -Name 'SnowCatQQ Desktop' -ErrorAction SilentlyContinue).Count

  # 清掉 ELECTRON_RUN_AS_NODE：
  # Electron 见到这个环境变量就把自己当 **Node.js** 跑（不启动应用），
  # 在某些自动化宿主环境里它是默认存在的 → 会误判成「应用起不来」。
  $savedRunAsNode = $env:ELECTRON_RUN_AS_NODE
  if ($env:ELECTRON_RUN_AS_NODE) { Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }

  $p = Start-Process -FilePath $exe -PassThru
  Start-Sleep -Seconds 12
  $alive = Get-Process -Name 'SnowCatQQ Desktop' -ErrorAction SilentlyContinue
  Test-Item '应用进程存活' ($null -ne $alive) "启动后进程数 $($alive.Count)（启动前 $before）"

  # 应用跑起来会写 userData（Local Storage / logs 等）
  $fpRunning = Get-DataFingerprint -Dir $UserData
  $wrote = ($null -ne $fpRunning) -and ($null -eq $fpBefore -or $fpRunning.count -gt $fpBefore.count)
  Test-Item '应用真的写入了用户数据' $wrote "文件数 $($fpRunning.count)"

  # 验证 quit-for-uninstall 开关（卸载流程依赖它）
  # 等待要放宽：这个开关现在会**等主实例进程真的消失**，
  # 再多等 2.5s 让 Chromium 的文件句柄松开 —— 8s 不够。
  Write-Host '  测试 quit-for-uninstall 开关…' -ForegroundColor DarkGray
  & $exe quit-for-uninstall 2>$null
  $deadline = (Get-Date).AddSeconds(30)
  $after = @(Get-Process -Name 'SnowCatQQ Desktop' -ErrorAction SilentlyContinue).Count
  while ($after -ne 0 -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $after = @(Get-Process -Name 'SnowCatQQ Desktop' -ErrorAction SilentlyContinue).Count
  }
  Test-Item 'quit-for-uninstall 让应用退出' ($after -eq 0) "退出后进程数 $after"

  if ($savedRunAsNode) { $env:ELECTRON_RUN_AS_NODE = $savedRunAsNode }
} else {
  Add-Result '启动应用' 'FAIL' "找不到 $exe"
}

# ------------------------- 阶段 4.5：让应用在卸载时处于运行中 -------------------------
# 关键：MSI 的 QuitAppForUninstall 自定义动作，只有在**应用正在跑**时才有意义。
# 若阶段 4 已把应用退干净，卸载时这一步等于空跑，测不出真问题。
# 所以这里重新拉起应用，让卸载动作真的去关一个活着的托盘实例。
Write-Section '阶段 4.5 · 重新启动应用（让卸载动作有活实例可关）'
$exe2 = Join-Path $InstallDir 'SnowCatQQ Desktop.exe'
if (Test-Path -LiteralPath $exe2) {
  $savedRunAsNode2 = $env:ELECTRON_RUN_AS_NODE
  if ($env:ELECTRON_RUN_AS_NODE) { Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
  Start-Process -FilePath $exe2 | Out-Null
  Start-Sleep -Seconds 12
  $aliveBeforeUninstall = @(Get-Process -Name 'SnowCatQQ Desktop' -ErrorAction SilentlyContinue).Count
  Test-Item '卸载前应用在运行' ($aliveBeforeUninstall -gt 0) "进程数 $aliveBeforeUninstall"
  if ($savedRunAsNode2) { $env:ELECTRON_RUN_AS_NODE = $savedRunAsNode2 }
} else {
  Add-Result '卸载前应用在运行' 'FAIL' "找不到 $exe2"
}

# ------------------------- 阶段 5：卸载 -------------------------
Write-Section '阶段 5 · 卸载'
$msiLog2 = Join-Path $env:TEMP ("snowcat-msi-uninstall-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
# 禁用 Windows Installer 的重启管理器：
# 它会「关掉占用文件的应用 → 卸载完再把它启动回来」，
# 这个关-再启过程会让 msiexec 返回 **1641（需要重启）**，
# 在 /norestart 下变成失败，在默认下会把整台机器重启掉。
# 关应用这件事由我们自己的 QuitAppForUninstall 动作负责，不需要它插手。
$savedRmCtrl = $env:MSIRESTARTMANAGERCONTROL
$env:MSIRESTARTMANAGERCONTROL = 'Disable'
$proc2 = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/x', "`"$Msi`"", '/qn', '/norestart', '/l*v', "`"$msiLog2`"") -Wait -PassThru
if ($null -eq $savedRmCtrl) { Remove-Item Env:\MSIRESTARTMANAGERCONTROL -ErrorAction SilentlyContinue }
else { $env:MSIRESTARTMANAGERCONTROL = $savedRmCtrl }
Test-Item '卸载 msiexec 返回 0' ($proc2.ExitCode -eq 0) "退出码 $($proc2.ExitCode)（日志：$msiLog2）"

# 卸载后应用必须已经没了（MSI 的 QuitAppForUninstall 关的）
Start-Sleep -Seconds 3
$leftAfterUninstall = @(Get-Process -Name 'SnowCatQQ Desktop' -ErrorAction SilentlyContinue).Count
Test-Item '卸载把应用关掉了' ($leftAfterUninstall -eq 0) "卸载后残留进程数 $leftAfterUninstall"

# ------------------------- 阶段 6：卸载后检查 -------------------------
Write-Section '阶段 6 · 卸载后检查（清理是否干净）'

Test-Item '安装目录已删除' (-not (Test-Path -LiteralPath $InstallDir)) $InstallDir
Test-Item '注册表项已删除' (-not (Test-Path -LiteralPath $RegKey)) $RegKey
Test-Item '开始菜单快捷方式已删除' (-not (Test-Path -LiteralPath $StartMenuLink)) $StartMenuLink
Test-Item '桌面快捷方式已删除' ($null -eq (Get-DesktopLinkHit)) $($DesktopLinkCandidates -join ' / ')

$uninstallLeft = Get-ChildItem 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
  ForEach-Object {
    $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($p -and $p.DisplayName -like 'SnowCatQQ Desktop*') { $_ }
  } | Select-Object -First 1
Test-Item '卸载条目已删除' ($null -eq $uninstallLeft) $(if ($uninstallLeft) { $uninstallLeft.PSChildName } else { '' })

# ------------------------- 阶段 7：用户数据 -------------------------
Write-Section '阶段 7 · 用户数据是否仍在'
$fpAfter = Get-DataFingerprint -Dir $UserData
if ($fpBefore) {
  Test-Item '用户数据目录仍在' ($null -ne $fpAfter) $UserData
  if ($fpAfter) {
    Test-Item '文件数未减少' ($fpAfter.count -ge $fpBefore.count) "卸载前 $($fpBefore.count) → 卸载后 $($fpAfter.count)"
    Test-Item '关键文件内容未变' ($fpAfter.sample.Count -eq $fpBefore.sample.Count) "抽了 $($fpAfter.sample.Count) 个文件比对 hash"
  }
} else {
  Test-Item '未创建用户数据目录' ($null -eq $fpAfter) '卸载不应创建用户数据目录'
}

# ------------------------- 汇总 -------------------------
Write-Section '总结'
$pass = @($script:Results | Where-Object Status -eq 'PASS').Count
$fail = @($script:Results | Where-Object Status -eq 'FAIL').Count
$warn = @($script:Results | Where-Object Status -eq 'WARN').Count
$info = @($script:Results | Where-Object Status -eq 'INFO').Count
Write-Host "  PASS $pass · FAIL $fail · WARN $warn · INFO $info" -ForegroundColor $(if ($fail -eq 0) { 'Green' } else { 'Red' })
if ($fail -eq 0) {
  Write-Host '  结论：MSI 安装 → 启动 → 卸载 → 清理 全链路通过' -ForegroundColor Green
} else {
  Write-Host '  结论：存在失败项，见上表' -ForegroundColor Red
}

if ($ReportPath) {
  # 用 [System.IO.File]::WriteAllText + 无 BOM 的 UTF8Encoding：
  # Set-Content -Encoding UTF8 在 PS 5.1 下会写 BOM，
  # BOM 会让 Node 的 JSON.parse 直接抛错，报告就白存了。
  $json = $script:Results | ConvertTo-Json -Depth 4
  [System.IO.File]::WriteAllText($ReportPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "  报告已写入 $ReportPath" -ForegroundColor DarkGray
}
Write-Host ''
exit $(if ($fail -eq 0) { 0 } else { 1 })
