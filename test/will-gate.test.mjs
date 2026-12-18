// test/will-gate.test.mjs —— 主动行为意愿门的单元测试
// 2026-12-19
//
// 跑法：node --test test/
// 零依赖：只用 node: 内置的 node:test + node:assert

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { cheapGate, runWillGate, initWillGate } from '../lib/will-gate.mjs'

/** 一份「状态很好」的信号，做局部覆盖用。 */
const GOOD = {
  vitality: 1,
  resentment: 0,
  coldFactor: 1,
  affection: 80,
  trust: 80,
  isQuietNight: false,
  drifted: false,
  idleMinutes: 600,
  channel: 'private',
  dailyCap: 4,
  sentToday: 0,
}

test('第一层：状态都好的时候放行，并给出倾向分', () => {
  const r = cheapGate(GOOD)
  assert.equal(r.pass, true)
  assert.ok(r.score > 0.5, '状态好时倾向分应该 > 0.5，实际 ' + r.score)
})

test('第一层：精力低（蔫了）不主动', () => {
  const r = cheapGate({ ...GOOD, vitality: 0.4 })
  assert.equal(r.pass, false)
  assert.match(r.reason, /精力/)
})

test('第一层：心里有事（怨气）不主动', () => {
  const r = cheapGate({ ...GOOD, resentment: 4 })
  assert.equal(r.pass, false)
  assert.match(r.reason, /怨气/)
})

test('第一层：冷淡期不主动', () => {
  const r = cheapGate({ ...GOOD, coldFactor: 0.5 })
  assert.equal(r.pass, false)
  assert.match(r.reason, /冷淡/)
})

test('第一层：静默夜不主动', () => {
  const r = cheapGate({ ...GOOD, isQuietNight: true })
  assert.equal(r.pass, false)
  assert.match(r.reason, /静默夜/)
})

test('第一层：淡了的人不再主动', () => {
  const r = cheapGate({ ...GOOD, drifted: true })
  assert.equal(r.pass, false)
  assert.match(r.reason, /淡了/)
})

test('第一层：刚聊过不打扰', () => {
  const r = cheapGate({ ...GOOD, idleMinutes: 10 })
  assert.equal(r.pass, false)
  assert.match(r.reason, /刚聊过/)
})

test('第一层：好感不够（陌生人）不主动', () => {
  const r = cheapGate({ ...GOOD, affection: 10 })
  assert.equal(r.pass, false)
  assert.match(r.reason, /好感/)
})

test('第一层：每日上限', () => {
  const r = cheapGate({ ...GOOD, sentToday: 4, dailyCap: 4 })
  assert.equal(r.pass, false)
  assert.match(r.reason, /今天已主动/)
})

test('第一层：通道没开不主动', () => {
  const r = cheapGate({ ...GOOD, channelOptIn: false })
  assert.equal(r.pass, false)
  assert.match(r.reason, /channel 未开启/)
})

test('第一层：倾向分随好感/信任上升', () => {
  const low = cheapGate({ ...GOOD, affection: 30, trust: 30 })
  const high = cheapGate({ ...GOOD, affection: 95, trust: 95 })
  assert.ok(high.score > low.score, '好感高时倾向分应该更高')
})

test('编排：第一层挡住时，不调用后面的层', async () => {
  let judgeCalled = false
  let decideCalled = false
  const r = await runWillGate({
    signals: { ...GOOD, vitality: 0.3 },
    judge: async () => { judgeCalled = true; return { want: true } },
    decide: async () => { decideCalled = true; return { send: true } },
  })
  assert.equal(r.sent, false)
  assert.equal(r.stage, 'cheap')
  assert.equal(judgeCalled, false, '第一层没过，不该调评审')
  assert.equal(decideCalled, false, '第一层没过，不该调决策')
})

test('编排：第二层说不想说时停住，不进决策', async () => {
  let decideCalled = false
  const r = await runWillGate({
    signals: GOOD,
    judge: async () => ({ want: false, why: '懒得说' }),
    decide: async () => { decideCalled = true; return { send: true } },
  })
  assert.equal(r.sent, false)
  assert.equal(r.stage, 'judge')
  assert.match(r.reason, /懒得说/)
  assert.equal(decideCalled, false)
})

test('编排：第三层决定不说时停住', async () => {
  const r = await runWillGate({
    signals: GOOD,
    judge: async () => ({ want: true }),
    decide: async () => ({ send: false, why: '没由头' }),
  })
  assert.equal(r.sent, false)
  assert.equal(r.stage, 'decide')
  assert.match(r.reason, /没由头/)
})

test('编排：三层都通过才发', async () => {
  const r = await runWillGate({
    signals: GOOD,
    judge: async () => ({ want: true, why: '想说话' }),
    decide: async () => ({ send: true, text: '在干嘛' }),
  })
  assert.equal(r.sent, true)
  assert.equal(r.stage, 'decide')
  assert.equal(r.plan.text, '在干嘛')
})

test('编排：评审出错时按「想说」处理，不阻断主动行为', async () => {
  const r = await runWillGate({
    signals: GOOD,
    judge: async () => { throw new Error('模型挂了') },
    decide: async () => ({ send: true }),
  })
  assert.equal(r.sent, true, '评审出错不该把主动行为全堵死')
})

test('编排：没有决策器就不发（宁可不发也不乱发）', async () => {
  const r = await runWillGate({ signals: GOOD })
  assert.equal(r.sent, false)
  assert.equal(r.stage, 'decide')
})

test('计数：每天累加，跨天归零', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'willgate-'))
  const g = initWillGate({ stateDir: dir })
  assert.equal(g.todayCount(), 0)
  g.bump()
  g.bump()
  assert.equal(g.todayCount(), 2)
  // 手动造一个昨天的记录，今天应该还是 2
  const raw = JSON.parse(fs.readFileSync(g.file, 'utf8'))
  raw.days['2020-01-01'] = { count: 9 }
  fs.writeFileSync(g.file, JSON.stringify(raw), 'utf8')
  const g2 = initWillGate({ stateDir: dir })
  assert.equal(g2.todayCount(), 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('计数：文件损坏时不崩，按空状态继续', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'willgate-'))
  fs.writeFileSync(path.join(dir, 'will-gate.json'), '{ 这不是 JSON', 'utf8')
  const g = initWillGate({ stateDir: dir, log: () => {} })
  assert.equal(g.todayCount(), 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('计数：只保留最近 30 天，文件不会无限长', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'willgate-'))
  const g = initWillGate({ stateDir: dir })
  g.bump()   // 先让文件存在
  for (let i = 0; i < 40; i++) {
    const raw = JSON.parse(fs.readFileSync(g.file, 'utf8'))
    raw.days['2020-01-' + String(i % 28 + 1).padStart(2, '0')] = { count: 1 }
    fs.writeFileSync(g.file, JSON.stringify(raw), 'utf8')
    g.bump()
  }
  const raw = JSON.parse(fs.readFileSync(g.file, 'utf8'))
  assert.ok(Object.keys(raw.days).length <= 30, '天数应该被裁到 30 以内，实际 ' + Object.keys(raw.days).length)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('计数：按 kind 分类，能分别看各来源的次数', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'willgate-'))
  const g = initWillGate({ stateDir: dir })
  g.bump('proactive')
  g.bump('chatter')
  g.bump('chatter')
  g.bump('poke-say')
  assert.equal(g.todayCount(), 4)
  const raw = JSON.parse(fs.readFileSync(g.file, 'utf8'))
  const day = Object.keys(raw.days)[0]
  assert.equal(raw.days[day].byKind.proactive, 1)
  assert.equal(raw.days[day].byKind.chatter, 2)
  assert.equal(raw.days[day].byKind['poke-say'], 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('计数：不传 kind 时归到 unknown，不崩', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'willgate-'))
  const g = initWillGate({ stateDir: dir })
  g.bump()
  assert.equal(g.todayCount(), 1)
  const raw = JSON.parse(fs.readFileSync(g.file, 'utf8'))
  const day = Object.keys(raw.days)[0]
  assert.equal(raw.days[day].byKind.unknown, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})
