# 大肥鱼云服务器 · RDP 会话保活（v3，2026-12-08）
#
# 为什么需要：
#   QQ 是 GUI 程序，必须依附一个有桌面的会话。它曾跑在 session 2（你的 RDP 会话）里，
#   你一断开 RDP，Windows 拆掉那个会话的桌面，QQ 拿不到消息循环就整个退出 ——
#   2026-12-04/05/06 三次断线都是这么来的。
#
# 做什么：
#   找到「有桌面（explorer 在跑）但状态是断开」的会话，把它 tscon 转回 console。
#   转过去之后桌面保住，QQ 不死。
#
# 安全约束（重要）：
#   1) 只处理状态为「断开」的会话 —— 你正在用的 RDP 会话（运行中）绝不会被顶掉。
#   2) 只在 console 还没有桌面会话时才转 —— 避免把 console 上已有的会话（QQ 在那）顶掉。
#   3) 绝不杀任何进程。

$ErrorActionPreference = 'Continue'
$root = 'C:\qqbot'
$log = Join-Path $root 'logs\session-keepalive.log'
New-Item -ItemType Directory -Force -Path (Join-Path $root 'logs') | Out-Null

Add-Type @'
using System;
using System.Runtime.InteropServices;
public class WtsKeep {
  [DllImport("wtsapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern bool WTSQuerySessionInformation(IntPtr hServer, uint SessionId, int InfoClass, out IntPtr ppBuffer, out uint pcbBytes);
  [DllImport("wtsapi32.dll", SetLastError=true)]
  public static extern bool WTSFreeMemory(IntPtr pMemory);
}
'@

function W([string]$m) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $m
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

$WTSUserName = 5
$WTSConnectState = 8
$h = [IntPtr]::Zero

# --- 枚举所有会话：id / 用户名 / 连接状态 ---
$sessions = @()
for ($sid = 1; $sid -le 20; $sid++) {
  $buf = [IntPtr]::Zero; $len = 0
  if ([WtsKeep]::WTSQuerySessionInformation($h, [uint32]$sid, $WTSUserName, [ref]$buf, [ref]$len) -and $buf -ne [IntPtr]::Zero) {
    $user = [System.Runtime.InteropServices.Marshal]::PtrToStringUni($buf)
    [WtsKeep]::WTSFreeMemory($buf) | Out-Null
    if (-not $user) { continue }
    $buf2 = [IntPtr]::Zero; $len2 = 0
    $state = -1
    if ([WtsKeep]::WTSQuerySessionInformation($h, [uint32]$sid, $WTSConnectState, [ref]$buf2, [ref]$len2) -and $buf2 -ne [IntPtr]::Zero) {
      $state = [System.Runtime.InteropServices.Marshal]::ReadInt32($buf2)
      [WtsKeep]::WTSFreeMemory($buf2) | Out-Null
    }
    $sessions += [pscustomobject]@{ Id = $sid; User = $user; State = $state }
  }
}

if ($sessions.Count -eq 0) {
  W '没有任何带用户名的会话（可能刚开机还没自动登录，或需要人工 RDP 登一次）'
  exit 0
}

# --- 哪些会话有桌面（explorer 在跑）---
$explorerSessions = @(Get-Process explorer -ErrorAction SilentlyContinue | Select-Object -ExpandProperty SessionId -Unique)

# --- console 当前有没有桌面会话 ---
$consoleBusy = $false
foreach ($s in $sessions) {
  if ($explorerSessions -contains $s.Id) {
    # 用 WTS 查询该会话绑定的控制台归属不可靠，改用：若该会话状态不是断开，视为占位
    if ($s.State -ne 4) { $consoleBusy = $true }
  }
}

$desc = ($sessions | ForEach-Object { $_.User + '#' + $_.Id + ':state' + $_.State }) -join ', '
W ('sessions: ' + $desc + ' | desktop_sessions: ' + ($explorerSessions -join ','))

# state: 0=Active 1=Connected 4=Disconnected 5=Idle
$disconnected = @($sessions | Where-Object { $_.State -eq 4 -and $explorerSessions -contains $_.Id })

if ($disconnected.Count -eq 0) {
  W '没有断开的桌面会话，无需处理'
  exit 0
}

if ($consoleBusy) {
  W ('console 上已有活跃桌面会话，不动（避免把 QQ 所在会话顶掉）')
  exit 0
}

$target = $disconnected[0]
W ('会话 #' + $target.Id + ' (' + $target.User + ') 有桌面但已断开 -> tscon 转 console')
cmd /c ('tscon ' + $target.Id + ' /dest:console') 2>&1 | Out-Null
Start-Sleep -Seconds 4
$after = @(Get-Process explorer -ErrorAction SilentlyContinue | Select-Object -ExpandProperty SessionId -Unique)
W ('转完后有桌面的会话: ' + ($after -join ','))