#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let failed = 0
function check(name, cond, detail='') {
  if (cond) console.log('OK  ' + name)
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

const src = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8')
const emo = fs.readFileSync(path.join(ROOT, 'lib/emotion.mjs'), 'utf8')
const sc = fs.readFileSync(path.join(ROOT, 'tools/showcase.mjs'), 'utf8')

check('style-no-demo', !src.includes('学语气，别抄内容'))
check('style-no-recent-quotes', !src.includes('别原句复述') && !src.includes('学语气，别抄内容'))
check('style-occasion-fn', src.includes('function occasionVarietyHint'))
check('style-occasion-wired', src.includes('VARIETY-OCC'))
check('style-voicebank', !src.includes('学这个语气，别照抄'))
check('pending-count', src.includes('pendingAskDelivered = Number(n) > 0'))
check('sendBubbles-return-sent', src.includes('return sent') && src.includes('async function sendBubbles'))
check('sendToCore-return-sent', src.includes('async function sendToCore') && /return sent\r?\n}/.test(src))
check('night-archive-fn', src.includes('function readDayChatRaw'))
check('night-other-fn', src.includes('function nightSummaryMentionsOther'))
check('night-attr-guard', src.includes('nightSummaryMentionsOther(raw, nightWho)'))
check('emotion-heartache-mask', emo.includes('saidForPain'))
check('showcase-statsFromLines', sc.includes('function statsFromLines'))
check('showcase-allowPublicVoice', sc.includes('function allowPublicVoice'))
check('showcase-week-adminView', sc.includes('weekTrend(14, adminView)'))

if (failed) { console.log('FAILED ' + failed); process.exit(1) }
console.log('ALL PASSED')
