#!/usr/bin/env node
// 网页对话与 QQ 记录分开：本地行为检查。
// 用无头 Chrome 打开回环展示页，真的在网页输入框里发消息，看 #wtl（网页对话列表）和 #tl（日记 QQ 时间线）实际画出的内容。
// 模型用本机 127.0.0.1 假服务，不连 DeepSeek、不连 QQ。展示页只绑 127.0.0.1，结束后停掉服务和浏览器，删掉本脚本临时建的文件。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 18114
const DS_PORT = 18115
const CDP_PORT = 18116
const TOKEN = 'test-token-websep'
const OWNER = '1000000001'
const OTHER = '2000000002'
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK   ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

let fakeReply = '网页回复甲'
let fakeDelayMs = 0
const captured = []
const fakeDs = http.createServer((req, res) => {
  let b = ''
  req.on('data', c => b += c)
  req.on('end', async () => {
    try { captured.push(JSON.parse(b).messages) } catch { captured.push(null) }
    if (fakeDelayMs) await sleep(fakeDelayMs)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: fakeReply } }] }))
  })
})

async function listening(port) {
  return new Promise(resolve => {
    const s = http.get({ host: HOST, port, path: '/' }, r => { r.resume(); resolve(true) })
    s.on('error', () => resolve(false))
  })
}

const created = []
let child = null
let chrome = null

// ---- 极简 CDP 客户端 ----
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map()
    ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data)
      if (m.id && this.pending.has(m.id)) { const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result) }
    })
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params, sessionId })) })
  }
}
async function openBrowser() {
  for (let i = 0; i < 100; i++) {
    try {
      const v = await (await fetch('http://' + HOST + ':' + CDP_PORT + '/json/version')).json()
      const ws = new WebSocket(v.webSocketDebuggerUrl)
      await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
      return new Cdp(ws)
    } catch { await sleep(100) }
  }
  throw new Error('chrome CDP not reachable')
}

async function main() {
  for (const rel of ['dsh-home', 'voice-cache', 'config.json']) {
    if (fs.existsSync(path.join(ROOT, rel))) throw new Error(rel + ' 已存在，不覆盖，停止')
  }
  // logs、state 是被忽略的空目录：只在它们为空时使用，结束后删掉本脚本写进去的内容，保留空目录
  for (const rel of ['logs', 'state']) {
    const p = path.join(ROOT, rel)
    if (fs.existsSync(p) && fs.readdirSync(p).length) throw new Error(rel + ' 不是空目录，不覆盖，停止')
  }
  fs.mkdirSync(path.join(ROOT, 'dsh-home')); created.push('dsh-home')
  fs.writeFileSync(path.join(ROOT, 'dsh-home', '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: dummy-local-test-key\n')
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true })
  fs.mkdirSync(path.join(ROOT, 'state'), { recursive: true })
  const rows = [
    '[08:00:00] ← ' + OWNER + ': QQOWNERASK 机主问',
    '[08:01:00] → ' + OWNER + ': QQOWNERREPLY 回机主',
    '[11:00:00] ← ' + OTHER + ': QQOTHERSECRET 别人的话',
    '[11:01:00] → ' + OTHER + ': QQOTHERREPLY 回别人',
  ]
  fs.writeFileSync(path.join(ROOT, 'logs', 'chat-' + TODAY + '.log'), rows.join('\n') + '\n')

  await new Promise(r => fakeDs.listen(DS_PORT, HOST, r))
  child = spawn('node', ['tools/showcase.mjs'], {
    cwd: ROOT,
    env: { ...process.env, SHOWCASE_HOST: HOST, SHOWCASE_PORT: String(PORT), SHOWCASE_TOKEN: TOKEN, SHOWCASE_OWNER: OWNER, SHOWCASE_DS_URL: 'http://' + HOST + ':' + DS_PORT + '/chat/completions' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let boot = ''
  child.stdout.on('data', d => boot += d)
  child.stderr.on('data', d => boot += d)
  let up = false
  for (let i = 0; i < 50 && !up; i++) { await sleep(100); up = await listening(PORT) }
  if (!up) { check('showcase listening', false, boot); return }
  const ssOut = await new Promise(resolve => { const p = spawn('ss', ['-ltn']); let o = ''; p.stdout.on('data', d => o += d); p.on('close', () => resolve(o)) })
  const bindLines = ssOut.split('\n').filter(l => l.includes(':' + PORT + ' '))
  console.log('showcase listening: ' + bindLines.map(l => l.trim().split(/\s+/).slice(3, 4).join(' ')).join(' | '))
  check('showcase bound to loopback only', bindLines.length > 0 && bindLines.every(l => l.includes(HOST + ':' + PORT)))

  const profile = '/tmp/chrome-websep-' + process.pid
  chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' })
  const cdp = await openBrowser()
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  await cdp.send('Runtime.enable', {}, sessionId)
  await cdp.send('Page.enable', {}, sessionId)
  const errors = []
  async function ev(expr) {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)
    if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400))
    return r.result.value
  }
  async function load(token) {
    await cdp.send('Page.navigate', { url: 'http://' + HOST + ':' + PORT + '/' }, sessionId)
    await sleep(800)
    // 口令走地址栏 ?token=（服务端 isAdmin 认 query token）
    await cdp.send('Page.navigate', { url: 'http://' + HOST + ':' + PORT + '/' + (token ? '?token=' + encodeURIComponent(token) : '') }, sessionId)
    for (let i = 0; i < 50; i++) {
      await sleep(150)
      const ready = await ev('document.readyState === "complete" && !!document.getElementById("tl") && document.getElementById("tl").children.length > 0').catch(() => false)
      if (ready) break
    }
    await ev('showTab("chat")')
    await sleep(500)
  }
  const pageErrors = []
  cdp.ws.addEventListener('message', ev0 => { const m = JSON.parse(ev0.data); if (m.method === 'Runtime.exceptionThrown') pageErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)) })
  const snap = () => ev('JSON.stringify({ tl: (document.getElementById("tl")||{}).innerText || "", wtl: document.getElementById("wtl") ? (document.getElementById("wtl").innerText || "") : null, wchat: (document.querySelector(".wchat")||{}).innerText || "", tlCount: document.querySelectorAll("#tl .tline").length, wtlCount: document.querySelectorAll("#wtl .tline").length, typingIn: (document.getElementById("typing")||{parentElement:{}}).parentElement.id || null })').then(JSON.parse)
  async function sendInPage(text) {
    await ev('document.getElementById("wmsg").value = ' + JSON.stringify(text) + '; sendWeb()')
    for (let i = 0; i < 60; i++) {
      await sleep(150)
      const busy = await ev('typeof webBusy !== "undefined" ? webBusy : false')
      if (!busy && i > 2) break
    }
    await sleep(300)
  }

  // ---- 公开页 ----
  await load('')
  let s = await snap()
  console.log('public before web chat: tl lines=' + s.tlCount + ' wtl=' + JSON.stringify(s.wtl))
  check('page has separate web list #wtl', s.wtl !== null)
  check('public diary #tl shows owner QQ lines', s.tl.includes('QQOWNERASK') && s.tl.includes('QQOWNERREPLY'), s.tl.slice(0, 300))
  check('public diary #tl hides other QQ user lines', !/QQOTHERSECRET|QQOTHERREPLY/.test(s.tl))

  fakeReply = '网页回复甲'
  await sendInPage('网页访客说的第一句')
  s = await snap()
  console.log('public after 1st web msg: wtl lines=' + s.wtlCount + ' tl lines=' + s.tlCount)
  console.log('  #wtl: ' + JSON.stringify(s.wtl))
  console.log('  #tl : ' + JSON.stringify(s.tl))
  check('web list shows visitor web message', s.wtl.includes('网页访客说的第一句'))
  check('web list shows her web reply', s.wtl.includes('网页回复甲'))
  check('web list does not contain QQ owner lines', !/QQOWNERASK|QQOWNERREPLY/.test(s.wtl))
  check('web list does not contain other QQ user lines', !/QQOTHERSECRET|QQOTHERREPLY/.test(s.wtl))
  check('web chat card does not contain QQ lines', !/QQOWNERASK|QQOWNERREPLY|QQOTHERSECRET|QQOTHERREPLY/.test(s.wchat))
  check('diary #tl still shows owner QQ lines after web chat', s.tl.includes('QQOWNERASK') && s.tl.includes('QQOWNERREPLY'))
  check('diary #tl does not show web visitor message', !s.tl.includes('网页访客说的第一句'))
  check('diary #tl does not show her web reply', !s.tl.includes('网页回复甲'))
  check('diary #tl still hides other QQ user lines', !/QQOTHERSECRET|QQOTHERREPLY/.test(s.tl))

  // 轮询刷新一次 /api/state 之后也不能混
  await ev('typeof loadState === "function" ? loadState() : (typeof refresh === "function" ? refresh() : null)').catch(() => null)
  await sleep(10500)
  s = await snap()
  check('after polling: web list still only web', s.wtl.includes('网页访客说的第一句') && !/QQOWNERASK|QQOWNERREPLY|QQOTHERSECRET/.test(s.wtl))
  check('after polling: diary still QQ only', s.tl.includes('QQOWNERASK') && !s.tl.includes('网页访客说的第一句') && !s.tl.includes('网页回复甲'))

  fakeReply = '网页回复乙'
  await sendInPage('网页访客说的第二句')
  s = await snap()
  check('second web turn appended in web list', s.wtl.includes('网页访客说的第二句') && s.wtl.includes('网页回复乙') && s.wtl.includes('网页访客说的第一句'))
  check('second web turn not in diary', !/网页访客说的第二句|网页回复乙/.test(s.tl))

  // 等待回复时的「正在敲字」应在网页列表里
  fakeReply = '网页回复丙'
  fakeDelayMs = 2000
  await ev('document.getElementById("wmsg").value = "网页访客说的第三句"; void sendWeb();')
  await sleep(500)
  s = await snap()
  console.log('while waiting reply: typing parent=' + s.typingIn + ' wtl=' + JSON.stringify(s.wtl) + ' errors=' + JSON.stringify(pageErrors))
  check('typing indicator shown inside web list while waiting', s.typingIn === 'wtl', 'parent=' + s.typingIn)
  fakeDelayMs = 0
  await sleep(3000)
  s = await snap()
  check('third web turn in web list, not in diary', s.wtl.includes('网页回复丙') && !s.tl.includes('网页回复丙'))

  // 服务端失败：撤回网页列表里那条乐观消息，不影响日记
  await ev('window.fetch = function(u, o){ if(String(u).includes("/api/webchat") && o && o.method === "POST"){ return Promise.resolve(new Response(JSON.stringify({ error: "测试失败" }), { status: 500, headers: { "content-type": "application/json" } })) } return window.__origFetch(u, o) }')
  await sendInPage('这句会失败')
  s = await snap()
  await ev('window.fetch = window.__origFetch')
  check('failed web send removed from web list', !s.wtl.includes('这句会失败'))
  check('failed web send diary unchanged', s.tl.includes('QQOWNERASK') && !s.tl.includes('这句会失败'))

  // askHer 历史只含网页会话，不掺 QQ
  {
    const last = captured[captured.length - 1] || []
    const txt = JSON.stringify(last)
    check('model request history contains earlier web turns', txt.includes('网页访客说的第一句') && txt.includes('网页回复甲'))
    check('model request does not contain QQ chat lines', !/QQOWNERASK|QQOWNERREPLY|QQOTHERSECRET|QQOTHERREPLY/.test(txt))
  }

  // 接口：公开 /api/state、/api/chat 仍隐藏别人
  for (const ep of ['/api/state', '/api/chat?date=' + TODAY]) {
    const t = await (await fetch('http://' + HOST + ':' + PORT + ep)).text()
    check('public ' + ep + ' shows owner QQ lines', t.includes('QQOWNERASK') && t.includes('QQOWNERREPLY'))
    check('public ' + ep + ' hides other QQ user lines', !/QQOTHERSECRET|QQOTHERREPLY/.test(t))
  }

  // ---- 口令页（能看到别人 QQ 记录）----
  // 页面本身不带口令（前端 authHeaders 返回空对象），口令视图用带 Bearer 的接口请求核对
  for (const ep of ['/api/state', '/api/chat?date=' + TODAY]) {
    const t = await (await fetch('http://' + HOST + ':' + PORT + ep, { headers: { authorization: 'Bearer ' + TOKEN } })).text()
    check('admin ' + ep + ' shows owner and other QQ lines', t.includes('QQOWNERASK') && t.includes('QQOTHERSECRET'))
    check('admin ' + ep + ' does not contain web chat lines', !/网页访客说的|网页回复甲|网页回复乙|网页回复丙/.test(t))
  }
  await load('')
  s = await snap()
  console.log('admin after web msg: wtl lines=' + s.wtlCount + ' tl lines=' + s.tlCount)
  console.log('  #wtl: ' + JSON.stringify(s.wtl))
  console.log('  #tl : ' + JSON.stringify(s.tl))
  check('after reload diary #tl shows QQ lines, web list is empty (web chat not persisted)', s.tl.includes('QQOWNERASK') && !s.wtl.includes('网页访客说的'))

  await cdp.send('Browser.close').catch(() => {})
}

main().catch(e => { failed++; console.log('ERROR ' + (e && e.stack || e)) }).finally(async () => {
  try { if (chrome) chrome.kill('SIGTERM') } catch {}
  try { if (child) child.kill('SIGTERM') } catch {}
  fakeDs.close()
  await sleep(800)
  try { if (child && child.exitCode === null) child.kill('SIGKILL') } catch {}
  try { if (chrome && chrome.exitCode === null) chrome.kill('SIGKILL') } catch {}
  for (const rel of created) fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true })
  for (const rel of ['logs', 'state']) fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true })
  for (const rel of ['logs', 'state']) fs.mkdirSync(path.join(ROOT, rel), { recursive: true })
  try { fs.rmSync('/tmp/chrome-websep-' + process.pid, { recursive: true, force: true }) } catch {}
  const still = []
  for (const p of [PORT, DS_PORT, CDP_PORT]) if (await listening(p)) still.push(p)
  console.log('after stop: ' + (still.length ? 'STILL LISTENING ' + still.join(',') : 'ports clear'))
  const left = created.filter(rel => fs.existsSync(path.join(ROOT, rel)))
  console.log('temp files left: ' + (left.length ? left.join(',') : 'none'))
  console.log(failed ? 'FAILED ' + failed : 'ALL PASSED')
  process.exit(failed ? 1 : 0)
})
