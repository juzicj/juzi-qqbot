// 大肥鱼云服务器守护（v4，2026-12-07）
// 会话约束（这台机器最关键的坑）：
//   QQ/NapCat 必须跑在 session 2（RDP 交互会话）。
//   从 SSH / session 0 直接 spawn，进程会落在 session 0，拿不到 GUI 和登录态 ——
//   表现就是「进程起来了但 OneBot 不监听」，也就是 12-06 那次重启失败的原因。
//   所以：拉 NapCat 一律通过触发计划任务 Qqbot-StartNapCat-Once
//   （Interactive logon，实测落在 session 2）。
//
// 四个自愈场景：
//   1) 桥没起来            -> 拉起桥（bridge.mjs，session 0 也能跑，它只要 HTTP）
//   2) QQ 进程没了          -> 触发计划任务拉 NapCat
//   3) QQ 在但 NapCat 没注入 -> 同样触发计划任务（此时 NapCatWinBootMain 已不在，
//                              属于「上次拉起失败」的半死状态）
//   4) 二维码还在刷新       -> 正在等人扫码，绝不杀进程，等着
//
// 绝不做：taskkill 掉正在等扫码的 QQ。

import fs from 'node:fs'
import net from 'node:net'
import http from 'node:http'
import path from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOG = path.join(ROOT, 'logs', 'keepalive-cloud.log')
const PID_FILE = path.join(ROOT, 'state', 'keepalive-cloud.pid')
const BRIDGE_PORT = 15500
const ONEBOT_PORT = 3000
const NODE = 'C:\\Program Files\\nodejs\\node.exe'
const SCHTASKS = 'C:\\Windows\\System32\\schtasks.exe'
const NAPCAT_TASK = 'Qqbot-StartNapCat-Once'
const PROBE_TIMEOUT_MS = 12000
const POLL_MS = 60000
const RELAUNCH_COOLDOWN_MS = 15 * 60 * 1000

function log(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true })
    fs.appendFileSync(LOG, line + '\n')
  } catch {}
  console.log(line)
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

function portOpen(port, timeoutMs = 2000) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port })
    const done = v => { try { s.destroy() } catch {}; resolve(v) }
    s.setTimeout(timeoutMs)
    s.on('connect', () => done(true))
    s.on('error', () => done(false))
    s.on('timeout', () => done(false))
  })
}

function onebotOk() {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: ONEBOT_PORT, path: '/get_login_info', timeout: PROBE_TIMEOUT_MS }, res => {
      let d = ''
      res.on('data', c => { d += c })
      res.on('end', () => {
        try { resolve(Boolean(JSON.parse(d)?.data?.nickname)) } catch { resolve(false) }
      })
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

// 二维码还在刷新 = 正在等人扫码，绝对不能动
function qrAgeMs() {
  // Shell 版 NapCat（52230）把二维码写在
  //   napcat\versions\<QQ版本>\resources\app\napcat\cache\qrcode.png
  // 完整版写在 napcat\cache\qrcode.png —— 两处都查，取最新的。
  const candidates = [
    path.join(ROOT, 'napcat', 'cache', 'qrcode.png'),
    path.join(ROOT, 'napcat', 'versions', '9.9.33-52230', 'resources', 'app', 'napcat', 'cache', 'qrcode.png'),
  ]
  let best = Infinity
  for (const p of candidates) {
    try {
      const st = fs.statSync(p)
      const age = Date.now() - st.mtimeMs
      if (age < best) best = age
    } catch {}
  }
  return best
}

// 进程还在不在。null = 查不到（不知道），true/false = 确实在/不在
function procAlive(imageName) {
  return new Promise(resolve => {
    execFile('C:\\Windows\\System32\\tasklist.exe',
      ['/FI', 'IMAGENAME eq ' + imageName, '/NH'],
      { timeout: 15000 },
      (err, stdout) => {
        if (err) { resolve(null); return }
        resolve(new RegExp(imageName.replace('.', '\\.'), 'i').test(String(stdout)))
      })
  })
}

function spawnBridge(tag) {
  const out = fs.openSync(path.join(ROOT, 'logs', 'bridge-cloud.out.log'), 'a')
  try {
    const child = spawn(NODE, [path.join(ROOT, 'bridge.mjs')], {
      cwd: ROOT, detached: true, stdio: ['ignore', out, out], windowsHide: true,
    })
    child.on('error', e => log(tag + ' 失败：' + e.message))
    child.unref()
    log(tag + ' 已拉起 pid=' + child.pid)
  } catch (e) {
    log(tag + ' 失败：' + e.message)
  }
}

// 通过计划任务拉 NapCat —— 唯一能在 session 2 起进程的方式
function triggerNapcatTask(tag) {
  execFile(SCHTASKS, ['/Run', '/TN', NAPCAT_TASK], { timeout: 30000 }, (err, stdout, stderr) => {
    if (err) {
      log(tag + ' 触发任务失败：' + String(stderr || err.message).trim())
    } else {
      log(tag + ' 已触发计划任务 ' + NAPCAT_TASK)
    }
  })
}

// 等 OneBot 恢复，但**不阻塞桥的检查**。
// 2026-12-07 实测：旧版用 waitOnebot(360000) 一口气等 6 分钟，
// 期间桥掉了也不会被发现，桥恢复被拖到 6 分钟后。
// 现在改成每隔几秒同时看一眼桥，桥没了立刻拉。
async function waitOnebot(maxMs, onTick) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (await onebotOk()) return true
    if (onTick) { try { await onTick() } catch {} }
    await sleep(3000)
  }
  return false
}


// 把二维码复制到两个固定位置，方便人找到：
//   C:\qqbot\qr.png              —— 桥的 watchdog 会找这个路径并发给机主
//   C:\qqbot\logs\qr-latest.png —— 守护日志旁边的固定位置
function copyQrForHumans() {
  const srcs = [
    path.join(ROOT, 'napcat', 'versions', '9.9.33-52230', 'resources', 'app', 'napcat', 'cache', 'qrcode.png'),
    path.join(ROOT, 'napcat', 'cache', 'qrcode.png'),
  ]
  for (const src of srcs) {
    try {
      const buf = fs.readFileSync(src)
      fs.writeFileSync(path.join(ROOT, 'qr.png'), buf)
      fs.writeFileSync(path.join(ROOT, 'logs', 'qr-latest.png'), buf)
      return
    } catch {}
  }
}
let bridgeFails = 0   // 桥连续探测失败次数（模块级，ensureBridge 和 main 共用）

// 桥的健康检查与拉起。抽成函数，好让 waitOnebot 的等待期间也能调用。
async function ensureBridge() {
  if (await portOpen(BRIDGE_PORT)) {
    if (bridgeFails > 0) log('桥恢复')
    bridgeFails = 0
    return
  }
  bridgeFails++
  log('桥没在监听 ' + BRIDGE_PORT + '（连续 ' + bridgeFails + ' 次）')
  if (bridgeFails >= 2) { spawnBridge('拉起桥'); bridgeFails = 0 }
}

function acquireLock() {
  try {
    const fd = fs.openSync(PID_FILE, 'wx')
    fs.writeSync(fd, String(process.pid))
    fs.closeSync(fd)
    return true
  } catch {
    try {
      const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim())
      if (pid > 0) {
        try { process.kill(pid, 0); log('另一个守护已在跑 pid=' + pid); return false } catch {}
      }
      fs.unlinkSync(PID_FILE)
      const fd2 = fs.openSync(PID_FILE, 'wx')
      fs.writeSync(fd2, String(process.pid))
      fs.closeSync(fd2)
      return true
    } catch { return false }
  }
}

async function main() {
  if (!acquireLock()) return
  log('守护启动 pid=' + process.pid)
  let obFails = 0
  let lastRelaunch = 0
  while (true) {
    try {
      await ensureBridge()

      if (await onebotOk()) {
        if (obFails > 0) log('OneBot 恢复')
        obFails = 0
      } else {
        obFails++
        const age = qrAgeMs()
        const qqAlive = await procAlive('QQ.exe')
        const bootAlive = await procAlive('NapCatWinBootMain.exe')

        if (age < 120000 && bootAlive) {
          // 正在等人扫码 —— 绝对不能杀
          copyQrForHumans()
          log('OneBot 不通，但二维码 ' + Math.round(age / 1000) + ' 秒前刚刷新 -> 正在等人扫码，不动进程')
        } else if (qqAlive === null) {
          log('OneBot 不通（' + obFails + '），查不到进程状态，先等下一轮')
        } else if (!qqAlive) {
          log('OneBot 不通且 QQ 进程确实没了（' + obFails + '）-> 触发计划任务拉 NapCat')
          triggerNapcatTask('拉起 NapCat')
          lastRelaunch = Date.now()
          const ok = await waitOnebot(360000, ensureBridge)
          log(ok ? '拉起后 OneBot 通了' : '拉起后 6 分钟 OneBot 仍未通')
          obFails = 0
        } else if (!bootAlive) {
          // 半死状态：QQ 在，但 NapCat 启动器不在 -> 上次注入没成功，需要重来
          const since = Date.now() - lastRelaunch
          if (since < RELAUNCH_COOLDOWN_MS) {
            log('OneBot 不通，QQ 在但 NapCat 启动器没了（' + Math.round(since / 1000) + ' 秒前刚拉过，等冷却）')
          } else {
            log('OneBot 不通，QQ 在但 NapCat 启动器没了 -> 重新触发拉起（上次注入没成功）')
            triggerNapcatTask('重新拉起 NapCat')
            lastRelaunch = Date.now()
            const ok = await waitOnebot(360000, ensureBridge)
            log(ok ? '重拉后 OneBot 通了' : '重拉后 6 分钟 OneBot 仍未通')
            obFails = 0
          }
        } else {
          log('OneBot 不通，QQ 和 NapCat 都在（' + obFails + '），不杀，等下一轮')
        }
      }
    } catch (e) {
      log('轮询异常：' + String(e?.message ?? e))
    }
    await sleep(POLL_MS)
  }
}

main()
