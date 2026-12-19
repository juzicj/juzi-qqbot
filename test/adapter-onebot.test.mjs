// test/adapter-onebot.test.mjs —— QQ 适配器（第 4 步）
// 用本机回环上的假 OneBot 服务，对比搬迁前后的请求与结果。不连 QQ。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'

import { createOneBotQQAdapter } from '../adapters/onebot-qq.mjs'

let server, base, seen = []
before(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization ?? '', body })
      const action = req.url.slice(1)
      if (action === 'fail') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ retcode: 100, message: 'nope' })); return }
      if (action === 'risk') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ retcode: 200, message: '安全风险' })); return }
      if (action === 'http500') { res.writeHead(500); res.end('oops'); return }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ retcode: 0, data: { ok: action } }))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  base = 'http://127.0.0.1:' + server.address().port
})
after(() => server.close())

function mk(token = '') {
  const risks = []
  const a = createOneBotQQAdapter({ getOnebot: () => ({ apiBase: base, token }), muteForRisk: (t) => risks.push(t) })
  return { a, risks }
}

test('适配器：成功时返回响应体，带 token 时加 Authorization', async () => {
  seen = []
  const { a } = mk('tok')
  const r = await a.call('send_private_msg', { user_id: 1, message: 'hi' })
  assert.deepEqual(r, { retcode: 0, data: { ok: 'send_private_msg' } })
  assert.equal(seen[0].url, '/send_private_msg')
  assert.equal(seen[0].auth, 'Bearer tok')
  assert.equal(seen[0].body, JSON.stringify({ user_id: 1, message: 'hi' }))
})

test('适配器：没有 token 时不加 Authorization', async () => {
  seen = []
  const { a } = mk('')
  await a.call('get_group_member_list', { group_id: 2 })
  assert.equal(seen[0].auth, '')
})

test('适配器：retcode 非 0 抛出原来的错误文字', async () => {
  const { a } = mk()
  await assert.rejects(a.call('fail', {}), (e) => e.message === 'onebot fail 失败: HTTP 200 {"retcode":100,"message":"nope"}')
})

test('适配器：HTTP 500 抛错', async () => {
  const { a } = mk()
  await assert.rejects(a.call('http500', {}), /onebot http500 失败: HTTP 500/)
})

test('适配器：命中风控时调用 muteForRisk，并照样抛错', async () => {
  const { a, risks } = mk()
  await assert.rejects(a.call('risk', {}), /失败/)
  assert.deepEqual(risks, ['安全风险'])
})

test('适配器：send_text 按私聊 / 群聊选动作，参数与 bridge 原来一致', async () => {
  seen = []
  const { a } = mk()
  await a.send_text({ type: 'private', userId: '12' }, '你好')
  await a.send_text({ type: 'group', groupId: '34' }, '大家好')
  await a.get_group_member_list('34')
  assert.deepEqual(seen.map(s => s.url), ['/send_private_msg', '/send_group_msg', '/get_group_member_list'])
  assert.equal(seen[0].body, JSON.stringify({ user_id: 12, message: '你好', auto_escape: true }))
  assert.equal(seen[1].body, JSON.stringify({ group_id: 34, message: '大家好', auto_escape: true }))
})

test('适配器：bridge 里的 onebotCore 只转调适配器，平台仍是 qq', () => {
  const b = fs.readFileSync(new URL('../bridge.mjs', import.meta.url), 'utf8')
  assert.match(b, /async function onebotCore\(action, payload\) \{\r?\n  return qqAdapter\.call\(action, payload\)/)
  assert.equal(b.includes('cfg.onebot.apiBase}/${action}'), false)
  const { a } = mk()
  assert.equal(a.platform, 'qq')
})
