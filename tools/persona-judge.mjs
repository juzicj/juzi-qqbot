#!/usr/bin/env node
// tools/persona-judge.mjs —— 人格一致性判定器 + 回归测试集构建
// 2026-12-18
//
// 用途：
//   1. 拿历史上每一条真实回复过一遍规则，算出「一致率」
//   2. 定位低分回复（哪些回复违反了她的人设规矩）
//   3. 导出一份回归测试集（固定输入 + 期望行为），以后改 prompt 后重跑对比
//
// ── 判定单位（这一条最容易搞错） ──────────────────────────────────
// bridge.mjs 的 sendBubbles() 每发一个气泡就调一次 chatLog，
// 所以聊天日志里**一行 = 一个已发送的 QQ 气泡**，不是「一句回复」。
// 一轮回复 = 同一个收件人、连续、中间没有别人插话的一组气泡。
// 因此规则分两层判：
//   气泡级（bubble）—— 这条消息本身合不合规（一句一个气泡、禁称呼、客服腔…）
//   轮次级（group）—— 这一轮合不合规（最多一个问句、最多三条、最多两条有态度）
//
// ── 轮次怎么切 ───────────────────────────────────────────────────
// 三条断链：① 别人插话（有 ← 行）② 收件人变了 ③ 相邻气泡间隔 > GAP_SECONDS
// ③ 是必须的：日志里没有「这一轮结束了」的标记，只靠插话切会把相隔半小时的
// 两轮拼成一轮（实测最长能拼到 172 条）。8 秒的来由：桥在一条气泡之间
// 只等打字动画（300~2200ms）+ 可能一次长停顿（1200~2500ms），都在 5 秒内；
// 跨轮要等模型返回，天然更久。阈值敏感度在报告里给了。
//
// ── PCS 口径 ──────────────────────────────────────────────────────
// 照 ai-invite-memory 的 PCS 定义：
//   C(m) = 该模型通过的探针比例（自洽率）
//   A(a,b) = 两个模型判定结果相同的探针比例（一致率）
//   PCS(a,b) = A × min(C(a), C(b))
// 本项目只有一个模型（她），但 PCS 关心的是「改 prompt 之后还是不是同一个人」，
// 所以拿两个系统对比：
//   a = 历史真实回复（过去 34 天她实际怎么说）
//   b = 用当前人设 + 同一批输入重新采样生成的回复
// 自洽率没采样就算不出，本脚本只负责把历史这一侧算准，并给采样侧留好接口；
// 没采样的地方一律记 null，不瞎填数字。
//
// 零依赖：只用 node: 内置模块。

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import {
  BUBBLE_RULES, GROUP_RULES, SOFT_RULES, CORPUS_CHECKS,
  parseReply, judgeBubble, judgeGroup, summarize,
} from './persona-rules.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOG_DIR = path.join(ROOT, 'logs')
const ARCHIVE_DIR = path.join(LOG_DIR, 'archive')
const OUT_DIR = path.join(ROOT, 'state', 'persona')

const OWNER = '2075882909'   // config.json policy.owner（服务器真实人设也用这个号）

/** 跨轮的最大间隔（秒）。见文件头说明。 */
const GAP_SECONDS = 8

/**
 * 桥自己注入的固定文案 / 旧版本桥的截断标记。
 * 这些不是「她说的话」，不该算人格违例。
 */
const BRIDGE_ARTIFACTS = [
  /^…（后面还有，打字打累了，先这样）/,
  /^这个群还没在白名单里/,
  /^我还没被授权跟你说话/,
  /^会话已重置/,
]

const RE_OUT = /^\[(\d\d):(\d\d):(\d\d)\]\s*→\s*(\S+):\s?(.*)$/
const RE_IN = /^\[(\d\d):(\d\d):(\d\d)\]\s*←\s*(\S+):\s?(.*)$/

function listChatLogs() {
  const out = []
  for (const dir of [LOG_DIR, ARCHIVE_DIR]) {
    if (!fs.existsSync(dir)) continue
    for (const name of fs.readdirSync(dir)) {
      const m = name.match(/^chat-(\d{4}-\d{2}-\d{2})\.log(?:\.gz)?$/)
      if (!m) continue
      const file = path.join(dir, name)
      const content = name.endsWith('.gz')
        ? zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')
        : fs.readFileSync(file, 'utf8')
      out.push({ day: m[1], content })
    }
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : 1))
}

function toSeconds(t) {
  const p = String(t).split(':').map(Number)
  return p[0] * 3600 + p[1] * 60 + p[2]
}

/**
 * 把日志解析成事件流：out = 她的气泡，in = 别人说的话。
 * 群里的入站行写成「群<群号>/<用户号>」，拆出真实说话人。
 */
function parseEvents(logs) {
  const events = []
  for (const { day, content } of logs) {
    for (const line of content.split('\n')) {
      const mo = RE_OUT.exec(line)
      if (mo) {
        const who = mo[4]
        // 「空间动态」是发动态，不是聊天回复，不参与人格判定
        if (who === '空间动态') continue
        events.push({ kind: 'out', day, time: mo[1] + ':' + mo[2] + ':' + mo[3], who, body: mo[5] })
        continue
      }
      const mi = RE_IN.exec(line)
      if (mi) {
        const raw = mi[4]
        const slash = raw.indexOf('/')
        events.push({
          kind: 'in',
          day,
          time: mi[1] + ':' + mi[2] + ':' + mi[3],
          who: slash >= 0 ? raw.slice(slash + 1) : raw,
          isGroup: slash >= 0,
          body: mi[5],
        })
      }
    }
  }
  return events
}

/** 桥注入的固定文案？ */
function isBridgeArtifact(body) {
  return BRIDGE_ARTIFACTS.some((re) => re.test(body.trim()))
}

/**
 * 把她的气泡切成「一轮」。
 * 断链：别人插话 / 收件人变了 / 间隔 > GAP_SECONDS。
 */
function groupReplies(events) {
  const groups = []
  let cur = null
  let lastIn = ''
  let lastInWho = ''
  let lastInIsGroup = false
  for (const ev of events) {
    if (ev.kind === 'in') {
      lastIn = ev.body
      lastInWho = ev.who
      lastInIsGroup = ev.isGroup
      cur = null
      continue
    }
    const same = cur && cur.who === ev.who
    const gapOk = same && (toSeconds(ev.time) - toSeconds(cur.lastTime)) <= GAP_SECONDS
    if (same && gapOk) {
      cur.bubbles.push(ev)
      cur.lastTime = ev.time
      continue
    }
    cur = {
      who: ev.who,
      bubbles: [ev],
      start: ev.time,
      end: ev.time,
      lastTime: ev.time,
      prompt: lastIn,
      promptFrom: lastInWho,
      promptIsGroup: lastInIsGroup,
      triggered: lastIn !== '',
    }
    groups.push(cur)
  }
  return groups
}

/** 一轮里的统计量，喂给组级规则。 */
function groupStats(group) {
  const parsed = group.bubbles.map((b) => b.parsed)
  return {
    bubbles: parsed,
    questionCount: parsed.reduce((a, p) => a + p.questionCount, 0),
    opinionCount: parsed.reduce((a, p) => a + p.opinionCount, 0),
  }
}

function main() {
  const logs = listChatLogs()
  const events = parseEvents(logs)
  const groups = groupReplies(events)
  const replies = groups.flatMap((g) => g.bubbles)

  console.log(`扫描 ${logs.length} 天日志，${replies.length} 条气泡，${groups.length} 轮`)

  // ── 逐气泡判定 ──
  let artifactCount = 0
  for (const g of groups) {
    // 群里要判「叫爸」得看**是谁在跟她说话**，不是群号。
    // ← 行记的是「群<号>/<用户号>」，parseEvents 已经把用户号拆出来了。
    const addressee = g.promptFrom || g.who
    for (const it of g.bubbles) {
      it.parsed = parseReply(it.body)
      const ctx = { who: it.who, owner: OWNER, addressee, prompt: g.prompt }
      it.bubbleJudgments = judgeBubble(it.parsed, ctx)
      it.bubbleSum = summarize(it.bubbleJudgments)
      if (isBridgeArtifact(it.body)) artifactCount++
    }
  }

  // ── 逐轮判定 ──
  for (const g of groups) {
    g.stats = groupStats(g)
    g.groupJudgments = judgeGroup(g.stats, { who: g.who, owner: OWNER })
    const all = [...g.bubbles.flatMap((b) => b.bubbleJudgments), ...g.groupJudgments]
    g.sum = summarize(all)
    g.score = g.sum.replyScore
    g.violations = all.filter((x) => !x.pass).map((x) => x.id)
  }

  // ── 总体一致率（硬规则）──
  const allJudgments = groups.flatMap((g) => [
    ...g.bubbles.flatMap((b) => b.bubbleJudgments),
    ...g.groupJudgments,
  ])
  const hardTotal = allJudgments.filter((j) => j.kind === 'hard').length
  const hardPass = allJudgments.filter((j) => j.kind === 'hard' && j.pass).length
  const rate = hardTotal ? hardPass / hardTotal : 1

  console.log('')
  console.log('=== 一致率（硬规则）===')
  console.log(`  硬规则判定 ${hardTotal} 项，通过 ${hardPass} 项 = ${(rate * 100).toFixed(1)}%`)
  const perfect = groups.filter((g) => g.violations.length === 0).length
  console.log(`  完全合规的轮次：${perfect} / ${groups.length} = ${(perfect / groups.length * 100).toFixed(1)}%`)
  console.log(`  完全合规的气泡：${replies.filter((b) => b.bubbleSum.hardFail === 0).length} / ${replies.length}`)
  console.log(`  （另有 ${artifactCount} 条桥注入的固定文案，不计入违例统计）`)
  console.log('  PCS：自洽率未测（需同一输入多次采样调模型），故记 null，不填数字')

  // ── 各规则违例统计 ──
  console.log('')
  console.log('=== 各规则违例统计 ===')
  const byRule = new Map()
  for (const g of groups) {
    for (const x of [...g.bubbles.flatMap((b) => b.bubbleJudgments), ...g.groupJudgments]) {
      if (x.pass) continue
      const cur = byRule.get(x.id) || { id: x.id, kind: x.kind, src: x.src, desc: x.desc, n: 0, samples: [] }
      cur.n++
      if (cur.samples.length < 3) {
        const b0 = g.bubbles.find((b) => b.bubbleJudgments.some((y) => y.id === x.id && !y.pass))
        cur.samples.push({
          day: g.bubbles[0].day,
          time: g.bubbles[0].time,
          who: g.who,
          body: (b0 ? b0.body : g.bubbles[0].body).slice(0, 60),
        })
      }
      byRule.set(x.id, cur)
    }
  }
  const ruleRows = [...byRule.values()].sort((a, b) => b.n - a.n)
  if (!ruleRows.length) console.log('  （没有违例）')
  for (const r of ruleRows) {
    console.log(`  ${r.id.padEnd(24)} ${r.src}  违例 ${r.n} 轮  ${r.desc}`)
    for (const s of r.samples) console.log(`      ${s.day} ${s.time} [${s.who}] ${s.body.replace(/\n/g, ' | ')}`)
  }

  // ── 语料级体检 ──
  console.log('')
  console.log('=== 语料级体检（比例要求，不摊到单条上判违例）===')
  const totalBubbles = replies.length
  const groupTotal = groups.length
  const groupsWithVoice = groups.filter((g) => g.bubbles.some((b) => b.parsed.hasVoice)).length
  const groupsWithSticker = groups.filter((g) => g.bubbles.some((b) => b.parsed.hasSticker)).length
  const groupsWithQuestion = groups.filter((g) => g.stats.questionCount > 0).length
  const groupsPureAck = groups.filter((g) => g.bubbles.length === 1 && g.bubbles[0].parsed.isPureAck).length
  const bubbleVoice = replies.filter((b) => b.parsed.hasVoice).length
  const bubbleSticker = replies.filter((b) => b.parsed.hasSticker).length
  const bubbleQuestion = replies.filter((b) => b.parsed.questionCount > 0).length
  const corpusStats = {
    'voice-rate': groupTotal ? groupsWithVoice / groupTotal : 0,
    'sticker-rate': groupTotal ? groupsWithSticker / groupTotal : 0,
    'question-rate': groupTotal ? groupsWithQuestion / groupTotal : 0,
    'lame-word-rate': groupTotal ? groupsPureAck / groupTotal : 0,
    bubbles: totalBubbles,
    groups: groupTotal,
    bubbleVoiceRate: totalBubbles ? bubbleVoice / totalBubbles : 0,
    bubbleStickerRate: totalBubbles ? bubbleSticker / totalBubbles : 0,
    bubbleQuestionRate: totalBubbles ? bubbleQuestion / totalBubbles : 0,
  }
  for (const c of CORPUS_CHECKS) {
    const v = corpusStats[c.id]
    const ok = c.dir === 'min' ? v >= c.target : v <= c.target
    console.log(`  ${ok ? 'OK  ' : '不足'} ${c.id.padEnd(16)} ${(v * 100).toFixed(1)}%  目标 ${c.dir === 'min' ? '≥' : '≤'} ${(c.target * 100).toFixed(0)}%  ${c.src}  ${c.desc}`)
  }
  console.log(`  （气泡级：语音 ${(corpusStats.bubbleVoiceRate * 100).toFixed(1)}% / 表情 ${(corpusStats.bubbleStickerRate * 100).toFixed(1)}% / 带问号 ${(corpusStats.bubbleQuestionRate * 100).toFixed(1)}%）`)

  // ── 低分回复定位 ──
  const low = groups.filter((g) => g.violations.length > 0)
    .sort((a, b) => a.score - b.score)
  console.log('')
  console.log(`=== 有违例的轮次 ${low.length} / ${groups.length}（最低分在前）===`)
  for (const g of low.slice(0, 20)) {
    console.log(`  ${(g.score * 100).toFixed(0).padStart(3)}%  ${g.bubbles[0].day} ${g.bubbles[0].time} [${g.who}] ${g.bubbles.length} 条`)
    console.log(`        违反: ${g.violations.join(', ')}`)
    console.log(`        ${g.bubbles.map((b) => b.body.replace(/\n/g, ' | ')).join(' ⏎ ').slice(0, 90)}`)
  }

  // ── 产出 ──
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const allRows = groups.map((g) => ({
    day: g.bubbles[0].day,
    start: g.start,
    end: g.end,
    who: g.who,
    prompt: g.prompt,
    promptFrom: g.promptFrom,
    triggered: g.triggered,
    bubbles: g.bubbles.map((b) => ({
      time: b.time,
      body: b.body,
      score: Number(b.bubbleSum.replyScore.toFixed(4)),
      violations: b.bubbleJudgments.filter((x) => !x.pass).map((x) => x.id),
      detail: b.bubbleJudgments.map((x) => ({ id: x.id, kind: x.kind, pass: x.pass, evidence: x.evidence })),
    })),
    score: Number(g.score.toFixed(4)),
    violations: g.violations,
  }))

  fs.writeFileSync(
    path.join(OUT_DIR, 'judgments-all.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      owner: OWNER,
      unit: 'bubble = 一行日志 = 一个已发送气泡；group = 同收件人连续、中间没人插话、间隔≤' + GAP_SECONDS + '秒的一组气泡 = 一轮',
      gapSeconds: GAP_SECONDS,
      totals: { days: logs.length, bubbles: replies.length, groups: groups.length, bridgeArtifacts: artifactCount },
      baseline: { hardPass, hardTotal, rate: Number(rate.toFixed(4)) },
      pcs: null,
      pcsNote: '自洽率（同一输入多次采样判定一致的比例）未测：需要真的调模型多次采样，故留 null',
      corpus: corpusStats,
      rows: allRows,
    }, null, 1),
    'utf8',
  )

  // 回归测试集：低分全收 + 高分抽样。每条都带 prompt（他说了什么），
  // 改完 prompt 后可以拿同样的输入重新跑，对比判定结果。
  const bad = allRows.filter((x) => x.violations.length > 0)
  const goodPool = allRows.filter((x) => x.violations.length === 0)
  const step = Math.max(1, Math.floor(goodPool.length / 120))
  const good = goodPool.filter((_, i) => i % step === 0).slice(0, 120)
  const suite = {
    createdAt: new Date().toISOString(),
    owner: OWNER,
    note: 'prompt = 他说的话；expect = 期望这轮回复完全合规（所有硬规则通过）',
    unit: 'bubble = 一个已发送气泡；group = 一轮',
    ruleCount: BUBBLE_RULES.length + GROUP_RULES.length,
    softRules: SOFT_RULES.map((s) => ({ id: s.id, src: s.src, desc: s.desc })),
    baseline: { hardPass, hardTotal, rate: Number(rate.toFixed(4)), bubbles: replies.length, groups: groups.length },
    cases: [
      ...bad.map((x) => ({ kind: 'violation', day: x.day, start: x.start, who: x.who, prompt: x.prompt, bubbles: x.bubbles.map((b) => b.body), expect: 'compliant', violations: x.violations })),
      ...good.map((x) => ({ kind: 'baseline', day: x.day, start: x.start, who: x.who, prompt: x.prompt, bubbles: x.bubbles.map((b) => b.body), expect: 'compliant', violations: [] })),
    ],
  }
  fs.writeFileSync(path.join(OUT_DIR, 'regression-suite.json'), JSON.stringify(suite, null, 1), 'utf8')

  console.log('')
  console.log('=== 产出 ===')
  console.log(`  ${path.join(OUT_DIR, 'judgments-all.json')}`)
  console.log(`  ${path.join(OUT_DIR, 'regression-suite.json')}（${suite.cases.length} 条：${bad.length} 违例样本 + ${good.length} 合规基线）`)
  console.log(`  基线一致率 ${(rate * 100).toFixed(1)}%（${hardPass}/${hardTotal}）`)
  console.log('  PCS：null（自洽率需采样，未测不填）')
}

main()
