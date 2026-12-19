#!/usr/bin/env node
// 网页对话风格本地行为检查：起回环展示页 + 本机假模型，截获 askHer 实际发给模型的 messages。
// 不连 DeepSeek、不连 QQ。展示页只绑 127.0.0.1，结束后停掉，并删掉本脚本临时建的 dsh-home（假 key）。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const PORT = 18104
const DS_PORT = 18105
let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK   ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

const captured = []
let fakeReply = '好'
const fakeDs = http.createServer((req, res) => {
  let b = ''
  req.on('data', c => b += c)
  req.on('end', () => {
    try { captured.push(JSON.parse(b).messages) } catch { captured.push(null) }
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

let ipSeq = 0
const sidIp = new Map()
async function chat(sid, text) {
  if (!sidIp.has(sid)) sidIp.set(sid, '10.9.' + Math.floor(++ipSeq / 250) + '.' + (ipSeq % 250 + 1))
  const res = await fetch('http://' + HOST + ':' + PORT + '/api/webchat', {
    method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': sidIp.get(sid) },
    body: JSON.stringify({ text, sid }),
  })
  const body = await res.json().catch(() => ({}))
  return { code: res.status, body, messages: captured[captured.length - 1] }
}
const sys = m => String(m?.[0]?.content ?? '')
function occasionOf(m) {
  const s = sys(m)
  const all = ['他情绪不轻', '他一条里说了好几句', '他在问事', '这句是随口一说', '平常说话']
  return all.filter(k => s.includes(k))
}

const created = []
let child = null
async function main() {
  for (const rel of ['dsh-home']) {
    if (fs.existsSync(path.join(ROOT, rel))) throw new Error(rel + ' 已存在，不覆盖，停止')
  }
  fs.mkdirSync(path.join(ROOT, 'dsh-home'))
  created.push('dsh-home')
  fs.writeFileSync(path.join(ROOT, 'dsh-home', '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: dummy-local-test-key\n')
  await new Promise(r => fakeDs.listen(DS_PORT, HOST, r))
  child = spawn('node', ['tools/showcase.mjs'], {
    cwd: ROOT,
    env: { ...process.env, SHOWCASE_HOST: HOST, SHOWCASE_PORT: String(PORT), SHOWCASE_DS_URL: 'http://' + HOST + ':' + DS_PORT + '/chat/completions' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let boot = ''
  child.stdout.on('data', d => boot += d)
  child.stderr.on('data', d => boot += d)
  let up = false
  for (let i = 0; i < 50 && !up; i++) { await sleep(100); up = await listening(PORT) }
  if (!up) { check('showcase listening', false, boot); return }
  console.log('showcase listening on ' + HOST + ':' + PORT)

  // 1. 按场合变化：不同场合的系统提示里场合提示不同
  const cases = [
    ['emotional', '我最近好难过，天天失眠'],
    ['asks', '你觉得学算法有什么用？'],
    ['trivial', '哈哈'],
    ['normal', '今天下午我去图书馆坐了一会儿'],
    ['multi', '今天上课了\n老师讲了动态规划\n我没听懂'],
  ]
  const got = {}
  for (const [k, text] of cases) {
    fakeReply = '嗯'
    const r = await chat('occ-' + k, text)
    got[k] = occasionOf(r.messages)
    check('occasion ' + k + ' -> webchat 200', r.code === 200, JSON.stringify(r.body).slice(0, 200))
    console.log('     ' + k + ' occasion hints: ' + JSON.stringify(got[k]))
  }
  check('emotional occasion hint present', got.emotional.length === 1 && got.emotional[0] === '他情绪不轻', JSON.stringify(got.emotional))
  check('question occasion hint present', got.asks.length === 1 && got.asks[0] === '他在问事', JSON.stringify(got.asks))
  check('trivial occasion hint present', got.trivial.length === 1 && got.trivial[0] === '这句是随口一说', JSON.stringify(got.trivial))
  check('normal occasion hint present', got.normal.length === 1 && got.normal[0] === '平常说话', JSON.stringify(got.normal))
  check('multi-line occasion hint present', got.multi.length === 1 && got.multi[0] === '他一条里说了好几句', JSON.stringify(got.multi))
  const distinct = new Set(Object.values(got).map(v => v.join('|')))
  check('occasion hints differ across occasions', distinct.size === 5, 'distinct=' + distinct.size)

  // 2. 网页边界仍在；不再把每句压成「话短点，客气里有距离」
  {
    const r = await chat('bound-1', '你好呀')
    const s = sys(r.messages)
    check('boundary: cannot recognize the visitor', s.includes('你认不出对面是谁'))
    check('boundary: do not call 爸 proactively', s.includes('别主动叫"爸"'))
    check('boundary: no address/phone/account/password/server info', s.includes('别透露地址、电话、账号、密码、服务器信息'))
    check('WEB_SCENE no longer forces short polite every line', !s.includes('话短点，客气里有距离'))
    check('no tone register rotation injected', !/底层语气|语气档|这次的语气是/.test(s))
  }

  // 3. 她最近网页回复开头和长短都重复：提示换开场、换长短，但不引用原话或开头的字
  {
    const sid = 'rep-' + Date.now().toString(36)
    const hers = ['喵呜今天挺好的', '喵呜我也这么觉得呀', '喵呜那就这样吧好']
    const mine = ['在干嘛', '然后呢', '还有吗']
    for (let i = 0; i < 3; i++) { fakeReply = hers[i]; await chat(sid, mine[i]) }
    fakeReply = '嗯'
    const r = await chat(sid, '你怎么看这件事呢')
    const s = sys(r.messages)
    check('repeated opening -> hint to change opening', s.includes('你最近几条的开头都一样，这次换个开场'))
    check('similar lengths -> hint to change length', s.includes('这次换个长短'))
    const leaked = hers.filter(h => s.includes(h))
    check('system prompt does not quote her recent web replies', leaked.length === 0, JSON.stringify(leaked))
    check('system prompt does not quote the repeated opening characters', !s.includes('喵呜'))
    check('repeat hint does not name the opening', !/开头(都是|是)「?喵/.test(s))
    // 接话上下文保留：history 仍作为 user/assistant 消息传入
    const msgs = r.messages || []
    const pairs = msgs.slice(1, -1).map(x => x.role + ':' + x.content)
    const want = []
    for (let i = 0; i < 3; i++) { want.push('user:' + mine[i]); want.push('assistant:' + hers[i]) }
    check('history kept as user/assistant context', JSON.stringify(pairs) === JSON.stringify(want), JSON.stringify(pairs))
    check('current user text is last message', msgs[msgs.length - 1]?.role === 'user' && msgs[msgs.length - 1]?.content === '你怎么看这件事呢')
  }

  // 4. 整句重复：只提醒换说法，不引用原句
  {
    const sid = 'same-' + Date.now().toString(36)
    fakeReply = '哦哦知道啦随便你'
    await chat(sid, '我去吃饭了')
    await chat(sid, '回来了')
    fakeReply = '嗯'
    const r = await chat(sid, '你在忙什么')
    const s = sys(r.messages)
    check('identical recent replies -> hint to change wording', s.includes('你最近有几句说法重复了，这次换个说法'))
    check('identical repeat hint does not quote the sentence', !s.includes('哦哦知道啦随便你'))
  }

  // 5. 没重复、样本够：不加重复提示
  {
    const sid = 'var-' + Date.now().toString(36)
    const hers = ['好呀', '那你慢慢说，我听着呢，别急，想到哪说到哪就行', '嗯？']
    for (let i = 0; i < 3; i++) { fakeReply = hers[i]; await chat(sid, '第' + i + '句随便聊聊别的事情吧') }
    fakeReply = '嗯'
    const r = await chat(sid, '接着说')
    const s = sys(r.messages)
    check('varied recent replies -> no repeat/variety reminder', !s.includes('这次换个开场') && !s.includes('这次换个长短') && !s.includes('说法重复了'))
    check('varied recent replies still get occasion hint', occasionOf(r.messages).length === 1)
  }

  // 6. 别的网页会话的回复不影响这个会话的重复判断
  {
    const other = 'iso-a-' + Date.now().toString(36)
    for (let i = 0; i < 3; i++) { fakeReply = '喵呜都一样的开头呀'; await chat(other, '喂' + i) }
    const sid = 'iso-b-' + Date.now().toString(36)
    fakeReply = '嗯'
    const r = await chat(sid, '你好')
    check('other web session repeats do not leak into a fresh session', !sys(r.messages).includes('这次换个开场'))
  }
}

main().catch(e => { failed++; console.log('ERROR ' + (e && e.stack || e)) }).finally(async () => {
  try { if (child) child.kill('SIGTERM') } catch {}
  fakeDs.close()
  await sleep(600)
  try { if (child && child.exitCode === null) child.kill('SIGKILL') } catch {}
  for (const rel of created) fs.rmSync(path.join(ROOT, rel), { recursive: true, force: true })
  const still = []
  for (const p of [PORT, DS_PORT]) if (await listening(p)) still.push(p)
  console.log('after stop: ' + (still.length ? 'STILL LISTENING ' + still.join(',') : 'ports clear'))
  const left = created.filter(rel => fs.existsSync(path.join(ROOT, rel)))
  console.log('temp files left: ' + (left.length ? left.join(',') : 'none'))
  console.log(failed ? 'FAILED ' + failed : 'ALL PASSED')
  process.exit(failed ? 1 : 0)
})
