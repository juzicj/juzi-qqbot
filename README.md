# 大肥鱼 · QQ 人格机器人

本地运行的 QQ 人格机器人：经 NapCat（OneBot）接入，由 `bridge.mjs` 调用 DeepSeek 回复，带记忆、情绪和夜间仪式。可选接入 ESP32 语音板。

主战场已迁到 **Linux 云服务器**（2026-12-10 起），Windows 本机那套已停。本仓库只含源码、文档与配置模板，不含密钥、真实记忆或运行时数据。当前 Linux 迁移成果在 `linux-migration-2026-12-10` 分支；`main` 与 `qqbot` 是历史分支。

## 架构定位（准确说法）

**主程序 = 单进程 / 单线程 / 零 npm 依赖 / 无数据库服务。外围 = 进程隔离。** 面试或介绍时按这个说，别用"微服务"（不准确）也别说"纯单体"（忽略了外围进程）。

| 层 | 实现 | 说明 |
|---|---|---|
| 主程序 `bridge.mjs` | Node.js 单线程 ESM，**11815 行单文件** | 只 import `node:` 内置模块（http/fs/crypto/child_process...），零第三方包。没有 `package.json`，没有 `node_modules` |
| 模块 | `lib/` 下 11 个 `.mjs` | 手写模块系统，用相对 import 串起来，不是 npm 包 |
| 数据 | `state/` 下 75 个 JSON 文件 | **没有数据库服务**（无 MySQL/Redis/sqlite 进程）。写入是「读整份 → 改 → 写 tmp → rename」原子写 |
| 容错 | 226 个 try 块 + 顶层 `uncaughtException` | 漏网异常 `process.exit(1)`，靠 systemd 自动拉起——**刻意设计的"崩溃即重启"自愈策略**，不是缺陷 |
| 外围进程 | 6 个 systemd 单元 + Docker | `qqbot-bridge` / `qqbot-napcat` / `qqbot-sf-tts` / `qqbot-showcase` / `qqbot-tunnel` / `qqbot-qr-sync`，NapCat 跑容器，各司其职、故障隔离 |
| 回退链路 | `dsh` CLI（独立子系统，191 个 npm 包） | 直连 DeepSeek 失败时才走，**不属于桥本体**，不破坏"主程序零依赖"的说法 |

> 为什么这么设计：单机、16 个用户、数据不到 1MB，加依赖/上数据库只会多一个坏点和一个故障面。要扩展，第一步是 SQLite WAL，不是 MySQL。可移植性是拷文件夹就跑，代价是单线程撞上 CPU 密集任务会阻塞。

```
QQ 用户 ──▶ NapCat(:3000) ──HTTP POST──▶ bridge.mjs(:15500) ──▶ DeepSeek API / dsh CLI
   ▲                                              │
   └──────── OneBot API（发回私聊/群）◀───────────┘
```

## 依赖

- Windows（路径和守护脚本按 Windows 编写）
- [Node.js](https://nodejs.org/)（建议 18+；桥本身是零 npm 依赖的 ESM）
- [NapCat](https://github.com/NapNeko/NapCatQQ) 或其他 OneBot 实现，HTTP API 默认 `http://127.0.0.1:3000`
- DeepSeek API Key（直连 `directApi`，或使用本机 dsh CLI 作为回退）
- 可选：Python 3.11+（画图、OCR、邮件、语音转写）
- 可选：ESP32 语音栈（见 `_esp32server/README_语音接入.md`）

大体积运行时不要放进本仓库，需在本机自行安装或拷贝：

- `napcat/`：NapCat
- `dsh/`、`dsh-home/`：dsh CLI 及其家目录
- `cache/`：Whisper / OCR 等模型

## 配置

1. 复制 `config.example.json` 为 `config.json`（必须是 **UTF-8 无 BOM**）。
2. 按本机环境填写路径、端口和白名单。示例里的 QQ 号都是占位符：
   - `1000000001`：机主
   - `1000000002`：机器人自己
   - `1000000003` 起：其他私聊白名单
   - `3000000001`：群白名单

   **仓库是脱敏版**：文档与代码里的 QQ 号、服务器 IP、姓名、好友昵称、本机用户名都换成了占位值；真实值放在 `config.json`、环境变量和服务器配置里，一律不进代码库。
3. 填入密钥，**不要提交 `config.json`**：
   - `mail.auth`：邮箱 SMTP 授权码（可同时用环境变量 `QQ_MAIL_AUTH`）
   - `onebot.token`：若 NapCat 启用了 token
   - DeepSeek / SiliconFlow 等 API Key 按你使用的通道配置；语音 TTS 另见 `_esp32server/llm_proxy/sf_tts.example.json`（复制为 `sf_tts.json`）
4. 默认 `policy.allowAll` 为 `false`。不要对公网或任意好友打开它。
5. 改完 `config.json` 必须重启桥：配置在启动时读入内存。

人设在 `workspace/AGENTS.md`。记忆检索逻辑在 `lib/memory-retrieve.mjs`。


## 本机落地

这一步是在本机把源码跑起来，还不是把正在运行的机器人部署到云服务器。

1. 克隆仓库（默认分支就是 `linux-migration-2026-12-10`；`main`、`qqbot` 是历史分支，不要用）：

```powershell
git clone https://github.com/juzicj/juzi-qqbot.git qqbot
cd qqbot
```

2. 在项目根目录运行 `node tools/setup.mjs`。没有 `config.json` 时才会从 `config.example.json` 复制，已有文件不会覆盖。脚本会列出还要填的 QQ 号和密钥。
3. 按提示编辑 `config.json`（必须是 **UTF-8 无 BOM**）：把占位 QQ 号改成真实号码，填入 DeepSeek API Key（按你使用的通道），邮件授权码和 OneBot token 按需填写。模板里的路径按项目根目录解析，也可以继续写绝对路径。`python` 默认走 PATH。`ffmpeg`、breeze、asr、`watchdog.napcatDir`、`dsh.node`、表情筛查脚本 `sticker.screenScript`、唱歌体检用的 `rvc.dir` 等本机依赖先留空，装好后再填相对或绝对路径。若要用 dsh 作为回退，把 `dsh.node` 写成 PATH 上的 `node`，或填写 node.exe 的绝对路径。不要把 `config.json` 提交进 git。
4. 自行安装 [NapCat](https://github.com/NapNeko/NapCatQQ)，并把事件上报到桥地址（默认 `http://127.0.0.1:15500`）。如果要用 dsh 作为回退，再自行放置 `dsh/` 和 `dsh-home/`。把 NapCat 安装目录填进 `watchdog.napcatDir`（相对项目根或绝对路径均可）。
5. 在项目根目录启动：`node tools/keep-alive.mjs`（只跑桥则用 `node bridge.mjs`）。
6. 打开 `http://127.0.0.1:15500/health` 确认正常后，用白名单账号私聊试一句，再用 `node tools/patrol.mjs` 看状态。

## 运行

在项目根目录：

```powershell
# 推荐：守护进程（拉起桥；若已配置 NapCat 路径，也会照看 QQ 客户端）
node tools/keep-alive.mjs

# 只启动桥
node bridge.mjs
```

`start-all.ps1` 和 `tools/启动守护.bat` 也是转到 `keep-alive.mjs`。起来后本机可访问 `http://127.0.0.1:15500/health`（默认端口以配置为准）。不要调用已经不存在的 `keep-alive.vbs`，也不要只等计划任务「大肥鱼守护」自动补活（该任务若把 Duration 写成和 Interval 一样长，到期后就不会再触发）。仓库不会改你电脑上已有的计划任务。

常用命令：

```powershell
node tools/patrol.mjs                 # 一行状态
node tools/check.mjs                  # 全量体检
node tools/restart-bridge.mjs         # 安全重启（等空闲再切）
node tools/test-memory-retrieve.mjs   # 记忆检索合成测试
node tools/demo-memory-retrieve.mjs   # 记忆检索对照演示（合成数据）
```

### 人格一致性判定器（2026-12 起）

把「她像不像她自己」变成可重跑的数字：规则集 + 判定器 + 回归测试集 + PCS。

```bash
node tools/persona-judge.mjs        # 判定历史回复，算一致率，导出回归集
node tools/persona-kappa.mjs        # 判定器效度（与人工标注对比，算 Cohen's κ）
node tools/persona-sample.mjs       # 采样 + 算 PCS（要花 API 额度）
node --test "test/*.test.mjs"       # 单元测试（41 条）
```

| 文件 | 说明 |
|---|---|
| `tools/persona-rules.mjs` | 10 条规则，每条带 `AGENTS.md` 行号出处，hard/soft 分层 |
| `tools/persona-judge.mjs` | 扫全部历史，算一致率，定位低分，导出 834 条回归集 |
| `tools/persona-sample.mjs` | 真实调模型采样，算自洽率与 PCS |
| `tools/persona-kappa.mjs` | 判定器 vs 人工标注，算 Cohen's κ |
| `tools/persona-ab*.mjs` | 配对 A/B 实验（修 prompt 前后的显著性检验） |
| `lib/will-gate.mjs` | 主动行为意愿门（三层：本地信号 → LLM 评审 → 决策） |
| `test/` | 单元测试（意愿门 22 + 人格规则 19） |

> 判定单位：**一行日志 = 一个已发送气泡**（`sendBubbles` 每发一个就记一行），
> 一轮回复 = 同收件人连续、中间没人插话的一组气泡。


## 公网展示页（可选）

`tools/showcase.mjs` 是一个独立进程，只读地展示她今天在干什么、最近聊了什么，页面里还能直接跟她对话和发语音。它不写任何状态、不碰 OneBot，挂了也不影响她聊天。

```bash
SHOWCASE_PORT=8080 SHOWCASE_HOST=0.0.0.0 \
SHOWCASE_TOKEN=写操作的令牌 \
SHOWCASE_PUBLIC_HOST=你的服务器地址 \
SHOWCASE_OWNER=真实机主QQ \
node tools/showcase.mjs
```

- 只读接口：`/api/state`、`/api/chat?date=`、`/api/search?q=`、`/api/voice/<key>.mp3`
- 对话接口：`/api/webchat`（文字）、`/api/webvoice`（音频，服务端转码后交云端听写）
- 网页对话不落盘：上下文、合成语音、额度计数全在进程内存，重启即忘；**展示期默认不限量**（`SHOWCASE_UNLIMITED` 缺省为 1），想恢复限流就设 `SHOWCASE_UNLIMITED=0` 后重启。限流阈值：每分钟 6 句 / 每人每天 30 句 / 全站每天 300 句，语音另算 10 条/人/天（`SHOWCASE_PER_IP_DAY`、`SHOWCASE_VOICE_PER_IP_DAY` 可调）
- 展示页本身不含公网地址，部署时用 `SHOWCASE_PUBLIC_HOST` 注入；机主 QQ 用 `SHOWCASE_OWNER` 注入，代码里只留占位号 `1000000001`
- **电脑端要能直接说话，页面必须走 https**：`getUserMedia` 只在 secure context 可用，`http://IP:8080` 下 `navigator.mediaDevices` 是 `undefined`，页面会自动降级成"传一段录音"。没有域名时用 `cloudflared` 临时隧道即可（`qqbot-tunnel.service`，`qqbot-tunnel-url` 取当前地址），细节见 `docs/cloud-server/备份与https-2026-12-11.md`

## 最近这几轮做了什么（2026-12）

四份文档，按读的顺序：

| 文档 | 回答什么问题 |
|---|---|
| [人格一致性判定器与 PCS](docs/人格一致性判定器与PCS-2026-12-18.md) | 「她像不像她自己」怎么变成可重跑的数字？判定单位是什么？κ 是多少？ |
| [GitHub 同类项目对照](docs/GitHub同类项目对照-2026-12-19.md) | 同赛道 18 个项目精读，各自优缺点，大肥鱼缺什么？ |
| [主动行为意愿门](docs/主动行为意愿门-2026-12-19.md) | 定时器只管「什么时候」，意愿门管「她想不想说」。三层结构与实测 |
| [修改优化路径](docs/修改优化路径-2026-12-19.md) | 接下来按什么顺序改？每条的依据、依赖、验收是什么？ |

一句话串起来：**先把「她是谁」变成可测量的（判定器 + 回归集 + CI），
再把主动行为从「到点就发」改成「她想发才发」（意愿门），
然后照着调研结论和实测数据排后续四步。**


## 目录

| 路径 | 说明 |
|---|---|
| `bridge.mjs` | 桥本体（Node，零 npm 依赖） |
| `config.example.json` | 配置模板，无密钥 |
| `lib/` | 记忆检索、情绪、语音、意愿门、自检等模块 |
| `tools/` | 守护、巡检、测试、画图、邮件、人格判定器等脚本 |
| `test/` | 单元测试（`node --test "test/*.test.mjs"`） |
| `skills/dafeiyu-memory/` | 记忆系统说明 |
| `docs/` | 项目地图、补强路线、语音说明等 |
| `workspace/` | 人设（`AGENTS.md`）与运行时产出目录 |
| `_esp32server/` | 语音栈说明与 C3 固件源码（不含安装包和密钥） |

不在本仓库中的本机目录：`state/`（记忆与会话）、`logs/`、`cache/`、`napcat/`、`dsh/`。

## 三条注意

1. 项目路径不要改成含中文或空格的目录名：NapCat 启动器在非 ASCII 路径下可能截断参数。
2. `config.json` 必须是 UTF-8 无 BOM；部分 PowerShell 脚本（如 `start-voice-stack.ps1`）则需要带 BOM，否则 Windows PowerShell 5.1 可能乱码。
3. 不要把真实记忆、聊天日志、授权码或 API Key 提交进 git。

## 文档

先看 `docs/项目地图-2026-11-22.md` 和 `_改之前先看这个.md`。ESP32 语音与 C3 副屏见 `_esp32server/README_语音接入.md` 和 `_esp32server/C3开发指南.md`。C3 固件复制 `firmware/c3/config.example.py` 为 `config.py` 后填写本机 WiFi，不要把密码提交进仓库。

### 云服务器（Linux / 阿里云，当前生效）

2026-12-10 起主战场迁到阿里云 Ubuntu ECS（<ALIYUN_IP>，部署根 `/opt/qqbot`），Windows 本机与腾讯云 Windows Server（<LEGACY_TX_IP>）那套已停。先看：

- `docs/cloud-server/Linux迁移验收-2026-12-10.md` —— 本机的实测验收、两版 config 差异逐项判定、state 记忆数据核对、运维铁律
- `docs/cloud-server/运维手册-服务器原件.md` —— 服务/日志/扫码/常用命令速查
- `docs/cloud-server/交接-2026-12-10-服务器原件.md` —— 迁移全过程
- `docs/cloud-server/备份与https-2026-12-11.md` —— 三层备份（state + workspace + 本机异地）怎么恢复，以及 https 隧道为什么这么搭、边界在哪

`docs/cloud-server/` 下其余标着 <LEGACY_TX_IP> / `C:\qqbot` 的文件是 Windows Server 时代的历史存档，仅作参考。

> 安全：`config.json`、`sf_tts.json`、`dsh-home/.credentials.yaml` 均含真实密钥，权限 600，不要提交进 git。
