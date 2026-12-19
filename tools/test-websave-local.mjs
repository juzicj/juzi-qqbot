#!/usr/bin/env node
// 网页对话保存、只有机主输入口令后能看到：本地行为检查。
// 无头 Chrome 打开回环展示页：访客在网页里发消息；另一个浏览器环境（相当于另一个人）不带口令打开页面；
// 机主在 #tok 填口令并点「查看网页对话（机主）」。模型用本机 127.0.0.1 假服务，不连 DeepSeek、不连 QQ。
// 展示页只绑 127.0.0.1，结束后停掉服务和浏览器，删掉本脚本临时建的文件。日志里不打印口令。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 18124
const DS_PORT = 18125
const CDP_PORT = 18126
const TOKEN = 'test-token-websave-' + process.pid
const OWNER = '1000000001'
const OTHER = '2000000002'
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK   ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
const scrub = s => String(s).split(TOKEN).join('<token>')

let fakeReply = '网页回复甲'
let fakeFail = false
const fakeDs = http.createServer((req, res) => {
  let b = ''
  req.on('data', c => b += c)
  req.on('end', async () => {
    if (fakeFail) { res.writeHead(500); res.end('fake fail'); return }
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
const chromes = []
async function startShowcase() {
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
  return up ? '' : scrub(boot)
}
async function stopShowcase() {
  if (!child) return
  child.kill('SIGTERM')
  for (let i = 0; i < 30 && child.exitCode === null; i++) await sleep(100)
  if (child.exitCode === null) child.kill('SIGKILL')
  for (let i = 0; i < 30 && await listening(PORT); i++) await sleep(100)
}
async function bindInfo() {
  const ssOut = await new Promise(resolve => { const p = spawn('ss', ['-ltn']); let o = ''; p.stdout.on('data', d => o += d); p.on('close', () => resolve(o)) })
  return ssOut.split('\n').filter(l => l.includes(':' + PORT + ' ')).map(l => l.trim().split(/\s+/)[3])
}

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
async function openBrowser(port) {
  for (let i = 0; i < 100; i++) {
    try {
      const v = await (await fetch('http://' + HOST + ':' + port + '/json/version')).json()
      const ws = new WebSocket(v.webSocketDebuggerUrl)
      await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
      return new Cdp(ws)
    } catch { await sleep(100) }
  }
  throw new Error('chrome CDP not reachable')
}
// 每个浏览器一个独立 user-data-dir，相当于不同的人
async function newPage(port, tag) {
  const profile = '/tmp/chrome-websave-' + tag + '-' + process.pid
  const ch = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' })
  chromes.push({ ch, profile })
  const cdp = await openBrowser(port)
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  await cdp.send('Runtime.enable', {}, sessionId)
  await cdp.send('Page.enable', {}, sessionId)
  const errors = []
  cdp.ws.addEventListener('message', m0 => { const m = JSON.parse(m0.data); if (m.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)) })
  async function ev(expr) {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)
    if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400))
    return r.result.value
  }
  async function load() {
    await cdp.send('Page.navigate', { url: 'http://' + HOST + ':' + PORT + '/' }, sessionId)
    for (let i = 0; i < 60; i++) {
      await sleep(150)
      const ready = await ev('document.readyState === "complete" && !!document.getElementById("tl") && document.getElementById("tl").children.length > 0').catch(() => false)
      if (ready) break
    }
    await ev('showTab("chat")')
    await sleep(600)
  }
  async function sendInPage(text) {
    await ev('document.getElementById("wmsg").value = ' + JSON.stringify(text) + '; sendWeb()')
    for (let i = 0; i < 60; i++) {
      await sleep(150)
      const busy = await ev('typeof webBusy !== "undefined" ? webBusy : false')
      if (!busy && i > 2) break
    }
    await sleep(300)
  }
  const snap = () => ev(`JSON.stringify({
    tl: (document.getElementById("tl")||{}).innerText || "",
    wtl: (document.getElementById("wtl")||{}).innerText || "",
    ownerVisible: (function(){ var b = document.getElementById("owner-web"); return !!b && getComputedStyle(b).display !== "none" })(),
    owner: (document.getElementById("owner-wtl")||{}).innerText || "",
    body: document.body.innerText || "",
    days: (document.getElementById("days")||{}).innerText || "",
    daysTitle: Array.prototype.map.call(document.querySelectorAll("#days .day"), function(e){ return e.title }).join(" | "),
    stat: (document.getElementById("stat")||{}).innerText || "",
    sayout: (document.getElementById("sayout")||{}).innerText || "",
    href: location.href
  })`).then(JSON.parse)
  return { cdp, ev, load, sendInPage, snap, errors }
}

const WEB = ['网页访客甲说的话', '网页回复甲', '网页访客乙说的话', '网页回复乙']
const hasWeb = s => WEB.some(w => String(s).includes(w))

async function main() {
  for (const rel of ['dsh-home', 'voice-cache', 'config.json']) {
    if (fs.existsSync(path.join(ROOT, rel))) throw new Error(rel + ' 已存在，不覆盖，停止')
  }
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
  const qqLog = path.join(ROOT, 'logs', 'chat-' + TODAY + '.log')
  fs.writeFileSync(qqLog, rows.join('\n') + '\n')
  const qqBefore = fs.readFileSync(qqLog, 'utf8')

  await new Promise(r => fakeDs.listen(DS_PORT, HOST, r))
  let boot = await startShowcase()
  if (boot) { check('showcase listening', false, boot); return }
  const binds = await bindInfo()
  console.log('showcase listening: ' + binds.join(' | '))
  check('showcase bound to loopback only', binds.length > 0 && binds.every(b => b === HOST + ':' + PORT))

  const visitor = await newPage(CDP_PORT, 'visitor')
  const other = await newPage(CDP_PORT + 1, 'other')
  const owner = await newPage(CDP_PORT + 2, 'owner')

  // 访客甲在网页里聊
  await visitor.load()
  let v = await visitor.snap()
  check('before any web chat: no owner list shown on public page', !v.ownerVisible)
  const daysBefore = v.daysTitle
  fakeReply = '网页回复甲'
  await visitor.sendInPage('网页访客甲说的话')
  v = await visitor.snap()
  check('visitor web list shows own turn', v.wtl.includes('网页访客甲说的话') && v.wtl.includes('网页回复甲'))

  // 访客乙（另一个浏览器）在网页里聊
  await other.load()
  fakeReply = '网页回复乙'
  await other.sendInPage('网页访客乙说的话')

  // 保存位置
  const webDir = path.join(ROOT, 'logs', 'web')
  const webFiles = fs.existsSync(webDir) ? fs.readdirSync(webDir) : []
  console.log('logs/web files: ' + JSON.stringify(webFiles) + '; logs top: ' + JSON.stringify(fs.readdirSync(path.join(ROOT, 'logs'))))
  check('web chat saved under logs/web as web-<date>.jsonl', webFiles.includes('web-' + TODAY + '.jsonl'))
  const saved = webFiles.includes('web-' + TODAY + '.jsonl') ? fs.readFileSync(path.join(webDir, 'web-' + TODAY + '.jsonl'), 'utf8') : ''
  check('saved file has both visitors turns', WEB.every(w => saved.includes(w)))
  check('QQ chat log unchanged by web chat', fs.readFileSync(qqLog, 'utf8') === qqBefore)
  check('no web text written into any QQ chat-*.log', !fs.readdirSync(path.join(ROOT, 'logs')).filter(f => f.startsWith('chat-')).some(f => hasWeb(fs.readFileSync(path.join(ROOT, 'logs', f), 'utf8'))))
  const stateFiles = fs.readdirSync(path.join(ROOT, 'state'))
  check('no web text written into state/ (memory)', !stateFiles.some(f => { try { return hasWeb(fs.readFileSync(path.join(ROOT, 'state', f), 'utf8')) } catch { return false } }), JSON.stringify(stateFiles))

  // 失败的一轮不保存
  fakeFail = true
  await visitor.sendInPage('这句模型失败了')
  fakeFail = false
  const saved2 = fs.readFileSync(path.join(webDir, 'web-' + TODAY + '.jsonl'), 'utf8')
  check('failed web turn not saved', !saved2.includes('这句模型失败了'))

  // 无口令接口
  for (const ep of ['/api/state', '/api/chat?date=' + TODAY, '/api/owner/webchat']) {
    const r = await fetch('http://' + HOST + ':' + PORT + ep)
    const t = await r.text()
    check('no-token ' + ep + ' does not contain web chat', !hasWeb(t), 'status ' + r.status)
    if (ep !== '/api/owner/webchat') {
      check('no-token ' + ep + ' shows owner QQ lines', t.includes('QQOWNERASK'))
      check('no-token ' + ep + ' hides other QQ user lines', !/QQOTHERSECRET|QQOTHERREPLY/.test(t))
    } else {
      check('no-token /api/owner/webchat refused', r.status === 401, 'status ' + r.status)
    }
  }
  {
    const r = await fetch('http://' + HOST + ':' + PORT + '/api/owner/webchat', { headers: { authorization: 'Bearer wrong-' + process.pid } })
    check('wrong-token /api/owner/webchat refused', r.status === 401 && !hasWeb(await r.text()))
    const r2 = await fetch('http://' + HOST + ':' + PORT + '/api/owner/webchat?token=' + encodeURIComponent(TOKEN))
    check('token in URL query does not unlock /api/owner/webchat', r2.status === 401 && !hasWeb(await r2.text()))
  }

  // 无口令页面：另一个人打开
  await other.load()
  let o = await other.snap()
  console.log('other visitor reload: ownerVisible=' + o.ownerVisible + ' days=' + JSON.stringify(o.daysTitle))
  check('public page (other visitor) does not show saved web chat anywhere', !o.body.includes('网页访客甲说的话') && !o.body.includes('网页回复甲') && !o.ownerVisible)
  check('public page hides other QQ user lines', !/QQOTHERSECRET|QQOTHERREPLY/.test(o.body))
  check('public page diary still shows owner QQ lines', o.tl.includes('QQOWNERASK'))
  check('public date bar unchanged by web chats', o.daysTitle === daysBefore || !/网页/.test(o.daysTitle), 'before=' + daysBefore + ' after=' + o.daysTitle)
  console.log('date bar before web chat: ' + JSON.stringify(daysBefore) + ' ; after: ' + JSON.stringify(o.daysTitle))

  // 带口令接口
  {
    const r = await fetch('http://' + HOST + ':' + PORT + '/api/owner/webchat', { headers: { authorization: 'Bearer ' + TOKEN } })
    const t = await r.text()
    check('admin /api/owner/webchat returns saved web chats', r.status === 200 && WEB.every(w => t.includes(w)), 'status ' + r.status)
    for (const ep of ['/api/state', '/api/chat?date=' + TODAY]) {
      const a = await (await fetch('http://' + HOST + ':' + PORT + ep, { headers: { authorization: 'Bearer ' + TOKEN } })).text()
      check('admin ' + ep + ' diary data does not mix in web chat', !hasWeb(a))
      check('admin ' + ep + ' still shows other QQ user lines', a.includes('QQOTHERSECRET'))
    }
  }

  // 机主页面：输入口令，点查看网页对话
  await owner.load()
  let w = await owner.snap()
  check('owner page before entering token shows no saved web chat', !hasWeb(w.body) && !w.ownerVisible)
  await owner.ev('document.getElementById("tok").value = "wrong-' + process.pid + '"; ownerWebView()')
  await sleep(800)
  w = await owner.snap()
  check('owner page with wrong token shows no saved web chat', !hasWeb(w.body) && !w.ownerVisible, 'sayout=' + w.sayout)
  await owner.ev('document.getElementById("tok").value = ' + JSON.stringify(TOKEN) + '; ownerWebView()')
  await sleep(1000)
  w = await owner.snap()
  console.log('owner after token: ownerVisible=' + w.ownerVisible + ' owner list=' + JSON.stringify(w.owner))
  check('owner page after token shows other visitors web chats in owner list', w.ownerVisible && WEB.every(x => w.owner.includes(x)))
  check('owner list does not contain QQ lines', !/QQOWNERASK|QQOWNERREPLY|QQOTHERSECRET/.test(w.owner))
  // 页面读日记的请求仍不带口令（authHeaders 返回空），所以日记仍是公开视图，只看机主私聊；这里只确认日记照常显示 QQ 记录
  check('owner page diary #tl still shows QQ lines (page diary stays public view)', w.tl.includes('QQOWNERASK'))
  check('owner diary #tl does not contain web chat', !hasWeb(w.tl))
  check('owner own web list #wtl does not contain others saved web chats', !hasWeb(w.wtl))
  check('token not placed in URL', !w.href.includes(TOKEN) && !w.href.includes('token='))

  // 机主自己也在网页里聊一句：自己的留在 #wtl，别人的只在机主列表
  fakeReply = '网页回复丁'
  await owner.sendInPage('机主自己在网页说的')
  w = await owner.snap()
  check('owner own current web turn stays in #wtl', w.wtl.includes('机主自己在网页说的'))
  check('owner #wtl still does not contain others saved web chats', !hasWeb(w.wtl))
  check('owner diary still no web chat', !hasWeb(w.tl) && !w.tl.includes('机主自己在网页说的'))

  // 刷新：保存的还在；访客刷新后自己列表为空且看不到别人
  await owner.load()
  w = await owner.snap()
  check('owner reload returns to public view (token not stored)', !hasWeb(w.body) && !w.ownerVisible)
  await owner.ev('document.getElementById("tok").value = ' + JSON.stringify(TOKEN) + '; ownerWebView()')
  await sleep(1000)
  w = await owner.snap()
  check('after page reload and token, saved web chats still shown', w.ownerVisible && WEB.every(x => w.owner.includes(x)))

  // 重启展示页：保存的仍在
  await stopShowcase()
  boot = await startShowcase()
  check('showcase restarted', !boot, boot)
  {
    const r = await fetch('http://' + HOST + ':' + PORT + '/api/owner/webchat', { headers: { authorization: 'Bearer ' + TOKEN } })
    const t = await r.text()
    check('after showcase restart, saved web chats still returned to admin', r.status === 200 && WEB.every(x => t.includes(x)))
    const p = await (await fetch('http://' + HOST + ':' + PORT + '/api/state')).text()
    check('after restart, public /api/state still has no web chat', !hasWeb(p))
  }
  await owner.load()
  await owner.ev('document.getElementById("tok").value = ' + JSON.stringify(TOKEN) + '; ownerWebView()')
  await sleep(1000)
  w = await owner.snap()
  check('after restart, owner page with token shows saved web chats', w.ownerVisible && WEB.every(x => w.owner.includes(x)))
  check('after restart, owner diary #tl has no web chat', !hasWeb(w.tl))
  await visitor.load()
  v = await visitor.snap()
  check('visitor reload: own web list empty and no saved web chat shown', !hasWeb(v.body) && !v.body.includes('机主自己在网页说的') && !v.ownerVisible)

  const errs = [...visitor.errors, ...other.errors, ...owner.errors]
  check('no page JS exceptions', errs.length === 0, JSON.stringify(errs))
  for (const c of [visitor, other, owner]) await c.cdp.send('Browser.close').catch(() => {})
}

main().catch(e => { failed++; console.log('ERROR ' + scrub(e && e.stack || e)) }).finally(async () => {
  for (const { ch } of chromes) { try { ch.kill('SIGTERM') } catch {} }
  await stopShowcase()
  fakeDs.close()
  await sleep(800)
  for (const { ch } of chromes) { try { if (ch.exitCode === null) ch.kill('SIGKILL') } catch {} }
  for (const rel of created) fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true })
  for (const rel of ['logs', 'state']) fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true })
  for (const rel of ['logs', 'state']) fs.mkdirSync(path.join(ROOT, rel), { recursive: true })
  for (const { profile } of chromes) { try { fs.rmSync(profile, { recursive: true, force: true }) } catch {} }
  const still = []
  for (const p of [PORT, DS_PORT, CDP_PORT, CDP_PORT + 1, CDP_PORT + 2]) if (await listening(p)) still.push(p)
  console.log('after stop: ' + (still.length ? 'STILL LISTENING ' + still.join(',') : 'ports clear'))
  console.log('temp files left: ' + (created.filter(rel => fs.existsSync(path.join(ROOT, rel))).length ? 'some' : 'none'))
  console.log(failed ? 'FAILED ' + failed : 'ALL PASSED')
  process.exit(failed ? 1 : 0)
})
