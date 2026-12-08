# 大肥鱼云服务器 · 开机引导（v2，2026-12-08）
#
# 开机链条：
#   1. Windows 自动登录 Administrator（AutoAdminLogon=1）→ console 变成真桌面
#   2. 本任务（延迟 90 秒）触发
#   3. 等带用户名的会话出现（自动登录可能要 30~90 秒，最多等 4 分钟）
#   4. 会话状态是 Disconnected(4) → tscon 转 console，保住桌面
#   5. 拉 NapCat（带 UIN 快速登录）
#   6. 桥由 DaFeiYu-Bridge 任务负责（开机自启）

# 会话状态用 WTS API 判断（WTSConnectState），不靠 query session 的中文输出 ——
# 那个输出是 GBK 编码，在不同代码页下正则会误判「断开」。
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class WtsBoot {
  [DllImport("wtsapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool WTSQuerySessionInformation(IntPtr hServer, uint SessionId, int InfoClass, out IntPtr ppBuffer, out uint pcbBytes);
  [DllImport("wtsapi32.dll", SetLastError=true)]
  public static extern bool WTSFreeMemory(IntPtr pMemory);
}
'@

$ErrorActionPreference = 'Continue'
$root = 'C:\qqbot'
$log = Join-Path $root 'logs\boot-bootstrap.log'
New-Item -ItemType Directory -Force -Path (Join-Path $root 'logs') | Out-Null
function W([string]$m) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $m
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
  Write-Output $line
}

function Get-UserSessions {
  $h = [IntPtr]::Zero
  $out = @()
  for ($sid = 1; $sid -le 20; $sid++) {
    $buf = [IntPtr]::Zero; $len = 0
    if ([WtsBoot]::WTSQuerySessionInformation($h, [uint32]$sid, 5, [ref]$buf, [ref]$len) -and $buf -ne [IntPtr]::Zero) {
      $user = [System.Runtime.InteropServices.Marshal]::PtrToStringUni($buf)
      [WtsBoot]::WTSFreeMemory($buf) | Out-Null
      if ($user) {
        $b2 = [IntPtr]::Zero; $l2 = 0
        $st = -1
        if ([WtsBoot]::WTSQuerySessionInformation($h, [uint32]$sid, 8, [ref]$b2, [ref]$l2) -and $b2 -ne [IntPtr]::Zero) {
          $st = [System.Runtime.InteropServices.Marshal]::ReadInt32($b2)
          [WtsBoot]::WTSFreeMemory($b2) | Out-Null
        }
        $out += [pscustomobject]@{ Id = $sid; User = $user; State = $st }
      }
    }
  }
  return $out
}

W '=== 开机引导开始 ==='

# --- 1. 等带用户名的会话出现 ---
$deadline = (Get-Date).AddMinutes(4)
$sess = $null
while ((Get-Date) -lt $deadline) {
  $all = @(Get-UserSessions)
  $sess = @($all | Where-Object { $_.User -like '*Administrator*' })
  if ($sess.Count -gt 0) { break }
  Start-Sleep -Seconds 10
}

if ($sess.Count -eq 0) {
  W '没有 Administrator 会话（自动登录没生效？）—— 需要人工 RDP 登一次'
  exit 1
}
$t = $sess[0]
W ('找到 Administrator 会话 #' + $t.Id + ' state=' + $t.State)

# --- 2. state=4 是 Disconnected：转 console 保住桌面 ---
if ($t.State -eq 4) {
  W '会话处于断开状态 -> tscon 转 console'
  cmd /c ('tscon ' + $t.Id + ' /dest:console') 2>&1 | Out-Null
  Start-Sleep -Seconds 5
} else {
  W ('会话状态正常 (state=' + $t.State + ')，不处理')
}

# --- 3. 拉 NapCat（Interactive 任务才会落在有桌面的会话）---
W '触发 Qqbot-StartNapCat-Once'
Start-ScheduledTask -TaskName 'Qqbot-StartNapCat-Once'
Start-Sleep -Seconds 15
$ok = [bool](Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)
W ('OneBot 3000 = ' + $(if ($ok) { 'LISTEN' } else { 'DOWN（可能需要扫码）' }))
W '=== 开机引导结束 ==='