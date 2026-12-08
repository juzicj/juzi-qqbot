# 大肥鱼云服务器 · 开机引导（2026-12-08）
#
# 开机顺序：
#   1. Windows 自动登录 Administrator（AutoAdminLogon=1）→ console 变成真桌面（session 1）
#   2. 本任务（延迟 90 秒，等桌面就绪）触发
#   3. 若没有用户会话 → 提示需要人工 RDP 登一次
#   4. 若 session 存在但已断开 → tscon 转 console，保住桌面
#   5. 拉 NapCat（带 UIN，快速登录）
#   6. 桥由 DaFeiYu-Bridge 任务负责（开机自启）

$ErrorActionPreference = 'Continue'
$root = 'C:\qqbot'
$log = Join-Path $root 'logs\boot-bootstrap.log'
New-Item -ItemType Directory -Force -Path (Join-Path $root 'logs') | Out-Null
function W([string]$m) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $m
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
  Write-Output $line
}

W '=== 开机引导开始 ==='

# --- 1. 等桌面会话就绪（自动登录可能要 30~90 秒）---
$deadline = (Get-Date).AddMinutes(4)
$userSess = $null
while ((Get-Date) -lt $deadline) {
  $out = & query session 2>&1 | Out-String
  foreach ($line in ($out -split "`r?`n")) {
    if ($line -match 'Administrator') {
      if ($line -match '\s(\d+)\s+') { $userSess = [int]$Matches[1] }
      break
    }
  }
  if ($userSess) { break }
  Start-Sleep -Seconds 10
}

if (-not $userSess) {
  W '没有 Administrator 会话（自动登录可能没生效）—— 需要人工 RDP 登一次'
  exit 1
}
W ('找到 Administrator 会话 #' + $userSess)

# --- 2. 会话若处于「断开」→ 转 console 保住桌面 ---
$out2 = & query session 2>&1 | Out-String
$isDisconnected = $false
foreach ($line in ($out2 -split "`r?`n")) {
  if ($line -match 'Administrator') {
    if ($line -notmatch '运行中|Active|已连接|Connected') { $isDisconnected = $true }
    break
  }
}
if ($isDisconnected) {
  W '会话处于断开状态 → tscon 转 console'
  cmd /c ('tscon ' + $userSess + ' /dest:console') 2>&1 | Out-Null
  Start-Sleep -Seconds 5
}

# --- 3. 拉 NapCat（用计划任务，Interactive logon 才能落在有桌面的会话）---
W '触发 Qqbot-StartNapCat-Once'
Start-ScheduledTask -TaskName 'Qqbot-StartNapCat-Once'
Start-Sleep -Seconds 10
$ok = [bool](Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)
W ('OneBot 3000 = ' + $(if ($ok) { 'LISTEN' } else { 'DOWN（可能需要扫码）' }))
W '=== 开机引导结束 ==='