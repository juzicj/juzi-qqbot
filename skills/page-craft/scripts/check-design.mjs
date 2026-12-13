#!/usr/bin/env node
// check-design.mjs —— 零依赖校验器（只用 node 内置模块）
// 用法: node check-design.mjs <项目目录>
// 规则来源：page-craft/references/taste.md（访谈逐条拍板）
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(process.argv[2] || '.')
const findings = []
let isCopyRoute = false
const add = (severity, rule, message, file) => findings.push({ severity, rule, message, ...(file ? { file } : {}) })

// ---------- 刻度（拍板定死） ----------
const DEFAULT_TYPE_SCALE = [12, 14, 16, 18, 24, 32, 40, 56, 72]
const DEFAULT_SPACE_SCALE = [0, 4, 8, 12, 16, 24, 32, 48, 64, 96]
const DEFAULT_RADII = [0, 2, 4]
let TYPE_SCALE = new Set(DEFAULT_TYPE_SCALE)
let SPACE_SCALE = new Set(DEFAULT_SPACE_SCALE)
let RADII = new Set(DEFAULT_RADII)

// ---------- 颜色与对比度 ----------
function parseColor(c) {
  if (typeof c !== 'string') return null
  const s = c.trim()
  let m = /^#([0-9a-f]{3})$/i.exec(s)
  if (m) { const h = m[1]; return [parseInt(h[0]+h[0],16), parseInt(h[1]+h[1],16), parseInt(h[2]+h[2],16)] }
  m = /^#([0-9a-f]{6})$/i.exec(s)
  if (m) return [parseInt(m[1].slice(0,2),16), parseInt(m[1].slice(2,4),16), parseInt(m[1].slice(4,6),16)]
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(s)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])]
  return null
}
function lum(rgb) {
  const c = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) })
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
function contrast(a, b) {
  const la = lum(a), lb = lum(b)
  const hi = Math.max(la, lb), lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}
function resolve(v, front) {
  if (typeof v !== 'string') return v
  const ref = /^\{(.+)\}$/.exec(v.trim())
  if (!ref) return v
  let cur = front
  for (const part of ref[1].split('.')) {
    if (cur && typeof cur === 'object' && part in cur) cur = cur[part]
    else return null
  }
  return cur
}

// ---------- 极简 YAML front matter ----------
function parseFront(text) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!fm) return null
  const root = {}
  const stack = [{ indent: -1, node: root }]
  for (const raw of fm[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    const indent = raw.length - raw.trimStart().length
    const line = raw.trim()
    const i = line.indexOf(':')
    if (i < 0) continue
    const key = line.slice(0, i).trim()
    let val = line.slice(i + 1).trim()
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1)
    if (val.startsWith('[') && val.endsWith(']')) {
      val = val.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean).map(s => Number(s) || s)
    }
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop()
    const parent = stack[stack.length - 1].node
    if (val === '') { const node = {}; parent[key] = node; stack.push({ indent, node }) }
    else parent[key] = val
  }
  return root
}

// ---------- DESIGN.md 章节顺序 ----------
const ORDER = ['Overview','Colors','Typography','Layout','Elevation & Depth','Shapes',
  'Motion & Micro-interaction','Voice & Content Strategy','Components',"Do's and Don'ts"]
const ALIAS = {
  'Brand & Style':'Overview','Layout & Spacing':'Layout','Elevation':'Elevation & Depth',
  'Motion':'Motion & Micro-interaction','Motion & Micro-interactions':'Motion & Micro-interaction',
  'Do\'s and Don\'ts':"Do's and Don'ts"
}

// ---------- 扫描 CSS 找 AI 味特征（三条否决项） ----------
const CSS_TELLS = [
  { re: /box-shadow\s*:/i, rule: 'shadow', level: 'warning', copyLevel: 'info', msg: '出现 box-shadow —— 层级用 1px 边框和留白，不要用阴影' },
  { re: /backdrop-filter\s*:/i, rule: 'glass', level: 'error', msg: '出现 backdrop-filter（玻璃拟态）—— 这是否决项 2' },
  { re: /text-shadow\s*:[^;]*#[0-9a-f]{3,6}/i, rule: 'glow', level: 'warning', msg: '彩色 text-shadow 是发光装饰 —— 去掉' },
  { re: /filter\s*:\s*blur\(/i, rule: 'blur', level: 'info', msg: 'filter:blur —— 确认是内容（毛玻璃图片）而不是装饰' },
]
const GRADIENT = /(linear|radial|conic)-gradient\s*\(/i
const PURPLE_BLUE = /#(6366f1|818cf8|8b5cf6|a855f7|3b82f6|60a5fa|4f46e5|2563eb)/i
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u

const VENDOR_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'vendor',
  'napcat', '__pycache__', '.venv', 'venv', '.next', 'coverage', 'target'])
function collectCss(dir, acc, depth) {
  if (depth > 3) return
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    if (VENDOR_DIRS.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) collectCss(p, acc, depth + 1)
    else if (/\.(css|html|vue|svelte|js|mjs|jsx|tsx|ts)$/i.test(e.name)) acc.push(p)
  }
}

// ---------- 主流程 ----------
const designPath = fs.existsSync(path.join(ROOT, 'DESIGN.md'))
  ? path.join(ROOT, 'DESIGN.md')
  : fs.existsSync(ROOT) && fs.statSync(ROOT).isFile() ? ROOT : null

let front = null
let body = ''
if (designPath) {
  const text = fs.readFileSync(designPath, 'utf8')
  front = parseFront(text)
  body = text
  if (!front) add('error', 'frontmatter', 'DESIGN.md 缺少 front matter（--- 包起来的 token 区）')
} else {
  add('warning', 'no-design-md', '项目里没有 DESIGN.md —— 先定规范再写样式（可复制 skill 的 templates/DESIGN.template.md）')
}

if (front) {
  const colors = front.colors || {}
  const used = new Set()
  for (const [cname, cdef] of Object.entries(front.components || {})) {
    if (!cdef || typeof cdef !== 'object') continue
    const bg = resolve(cdef.backgroundColor, front)
    const fg = resolve(cdef.textColor, front)
    for (const v of [cdef.backgroundColor, cdef.textColor]) {
      const r = typeof v === 'string' ? /^\{(.+)\}$/.exec(v.trim()) : null
      if (r) used.add(r[1].split('.')[0] + '.' + r[1].split('.')[1])
    }
    const rgbBg = parseColor(bg), rgbFg = parseColor(fg)
    if (!rgbBg || !rgbFg) { add('warning', 'contrast-unknown', `组件 ${cname} 的底色/文字色解析不了，跳过对比度检查`); continue }
    const ratio = contrast(rgbBg, rgbFg)
    if (ratio < 3) add('error', 'contrast-ratio', `${cname}: 对比度 ${ratio.toFixed(2)}:1，远低于 WCAG AA 的 4.5:1`)
    else if (ratio < 4.5) add('warning', 'contrast-ratio', `${cname}: 对比度 ${ratio.toFixed(2)}:1，低于 WCAG AA 的 4.5:1（大字可以，但小字不行）`)
  }
  for (const key of Object.keys(colors)) {
    if (!used.has('colors.' + key)) add('info', 'orphan-token', `颜色 ${key} 定义了但没被任何组件引用`)
  }
  const refRe = /^\{([a-zA-Z0-9_.]+)\}$/
  for (const [cname, cdef] of Object.entries(front.components || {})) {
    if (!cdef || typeof cdef !== 'object') continue
    for (const [k, v] of Object.entries(cdef)) {
      if (typeof v !== 'string') continue
      const r = refRe.exec(v.trim())
      if (r && resolve(v, front) === null) add('error', 'broken-token-ref', `${cname}.${k} 引用了不存在的 token {${r[1]}}`)
    }
  }
  for (const need of ['colors', 'typography']) {
    if (!front[need] || Object.keys(front[need]).length === 0) add('error', 'missing-section', `front matter 缺 ${need}`)
  }
  // 路线声明：copy = 照抄库的路子，放宽刻度类与单主按钮规则
  if (front.route === 'copy') isCopyRoute = true
  // 项目可以在 DESIGN.md 里声明自己的刻度，覆盖默认值
  const tyScale = front.typography && Array.isArray(front.typography.scale) ? front.typography.scale : null
  if (tyScale && tyScale.length) TYPE_SCALE = new Set(tyScale.map(Number).filter(Boolean))
  const spScale = front.spacing && Array.isArray(front.spacing.scale) ? front.spacing.scale : null
  if (spScale && spScale.length) SPACE_SCALE = new Set(spScale.map(Number).filter(Boolean))
  const rScale = front.shapes && Array.isArray(front.shapes.radius) ? front.shapes.radius : null
  if (rScale && rScale.length) RADII = new Set(rScale.map(Number).filter(Boolean))
}

if (body) {
  const heads = [...body.matchAll(/^##\s+(.+)$/gm)].map(m => m[1].trim())
  let last = -1
  for (const h of heads) {
    const name = ALIAS[h] || h
    const i = ORDER.indexOf(name)
    if (i < 0) continue
    if (i < last) add('warning', 'section-order', `章节「${h}」顺序不对，按规范应该在更靠前的位置`)
    last = Math.max(last, i)
  }
  for (const need of ['Colors', 'Typography', "Do's and Don'ts"]) {
    if (!heads.some(h => (ALIAS[h] || h) === need)) add('warning', 'missing-section', `缺章节「${need}」`)
  }
}

// ---------- 扫描源码文件 ----------
const srcFiles = []
collectCss(ROOT, srcFiles, 0)
const relDepth = f => path.relative(ROOT, f).split(path.sep).length
srcFiles.sort((a, b) => relDepth(a) - relDepth(b) || a.localeCompare(b))
const SCAN_LIMIT = 200
const seenTells = new Set()
const scaleIssues = new Set()
let keyframeCount = 0
let primaryButtons = 0
const htmlFiles = []

for (const f of srcFiles.slice(0, SCAN_LIMIT)) {
  let txt = ''
  try { txt = fs.readFileSync(f, 'utf8') } catch { continue }
  const rel = path.relative(ROOT, f)
  const isHtml = /\.html$/i.test(f)
  if (isHtml) htmlFiles.push(f)

  if (/\.(js|mjs)$/i.test(f)) {
    const blocks = [...txt.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n')
    if (!blocks.trim()) continue
    txt = blocks
  }

  // 焦点环（:focus / :focus-visible）里的 box-shadow 是无障碍焦点指示，不是装饰阴影，先剥掉
  const scanTxt = txt.replace(/[^{}]*:focus(?:-visible)?[^{}]*\{[^}]*\}/gi, '')

  for (const t of CSS_TELLS) {
    if (t.re.test(scanTxt) && !seenTells.has(t.rule)) {
      seenTells.add(t.rule)
      const level = (isCopyRoute && t.copyLevel) ? t.copyLevel : (t.level || 'warning')
      add(level, 'ai-tell-' + t.rule, t.msg, rel)
    }
  }
  if (GRADIENT.test(txt) && !seenTells.has('gradient')) {
    seenTells.add('gradient')
    const purple = PURPLE_BLUE.test(txt)
    add(purple ? 'error' : (isCopyRoute ? 'info' : 'warning'), 'ai-tell-gradient',
      purple ? '出现紫蓝渐变 —— 这是否决项 2，除非它本身就是内容（插画/纸纹/真实照片）'
             : '出现渐变 —— 确认是内容（插画背景、纸纹、真实照片），不是拿来当装饰', rel)
  }
  if (EMOJI.test(txt) && !seenTells.has('emoji')) {
    seenTells.add('emoji')
    add('warning', 'ai-tell-emoji', '样式里出现 emoji —— 用图标库或内联 SVG 代替', rel)
  }

  // 字号刻度
  for (const m of txt.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
    const v = Number(m[1])
    if (v < 12) {
      const k = 'fs-small-' + v
      if (!scaleIssues.has(k)) { scaleIssues.add(k); add(isCopyRoute ? 'info' : 'warning', 'scale-font-size', `字号 ${v}px 小于 12px —— 最小刻度是 12`, rel) }
    } else if (!TYPE_SCALE.has(v)) {
      const k = 'fs-' + v
      if (!scaleIssues.has(k)) { scaleIssues.add(k); add(isCopyRoute ? 'info' : 'warning', 'scale-font-size', `字号 ${v}px 不在刻度内（${[...TYPE_SCALE].join('/')}）${isCopyRoute ? ' —— 照抄路线，库的刻度优先' : ''}`, rel) }
    }
  }
  // 间距刻度
  for (const m of txt.matchAll(/(?:padding|margin|gap)\s*:\s*[^;]*?(\d+(?:\.\d+)?)px/gi)) {
    const v = Number(m[1])
    if (!SPACE_SCALE.has(v) && v > 0) {
      const k = 'sp-' + v
      if (!scaleIssues.has(k)) { scaleIssues.add(k); add('info', 'scale-spacing', `间距 ${v}px 不在刻度内（${[...SPACE_SCALE].filter(Boolean).join('/')}）`, rel) }
    }
  }
  // 圆角刻度
  for (const m of txt.matchAll(/border-radius\s*:\s*(\d+(?:\.\d+)?)px/gi)) {
    const v = Number(m[1])
    if (!RADII.has(v)) {
      const k = 'r-' + v
      if (!scaleIssues.has(k)) {
        scaleIssues.add(k)
        add(isCopyRoute ? 'info' : (v > 12 ? 'error' : 'warning'), 'scale-radius',
          `圆角 ${v}px 不在刻度内（${[...RADII].join('/')}）${isCopyRoute ? ' —— 照抄路线，库的圆角优先' : (v > 12 ? ' —— 超过 12px 是否决项 2 的信号' : '')}`, rel)
      }
    }
  }

  // 动效预算：@keyframes 数量（按文件统计，同项目不同页面各算各的）
  const kf = [...txt.matchAll(/@keyframes\s+([\w-]+)/g)].length
  if (kf > 1) keyframeCount = Math.max(keyframeCount, kf)

  // 主按钮数量
  primaryButtons += [...txt.matchAll(/class\s*=\s*["'][^"']*["']/gi)]
    .map(m => m[0])
    .filter(c => /\b(?:btn|button)[-_]?(?:primary|accent|main|cta)\b|\b(?:primary|accent)\b\b(?:btn|button)\b|\bbg-(?:primary|accent)\b/i.test(c))
    .length

  // 字体混用
  const serif = [...txt.matchAll(/font-family\s*:[^;]*serif/gi)].length
  const sans = [...txt.matchAll(/font-family\s*:[^;]*sans-serif/gi)].length
  if (serif > 0 && sans > 0 && !seenTells.has('font-mix')) {
    seenTells.add('font-mix')
    add('info', 'font-mix', `${rel} 里同时出现衬线和无衬线 —— 确认是不是「一个显示字体」用混了（标题衬线 + 正文无衬线是对的）`)
  }
}

// 动效预算
if (keyframeCount > 1) {
  add(isCopyRoute ? 'info' : 'warning', 'motion-budget', `有个文件定义了 ${keyframeCount} 组 @keyframes —— 一页只留一处动效（入场编排）${isCopyRoute ? '（照抄路线：库里组件自带动画，保留）' : ''}`)
}
// 主按钮唯一
if (primaryButtons > 1 && !isCopyRoute) {
  add('warning', 'one-primary', `找到 ${primaryButtons} 个 primary 类按钮 —— 全页只留一个主按钮，其余降级成文字链`)
}

// ---------- 上线门槛 ----------
{
  const scanned = srcFiles.slice(0, SCAN_LIMIT)
  let all = ''
  for (const f of scanned) { try { all += '\n' + fs.readFileSync(f, 'utf8') } catch {} }
  if (scanned.length) {
    // Mantine 自带 :focus-visible 焦点样式（焦点环在组件库 CSS 里），项目不必自己写
    let deps = {}
    try { deps = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies || {} } catch {}
    const libHasFocus = Object.keys(deps).some((d) => d === '@mantine/core' || d.startsWith('@mantine/'))
    if (!/:focus-visible/.test(all) && !libHasFocus) add('warning', 'gate-focus', '样式里没有 :focus-visible —— 键盘用户看不到焦点在哪')
    if (!/@media/.test(all)) {
      const usesTailwind = /tailwindcss/.test(all)
      if (usesTailwind && /\b(sm|md|lg|xl|2xl):/.test(all)) {
        add('info', 'gate-responsive', 'Tailwind 项目：用断点前缀（sm:/md:/lg:）做响应式，未见手写 @media')
      } else {
        add('warning', 'gate-responsive', '样式里没有 @media —— 没做响应式')
      }
    }
  }
  for (const f of htmlFiles.slice(0, 20)) {
    let html = ''
    try { html = fs.readFileSync(f, 'utf8') } catch { continue }
    const rel = path.relative(ROOT, f)
    const tags = [...html.matchAll(/<img\b[^>]*>/gi)].map(m => m[0])
    const noAlt = tags.filter(tag => !/\balt\s*=/i.test(tag)).length
    if (noAlt) add('warning', 'gate-img-alt', `${rel} 里有 ${noAlt} 张图没有 alt 属性`, rel)

    const h1s = [...html.matchAll(/<h1\b/gi)].length
    const isSpa = /id=["']root["']/.test(html)
    if (h1s === 0) {
      if (isSpa) add('info', 'gate-h1', `${rel} 是 SPA，h1 由客户端渲染 —— 确认首屏确实有一个 h1`, rel)
      else add('error', 'gate-h1', `${rel} 没有 h1 —— SEO 与可读性都靠它`, rel)
    }
    else if (h1s > 1) add('warning', 'gate-h1', `${rel} 有 ${h1s} 个 h1 —— 应该只有一个`, rel)

    const htmlTag = /<html\b[^>]*>/i.exec(html)
    if (htmlTag && !/\blang\s*=/i.test(htmlTag[0])) add('warning', 'gate-lang', `${rel} 的 <html> 没有 lang 属性`, rel)
    if (!/<meta\s+name=["']viewport["']/i.test(html)) add('warning', 'gate-viewport', `${rel} 缺少 viewport meta —— 手机端会缩成桌面版`, rel)
    if (!/<title>/i.test(html)) add('warning', 'gate-title', `${rel} 没有 <title>`, rel)
    if (!/meta\s+name=["']description["']/i.test(html)) add('warning', 'gate-description', `${rel} 没有 meta description`, rel)
  }
}

// ---------- 输出 ----------
const errors = findings.filter(f => f.severity === 'error').length
const warns = findings.filter(f => f.severity === 'warning').length
const infos = findings.filter(f => f.severity === 'info').length
const out = { project: ROOT, designFile: designPath ? path.relative(ROOT, designPath) : null,
  scannedFiles: Math.min(srcFiles.length, SCAN_LIMIT), totalCandidates: srcFiles.length,
  findings, summary: { errors, warnings: warns, infos } }
console.log(JSON.stringify(out, null, 2))
process.exit(errors > 0 ? 1 : 0)
