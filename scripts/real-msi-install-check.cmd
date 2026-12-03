@echo off
REM ============================================================================
REM  SnowCatQQ Desktop · MSI 真机验证（自动请求管理员权限）
REM
REM  用法：双击本文件（或在资源管理器里右键 → 以管理员身份运行）
REM  验证：安装 → 启动 → 卸载 → 检查 Program Files / HKLM / 快捷方式已清干净、
REM        用户数据目录仍在
REM
REM  MSI 路径默认取 <仓库>\release\msi\ 下最新的一个；
REM  也可以这样指定：real-msi-install-check.cmd "D:\path\to\Setup.msi"
REM ============================================================================
setlocal

set "SCRIPT_DIR=%~dp0"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"

REM --- 已经是管理员就直接跑 ---
"%PS%" -NoProfile -Command "exit ([int](-not (([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))))" >nul 2>&1
if %ERRORLEVEL%==0 goto :run

echo.
echo   需要管理员权限（MSI 是 perMachine 安装）。正在请求提权…
echo   请在弹出的 UAC 窗口点「是」。
echo.
REM 提权重启时必须把原始参数（%*）转发过去，
REM 否则 -ReportPath / -Msi / -SkipInstall 会丢失，
REM 提权实例写不出报告，还会在最后的 pause 上卡住不退出。
"%PS%" -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -ArgumentList '%*' -Verb RunAs" >nul 2>&1
echo   已在新窗口中启动（提权后的窗口关闭即结束）。
echo.
pause
exit /b 0

:run
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_DIR%real-msi-install-check.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
  echo   验证通过。
) else (
  echo   验证未通过（退出码 %RC%）。请看上面的逐项结果。
)
pause
exit /b %RC%
