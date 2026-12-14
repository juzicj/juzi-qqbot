# exemplars.md —— 三个范例项目

每个范例都是**可运行的完整工程**，照抄时直接看它，不要凭印象重写。

| 范例 | 目录（工作区） | 技术 | 用哪条路线 | 线上 |
|---|---|---|---|---|
| 落地页 | `D:\ai应用\page-craft-landing\v9\index.html` | 单文件 HTML，零依赖 | **默认档：自己反推**，但版面手法照抄 Mantine UI | `/landing/` |
| 后台仪表盘 | `D:\ai应用\page-craft-landing\dashboard\` | Vite + React + Tailwind v4 + shadcn/ui | **照抄档**：直接取 shadcn registry 的 `dashboard-01` 整页 | `/dash/` |
| 内容页 / 文档页 | `D:\ai应用\page-craft-landing\mantine-docs\` | Vite + React + Mantine 9 | **照抄档**：直接用 Mantine UI 的原组件（`TableOfContents` / `TableOfContentsFloating` / `CommentSimple` / `EmailBanner`） | `/mantine-docs/` |

另有一个「照抄落地页」的对照版本：
`D:\ai应用\page-craft-landing\mantine-landing\`（Vite + Mantine 9，用 Mantine UI 的
`HeroBullets` / `StatsGrid` / `FeaturesTitle` / `FaqWithHeader` / `FooterSimple` 原组件）→ `/mantine/`

仓库里也各有一份源码：
`C:\Users\20758\Desktop\qqbot\tools\qingdan-dashboard`、
`…\tools\qingdan-mantine-landing`、`…\tools\qingdan-mantine-docs`、
`…\tools\landing\`（落地页单文件）。

## 看范例时看什么

1. **结构从哪来** —— 每个区块的顺序对应「这一页的任务」，不是模板顺序
2. **密度** —— 落地页看 v9：十个手法同时在场，不空
3. **照抄的边界** —— 内容与 token 换成自己的，结构与组件保持库的
4. **决策记录** —— 每个范例都带 `设计决策记录.md`，写明取舍与放弃了什么

## 落地页现在有三个版本（都是同一个内容，三种做法）

| 线上地址 | 本地 | 做法 |
|---|---|---|
| `/landing/` | `D:\ai应用\page-craft-landing\v11\index.html` | **真·库组件版**：Basecoat 的 `.btn` / `.card` / `.table` / `.badge` + 真 Lucide 图标（CDN）+ 研究总结的数值与动效参数 |
| `/landing/hand/` | `D:\ai应用\page-craft-landing\v10\index.html` | 手写版：自己写 CSS 仿库的手法，十二层动效 |
| `/landing/basecoat/` | `D:\ai应用\page-craft-landing\v11\basecoat-sera.html` | 同 v11，换 Basecoat 的另一个皮肤包（sera，8px 圆角） |

**「照抄」的两种验证方式并存**：
- 想看「完全用库组件」是什么效果 → `/landing/`
- 想看「自己写但照抄库的密度与手法」是什么效果 → `/landing/hand/`

其余两个范例：

| 线上地址 | 本地 | 做法 |
|---|---|---|
| `/dash/` | `D:\ai应用\page-craft-landing\dashboard\` | 照抄 shadcn registry 的 `dashboard-01` 整页 |
| `/mantine/` | `D:\ai应用\page-craft-landing\mantine-landing\` | 照抄 Mantine UI 的 `HeroBullets` / `StatsGrid` / `FeaturesTitle` / `FaqWithHeader` / `FooterSimple` 原组件 |
| `/mantine-docs/` | `D:\ai应用\page-craft-landing\mantine-docs\` | 照抄 Mantine UI 的 `TableOfContents` / `TableOfContentsFloating` / `CommentSimple` / `EmailBanner` 原组件 |

## 三个 React 范例都带同一套动效层

§src/motion.ts§ + §src/motion-ui.tsx§ + §src/motion.css§（三个工程各一份，引擎统一 **Motion**：`npm i motion`，MIT）：

| 层 | 落地方式（Motion） |
|---|---|
| 入场编排 / 滚动揭示 | §inView§ 触发 + §animate§ 关键帧，**带位置兜底扫描**（快速滚动不会跳过元素） |
| 数字上数 | §animate(0, target, { onUpdate })§，金额 / 指标 / 合计；**duration 单位是秒**，毫秒要先换算 |
| 行错峰 | §animate(cells, …, { delay: index × 55ms })§；翻页 / 换标签新增的行由 MutationObserver 点亮 |
| 区块序列落位 | 容器标 §data-sequence§，子元素按 80ms 步进依次落位（24px 位移）—— 侧栏菜单、统计卡、功能卡这类一组内容用 |
| 分层跟随（视差感） | 容器标 §data-parallax="0.03"§，随滚动按速度移动（速度越大走得越快），位移写进 §--px§ 由 CSS 合成，幅度封顶 ±90px；速度分层：孤立物件最快 / 内容层居中 / 区块底最慢，相邻差 ≤ 0.01；零构建页与 React 页共用同一套约定 |
| 弹层与标签页切换 | §--tw-duration: 220ms§ + §--tw-ease: cubic-bezier(.22,1,.36,1)§，面板淡入上移 6px |
| 顶部进度条 | §useScroll().scrollYProgress§ → §<motion.span style={{ scaleX }} />§ |
| 导航变实底 | §useScroll§ + §useMotionValueEvent§（80px） |
| 回到顶部 | §AnimatePresence§ + §initial/animate/exit§，阈值 = **可滚动高度 × 40%**（下限 120px） |
| 卡片上浮 / 按钮缩放 / 图标位移 | 2–3px 幅度，只做位移不做旋转（CSS；Motion 收尾后交回 transform，hover 才不被覆盖） |
| focus 态 | 输入框聚焦时边框转品牌色 + 柔光环 |
| 减少动态效果 | §useReducedMotion§ → 直接落终态，不做补间 |

**每个动效都要能回答「它在表达什么内容变化」** —— 装饰性水印、漂浮大字、鼠标跟随一律不做。

## 三条取源路线（按项目技术栈选）

| 情况 | 走哪条 | 怎么取 |
|---|---|---|
| 零构建、单文件 HTML | **Basecoat CDN** | 一行 `<link>`，语义 class，不用 React |
| 有 React 工程，要现成落地页 | **Mantine UI** | `ui.mantine.dev`，区块源码在 `lib/<区块>/`，raw.githubusercontent 取 |
| 有 React 工程，要现成后台 | **shadcn registry** | `/r/styles/new-york-v4/<块名>.json`，一个 JSON 包含整页所有文件 |

