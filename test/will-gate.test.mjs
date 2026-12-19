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

// ── 2026-12-19 第 0 步：bridge.mjs 三处接入点的记账口径 ──
// bridge.mjs 不能在测试里直接启动（会连 QQ、起服务），所以把它里面
// fireProactiveCore / maybeProactivePokeCore / maybeChatterCore 三段原样抠出来，
// 配上假的 sendTo / onebot / 模型，真的跑一遍，看 state/will-gate.json 怎么记。

import { createPendingAskState, rememberPendingAsk, takePendingAsk, markPendingAskDone, pendingAskPrompt, promisedAskSnippets } from '../lib/proactive-schedule.mjs'
let pendingAskState = createPendingAskState()

const BRIDGE_SRC = fs.readFileSync(new URL('../bridge.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function sliceFn(name) {
  const start = BRIDGE_SRC.indexOf('async function ' + name + '(')
  assert.ok(start >= 0, '找不到 ' + name)
  const end = BRIDGE_SRC.indexOf('\n}\n', start)
  assert.ok(end > start, '找不到 ' + name + ' 的结尾')
  return BRIDGE_SRC.slice(start, end + 2)
}

/** 用抠出来的源码 + 假依赖，组一个可调用的函数。 */
function buildFromBridge(name, deps) {
  const keys = Object.keys(deps)
  const factory = new Function(...keys, sliceFn(name) + '\nreturn ' + name)
  return factory(...keys.map(k => deps[k]))
}

function fakeDeps(gate, { failSend = false, replyText = '早呀' } = {}) {
  const sent = []
  const logs = []
  const deps = {
    cfg: {
      policy: { allowUsers: ['10001'] },
      willGate: { enable: true },
      voice: { enable: false },
      draw: { enable: false },
      onebot: { selfIds: [] },
      pokeProactive: { enable: true, activeFrom: 0, activeTo: 24, idleMinutes: 0, sayChance: 1 },
      chatter: { quietMinutes: 0, topics: ['随便说'], users: ['10001'], activeFrom: 0, activeTo: 24 },
    },
    log: (...a) => logs.push(a.join(' ')),
    willGate: gate,
    willGateSignals: () => ({}),
    runWillGate: async () => ({ sent: true, stage: 'cheap', reason: 'ok' }),
    willJudge: async () => ({ want: true }),
    autoRunSlot: () => true,
    acquireSlot: async () => {},
    releaseSlot: () => {},
    runReply: async () => ({ text: replyText, sessionId: 's' }),
    sessions: {},
    saveSessions: () => {},
    extractNotes: (t) => ({ text: t, posts: [], voices: [], drawings: [], sings: [] }),
    publishQzone: async () => {},
    speakTo: async () => {},
    drawFish: async () => {},
    // 2026-12-19 收尾：闲聊 / 主动消息接入了「待问」，抠出来的函数会调用这些依赖。
    // 这里给真实的待问函数和一个空的待问状态，原来的断言不变。
    notePromisedAsks: (t, u) => { for (const piece of promisedAskSnippets(t)) pendingAskState = rememberPendingAsk(pendingAskState, { target: u, text: piece }) },
    takePendingAsk,
    pendingAskPrompt,
    markPendingAskDone,
    savePendingAsks: () => {},
    get pendingAskState() { return pendingAskState },
    set pendingAskState(v) { pendingAskState = v },
    sendMedia: async () => 0,
    sendTo: async (_t, text) => {
      if (failSend) throw new Error('发送失败（假）')
      sent.push(text)
    },
    nowLine: () => '现在',
    isQuietNight: () => false,
    vitalityFactor: () => 1,
    UNREACHABLE: new Set(),
    reachableUsers: () => ['10001'],
    isDrifted: () => false,
    activityAt: new Map(),
    readJsonNoBom: () => ({}),
    writeJsonAtomic: () => {},
    affectionValue: () => 80,
    onebot: async () => ({}),
    STATE_DIR: '/nonexistent',
    path: { join: (...a) => a.join('/') },
    fs: { existsSync: () => false },
  }
  return { deps, sent, logs }
}

function readGate(gate) {
  return JSON.parse(fs.readFileSync(gate.file, 'utf8'))
}

function tmpGate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'willgate-bridge-'))
  return { dir, gate: initWillGate({ stateDir: dir }) }
}

const noWait = async (fn) => {
  const real = globalThis.setTimeout
  globalThis.setTimeout = (cb) => real(cb, 0)
  try { return await fn() } finally { globalThis.setTimeout = real }
}

test('接入点：主动消息正常发出正文后，今日计数 +1，记在 proactive', async () => {
  const { dir, gate } = tmpGate()
  const { deps, sent } = fakeDeps(gate, { replyText: '早呀' })
  const fn = buildFromBridge('fireProactiveCore', deps)
  await fn({ userId: '10001', time: '08:00', prompt: '说早安' })
  assert.deepEqual(sent, ['早呀'])
  assert.equal(gate.todayCount(), 1)
  const raw = readGate(gate)
  assert.deepEqual(Object.keys(raw.days), [gate.dayKey()], '日期键必须是今天，不能是来源名')
  assert.deepEqual(raw.days[gate.dayKey()].byKind, { proactive: 1 })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('接入点：主动消息走兜底句时也只记一次 proactive', async () => {
  const { dir, gate } = tmpGate()
  const { deps, sent } = fakeDeps(gate, { replyText: '' })
  const fn = buildFromBridge('fireProactiveCore', deps)
  await fn({ userId: '10001', time: '08:00', prompt: '说早安' })
  assert.equal(sent.length, 1)
  assert.equal(gate.todayCount(), 1)
  assert.deepEqual(readGate(gate).days[gate.dayKey()].byKind, { proactive: 1 })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('接入点：主动消息发送失败不计数', async () => {
  const { dir, gate } = tmpGate()
  const { deps } = fakeDeps(gate, { failSend: true })
  const fn = buildFromBridge('fireProactiveCore', deps)
  await fn({ userId: '10001', time: '08:00', prompt: '说早安' })
  assert.equal(gate.todayCount(), 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('接入点：poke 补话成功发出后，今日计数 +1，记在 poke-say', async () => {
  const { dir, gate } = tmpGate()
  const { deps, sent } = fakeDeps(gate)
  const fn = buildFromBridge('maybeProactivePokeCore', deps)
  await noWait(() => fn())
  assert.equal(sent.length, 1, '应该补了一句话')
  assert.equal(gate.todayCount(), 1)
  const raw = readGate(gate)
  assert.deepEqual(Object.keys(raw.days), [gate.dayKey()])
  assert.deepEqual(raw.days[gate.dayKey()].byKind, { 'poke-say': 1 })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('接入点：poke 补话发送失败，不计数', async () => {
  const { dir, gate } = tmpGate()
  const { deps, sent } = fakeDeps(gate, { failSend: true })
  const fn = buildFromBridge('maybeProactivePokeCore', deps)
  await noWait(() => fn())
  assert.equal(sent.length, 0)
  assert.equal(gate.todayCount(), 0, '补话没发出去，不该计数')
  assert.equal(fs.existsSync(gate.file), false, '不该写出任何计数')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('接入点：闲聊发出后，今日计数 +1，记在 chatter', async () => {
  const { dir, gate } = tmpGate()
  const { deps, sent } = fakeDeps(gate, { replyText: '今天风挺大' })
  const fn = buildFromBridge('maybeChatterCore', deps)
  await fn()
  assert.deepEqual(sent, ['今天风挺大'])
  assert.equal(gate.todayCount(), 1)
  assert.deepEqual(readGate(gate).days[gate.dayKey()].byKind, { chatter: 1 })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('接入点：三类各发一次，今日计数 3，byKind 各 1', async () => {
  const { dir, gate } = tmpGate()
  await buildFromBridge('fireProactiveCore', fakeDeps(gate).deps)({ userId: '10001', time: '08:00', prompt: 'x' })
  await noWait(() => buildFromBridge('maybeProactivePokeCore', fakeDeps(gate).deps)())
  await buildFromBridge('maybeChatterCore', fakeDeps(gate).deps)()
  assert.equal(gate.todayCount(), 3)
  assert.deepEqual(readGate(gate).days[gate.dayKey()].byKind, { proactive: 1, 'poke-say': 1, chatter: 1 })
  fs.rmSync(dir, { recursive: true, force: true })
})
