---
colors:
  bg: "#f4f1ea"
  surface: "#faf8f2"
  ink: "#191813"
  ink-2: "#4a463f"
  ink-3: "#6b655a"
  line: "#d8d2c4"
  accent: "#b23a26"
typography:
  display: "Noto Serif SC, Georgia, serif"
  body: "Noto Sans SC, -apple-system, PingFang SC, sans-serif"
  mono: "Roboto Mono, ui-monospace, monospace"
  scale: [12, 14, 16, 18, 24, 32, 40, 56, 72]
  line-height: 1.75
  measure: "30-40 CJK chars"
spacing:
  scale: [4, 8, 12, 16, 24, 32, 48, 64, 96]
shapes:
  radius: [0, 2, 4]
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

# 页面名 —— 设计规范

## Overview

- 这一页的任务：
- 观众此刻的状态：
- 必须被看到的那一样：
- 证据从哪来：
- 气质关键词：（克制 / 温暖 / 工程 / 高级 / 活泼 / 严肃）

## Colors

- 强调色只有一个，用在哪：
- 中性色走冷还是走暖，为什么：
- 文字三档：主 / 次 / 弱化
- 分隔一律 1px hairline，不用阴影

## Typography

- 标题：衬线（Noto Serif SC），最大号与正文比例
- 正文：无衬线（Noto Sans SC），行宽 30–40 字
- 数字与编号：等宽
- 字号刻度：12 / 14 / 16 / 18 / 24 / 32 / 40 / 56 / 72

## Layout

- 页面结构（从内容反推的结果，不是模板）：
- 最大宽度：
- 区块间距与内部间距（用刻度）：
- 手机端顺序与桌面端有什么不同：

## Elevation & Depth

- 不用阴影。层级靠字重、字号、留白、hairline

## Shapes

- 圆角只用 0 / 2 / 4，一个文件内不超过两档

## Motion & Micro-interaction

- 唯一一处动效：入场编排
- 其余交互：CSS transition 150–250ms
- 尊重 prefers-reduced-motion

## Voice & Content Strategy

- 文案规则：说人话，动词开头，不用营销词
- 哪些内容是虚构的（必须在决策记录里标明）：

## Components

- 主按钮（全页唯一一个）：
- 次要动作：文字链
- 表单：标签在上、错误贴字段下
- 空状态：说清为什么空 + 下一步做什么
- 报错态：说清出了什么事 + 怎么办

## Do's and Don'ts

- 要：
- 不要：紫蓝渐变 / 发光 / 玻璃拟态 / 满屏同款卡片 / hero+三卡片+定价+FAQ 骨架 / emoji 图标
