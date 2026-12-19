#!/usr/bin/env node
// 第五轮本地行为检查：从 bridge.mjs 里取出相关函数和代码片段，用桩替换外部依赖后真正执行。
// 不连 QQ、不连 DeepSeek、不读写仓库里的日志。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8').replace(/\r\n/g, '\n')
let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK   ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

function grab(decl) {
  const start = src.indexOf(decl)
  if (start < 0) throw new Error('找不到 ' + decl)
  let i = src.indexOf('{', start)
  let depth = 0
  for (; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue }
    if (c === "'" || c === '"' || c === '`') {
      const q = c
      for (i++; i < src.length; i++) { if (src[i] === '\\') { i++; continue } if (src[i] === q) break }
      continue
    }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
  }
  throw new Error('括号不配对 ' + decl)
}

// ---------- 3. 168 识别：message 有值时也看整段响应 ----------
const confirm = new Function(grab('function onebotSendConfirmed') + '\nreturn onebotSendConfirmed')()
check('jing case: retcode 0, message ok, 168 in data other string field -> not confirmed',
  confirm({ retcode: 0, message: 'ok', data: { detail: 'serverErrorCode: 168' } }) === false)
check('retcode 0, message ok, wording ok, 168 text in data.errMsg -> not confirmed',
  confirm({ retcode: 0, message: 'ok', wording: 'ok', data: { errMsg: 'send failed serverErrorCode=168' } }) === false)
check('retcode 0, message ok, 安全风险 in data string -> not confirmed',
  confirm({ retcode: 0, message: 'ok', data: { reason: '账号存在安全风险' } }) === false)
check('retcode 0, message ok, 使用受限 in nested string -> not confirmed',
  confirm({ retcode: 0, message: 'ok', data: { info: { msg: '功能使用受限' } } }) === false)
check('retcode 0, message ok, data.serverErrorCode 168 -> not confirmed',
  confirm({ retcode: 0, message: 'ok', data: { serverErrorCode: 168 } }) === false)
check('normal retcode 0, message ok, message_id -> confirmed',
  confirm({ retcode: 0, message: 'ok', data: { message_id: 9 } }) === true)
check('normal retcode 0 without message -> confirmed', confirm({ retcode: 0, data: { message_id: 9 } }) === true)
check('failed retcode -> not confirmed', confirm({ retcode: 100, message: 'ok' }) === false)

async function runBubbles(responses, text) {
  const logs = []
  let call = 0
  const cfg = { policy: { maxBubbles: 6, longPause: { enable: false, minMs: 0, maxMs: 0 }, bubbleSplit: true, chunkChars: 80, typingPerCharMs: 0, maxTypingMs: 0, minTypingMs: 0 } }
  const code = [
    grab('function chunkText'), grab('function splitBubbles'), grab('const LAME_OPENERS'), grab('function defragBubbles'),
    grab('function onebotSendConfirmed'), grab('async function sendBubbles'),
    'return sendBubbles',
  ].join('\n')
  const sendBubbles = new Function('cfg', 'onebot', 'chatLog', 'log', code)(
    cfg, async () => responses[Math.min(call++, responses.length - 1)], (d, w, t) => logs.push(t), () => {},
  )
  const sent = await sendBubbles({ type: 'private', userId: '1000000001' }, text, 6, true)
  return { sent, logs }
}
let r = await runBubbles([{ retcode: 0, message: 'ok', data: { detail: 'serverErrorCode: 168' } }], '就这一句')
check('chatlog: message ok + 168 in data string -> not written', r.sent === 0 && r.logs.length === 0, JSON.stringify(r))
r = await runBubbles([{ retcode: 0, message: 'ok', data: { message_id: 1 } }], '就这一句')
check('chatlog: confirmed still written', r.sent === 1 && r.logs.length === 1, JSON.stringify(r))

// ---------- 5. 开头重复提示不引用那个字 ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r5-style-'))
const day = (() => { const d = new Date(); const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })()
const variety = new Function('readLogTail', 'path', 'LOG_DIR', 'dayKey', (() => { const a = src.indexOf('function recentVarietyHint() {'); const b = src.indexOf('\n}\n', a); return src.slice(a, b + 3) + '\nreturn recentVarietyHint' })())(
  f => fs.readFileSync(f, 'utf8'), path, tmp, () => day,
)
const chatFile = path.join(tmp, 'chat-' + day + '.log')
fs.writeFileSync(chatFile, [
  '[10:00:01] → 1000000001: 哈哈你好呀今天',
  '[10:01:01] → 1000000001: 哈喽在干嘛呢',
  '[10:02:01] → 1000000001: 哈，刚看到你消息',
  '[10:03:01] → 1000000001: 嗯嗯',
].join('\n') + '\n')
let hint = variety()
check('variety: repeated head gives hint', hint.includes('开头'), JSON.stringify(hint))
check('variety: repeated head char not quoted', !hint.includes('哈'), JSON.stringify(hint))
fs.writeFileSync(chatFile, [
  '[10:00:01] → 1000000001: 今天天气不错呀',
  '[10:01:01] → 1000000001: 我也觉得挺好的',
  '[10:02:01] → 1000000001: 出去走走吧我们',
].join('\n') + '\n')
hint = variety()
check('variety: different heads, no head hint', !hint.includes('开头'), JSON.stringify(hint))
fs.rmSync(tmp, { recursive: true, force: true })

// ---------- 4. 夜间归属：执行源码里实际的归属判断片段 ----------
const attrStart = src.indexOf('    const nightWho = nightAudienceOfDay(dayStr)')
const attrEnd = src.indexOf('    // 热/冷/温/人记超出窗口时先归档再截断', attrStart)
if (attrStart < 0 || attrEnd < 0) throw new Error('找不到夜间归属片段')
const attrBlock = src.slice(attrStart, attrEnd)
function runAttr(chatRaw, summary, dayPeers) {
  const memory = { audienceByText: {} }
  const logs = []
  const code = [
    grab('function nightAudienceOfDay'),
    grab('function nightSummaryMentionsOther'),
    grab('function nightSummaryOnlyAbout'),
    grab('function noteMemoryAudience'),
    'const hot = /[\\[【]\\s*热\\s*[:：]\\s*(.*?)\\s*[\\]】]/.exec(raw)?.[1] ?? ""',
    'const cold = /[\\[【]\\s*冷\\s*[:：]\\s*(.*?)\\s*[\\]】]/.exec(raw)?.[1] ?? ""',
    'const warmText = raw.replace(/\\s+/g, " ").slice(0, 120)',
    attrBlock,
    'return memory.audienceByText',
  ].join('\n')
  const aud = new Function('readDayChatRaw', 'memory', 'log', 'dayStr', 'raw', code)(
    () => chatRaw, memory, s => logs.push(s), '2026-12-18', summary,
  )
  return { aud, logs }
}
const OWNER = '1000000001'
const soloDay = '[09:00:00] ← ' + OWNER + ': 早\n[09:00:05] → ' + OWNER + ': 早呀\n'
let a = runAttr(soloDay, '今天和小美聊了会儿，她说最近很累。\n[热：小美最近很累]\n[冷：小美怕被催]', OWNER)
check('night: summary mentions other person by name only -> not attributed', Object.keys(a.aud).length === 0, JSON.stringify(a))
a = runAttr(soloDay, '今天和他聊了会儿，挺开心的。\n[热：他今天很开心]', OWNER)
check('night: plain summary, solo day -> conservatively not attributed', Object.keys(a.aud).length === 0, JSON.stringify(a))
a = runAttr(soloDay, '[人 2000000002：他生日]\n[热：别人的生日]', OWNER)
check('night: summary with other uid -> not attributed', Object.keys(a.aud).length === 0, JSON.stringify(a))
a = runAttr(soloDay, '[好感 ' + OWNER + ' +1：他来了]\n[热：今天挺好]', OWNER)
check('night: summary with only self uid -> not attributed either (no guessing)', Object.keys(a.aud).length === 0, JSON.stringify(a))

if (failed) { console.log('FAILED ' + failed); process.exit(1) }
console.log('ALL PASSED')
