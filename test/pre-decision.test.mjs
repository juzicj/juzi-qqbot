// test/pre-decision.test.mjs —— 生成前决策层（第 3 步，本地规则）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { decideBeforeReply, decisionBlock } from '../lib/pre-decision.mjs'

test('决策：问句正常回', () => {
  assert.equal(decideBeforeReply({ text: '在吗？' }).act, 'reply')
})

test('决策：危机必须回，即使只有语气也一样', () => {
  assert.equal(decideBeforeReply({ text: '我不想活了' }).act, 'reply')
})

test('决策：纯语气词 / 哈哈可以不接', () => {
  assert.equal(decideBeforeReply({ text: '哈哈' }).act, 'ignore')
  assert.equal(decideBeforeReply({ text: '嗯' }).act, 'ignore')
})

test('决策：一两个字或没精神时只回短的', () => {
  assert.equal(decideBeforeReply({ text: '好耶' }).act, 'short')
  assert.equal(decideBeforeReply({ text: '今天去吃了火锅，味道一般般', vitality: 0.3 }).act, 'short')
})

test('决策：输出结构固定，指令写明这一轮怎么接', () => {
  for (const t of ['在吗？', '哈哈', '好耶', '随便聊聊今天']) {
    const d = decideBeforeReply({ text: t })
    assert.ok(['reply', 'ignore', 'short'].includes(d.act))
    assert.equal(typeof d.reason, 'string')
    assert.match(decisionBlock(d), /生成前决策/)
  }
})

test('决策：bridge 在生成之前把决策拼进 task', () => {
  const b = fs.readFileSync(new URL('../bridge.mjs', import.meta.url), 'utf8')
  const d = b.indexOf('task += \'\\n\\n\' + decisionBlock(decision)')
  const g = b.indexOf('result = await runReply(task, key, sessionId, visionFiles)')
  assert.ok(d > 0, '找不到决策拼接')
  assert.ok(g > d, '决策必须在生成之前')
})
