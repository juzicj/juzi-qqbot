#!/usr/bin/env node
import {
  hourHistogramFromChatLines,
  pickWeightedHour,
  nextFireFromHistory,
  rememberPendingAsk,
  takePendingAsk,
  createPendingAskState,
  promisedAskSnippets,
} from '../lib/proactive-schedule.mjs'

let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK  ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

const lines = [
  { time: '09:10:00' }, { time: '09:20:00' }, { time: '09:30:00' },
  { time: '21:00:00' }, { time: '21:15:00' },
  { time: '10:00:00' },
]
const hist = hourHistogramFromChatLines(lines)
check('直方图 9 点=3', hist[9] === 3, String(hist[9]))
check('直方图 21 点=2', hist[21] === 2)

const h = pickWeightedHour(hist, { activeFrom: 9, activeTo: 23, random: () => 0.01 })
check('有数据时能抽到小时', h != null && h >= 9 && h < 23, String(h))

const empty = nextFireFromHistory({
  now: Date.parse('2026-12-19T12:00:00+08:00'),
  minMinutes: 90,
  maxMinutes: 180,
  hist: null,
  random: () => 0.5,
})
check('无数据回退 uniform-fallback', empty.mode === 'uniform-fallback')
check('无数据间隔不低于 minMinutes', empty.at - Date.parse('2026-12-19T12:00:00+08:00') >= 90 * 60_000)

const weighted = nextFireFromHistory({
  now: Date.parse('2026-12-19T08:00:00+08:00'),
  minMinutes: 90,
  maxMinutes: 180,
  hist,
  activeFrom: 9,
  activeTo: 23,
  random: () => 0.0,
})
check('有数据 mode 为 history-weighted 或因保守变成更晚', weighted.mode === 'history-weighted' || weighted.at > empty.at - 1)
// 保守：不比均匀更勤
const uni = nextFireFromHistory({
  now: Date.parse('2026-12-19T08:00:00+08:00'),
  minMinutes: 90,
  maxMinutes: 180,
  hist: null,
  random: () => 0.0,
})
check('历史调度不早于同等随机下的均匀下限', weighted.at >= uni.at, String(weighted.at) + ' vs ' + String(uni.at))

let st = createPendingAskState()
st = rememberPendingAsk(st, { target: '1001', text: '面试准备到哪步了' })
st = rememberPendingAsk(st, { target: '1001', text: '面试准备到哪步了' }) // dup
check('同一目标同一事不重复登记', st.items.length === 1, String(st.items.length))
st = rememberPendingAsk(st, { target: '1002', text: '面试准备到哪步了' })
check('不同目标可分别登记', st.items.length === 2)

const t1 = takePendingAsk(st, { target: '1001', mark: true })
st = t1.state
check('取出待问', !!t1.item)
const t2 = takePendingAsk(st, { target: '1001', mark: true })
check('同一目标不重复取', !t2.item)


// 历史落点若早于保守间隔，应顺延到之后的同一小时，而不是改到别的钟点
const fixedNow = new Date('2026-12-19T10:00:00+08:00').getTime()
const hourHist = Array.from({ length: 24 }, () => 0)
hourHist[21] = 10
const planned = nextFireFromHistory({
  now: fixedNow,
  minMinutes: 120,
  maxMinutes: 120,
  hist: hourHist,
  activeFrom: 0,
  activeTo: 24,
  random: () => 0,
})
const plannedHour = new Date(planned.at).getHours()
check('历史调度落在抽中的小时', planned.mode === 'history-weighted' && plannedHour === 21, `${planned.mode} ${plannedHour} ${new Date(planned.at).toISOString()}`)
check('历史调度不早于保守间隔', planned.at >= fixedNow + 120 * 60_000, String(planned.at - fixedNow))

const promised = promisedAskSnippets('嗯，我回头问你面试准备到哪了。今天先不说这个。')
check('她说明之后再问时能记下片段', promised.some(x => x.includes('回头问你面试')), JSON.stringify(promised))
const nowAsk = promisedAskSnippets('面试准备到哪了？')
check('当前正在问的句子不记成待问', nowAsk.length === 0, JSON.stringify(nowAsk))

if (failed) { console.log('FAILED ' + failed); process.exit(1) }
console.log('ALL PASSED')
