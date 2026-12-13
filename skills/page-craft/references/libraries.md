# libraries.md —— 前端库索引与选型

数据取自 2026-12-12 GitHub API 实读与各库官网文档。star 会变，看数量级就行。

## 选型决策表（先查这张）

| 场景 | 用什么 |
|---|---|
| 零依赖单文件 HTML / 邮件 / iframe | **Basecoat**（要 shadcn 观感）或 **daisyUI**（要主题多） |
| 纯静态落地页，不要交互 | 手写 CSS 变量 + 少量原生动画，**不要**为此引 React |
| 已有 React 工程，缺组件 | **shadcn/ui**（要代码所有权）/ **HeroUI**（要无障碍与现成 API）/ **Mantine**（要组件 + hooks 全家桶） |
| 已有 React 工程，缺动效 | **Motion**（`motion/react`，MIT；只给动效行为不给配色）→ 不够再上 **Magic UI** |
| 营销页，要记忆点 | **React Bits**（背景 / 文字）/ **Aceternity**（光效聚光）/ **Magic UI**（落地页区块） |
| AI 产品发布页，要现成高级感 | **Cult UI** / **Aceternity UI**（注意授权与 AI 味） |

**「干净 + 少量动效」的最优组合：shadcn/ui + Motion Primitives。**
前者给中性克制的骨架，后者只给动效行为不给颜色，风格冲突概率最低。

## 特效库的使用规则

Magic UI / React Bits / Aceternity / Cult UI 都自带紫蓝渐变、发光、玻璃拟态、
超大圆角 —— 这正是 skill 的**否决项 2**。所以用它们时：

1. **只取动效行为**（marquee、beam、morph、text-effect、in-view、tilt），
   把它们自带的渐变配色全部替换成当前项目的主色或中性色。
2. 一个页面最多取 1–2 个特效组件，取完立刻在决策记录里写清「为什么是它」。
3. 拿不准就退到 Motion Primitives：它不定义主题，天然继承你的 token。
4. 把默认的紫蓝换成品牌色之后，如果页面还是「说不清哪里怪」，删掉特效。

## 十个库速查

| 库 | star | 许可 | React | Tailwind | AI 味 | 单文件 HTML |
|---|---|---|---|---|---|---|
| shadcn/ui | ~130.5k | MIT | 必需 | 必需 | 低 | 否 |
| React Bits | ~54.1k | MIT + Commons Clause | 必需 | 可选 | 高 | 否 |
| daisyUI | ~43.2k | MIT | 可选 | 必需 | 取决于主题 | **可以** |
| Mantine | ~32.1k | MIT | 必需 | **不用**（PostCSS） | 低 | 否 |
| HeroUI | ~31.4k | MIT / Apache-2.0 ⚠ | 必需 | 必需 v4 | 低 | 否 |
| Magic UI | ~24.2k | MIT（Pro 另购） | 必需 | 必需 | 高 | 否 |
| Cult UI | ~8.0k | MIT | 必需 | 必需 v4 | **很高** | 否 |
| Motion Primitives | ~7.2k | MIT（beta） | 必需 | 必需 | **极低** | 否 |
| Basecoat | ~4.5k | MIT | **不要** | 必需 | 低 | **可以，最佳** |
| Aceternity UI | 无官方仓库 | 自定义条款 ⚠ | 必需 | 必需 | **最高** | 否 |

### 逐个要点

**shadcn/ui** — ui.shadcn.com · 约 130.5k star · MIT
CLI 复制源码进项目，不作为 npm 依赖；必须 React + Tailwind，Next.js 可选。
底层无障碍原语用 Base UI 或 Radix。基于 CSS 变量 + `.dark` 换肤。
底子是「设计系统级」：表单、表格、弹层全覆盖，样式极简克制，**AI 味最低**。
不适用：不用 Tailwind 的项目、纯静态 HTML。

**Basecoat** — basecoatui.com · 约 4.5k star · MIT
**不需要 React**。Tailwind 4.3+ 即可。CDN 一行 `<link>` 就能用，语义化 class
（`btn` / `field` / `card`），可访问性达标，原生 `<dialog>`。
8 套风格包（Vega / Nova / Maia / Lyra / Mira / Luma / Sera / Rhea），
与 shadcn 主题完全兼容。
注意：CDN 版只含 Basecoat 用到的 utility，`bg-primary` 这类要另加 Tailwind Play CDN。
**零依赖单文件场景的首选。**

**daisyUI** — daisyui.com · 约 43.2k star · MIT
Tailwind 插件，框架无关。**0 字节 JS 运行时**，68 个组件，35+ 内置主题，
基于 CSS 变量，`data-theme="cupcake"` 即换肤 —— 换肤能力最强。
也可以纯 CDN 跑（Tailwind browser 版）。
注意：默认主题偏圆润高饱和，用 `light` / `corporate` 这类素雅主题，别选 pastel / retro。

**Motion Primitives** — motion-primitives.com · 约 7.2k star · MIT（beta）
React + Motion + Tailwind，约 30 个组件（text-effect、morphing-dialog、
animated-background、in-view、progressive-blur、tilt、marquee、number-roll…）。
**定位是「无样式、只给动效行为」**，不定义主题，天然继承宿主 token，换肤零成本。
**最不挑主题、最不会带来 AI 味的动效来源。**

**HeroUI** — heroui.com · 约 31.4k star · 许可证标注不一致 ⚠
npm 安装（不是 copy-paste 模型），React 19 + Tailwind v4，基于 React Aria，
无障碍最强，复合组件 API，新版本不需要 Provider。
AI 味低。适合 SaaS 后台与表单密集界面。

**Mantine** — mantine.dev · 约 32.1k star · MIT
npm 安装，**不用 Tailwind**（CSS Modules + PostCSS）。
100+ 组件 + 80+ hooks + form / charts / notifications / spotlight / tipti / dropzone。
`MantineProvider` 主题对象 + CSS 变量输出，40+ 内置颜色。
工程完整度最高，适合后台与数据密集界面。

**Magic UI** — magicui.design · 约 24.2k star · MIT（Pro 另购 $199）
shadcn registry 复制源码，React + Tailwind + Motion。
150+ 动效组件（Marquee、Bento、3D Globe、Animated Beam、Shimmer Button）。
定位是「landing pages that move」，**自带渐变发光，自带 AI 味** —— 只取行为、换配色。

**React Bits** — reactbits.dev · 约 54.1k star · **MIT + Commons Clause**
215+ 组件，JS/TS × CSS/Tailwind 四种变体，强项是 WebGL 背景
（Fluid Glass、Liquid Chrome、Topography）、光标交互、文字动画。
几乎不可换肤（硬编码配色）。
许可限制：可商用、可内嵌进自有产品，但**禁止单独售卖、再授权或再分发组件本身**
（移植版、bundle、托管服务都算）。

**Cult UI** — cult-ui.com · 约 8.0k star · MIT
定位「shadcn, expanded」：154 个动画组件 + 58 个设备 mockup / 插画。
强项是设备外壳 mockup、玻璃拟态卡片、3D 卡片翻转。
**AI 味极高** —— 玻璃拟态 + 渐变网格 + 发光边框，几乎是 AI 页面的视觉签名。
强绑定 shadcn 项目。

**Aceternity UI** — ui.aceternity.com · 无官方仓库 · **自定义条款** ⚠
React + Tailwind + Framer Motion，Next.js 生态。复制源码，或用 MCP server。
招牌组件：Card Spotlight、Container Glow、Background Beams、Glowing Border、Magnet。
**AI 味最高的一档。**
许可：**不是标准 OSI 开源许可**，免费层 copy-paste 使用，付费层（Blocks / Templates）
是商业授权，条款要读 `/terms`。

## 现成的整页 / 整块在哪里（照抄路线的入口）

| 来源 | 地址 | 拿得到什么 |
|---|---|---|
| shadcn/ui | `/r/styles/new-york-v4/dashboard-01.json` | 后台仪表盘整页（11 个文件 + 23 个依赖组件） |
| Mantine UI | `ui.mantine.dev`（源码 `github.com/mantinedev/ui.mantine.dev`，分支 master） | **123 个现成响应式区块，含落地页全套**（Hero / Features / Stats / Faq / Navbar / Footer） |
| Mantine 组件库 | `mantine.dev` | 120+ 组件 + hooks，MIT |

**Mantine UI 是目前唯一有现成完整落地页区块的免费库**，要「照抄落地页」就走它。
取法与踩坑见 `library-installation.md`。

## 选型前必查的许可红线

- `React Bits`：MIT + Commons Clause —— 禁止再分发组件本身
- `Aceternity UI`：非标准许可，免费层与付费层条款不同
- `HeroUI`：仓库 LICENSE（MIT）与 GitHub API 识别（Apache-2.0）不一致
- `Magic UI` / `Cult UI`：免费部分 MIT，Pro 部分独立付费授权
- 任何社区二设图：**看原作者声明**，禁止商用的一律不用
