#!/usr/bin/env node
import {
  selectMemoryItems,
  filterMemoryItemsByAudience,
  keepMemoryItemForAudience,
  formatMemoryLines,
} from '../lib/memory-retrieve.mjs'

let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK  ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

check('无归属条目对任何人可见', keepMemoryItemForAudience('共享的晚饭', '1002'))
check('有归属且匹配可见', keepMemoryItemForAudience({ text: '只告诉A', uid: '1001' }, '1001'))
check('有归属且不匹配隐藏', !keepMemoryItemForAudience({ text: '只告诉A', uid: '1001' }, '1002'))

const cold = [
  '共享冷记忆夜灯',
  { text: 'A的秘密面试', uid: '1001' },
  { text: 'B的秘密猫', uid: '1002' },
]
const forB = filterMemoryItemsByAudience(cold, '1002')
check('B 看不到 A 的秘密', !forB.some(x => String(x.text || x).includes('面试')))
check('B 看得到共享', forB.some(x => String(x.text || x).includes('夜灯')))
check('B 看得到自己的', forB.some(x => String(x.text || x).includes('猫')))

const today = '2026-12-01'
const selB = selectMemoryItems({
  query: '面试怎么样了',
  today,
  yesterday: '2026-11-30',
  hot: {
    [today]: [
      { text: 'A说面试过了', uid: '1001' },
      '大家一起吃了饭',
    ],
  },
  warm: { '2026-11-20': '共享的温记忆键帽' },
  cold,
  audienceUid: '1002',
  aliasGroups: [],
})
const packed = formatMemoryLines(selB).join('\n')
check('检索时 B 不因无归属共享被误藏', /饭|键帽|夜灯/.test(packed) || selB.hot.some(x => /饭/.test(x.text)) || selB.warm.some(x => /键帽/.test(x.text)) || selB.cold.some(x => /夜灯/.test(x.text)), packed.slice(0, 200))
check('检索时 B 不应召回仅属 A 的秘密', !/A说面试|A的秘密面试/.test(packed), packed.slice(0, 200))

// 无 audienceUid 时行为与旧一致：不因隔离丢共享
const selAll = selectMemoryItems({
  query: '夜灯',
  today,
  yesterday: '2026-11-30',
  hot: { [today]: ['夜灯还亮着'] },
  warm: {},
  cold: ['很久以前的夜灯'],
})
check('无 audience 时仍能召回', formatMemoryLines(selAll).join('').includes('夜灯') || selAll.hot.length + selAll.cold.length > 0)


// 新写入的纯字符串，靠旁路归属表隔离；没有记录的旧字符串仍保留
const side = selectMemoryItems({
  query: '面试怎么样了',
  today,
  yesterday: '2026-11-30',
  hot: { [today]: ['A私下说面试没过', '大家一起吃了饭'] },
  warm: {},
  cold: [],
  audienceUid: '1002',
  audienceByText: { 'A私下说面试没过': '1001' },
  aliasGroups: [],
})
const sidePacked = formatMemoryLines(side).join('\n')
check('旁路归属：B 不应召回只属于 A 的字符串', !/面试没过/.test(sidePacked), sidePacked.slice(0, 200))
check('旁路归属：无记录的共享字符串仍保留', keepMemoryItemForAudience('大家一起吃了饭', '1002', { 'A私下说面试没过': '1001' }))
check('旁路归属：同一句对应不同人时保守保留', keepMemoryItemForAudience('共同的事', '1002', { '共同的事': null }))
check('旁路归属：本人仍能看到自己的字符串', keepMemoryItemForAudience('A私下说面试没过', '1001', { 'A私下说面试没过': '1001' }))

if (failed) { console.log('FAILED ' + failed); process.exit(1) }
console.log('ALL PASSED')
