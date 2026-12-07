@echo off
rem 大肥鱼云服务器 · 启动 NapCat（Shell 版，2026-12-07 修）
rem 关键点（都是踩过的坑）：
rem   1) 必须【不带任何参数】启动 NapCatWinBootMain.exe。
rem      带 UIN（1000000002）会被当成 QQ 的命令行参数传下去，
rem      QQ 会以 "QQ /NapCat避免两个实例…" 这种畸形命令行起来，连不上号。
rem      本机 NapCat.52230.Shell\relogin.bat 明确写了：
rem      「注意：不要带 -q 参数（这个版本带 -q 会让 QQ 崩溃）」。
rem   2) 必须在 session 2（交互会话）里跑：QQ 是 GUI 程序，
rem      从 session 0 起来拿不到登录态（进程在但 OneBot 不监听）。
rem      所以由计划任务 Qqbot-StartNapCat-Once（Interactive logon）触发。
rem   3) 这里检查的是 NapCatWinBootMain.exe，不是 QQ.exe。
rem      原来查 QQ.exe 有个致命问题：QQ 进程还在但 NapCat 启动器没了时
rem      （注入失败的半死状态），这个检查会误判「已在跑」直接退出，
rem      守护的「重新拉起」分支就永远等不到真正重启。
rem      只查启动器才对：启动器没了就说明这次没起来，可以放心重来。
setlocal
set ROOT=C:\qqbot
set NAPCAT=%ROOT%\napcat
cd /d "%NAPCAT%"

if not exist "%ROOT%\logs" mkdir "%ROOT%\logs"
if not exist "%NAPCAT%\cache" mkdir "%NAPCAT%\cache"

tasklist /FI "IMAGENAME eq NapCatWinBootMain.exe" /NH 2>nul | find /I "NapCatWinBootMain.exe" >nul
if not errorlevel 1 (
  echo ALREADY_RUNNING
  exit 0
)

echo WHEN=%DATE% %TIME%> "%ROOT%\logs\napcat-boot-pid.txt"
start "" /D "%NAPCAT%" "%NAPCAT%\NapCatWinBootMain.exe"
echo STARTED
