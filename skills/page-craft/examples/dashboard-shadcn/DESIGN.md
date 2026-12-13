---
colors:
  bg: "#f4f1ea"
  card: "#faf8f2"
  ink: "#191813"
  ink-2: "#4a463f"
  ink-3: "#6b655a"
  line: "#d8d2c4"
  accent: "#b23a26"
typography:
  display: "Noto Serif SC, Georgia, serif"
  body: "Noto Sans SC, -apple-system, PingFang SC, sans-serif"
  mono: "Roboto Mono, ui-monospace, monospace"
  scale: [12, 14, 16, 18, 24, 32, 40, 56]
  line-height: 1.75
spacing:
  scale: [4, 8, 12, 16, 24, 32, 48, 64, 96]
shapes:
  radius: [0, 2]
  shadow: "none"
motion:
  budget: 1
  default: "library default (shadcn)"
components:
  body:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
  secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-3}"
  muted:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-3}"
  primary-button:
    backgroundColor: "{colors.accent}"
    textColor: "#ffffff"
  hairline:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-3}"
  surface-card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
  body-secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink-2}"
---

# 轻单工作台 —— 设计规范

底座：**shadcn/ui 官方 dashboard-01 示例**（结构、组件、交互全部照抄），
只换 token 与内容。这份规范记录「照抄」与「自定」的分界。

## Overview

- 页面任务：让自由职业者一进后台就知道今天要处理什么。
- 气质：与落地页同一套 token —— 暖米白纸底、朱红强调、衬线标题、等宽数字。
- 与落地页的唯一结构差异：仪表盘用 KPI 卡行（这是仪表盘的正确骨架，
  不是落地页的「三卡片 + 定价卡」模板）。

## Colors

- shadcn 的 token 语义直接沿用：`--primary` 是品牌色（朱红），
  `--accent` 是悬停底色（浅米）—— **两者不能互换**，这是 v3 踩过的坑。
- 卡片底色 `--card: #faf8f2`，页面底 `--background: #f4f1ea`。
- 官方示例给卡片加了 `bg-gradient-to-t from-primary/5` 和 `shadow-xs`，
  **这两条按我们的否决项删掉了**：渐变和阴影都不作为装饰。

## Typography

- 标题衬线（Noto Serif SC），正文无衬线（Noto Sans SC），数字等宽（Roboto Mono）。
- 侧边栏与页头的小字沿用库的字号刻度。

## Layout

- 侧栏 256px，inset 变体，页头 48px。
- 页面结构照抄官方示例：侧栏 → 页头 → 四张 KPI 卡 → 交互图表 → 可拖拽数据表。
- 手机端：侧栏收起为抽屉（库的 offcanvas 行为），卡片一行一个，表格横向滚动。

## Elevation & Depth

- 不用阴影。层级靠 hairline 边框与留白。

## Shapes

- 圆角只有 0 / 2 / 4px（`--radius: 0.125rem`）。

## Motion & Micro-interaction

- 动效沿用库默认（抽屉、悬浮、拖拽），不自造。
- 引擎：Motion（`motion/react`，MIT）。入场 0.42s / cubic-bezier(0.22,1,0.36,1)，表格逐行 55ms，数字上数 1.1s。
- 回到顶部用 AnimatePresence 做进出场，阈值 = 可滚动高度 × 40%（下限 120px）；进度条绑 scrollYProgress；尊重 prefers-reduced-motion。

## Voice & Content Strategy

- 全中文，数字用等宽并带口径（「较上月同期」）。
- 指标四张：已收款 / 待收款 / 待确认 / 平均回款天数。

## Components

- 全页唯一主按钮：侧栏的「新建报价单」。
- 数据表列：报价单 / 项目类型 / 状态 / 客户 / 金额 / 目标。
- 状态：已收款、待收款、已发送、待确认、逾期。

## Do's and Don'ts

- 要：照抄库的骨架与交互，换自己的 token 与内容。
- 不要：紫蓝渐变、发光、玻璃拟态、阴影、大圆角。
