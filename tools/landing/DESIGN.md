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
  scale: [12, 14, 16, 18, 20, 24, 32, 48]
  line-height: 1.7
spacing:
  scale: [4, 8, 12, 16, 18, 20, 22, 24, 26, 28, 32, 36, 40, 44, 48, 52, 64]
shapes:
  radius: [4, 8, 12, 99]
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

# 轻单 Qingdan —— 设计规范（v9，照抄路线）

**route: copy** —— 这一版走照抄路线：版面手法整套抄自 Mantine UI 落地页
（`HeroBullets` / `StatsGrid` / `FeaturesTitle` / `FaqWithHeader` / `FooterSimple`），
代码自己写，token 与内容是轻单自己的。
所以刻度、圆角、主按钮数量按库的来，不按默认档的规矩来。

## Overview

- 这一页的任务：让访客理解轻单是什么、相信它能用、然后开始做第一份报价单。
- 必须被看到的那一样：一张真实的报价单长什么样。
- 证据：2.4 小时 → 11 分钟、平均回款 21 天 → 5 天、三条用户原话。
- 气质：饱满 / 有设计感 / 克制但不空。
- **版面手法清单**：高亮色块、勾选清单、胶囊按钮、四张统计卡、图标底块 2×2、
  带推荐标签的价格表、渐变大头 + 巨型淡字、白色联系卡、三张分类卡、页脚 logo + 链接。

## Colors

- 强调色只有朱红 `#b23a26`。渐变是朱红单色系深浅（同色相），不是紫蓝彩虹渐变。
- 中性色走暖（米白纸感）。

## Typography

- 标题衬线、正文无衬线、数字等宽。
- 标题字号 48px（桌面）/ 32px（窄屏）。

## Layout

- 导航 → hero（左文右报价单卡）→ 四张统计卡 → 功能区（左标题 + 右 2×2 图标块）→
  价格表 → FAQ 渐变大头 + 三张卡 → 页脚。
- 主按钮按库的惯例有多个（导航、hero、功能区、报价单内）。

## Elevation & Depth

- 不用阴影。渐变大头上的白色联系卡用边框与圆角区分。

## Shapes

- 圆角 4 / 8 / 12px，胶囊按钮 99px。

## Motion & Micro-interaction

- 动效预算 1（入场编排）。其余靠 CSS transition。

## Voice & Content Strategy

- 说人话，动词开头。不用「一站式 / 赋能 / 无缝」。

## Components

- 主按钮朱红实心，次按钮描边。
- 价格表用表格不用卡片阵列。

## Do's and Don'ts

- 要：饱满、层次清楚、文案说人话。
- 不要：紫蓝渐变、发光、玻璃拟态、emoji 图标、假大空文案。
