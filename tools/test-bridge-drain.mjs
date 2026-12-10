import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import vm from 'node:vm'
import { createActivity } from '../lib/activity.mjs'

// 执行桥中的真实入口、health HTTP 路由与退出函数；不启动整桥或加载真实配置。
const source = fs.readFileSync(new URL('../bridge.mjs', import.meta.url), 'utf8')
function section(start, end) {
  const a = source.indexOf(start)
  const b = source.indexOf(end, a)
  assert(a >= 0 && b > a, `找不到测试片段 ${start}`)
  return source.slice(a, b)
}
function wrapper(name) {
  const match = source.match(new RegExp(`function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?\\n\\}`))
  assert(match, `找不到入口 ${name}`)
  return match[0]
}
const deferred = () => {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}
const preprocess = deferred(), send = deferred(), voice = deferred()
let exited = null
let voiceStarted = false
const context = vm.createContext({
  http, createActivity, setTimeout, Date, Promise,
  process: { uptime: () => 1, pid: 123, exit: code => { exited = code } },
  cfg: { dsh: {}, policy: {} }, sessions: {}, log: () => {},
  handleMessageCore: async () => {
    await preprocess.promise
    await send.promise
    vm.runInContext('enqueueVoice(voiceTask)', context)
  },
  voiceTask: async () => { voiceStarted = true; await voice.promise },
  maybeChatterCore: () => { throw new Error('排空期间不应启动后台任务') },
})
vm.runInContext([
  section('const activity = createActivity()', 'async function acquireSlot()'),
  'const chatBuffer = new Map()',
  wrapper('handleMessage'), wrapper('maybeChatter'),
  'let voiceChain = Promise.resolve()', wrapper('enqueueVoice'),
  section('const server = http.createServer', '// ---------------------------------------------------------------- 单实例锁'),
  section('async function gracefulExit(signal)', "process.on('SIGINT'"),
].join('\n'), context)
const server = vm.runInContext('server', context)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
async function health() { return (await fetch(base + '/health')).json() }
try {
  assert.equal((await health()).idle, true)
  vm.runInContext("chatBuffer.set('test', {items:[{}]})", context)
  assert.equal((await health()).idle, false, '聚合缓冲区也算忙碌')
  vm.runInContext('chatBuffer.clear()', context)
  const work = vm.runInContext('handleMessage({})', context)
  let h = await health()
  assert.equal(h.running, 0)
  assert.equal(h.idle, false, '尚未进模型槽位的预处理不能被当成空闲')
  preprocess.resolve()
  const drain = vm.runInContext("gracefulExit('SIGTERM')", context)
  assert.equal(exited, null)
  h = await health()
  assert.equal(h.draining, true)
  assert.equal(h.idle, false)
  assert.equal((await fetch(base, { method: 'POST', body: '{}' })).status, 503)
  await vm.runInContext('maybeChatter()', context)
  assert.equal(exited, null, '发送尚未完成，不能退出')
  send.resolve()
  await work
  assert.equal(voiceStarted, true)
  assert.equal((await health()).idle, false, '回复结束后仍须等语音队列')
  assert.equal(exited, null)
  voice.resolve()
  await drain
  assert.equal(exited, 0)
  assert.equal((await health()).activeTasks, 0)
  console.log('PASS bridge drain: 真实 HTTP health、缓冲区、预处理、发送、语音、503、后台停止、SIGTERM 排空')
} finally {
  preprocess.resolve(); send.resolve(); voice.resolve()
  await new Promise(resolve => server.close(resolve))
}
