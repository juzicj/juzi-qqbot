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
  scale: [12, 13, 14, 15, 17, 18, 20, 24, 26, 32, 34, 40, 48]
  line-height: 1.75
spacing:
  scale: [4, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 44, 48, 52, 64]
shapes:
  radius: [4, 8, 12, 16, 99]
  shadow: "none"
motion:
  budget: 1
  default: "entrance orchestration"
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

# 轻单 Qingdan —— 设计规范（照抄路线）

**route: copy** —— 这一页走照抄路线：区块与组件直接取自前端库本身
（Mantine UI 的原组件），只换 token 与内容。
所以圆角、字号、按钮数量按库的来，不按默认档的规矩来。

## Overview

- 这一页的任务：让访客理解轻单是什么、相信它能用、然后开始做第一份报价单。
- 必须被看到的那一样：一张真实的报价单长什么样（不是功能列表）。
- 证据：2.4 小时 → 11 分钟、平均回款 21 天 → 5 天、三条用户原话。
- 气质：饱满 / 有设计感 / 克制但不空。

## Colors

- 强调色只有朱红 `#b23a26`。渐变是朱红单色系深浅（同色相），不是紫蓝彩虹渐变。
- 中性色走暖（米白纸感）。

## Typography

- 标题衬线、正文无衬线、数字等宽。

## Layout

- 结构顺序直接沿用库里那个区块的顺序，不重排。

## Elevation & Depth

- 不用阴影。渐变头上的白色联系卡用边框与圆角区分。

## Shapes

- 圆角 4 / 8 / 12px，胶囊按钮 99px。

## Motion & Micro-interaction

- 动效预算 1（入场编排）。其余靠 CSS transition。
- 引擎：Motion（`motion/react`，MIT）。入场 0.42s / cubic-bezier(0.22,1,0.36,1)，按 `--d` 错峰 80–90ms，表格逐行 55ms。
- 数字上数 1.1s；顶部进度条与回到顶部按钮由 Motion 驱动（阈值 = 可滚动高度 × 40%）；尊重 prefers-reduced-motion。

## Voice & Content Strategy

- 说人话，动词开头。不用「一站式 / 赋能 / 无缝」。

## Components

- 控件全部用库里的原组件，不自己写 CSS 仿。

## Do's and Don'ts

- 要：饱满、层次清楚、文案说人话、控件来自库里。
- 不要：紫蓝渐变、发光、玻璃拟态、emoji 图标、假大空文案。
