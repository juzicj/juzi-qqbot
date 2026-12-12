---
name: 大肥鱼手账
colors:
  primary: "#322C25"
  secondary: "#6D6459"
  tertiary: "#B4563C"
  neutral: "#F7F2E9"
typography:
  h1:
    fontFamily: Microsoft YaHei
    fontSize: 1.875rem
  body-md:
    fontFamily: Microsoft YaHei
    fontSize: 0.875rem
  label-caps:
    fontFamily: Consolas
    fontSize: 0.75rem
rounded:
  sm: 6px
  md: 6px
spacing:
  sm: 8px
  md: 16px
motion:
  enter:
    duration: 600ms
    delay: 0ms
    timingFunction: ease-out
  fresh:
    duration: 450ms
    timingFunction: ease
components:
  button-primary:
    backgroundColor: "{colors.tertiary}"
    textColor: "#FFFFFF"
  button-secondary:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.primary}"
  card:
    backgroundColor: "#FFFDF9"
    textColor: "{colors.primary}"
  bubble-hers:
    backgroundColor: "#EFE8DC"
    textColor: "{colors.primary}"
  text-muted:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.secondary}"
  tab-active:
    backgroundColor: "{colors.tertiary}"
    textColor: "#FFFFFF"
---

## Overview

这是大肥鱼公网展示页（`tools/showcase.mjs`）的设计语言。
**暖色、简单**：一个暖米底 + 一个砖红，别的一律不要。

这份文件同时给人和 Agent 看：token 给精确值，散文说清「为什么这么定」，
免得下一次又做成一张 AI 味十足的模板页。

## Colors

- **Primary（#322C25 深墨）：** 正文与标题。不用纯黑，暖调的深棕更贴纸感。
- **Secondary（#6D6459 石墨）：** 次要文字、说明、元信息。
- **Tertiary（#B4563C 砖红）：** **唯一的强调色**。只出现在主操作、当前页签、
  她说的那条线、图表里「她说的」那根柱子上。满屏都是砖红等于没有强调色。
- **Neutral（#F7F2E9 暖米）：** 页面底色。比纯白暖，比米色沉，长时间看不刺眼。

辅助色（不在这四个 token 里，但同属暖色系）：

| 用途 | 值 |
|---|---|
| 卡片底 | `#FFFDF9` |
| 暖夜棕主题底 | `#1E1A15` |
| 暖阳白主题底 | `#FBF8F1` |
| 分隔线 | `#E6DDCE` |
| 弱化文字 | `#9A9082` |
| 橄榄绿 | `#5F7D54`（图表里「别人找她」，暗色主题提亮到 `#8AAE7B`） |

三套主题都在暖色范围内：暖米纸（默认）/ 暖阳白 / 暖夜棕。

## Typography

- **h1（30px / 600 / 雅黑）：** 她的名字。字号是全页最大的，其他都退后。
- **body-md（14px / 行高 1.7 / 雅黑）：** 正文。
- **label-caps（12px / 等宽 / 大写间距）：** **只给数字和时间戳** —— 状态行、日期片、
  图表刻度、条数统计。等宽字体是这页「不是 AI 生成的」最省事的一步：模型写页面时
  默认不用等宽。

**明确不用手写体。** 霞鹜文楷、楷体这一类手写体是 AI 页面的头号特征，
一眼就认得出来。标题要有个性，靠字号、字重、留白和那条 1px 分隔线，不靠换字体。

## Layout

- 页面最大宽度 840px，左右各 24px（手机 16px），内容居中。
- 间距只用 4 的倍数：4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 56。
  **禁止 7px、13px、17px 这种随手值。**
- 上下留白大于左右留白：区块之间 26–32px，区块内部 12–16px。
- 首屏顺序固定：头像 + 名字 + 一句话 → 状态行 → 页签 → 内容。

## Elevation & Depth

**只用 1px 边框，不加阴影。**

阴影是最典型的廉价感来源，一加了整套页面就塌成通用后台模板。
层次靠留白、字重和边框色差拉开：卡片底 `#FFFDF9` 比页面底 `#F7F2E9` 亮一档，
分隔线用 `#E6DDCE`。

## Shapes

**圆角全部 6px，就一个值。** 卡片、按钮、输入框、日期片、标签、气泡一律 6px。
圆角 6/8/10/13 混着来是最典型的「拼装感」来源。

头像例外：34px 圆形。

## Motion & Micro-interaction

- **入场编排**（唯一一处主动画）：照片 → 标题 → 速写 → 面板依次淡入，总时长 ≤ 0.7 秒。
- **实时提示**：新消息落进时间轴时滑入并泛起一圈砖红；状态点跳一下；
  「↓ 最新」显示还没看的条数，回到底部自动清零。
- **hover 只做变色**，不叠加浮起 + 缩放 + 阴影三件套。
- 不做：视差滚动、循环动画、粒子、飘动装饰。
- 尊重 `prefers-reduced-motion`：动效降到 0.01ms。

## Voice & Content Strategy

**说人话，讲清楚她是什么。**

- 首屏那行副标题要写清楚「她是谁、今天在干什么」，
  不要用「探索未至之境」这种营销话糊过去。
- 文案用平实句子，主语明确，不用感叹号堆情绪。
- **装饰让位给信息**：能写清一件事，就别再贴一个图标。
- 不许假数据占位（Lorem ipsum、「张三」「示例文本」）。
- 数字和时间用等宽字体，让页面有「数据感」而不是「海报感」。

## Components

- **Button Primary：** 砖红底、白字、圆角 6px。仅主操作。
- **Button Secondary：** 卡片底、1px 暖灰边、墨色字。
- **Card / Panel：** `#FFFDF9` 底、1px `#E6DDCE` 边、圆角 6px、**无阴影**；
  Panel 内边距 16/18px，标题 13px/600，副标题 12px 暖灰。
- **Tab：** 无底色，选中态用 2px 砖红下划线，不填色块。
- **Input：** 卡片底、1px 边、圆角 6px，聚焦时边框转砖红。
- **Chip / 日期片：** 等宽 12.5px，未选中卡片底，选中砖红底白字。
- **Stat / 数据块：** 标签 12px 暖灰等宽，数值 19px 等宽，行间 1px 虚线分隔。
- **Bubble / 气泡：** 卡片底、1px 边、圆角 6px；她的是浅灰底（`#EFE8DC`），别人的是卡片底。
- **Avatar：** 34px 圆形，1px 边；她用 `tools/avatar.jpg`，别人用首字。
- **Logo / 品牌标记：** 页脚放 DeepSeek 官方图标（透明底 SVG）+ HTML 排的文字标。
  图标是 DeepSeek 的商标，只用于标明「她的大脑是谁」。

## Do's and Don'ts

### 不许

1. **不许胶带、便签、日期章、手绘线、纤维纹理、渐变底、纸张做旧。**
   这一整套是「手账风模板」的符号，一整套上齐了就像 AI 做的。
2. **不许手写体**（理由见 Typography）。
3. **不许紫色 / 蓝紫渐变做主视觉**，不许发光色块、网格背景、噪点纹理。
4. **不许所有元素都是圆角卡片** —— 没有层次。
5. **不许渐变文字**。
6. **不许 emoji 当图标。**
7. **不许一处一个圆角。**
8. **不许一处一个阴影。**

### 要

1. **暖米底 + 一个砖红**，其余靠留白和字重拉开层次。
2. **1px 边框，不加阴影。**
3. **数字和时间用等宽字体。**
4. **首屏讲清楚她是什么、今天在干什么。**
5. **动效只留两处**，别再加第三处。

### 别的硬约束

- 不引入外部字体 CDN（手写体 + 加载失败 = 两头不讨好）。
- 不为了「丰富」加图标、加渐变、加卡片阴影。
- 不引入 npm 包或构建链（这个项目零依赖是铁律）。
- 不用真实照片做首屏背景 —— 用她的 Q 版形象，那才是这个页面的主角。
- 页面里不出现未经授权的社区二创形象（见 `tools/photos/CREDITS.md`）。
