# page-craft —— 前端页面美化 Skill

装在 `~/.agents/skills/page-craft/`，全局生效，任何项目都能调。

**版本管理**：本目录是唯一改稿处，同时镜像到 qqbot 仓库 `skills/page-craft/`（分支 `linux-migration-2026-12-10`），
改完跑一次同步 + 提交即可留档；本机这份才是被实际加载的那份。

```powershell
powershell -ExecutionPolicy Bypass -File <qqbot仓库>\tools\sync-page-craft.ps1 -Commit -Push
```

同步脚本逐文件复制并清掉源里已删的旧文件，仓库里的镜像与本机这份始终一致。

## 它做什么

做前端页面、改页面观感、写 UI 规范时用它。核心立场：**整体气质优先** ——
一个页面像不像人做的，第一眼就能看出来；排版、配色、细节排在这后面。

## 默认路线：照抄前端库

先去找库里现成的整页 / 整块，找到了就照抄（只换 token 与内容）；库里没有再自己反推。
**「照抄」的判定**：页面里的控件必须是**库里的那个组件本身**，不是自己写 CSS 仿一个。

现成的取源入口：

- **Mantine UI** —— ui.mantine.dev，123 个现成响应式区块，全部免费。
  源码 `github.com/mantinedev/ui.mantine.dev`（分支 master），区块在 `lib/<区块>/` 下。
  这是目前唯一有现成完整落地页区块的免费库。
- **shadcn/ui registry** —— `/r/styles/new-york-v4/dashboard-01.json` 这样的整页 block，
  一个 JSON 里有整页所有文件 + 依赖清单。

取法、路径映射、踩坑清单见 `references/library-installation.md`。

## 怎么用

直接跟 Agent 说要做页面、做落地页、改页面观感、给项目定配色、挑组件库、
美化投屏页等，它会自动加载本 Skill。

第一次用也可以直接跑：

    node `~/.agents/skills/page-craft/scripts/init-page.mjs` <目录> --name `页面名` --type landing

会生成 index.html（已带刻度、字体分工、破方正的阶梯类、唯一动效、focus-visible）
+ DESIGN.md + 设计决策记录.md 三份。

## 目录

- `SKILL.md` —— 主流程与全部硬规矩
- `references/taste.md` —— 审美与否决项、刻度、文案规则（**先看这个**）
- `references/layout.md` —— 版面变化手册：怎么破方正
- `references/structure.md` —— 从产品内容反推页面结构
- `references/libraries.md` —— 10 个前端库索引、选型表、许可红线
- `references/library-installation.md` —— 照抄路线：从库里取整页 + 踩坑清单
- `references/exemplars.md` —— 三个范例项目说明
- `references/reference-sites.md` —— 30 个参照物站 + 9 个反面教材
- `references/assets.md` —— CDN 白名单与授权红线
- `references/quality-gates.md` —— 上线检查清单
- `references/intake.md` —— 该问什么、怎么问
- `assets/skeleton.css` —— 无审美的骨架（只有刻度）
- `templates/` —— DESIGN.md / 设计决策记录 / 评审清单模板
- `scripts/check-design.mjs` —— 零依赖校验器
- `scripts/init-page.mjs` —— 一键生成合规骨架
- `examples/` —— 四个可运行范例（见下）

## 范例

| 范例 | 目录 | 技术 | 路线 |
|---|---|---|---|
| 落地页 | `examples/landing-single-file/` | 单文件 HTML，零依赖 | 自己反推，手法抄 Mantine UI |
| 后台仪表盘 | `examples/dashboard-shadcn/` | Vite + React + Tailwind v4 + shadcn/ui | 照抄 registry 整页 |
| 内容页 / 文档页 | `examples/docs-mantine/` | Vite + React + Mantine 9 | 照抄 Mantine UI 原组件 |
| 落地页（对照） | `examples/landing-mantine/` | Vite + React + Mantine 9 | 照抄 Mantine UI 原组件 |

每个范例都带 DESIGN.md 与设计决策记录.md。

## 校验器

    node `~/.agents/skills/page-craft/scripts/check-design.mjs` <项目目录>

0 error 才算过。warning 要逐条看：修，或者写进设计决策记录说明为什么接受。

DESIGN.md 里的 `route: copy` 表示这一页走照抄路线，
校验器会按库的刻度查（圆角、字号、单主按钮这些不再按默认档的规矩）。

## 规则从哪来

全部来自 98 轮逐条拍板，来源表在 `references/taste.md` 末尾。
其中最关键的几次改判：

- 「方正」是对**版面**的评价，不是对字体的评价（字号与字体分工解决不了）
- 破方正只有**竖排**被认可，且一页最多一处
- **加法不如减法**：一轮里加五种手法，用户只认一种
- 但也不能减到太空 —— 要**照抄库的密度**
- 默认路线最终定为**照抄前端库**
