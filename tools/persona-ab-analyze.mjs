#!/usr/bin/env node
// tools/persona-ab-analyze.mjs —— 人格「在字开头」修复的 A/B 统计检验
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
  const chi2 = (Math.abs(b-c)-1)**2/n
  return 2*(1-normalCdf(Math.sqrt(Math.max(0,chi2))))
}
for (const [file, label] of [['ab-pairs.json','高诱导 prompt 集'],['ab-pairs-hist.json','原始历史触发语料']]) {
  const pairs = JSON.parse(fs.readFileSync('state/persona/'+file,'utf8'))
  const N = pairs.length
  const bN = pairs.filter(p=>p.before.bad).length
  const aN = pairs.filter(p=>p.after.bad).length
  const wb = wilson(bN,N), wa = wilson(aN,N)
  const b01 = pairs.filter(p=>p.before.bad&&!p.after.bad).length
  const c10 = pairs.filter(p=>!p.before.bad&&p.after.bad).length
  const p = mcnemarP(b01,c10)
  const overlap = !(wb.hi < wa.lo || wa.hi < wb.lo)
  console.log('=== ' + label + '（' + N + ' 对）===')
  console.log('  before ' + bN + '/' + N + ' = ' + (wb.p*100).toFixed(1) + '%  CI [' + (wb.lo*100).toFixed(1) + ', ' + (wb.hi*100).toFixed(1) + ']')
  console.log('  after  ' + aN + '/' + N + ' = ' + (wa.p*100).toFixed(1) + '%  CI [' + (wa.lo*100).toFixed(1) + ', ' + (wa.hi*100).toFixed(1) + ']')
  console.log('  差值 ' + ((wb.p-wa.p)*100).toFixed(1) + 'pp   CI ' + (overlap ? '重叠' : '不重叠'))
  console.log('  McNemar: b=' + b01 + ' c=' + c10 + '  p=' + (p < 1e-10 ? '<1e-10' : p.toFixed(5)) + '  → ' + (p<0.05?'显著':'不显著'))
  console.log('')
}
