import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { canRestart } from '../lib/activity.mjs'

// 执行真实 main 的控制流，所有进程、文件、探活与等待均隔离替身。
const source = fs.readFileSync(new URL('./restart-bridge.mjs', import.meta.url), 'utf8')
const main = source.slice(source.indexOf('async function main()'), source.indexOf('\nmain().catch'))
assert(main.startsWith('async function main()'))
const idle = { ok: true, idle: true, draining: false, running: 0, queued: 0, activeTasks: 0, buffered: 0, pid: 123 }
async function run(mode) {
  const files = new Map()
  const kills = []
  let stopped = false, exit = null, spawnCount = 0
  const ctx = vm.createContext({
    ROOT: '/isolated', NODE: 'node', path, Date, canRestart,
    console: { log() {} }, releaseRestartLock: () => {},
    fs: {
      writeFileSync: (key, value) => { files.set(key, value) },
      readFileSync: key => files.get(key),
      unlinkSync: key => files.delete(key),
    },
    sleep: async () => {},
    readPid: () => stopped && mode !== 'no-new' ? 456 : 123,
    alive: pid => pid === 456 || (pid === 123 && (!stopped || mode === 'stuck')),
    health: async () => {
      if (!stopped) {
        if (mode === 'null') return null
        if (mode === 'old-health') return { ok: true, running: 0, queued: 0, pid: 123 }
        if (mode === 'busy') return { ...idle, activeTasks: 1 }
        if (mode === 'wrong-pid') return { ...idle, pid: 999 }
        return idle
      }
      if (mode === 'no-new') return null
      return { ...idle, pid: 456 }
    },
    process: {
      platform: 'linux',
      kill: (pid, signal) => { kills.push({ pid, signal }); stopped = true },
      exit: code => { exit = code; throw new Error('mock process exit') },
    },
    spawn: () => { spawnCount++; throw new Error('禁止另起裸进程') },
  })
  vm.runInContext(main, ctx)
  let error
  try { await vm.runInContext('main()', ctx) } catch (e) { if (exit === null) error = e }
  return { kills, exit, spawnCount, error }
}
for (const mode of ['null', 'old-health', 'busy', 'wrong-pid']) {
  const result = await run(mode)
  assert(result.error, mode)
  assert.equal(result.kills.length, 0, `${mode} 必须取消停止`)
  assert.equal(result.spawnCount, 0)
}
let result = await run('ok')
assert.equal(result.error, undefined)
assert.equal(result.exit, 0)
assert.deepEqual(result.kills, [{ pid: 123, signal: 'SIGTERM' }])
for (const mode of ['stuck', 'no-new']) {
  result = await run(mode)
  assert(result.error, mode)
  assert.equal(result.spawnCount, 0)
  assert.equal(result.kills.length, 1, '不升级强杀')
}
console.log('PASS restart: 健康检查缺失/旧版/忙碌/pid 不符取消，SIGTERM，旧进程不退或守护未拉起时失败')
