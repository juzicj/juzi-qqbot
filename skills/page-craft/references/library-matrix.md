# library-matrix.md —— 前端库索引（研究总结沉淀）

来源：用户整理的《前端库研究总结》（2026-12-12），含约 150 个库的星数、许可证、最近提交与十个库的页面截图。
本文件是**选型时的速查表**；星数会变，看数量级即可。

## 一、结论先说

1. **页面好不好看，主要取决于间距、配色、字体和布局，不是用了哪个库。**
2. **先改「系统」，再考虑特效。** 先把 4px 网格、中性色阶、字号层级、留白理顺，
   再删掉紫渐变、发光、emoji 这类 AI 味。特效库只做点缀：**一屏最多一个亮点**。
3. **特效库与「去 AI 味」有冲突**：Magic UI 的 border-beam、彩色描边光在演示里很「高级」，
   但 unslop 明确把彩色 glow、霓虹边框当 AI 味。走产品感时，要么不用，要么只在一个
   高亮卡片上做极克制的流光。

## 二、零依赖 / 原生可用（不依赖 React，可直接 CDN 或复制）

适合单文件、零构建的页面（大肥鱼展示页那一类）：

| 库 | 许可 | 用法 | 用途 |
|---|---|---|---|
| **Basecoat** | MIT | CDN | shadcn 风格的纯 HTML/CSS，**单文件页首选** |
| daisyUI | MIT | CDN（带 @tailwindcss/browser） | 组件类 + 35 主题 |
| **Lucide** | ISC | UMD 浏览器版 | 统一线条图标，**页面图标首选** |
| Tabler Icons | MIT | SVG 内联 | 6,500+ 图标 |
| anime.js | MIT | CDN / 可内联 | 通用动画引擎（比 GSAP 许可宽松） |
| **motion** | MIT | CDN（原生 JS 版） | 动画引擎，React 版同名 |
| Frappe Charts | MIT | CDN | 简洁 SVG 图表 |
| ECharts / Chart.js | Apache-2.0 / MIT | CDN | 统计图 |
| Lenis | MIT | CDN | 平滑滚动 |
| Rough.js / Rough Notation | MIT | 原生 JS | 手绘风图形与标注 |
| Open Props | MIT | CDN / 复制变量 | 现成设计 token（颜色/间距/阴影/缓动） |
| Bulma | MIT | CDN，纯 CSS | CSS 组件框架 |
| Lottie Web | MIT | CDN | 播放 AE 导出的动画 |
| NumberFlow | MIT | 原生版 | 数字滚动 |
| Canvas UI（vanilla） | MIT + Commons Clause | 复制源码 | 画布特效 |
| Bootstrap | MIT | CDN | 通用组件（默认风格偏「模板感」，不建议整套换上） |
| Yeti | FSL-1.1-MIT | 单个 CSS 文件 | 零构建布局（alpha） |
| HyperUI / Flowbite | MIT | 纯 HTML 片段 | Tailwind 组件片段 |

## 二·补、动效引擎统一用 Motion（2026-12-13 定，验证过）

**引擎**和**组件**是两件事：Motion 是引擎（负责进场、错峰、数字、进度、退出动画），
Motion Primitives / Magic UI 是组件层（负责视觉效果）。引擎层只选一个，选 Motion。

| 场景 | 用法 | 许可 |
|---|---|---|
| 零构建单文件 | `<script src="https://cdn.jsdelivr.net/npm/motion@12/dist/motion.js"></script>` → `window.Motion` | MIT |
| React 工程 | `npm i motion` → `import { motion, AnimatePresence, useScroll, useReducedMotion, animate, inView } from "motion/react"` | MIT |

为什么是它：

1. **MIT**，是唯一同时覆盖 vanilla 与 React 且许可干净的引擎（GSAP 是 GreenSock 标准许可，非 OSI，不进本 skill）。
2. 一套 API 覆盖全部动效需求：`inView` 负责「进入视口才动」，`animate` 负责关键帧，
   `useScroll` / `useMotionValueEvent` 负责滚动进度，`AnimatePresence` 负责退出动画，
   `useReducedMotion` 负责「减少动态效果」。
3. 缓动与时长能直接对齐设计 token：`ease: [0.22, 1, 0.36, 1]`、`duration: 0.42`、错峰 `0.055`。

动效引擎只做这六件事，多了就是装饰：

| 需求 | Motion 写法 |
|---|---|
| 入场淡入上移（按 `--d` 错峰） | `inView(el, () => animate(el, { opacity: [0, 1], y: [16, 0] }, { duration: 0.42, delay, ease }))` |
| 列表 / 表格逐条入场 | `animate(cells, { opacity: [0, 1], y: [10, 0] }, { delay: stagger(0.055) })` |
| 数字上数 | `animate(0, target, { duration: 1100 / 1000, onUpdate: v => (el.textContent = fmt(v)) })` —— **Motion 的 duration 单位是秒**，毫秒要自己换算，否则 1100 会跑成 18 分钟 |
| 顶部阅读进度条 | `useScroll().scrollYProgress` → `<motion.span style={{ scaleX: progress }} />` |
| 回到顶部按钮 | `AnimatePresence` + `initial/animate/exit`，阈值 = 可滚动高度 × 40%（至少 120px） |
| 减少动态效果 | `useReducedMotion()` → 直接落到终态，不做补间 |
| 分层跟随（视差感） | 容器标 `data-parallax="<速度>"`，随滚动按速度移动，位移写进 `--px` 与入场位移合成；孤立物件最快 / 内容层居中 / 区块底最慢；幅度封顶 ±90px；相邻层速度差 ≤ 0.01；交付前扫压盖（重叠 ≤ 4px）；明显可感的门槛是每滚一格位移 ≥ 8px、层间落差 ≥ 30px |

代价：React 主包原始体积约 +130KB（dashboard 1.15MB → 1.28MB，gzip 后 392KB）。换来的是错峰、退出动画、
滚动进度、减少动效这四件事不用手写 rAF 与 IntersectionObserver。

## 三、必须走 React / 构建链的（只能当视觉参考）

组件库：shadcn/ui、Ant Design、MUI、daisyUI（常规用法）、Vuetify、Chakra UI、Astryx、
Mantine、HeroUI、Headless UI、Radix、Adobe React Spectrum、TW Elements、Creative Tim UI、
Base UI、coss UI、Ariakit、PrimeReact、Nuxt UI、Preline UI、Cloudflare Kumo、Park UI、Web Awesome。
特效库：React Bits、Magic UI、Cult UI、Motion Primitives、Animate UI、Inspira UI、Vue Bits、
UI Layouts、Animata、Kokonut UI、ui-components、Eldora UI、Spectrum UI、SmoothUI、Syntax UI、
Aceternity UI、Hover.dev。

**需要构建链的**：Tailwind CSS、UnoCSS、PostCSS、vanilla-extract、Fontsource、
tailwindcss-motion、tailwindcss-animate、GSAP、Three.js、D3、visx、Plotly.js、Recharts、
Tremor、Nivo、Frappe Charts、uPlot、Lightweight Charts、ApexCharts、Chartist。

## 四、动效引擎

| 库 | 许可 | 备注 |
|---|---|---|
| **Motion（原 Framer Motion）** | MIT | React 与原生 JS 都能用，**首选** |
| anime.js | MIT | 轻量，CDN / 可内联 |
| GSAP | GreenSock 标准「no charge」许可 | 非 OSI 认可，商用先看条款 |
| Animate.css | Hippocratic 2.1 | 不是 MIT，且两年多没更新 |
| Typed.js | GPL-3.0 | 传染性，商业另有许可 |
| ScrollReveal | GPL-3.0 | 传染性，商业另有许可 |
| Lenis / Locomotive Scroll | MIT | 平滑滚动（视差改用我们自己的 `data-parallax` 分层跟随，见本文件 Motion 一节） |
| Rough Notation | MIT | 手绘标注 |

## 五、许可红线（别踩）

| 情况 | 涉及 |
|---|---|
| MIT + Commons Clause（非纯 MIT） | React Bits、Canvas UI、Animate UI、Vue Bits |
| GPL-3.0（传染性） | Typed.js、ScrollReveal、Flickity |
| Hippocratic License 2.1 | Animate.css |
| GreenSock 标准许可（非 OSI） | GSAP |
| 双许可 / 有收入门槛 | ApexCharts（年收入 200 万美元以下可免费）、Preline UI（MIT + 自定义条款） |
| 个人/开源 MIT，商业需另购 | Hover.css |
| 自定义许可 | Remix Icon（Remix Icon License v1.0） |
| FSL-1.1-MIT | Yeti（目前 alpha） |
| 需署名 | unslop（CC BY 4.0）、OpenMoji（CC-BY-SA-4.0） |
| 非 OSI | Aceternity UI（无官方组件仓库、免费组件许可证未核实）、Hover.dev（无仓库，许可证未核实） |

**规避建议**：要动效库就用 anime.js 或 motion（MIT），不要用 GSAP。

## 六、已归档 / 停更（别选）

Shoelace（已归档，并入 Web Awesome）、Pico CSS（已归档）、Materialize（2020）、
Spectre.css（2020）、Loaders.css（2018）、Animate.css（2024）、IRA Illustrations（2021）、
Park UI（更新少）。Astryx 是 Beta，Yeti 是 alpha。

## 七、特效库怎么克制地用

| 库 | 克制可用 | 明确避免 |
|---|---|---|
| Magic UI | border-beam（全站最多 1 个、颜色偏中性）、number-ticker（只给 1–3 个真实数字）、animated-list、bento-grid（当布局用）、marquee、设备画框、terminal | animated-gradient-text、aurora-text、sparkles-text、neon-gradient-card、meteors、particles、shimmer-button、rainbow-button、confetti |
| React Bits | 组件极多，作品集里「一个大时刻」够用，整页先定方向再挑 0–1 个 | 铺满 |
| Cult UI | shadcn + Motion 交互动画，一页一个明星组件 | 多个明星组件同屏 |

## 八、其它素材

- **字体**：霞鹜文楷（OFL，偏手写温和，适合有「人味」的页面）、思源黑体（OFL，正文用）、
  思源宋体 / Noto Serif SC（标题）、Inter（英文无衬线）、IBM Plex（有中文版）、
  JetBrains Mono / Maple Mono（等宽）。
- **插画/表情**：Twemoji、Fluent Emoji、Noto Emoji、OpenMoji、Free Gophers Pack、IRA Illustrations
  （emoji 只在内容里用，**不用来当界面图标**）。
- **图标**：Lucide（ISC，shadcn 默认，16/18px、线宽 1.5）、Tabler、Heroicons、Feather、Iconify。

## 九、Inspira UI 专项（2026-12-13 实测）

- 仓库：`github.com/unovue/inspira-ui`，官网 `inspira-ui.com`
- 许可：**纯 MIT**（LICENSE 文件实测，Copyright 2024–2026 rahulv.dev）
  —— 早前笔记记的「MIT + Commons Clause」**不准确，已更正**
- 技术栈：**Vue & Nuxt**（303 个 .vue SFC），**React 项目与零构建单文件页面用不了**
- 定位：**Aceternity UI + Magic UI 的 Vue 版**，外加社区自定义组件
- 官网现在主推 **Akaza UI**（Vue-native headless primitives）
- 组件规模：约 160 个，分类 content / backgrounds / buttons / cards / device-mocks /
  input-and-forms / miscellaneous / special-effects / text-animations / visualization

### 为什么它对我们仍然有用

它的**视觉语言就是 Aceternity UI + Magic UI** —— 这两个的 React 版我们能直接用。
所以想要它某个效果，不必找 Vue 版，直接换 React 等价件。

| Inspira UI 组件 | React 等价件 | 我们的取舍 |
|---|---|---|
| number-ticker | Magic UI number-ticker ／ NumberFlow（原生版） | **可用**：只给 1–3 个真实数字 |
| border-beam | Magic UI border-beam | **可用**：全站最多 1 个，颜色偏中性 |
| marquee | Magic UI marquee | **可用** |
| animated-list | Magic UI animated-list | **可用** |
| bento-grid | Magic UI bento-grid | **可用**：当布局用，不是特效 |
| apple-card-carousel | Magic UI apple-cards | **可用**：展示产品界面 |
| iphone-mockup / safari-mockup | Magic UI 设备画框 | **可用** |
| file-tree / file-upload / dock / timeline / spring-calendar | 对应 React 组件 | **可用**：实用件 |
| text-reveal / text-scroll-reveal / letter-pullup | React Bits TextReveal / ScrollText | **慎用**：MIT + Commons Clause，且文字动画容易 AI 味 |
| morphing-text / flip-words / text-generate | React Bits MorphingText / FlipWords | **慎用**：一屏最多一个 |
| card-spotlight / glare-card / flip-card / card-3d | Aceternity Card Spotlight 等 | **慎用**：悬停 3D，一屏一个 |
| box-reveal / blur-reveal / scratch-to-reveal | React Bits 对应件 | **慎用** |
| aurora-background / animated-beam / warp-background / liquid-background | Magic UI / React Bits 背景类 | **慎用**：渐变光效，容易被读成 AI 味 |
| gradient-button / rainbow-button / neon-border / glow-border / glowing-effect | Magic UI gradient / Aceternity | **禁用**：AI 味重灾区 |
| sparkles-text / meteors / confetti / snowfall-bg / particles-bg / ripple | Magic UI / React Bits 同名件 | **禁用**：AI 味重灾区 |
| smooth-cursor / interactive-grid-pattern / direction-aware-hover | React Bits Cursor 相关 | **禁用**：鼠标跟随类显廉价 |

**结论**：Inspira UI 本身**不装进我们的项目**（Vue 栈不对），
但它是两份东西的合集 —— **Aceternity + Magic UI 的组件目录**。
想找「有什么视觉效果」，查这张表；想落地，去 React Bits / Magic UI 拿对应件。

### Inspira UI 的落地方式（已实测）

它的 `.vue` 组件**装不进我们的 React / 零构建页面**，但它有两个可用的东西：

1. **同源引擎**：Inspira UI 用 `motion-v`（Motion 的 Vue 版）+ GSAP。
   Motion 本身是 **MIT**，且有**原生 JS 版**：
   `https://cdn.jsdelivr.net/npm/motion@12/dist/motion.js`（UMD，`window.Motion`，139KB）。
   → 我们直接用 Motion 原生版实现同款效果，**完全避开 GSAP 的许可问题**
   （GSAP 是 GreenSock 标准许可，非 OSI）。
2. **效果目录**：它的组件名可以直接当「有什么效果」的检索表（见本节对照表）。

已用 Motion 原生版落地的三个效果（落地页 v12）：

| 效果 | Inspira UI 对应 | 我们的实现 |
|---|---|---|
| 标题逐词遮罩揭示 | text-scroll-reveal | `.w-mask` 遮罩 + `Motion.animate(y: 112%→0, stagger .075)` |
| 金额上数 | number-ticker | `Motion.animate(0, to, { onUpdate })` |
| 客户横向滚动条 | marquee / logo-cloud | `Motion.animate(x: 0%→-50%, repeat: Infinity)`，hover 暂停 |

**Motion 接入三原则**：① CDN 挂了要能降级（保留 CSS/IntersectionObserver 兜底）；
② 一律尊重 `prefers-reduced-motion`；③ 每个动效都要承载内容变化。
