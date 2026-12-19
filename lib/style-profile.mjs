#!/usr/bin/env node
// lib/style-profile.mjs —— 风格画像（只统计，不注入）
// 2026-12-19 第 2 步
//
// 从历史聊天日志里她自己发出的回复（→ 行）统计：
//   句首高频、句末高频、平均句长、问句比例、标点使用习惯
// 输出 state/style-profile.json。
//
// 为什么只统计不注入：PCS 那篇实测「风格卡不能注入提示词」，注进去会降低规则一致性。
// 本模块不碰 bridge.mjs，不被任何生成路径引用。
//
// 没有历史日志时不编样本：sampleCount = 0，各项为空，并写明原因。
//
// 跑法：node lib/style-profile.mjs            （扫 <项目根>/logs 和 logs/archive，写 state/style-profile.json）
//       node lib/style-profile.mjs --print    （同时打印到屏幕）
//
// 零依赖：只用 node: 内置模块。

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

const RE_OUT = /^\[(\d\d):(\d\d):(\d\d)\]\s*→\s*(\S+):\s?(.*)$/

// 桥自己补的话，不是她说的
const ARTIFACTS = [
  /^…（后面还有，打字打累了，先这样）/,
  /^这个群还没在白名单里/,
  /^我还没被授权跟你说话/,
  /^会话已重置/,
]

const PUNCT = ['，', '。', '！', '？', '…', '~', '、', '；', '：']

function listLogFiles(logDir) {
  const out = []
  for (const dir of [logDir, path.join(logDir, 'archive')]) {
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names) {
      if (/^chat-\d{4}-\d{2}-\d{2}\.log(\.gz)?$/.test(name)) out.push(path.join(dir, name))
    }
  }
  return out.sort()
}

/** 她发出的文字回复。语音取转写文字；图片、表情、唱歌这类非文字不算。 */
export function collectReplies(logDir) {
  const replies = []
  const files = listLogFiles(logDir)
  for (const file of files) {
    let raw = ''
    try {
      const buf = fs.readFileSync(file)
      raw = file.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8')
    } catch { continue }
    for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const m = RE_OUT.exec(line)
      if (!m) continue
      let text = m[5].trim()
      if (text.startsWith('[语音]')) text = text.slice(4).trim()
      else if (/^\[(图片|图|表情|唱|视频|文件)\]/.test(text)) continue
      if (text === '' || ARTIFACTS.some(re => re.test(text))) continue
      replies.push(text)
    }
  }
  return { replies, files: files.length }
}

function splitSentences(text) {
  const out = []
  let buf = ''
  const chars = [...String(text)]
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === '\n') {
      if (buf.trim()) out.push(buf.trim())
      buf = ''
      continue
    }
    buf += ch
    const ellipsisEnd = ch === '…' && chars[i - 1] === '…' && chars[i + 1] !== '…'
    if ('。！？!?'.includes(ch) || ellipsisEnd) {
      // 连续的问号叹号归到同一句
      while (i + 1 < chars.length && '。！？!?'.includes(chars[i + 1])) { buf += chars[++i] }
      if (buf.trim()) out.push(buf.trim())
      buf = ''
    }
  }
  if (buf.trim()) out.push(buf.trim())
  return out
}

function topN(map, n = 15) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map(([text, count]) => ({ text, count }))
}

function bump(map, key) {
  if (!key) return
  map.set(key, (map.get(key) ?? 0) + 1)
}

const TAIL_PUNCT = /[。！？!?…~～，,、；;：:\s]+$/g

export function buildProfile(replies, { files = 0, now = new Date() } = {}) {
  const base = {
    generatedAt: now.toISOString(),
    note: '只统计，不注入 prompt',
    logFiles: files,
    sampleCount: replies.length,
  }
  if (replies.length === 0) {
    return {
      ...base,
      empty: true,
      reason: files === 0 ? '没有找到历史聊天日志，没有样本可统计' : '历史日志里没有她发出的文字回复，没有样本可统计',
      sentences: 0,
      sentenceStart: [],
      sentenceStart2: [],
      sentenceEnd: [],
      sentenceEnd2: [],
      avgSentenceLength: null,
      questionRatio: null,
      punctuation: {},
    }
  }
  const s1 = new Map(), s2 = new Map(), e1 = new Map(), e2 = new Map()
  const punct = Object.fromEntries(PUNCT.map(p => [p, 0]))
  let sentences = 0
  let questions = 0
  let totalLen = 0
  for (const reply of replies) {
    for (const ch of reply) {
      if (ch === '?') punct['？']++
      else if (ch === '!') punct['！']++
      else if (ch === '～') punct['~']++
      else if (ch in punct) punct[ch]++
    }
    for (const s of splitSentences(reply)) {
      const core = s.replace(TAIL_PUNCT, '')
      const chars = [...core]
      if (chars.length === 0) continue
      sentences++
      totalLen += chars.length
      if (/[？?]/.test(s.slice(-3))) questions++
      bump(s1, chars[0])
      bump(e1, chars[chars.length - 1])
      if (chars.length >= 2) {
        bump(s2, chars.slice(0, 2).join(''))
        bump(e2, chars.slice(-2).join(''))
      }
    }
  }
  return {
    ...base,
    empty: false,
    sentences,
    sentenceStart: topN(s1),
    sentenceStart2: topN(s2),
    sentenceEnd: topN(e1),
    sentenceEnd2: topN(e2),
    avgSentenceLength: sentences ? Number((totalLen / sentences).toFixed(2)) : null,
    questionRatio: sentences ? Number((questions / sentences).toFixed(4)) : null,
    punctuation: Object.fromEntries(Object.entries(punct).map(([p, c]) => [p, {
      count: c,
      perReply: Number((c / replies.length).toFixed(3)),
    }])),
  }
}

export function writeProfile({ root = ROOT, logDir = path.join(root, 'logs'), outFile = path.join(root, 'state', 'style-profile.json') } = {}) {
  const { replies, files } = collectReplies(logDir)
  const profile = buildProfile(replies, { files })
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(profile, null, 1), 'utf8')
  return { profile, outFile }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { profile, outFile } = writeProfile()
  console.log('风格画像已写出：' + outFile)
  console.log('日志文件 ' + profile.logFiles + ' 个，她的文字回复 ' + profile.sampleCount + ' 条' + (profile.empty ? '（' + profile.reason + '）' : ''))
  if (process.argv.includes('--print')) console.log(JSON.stringify(profile, null, 1))
}
