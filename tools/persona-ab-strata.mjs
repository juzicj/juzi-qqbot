#!/usr/bin/env node
// tools/persona-ab-strata.mjs —— 人格「在字开头」修复的 A/B 统计检验
// 2026-12-18
//
// 零依赖：只用 node: 内置模块。
//import fs from 'node:fs'
import fs from 'node:fs'

function wilson(k, n, z = 1.959964) {
  if (n === 0) return { p:0, lo:0, hi:0 }
  const p = k/n, d = 1 + z*z/n
  const c = (p + z*z/(2*n))/d
  const h = z*Math.sqrt(p*(1-p)/n + z*z/(4*n*n))/d
  return { p, lo: Math.max(0,c-h), hi: Math.min(1,c+h) }
}
function normalCdf(x) {
  const t = 1/(1+0.2316419*Math.abs(x))
  const d = 0.3989423*Math.exp(-x*x/2)
  const p = d*t*(0.3193815+t*(-0.3565638+t*(1.781478+t*(-1.821256+t*1.330274))))
  return x >= 0 ? 1-p : p
}
function mcnemarP(b,c) {
  const n = b+c
  if (n === 0) return 1
  return 2*(1-normalCdf(Math.sqrt(Math.max(0,(Math.abs(b-c)-1)**2/n))))
}
const pairs = JSON.parse(fs.readFileSync('state/persona/ab-pairs-hist.json','utf8'))
// 分层：哪些 prompt 改善最大、哪些没改善
const byPrompt = new Map()
for (const p of pairs) {
  if (!byPrompt.has(p.prompt)) byPrompt.set(p.prompt, { n:0, b:0, a:0 })
  const r = byPrompt.get(p.prompt)
  r.n++; if (p.before.bad) r.b++; if (p.after.bad) r.a++
}
console.log('=== 原始历史语料：分层（n=60/prompt）===')
let better=0, worse=0, same=0
const rows = [...byPrompt].sort((a,b)=>(b[1].b-b[1].a)-(a[1].b-a[1].a))
for (const [prompt, r] of rows) {
  const d = r.b - r.a
  if (d>0) better++; else if (d<0) worse++; else same++
  console.log('  ' + JSON.stringify(prompt).padEnd(22) + ' before ' + String(r.b).padStart(2) + '  after ' + String(r.a).padStart(2) + '  差 ' + (d>0?'+':'') + d)
}
console.log('\n改善的 prompt: ' + better + '   没变: ' + same + '   变差: ' + worse)
// 反向的比例：after 违例的样本里，有多少 before 也违例
const aBad = pairs.filter(p=>p.after.bad)
const fromBad = aBad.filter(p=>p.before.bad).length
console.log('\nafter 仍违例的 ' + aBad.length + ' 对里，before 也违例的: ' + fromBad + '（' + (fromBad/aBad.length*100).toFixed(0) + '%）')
console.log('  → 残留的违例里，' + (fromBad/aBad.length*100).toFixed(0) + '% 是「两版都犯」（改不动的那部分）')
// 效果随时间/轮次是否衰减（检查是否只在前几轮有效）
const byRep = new Map()
for (const p of pairs) {
  const k = Math.floor(p.k/10)
  if (!byRep.has(k)) byRep.set(k, {n:0,b:0,a:0})
  const r = byRep.get(k); r.n++; if(p.before.bad) r.b++; if(p.after.bad) r.a++
}
console.log('\n按采样批次（每 10 对一组，看效应是否稳定）:')
for (const [k,r] of [...byRep].sort((a,b)=>a[0]-b[0])) {
  console.log('  批' + k + ' n=' + r.n + '  before ' + (r.b/r.n*100).toFixed(1) + '%  after ' + (r.a/r.n*100).toFixed(1) + '%')
}
