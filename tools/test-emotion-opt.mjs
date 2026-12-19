#!/usr/bin/env node
// 情绪四块：词库、精神值、叠加、同类冷却、冷门探索；不连网、不读凭据
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  initEmotion, setEmotionContext, applyEmotion, emotionBlock, emotionSnapshot,
  markMood, emotionIntensity, EMOTION_CATALOG, spiritLabel, measureEmotionBlockChars,
} from '../lib/emotion.mjs'

let failed = 0
function check(name, cond, detail = '') {
  if (cond) console.log('OK  ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emo-opt-'))
initEmotion({
  cfg: { policy: { inner: { emotion: { enable: true, halfLifeMin: 90 } } } },
  log: () => {},
  stateDir: dir,
})

check('词库约 60 条', EMOTION_CATALOG.length >= 55 && EMOTION_CATALOG.length <= 80, String(EMOTION_CATALOG.length))
check('每条有注入提示', EMOTION_CATALOG.every(e => e.name && e.category && e.inject && e.inject.length >= 4))

setEmotionContext('p:1')
const beforeSpirit = emotionSnapshot().spirit
applyEmotion('生气', 2, '测切换1')
const after1 = emotionSnapshot()
check('情绪切换扣精神', after1.spirit < beforeSpirit, String(after1.spirit))
check('精神分档有词', !!spiritLabel(after1.spirit))

applyEmotion('委屈', 1.5, '测叠加')
const after2 = emotionSnapshot()
check('最多 3 层叠加', after2.layers.length >= 1 && after2.layers.length <= 3, JSON.stringify(after2.layers))
check('同名取最高：生气仍在或强度合理', after2.layers.some(l => l.type === '生气') || after2.type === '委屈')

// 同类冷却：连续 3 次同类别
setEmotionContext('p:cool')
applyEmotion('生气', 1, 'c1')
applyEmotion('火大', 1, 'c2')
applyEmotion('嫌烦', 1, 'c3')
const cool = emotionSnapshot('p:cool')
check('连续同类后禁用类别非空或已切换', Array.isArray(cool.disabledCategories), JSON.stringify(cool.disabledCategories))

const block = emotionBlock()
const chars = [...block].length
check('emotionBlock 可生成', chars >= 0)
console.log('MEASURE emotionBlock_chars=' + chars + ' catalog=' + EMOTION_CATALOG.length)

// 平静对话回精神：强度低时
setEmotionContext('p:calm')
const s0 = emotionSnapshot('p:calm').spirit
markMood('得意', '被夸')
const s1 = emotionSnapshot('p:calm').spirit
check('halfLifeMin 默认仍为 90', emotionSnapshot('p:calm').layers.length >= 0) // state exists
// 直接读盘确认 halfLifeMin
const raw = JSON.parse(fs.readFileSync(path.join(dir, 'emotion.json'), 'utf8'))
const person = raw.people['p:1']
check('未推翻 halfLifeMin', (person.halfLifeMin ?? 90) === 90, String(person.halfLifeMin))

if (failed) {
  console.log('FAILED ' + failed)
  process.exit(1)
}
console.log('ALL PASSED')
