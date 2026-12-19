# 云服务器运维文件

> ⚠️ **2026-12-10 起主战场已迁移到 Linux**。下面这套 Windows Server 文档是**历史存档**，
> 只对腾讯云 Windows 服务器（<LEGACY_TX_IP>）有意义，那台机器上的 bot 已停。
> **当前生效的是阿里云 Ubuntu ECS（<ALIYUN_IP>）**，先看这份：
> - **[长期运维手册-2026-12-10.md](长期运维手册-2026-12-10.md)** ← **长期用这个**：人格漂移自检、日常 SOP、回滚、故障决策树
> - **[Linux迁移验收-2026-12-10.md](Linux迁移验收-2026-12-10.md)** ← 一次性验收报告：逐文件对比 + 差异判定 + 情绪漂移排查实录
> - **[Linux线上现状-2026-12-14.md](Linux线上现状-2026-12-14.md)** ← 迁移后首次实机复核：当前运行水位 + 两个待收的口子（情绪遮罩、异地备份停更）
> - **运维手册-服务器原件.md** ← 日常操作速查（服务/日志/扫码/命令）
> - **交接-2026-12-10-服务器原件.md** ← 迁移全过程记录（凌晨到下午修了什么）

---

## 文件（以下为 Windows Server 时代存档）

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

## 2026-12-07 体检结论

| 项 | 状态 |
|---|---|
| 桥 bridge.mjs | ✅ ok，15500 监听 |
| dsh（梦/日志/总结/预测） | ✅ 已装 0.2.1-rc.2 + headless profile，`/memoir` 实测 98s 返回 200，写出第37天回忆录 |
| 守护 Qqbot-KeeperCloud | ✅ Running，实测桥掉了 102 秒内自动拉回 |
| 计划任务 | ✅ DaFeiYu-Bridge=Ready、Qqbot-KeeperCloud=Running；DaFeiYu-KeepAlive 故意 Disabled |
| 记忆数据 | ⚠️ 产物停在 12-03/12-04（dsh 缺失那两天空跑），已清 dream/nightWork 的失效标记，明晚 00:10、03:10 会补跑 |
| OneBot :3000 | ❌ **待扫码** —— QQ 未登录，NapCat 已就绪，二维码每 2 秒刷新，守护写到 `C:\qqbot\qr.png` |
| 磁盘 | ✅ 1.78GB（清理了已安装完的 JDK/MySQL 压缩包，腾出 1.56GB） |
| 内存 | ⚠️ 4GB 总量，可用仅 240MB，8 个项目挤在一起 |

## 仪式排期（服务器时间）

```
23:50  夜间仪式  写日记 + 收记忆 + 调好感
00:10  做梦
03:10  深夜工作  补日志 + 压缩摘要 + 预测
04:00  深度体检
20:00  固定唱歌（每天 1 首）
```

## 详细诊断记录

见 `云服务器部署现状-2026-12-07.md`（同目录）。
