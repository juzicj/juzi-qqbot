#!/usr/bin/env node
// 第四轮本地行为检查：从 bridge.mjs 里取出相关函数，用桩替换外部依赖后真正执行。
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

/** 取出从声明开始、按花括号配对结束的一段源码（跳过字符串和注释里的括号）。 */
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

// ---------- 3. 发送确认 ----------
const confirmMod = new Function(grab('function onebotSendConfirmed') + '\nreturn onebotSendConfirmed')()
check('confirm retcode 0', confirmMod({ retcode: 0, data: { message_id: 5 } }) === true)
check('confirm retcode 0 + serverErrorCode 168 in data', confirmMod({ retcode: 0, data: { serverErrorCode: 168 } }) === false)
check('confirm retcode 0 + top serverErrorCode 168', confirmMod({ retcode: 0, serverErrorCode: 168 }) === false)
check('confirm retcode 0 + wording serverErrorCode 168', confirmMod({ retcode: 0, wording: 'serverErrorCode: 168' }) === false)
check('confirm retcode 0 + 安全风险', confirmMod({ retcode: 0, message: '安全风险' }) === false)
check('confirm message_id only', confirmMod({ data: { message_id: 7 } }) === true)
check('confirm no marker', confirmMod({}) === false)
check('confirm failed retcode', confirmMod({ retcode: 100 }) === false)

// ---------- 4. sendBubbles 写聊天记录 ----------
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
    cfg,
    async () => responses[Math.min(call++, responses.length - 1)],
    (dir, who, t) => logs.push(t),
    () => {},
  )
  const sent = await sendBubbles({ type: 'private', userId: '1000000001' }, text, 6, true)
  return { sent, logs }
}
const one = '就这一句'
let r = await runBubbles([{ retcode: 0, data: { message_id: 1 } }], one)
check('chatlog confirmed written', r.sent === 1 && r.logs.length === 1, JSON.stringify(r))
r = await runBubbles([{ retcode: 0, data: { serverErrorCode: 168 } }], one)
check('chatlog retcode0+168 not written, sent 0', r.sent === 0 && r.logs.length === 0, JSON.stringify(r))
r = await runBubbles([{ status: 'ok' }], one)
check('chatlog no marker not written', r.sent === 0 && r.logs.length === 0, JSON.stringify(r))
r = await runBubbles([{ retcode: 100, message: 'x' }], one)
check('chatlog failed retcode not written', r.sent === 0 && r.logs.length === 0, JSON.stringify(r))
// 多气泡：第一条确认、第二条风控，只记第一条；反过来也一样
const multi = '第一句话说了一件挺长的事情给你听。\n第二句又说了另外一件挺长的事情。'
r = await runBubbles([{ retcode: 0, data: { message_id: 1 } }, { retcode: 0, data: { serverErrorCode: 168 } }], multi)
check('chatlog partial: first confirmed kept, second 168 dropped',
  r.sent === 1 && r.logs.length === 1 && r.logs[0].startsWith('第一句'), JSON.stringify(r))
r = await runBubbles([{ status: 'ok' }, { retcode: 0, data: { message_id: 2 } }], multi)
check('chatlog partial: first unconfirmed dropped, second confirmed kept',
  r.sent === 1 && r.logs.length === 1 && r.logs[0].startsWith('第二句'), JSON.stringify(r))
r = await runBubbles([{ retcode: 0, data: { message_id: 1 } }], multi)
check('chatlog all confirmed: both written', r.sent === 2 && r.logs.length === 2, JSON.stringify(r))

// ---------- 5. 反重复不再贴原话 ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-style-'))
const day = (() => { const d = new Date(); const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })()
function writeChat(lines) { fs.writeFileSync(path.join(tmp, 'chat-' + day + '.log'), lines.join('\n') + '\n') }
const repeatBlockStart = src.indexOf('  const repeats = recentRepeatLines(')
const repeatBlock = src.slice(repeatBlockStart, src.indexOf('\n  }', repeatBlockStart) + 4)
const tailStart = src.indexOf('    const rawTail = fs.readFileSync(')
const tailBlock = '{\n  try {\n' + src.slice(tailStart, src.indexOf('} catch', tailStart)) + '  } catch {}\n}'
function styleHints() {
  const code = [
    grab('function recentRepeatLines'),
    'let task = ""',
    repeatBlock,
    tailBlock,
    'return task',
  ].join('\n')
  return new Function('readLogTail', 'fs', 'path', 'LOG_DIR', 'dayKey', code)(
    f => fs.readFileSync(f, 'utf8'), fs, path, tmp, () => day,
  )
}
writeChat([
  '[10:00:00] ← 1000000001: 在吗',
  '[10:00:01] → 1000000001: 嗯呢在的呀',
  '[10:01:00] ← 1000000001: 吃了吗',
  '[10:01:01] → 1000000001: 吃过啦好撑',
  '[10:02:00] ← 1000000001: 睡了吗',
  '[10:02:01] → 1000000001: 还没睡呢困',
])
let hint = styleHints()
check('style no-repeat: no original short lines quoted', !/嗯呢在的呀|吃过啦好撑|还没睡呢困/.test(hint), JSON.stringify(hint))
writeChat([
  '[10:00:01] → 1000000001: 嗯呢在的呀',
  '[10:01:01] → 1000000001: 吃过啦好撑',
  '[10:02:01] → 1000000001: 嗯呢在的呀',
  '[10:03:01] → 1000000001: 早点睡吧晚安',
  '[10:04:01] → 1000000001: 快去睡吧晚安',
  '[10:05:01] → 1000000001: 记得睡吧晚安',
])
hint = styleHints()
check('style repeated: hint given', hint.includes('重复'), JSON.stringify(hint))
check('style repeated: original lines not quoted', !/嗯呢在的呀|吃过啦好撑/.test(hint), JSON.stringify(hint))
check('style repeated ending: ending words not quoted', !hint.includes('晚安'), JSON.stringify(hint))
check('style repeated ending: hint given', hint.includes('收尾'), JSON.stringify(hint))
const selfLines = new Function('readRecentChat', grab('function recentSelfLines') + '\nreturn recentSelfLines')(() => '[10:00:01] → 1: 嗯呢在的呀\n')
check('recentSelfLines returns empty', selfLines() === '')
fs.rmSync(tmp, { recursive: true, force: true })

// ---------- 6. 夜间归属 ----------
const mentions = new Function(grab('function nightSummaryMentionsOther') + '\nreturn nightSummaryMentionsOther')()
const OWNER = '1000000001'
check('night [人 other]', mentions('[人 2000000002：他生日]', OWNER) === true)
check('night [好感 other]', mentions('今天还行\n[好感 2000000002 +2：他客气]', OWNER) === true)
check('night prose other uid', mentions('下午 2000000002 来问了作业', OWNER) === true)
check('night only self uid', mentions('[好感 +1：他来了] 1000000001 今天挺开心', OWNER) === false)
check('night no ids', mentions('今天和他聊了会儿，挺开心的。', OWNER) === false)
check('night date/time not ids', mentions('2026-12-19 23:30 写的，12月的事', OWNER) === false)

// 当天只剩归档：readDayStats 只读明文，夜间流程跳过，不会写归属
const arch = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-night-'))
fs.mkdirSync(path.join(arch, 'archive'))
const zlib = await import('node:zlib')
fs.writeFileSync(path.join(arch, 'archive', 'chat-2026-12-10.log.gz'), zlib.gzipSync(Buffer.from('[09:00:00] ← ' + OWNER + ': hi\n')))
const stats = new Function('fs', 'path', 'LOG_DIR', 'cfg', grab('function readDayStats') + '\nreturn readDayStats')(fs, path, arch, { policy: { owner: OWNER } })
check('night archive-only: readDayStats total 0 (nightly skips, no attribution)', stats('2026-12-10').total === 0)
fs.rmSync(arch, { recursive: true, force: true })

if (failed) { console.log('FAILED ' + failed); process.exit(1) }
console.log('ALL PASSED')
