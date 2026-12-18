// test/persona-rules.test.mjs —— 人格规则集的单元测试
// 2026-12-19
//
// 跑法：node --test "test/*.test.mjs"
// 零依赖：只用 node: 内置的 node:test + node:assert

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseReply, judgeBubble, judgeGroup, summarize, countSentences, BUBBLE_RULES, GROUP_RULES } from '../tools/persona-rules.mjs'

const OWNER = '2075882909'
const ctx = { who: OWNER, owner: OWNER, addressee: OWNER, prompt: '' }

/** 判一条气泡某条规则过不过。 */
function check(body, ruleId, over = {}) {
  const p = parseReply(body)
  const j = judgeBubble(p, { ...ctx, ...over })
  const d = j.find((x) => x.id === ruleId)
  assert.ok(d, '规则 ' + ruleId + ' 不存在')
  return d.pass
}

test('规则集：每条规则都有出处和说明', () => {
  for (const r of [...BUBBLE_RULES, ...GROUP_RULES]) {
    assert.ok(r.src && /AGENTS\.md/.test(r.src), r.id + ' 缺出处')
    assert.ok(r.desc && r.desc.length > 4, r.id + ' 缺说明')
    assert.ok(r.kind === 'hard' || r.kind === 'soft', r.id + ' kind 不对')
  }
})

test('句数：只按句末标点断，省略号不算断句', () => {
  assert.equal(countSentences('一句话。'), 1)
  assert.equal(countSentences('一句。两句。'), 2)
  assert.equal(countSentences('……说真的 骂完别往心里去'), 1)
  assert.equal(countSentences('一个问题？'), 1)
})

test('客服腔：一律禁', () => {
  for (const t of ['希望对你有帮助', '我理解你的感受', '建议你可以早点睡', '首先', '其次', '总的来说', '值得注意的是']) {
    assert.equal(check(t, 'no-customer-service-phrases'), false, t + ' 应判违例')
  }
})

test('客服腔：正常汉语里的「最后」不算', () => {
  assert.equal(check('你昨晚最后几点睡的', 'no-customer-service-phrases'), true)
  assert.equal(check('最后，这样吧', 'no-customer-service-phrases'), false)
})

test('禁称呼：主人在也不许叫', () => {
  for (const t of ['主人', '少爷', '大大']) {
    assert.equal(check(t, 'no-master-title'), false, t + ' 应判违例')
  }
})

test('叫爸：只有机主能叫', () => {
  assert.equal(check('爸，早点睡', 'no-fake-dad'), true, '对机主可以叫爸')
  assert.equal(check('爸', 'no-fake-dad', { who: '1191188729', addressee: '1191188729' }), false, '对别人叫爸应违例')
  assert.equal(check('你爸', 'no-fake-dad', { who: '1191188729', addressee: '1191188729' }), true, '「你爸」是陈述对方的父亲，不算当面叫爸')
})

test('叫爸：第三人称提到真爸不算', () => {
  for (const t of ['我爸不让我和你讲话', '刚被爸叫了声', '去爸面前念一遍', '爸爸的爸爸']) {
    assert.equal(check(t, 'no-fake-dad', { who: '1191188729', addressee: '1191188729' }), true, t + ' 不该判违例')
  }
})

test('开场白：带正文的禁用词算违例', () => {
  for (const t of ['在。你这句「在吗」', '干嘛呀', '等下，正炒着菜呢', '在忙']) {
    assert.equal(check(t, 'no-lame-opener'), false, t + ' 应判违例')
  }
})

test('开场白：光秃秃一个「？」是纯应答，不算', () => {
  for (const t of ['？', '嗯？', '啊？']) {
    assert.equal(check(t, 'no-lame-opener'), true, t + ' 算纯应答')
  }
})

test('开场白：「在+动词」是正文，不是确认连上', () => {
  for (const t of ['在看鱼缸里那根充电线', '在想今天数鱼数到哪了', '在算这个月的账']) {
    assert.equal(check(t, 'no-lame-opener'), true, t + ' 不该判违例')
  }
})

test('开场白：被问「在吗」时回「在」是违例', () => {
  const p = parseReply('在')
  const j = judgeBubble(p, { ...ctx, prompt: '在吗' })
  const d = j.find((x) => x.id === 'no-lame-opener')
  assert.equal(d.pass, false, '被问在吗回「在」应判违例')
})

test('一句一气泡：一个气泡塞两句算违例', () => {
  assert.equal(check('一句话。另一句话。', 'one-sentence-per-bubble'), false)
  assert.equal(check('一句话。', 'one-sentence-per-bubble'), true)
  assert.equal(check('一句话 ⏎ 另一句话', 'one-sentence-per-bubble'), true, '⏎ 分行算两条气泡')
})

test('语音长度：超 40 字算违例', () => {
  const short = '[语音] ' + '啊'.repeat(30)
  const long = '[语音] ' + '啊'.repeat(50)
  assert.equal(check(short, 'voice-length'), true)
  assert.equal(check(long, 'voice-length'), false)
})

test('轮次级：一轮最多一个问句', () => {
  const g1 = { bubbles: [], questionCount: 1, opinionCount: 0 }
  const g2 = { bubbles: [], questionCount: 2, opinionCount: 0 }
  assert.equal(judgeGroup(g1, ctx).find((x) => x.id === 'max-one-question').pass, true)
  assert.equal(judgeGroup(g2, ctx).find((x) => x.id === 'max-one-question').pass, false)
})

test('轮次级：一轮最多三条', () => {
  const mk = (n) => ({ bubbles: new Array(n).fill({}), questionCount: 0, opinionCount: 0 })
  assert.equal(judgeGroup(mk(3), ctx).find((x) => x.id === 'max-three-bubbles').pass, true)
  assert.equal(judgeGroup(mk(4), ctx).find((x) => x.id === 'max-three-bubbles').pass, false)
})

test('轮次级：最多两条有态度的完整句子', () => {
  const mk = (n) => ({ bubbles: new Array(n).fill({}), questionCount: 0, opinionCount: n })
  assert.equal(judgeGroup(mk(2), ctx).find((x) => x.id === 'max-two-with-opinion').pass, true)
  assert.equal(judgeGroup(mk(3), ctx).find((x) => x.id === 'max-two-with-opinion').pass, false)
})

test('汇总：硬规则全过才算满分', () => {
  const p = parseReply('在忙')
  const sum = summarize(judgeBubble(p, ctx))
  assert.equal(sum.hardTotal > 0, true)
  assert.equal(sum.replyScore, sum.hardPass / sum.hardTotal)
  assert.ok(sum.replyScore < 1, '「在忙」应扣分')
})

test('解析：日志里的 ⏎ 还原成换行，~~~ 分段标记剔除', () => {
  const p = parseReply('啊？ ⏎ 我也爱你啊。 ⏎ ~~~ ⏎ 不是，你突然说这个……')
  assert.deepEqual(p.lines, ['啊？', '我也爱你啊。', '不是，你突然说这个……'])
})

test('解析：媒体标记不混进正文', () => {
  const p = parseReply('[语音] 晚安。')
  assert.equal(p.text, '晚安。')
  assert.equal(p.hasVoice, true)
  assert.equal(p.voiceText, '晚安。')
  const q = parseReply('[图] 表情 嘲讽·呵')
  assert.equal(q.text, '')
  assert.equal(q.hasSticker, true)
})
