#!/usr/bin/env node
// 2026-12-19 续改的本地规则检查：情绪内容映射、同类冷却、待问说法与标记。不连网、不读凭据。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  initEmotion, setEmotionContext, updateEmotionFromMessage, applyEmotion, emotionSnapshot, categoryOf,
} from '../lib/emotion.mjs'
import {
  promisedAskSnippets, createPendingAskState, rememberPendingAsk, takePendingAsk, markPendingAskDone,
} from '../lib/proactive-schedule.mjs'

let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK  ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'followup-'))
initEmotion({
  cfg: { policy: { inner: { emotion: { enable: true, halfLifeMin: 90 } } } },
  log: () => {},
  stateDir: dir,
})

// 内容 → 情绪：不同内容应落到不同的具体情绪
const cases = [
  ['今天好累啊', '疲惫'], ['我好困', '困倦'], ['哈哈哈笑死', '开心'],
  ['我有点紧张，明天要面试', '紧张'], ['好久没聊了', '想他'], ['为什么会这样呢', '好奇'],
  ['我一个人在宿舍', '孤单'], ['太棒了成功了', '兴奋'], ['好期待周末', '期待'],
  ['算了想开了', '释然'], ['无语了真离谱', '无语'], ['担心明天结果', '担心'],
  ['无聊', '淡淡'], ['脑子昏沉', '昏沉'], ['想起以前真感慨', '感慨'],
  ['你记得吗上次说的那个', '惦记'], ['来不及了赶紧', '着急'], ['社死了', '幸灾乐祸'],
  ['有点害羞', '害羞'], ['羡慕别人都有', '酸涩'], ['陪我聊会儿别走', '粘人'],
]
const landed = new Set()
let hitCount = 0
cases.forEach(([msg, want], i) => {
  const key = 'c:' + i
  setEmotionContext(key)
  updateEmotionFromMessage(msg, { isGroup: false, idleMin: 1 })
  const names = emotionSnapshot(key).layers.map(l => l.type)
  names.forEach(n => landed.add(n))
  if (names.includes(want)) hitCount++
  else console.log('  miss', msg, '期望', want, '实际', JSON.stringify(names))
})
check('内容映射：样例命中期望情绪', hitCount === cases.length, `${hitCount}/${cases.length}`)
check('内容映射：落到的不同情绪多于原来的 8 种', landed.size > 8, String(landed.size))
console.log('MEASURE content_moods_distinct=' + landed.size + ' ' + [...landed].join(','))

// 原有触发仍在
setEmotionContext('old:1')
updateEmotionFromMessage('随便', { isGroup: false, idleMin: 1 })
check('原有触发仍在：随便 → 嫌烦', emotionSnapshot('old:1').layers.some(l => l.type === '嫌烦'), JSON.stringify(emotionSnapshot('old:1').layers))

// 心疼 vs 疼：带「心疼」应落到心疼；真说疼仍先收住
setEmotionContext('pain:heart')
updateEmotionFromMessage('好可怜，我心疼他', { isGroup: false, idleMin: 1 })
check('心疼：内容落到心疼', emotionSnapshot('pain:heart').layers.some(l => l.type === '心疼'), JSON.stringify(emotionSnapshot('pain:heart').layers))
setEmotionContext('pain:body')
applyEmotion('生气', 3, '先拉高')
updateEmotionFromMessage('我头疼得厉害', { isGroup: false, idleMin: 1 })
const bodySnap = emotionSnapshot('pain:body')
// 走「状态不好先收住」分支（cause 会改）；层叠同名取最高时强度可能仍高于 2，这是原有语义
check('真疼：触发状态不好收住分支', /状态不好|先不闹/.test(String(bodySnap.cause || '') + JSON.stringify(bodySnap.layers)), JSON.stringify(bodySnap))
check('真疼：不应误落成心疼', !bodySnap.layers.some(l => l.type === '心疼'), JSON.stringify(bodySnap.layers))

// 同类冷却
setEmotionContext('p:cool')
applyEmotion('生气', 1, 'c1')
applyEmotion('火大', 1, 'c2')
const beforeThird = emotionSnapshot('p:cool')
check('连续 2 轮同类时还不禁用', !(beforeThird.disabledCategories || []).includes('生气'), JSON.stringify(beforeThird.disabledCategories))
applyEmotion('嫌烦', 1, 'c3')
const cool = emotionSnapshot('p:cool')
check('连续同类后禁用类别非空或已切换', Array.isArray(cool.disabledCategories), JSON.stringify(cool.disabledCategories))
check('连续 3 轮同一主导类别后确实禁用该类', (cool.disabledCategories || []).includes('生气'), JSON.stringify(cool.disabledCategories))
applyEmotion('生气', 1, 'c4')
const after = emotionSnapshot('p:cool')
const lastHist = after && JSON.parse(fs.readFileSync(path.join(dir, 'emotion.json'), 'utf8')).people['p:cool'].history.slice(-1)[0]
check('冷却后下一次同类会换走（不再落在生气类）', lastHist && categoryOf(lastHist.type) !== '生气', JSON.stringify(lastHist))
check('换走后不立刻继续禁用同一类', !(after.disabledCategories || []).includes('生气'), JSON.stringify(after.disabledCategories))

// 待问
check('放宽：回头我再问问你…能记下', promisedAskSnippets('回头我再问问你考试怎么样。').length === 1)
check('放宽：有空问问你…能记下', promisedAskSnippets('有空问问你那个项目').length === 1)
check('原有：她说明之后再问时能记下片段', promisedAskSnippets('嗯，我回头问你面试准备到哪了。今天先不说这个。').some(x => x.includes('回头问你面试')))
check('当前正在问的句子不记成待问', promisedAskSnippets('面试准备到哪了？').length === 0)
check('当前正在问的句子不记成待问：我想问你件事', promisedAskSnippets('我想问你件事').length === 0)
check('让对方来问的不记：明天你问我就行', promisedAskSnippets('明天你问我就行').length === 0)

let st = createPendingAskState()
st = rememberPendingAsk(st, { target: '1001', text: '面试准备到哪了' })
const peek = takePendingAsk(st, { target: '1001', mark: false })
check('预览不标记：取出后仍在队列', !!peek.item && peek.state.items.length === 1 && peek.state.askedKeys.length === 0)
const again = takePendingAsk(peek.state, { target: '1001', mark: false })
check('发送失败不标记：下次还能取到同一件', !!again.item && again.item.key === peek.item.key)
const done = markPendingAskDone(again.state, again.item)
check('发送成功后标记：移出队列并记入已问', done.items.length === 0 && done.askedKeys.includes(peek.item.key))
check('标记后同一目标不重复取', !takePendingAsk(done, { target: '1001', mark: false }).item)

if (failed) { console.log('FAILED ' + failed); process.exit(1) }
console.log('ALL PASSED')
