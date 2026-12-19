// test/style-profile.test.mjs —— 风格画像（第 2 步）
// 跑法：node --test "test/*.test.mjs"
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

import { collectReplies, buildProfile, writeProfile } from '../lib/style-profile.mjs'

test('风格画像：没有历史日志时不编样本', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-empty-'))
  const { profile, outFile } = writeProfile({ root })
  assert.equal(profile.sampleCount, 0)
  assert.equal(profile.empty, true)
  assert.deepEqual(profile.sentenceStart, [])
  assert.equal(profile.avgSentenceLength, null)
  assert.ok(fs.existsSync(outFile))
  fs.rmSync(root, { recursive: true, force: true })
})

test('风格画像：只统计她发出的文字回复，含归档和语音转写', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'style-'))
  fs.mkdirSync(path.join(root, 'logs', 'archive'), { recursive: true })
  fs.writeFileSync(path.join(root, 'logs', 'chat-2026-12-01.log'), [
    '[10:00:00] ← 111: 他问的话不算？',
    '[10:00:02] → 111: 嗯，写作业呢。你呢？',
    '[10:00:09] → 111: 行吧！',
    '[10:01:00] → 111: [表情] x',
    '[10:02:00] → 111: [语音] 得了吧，睡觉',
    '',
  ].join('\n'))
  fs.writeFileSync(path.join(root, 'logs', 'archive', 'chat-2026-11-30.log.gz'), zlib.gzipSync('[09:00:00] → 111: 你在干嘛\n'))
  const { replies, files } = collectReplies(path.join(root, 'logs'))
  assert.equal(files, 2)
  assert.equal(replies.length, 4)
  assert.ok(!replies.some(t => t.includes('他问的话')))
  const p = buildProfile(replies, { files })
  assert.equal(p.sampleCount, 4)
  assert.equal(p.sentences, 5)
  assert.equal(p.questionRatio, 0.2)
  assert.equal(p.avgSentenceLength, 4)
  assert.equal(p.sentenceStart[0].text, '你')
  assert.equal(p.sentenceStart[0].count, 2)
  assert.ok(p.sentenceStart2.some(x => x.text === '得了'))
  assert.equal(p.sentenceEnd.find(x => x.text === '呢').count, 2)
  assert.equal(p.punctuation['，'].count, 2)
  assert.equal(p.punctuation['？'].count, 1)
  fs.rmSync(root, { recursive: true, force: true })
})

test('风格画像：不被 bridge.mjs 引用，不注入 prompt', () => {
  const bridge = fs.readFileSync(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.equal(bridge.includes('style-profile'), false)
})
