---
route: copy
colors:
  bg: "#f4f1ea"
  card: "#fdfcf9"
  ink: "#191813"
  ink-2: "#3f3b34"
  ink-3: "#6f675f"
  line: "#ddd7ca"
  accent: "#b23a26"
typography:
  display: "Noto Serif SC, Georgia, serif"
  body: "Noto Sans SC, -apple-system, PingFang SC, sans-serif"
  mono: "Roboto Mono, ui-monospace, monospace"
  scale: [12, 13, 14, 15, 16, 18, 20, 24, 32, 48]
  line-height: 1.75
spacing:
  scale: [4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 64, 96]
shapes:
  radius: [2, 4, 8, 12, 99]
  shadow: "none"
motion:
  budget: 12
  default: "12 layers, all content-bearing"
components:
  body:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
  secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-2}"
  muted:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-3}"
  primary-button:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
  hairline:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-3}"
---

# 轻单 Qingdan —— 设计规范（v10，十二层动效）

**route: copy** —— 版面手法照抄 Mantine UI 落地页，密度也照抄；
圆角 / 字号按库的来，不按默认档的 0/2/4 刻度。

## Overview

- 这一页的任务：让访客理解轻单是什么、相信它能用、然后开始做第一份报价单。
- 必须被看到的那一样：一张真实的报价单长什么样（不是功能列表）。
- 证据：2.4 小时 → 11 分钟、平均回款 21 天 → 5 天、三条用户原话。
- 气质：饱满 / 有设计感 / 克制但不空。

## Colors

- 强调色只有朱红 #b23a26：主按钮、关键词标记、编号短线、合计金额、目标数字、进度条。
- 中性色走暖（米白纸感 #f4f1ea），面向手艺人，不要工程冷灰。
- 文字三档：ink / ink-2 / ink-3；弱化文字对比度 ≥ 4.5:1。
- 分隔一律 1px hairline，不用阴影。

## Typography

- 标题衬线（Noto Serif SC），正文无衬线（Noto Sans SC），数字与金额等宽（Roboto Mono）。
- 字号刻度：12 / 14 / 16 / 18 / 24 / 32 / 48。
- 标题逐词入场，单词之间 70ms。

## Layout

- 结构顺序：hero（左文右报价单）→ 四张统计卡 → 功能区（左标题 + 右 2×2 图标块）
  → 价格表 → FAQ 渐变大头 + 三张卡 → 页脚。
- 刻意不用「hero + 三个同款卡片 + 三档定价卡 + FAQ 折叠」的现成骨架：
  功能区是 2×2 图标块，价格是表格，问答是三张卡。
- 最大宽度 1080px。

## Elevation & Depth

- 不用阴影。层级靠 hairline、留白与字号。

## Shapes

- 圆角 2 / 4 / 8 / 12px，胶囊按钮 99px。不用大圆角配渐变。

## Motion & Micro-interaction

十二层，全部承载内容，没有纯装饰动画：

1. 顶部阅读进度条（朱红实心）
2. 导航吸顶，滚动过 80px 变实底
3. 主标题逐词入场（80 / 150 / 220 / 290ms）
4. 首屏元素错峰淡入上移
5. 报价单逐行落位（30ms 一行，像被一份份填出来）
6. 报价单随滚动轻微视差（滚动量 × 0.05，700px 内有效）
7. 金额从 0 滚动上数（1.1s 缓出，过程中高亮）
8. 区块滚动揭示（只触发一次）
9. 价格表行逐行滑入
10. 卡片 hover 上浮 3px + 边框加深；功能图标 hover 放大并微转
11. FAQ 巨型淡字极慢横向漂移（38s 一轮，位移 ≤ 10px）
12. 回到顶部按钮（滚动过 600px 出现）

**全部尊重 prefers-reduced-motion：关闭时直接显示终态，进度条隐藏。**

## Voice & Content Strategy

- 说人话，动词开头。按钮写「免费做第一份报价单」，不写「立即体验」。
- 数字带口径写「较上月同期」，不写「高达」「行业领先」。
- 不用「一站式 / 赋能 / 无缝 / 全方位」。
- 内容为虚构（产品名、数字、用户语录），在决策记录里标明。

## Components

- 控件来自库里；文案与 token 是自己的。
- 主按钮全页朱红实心，次按钮描边；报价单里的按钮属于产品界面。

## Do's and Don'ts

- 要：饱满、层次清楚、文案说人话、动效承载内容。
- 不要：紫蓝渐变、发光、玻璃拟态、emoji 图标、假大空文案、纯装饰动画。
