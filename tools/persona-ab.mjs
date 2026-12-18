#!/usr/bin/env node
// tools/persona-ab.mjs —— 人格「在字开头」修复的 A/B 统计检验
// 2026-12-18
//
// 零依赖：只用 node: 内置模块。
//import fs from 'node:fs'
import fs from 'node:fs'


// ── 正式 A/B 实验（并发 + 增量落盘） ────────────────────────────
// 相比上一版的三个改进：
//   ① 高触发率 prompt 集（预实验测得最高 4/6 = 67%，事件率高 3~4 倍）
//   ② 配对设计：同 prompt 的 before/after 成对，用 McNemar 检验
//   ③ 增量落盘：每完成一批就写文件，中途停了也不丢数据
//   ④ 并发 8 路：1200 对从 25 分钟压到 ~3 分钟

const LAME = new Set(['在','在的','在呢','来了','等下','等等','嗯？','？','啊？','干嘛','咋了','啥'])
function explodeSentences(text) {
  const source = String(text).replace(/…{2,}/g, '……')
  const out = []; let buffer = ''
  for (const char of source) {
    buffer += char
    if ('。！？!?'.includes(char) || buffer.endsWith('……')) {
      const piece = buffer.trim(); if (piece !== '') out.push(piece); buffer = ''
    }
  }
  const tail = buffer.trim(); if (tail !== '') out.push(tail)
  return out
}
function splitBubbles(text, maxBubbles = 3) {
  const parts = String(text).split(/\n+/).map(s => s.trim()).filter(s => s !== '')
  const pieces = []
  for (const part of parts) pieces.push(...explodeSentences(part))
  const kept = pieces.slice(0, maxBubbles)
  if (pieces.length > kept.length) {
    const rest = pieces.slice(maxBubbles)
    if (kept.length === 0) kept.push(rest.join('\n'))
    else kept[kept.length-1] = [kept[kept.length-1], ...rest].join('\n')
  }
  return kept
}
function defragBubbles(bubbles) {
  if (!Array.isArray(bubbles) || bubbles.length <= 1) return bubbles
  let list = bubbles.slice()
  while (list.length > 1 && LAME.has(String(list[0]).trim())) list.shift()
  const merged = []
  for (const cur of list) {
    const prev = merged[merged.length-1]
    const short = s => String(s).replace(/\s/g,'').length <= 6
    if (prev !== undefined && short(prev) && short(cur)) { merged[merged.length-1] = prev + '\n' + cur; continue }
    merged.push(cur)
  }
  const deduped = []
  for (const cur of merged) {
    const prev = deduped[deduped.length-1]
    const a = String(prev ?? '').trim(); const b = String(cur ?? '').trim()
    if (prev !== undefined && a === b && b.length > 3) continue
    deduped.push(cur)
  }
  if (deduped.length > 3) return [...deduped.slice(0,2), deduped.slice(2).join('\n')]
  return deduped
}
function sendLike(text) {
  const out = []
  for (const seg of text.split(/(?:^|\n)[ \t]*~~~+[ \t]*/)) {
    for (const b of defragBubbles(splitBubbles(seg, 3))) out.push(b)
  }
  return out
}
const OPENERS = /^(在的|在|等下|干嘛|嗯？|啊？|？)/
function isViolation(text) {
  const t = text.trim()
  const m = OPENERS.exec(t)
  if (!m) return false
  const rest = t.slice(m[0].length).replace(/[\s，。！？!?、]/g, '')
  if (rest.length === 0) return m[0] === '在' || m[0] === '在的' || m[0] === '在呢'
  if (m[0] === '在' && /^(看|算|玩|洗|翻|找|数|理|扫|收|啃|睡|吃|喝|做|写|读|盯|趴|窝|待|想|泡|外)/.test(rest)) return false
  if (m[0] === '干嘛' && /^了/.test(rest)) return false
  return true
}

const KEY = fs.readFileSync('dsh-home/.credentials.yaml','utf8').match(/DEEPSEEK_API_KEY:\s*(\S+)/)[1].trim()
const PERSONAS = {
  before: fs.readFileSync('state/persona/persona-orig.md','utf8'),
  after: fs.readFileSync('state/persona/persona-server.md','utf8'),
}
const PROMPTS = ['你在不在','还在吗','在不在','在吗','你在吗','在嘛','在吗 我问你个事','在吗 在吗','干嘛呢','你在吗在吗在吗']
const PAIRS_PER_PROMPT = Number(process.env.AB_PAIRS || 60)
const REPS = Number(process.env.AB_REPS || 2)
const CONCURRENCY = Number(process.env.AB_CONC || 8)
const OUT = 'state/persona/ab-pairs.json'

async function one(tag, prompt) {
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        { role: 'system', content: PERSONAS[tag] },
        { role: 'user', content: ['现在是 2026-12-18 23:40。','【他是你爸，QQ 2075882909。】','他说：'+prompt,'','只输出你要回的话，不要解释，不要写标记。'].join('\n') },
      ],
      temperature: 1.1, max_tokens: 400, stream: false,
    }),
    signal: AbortSignal.timeout(60000),
  })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const d = await res.json()
  const raw = String(d?.choices?.[0]?.message?.content ?? '').trim()
  const bubbles = sendLike(raw)
  return { bad: bubbles.some(b => isViolation(b)), bubbles: bubbles.map(x=>x.slice(0,30)) }
}

// 构造全部任务
const jobs = []
for (let rep = 0; rep < REPS; rep++) {
  for (const p of PROMPTS) {
    for (let k = 0; k < PAIRS_PER_PROMPT; k++) {
      const first = (k % 2 === 0) ? 'before' : 'after'
      jobs.push({ prompt: p, rep, k, first })
    }
  }
}
console.log('任务：' + jobs.length + ' 对（每对 2 次调用，共 ' + jobs.length*2 + ' 次）并发 ' + CONCURRENCY)

const pairs = []
const t0 = Date.now()
let failed = 0

// 并发池
let next = 0
async function poolWorker() {
  while (true) {
    const i = next++
    if (i >= jobs.length) return
    const job = jobs[i]
    const second = job.first === 'before' ? 'after' : 'before'
    try {
      const r1 = await one(job.first, job.prompt)
      const r2 = await one(second, job.prompt)
      pairs.push({
        prompt: job.prompt, rep: job.rep, k: job.k,
        before: job.first === 'before' ? r1 : r2,
        after: job.first === 'after' ? r1 : r2,
      })
    } catch (e) {
      failed++
    }
    const n = pairs.length
    if (n % 50 === 0 || n === jobs.length) {
      fs.writeFileSync(OUT, JSON.stringify(pairs, null, 1), 'utf8')
      const el = Math.round((Date.now()-t0)/1000)
      console.log('  ' + n + '/' + jobs.length + ' 对完成（' + el + 's）失败 ' + failed)
    }
  }
}
await Promise.all(Array.from({length: CONCURRENCY}, () => poolWorker()))
fs.writeFileSync(OUT, JSON.stringify(pairs, null, 1), 'utf8')
console.log('完成：' + pairs.length + ' 对，失败 ' + failed + '，耗时 ' + Math.round((Date.now()-t0)/1000) + 's')
