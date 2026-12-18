#!/usr/bin/env node
// tools/persona-kappa.mjs —— 判定器效度：与人工标注的一致率 + Cohen's κ
// 2026-12-18
//
// 论文（ai-invite-memory）里最关键的一环：
//   「关键词级判定器与人工一致性 κ≈0，失败集中在语义规则（0.43）而非机械规则（0.87）」
// 没有这一步，判定器算出的通过率就是个自说自话的数字。
//
// 输入：state/persona/holdout.json（带判定器结论）+ holdout-labels.json（人工标注）
// 输出：总体与分规则的 agreement / κ，写进 state/persona/kappa.json
//
// 零依赖：只用 node: 内置模块。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseReply, judgeBubble } from './persona-rules.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'state', 'persona')
const OWNER = '2075882909'

/** Cohen's κ：观察一致率扣除按边缘概率算出的偶然一致。 */
export function cohenKappa(pairs) {
  const n = pairs.length
  if (n === 0) return { po: 0, pe: 0, kappa: 0, n: 0 }
  let agree = 0
  let aFail = 0
  let bFail = 0
  for (const [a, b] of pairs) {
    if (a === b) agree++
    if (a === 'fail') aFail++
    if (b === 'fail') bFail++
  }
  const po = agree / n
  const pe = (aFail / n) * (bFail / n) + ((n - aFail) / n) * ((n - bFail) / n)
  const kappa = pe >= 1 ? 1 : (po - pe) / (1 - pe)
  return { po: Number(po.toFixed(4)), pe: Number(pe.toFixed(4)), kappa: Number(kappa.toFixed(4)), n }
}

function main() {
  const setName = process.env.KAPPA_SET || 'holdout'
  const holdoutPath = path.join(OUT_DIR, setName + '.json')
  const labelsPath = path.join(OUT_DIR, setName + '-labels.json')
  if (!fs.existsSync(holdoutPath) || !fs.existsSync(labelsPath)) {
    console.log('缺 holdout.json 或 holdout-labels.json，无法算 κ。')
    return
  }
  const holdout = JSON.parse(fs.readFileSync(holdoutPath, 'utf8'))
  const labels = JSON.parse(fs.readFileSync(labelsPath, 'utf8'))

  const pairs = []
  const byRule = new Map()
  const disagreements = []
  for (const item of holdout) {
    const human = labels[String(item.id)]
    if (human === undefined) continue
    // 用**当前**规则实时重判，不读 holdout.json 里的旧结论 ——
    // 否则改了规则重算 κ 时看到的还是老数字。
    const who = String(item.who || '')
    const isGroup = who.startsWith('群')
    const parsed = parseReply(item.body)
    const judgments = judgeBubble(parsed, { who, owner: OWNER, addressee: item.addressee || who, prompt: item.prompt || '' })
    const d = judgments.find((x) => x.id === item.rule)
    const auto = d && !d.pass ? 'fail' : 'pass'
    pairs.push([auto, human])
    if (!byRule.has(item.rule)) byRule.set(item.rule, [])
    byRule.get(item.rule).push([auto, human])
    if (auto !== human) {
      disagreements.push({
        id: item.id, rule: item.rule, auto, human,
        body: item.body, prompt: item.prompt, who: item.who,
        evidence: item.evidence,
      })
    }
  }

  const overall = cohenKappa(pairs)
  const perRule = {}
  for (const [rule, p] of byRule) perRule[rule] = cohenKappa(p)

  console.log('=== 判定器效度（与人工标注对比，样本集 ' + setName + '）===')
  console.log(`  样本 ${overall.n} 条  观察一致率 ${(overall.po * 100).toFixed(1)}%  偶然一致 ${(overall.pe * 100).toFixed(1)}%  Cohen's κ = ${overall.kappa.toFixed(3)}`)
  console.log('  分规则：')
  for (const [rule, k] of Object.entries(perRule)) {
    console.log(`    ${rule.padEnd(30)} n=${String(k.n).padStart(2)}  一致率 ${(k.po * 100).toFixed(1)}%  κ=${k.kappa.toFixed(3)}`)
  }
  if (disagreements.length) {
    console.log(`  分歧 ${disagreements.length} 条：`)
    for (const d of disagreements.slice(0, 12)) {
      console.log(`    #${d.id} [${d.rule}] 判定器=${d.auto} 人工=${d.human}  ${d.body.slice(0, 44)}`)
    }
  }

  fs.writeFileSync(path.join(OUT_DIR, 'kappa.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    note: '标注人=本次会话（与规则编写者非完全独立），κ 需按此打折读',
    overall,
    perRule,
    disagreements,
  }, null, 1), 'utf8')
  console.log('')
  console.log('  产出: ' + path.join(OUT_DIR, 'kappa.json'))
}

main()
