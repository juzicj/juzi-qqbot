import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStateJson } from '../lib/state-json.mjs'
import { createActivity, canRestart } from '../lib/activity.mjs'
import { initHeart, getHeart, saveHeart } from '../lib/heart.mjs'
import { initEmotion, markMood, saveEmotion, emotionSnapshot } from '../lib/emotion.mjs'
import { initPersonality, recordMessage, getPerson } from '../lib/personality.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qqbot-stability-'))
const file = path.join(root, 'test.json')
const bak = path.join(root, 'test.bak.json')
const open = () => createStateJson(file, { fallback: () => ({ n: 0 }) })
try {
  let disk = open()
  assert.deepEqual(disk.load(), { n: 0 })
  assert.equal(disk.save({ n: 1 }), true)
  assert.equal(disk.save({ n: 2 }), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(bak)), { n: 1 })
  fs.writeFileSync(file, '{broken')
  disk = open()
  assert.deepEqual(disk.load(), { n: 1 })
  assert(fs.readdirSync(root).some(name => name.includes('.corrupt-')))
  assert.equal(disk.save({ n: 3 }), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(bak)), { n: 1 }, '坏主文件不能污染备份')
  fs.writeFileSync(file, '\uFEFF{"n":4}')
  assert.deepEqual(open().load(), { n: 4 })
  fs.writeFileSync(file, '[]')
  fs.writeFileSync(bak, 'null')
  disk = open()
  assert.deepEqual(disk.load(), { n: 0 })
  assert.equal(disk.save({ n: 5 }), false)
  assert.equal(fs.readFileSync(file, 'utf8'), '[]', '无备份时禁止默认值覆盖损坏数据')

  const heartDir = path.join(root, 'heart')
  fs.mkdirSync(heartDir)
  fs.writeFileSync(path.join(heartDir, 'heart.json'), '{bad')
  fs.writeFileSync(path.join(heartDir, 'heart.bak.json'), '{"trust":{"test":7}}')
  initHeart({ stateDir: heartDir })
  assert.equal(getHeart().trust.test, 7)
  assert.equal(saveHeart(), true)

  const emotionDir = path.join(root, 'emotion')
  fs.mkdirSync(emotionDir)
  fs.writeFileSync(path.join(emotionDir, 'emotion.json'), '{"intensity":0.4,"type":"委屈"}')
  initEmotion({ stateDir: emotionDir, cfg: { policy: { inner: { emotion: { enable: true } } } }, log: () => {} })
  assert.equal(emotionSnapshot().type, '委屈', '兼容旧格式')
  // 确定性注入 rename 故障，验证 dirty 未丢，下一次 save 可重试。
  const rename = fs.renameSync
  try {
    fs.renameSync = () => { throw new Error('injected disk failure') }
    markMood('得意', 'test')
    saveEmotion()
  } finally { fs.renameSync = rename }
  saveEmotion()
  assert.equal(JSON.parse(fs.readFileSync(path.join(emotionDir, 'emotion.json'))).people.default.mood, '得意')
  assert(!fs.readdirSync(emotionDir).some(name => name.endsWith('.tmp')))

  const personalityDir = path.join(root, 'personality')
  initPersonality({ stateDir: personalityDir })
  recordMessage('test', '你好')
  initPersonality({ stateDir: personalityDir })
  assert.equal(getPerson('test').stats.msgs, 1)

  const activity = createActivity()
  let release
  const work = activity.run(() => new Promise(resolve => { release = resolve }))
  assert.equal(activity.pending, 1)
  release()
  await work
  assert.equal(activity.pending, 0)
  await assert.rejects(activity.run(() => { throw new Error('test') }))
  assert.equal(activity.pending, 0)
  const end = activity.begin()
  end(); end()
  assert.equal(activity.pending, 0)
  assert.equal(canRestart(null), false)
  assert.equal(canRestart({ ok: true, running: 0, queued: 0 }), false)
  const idle = { ok: true, idle: true, draining: false, running: 0, queued: 0, activeTasks: 0, buffered: 0 }
  assert.equal(canRestart(idle), true)
  for (const field of ['running', 'queued', 'activeTasks', 'buffered']) {
    assert.equal(canRestart({ ...idle, [field]: 1 }), false)
  }
  assert.equal(canRestart({ ...idle, draining: true }), false)
  console.log('PASS stability: 状态恢复、留证、禁止覆盖、写失败重试、任务计数、重启判定')
} finally { fs.rmSync(root, { recursive: true, force: true }) }
