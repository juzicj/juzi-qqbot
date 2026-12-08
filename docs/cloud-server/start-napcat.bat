@echo off
rem 大肥鱼云服务器 · 启动 NapCat（Shell 版，2026-12-08 修正）
rem
rem 参数用法（查过官方脚本后确认的）：
rem   Shell 版 NapCat 的启动器只吃【一个 QQ 号】：
rem       NapCatWinBootMain.exe 1000000002
rem   这就是官方 napcat.quick.bat 的写法（快速登录）。
rem   注意：不要带 -q 参数 —— 这个版本带 -q 会让 QQ 崩溃（官方 relogin.bat 明文警告）。
rem   也不要带 QQ.exe 路径和 Hook.dll 路径 —— 那是【完整版】的用法（launcher-user.bat），
rem   Shell 版自己带 versions\<版本> 运行时，路径是它内部的事。
rem
rem 检查的是 NapCatWinBootMain.exe 而不是 QQ.exe：
rem   原来查 QQ.exe 有个致命问题 —— QQ 进程还在但 NapCat 启动器没了时
rem   （注入失败的半死状态），这个检查会误判「已在跑」直接退出，
rem   守护的「重新拉起」分支就永远等不到真正重启。
rem
setlocal
set ROOT=C:\qqbot
set NAPCAT=%ROOT%\napcat
set UIN=1000000002

if not exist "%ROOT%\logs" mkdir "%ROOT%\logs"
if not exist "%NAPCAT%\cache" mkdir "%NAPCAT%\cache"

tasklist /FI "IMAGENAME eq NapCatWinBootMain.exe" /NH 2>nul | find /I "NapCatWinBootMain.exe" >nul
if not errorlevel 1 (
  echo ALREADY_RUNNING
  exit /b 0
)

echo WHEN=%DATE% %TIME%> "%ROOT%\logs\napcat-boot-pid.txt"
start "" /D "%NAPCAT%" "%NAPCAT%\NapCatWinBootMain.exe" %UIN%
echo STARTED uin=%UIN%