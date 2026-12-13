#!/usr/bin/env node
// init-page.mjs —— 一键生成符合 page-craft 规范的页面骨架（零依赖）
// 用法: node init-page.mjs <目标目录> [--name "页面名"] [--type landing|dashboard|content]
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const dir = path.resolve(args[0] || './page')
const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d }
const name = get('--name', path.basename(dir))
const type = get('--type', 'landing')

const TYPES = {
  landing: {
    sections: ['hero', 'evidence', 'steps', 'quotes', 'price', 'faq'],
    task: '让访客理解这是什么、相信它能用、然后开始',
  },
  dashboard: {
    sections: ['nav', 'kpi', 'chart', 'table'],
    task: '让人一进来就知道今天要处理什么',
  },
  content: {
    sections: ['title', 'meta', 'body', 'aside'],
    task: '让人读完并找到那一段',
  },
}

const t = TYPES[type] || TYPES.landing

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__NAME__</title>
<meta name="description" content="__TASK__">
<link rel="preconnect" href="https://fonts.googleapis.cn">
<link rel="stylesheet" href="https://fonts.googleapis.cn/css2?family=Noto+Serif+SC:wght@500;700&family=Noto+Sans+SC:wght@400;500;700&family=Roboto+Mono:wght@400;500&display=swap">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css">
<style>
:root{
  /* 间距刻度 4/8/12/16/24/32/48/64/96 */
  --s1:4px; --s2:8px; --s3:12px; --s4:16px; --s5:24px; --s6:32px; --s7:48px; --s8:64px; --s9:96px;
  /* 字号刻度 12/14/16/18/24/32/40/56 */
  --t-xs:12px; --t-sm:14px; --t-md:16px; --t-lg:18px; --t-xl:24px; --t-2xl:32px; --t-3xl:40px; --t-4xl:56px;
  /* 圆角只有 0 / 2 / 4 */
  --r0:0px; --r1:2px;
  /* 颜色：项目自己定，先占位 */
  --bg:#f4f1ea; --surface:#faf8f2; --ink:#191813; --ink2:#4a463f; --ink3:#6f675f;
  --line:#ddd7ca; --accent:#b23a26;
  --page:1080px; --measure:680px;
  /* 字体分工：衬线=产品，楷体=人，等宽=数据 */
  --serif:"Noto Serif SC",Georgia,serif;
  --kai:"LXGW WenKai","Kaiti SC",KaiTi,serif;
  --sans:"Noto Sans SC",-apple-system,"PingFang SC",sans-serif;
  --mono:"Roboto Mono",ui-monospace,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:var(--t-md);line-height:1.75;-webkit-font-smoothing:antialiased}
h1,h2,h3,p{margin:0}
a{color:inherit;text-decoration:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.page{max-width:var(--page);margin:0 auto;padding:0 var(--s4)}
.measure{max-width:var(--measure);margin:0 auto;padding:0 var(--s4)}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums}
h1{font-family:var(--serif);font-size:var(--t-4xl);line-height:1.16;font-weight:700;letter-spacing:-.02em}
h2{font-family:var(--kai);font-size:var(--t-2xl);font-weight:700}
.rule{height:1px;background:var(--line);border:0;margin:0}
.btn{display:inline-block;background:var(--accent);color:#fff;border-radius:var(--r1);padding:var(--s3) var(--s5);font-size:var(--t-md);font-weight:500}
.link{font-size:var(--t-md);border-bottom:1px solid var(--accent);padding-bottom:2px}
.muted{color:var(--ink3);font-size:var(--t-sm)}
/* 破方正：阶梯 / 错位 / 竖排 / 破格 —— 见 references/layout.md */
.stair-2{padding-left:var(--s6)}
.stair-3{padding-left:var(--s7)}
.edge-note{position:fixed;right:max(20px,calc((100vw - var(--page))/2 - 44px));top:50%;transform:translateY(-50%);writing-mode:vertical-rl;font-family:var(--kai);font-size:var(--t-sm);letter-spacing:.34em;color:var(--ink3)}
/* 唯一的动效主题：入场编排 */
.st{opacity:0;transform:translateY(6px);animation:drop .45s cubic-bezier(.2,.7,.3,1) forwards;animation-delay:var(--d,0ms)}
@keyframes drop{to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.st{animation:none;opacity:1;transform:none}}
@media (max-width:820px){.edge-note{display:none}h1{font-size:var(--t-2xl)}.stair-2,.stair-3{padding-left:0}}
</style>
</head>
<body>
<p class="edge-note">__NAME__</p>
<main class="page">
  <section class="st" style="--d:0ms">
    <p class="muted">眉题：这一页是什么</p>
    <h1 style="margin:var(--s4) 0">主标题：一句话说清这页要什么</h1>
    <p style="color:var(--ink2);max-width:32em;margin-bottom:var(--s5)">
      副标题：说人话，像给同行发消息。写清给谁用、解决什么、凭什么信你。
    </p>
    <!-- 全页只允许一个主按钮 -->
    <a class="btn" href="#">动词开头，说清下一步</a>
    <a class="link" style="margin-left:var(--s5)">次要动作</a>
  </section>

  <hr class="rule" style="margin:var(--s9) 0">

  <section>
    <h2>区块标题</h2>
    <p class="muted" style="margin:var(--s2) 0 var(--s5)">这个区块要讲的事。</p>
    <!-- 阶梯：逐级缩进制造斜向节奏 -->
    <div class="st" style="--d:120ms;padding:var(--s4) 0;border-top:1px solid var(--line)">第一步</div>
    <div class="st stair-2" style="--d:180ms;padding:var(--s4) 0;border-top:1px solid var(--line)">第二步</div>
    <div class="st stair-3" style="--d:240ms;padding:var(--s4) 0;border-top:1px solid var(--line)">第三步</div>
  </section>
</main>
</body>
</html>
`

const DESIGN = `---
colors:
  bg: "#f4f1ea"
  surface: "#faf8f2"
  ink: "#191813"
  ink-2: "#4a463f"
  ink-3: "#6f675f"
  line: "#ddd7ca"
  accent: "#b23a26"
typography:
  display: "Noto Serif SC, Georgia, serif"
  voice: "LXGW WenKai, Kaiti SC, serif"
  body: "Noto Sans SC, -apple-system, PingFang SC, sans-serif"
  mono: "Roboto Mono, ui-monospace, monospace"
  scale: [12, 14, 16, 18, 24, 32, 40, 56]
  line-height: 1.75
  measure: "30-40 CJK chars"
spacing:
  scale: [4, 8, 12, 16, 24, 32, 48, 64, 96]
shapes:
  radius: [0, 2]
  shadow: "none"
motion:
  budget: 1
  default: "entrance orchestration"
components:
  body:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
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

# __NAME__ —— 设计规范

## Overview

- 这一页的任务：__TASK__
- 观众此刻的状态：
- 必须被看到的那一样：
- 证据从哪来：
- 气质关键词：
- **版面怎么破方正**（阶梯 / 错位 / 竖排 / 破格 / 形状层级，选 1–3 处写明）：

## Colors

- 强调色只有一个，用在哪：
- 中性色走冷还是走暖，为什么：
- 文字三档：

## Typography

- 标题衬线、正文无衬线、数字等宽。
- 字体分工：衬线=产品，楷体=人，等宽=数据。
- 字号刻度：12 / 14 / 16 / 18 / 24 / 32 / 40 / 56。正文行宽 30–40 字。

## Layout

- 结构顺序（从内容反推，不是模板）：
- 最大宽度：
- 间距只用刻度。

## Elevation & Depth

- 不用阴影。层级靠 hairline 与留白。

## Shapes

- 圆角只用 0 / 2 / 4。

## Motion & Micro-interaction

- 唯一一处动效主题：入场编排。其余靠 CSS transition。尊重 prefers-reduced-motion。

## Voice & Content Strategy

- 说人话，动词开头，不用营销词。
- 哪些内容是虚构的：

## Components

- 全页唯一主按钮：
- 次要动作：
- 表单 / 空状态 / 报错态规则：

## Do's and Don'ts

- 要：
- 不要：紫蓝渐变 / 发光 / 玻璃拟态 / 同款圆角卡片阵列 / hero+三卡片+定价+FAQ 骨架 / emoji 图标。
`

const LOG = `# 设计决策记录 —— __NAME__

- 日期：
- 页面类型：__TYPE__
- 技术形态：
- **哪些内容是虚构的**：

## 一、整体气质

- 这一页的任务：
- 观众此刻的状态：
- 必须被看到的那一样：
- 证据从哪来：

## 二、关键决策

### 决策 1：<一句话标题>

- **选项 A**：
- **选项 B**：
- **选了**：
- **放弃了什么**：
- **出处**：Q__ / 参照站 ___

## 三、三条否决项自查

| 否决项 | 检查结果 |
|---|---|
| 文案假大空 | |
| 紫蓝渐变 + 发光 + 玻璃拟态 | |
| 结构套模板 | |

## 四、被接受并写明的 warning

| warning | 处理 |
|---|---|

## 五、还没做的

-
`

function fill(s) {
  return s.replaceAll('__NAME__', name).replaceAll('__TASK__', t.task).replaceAll('__TYPE__', type)
}

fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, 'index.html'), fill(HTML), 'utf8')
fs.writeFileSync(path.join(dir, 'DESIGN.md'), fill(DESIGN), 'utf8')
fs.writeFileSync(path.join(dir, '设计决策记录.md'), fill(LOG), 'utf8')

console.log('已生成：')
console.log('  ' + path.join(dir, 'index.html'))
console.log('  ' + path.join(dir, 'DESIGN.md'))
console.log('  ' + path.join(dir, '设计决策记录.md'))
console.log('')
console.log('下一步：')
console.log('  1. 改 index.html 里的内容与 token（--bg/--accent/--ink 等）')
console.log('  2. 在 DESIGN.md 写清「这一页的任务 / 必须被看到的那样东西 / 版面怎么破方正」')
console.log('  3. 跑校验器：node <skill>/scripts/check-design.mjs ' + dir)
console.log('  4. 实拍 1920×1080 与 390×844 两档')
