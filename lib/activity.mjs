// 计数覆盖整个异步任务（包括排队、预处理和发送），不等同于模型槽位。
export function createActivity() {
  let pending = 0
  function begin() {
    pending++
    let ended = false
    return () => { if (!ended) { ended = true; pending-- } }
  }
  async function run(work) {
    const end = begin()
    try { return await work() } finally { end() }
  }
  return { begin, run, get pending() { return pending } }
}

// 旧版 health 无法证明发送阶段已空闲，拒绝自动重启它。
export function canRestart(health) {
  return health?.ok === true && health.idle === true && health.draining === false &&
    health.running === 0 && health.queued === 0 && health.activeTasks === 0 && health.buffered === 0
}
