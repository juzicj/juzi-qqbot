# 云服务器运维文件

这些文件只对腾讯云服务器（<旧服务器公网IP>）有意义，本机跑 QQ 机器人用不到。

## 文件

| 文件 | 实际位置 | 说明 |
|---|---|---|
| `keepalive-cloud.mjs` | `C:\qqbot\tools\` | 云服务器专用守护。计划任务 `Qqbot-KeeperCloud` 调它，开机自启 |
| `start-napcat.bat` | `C:\qqbot\tools\` | 拉起 NapCat。计划任务 `Qqbot-StartNapCat-Once` 调它 |

这里放的是副本，方便查阅；**实际生效的是 `tools\` 下的那份**。

## 为什么不用本机的 keep-alive.mjs

本机 `tools/keep-alive.mjs` 有两处对服务器致命：

1. 用 `NapCatWinBootMain.exe [UIN]` 拉起 —— 服务器装的是 Shell 版，必须**不带任何参数**
2. 探不到就 `taskkill` 整个 QQ —— 在服务器上等于把刚登上的号踢下去

云服务器专用守护的四个场景：

| 情况 | 动作 |
|---|---|
| 桥没起来 | 拉起桥（bridge.mjs） |
| QQ 进程没了 | 触发计划任务拉 NapCat |
| QQ 在但 NapCat 启动器没了 | 重新触发（上次注入没成功的半死状态） |
| 二维码还在刷新 | **绝不杀进程**，等人扫码 |

## 会话约束（最容易踩的坑）

拉 NapCat **必须**走计划任务 `Qqbot-StartNapCat-Once`（Interactive logon），
它会落在 session 2（RDP 交互会话），和 QQ 同一个会话。

从 SSH / session 0 直接 spawn，进程会落在 session 0，拿不到 GUI 和登录态 ——
表现就是「进程起来了但 OneBot 不监听」。这正是 2026-12-06 那次重启失败的原因。

## 常用命令

```powershell
Get-Content C:\qqbot\logs\keepalive-cloud.log -Tail 20 -Encoding UTF8
node C:\qqbot\tools\patrol.mjs
Start-ScheduledTask -TaskName 'Qqbot-StartNapCat-Once'
```

## 详细诊断记录

见 `../云服务器部署现状-2026-12-07.md`。
