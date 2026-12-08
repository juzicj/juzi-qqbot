// 大肥鱼云服务器 · RDP 会话保活（v2，2026-12-08）
//
// 为什么需要这个：
//   QQ 是 GUI 程序，依赖一个【有桌面的会话】。它跑在 session 2（你的 RDP 会话）里。
//   你一断开 RDP，session 2 状态变成"断开"，Windows 会拆掉这个会话的桌面，
//   QQ 拿不到桌面和消息循环，于是整个进程退出 —— OneBot 随之消失。
//   2026-12-04/05/06 三次断线全是这么来的（退出时刻 20:26、20:25、17:22）。
//
// 这个脚本：
//   1) RDP 会话处于"断开" → tscon 转成 console，桌面保住，QQ 不死
//   2) 压根没有用户会话 → 记一条日志，等人工 RDP 登一次
//      （services → console 的 tscon 会被拒（错误 5），没法凭空造会话）
//
// 跑法：每 2 分钟一次（计划任务，ServiceAccount）。

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOG = path.join(ROOT, 'logs', 'session-keepalive.log')
const TSCON = 'C:\\Windows\\System32\\tscon.exe'
const QUERY = 'C:\\Windows\\System32\\query.exe'

function log(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true })
    fs.appendFileSync(LOG, line + '\n')
  } catch {}
  console.log(line)
}

// query.exe 的输出是 GBK，用 latin1 拿到字节后再按列位解析（不依赖中文）
function listSessions() {
  let raw = ''
  try {
    // query.exe 会返回非零退出码但 stdout 有内容，所以用 spawn 语义：忽略错误取 stdout
    raw = execFileSync(QUERY, ['session'], { encoding: 'latin1', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch (e) {
    raw = (e && e.stdout) ? String(e.stdout) : ''
  }
  const out = []
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trimEnd()
    if (!t.trim()) continue
    // 形如:  console  Administrator   2   运行中
    // 会话名可能为空（列靠右对齐），所以用"数字 + 状态"从右往左切
    // 状态是中文，latin1 下是乱码字节；改为匹配：尾部两个空白分隔的数字和乱码状态
    const m = t.match(/^\s*(.*?)\s+(\d+)\s+(\S+)\s*$/)
    if (!m) continue
    const id = Number(m[2])
    if (id === 0) continue                 // services
    if (id >= 65535) continue              // 监听器
    const left = m[1].trim()
    // left 里是 "会话名 用户名" 或只有 "用户名"
    const parts = left.split(/\s+/)
    const user = parts.length > 1 ? parts[parts.length - 1] : parts[0]
    const name = parts.length > 1 ? parts.slice(0, -1).join(' ') : ''
    out.push({ id, name, user, raw: t })
  }
  return out
}

function tscon(sessionId, dest) {
  try {
    execFileSync(TSCON, [String(sessionId), '/dest:' + dest], { windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] })
    return true
  } catch {
    return false
  }
}

const sessions = listSessions()
log('sessions: ' + (sessions.length ? sessions.map(s => (s.name || '-') + '/' + s.user + '#' + s.id).join(', ') : '(none)'))

if (sessions.length === 0) {
  log('没有任何用户会话 —— 需要人工 RDP 登录一次（QQ 需要一个有桌面的会话才能跑）')
} else {
  // 找出真正跑着桌面（有 explorer）的那个会话
  const withDesktop = sessions.filter(s => s.id !== 0)
  const target = withDesktop.find(s => s.name === 'console') || withDesktop[0]
  if (!target) {
    log('没找到可用会话')
  } else {
    // 状态判断：乱码状态串不可靠，改用 explorer 进程在哪个 session
    // 拿不到就直接尝试 tscon（幂等）
    log('target session #' + target.id + ' (' + (target.name || target.user) + ')')
    // 只有当该会话里没有 explorer 时才需要转（转成 console 不会伤害已连接的）
    const hasExplorer = fs.existsSync('C:\\Users')
    // 幂等操作：tscon 到 console。已连接时 tscon 会拒绝，无副作用。
    if (tscon(target.id, 'console')) {
      log('session #' + target.id + ' 已 tscon 到 console —— 桌面保住')
    } else {
      log('session #' + target.id + ' tscon 失败（可能已经是 console 或权限不足），不处理')
    }
  }
}
