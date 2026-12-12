---
name: 大肥鱼手账
colors:
  primary: "#141413"
  secondary: "#5E5D59"
  tertiary: "#C2410C"
  neutral: "#FAF9F5"
typography:
  h1:
    fontFamily: Songti SC
    fontSize: 2.125rem
  body-md:
    fontFamily: Microsoft YaHei
    fontSize: 0.875rem
  label-caps:
    fontFamily: Consolas
    fontSize: 0.6875rem
rounded:
  sm: 4px
  md: 8px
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
    backgroundColor: "{colors.primary}"
    textColor: "#FFFFFF"
  button-secondary:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.primary}"
  card:
    backgroundColor: "#FFFFFF"
    textColor: "{colors.primary}"
  bubble-hers:
    backgroundColor: "#F0EEE9"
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
**暖色、简单**：一个暖米底 + 一个暖橙，别的一律不要。

这份文件同时给人和 Agent 看：token 给精确值，散文说清「为什么这么定」。

## Colors

- **Primary（#141413 近黑）：** 正文与标题。不用纯黑，暖调的深棕更贴纸感。
- **Secondary（#5E5D59 石墨）：** 次要文字、说明、元信息。
- **Tertiary（#C2410C 暖橙）：** **唯一的强调色**。只出现在当前页签、她的那条线、
  手绘下划线和统计词上。
- **Neutral（#FAF9F5 暖象牙）：** 页面底色。比纯白暖，比米色沉，长时间看不刺眼。

辅助色：

| 用途 | 值 |
|---|---|
| 卡片底 | `#FFFFFF` |
| 暖夜棕主题底 | `#1C1A17` |
| 暖阳白主题底 | `#FFFFFF` |
| 分隔线 hairline | `#DEDCD1` |
| 弱化文字 | `#79716B` |
| 橄榄绿 | `#5F7D54`（图表里「别人找她」） |
| **DeepSeek 钴蓝** | `#4176E6` —— **只用在页脚**，标出「她的大脑是谁」 |

## Typography

- **h1（Songti SC 34px / 600 / 字距 2px）：** 她的名字。衬线，像一本册子的封面。
- **body-md（雅黑 14px / 行高 1.7）：** 正文。
- **label-caps（Consolas 11px / 大写 / 字距 2px）：** **只给数字、时间戳、栏目标签。**
  等宽字体是这页「不是 AI 生成的」最省事的一步：模型写页面时默认不用等宽。

**明确不用手写体。** 霞鹜文楷、楷体这类手写体是 AI 页面的头号特征。
标题要有个性，靠字号、衬线、留白和那一条下划线，不靠换手写体。

## Layout

- 页面最大宽度 840px，左右各 24px（手机 16px），内容居中。
- 间距只用 4 的倍数：4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 56。
- 上下留白大于左右留白：区块之间 26–32px，区块内部 12–16px。
- 首屏顺序固定：头像 + 名字 + 一句话 → 状态行 → 页签 → 内容。

## Elevation & Depth

**只用 1px 边框，不加阴影。**

阴影是最典型的廉价感来源，一加了整套页面就塌成通用后台模板。
层次靠留白、字重和边框色差拉开。

## Shapes

**圆角只三档：0 / 4 / 8。** 面板 0（用 hairline 分隔）、便签与日期片 4px、输入框 6px。

头像例外：34px 圆形。

## Motion & Micro-interaction

- **入场编排**（唯一一处主动画）：照片 → 标题 → 速写 → 面板依次淡入，总时长 ≤ 0.7 秒。
- **实时提示**：新消息落进时间轴时滑入并泛起一圈暖橙；状态点跳一下；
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

- **Button Primary：** 近黑底、白字。仅主操作（与 GitBook 一致：主 CTA 用近黑，不用品牌色）。
- **Button Secondary：** 纸底、1px 暖灰边、墨色字。
- **Panel：** **无卡片、无边框**，只用一条 1px hairline 顶线分隔（Anthropic release-row 的做法）。
- **Tab：** 无底色，选中态用 2px 暖橙下划线。
- **Input：** 纸底、1px 边、圆角 6px，聚焦时边框转暖橙。
- **Chip / 日期片：** 等宽 12.5px，未选中纸底，选中暖橙底白字。
- **Stat / 数据块：** 标签等宽大写 11px，数值等宽 20px，行间 1px 虚线分隔。
- **Bubble / 气泡：** 纸底、1px 边、圆角 2px 13px；她的是浅灰底，别人的是纸底。
- **Avatar：** 34px 圆形，1px 边；她用 `tools/avatar.jpg`，别人用首字。
- **Logo / 品牌标记：** 页脚放 DeepSeek 官方图标（透明底 SVG，钴蓝）+ HTML 排的文字标。
  图标是 DeepSeek 的商标，只用于标明「她的大脑是谁」。

## Do's and Don'ts

### 不许

1. **不许把内容区做成卡片阵列。** 一排同款圆角卡片是 AI 页面的头号特征。
   面板用 hairline 顶线分隔。
2. **不许胶带、便签、日期章、纤维纹理、渐变底、纸张做旧** —— 这一整套是
   「手账风模板」的符号，一整套上齐了就像 AI 做的。
3. **不许手写体**（理由见 Typography）。
4. **不许紫色 / 蓝紫渐变做主视觉**，不许发光色块、网格背景、噪点纹理。
5. **不许所有元素都是圆角卡片** —— 没有层次。
6. **不许渐变文字**。
7. **不许 emoji 当图标。**
8. **不许一处一个圆角。**
9. **不许一处一个阴影。**

### 要

1. **暖米底 + 一个暖橙**，其余靠留白和字重拉开层次。
2. **1px 边框，不加阴影。**
3. **数字和时间用等宽字体。**
4. **首屏讲清楚她是什么、今天在干什么。**
5. **动效只留两处**（入场 + 实时提示），别再加第三处。
6. **全页只留一处装饰**：名字下面那条手绘下划线（照 sspai 的手绘曲线）。

### 别的硬约束

- 不引入外部字体 CDN（手写体 + 加载失败 = 两头不讨好）。
- 不为了「丰富」加图标、加渐变、加卡片阴影。
- 不引入 npm 包或构建链（这个项目零依赖是铁律）。
- 不用真实照片做首屏背景 —— 用她的 Q 版形象，那才是这个页面的主角。
- 页面里不出现未经授权的社区二创形象（见 `tools/photos/CREDITS.md`）。

## 出处

这套规矩不是拍脑袋来的，是从 GitHub 上星最多的品牌设计系统里抄的：

- [Anthropic](https://github.com/google-labs-code/design.md) 的暖象牙 + 近黑 + hairline +
  永不用阴影 + 衬线只给长阅读文字 + 「列表项不要装进盒子」
- [GitBook](https://github.com/google-labs-code/design.md) 的纸白 + 近黑主按钮 +
  暖橙只给强调词与统计 + 「别用粗体撑标题」
- [DeepSeek](https://github.com/google-labs-code/design.md) 的钴蓝只给发送动作
- [Character.AI](https://github.com/google-labs-code/design.md) 的「一屏一个实心药丸，其余全部描边」

完整对照和实拍截图见工作区 `qqbot-web优化对比/`。
