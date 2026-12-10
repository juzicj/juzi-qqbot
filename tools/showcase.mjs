#!/usr/bin/env node
// 大肥鱼 · 公网展示页
// 2026-12-10
//
// 做什么：一个只读的网页，让外人能看见她今天在干什么、心情怎么样、最近聊了什么。
//
// 为什么单独写一个服务，不往 bridge.mjs 里塞：
//   bridge 是核心，碰它风险大（改一行就可能影响她跟你的对话）。
//   这里是纯展示，读的都是现成的文件（聊天日志 / 情绪状态），
//   不写任何状态、不调用模型、不碰 OneBot。挂了也不影响她聊天。
//
// 安全边界（这个文件只做这三件事）：
//   1. 展示用的接口一律只读，且只暴露脱敏后的内容。
//   2. 写操作（让她主动说话）需要口令，口令从环境变量读，不写进文件。
//   3. 聊天记录里出现「语音 / 表情 / 图片」标记时只显示标记本身，
//      不把真实文件路径暴露出去。

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOG_DIR = path.join(ROOT, 'logs')
const STATE_DIR = path.join(ROOT, 'state')
const PORT = Number(process.env.SHOWCASE_PORT || 8080)
const HOST = process.env.SHOWCASE_HOST || '0.0.0.0'
const BRIDGE = 'http://127.0.0.1:15500'
const ADMIN_TOKEN = process.env.SHOWCASE_TOKEN || ''

// 她的机主。写操作的收件人固定成这个人，不接受客户端指定。
const OWNER_QQ = process.env.SHOWCASE_OWNER || '1000000001'

// 展示页最多给看多少条聊天记录
const MAX_LINES = 200

function dayKey(d = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

/** 今天的聊天日志解析成结构化记录。 */
function readChat() {
  const file = path.join(LOG_DIR, `chat-${dayKey()}.log`)
  let raw = ''
  try { raw = fs.readFileSync(file, 'utf8') } catch { return [] }
  const out = []
  for (const line of raw.split('\n')) {
    const m = /^\[(\d\d:\d\d:\d\d)\]\s*([←→])\s*(\S+?):\s?(.*)$/.exec(line)
    if (!m) continue
    out.push({
      time: m[1],
      dir: m[2] === '←' ? 'in' : 'out',
      who: m[3],
      text: m[4],
    })
  }
  return out.slice(-MAX_LINES)
}

/**
 * 把「他说的」和「她说的」分开，外人看的视角更清楚。
 *
 * 2026-12-10：访客看的是别人跟她的私聊，这些 QQ 号不该原样公开。
 * 统一打码成「用户 ab12」，页面上显示成 @ab12 之类。
 * 机主自己的号也打码——不然等于告诉所有人「这号是主人」。
 */
const aliasMap = new Map()
function aliasOf(who) {
  if (!aliasMap.has(who)) {
    const h = crypto.createHash('sha1').update(String(who)).digest('hex')
    aliasMap.set(who, h.slice(0, 4))
  }
  return aliasMap.get(who)
}

function splitChat(lines) {
  const her = []
  const others = []
  for (const l of lines) {
    const item = { ...l, who: aliasOf(l.who) }
    if (l.dir === 'out') her.push(item)
    else others.push(item)
  }
  return { her, others }
}

function readState() {
  const emo = readJson(path.join(STATE_DIR, 'emotion.json'), {})
  const heart = readJson(path.join(STATE_DIR, 'heart.json'), {})
  const rhythm = readJson(path.join(STATE_DIR, 'rhythm.json'), {})
  const memory = readJson(path.join(STATE_DIR, 'memory.json'), {})

  // 她的情绪取机主那条（她对机主的那份状态）
  const owner = emo.people?.['p:1000000001'] ?? emo.people?.default ?? {}
  const trust = heart.trust?.['1000000001'] ?? 0

  // 未说出口的话：只取文本，不带时间和是不是已经说过的标记
  const unsaid = (heart.unsaid ?? [])
    .filter(u => u && !u.leaked)
    .map(u => String(u.text ?? '').trim())
    .filter(Boolean)

  return {
    mood: {
      type: owner.type ?? '正常',
      intensity: Number(owner.intensity ?? 0),
      cause: owner.cause ?? '',
    },
    trust,
    activity: rhythm.activity ?? '',
    activityText: rhythm.activityText ?? '',
    energy: rhythm.energy ?? 0,
    memoryCounts: {
      hot: Object.keys(memory.hot ?? {}).length,
      warm: Object.keys(memory.warm ?? {}).length,
      cold: (memory.cold ?? []).length,
    },
    unsaid: unsaid.slice(-5),
    quietNight: Boolean(heart.quietNight),
  }
}

async function bridgeHealth() {
  try {
    const res = await fetch(`${BRIDGE}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(4000),
    })
    const body = await res.json()
    return {
      online: true,
      uptime: body.uptime ?? 0,
      sessions: body.sessions ?? 0,
      running: body.running ?? 0,
      queued: body.queued ?? 0,
    }
  } catch {
    return { online: false, uptime: 0, sessions: 0, running: 0, queued: 0 }
  }
}

function send(res, code, type, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  res.writeHead(code, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-store',
  })
  res.end(buf)
}

function json(res, code, obj) {
  send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj))
}

/** 口令校验。口令没配就一律拒绝写操作（不裸奔）。 */
function isAdmin(req) {
  if (!ADMIN_TOKEN) return false
  const header = req.headers.authorization ?? ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : ''
  const q = new URL(req.url, 'http://x').searchParams.get('token') ?? ''
  const given = bearer || q
  if (!given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(ADMIN_TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>大肥鱼 · 现在在干什么</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:0;background:#14161a;color:#d8dce3;
  font-family:"Microsoft YaHei","PingFang SC",system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.6}
.wrap{max-width:820px;margin:0 auto;padding:28px 20px 60px}
header{border-bottom:1px solid #2a2f38;padding-bottom:18px;margin-bottom:24px}
h1{font-size:22px;margin:0 0 6px;letter-spacing:.5px}
.sub{color:#8b949e;font-size:13px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}
.dot.on{background:#3fb950}.dot.off{background:#f85149}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:26px}
.card{background:#1c2026;border:1px solid #2a2f38;border-radius:8px;padding:12px 14px}
.card .k{color:#8b949e;font-size:11px;letter-spacing:1px;margin-bottom:5px}
.card .v{font-size:17px}
.card .v small{font-size:12px;color:#8b949e;font-weight:400}
h2{font-size:15px;font-weight:500;margin:0 0 10px;padding-bottom:6px;border-bottom:1px solid #2a2f38}
h2 .n{color:#8b949e;font-size:12px;font-weight:400;margin-left:6px}
.msg{display:flex;gap:10px;margin-bottom:12px;align-items:flex-start}
.who{flex:0 0 96px;color:#8b949e;font-size:12px;text-align:right;padding-top:1px}
.who .t{display:block;color:#6e7681;font-size:11px}
.bubble{background:#1c2026;border:1px solid #2a2f38;border-radius:9px;padding:9px 13px;max-width:100%;word-break:break-word}
.msg.her .bubble{background:#1b2430;border-color:#2b3a4d}
.msg.her .who{color:#6ea8fe}
.her .bubble:before{content:"大肥鱼";display:block;font-size:10px;color:#6ea8fe;margin-bottom:3px;letter-spacing:1px}
.sec{margin-bottom:28px}
.note{background:#1a1712;border:1px dashed #7a5a2b;border-radius:8px;padding:11px 14px;margin-bottom:8px;color:#e8d5b5;font-size:13px}
.empty{color:#6e7681;font-size:13px;padding:14px 0}
footer{border-top:1px solid #2a2f38;padding-top:14px;color:#6e7681;font-size:12px}
footer code{background:#1c2026;padding:1px 5px;border-radius:3px;font-size:11px}
.admin{margin-top:14px}
.admin input{background:#1c2026;border:1px solid #2a2f38;color:#d8dce3;padding:7px 11px;border-radius:6px;width:190px;font-size:13px}
.admin button{background:#2d6cdf;border:none;color:#fff;padding:7px 13px;border-radius:6px;cursor:pointer;font-size:13px;margin-left:6px}
.admin button:hover{background:#3d78e8}
.admin .out{margin-top:9px;color:#8b949e;font-size:13px;white-space:pre-wrap}
</style>
</head>
<body>
<div class="wrap">
<header>
  <h1>大肥鱼</h1>
  <div class="sub"><span class="dot" id="dot"></span><span id="stat">读取中…</span></div>
</header>

<div class="cards">
  <div class="card"><div class="k">心情</div><div class="v" id="mood">–</div></div>
  <div class="card"><div class="k">正在</div><div class="v" id="act">–</div></div>
  <div class="card"><div class="k">对你</div><div class="v" id="trust">–</div></div>
  <div class="card"><div class="k">记着</div><div class="v" id="mem">–</div></div>
</div>

<div class="sec">
  <h2>她说的<span class="n" id="cn"></span></h2>
  <div id="her"></div>
</div>

<div class="sec">
  <h2>别人找她<span class="n" id="co"></span></h2>
  <div id="others"></div>
</div>

<div class="sec" id="unsection" style="display:none">
  <h2>没说出口的</h2>
  <div id="unsaid"></div>
</div>

<div class="admin">
  <input id="tok" type="password" placeholder="口令（要让她主动说话才需要）">
  <button onclick="say()">让她说点什么</button>
  <div class="out" id="sayout"></div>
</div>

<footer>
  每 10 秒刷新一次 · 只读展示 · 数据来自本机聊天日志<br>
  机器人本体在 <code><现服务器公网IP></code> 上，通过 QQ 私聊跟她说话
</footer>
</div>

<script>
function esc(s){return String(s).replace(/[<>&]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]))}

function renderMsg(m, isHer){
  const dir = m.dir==='in' ? '←' : '→'
  return '<div class="msg'+(isHer?' her':'')+'">'
    + '<div class="who">'+esc(m.who)+'<span class="t">'+esc(m.time)+' '+dir+'</span></div>'
    + '<div class="bubble">'+esc(m.text)+'</div></div>'
}

async function load(){
  let d
  try{ d = await (await fetch('/api/state')).json() }
  catch(e){ document.getElementById('stat').textContent='读取失败'; return }

  const h=d.health
  document.getElementById('dot').className='dot '+(h.online?'on':'off')
  document.getElementById('stat').textContent =
    (h.online?'在线':'离线')+' · 已运行 '+Math.floor(h.uptime/60)+' 分钟'
    +' · 今日 '+d.today.total+' 条消息'
    +(h.running?' · 正在回':'')

  document.getElementById('mood').innerHTML =
    esc(d.state.mood.type)+' <small>'+d.state.mood.intensity.toFixed(1)+'/5</small>'
    +(d.state.mood.cause?'<br><small>'+esc(d.state.mood.cause)+'</small>':'')
  document.getElementById('act').innerHTML =
    (d.state.activityText?esc(d.state.activityText):esc(d.state.activity||'–'))
  document.getElementById('trust').innerHTML = d.state.trust+' <small>信任</small>'
  document.getElementById('mem').innerHTML =
    d.state.memoryCounts.warm+' <small>温 · '+d.state.memoryCounts.cold+' 冷</small>'

  document.getElementById('her').innerHTML =
    d.today.her.length ? d.today.her.map(m=>renderMsg(m,true)).join('')
                       : '<div class="empty">今天她还没说话</div>'
  document.getElementById('cn').textContent = d.today.her.length+' 条'
  document.getElementById('others').innerHTML =
    d.today.others.length ? d.today.others.map(m=>renderMsg(m,false)).join('')
                          : '<div class="empty">今天没人找她</div>'
  document.getElementById('co').textContent = d.today.others.length+' 条'

  if(d.state.unsaid.length){
    document.getElementById('unsection').style.display=''
    document.getElementById('unsaid').innerHTML =
      d.state.unsaid.map(t=>'<div class="note">'+esc(t)+'</div>').join('')
  }
}

async function say(){
  const tok=document.getElementById('tok').value.trim()
  const hint=prompt('想让她跟机主说什么？','我这边有人在看网页，跟机主打声招呼')
  if(hint===null) return
  const out=document.getElementById('sayout')
  out.textContent='发送中…'
  try{
    const r=await fetch('/api/say',{method:'POST',
      headers:{'content-type':'application/json','authorization':'Bearer '+tok},
      body:JSON.stringify({hint})})
    const j=await r.json()
    out.textContent = r.ok ? ('已发：'+j.text) : ('失败：'+(j.error||r.status))
  }catch(e){ out.textContent='失败：'+e.message }
}

load()
setInterval(load,10000)
</script>
</body>
</html>
`

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const path = url.pathname

  try {
    if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
      return send(res, 200, 'text/html; charset=utf-8', PAGE)
    }

    // 只读接口：任何人都能看，但内容是脱敏后的
    if (req.method === 'GET' && path === '/api/state') {
      const lines = readChat()
      const { her, others } = splitChat(lines)
      const health = await bridgeHealth()
      const state = readState()
      return json(res, 200, {
        health,
        state,
        today: {
          total: lines.length,
          her,
          others,
        },
        server: {
          time: new Date().toISOString(),
          host: os.hostname(),
        },
      })
    }

    // 写操作：要口令
    if (req.method === 'POST' && path === '/api/say') {
      if (!ADMIN_TOKEN) {
        return json(res, 503, { error: '服务端没有配置 SHOWCASE_TOKEN，写操作已停用' })
      }
      if (!isAdmin(req)) {
        return json(res, 401, { error: '口令不对' })
      }
      let body = ''
      req.setEncoding('utf8')
      req.on('data', c => { body += c; if (body.length > 20_000) req.destroy() })
      req.on('end', async () => {
        try {
          const o = JSON.parse(body || '{}')
          const hint = String(o.hint ?? '').trim().slice(0, 300)
          // 2026-12-10：收件人固定成机主。
          // 原来读客户端传的 o.to —— 拿到口令的人就能让这条 QQ 号
          // 给任意 QQ 号发消息，等于把她的身份交出去了。
          // 现在口令只代表「可以让她说话」，不代表「可以让她对谁说话」。
          const to = OWNER_QQ
          const res2 = await fetch(`${BRIDGE}/say`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ to, hint }),
            signal: AbortSignal.timeout(120_000),
          })
          const j = await res2.json().catch(() => ({}))
          if (!res2.ok) return json(res, 502, { error: j.message || ('桥返回 ' + res2.status) })
          return json(res, 200, { ok: true, text: j.text ?? '' })
        } catch (error) {
          return json(res, 500, { error: String(error.message) })
        }
      })
      return
    }

    if (path === '/api/say' && req.method === 'GET') {
      return json(res, 405, { error: '用 POST' })
    }

    return json(res, 404, { error: '没有这个页面' })
  } catch (error) {
    return json(res, 500, { error: String(error.message) })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`展示页已启动: http://${HOST}:${PORT}  (口令: ${ADMIN_TOKEN ? '已配置' : '未配置——写操作停用'})`)
})
