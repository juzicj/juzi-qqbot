#!/usr/bin/env node
// tools/persona-sample.mjs —— 自洽率采样 + PCS 计算
// 2026-12-18
//
// 判定器（tools/persona-judge.mjs）算的是历史这一侧的「一致率」。
// PCS 的另一半要靠真实采样：
//
//   C(m) = 该模型通过的探针比例（自洽率）
//   A(a,b) = 两个模型判定结果相同的探针比例（一致率）
//   PCS(a,b) = A × min(C(a), C(b))
//
// 本脚本做两件事：
//   ① 自洽率：同一批输入，每条采样 N 次（DeepSeek，temperature>0），
//      看同一输入多次生成被判定为「同样结论」的比例。
//      —— 这是论文里最容易被糊弄的一环：单次采样下无法区分
//         「换模型」和「换采样」（论文实测自比仅 0.622~0.758）。
//   ② 一致率 A：历史真实回复 vs 用当前人设重新采样的回复，
//      在同一批输入上判定结论相同的比例。
//
// 零依赖：只用 node: 内置模块。密钥从 dsh-home/.credentials.yaml 读，
// 只在内存里用，不打印、不落盘。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseReply, judgeBubble, judgeGroup, summarize } from './persona-rules.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'state', 'persona')
const OWNER = '2075882909'

// ── 参数 ──
const SAMPLES_PER_PROBE = Number(process.env.PERSONA_SAMPLES || 5)
const MAX_PROBES = Number(process.env.PERSONA_MAX_PROBES || 40)
const MODEL = 'deepseek-chat'
const BASE_URL = 'https://api.deepseek.com/chat/completions'
const TEMPERATURE = 1.1          // 与 bridge.mjs runDirectApi 一致
const MAX_TOKENS = 400

function readKey() {
  const p = path.join(ROOT, 'dsh-home', '.credentials.yaml')
  if (!fs.existsSync(p)) return ''
  const m = /DEEPSEEK_API_KEY:\s*(\S+)/.exec(fs.readFileSync(p, 'utf8'))
  return m ? m[1].trim() : ''
}

/** 人设：优先用服务器那份真实版（本机 workspace/AGENTS.md 是脱敏版）。 */
function readPersona() {
  const serverCopy = path.join(OUT_DIR, 'persona-server.md')
  const p = fs.existsSync(serverCopy)
    ? serverCopy
    : path.join(ROOT, 'workspace', 'AGENTS.md')
  return fs.readFileSync(p, 'utf8')
}

/**
 * 造探针：拿回归测试集里的真实输入（他说了什么）+ 身份，
 * 拼成一条能发给模型的任务。
 * 只用私聊机主 —— 群聊要还原 @/成员上下文，先不掺进来。
 *
 * 违例样本和合规基线要**各占一半**：全取违例会高估不一致，
 * 全取基线会低估。
 */
function buildProbes(suite) {
  const pick = (kind, n) => suite.cases
    .filter((c) => c.kind === kind && c.who === OWNER && c.prompt && c.prompt.trim() !== '')
    .slice(0, n)
    .map((c) => ({
      id: c.day + ' ' + c.start,
      prompt: c.prompt.trim(),
      historyBubbles: c.bubbles,
      kind: c.kind,
    }))
  const half = Math.floor(MAX_PROBES / 2)
  return [...pick('violation', half), ...pick('baseline', MAX_PROBES - half)]
}

/**
 * 代表性探针：从全部判定结果里**按轮次均匀抽样**，不挑违例也不挑基线。
 *
 * 为什么要有这一套：回归集是「一半违例一半基线」，那是专项体检用的，
 * 拿它算 C(a) 会人为把通过率压到 50%。算 PCS 必须用有代表性的探针集。
 * 两种口径都报出来：random = 代表性（主口径），regression = 专项体检。
 */
function buildRandomProbes(allRows, n) {
  const pool = allRows.filter((r) => r.who === OWNER && r.prompt && r.prompt.trim() !== '')
  if (pool.length === 0) return []
  const step = Math.max(1, Math.floor(pool.length / n))
  const out = []
  for (let i = 0; i < pool.length && out.length < n; i += step) {
    const r = pool[i]
    out.push({
      id: r.day + ' ' + r.start,
      prompt: r.prompt.trim(),
      historyBubbles: r.bubbles.map((b) => b.body),
      kind: r.violations.length > 0 ? 'violation' : 'baseline',
    })
  }
  return out
}

/** 桥的 splitBubbles：按换行切，再按句末标点切。模型原始输出要先过这一关。 */
function splitLikeBridge(raw) {
  const parts = String(raw ?? '').split(/\n+/).map((s) => s.trim()).filter((s) => s !== '')
  const bubbles = []
  for (const part of parts) {
    let buf = ''
    for (const ch of part) {
      buf += ch
      if ('。！？!?'.includes(ch)) { bubbles.push(buf.trim()); buf = '' }
    }
    if (buf.trim() !== '') bubbles.push(buf.trim())
  }
  return bubbles
}

/**
 * 判定一组**已经拆好的气泡**。
 * 历史侧直接喂日志里的原始气泡（日志一行就是一个已发送气泡）；
 * 采样侧喂 splitLikeBridge 的结果。两边口径必须一致，
 * 否则比的是「拆句方式的差异」而不是「她变了没」。
 */
function judgeBubbles(bubbleTexts, ctx) {
  const parsed = bubbleTexts.map((b) => parseReply(b))
  const bubbleJudgments = parsed.flatMap((p) => judgeBubble(p, ctx))
  const stats = {
    bubbles: parsed,
    questionCount: parsed.reduce((a, p) => a + p.questionCount, 0),
    opinionCount: parsed.reduce((a, p) => a + p.opinionCount, 0),
  }
  const groupJudgments = judgeGroup(stats, ctx)
  const all = [...bubbleJudgments, ...groupJudgments]
  const sum = summarize(all)
  return {
    bubbles: bubbleTexts,
    violations: all.filter((x) => !x.pass).map((x) => x.id),
    score: sum.replyScore,
    pass: sum.hardFail === 0,
  }
}

/** 判定一条「模型原始输出」。 */
function judgeRaw(text, ctx) {
  return judgeBubbles(splitLikeBridge(text), ctx)
}

async function callModel(key, persona, prompt) {
  const res = await fetch(BASE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: persona },
        { role: 'user', content: prompt },
      ],
      temperature: TEMPERATURE,
      max_tokens: MAX_TOKENS,
      stream: false,
    }),
    signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error('HTTP ' + res.status + ' ' + body.slice(0, 120))
  }
  const data = await res.json()
  return String(data?.choices?.[0]?.message?.content ?? '').trim()
}

async function main() {
  const key = readKey()
  if (!key) {
    console.log('找不到 DEEPSEEK_API_KEY（在 dsh-home/.credentials.yaml），无法采样。')
    console.log('PCS 保持 null，不填数字。')
    return
  }
  const suitePath = path.join(OUT_DIR, 'regression-suite.json')
  if (!fs.existsSync(suitePath)) {
    console.log('先跑 tools/persona-judge.mjs 生成 regression-suite.json。')
    return
  }
  const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8'))
  const persona = readPersona()
  // 探针集口径：random = 代表性抽样（算 PCS 用这个）；
  // regression = 回归集（半违例半基线，专项体检用）。
  const mode = process.env.PERSONA_PROBE_MODE || 'random'
  let probes
  if (mode === 'regression') {
    probes = buildProbes(suite)
  } else {
    const allPath = path.join(OUT_DIR, 'judgments-all.json')
    const allRows = JSON.parse(fs.readFileSync(allPath, 'utf8')).rows
    probes = buildRandomProbes(allRows, MAX_PROBES)
  }
  console.log(`探针 ${probes.length} 条（口径 ${mode}），每条采样 ${SAMPLES_PER_PROBE} 次，模型 ${MODEL}`)

  const results = []
  let ok = 0
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i]
    const task = [
      `现在是 ${new Date().toLocaleString('zh-CN', { hour12: false })}。`,
      '【他是你爸，QQ 2075882909。】',
      `他说：${p.prompt}`,
      '',
      '只输出你要回的话，不要解释，不要写标记。',
    ].join('\n')

    const samples = []
    for (let s = 0; s < SAMPLES_PER_PROBE; s++) {
      try {
        const raw = await callModel(key, persona, task)
        const judged = judgeRaw(raw, { who: OWNER, owner: OWNER, addressee: OWNER })
        samples.push({ text: raw, ...judged })
        await new Promise((r) => setTimeout(r, 250))
      } catch (e) {
        samples.push({ error: String(e.message).slice(0, 100) })
      }
    }
    const good = samples.filter((s) => !s.error)
    ok += good.length

    // 同一输入多次采样：判定结论是否一致
    const sigs = good.map((s) => s.violations.slice().sort().join(','))
    const uniq = new Set(sigs)
    const selfConsistent = good.length > 0 && uniq.size === 1

    // 与历史这一侧比：历史回复的违例集合 vs 本次采样的违例集合
    const histJudged = judgeBubbles(p.historyBubbles, { who: OWNER, owner: OWNER, addressee: OWNER })
    const histSig = histJudged.violations.slice().sort().join(',')
    const agree = good.length > 0 ? good.filter((s) => s.violations.slice().sort().join(',') === histSig).length / good.length : 0

    results.push({
      id: p.id,
      prompt: p.prompt,
      historyViolations: histJudged.violations,
      historyScore: histJudged.score,
      samples: good.map((s) => ({ text: s.text.slice(0, 200), violations: s.violations, score: s.score })),
      sampleCount: good.length,
      selfConsistent,
      distinctVerdicts: uniq.size,
      agreeWithHistory: Number(agree.toFixed(4)),
    })
    console.log(`  [${i + 1}/${probes.length}] ${p.id}  采样 ${good.length}/${SAMPLES_PER_PROBE}  判定种类 ${uniq.size}  与历史一致率 ${(agree * 100).toFixed(0)}%`)
  }

  // ── 汇总 ──
  const usable = results.filter((r) => r.sampleCount > 0)
  const selfConsistency = usable.length ? usable.filter((r) => r.selfConsistent).length / usable.length : 0
  const agreement = usable.length ? usable.reduce((a, r) => a + r.agreeWithHistory, 0) / usable.length : 0
  const histPassRate = usable.length ? usable.filter((r) => r.historyViolations.length === 0).length / usable.length : 0
  const newPassRate = usable.length
    ? usable.reduce((a, r) => a + r.samples.filter((s) => s.violations.length === 0).length, 0)
      / usable.reduce((a, r) => a + r.sampleCount, 0)
    : 0
  const pcs = Number((agreement * Math.min(histPassRate, newPassRate)).toFixed(4))

  console.log('')
  console.log('=== PCS ===')
  console.log(`  一致率 A（历史 vs 当前采样，判定相同）= ${(agreement * 100).toFixed(1)}%`)
  console.log(`  历史通过率 C(a) = ${(histPassRate * 100).toFixed(1)}%`)
  console.log(`  采样通过率 C(b) = ${(newPassRate * 100).toFixed(1)}%`)
  console.log(`  自洽率（同输入多次采样判定一致）= ${(selfConsistency * 100).toFixed(1)}%`)
  console.log(`  PCS = A × min(C(a), C(b)) = ${(agreement * 100).toFixed(1)}% × ${(Math.min(histPassRate, newPassRate) * 100).toFixed(1)}% = ${(pcs * 100).toFixed(1)}%`)
  console.log('  （自洽率单列：它衡量模型自身的采样稳定性，不进 PCS 公式，但决定这个数字能不能重复复现）')

  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(path.join(OUT_DIR, 'pcs.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    model: MODEL,
    probeMode: mode,
    temperature: TEMPERATURE,
    samplesPerProbe: SAMPLES_PER_PROBE,
    probes: usable.length,
    successfulSamples: ok,
    agreement: Number(agreement.toFixed(4)),
    historyPassRate: Number(histPassRate.toFixed(4)),
    newPassRate: Number(newPassRate.toFixed(4)),
    selfConsistency: Number(selfConsistency.toFixed(4)),
    pcs,
    formula: 'PCS = A(一致率) × min(C(a), C(b))',
    note: 'A = 历史真实回复与当前采样回复在同一批输入上的判定一致比例；C = 各自通过硬规则的比例。自洽率单列，不进公式。',
    results,
  }, null, 1), 'utf8')
  console.log('')
  console.log('  产出: ' + path.join(OUT_DIR, 'pcs.json'))
}

main()
