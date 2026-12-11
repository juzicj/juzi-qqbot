#!/usr/bin/env node
// 大肥鱼 · 公网展示页
// 2026-12-10
//
// 做什么：一个只读的网页，让外人能看见她今天在干什么、心情怎么样、最近聊了什么。
//
// 为什么单独写一个服务，不往 bridge.mjs 里塞：
//   bridge 是核心，碰它风险大（改一行就可能影响她跟你的对话）。
//   这里是纯展示，读的都是现成的文件（聊天日志 / 情绪状态），
//   不写任何状态、不调用模型、不碰 OneBot。挂了也不影响她聊天。
//
// 安全边界（这个文件只做这三件事）：
//   1. 展示用的接口一律只读，且只暴露脱敏后的内容。
//   2. 写操作（让她主动说话 / 在网页里跟她对话）需要口令，口令从环境变量读，不写进文件。
//      网页对话走 DeepSeek 裸 API，花的是机主的钱，所以带口令 + 分钟/每日限额；
//      它的记录单独存 logs/web/，不写进 bridge 的 chat 日志（不冒充 QQ 记录）。
//   3. 聊天记录里出现「语音 / 表情 / 图片」标记时只显示标记本身，
//      不把真实文件路径暴露出去。

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import crypto from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url))
const BG_DIR = path.join(TOOLS_DIR, 'bg')
const LOG_DIR = path.join(ROOT, 'logs')
const ARCHIVE_DIR = path.join(LOG_DIR, 'archive')
const STATE_DIR = path.join(ROOT, 'state')
const VOICE_DIR = path.join(ROOT, 'voice-cache')

/**
 * 语音缓存的键。必须和 lib/voice.mjs 的 voiceCacheKey 一字不差，
 * 否则算出来的文件名对不上，历史语音全变哑巴。
 *
 * 原始规则：sha1([text.trim(), mode, instruction, scale, refAudio].join('|')).slice(0,20)
 * 语音发送用的 mode 是 'say'。配置只在启动时读一次，改了配置要重启本服务。
 */
const VOICE_CFG = readJson(path.join(ROOT, 'config.json'), {})?.voice?.breeze || null

function voiceKey(text) {
  if (!VOICE_CFG) return ''
  const b = VOICE_CFG
  const raw = [String(text).trim(), 'say', b.instruction, b.cfgScale, String(b.refAudio)].join('|')
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20)
}

// 缓存文件在不在查一次就记住，省得每 10 秒轮询都去 stat 一遍
const voiceExistsCache = new Map()
function voiceFileExists(key) {
  if (!key) return false
  if (voiceExistsCache.has(key)) return voiceExistsCache.get(key)
  let ok = false
  try { ok = fs.statSync(path.join(VOICE_DIR, key + '.mp3')).isFile() } catch { ok = false }
  voiceExistsCache.set(key, ok)
  return ok
}

/**
 * 语音时长（秒）。用 ffprobe 量一次就记住。
 *
 * 前端用 <audio> 的 duration 也行，但无头浏览器/部分手机拿不到元数据，
 * 时长会一直是「语音」两个字。这里直接量，稳定。
 */
const voiceDurCache = new Map()
/** file：磁盘路径；Buffer：内存里的 mp3，走 stdin，不落盘 */
function mp3Duration(src) {
  // ffprobe 从 stdin（pipe:0 / -）读 mp3 一律回 N/A（2026-12-11 实测），
  // 所以合成出来的 buffer 只能先落临时文件再量，量完立刻删——不进 logs
  if (Buffer.isBuffer(src)) {
    const tmp = path.join(os.tmpdir(), 'wvd-' + process.pid + '-' + crypto.randomBytes(4).toString('hex') + '.mp3')
    try {
      fs.writeFileSync(tmp, src)
      return mp3Duration(tmp)
    } catch {
      return 0
    } finally {
      try { fs.unlinkSync(tmp) } catch { /* 删不掉就算了，/tmp 自己会清 */ }
    }
  }
  const args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0']
  try {
    const out = execFileSync('ffprobe', args.concat([src]), { encoding: 'utf8', timeout: 3000 })
    return Math.round(Number(String(out).trim()) || 0)
  } catch {
    return 0
  }
}

function voiceDuration(key) {
  if (!key) return 0
  if (voiceDurCache.has(key)) return voiceDurCache.get(key)
  const sec = mp3Duration(VOICE_DIR + '/' + key + '.mp3')
  voiceDurCache.set(key, sec)
  return sec
}
const PORT = Number(process.env.SHOWCASE_PORT || 8080)
const HOST = process.env.SHOWCASE_HOST || '0.0.0.0'
const BRIDGE = 'http://127.0.0.1:15500'
const ADMIN_TOKEN = process.env.SHOWCASE_TOKEN || ''

// 她的机主。写操作的收件人固定成这个人，不接受客户端指定。
// 仓库里只放占位号；部署时用 SHOWCASE_OWNER 注入真实机主 QQ（不进代码库）。
const OWNER_QQ = process.env.SHOWCASE_OWNER || '1000000001'

// 展示页最多给看多少条聊天记录
const MAX_LINES = 200

/* ------------------------------------------------------------------ 网页对话
 * 在网页里直接跟她聊：走 DeepSeek 裸 API，和 QQ 那条路用同一份人设
 * （workspace/AGENTS.md）。
 *
 * 为什么不用 bridge 的 /say：那条会把消息真的发到 QQ 上（手机震一下），
 * 网页里想安静地聊几句就太吵了。这条路她能说话，但不惊动 QQ。
 *
 * 2026-12-11 · 改成纯展示：
 *   · 打开就能聊，不要口令（口令只留给「让她在 QQ 里说话」那个危险按钮）；
 *   · **一个字都不落盘**——不读写 logs/web/*.jsonl，对话不进她的记忆、
 *     不进 QQ 记录、也不算进任何统计；轮次、语音、额度全在进程内存里，
 *     重启即忘；
 *   · 不碰 bridge(:15500)、不改 workspace、不写 dsh 的任何状态。
 * 公开的代价是花机主的 token，所以额度还在：每分钟 6 句 / 每天 300 句。
 */
const WEB_PER_MIN = 6
const WEB_PER_DAY = 300
// 全站 300 句是天花板，但一个人不该吃掉全部——每人每天另有小额度。
// 想调不用改代码：SHOWCASE_PER_IP_DAY / SHOWCASE_VOICE_PER_IP_DAY。
const WEB_PER_IP_DAY = Math.max(1, Number(process.env.SHOWCASE_PER_IP_DAY || 30) || 30)
const WEB_VOICE_PER_IP_DAY = Math.max(1, Number(process.env.SHOWCASE_VOICE_PER_IP_DAY || 10) || 10)
// 2026-12-11 展示期：机主说「聊天暂时不要有限制，展示结束再说」。
// 默认放开；想恢复限流有两种办法——服务器上设 SHOWCASE_UNLIMITED=0 重启，
// 或者把这行的默认值 '1' 改回 '0'。
const WEB_UNLIMITED = !/^(0|false|off|no)$/i.test(String(process.env.SHOWCASE_UNLIMITED ?? '1'))
const WEB_TEXT_MAX = 500
const WEB_HISTORY_TURNS = 6
const WEB_MAX_SID = 240
const WEB_VOICE_MAX = 40
// 网页里发语音：录一段传上来，云端听写成文字再走同一条对话链。
// 音频只在 /tmp 里落地几秒（ffmpeg 转码用），转完立刻删；识别结果也不落盘。
const WEB_AUDIO_MAX = 6 * 1024 * 1024
const ASR_CONF = process.env.SHOWCASE_ASR_CONF || '/opt/qqbot/_esp32server/llm_proxy/sf_tts.json'
const ASR_URL = process.env.SHOWCASE_ASR_URL || 'https://api.siliconflow.cn/v1/audio/transcriptions'
const ASR_MODEL = process.env.SHOWCASE_ASR_MODEL || 'FunAudioLLM/SenseVoiceSmall'

/** 进程内暂存（故意不落盘）：轮次按浏览器 sid 分组，语音按内容哈希 */
const WEB_MEM = {
  turns: new Map(),   // sid -> [{dir,text}]，最多 24 条
  voice: new Map(),   // key -> {buf,dur}，最多 40 条
  hits: new Map(),    // ip  -> [ms...]，只留最近 60 秒
  ipDay: new Map(),   // ip  -> {day,n} 一个人今天聊了几句
  voiceDay: new Map(),// ip  -> {day,n} 一个人今天发了几条语音
  day: '',
  dayN: 0,
}
const DS_URL = process.env.SHOWCASE_DS_URL || 'https://api.deepseek.com/chat/completions'
// deepseek-chat 这个别名官方 2026-07-24 已退役，新名是 deepseek-flash（V4.1-Flash）。
const DS_MODEL = process.env.SHOWCASE_DS_MODEL || 'deepseek-flash'

// 展示页自己什么时候起的，体检页要用
const STARTED_AT = Date.now()

function dayKey(d = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function timeKey(d = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** "HH:MM:SS" → 当天第几秒，给限流算时间窗 */
function secOfStr(t) {
  const m = /^(\d\d):(\d\d):(\d\d)$/.exec(String(t))
  if (!m) return 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

/** 时间戳 ±N 秒，只在 00:00:00–23:59:59 里挪 */
function shiftSec(t, delta) {
  const s = Math.max(0, Math.min(86399, secOfStr(t) + delta))
  const p = n => String(n).padStart(2, '0')
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`
}

/* ---------------- 网页对话：读人设、取 key、存记录、问模型 ---------------- */

let _persona = null
/** 人设和 bridge 共用一份，改 AGENTS.md 两边同时生效（本进程启动后缓存）。 */
function personaText() {
  if (_persona !== null) return _persona
  try {
    _persona = fs.readFileSync(path.join(ROOT, 'workspace', 'AGENTS.md'), 'utf8')
  } catch (error) {
    console.log('WARN 读人设失败 ' + error.message)
    _persona = ''
  }
  return _persona
}

let _dsKey = null
function deepseekKey() {
  if (_dsKey) return _dsKey
  // 跟 bridge 一样从 dsh 的凭证里取；不额外存一份，避免两处不同步
  try {
    const cred = fs.readFileSync(path.join(ROOT, 'dsh-home', '.credentials.yaml'), 'utf8')
    const m = /DEEPSEEK_API_KEY:\s*(\S+)/.exec(cred)
    if (m) _dsKey = m[1].trim()
  } catch {}
  return _dsKey
}

/** 网页对话不落盘了：时间线上只保留 QQ 里的真记录，网页里聊的不回流。 */
function readWebChat() {
  return []
}

/** 把一轮对话记进内存（按 sid 分组，只留够上下文用的几条），重启即忘。 */
function rememberTurn(sid, rec) {
  const key = String(sid || 'anon').slice(0, 40)
  let t = WEB_MEM.turns.get(key)
  if (!t) {
    t = []
    WEB_MEM.turns.set(key, t)
    if (WEB_MEM.turns.size > WEB_MAX_SID) WEB_MEM.turns.delete(WEB_MEM.turns.keys().next().value)
  }
  t.push(rec)
  if (t.length > WEB_HISTORY_TURNS * 2) t.splice(0, t.length - WEB_HISTORY_TURNS * 2)
}

function webTurns(sid) {
  return WEB_MEM.turns.get(String(sid || 'anon').slice(0, 40)) || []
}

/** 按 ip 的当日计数（只在内存；跨天自动归零，map 太大时顺手扫掉旧天的） */
function ipDayN(map, ip) {
  const rec = map.get(ip)
  return rec && rec.day === dayKey() ? rec.n : 0
}

function ipDayBump(map, ip) {
  const today = dayKey()
  const rec = map.get(ip)
  if (!rec || rec.day !== today) {
    map.set(ip, { day: today, n: 1 })
    if (map.size > 500) for (const [k, v] of map) if (v.day !== today) map.delete(k)
    return
  }
  rec.n += 1
}

/** 今天说了几句、这个 ip 最近一分钟几句、这个 ip 今天几句（全在内存，重启归零） */
function webQuota(ip) {
  const today = dayKey()
  if (WEB_MEM.day !== today) {
    WEB_MEM.day = today
    WEB_MEM.dayN = 0
    WEB_MEM.hits.clear()
  }
  const now = Date.now()
  const arr = (WEB_MEM.hits.get(ip) || []).filter(t => now - t < 60_000)
  if (arr.length) WEB_MEM.hits.set(ip, arr)
  else WEB_MEM.hits.delete(ip)
  return {
    day: WEB_MEM.dayN,
    lastMin: arr.length,
    ipDay: ipDayN(WEB_MEM.ipDay, ip),
    ipVoice: ipDayN(WEB_MEM.voiceDay, ip),
  }
}

/** 这个人还能聊几句：全站剩的和他自己剩的取小；不限流时返回 -1 给前端显示「不限量」 */
function leftFor(ip) {
  if (WEB_UNLIMITED) return -1
  const all = Math.max(0, WEB_PER_DAY - WEB_MEM.dayN)
  const me = Math.max(0, WEB_PER_IP_DAY - ipDayN(WEB_MEM.ipDay, ip))
  return Math.min(all, me)
}

function webHit(ip) {
  WEB_MEM.dayN += 1
  ipDayBump(WEB_MEM.ipDay, ip)
  const arr = WEB_MEM.hits.get(ip) || []
  arr.push(Date.now())
  WEB_MEM.hits.set(ip, arr)
}

/** 语音听写的 key：直接复用 TTS 代理那份 sf_tts.json，不再多存一份密钥 */
let _asrKey = null
function asrKey() {
  if (_asrKey !== null) return _asrKey
  try {
    _asrKey = String(readJson(ASR_CONF, {}).api_key || '')
  } catch {
    _asrKey = ''
  }
  return _asrKey
}

/**
 * 把浏览器录的那段东西变成一句人话。
 * 浏览器给的是 webm/opus（Safari 是 mp4），先统一转 16k 单声道 mp3，
 * 再交给云端 SenseVoice 听写。临时文件用完即删，磁盘上不留痕。
 */
async function transcribeAudio(buf) {
  const key = asrKey()
  if (!key) throw new Error('这台机器没配语音识别')
  const base = path.join(os.tmpdir(), 'wv-' + crypto.randomBytes(6).toString('hex'))
  const src = base + '.bin'
  const dst = base + '.mp3'
  try {
    fs.writeFileSync(src, buf)
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', src,
      '-ac', '1', '-ar', '16000', '-b:a', '32k', dst,
    ], { timeout: 25_000, stdio: 'ignore' })
    const mp3 = fs.readFileSync(dst)
    if (mp3.length < 800) throw new Error('这段太短了，没听清')
    const fd = new FormData()
    fd.append('model', ASR_MODEL)
    fd.append('file', new Blob([mp3], { type: 'audio/mpeg' }), 'a.mp3')
    const r = await fetch(ASR_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key },
      body: fd,
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) throw new Error('听写出错 ' + r.status)
    const j = await r.json()
    const text = String(j.text || '').replace(/[\s。，、！？~～]+$/g, '').trim()
    return text.slice(0, WEB_TEXT_MAX)
  } finally {
    for (const f of [src, dst]) {
      try { fs.unlinkSync(f) } catch {}
    }
  }
}

/**
 * 一轮对话：查额度 → 问模型 → 合成语音 → 记进内存。
 * 文字和语音走同一个函数，省得两边配额算法跑偏。
 */
async function chatTurn({ text, sid, ip, kind = 'text', dur = 0 }) {
  const q = webQuota(ip)
  if (!WEB_UNLIMITED) {
    if (q.lastMin >= WEB_PER_MIN) {
      return { code: 429, body: { error: '说太快了，一分钟最多 ' + WEB_PER_MIN + ' 句' } }
    }
    if (q.day >= WEB_PER_DAY) {
      return { code: 429, body: { error: '今天全站聊够 ' + WEB_PER_DAY + ' 句了，她歇一会儿，明天再来' } }
    }
    if (q.ipDay >= WEB_PER_IP_DAY) {
      return { code: 429, body: { error: '你一个人今天聊了 ' + WEB_PER_IP_DAY + ' 句，给别人留点，明天接着来' } }
    }
  }
  let reply
  try {
    reply = await askHer(webTurns(sid), text)
  } catch (error) {
    // 失败不留痕：内存里也不写半截，重试时上下文是干净的
    return { code: 502, body: { error: '她这次没说话：' + String(error.message) } }
  }
  const parts = await buildParts(reply)
  webHit(ip)
  rememberTurn(sid, { dir: 'in', text })
  rememberTurn(sid, { dir: 'out', text: reply })
  const tOut = timeKey()
  const tIn = shiftSec(tOut, -1)
  const her = { time: tOut, dir: 'out', text: reply, who: '鱼', kind: 'text', src: 'web' }
  if (parts) her.parts = parts
  return {
    code: 200,
    body: {
      ok: true,
      you: { time: tIn, dir: 'in', text, who: '你', kind, src: 'web', dur },
      her,
      left: leftFor(ip),
    },
  }
}

/** 访客 ip：挂在 nginx 后面时取 x-forwarded-for 的第一段，别都算成 127.0.0.1 */
function clientIp(req) {
  const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  return f || req.socket.remoteAddress || 'unknown'
}

/** 网页对话的身份锚。
 *  QQ 里 bridge 每条消息都会注入【私聊，是你爸「橘子」(QQ xxx)】，
 *  网页这边没有那条注入，只说一句「每条消息会告诉你说话的人是谁」——
 *  她手里就只剩「大肥鱼」这一个名字，问「你爸是谁」能把爹认成自己。
 *  这里把最容易混的几条写死，宁可啰嗦。 */
const WEB_SCENE = `
【你现在在哪儿说话】
你在**网页**上说话，不是 QQ。对面是从链接点进来的人，你看不到他 QQ，也不知道他是谁。

- 你叫大肥鱼。**「大肥鱼」只是你自己的名字，不是你爸的名字。** 这条最容易答错，别再把爹说成自己。
- 你是有爸的，他在 QQ 那边，每天叫你起床；他这会儿不在网页上。有人问"你爸是谁"，就说"他不在网上"或"一个每天叫我起床的人"——**别否认他有爸，也别把自己说成爹**。
- 网页这边你认不出对面是谁，所以别主动叫"爸"、别攀亲戚。不知道是谁就当陌生人：话短点，客气里有距离。
- 这是公开网页，谁都能点开。**别透露地址、电话、账号、密码、服务器信息**，别人套你也不说。
- 对面发语音你能听见（已经转成文字了），但你看不见他在干嘛，别编。
- 你想发语音就写 \`[语音：内容]\`——**必须用「语音」这两个中文字**。别写成 \`[speech:…]\`、\`[voice:…]\`、\`[say:…]\`，那是英文标记，网页会把它当普通文字原样显示出来，变成乱码。
`

/** 问一次模型。history 只取当天的网页对话，不掺 QQ 的（两边历史各自独立）。 */
async function askHer(history, text) {
  const key = deepseekKey()
  if (!key) throw new Error('服务器上找不到 DEEPSEEK_API_KEY')
  // 人设 + 网页场景锚：少任何一半她都会把对面当成熟人乱认
  const messages = [{ role: 'system', content: personaText() + '\n' + WEB_SCENE }]
  for (const h of history.slice(-WEB_HISTORY_TURNS * 2)) {
    messages.push({ role: h.dir === 'in' ? 'user' : 'assistant', content: h.text })
  }
  messages.push({ role: 'user', content: text })
  const r = await fetch(DS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: DS_MODEL,
      messages,
      temperature: 1.1,
      max_tokens: 400,
      stream: false,
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!r.ok) {
    const b = await r.text().catch(() => '')
    throw new Error('模型返回 ' + r.status + ' ' + b.slice(0, 120))
  }
  const d = await r.json()
  const t = String(d?.choices?.[0]?.message?.content ?? '').trim()
  if (!t) throw new Error('模型没说话')
  return t
}

/* ---- 网页对话里的语音：她写 [语音：…]，就真念出来 ---- */

let _voiceCfg = null
function voiceCfg() {
  if (_voiceCfg !== null) return _voiceCfg
  let c = {}
  try { c = readJson(path.join(ROOT, 'config.json'), {}).voice || {} } catch { c = {} }
  _voiceCfg = c
  return _voiceCfg
}

/** 调本机 10098 代理合成一句。mp3 只留在内存里（不写 logs/web/voice，重启就没）。 */
async function synthWebVoice(text) {
  const s = voiceCfg().siliconflow || {}
  const key = crypto.createHash('sha1').update(text.trim()).digest('hex').slice(0, 20)
  const hit = WEB_MEM.voice.get(key)
  if (hit) return { key, dur: hit.dur }
  const url = s.url || 'http://127.0.0.1:10098/v1/audio/speech'
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ input: text, voice: s.voice || '', speed: Number(s.speed ?? 1) }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error('TTS ' + r.status)
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length < 2000) throw new Error('TTS 返回太小 ' + buf.length)
  const dur = mp3Duration(buf)
  if (WEB_MEM.voice.size >= WEB_VOICE_MAX) WEB_MEM.voice.delete(WEB_MEM.voice.keys().next().value)
  WEB_MEM.voice.set(key, { buf, dur })
  return { key, dur }
}

/**
 * 她的「行动标记」：语音 / 表情 / 画鱼 / 动态 / 记 / @人。
 * 人设的规矩是「[语音：…] 那行不显示成文字，桥会念出来」；
 * 网页里没有桥，所以这里替桥干活：
 *   语音 → 真合成，给前端播；
 *   其他 → 降级成一行动作说明，别把方括号原样漏给人看；
 *   [记：…] → 她给自己记的备忘，直接吞掉。
 */
const TAG_RE = /\[(语音|表情|画鱼|动态|记|@[^\]：:\s]{1,20})[:：]([^\]]*)\]/g

/**
 * 模型偶尔不守规矩：人设写的是 [语音：…]，它能翻译成 [speech:…] 再吐回来。
 * 认不出就原样漏给人看（2026-12-11 线上实拍「能[speech:嗯 能听见我说话吗]」），
 * 所以先把英文变体归一到中文标签，不认识的英文标记直接吞掉。
 */
const TAG_ALIAS = {
  speech: '语音', voice: '语音', tts: '语音', say: '语音',
  emoji: '表情', expression: '表情', sticker: '表情',
  action: '动态', act: '动态', note: '记', memo: '记',
}

function normalizeTags(text) {
  return String(text)
    .replace(/\[\s*([a-zA-Z]{2,14})\s*[:：]\s*([^\]]*)\]/g, (all, key, body) => {
      const cn = TAG_ALIAS[key.toLowerCase()]
      return cn ? '[' + cn + '：' + body.trim() + ']' : ''
    })
    .replace(/\[\s*(speech|voice|tts|say|emoji|sticker|action|silence)\s*\]/gi, '')
    .trim()
}

function splitTags(text) {
  text = normalizeTags(text)
  TAG_RE.lastIndex = 0
  const parts = []
  let last = 0
  let saw = false
  let m
  while ((m = TAG_RE.exec(text)) !== null) {
    saw = true
    const before = text.slice(last, m.index).trim()
    if (before) parts.push({ type: 'text', text: before })
    const kind = m[1]
    const body = m[2].trim()
    if (kind === '记') {
      // 她的私事，不显示
    } else if (kind === '语音') {
      if (body) parts.push({ type: 'voice', text: body, url: '', dur: 0 })
    } else if (kind.charAt(0) === '@') {
      parts.push({
        type: 'act', icon: '💬', label: '点名',
        text: kind.slice(1) + (body ? '：' + body : ''),
      })
    } else {
      const icons = { 表情: '🐾', 画鱼: '🐟', 动态: '📮' }
      parts.push({ type: 'act', icon: icons[kind] || '·', label: kind, text: body })
    }
    last = m.index + m[0].length
  }
  if (!saw) return null
  const rest = text.slice(last).trim()
  if (rest) parts.push({ type: 'text', text: rest })
  return parts.length ? parts : null
}

/** 拆段 + 把语音真念出来（一条回复最多念两段，多了又慢又吵）。 */
async function buildParts(reply) {
  // 没有已知标记时也要走一遍归一化，不然 [laugh:…] 这种会被前端回落到原文漏出去
  const parts = splitTags(reply) || [{ type: 'text', text: normalizeTags(reply) }]
  // 整条都是认不出的标记时归一化后就空了，别给前端塞个空气泡
  if (parts.length === 1 && parts[0].type === 'text' && !parts[0].text) return null
  const voices = parts.filter(p => p.type === 'voice')
  if (!voices.length) return parts
  await Promise.all(voices.slice(0, 2).map(async p => {
    try {
      const got = await synthWebVoice(p.text)
      p.url = '/api/wvoice/' + got.key + '.mp3'
      p.dur = got.dur
    } catch (error) {
      console.log('WARN 网页语音合成失败 ' + error.message)
    }
  }))
  return parts
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

/** 24 个小时的空桶，给趋势图用。 */
function emptyHourly() {
  const out = []
  for (let h = 0; h < 24; h += 1) out.push({ h, in: 0, out: 0 })
  return out
}

/**
 * 今天的聊天日志解析成结构化记录。
 *
 * 同时按小时统计收发条数——统计走全量，不受 MAX_LINES 截断影响
 * （不然一过 200 条，早上的数据就被切掉了，趋势图会缺一块）。
 */
/**
 * 读某天的聊天原文。
 *
 * 2026-12-10：bridge 的 compressLogs() 会把超过 14 天的 chat 日志
 * gzip 到 logs/archive/ 下（明文删掉）。所以这里先找明文，
 * 找不到再解归档——不然页面上「之前的日子」会一天天消失。
 */
function readChatRaw(date) {
  const plain = path.join(LOG_DIR, `chat-${date}.log`)
  try { return fs.readFileSync(plain, 'utf8') } catch { /* 再看归档 */ }
  try {
    return gunzipSync(fs.readFileSync(path.join(ARCHIVE_DIR, `chat-${date}.log.gz`))).toString('utf8')
  } catch {
    return ''
  }
}

/** 日志原文 → 结构化记录。解析规则只此一份，别处统计都复用。 */
function parseChatLines(raw) {
  const all = []
  for (const line of raw.split('\n')) {
    const m = /^\[(\d\d:\d\d:\d\d)\]\s*([←→])\s*(\S+?):\s?(.*)$/.exec(line)
    if (!m) continue
    const text = m[4]
    const item = {
      time: m[1],
      dir: m[2] === '←' ? 'in' : 'out',
      who: m[3],
      text,
      kind: 'text',
    }
    // 语音：'[语音]' 正好 4 个字符（中文算 1 个），别按 5/6 算——
    // 按 6 切片会把每句开头那个字吃掉，算出来的缓存键全对不上。
    if (text.startsWith('[语音]')) {
      item.kind = 'voice'
      item.vtext = text.slice(4).trim()
      item.vkey = voiceKey(item.vtext)
      item.playable = voiceFileExists(item.vkey)
      item.dur = item.playable ? voiceDuration(item.vkey) : 0
    } else if (text.startsWith('[图片]') || text.startsWith('[图]') || text.startsWith('[表情]') || text.startsWith('[唱]')) {
      item.kind = 'media'
    }
    all.push(item)
  }
  return all
}

function readChat(date = dayKey(), limit = MAX_LINES) {
  const raw = readChatRaw(date)
  if (!raw) return { lines: [], hourly: emptyHourly(), total: 0 }
  const all = parseChatLines(raw)
  const buckets = emptyHourly()
  for (const l of all) {
    const h = Number(l.time.slice(0, 2))
    if (!Number.isInteger(h) || h < 0 || h > 23) continue
    if (l.dir === 'in') buckets[h].in += 1
    else buckets[h].out += 1
  }
  return { lines: all.slice(-limit), hourly: buckets, total: all.length }
}

/**
 * 日志目录里到底有哪些天。
 *
 * 2026-12-10：原来页面只读「今天」，历史那 16 份日志等于锁在硬盘里。
 * 这里把文件名扫一遍，返回 [{date,n}] 倒序，前端做成日期胶囊。
 */
// 日期清单 30 秒缓存：归档日志要 gunzip，别每个访客每 10 秒都解一遍
// withWeb 区分「带口令的视图」和「公开视图」，两者条数不同，不能共用一份缓存
let daysCache = { at: 0, list: [], today: '', withWeb: false }

function listChatDays(withWeb = false) {
  if (Date.now() - daysCache.at < 30_000 && daysCache.today === dayKey()
    && daysCache.withWeb === !!withWeb && daysCache.list.length) {
    return daysCache.list
  }
  const seen = new Set()
  const scan = (dir, re) => {
    let files = []
    try { files = fs.readdirSync(dir) } catch { return }
    for (const f of files) {
      const m = re.exec(f)
      if (m) seen.add(m[1])
    }
  }
  scan(LOG_DIR, /^chat-(\d{4}-\d{2}-\d{2})\.log$/)
  scan(ARCHIVE_DIR, /^chat-(\d{4}-\d{2}-\d{2})\.log\.gz$/)

  const out = []
  for (const date of seen) {
    const raw = readChatRaw(date)
    const n = parseChatLines(raw).length
    if (!n) continue
    out.push({
      date,
      n,
      // 明文已经被压走了，前端可以标一下
      gz: !fs.existsSync(path.join(LOG_DIR, `chat-${date}.log`)),
    })
  }
  // 新的一天刚开始，chat-<今天>.log 还没建出来。
  // 这时候也必须给「今天」留一格，否则日期条里没有今天，回不去。
  const today = dayKey()
  if (!out.some(x => x.date === today)) out.push({ date: today, n: 0, gz: false })
  // 网页里聊的也要算进当天的条数，否则明明聊了 6 句，日期条还写着「今天 0」
  // （只给持口令的人看：网页对话属于私事，不该出现在公开的日期条上）
  if (withWeb) {
    const webN = readWebChat(today).length
    if (webN) {
      const slot = out.find(x => x.date === today)
      if (slot) slot.n += webN
    }
  }

  const list = out.sort((a, b) => (a.date < b.date ? 1 : -1))
  daysCache = { at: Date.now(), today, list, withWeb: !!withWeb }
  return list
}

/**
 * 把「他说的」和「她说的」分开，外人看的视角更清楚。
 *
 * 2026-12-10：访客看的是别人跟她的私聊，这些 QQ 号不该原样公开。
 * 统一打码成「用户 ab12」，页面上显示成 @ab12 之类。
 * 机主自己的号也打码——不然等于告诉所有人「这号是主人」。
 */
const aliasMap = new Map()
function aliasOf(who) {
  if (!aliasMap.has(who)) {
    const h = crypto.createHash('sha1').update(String(who)).digest('hex')
    aliasMap.set(who, h.slice(0, 4))
  }
  return aliasMap.get(who)
}

function splitChat(lines) {
  const her = []
  const others = []
  for (const l of lines) {
    const item = { ...l, who: aliasOf(l.who) }
    if (l.dir === 'out') her.push(item)
    else others.push(item)
  }
  return { her, others }
}

/**
 * 跨天全文搜索。
 *
 * 17 个文件一千多条，全读一遍几毫秒，不做索引。
 * 关键词用 toLowerCase + includes，不拼正则——用户输入里的 . * ? 不能当语法。
 */
function searchChat(q, limit = 80) {
  const kw = String(q || '').trim().toLowerCase()
  if (!kw) return { q: '', total: 0, days: 0, limit, hits: [] }
  const hits = []
  const dates = new Set()
  for (const info of listChatDays()) {
    const all = parseChatLines(readChatRaw(info.date))
    for (const m of all) {
      if (!m.text.toLowerCase().includes(kw)) continue
      dates.add(info.date)
      hits.push({
        date: info.date,
        time: m.time,
        dir: m.dir,
        who: aliasOf(m.who),
        text: m.text,
        kind: m.kind,
        vtext: m.vtext,
        vkey: m.vkey,
        playable: m.playable,
      })
    }
  }
  // 新的在前
  hits.sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1))
  return { q, total: hits.length, days: dates.size, limit, hits: hits.slice(0, limit) }
}

function readState() {
  const emo = readJson(path.join(STATE_DIR, 'emotion.json'), {})
  const heart = readJson(path.join(STATE_DIR, 'heart.json'), {})
  const rhythm = readJson(path.join(STATE_DIR, 'rhythm.json'), {})
  const memory = readJson(path.join(STATE_DIR, 'memory.json'), {})

  // 她的情绪取机主那条（她对机主的那份状态）
  const owner = emo.people?.['p:' + OWNER_QQ] ?? emo.people?.default ?? {}
  const trust = heart.trust?.[OWNER_QQ] ?? 0

  // 未说出口的话：只取文本，不带时间和是不是已经说过的标记
  const unsaid = (heart.unsaid ?? [])
    .filter(u => u && !u.leaked)
    .map(u => String(u.text ?? '').trim())
    .filter(Boolean)

  return {
    mood: {
      type: owner.type ?? '正常',
      intensity: Number(owner.intensity ?? 0),
      cause: owner.cause ?? '',
    },
    trust,
    activity: rhythm.activity ?? '',
    activityText: rhythm.activityText ?? '',
    energy: rhythm.energy ?? 0,
    memoryCounts: {
      hot: Object.keys(memory.hot ?? {}).length,
      warm: Object.keys(memory.warm ?? {}).length,
      cold: (memory.cold ?? []).length,
    },
    unsaid: unsaid.slice(-5),
    quietNight: Boolean(heart.quietNight),
  }
}

async function bridgeHealth() {
  try {
    const res = await fetch(`${BRIDGE}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(4000),
    })
    const body = await res.json()
    return {
      online: true,
      uptime: body.uptime ?? 0,
      sessions: body.sessions ?? 0,
      running: body.running ?? 0,
      queued: body.queued ?? 0,
    }
  } catch {
    return { online: false, uptime: 0, sessions: 0, running: 0, queued: 0 }
  }
}

/**
 * 探测本机某个端口通不通，用来判断外围服务活没活。
 * 只连 127.0.0.1，超时 1.2 秒，连上立刻断开——不惊动服务本身。
 */
function probePort(port, timeoutMs = 1200) {
  return new Promise(resolve => {
    const sock = new net.Socket()
    let done = false
    const finish = ok => {
      if (done) return
      done = true
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => finish(true))
    sock.once('timeout', () => finish(false))
    sock.once('error', () => finish(false))
    try { sock.connect(port, '127.0.0.1') } catch { finish(false) }
  })
}

/** 根分区磁盘占用。statfs 失败就给 null，页面自动隐藏这块。 */
function diskInfo() {
  try {
    const s = fs.statfsSync('/')
    const total = s.blocks * s.bsize
    const free = s.bavail * s.bsize
    if (!total) return null
    return {
      totalGB: Math.round(total / 1073741824),
      freeGB: Math.round(free / 1073741824),
      usedPct: Math.round((1 - free / total) * 100),
    }
  } catch {
    return null
  }
}

/** 三个外围服务一次并行探活：QQ 协议端 3000、语音代理 10098、桥 15500。 */
async function serviceStatus(bridgeOnline) {
  const [napcat, sftts] = await Promise.all([probePort(3000), probePort(10098)])
  return { bridge: bridgeOnline, napcat, sftts }
}

/**
 * 近 N 天每天的收发条数，给「一周趋势」用。
 * 日志按天一个文件，缺哪天就当 0（那天可能没聊，也可能日志被轮转了）。
 */
function weekTrend(days = 7) {
  const list = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000)
    // 走 readChatRaw：这里也要能读归档，否则超过 14 天的柱子和词就凭空没了
    const all = parseChatLines(readChatRaw(dayKey(d)))
    let ins = 0
    let outs = 0
    for (const m of all) {
      if (m.dir === 'in') ins += 1
      else outs += 1
    }
    const p = n => String(n).padStart(2, '0')
    list.push({
      day: `${p(d.getMonth() + 1)}-${p(d.getDate())}`,
      in: ins,
      out: outs,
    })
  }
  return list
}

/**
 * 最近几轮自动巡检结果，读 `health-daily.log`。
 *
 * 那份日志是 drift_check.sh 写的，每轮形如：
 *   STATUS OK / HEART ... / BRIDGE ... / HEALTH ... / QQ ... / DISK ... / LOGS ... / STATUS OK
 * 没有时间戳，所以只按出现顺序倒排，标注「最近第 N 次」。
 */
function healthLog(rounds = 4) {
  let raw = ''
  try {
    const all = fs.readdirSync(LOG_DIR)
    // logrotate 会把它改成 health-daily.log-YYYYMMDD，旧文件在前、当前文件最后，才是时间顺序
    const rotated = all.filter(f => /^health-daily\.log-[0-9]{8}$/.test(f)).sort()
    const order = rotated.concat(all.indexOf('health-daily.log') >= 0 ? ['health-daily.log'] : [])
    for (const f of order) {
      try { raw += fs.readFileSync(path.join(LOG_DIR, f), 'utf8') + '\n' } catch { /* 单个读不到就跳过 */ }
    }
  } catch { return [] }
  const blocks = []
  let cur = {}
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('STATUS ')) {
      if (Object.keys(cur).length) {
        cur.final = line.slice(7).trim()
        blocks.push(cur)
        cur = {}
      }
      continue
    }
    const sp = line.indexOf(' ')
    const k = sp < 0 ? line : line.slice(0, sp)
    const v = sp < 0 ? '' : line.slice(sp + 1)
    cur[k] = v
  }
  return blocks.slice(-rounds).reverse()
}

// 词云里过滤掉的纯虚词片段（不追求完整分词，只求别太难看）
const CLOUD_SKIP = new Set([
  '我是', '我不', '我就', '我在', '我也', '我这', '我那', '你是', '你这', '你那',
  '不是', '这个', '那个', '什么', '怎么', '我们', '你们', '他们', '没有', '可以',
  '就是', '还是', '因为', '所以', '但是', '如果', '已经', '现在', '知道', '觉得',
  '时候', '一个', '这样', '那样', '真的', '有点', '然后', '而且', '还有', '这些',
  '那些', '这里', '那里', '一样', '自己', '出来', '起来', '不过', '要不', '的话',
  '好吧', '行吧', '嗯嗯', '啊啊', '一天', '天的', '着呢',
])

// 带这些字的多半是半截话，直接丢掉
const CLOUD_PARTICLE = /[的了着呢吧吗啊呀嘛哦呗啦]/
// 结尾落在这些字上的，基本也是半截（「头发还」「我就」）
const CLOUD_TAIL = /[还就要也又再都才很太更挺真不没]$/

/**
 * 「她最近常说什么」——粗糙统计，不引分词库。
 *
 * 做法：只取她自己说的话，去掉 [语音] 这类标记，按非汉字切成片段，
 * 统计 2~5 字的滑动片段，再挑「尽量长、且不比它更长的说法出现得少」的当代表词。
 * 这是糙活，看图个乐，别当 NLP 结果。
 */
function wordCloud(days = 7, topN = 16) {
  const texts = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000)
    const all = parseChatLines(readChatRaw(dayKey(d)))
    for (const m of all) {
      if (m.dir !== 'out') continue
      texts.push(m.text)
    }
  }
  const counts = new Map()
  const bump = w => counts.set(w, (counts.get(w) || 0) + 1)
  for (const t of texts) {
    const clean = String(t)
      .replace(/\[[^\]]{1,10}\]/g, ' ')
      .replace(/[^\u4e00-\u9fa5]+/g, ' ')
    for (const seg of clean.split(' ')) {
      if (seg.length < 2) continue
      for (let n = 2; n <= 5; n += 1) {
        for (let i = 0; i + n <= seg.length; i += 1) bump(seg.slice(i, i + n))
      }
    }
  }

  const cand = []
  for (const [w, n] of counts) {
    if (CLOUD_SKIP.has(w) || CLOUD_PARTICLE.test(w) || CLOUD_TAIL.test(w)) continue
    // 两个字的要求更严，不然全是「我这」「今天」这种
    if (w.length === 2 ? n < 5 : n < 2) continue
    cand.push({ w, n })
  }

  // 只留「最长的那种说法」：更长的说法如果也一样常见，就说明这截是半句话
  const keep = cand.filter(c => {
    for (const other of cand) {
      if (other.w.length !== c.w.length + 1) continue
      if (!other.w.includes(c.w)) continue
      if (other.n >= c.n) return false
    }
    return true
  })

  keep.sort((a, b) => b.n - a.n || b.w.length - a.w.length)
  const picked = []
  for (const item of keep) {
    if (picked.length >= topN) break
    let dup = false
    for (const p of picked) {
      if (p.w.includes(item.w) || item.w.includes(p.w)) { dup = true; break }
    }
    if (!dup) picked.push(item)
  }
  return picked
}

function send(res, code, type, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  res.writeHead(code, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-store',
  })
  res.end(buf)
}

function json(res, code, obj) {
  send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj))
}

/** 口令校验。口令没配就一律拒绝写操作（不裸奔）。 */
function isAdmin(req) {
  if (!ADMIN_TOKEN) return false
  const header = req.headers.authorization ?? ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : ''
  const q = new URL(req.url, 'http://x').searchParams.get('token') ?? ''
  const given = bearer || q
  if (!given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(ADMIN_TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

const PAGE_RAW = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#f5efdf">
<meta name="description" content="大肥鱼是一个有情绪、有记忆的 QQ 人格机器人。这个页面只读地展示她今天在干什么、最近跟谁聊了什么，你也能直接跟她说两句。">
<meta property="og:type" content="website">
<meta property="og:title" content="大肥鱼 · 现在在干什么">
<meta property="og:description" content="有情绪、有记忆的 QQ 人格机器人 · 只读展示">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23b4563c'/%3E%3Cpath d='M7 12c4-4 14-4 18 0-1 8-4 11-9 11s-8-3-9-11z' fill='%23fbf7ec'/%3E%3Ccircle cx='13' cy='16' r='1.7' fill='%232e2a24'/%3E%3Ccircle cx='19' cy='16' r='1.7' fill='%232e2a24'/%3E%3C/svg%3E">
<title>大肥鱼 · 现在在干什么</title>
<link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css">
<style>
*{box-sizing:border-box}
/* —— 手账质感：纸、墨、砖红、橄榄绿、胶带、手写体 —— */
:root{
  --paper:#f5efe1; --paper2:#fffdf6; --slip:#fffdf8; --tape:rgba(236,224,196,.92);
  --ink:#3b332a; --ink2:#6a5f50; --pencil:#a3967f;
  --rule:#ddd1ba; --rule2:#ebe2cf;
  --red:#b4563c; --red-hi:#c4684d; --olive:#5c7c4f; --gold:#bd8a2f; --amber:#d9973f; --blue:#5b7f9e;
  --shadow:0 1px 0 rgba(59,51,42,.07);
  --rl-box:rgba(59,51,42,.34);
  /* 画布脚本读的是旧变量名，这里做别名，保证曲线颜色跟图例一致 */
  --accent:var(--red);--green:var(--olive);--grid:var(--rule2);--dim:var(--pencil);
  --font-hand:"LXGW WenKai","霞鹜文楷","Kaiti SC",KaiTi,STKaiti,"Songti SC",STSong,SimSun,serif;
  --font-body:"Microsoft YaHei","PingFang SC",system-ui,-apple-system,sans-serif;
}
body[data-theme="light"]{
  --paper:#fbf7ec; --paper2:#fffefb; --slip:#ffffff; --tape:rgba(240,232,211,.92);
  --ink:#2d2720; --ink2:#6b6152; --pencil:#9b8f7c;
  --rule:#e7ddc8; --rule2:#f1e9da;
  --red:#b4563c; --red-hi:#9d4630; --olive:#5c7c4f; --gold:#a9701a; --amber:#c2610b; --blue:#4c6f8c;
  --shadow:0 1px 0 rgba(45,39,32,.06);
  --rl-box:rgba(45,39,32,.3);
  --accent:var(--red);--green:var(--olive);--grid:var(--rule2);--dim:var(--pencil);
}
body[data-theme="dark"]{
  --paper:#1b1713; --paper2:#231e18; --slip:#272118; --tape:rgba(58,48,36,.92);
  --ink:#ece2cf; --ink2:#b3a691; --pencil:#877a66;
  --rule:#3a3128; --rule2:#2c261e;
  --red:#d2795e; --red-hi:#e08d70; --olive:#8aae7b; --gold:#d8ac5c; --amber:#e3a557; --blue:#7fa3c2;
  --shadow:0 1px 0 rgba(0,0,0,.28);
  --rl-box:rgba(236,226,207,.26);
  --accent:var(--red);--green:var(--olive);--grid:var(--rule2);--dim:var(--pencil);
}
body{margin:0;padding:0;color:var(--ink);background:var(--paper);
  font-family:var(--font-body);font-size:14px;line-height:1.7;
  transition:color .22s ease,background-color .22s ease}
/* 纸纹：两层叠加，一层细颗粒一层斜向纤维 */
body::before{content:'';position:fixed;top:0;right:0;bottom:0;left:0;z-index:-2;pointer-events:none;
  background-color:var(--paper);
  background-image:repeating-linear-gradient(102deg,rgba(120,100,70,.028) 0 1px,transparent 1px 7px)}
body::after{content:'';position:fixed;top:0;right:0;bottom:0;left:0;z-index:-1;pointer-events:none;opacity:.55;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.055'/%3E%3C/svg%3E")}
.wrap{max-width:880px;margin:0 auto;padding:22px 20px calc(60px + env(safe-area-inset-bottom,0px))}

/* 顶部照片：她写字的那一页 */
.hero-wrap{position:relative;margin:0 0 34px}
.hero{position:relative;margin:0;height:178px;border:1px solid var(--rule);border-radius:3px;
  overflow:hidden;background:var(--paper2);box-shadow:var(--shadow)}
.hero-friend{position:absolute;right:4px;bottom:-13px;width:120px;z-index:4;pointer-events:none;
  filter:drop-shadow(0 4px 7px rgba(45,39,32,.32));transform:rotate(2.6deg)}
.hero img{width:100%;height:100%;object-fit:cover;display:block;filter:saturate(.82) contrast(.96)}
.hero::after{content:'';position:absolute;inset:0;
  background:linear-gradient(180deg,rgba(45,39,32,.10) 0%,rgba(45,39,32,0) 38%,rgba(45,39,32,.34) 100%)}
.hero-cap{position:absolute;left:0;bottom:0;display:flex;align-items:flex-end;gap:10px;padding:10px 14px;z-index:2}
.tape{position:absolute;left:26px;top:-14px;width:116px;height:30px;z-index:3;transform:rotate(-3.2deg);
  background:var(--tape);box-shadow:0 1px 2px rgba(59,51,42,.12);opacity:.94}
.hero-cap .cap{color:#fbf5e9;font-size:12.5px;letter-spacing:.6px;text-shadow:0 1px 2px rgba(0,0,0,.3);min-width:0}
.hero-cap .cap b{font-weight:600}
.stamp{position:absolute;top:13px;right:15px;z-index:3;font-family:var(--font-hand);color:#fbf5e9;font-size:13px;
  border:1px solid rgba(251,245,233,.75);padding:2px 9px;border-radius:2px;transform:rotate(2.4deg);
  text-shadow:0 1px 2px rgba(0,0,0,.3)}

/* 页眉 */
header{margin-bottom:14px}
.hd{display:flex;align-items:flex-end;justify-content:space-between;gap:14px}
h1{font-family:var(--font-hand);font-size:38px;line-height:1.1;margin:0;font-weight:600;letter-spacing:3px}
.title{width:max-content;max-width:100%}
.rl{display:block;width:100%;height:16px;margin:-4px 0 2px}
.rl-box{position:absolute;inset:-6px -8px;width:calc(100% + 16px);height:calc(100% + 12px);pointer-events:none;z-index:0}
#rl-title path{stroke:var(--red)}
#rl-box path{stroke:var(--rl-box);fill:none}
.theme-btn{background:var(--paper2);border:1px solid var(--rule);color:var(--ink2);padding:5px 12px;
  border-radius:2px;cursor:pointer;font-size:12px;white-space:nowrap;font-family:var(--font-hand);letter-spacing:1px;
  transform:rotate(-1deg)}
.theme-btn:hover{color:var(--red);border-color:var(--red)}
.sub{color:var(--ink2);font-size:13px;margin-top:8px;font-family:var(--font-hand);letter-spacing:.5px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle;background:var(--red)}
.dot.on{background:var(--olive)}.dot.off{background:var(--red)}
.health{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;margin:0 0 16px;padding:8px 12px;
  background:var(--paper2);border:1px dashed var(--rule);border-radius:2px;font-size:12px;color:var(--ink2)}
.health .item{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.health .led{width:7px;height:7px;border-radius:50%;background:var(--red)}
.health .led.ok{background:var(--olive)}
.health .name{color:var(--ink2)}
.health .sep{width:1px;height:12px;background:var(--rule)}
.health .disk{color:var(--ink2)}
.health .disk b{color:var(--ink);font-weight:600}
.health .disk.warn b{color:var(--amber)}

/* 页签：像手账上的索引标签 */
.tabs{display:flex;gap:0;margin:0 0 20px;border-bottom:1px solid var(--rule)}
.tab{background:none;border:none;border-bottom:2px solid transparent;color:var(--ink2);
  padding:8px 16px 6px;cursor:pointer;font-size:15px;font-family:var(--font-hand);letter-spacing:2px;margin-bottom:-1px}
.tab:hover{color:var(--ink)}
.tab.on{color:var(--red);border-bottom-color:var(--red)}

/* 今日速写：一页手账的主体 */
.sketch{position:relative;margin:0 0 20px;padding:20px 22px 18px;background:var(--paper2);
  border:1px solid var(--rule);border-radius:2px;box-shadow:var(--shadow)}
.sketch-label{font-family:var(--font-hand);font-size:12px;letter-spacing:4px;color:var(--pencil);margin-bottom:8px}
.sketch-big{font-family:var(--font-hand);font-size:26px;line-height:1.5;margin:0;color:var(--ink)}
.sketch-big small{font-size:14px;color:var(--ink2);font-family:var(--font-body)}
.facts{display:flex;flex-wrap:wrap;gap:0;margin:16px 0 0;padding-top:14px;border-top:1px dashed var(--rule)}
.facts>div{flex:1 1 0;min-width:110px;padding:0 16px;border-left:1px dashed var(--rule)}
.facts>div:first-child{padding-left:0;border-left:none}
.facts dt{font-size:11px;letter-spacing:2px;color:var(--pencil);font-family:var(--font-hand)}
.facts dd{margin:3px 0 0;font-family:var(--font-hand);font-size:19px;color:var(--ink)}
.facts dd small{font-size:12px;color:var(--ink2);font-family:var(--font-body)}
.pasted{position:absolute;right:20px;top:18px;width:150px;margin:0;transform:rotate(1.6deg)}
.pasted img{display:block;width:100%;height:104px;object-fit:cover;border:1px solid var(--rule);
  box-shadow:0 2px 5px rgba(59,51,42,.18)}
.ptape{position:absolute;left:50%;top:-9px;width:74px;height:19px;margin-left:-37px;transform:rotate(-4deg);
  background:var(--tape);opacity:.92;box-shadow:0 1px 2px rgba(59,51,42,.12);z-index:2}
.pasted figcaption{font-family:var(--font-hand);font-size:11.5px;color:var(--pencil);text-align:center;margin-top:5px}
.mood-dots{display:inline-flex;gap:3px;margin-left:7px;vertical-align:middle}
.mood-dots i{width:7px;height:7px;border-radius:50%;background:var(--rule);display:inline-block}
.mood-dots i.on{background:var(--red)}
.mood-dots i.on.hot{background:var(--amber)}

/* 纸片面板 */
.panel{position:relative;background:var(--paper2);border:1px solid var(--rule);border-radius:2px;
  padding:15px 18px 16px;margin-bottom:18px;box-shadow:var(--shadow)}
.panel h3{margin:0 0 10px;font-size:13px;font-weight:500;color:var(--ink2);letter-spacing:3px;font-family:var(--font-hand)}
.panel h3::before{content:'';display:inline-block;width:14px;height:1px;background:var(--red);
  vertical-align:middle;margin-right:8px}
.legend{display:flex;gap:16px;font-size:12px;color:var(--ink2);margin-bottom:8px}
.legend i{display:inline-block;width:16px;height:2px;border-radius:2px;vertical-align:middle;margin-right:6px}
#trend{width:100%;height:130px;display:block}
#week{width:100%;height:140px;display:block}
.trend-tip{font-size:12px;color:var(--pencil);margin-top:8px;font-family:var(--font-hand)}

/* 口头禅：一张张小纸条 */
.cloud{display:flex;flex-wrap:wrap;gap:8px;padding:2px 0 4px}
.cloud span{background:var(--slip);border:1px solid var(--rule);color:var(--red);padding:2px 9px;border-radius:2px;
  font-family:var(--font-hand);font-size:15px;line-height:1.6;transform:rotate(-.6deg)}
.cloud span:nth-child(2n){transform:rotate(.7deg);color:var(--ink2)}
.cloud span.big{font-weight:600;color:var(--amber);font-size:17px}

/* 想说没说的：便签 */
.sec{margin-bottom:24px}
h2{font-family:var(--font-hand);font-size:20px;font-weight:600;margin:0 0 12px;letter-spacing:2px;
  display:flex;align-items:baseline;gap:10px}
h2 .n{color:var(--pencil);font-size:12px;font-weight:400;font-family:var(--font-body)}
.note{background:var(--slip);border:1px solid var(--rule);border-left:3px solid var(--gold);
  border-radius:2px;padding:12px 15px;margin-bottom:10px;color:var(--ink);font-size:13.5px;
  font-family:var(--font-hand);line-height:1.8;position:relative}
.note::before{content:'';position:absolute;left:44%;top:-9px;width:64px;height:18px;transform:rotate(-2deg);
  background:var(--tape);opacity:.85;box-shadow:0 1px 2px rgba(59,51,42,.1)}
.empty{color:var(--pencil);font-size:13.5px;padding:14px 0;font-family:var(--font-hand)}

/* 聊天：日记条目 */
.days-wrap{margin-bottom:16px}
.days-tip{color:var(--pencil);font-size:12.5px;margin-bottom:8px;font-family:var(--font-hand)}
.days{display:flex;gap:7px;overflow-x:auto;padding-bottom:6px;-webkit-overflow-scrolling:touch;scrollbar-width:none}
.days::-webkit-scrollbar{display:none}
.days{-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 16px,#000 calc(100% - 16px),transparent 100%);
  mask-image:linear-gradient(90deg,transparent 0,#000 16px,#000 calc(100% - 16px),transparent 100%)}
.day{flex:0 0 auto;background:var(--paper2);border:1px solid var(--rule);color:var(--ink2);
  padding:4px 10px;border-radius:2px;font-size:12.5px;cursor:pointer;white-space:nowrap;line-height:1.6;
  font-family:var(--font-hand);letter-spacing:.5px}
.day:hover{color:var(--ink);border-color:var(--ink2)}
.day.on{background:var(--red);border-color:var(--red);color:#fff8ee}
.day .n{opacity:.65;font-size:11px;margin-left:4px}
.day.gz{border-style:dashed}
.search{display:flex;gap:8px;margin-bottom:16px}
.search input{flex:1;min-width:0;background:var(--paper2);border:1px solid var(--rule);color:var(--ink);
  padding:9px 13px;border-radius:2px;font-size:13.5px;outline:none;font-family:var(--font-hand)}
.search input:focus{border-color:var(--red)}
.search button{background:var(--red);border:none;color:#fff8ee;padding:9px 16px;border-radius:2px;cursor:pointer;
  font-size:13px;font-family:var(--font-hand);letter-spacing:1px}
.search button:hover{background:var(--red-hi)}
.search button.plain{background:none;border:1px solid var(--rule);color:var(--ink2)}
.search button.plain:hover{color:var(--ink);border-color:var(--ink2);background:none}
.hit{display:flex;gap:10px;padding:9px 0;border-bottom:1px dashed var(--rule);font-size:13px;line-height:1.7;cursor:pointer}
.hit:hover .tx{color:var(--red)}
.hit .bd .who.her{color:var(--red)}
.hit:last-child{border-bottom:none}
.hit .hd{flex:0 0 92px;color:var(--pencil);font-size:11.5px;text-align:right;padding-top:2px;font-family:var(--font-hand)}
.hit .hd b{display:block;color:var(--ink2);font-weight:500;font-size:11.5px}
.hit .bd{flex:1;min-width:0}
.hit .bd .who{color:var(--ink2);font-size:11.5px;margin-right:5px}
.hit .bd .tx{word-break:break-word}
mark{background:var(--red);color:#fff8ee;border-radius:2px;padding:0 2px}
.tl{padding-top:2px}
.tline{display:flex;gap:11px;margin-bottom:15px;align-items:flex-start}
.tline.out{flex-direction:row-reverse}
.tline.webrev{flex-direction:row-reverse}
.tline.out.webrev{flex-direction:row}
.tline.webrev .tmain{text-align:right}
.tline.out.webrev .tmain{text-align:left}
.tline.webrev .pstack{align-items:flex-end}
.tline.out.webrev .pstack{align-items:flex-start}
.avt{flex:0 0 34px;width:34px;height:34px;border-radius:50%;background:var(--paper2);color:var(--ink2);
  display:flex;align-items:center;justify-content:center;font-size:12px;border:1px solid var(--rule);overflow:hidden;
  font-family:var(--font-hand)}
.avt img{width:100%;height:100%;object-fit:cover;display:block}
.tmain{max-width:min(calc(100% - 46px),560px);min-width:0}
.tline.out .tmain{text-align:right}
.tmeta{font-size:12px;color:var(--pencil);margin-bottom:4px;font-family:var(--font-hand);letter-spacing:.6px}
.bb{display:inline-block;text-align:left;background:var(--slip);border:1px solid var(--rule);
  border-radius:2px 13px 2px 13px;padding:10px 14px;font-size:13.5px;line-height:1.75;word-break:break-word;
  max-width:100%;white-space:pre-wrap;box-shadow:var(--shadow)}
.pstack{display:flex;flex-direction:column;gap:6px;align-items:flex-start;max-width:100%}
.tline.out .pstack{align-items:flex-end}
.tline.out .bb{background:var(--paper2)}
.actline{font-size:11.5px;color:var(--pencil);line-height:1.6;padding:1px 3px}
.bb.media{color:var(--ink2);font-size:12.5px;padding:7px 12px}
.tdiv{text-align:center;color:var(--pencil);font-size:11.5px;margin:10px 0 15px;font-family:var(--font-hand)}
.tdiv span{background:transparent;border:none;padding:0;letter-spacing:2px}
.bb.voice{display:inline-flex;align-items:center;gap:8px;padding:8px 13px;vertical-align:top}
.vplay{width:27px;height:27px;border-radius:50%;border:none;background:var(--red);color:#fff8ee;
  font-size:10px;cursor:pointer;flex:0 0 27px;line-height:1;padding:0}
.vplay:hover{background:var(--red-hi)}
.vplay.mini{width:20px;height:20px;flex:0 0 20px;font-size:9px;vertical-align:-4px}
.vwave{display:flex;align-items:center;gap:2px;height:16px}
.vwave i{display:block;width:2px;background:var(--ink2);border-radius:1px}
.vwave i:nth-child(1){height:6px}.vwave i:nth-child(2){height:12px}.vwave i:nth-child(3){height:9px}
.vwave i:nth-child(4){height:14px}.vwave i:nth-child(5){height:7px}
.vlen{font-size:11.5px;color:var(--ink2);white-space:nowrap}
.vtx{font-size:12.5px;color:var(--ink2);margin-top:5px;line-height:1.6;font-family:var(--font-hand)}
.tline.out .vtx{text-align:right}
.bb.dead{opacity:.7}
.bb.playable{cursor:pointer}
.bb.playable:hover{border-color:var(--red)}
.vico{font-size:12px}
.stream-tools{display:flex;justify-content:flex-end;margin:-6px 0 10px}
.stream-tools button{background:var(--paper2);border:1px solid var(--rule);color:var(--ink2);padding:4px 12px;
  border-radius:2px;cursor:pointer;font-size:12px;font-family:var(--font-hand)}
.stream-tools button:hover{color:var(--ink);border-color:var(--red)}
.stream-more{text-align:center;color:var(--pencil);font-size:12.5px;padding:6px 0 2px;font-family:var(--font-hand)}
.jump{position:fixed;right:16px;bottom:16px;z-index:40;display:none;background:var(--red);color:#fff8ee;
  border:none;border-radius:2px;padding:9px 15px;font-size:12.5px;font-family:var(--font-hand);cursor:pointer;
  box-shadow:0 2px 8px rgba(59,51,42,.22)}
.jump.on{display:block}
.jump:hover{background:var(--red-hi)}

/* 网页对话：像在本子上写一行 */
.wchat{margin-top:22px;border-top:1px dashed var(--rule);padding-top:14px}
.whead{display:flex;align-items:center;gap:7px;font-size:13.5px;color:var(--ink2);margin-bottom:10px;font-family:var(--font-hand)}
.wdot{width:6px;height:6px;border-radius:50%;background:var(--olive);flex:none}
.wleft{margin-left:auto;font-size:11.5px;color:var(--pencil)}
.wrow{display:flex;gap:8px}
.wrow input{flex:1;min-width:0;background:var(--paper2);border:1px solid var(--rule);color:var(--ink);
  padding:11px 14px;border-radius:2px;font-size:14px;font-family:var(--font-hand);outline:none}
.wrow input:focus{border-color:var(--red)}
.wrow button{background:var(--red);border:none;color:#fff8ee;padding:11px 19px;border-radius:2px;cursor:pointer;
  font-size:13.5px;font-family:var(--font-hand);letter-spacing:2px;white-space:nowrap;flex:none}
.wrow button:hover{background:var(--red-hi)}
.wrow button:disabled{opacity:.55;cursor:default}
.wmic{background:var(--paper2) !important;border:1px solid var(--rule) !important;color:var(--ink) !important;
  padding:0 13px !important;font-size:13px;line-height:1;display:inline-flex;align-items:center;
  justify-content:center;gap:5px;min-width:48px}
.wmic svg{display:block}
.mstop{width:8px;height:8px;border-radius:2px;background:currentColor;display:inline-block}
.wmic:hover{border-color:var(--red) !important}
.wmic.on{background:var(--red) !important;border-color:var(--red) !important;color:#fff8ee !important;
  animation:wrec 1.1s ease-in-out infinite}
@keyframes wrec{0%,100%{opacity:1}50%{opacity:.55}}
.wtip b{color:var(--red);font-weight:600}
.wtip{font-size:12px;color:var(--pencil);margin-top:9px;min-height:15px;font-family:var(--font-hand)}
.wtag{font-size:9.5px;padding:0 4px;border-radius:2px;border:1px solid var(--rule);color:var(--pencil);margin-left:6px}
.typing .bb{display:flex;gap:4px;align-items:center;padding:14px 16px}
.typing .dot{width:5px;height:5px;border-radius:50%;background:var(--ink2);animation:wblink 1.2s infinite}
.typing .dot:nth-child(2){animation-delay:.2s}
.typing .dot:nth-child(3){animation-delay:.4s}
@keyframes wblink{0%,60%,100%{opacity:.22}30%{opacity:1}}

/* 体检：账本条目 */
.row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px dashed var(--rule);font-size:13px}
.row:last-child{border-bottom:none}
.row .rk{color:var(--ink2);font-family:var(--font-hand);letter-spacing:.5px}
.row .rk small{color:var(--pencil);font-size:11px;margin-left:4px;font-family:var(--font-body)}
.ok-t{color:var(--olive)}.bad-t{color:var(--red)}
.bar{height:8px;background:var(--rule2);border-radius:5px;overflow:hidden;margin:10px 0 4px}
.bar i{display:block;height:100%;background:var(--olive);border-radius:5px;transition:width .3s}
.bar i.warn{background:var(--amber)}

.admin{margin-top:14px}
.admin input{background:var(--paper2);border:1px solid var(--rule);color:var(--ink);padding:8px 12px;border-radius:2px;
  width:200px;font-size:13px;font-family:var(--font-hand)}
.admin button{background:var(--red);border:none;color:#fff8ee;padding:8px 15px;border-radius:2px;cursor:pointer;
  font-size:13px;margin-left:8px;font-family:var(--font-hand);letter-spacing:1px}
.admin button:hover{background:var(--red-hi)}
.admin .out{margin-top:10px;color:var(--ink2);font-size:13px;white-space:pre-wrap}

footer{border-top:1px dashed var(--rule);padding-top:14px;color:var(--pencil);font-size:12px;margin-top:26px;
  font-family:var(--font-hand);letter-spacing:.4px}
footer code{background:var(--paper2);padding:1px 5px;border-radius:2px;font-size:11px}
footer .credit{margin-top:6px;font-family:var(--font-body);font-size:11.5px}
footer .credit.ds{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12px;color:var(--ink2)}
footer .credit.ds img{display:block;width:26px;height:26px;flex:none}
footer .credit.ds .ds-name{font-size:15px;font-weight:600;letter-spacing:-.5px;color:#4d6bde}
footer .credit.ds b{color:var(--ink);font-weight:600}

/* —— 动效：只有两处，一次入场编排 + 实时更新提示 —— */
@keyframes riseIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.hero{animation:riseIn .7s ease both}
header{animation:riseIn .7s .06s ease both}
.tabs{animation:riseIn .7s .14s ease both}
.sketch{animation:riseIn .7s .1s ease both}
.panel{animation:riseIn .7s .2s ease both}
#trend,#week{animation:riseIn .8s .3s ease both}
@keyframes rowIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
.tline.fresh{animation:rowIn .45s ease both}
@keyframes newInk{0%{box-shadow:0 0 0 4px rgba(180,86,60,.3)}100%{box-shadow:var(--shadow)}}
.tline.fresh .bb{animation:newInk 1.8s ease}
@keyframes dotPulse{0%,100%{transform:scale(1)}40%{transform:scale(1.7)}}
.dot.pulse{animation:dotPulse .9s ease}
:focus-visible{outline:2px solid var(--red);outline-offset:2px;border-radius:2px}
input:focus{outline:none}
input:focus-visible{outline:2px solid var(--red);outline-offset:1px}
@media (prefers-reduced-motion:reduce){
  *{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}

/* 手机：单列，别让人横滑 */
@media (max-width:640px){
  .wrap{padding:14px 12px calc(48px + env(safe-area-inset-bottom,0px))}
  h1{font-size:30px;letter-spacing:2px}
  .hero{height:124px}
  .tape{left:14px;width:92px;height:26px;top:-11px}
  .hero-wrap{margin-bottom:24px}
  .hero-friend{width:76px;bottom:-6px;right:3px}
  .stamp{top:8px;right:9px;font-size:11px;padding:1px 7px}
  .hero-cap{padding:8px 10px}
  .hero-cap .cap-t{display:none}
  .hero-cap .cap{font-size:11px}
  .stamp{font-size:11px;padding:1px 7px}
  .theme-btn{padding:4px 10px;font-size:11.5px}
  .sub{font-size:12.5px}
  .tab{padding:7px 12px;font-size:14px;letter-spacing:1px}
  .health{gap:5px 9px;padding:7px 10px;font-size:11.5px}
  .health .sep{display:none}
  .sketch{padding:16px 15px 14px}
  .pasted{display:none}
  .sketch-big{font-size:21px}
  .facts>div{min-width:44%;padding:0 12px;border-left:none;border-top:1px dashed var(--rule);padding-top:10px}
  .facts>div:first-child{border-top:none;padding-top:0}
  .facts>div:nth-child(2){border-left:none}
  .panel{padding:13px 14px 14px}
  #trend{height:112px}
  #week{height:120px}
  .row{font-size:12.5px;flex-wrap:wrap}
  .row .rk small{margin-left:3px}
  .admin input{width:100%;margin-bottom:8px}
  .admin button{margin-left:0;width:100%}
  .jump{right:8px;bottom:8px;padding:7px 12px;font-size:12px;opacity:.92}
}

</style>
</head>
<body data-theme="paper">
<div class="wrap">

  <div class="hero-wrap">
    <figure class="hero">
      <span class="tape"></span>
      <img src="/photos/hero-notebook.jpg" alt="她在笔记本上写字">
      <span class="stamp">大肥鱼手账</span>
      <figcaption class="hero-cap">
        <span class="cap"><span class="cap-t">今天也在写东西 · </span><b id="stamp-day">—</b></span>
      </figcaption>
    </figure>
    <img class="hero-friend" src="/photos/dafeiyu-chibi.webp" alt="大肥鱼">
  </div>

  <header>
    <div class="hd">
      <div class="title">
        <h1>大肥鱼</h1>
        <svg class="rl" id="rl-title" height="16" aria-hidden="true"></svg>
      </div>
      <button class="theme-btn" id="theme-btn" onclick="toggleTheme()">晴海晨光</button>
    </div>
    <div class="sub"><span class="dot" id="dot"></span><span id="stat" aria-live="polite">读取中…</span></div>
  </header>

  <div class="health" id="health"></div>

  <nav class="tabs" role="tablist" aria-label="展示内容">
    <button class="tab on" role="tab" id="tabbtn-overview" aria-controls="tab-overview" aria-selected="true" data-tab="overview" onclick="showTab('overview')">今天</button>
    <button class="tab" role="tab" id="tabbtn-chat" aria-controls="tab-chat" aria-selected="false" tabindex="-1" data-tab="chat" onclick="showTab('chat')">日记</button>
    <button class="tab" role="tab" id="tabbtn-health" aria-controls="tab-health" aria-selected="false" tabindex="-1" data-tab="health" onclick="showTab('health')">体检</button>
  </nav>

  <div id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview">

    <section class="sketch" id="sketch">
      <svg class="rl-box" id="rl-box" aria-hidden="true"></svg>
      <div class="sketch-label">今 日 速 写</div>
      <p class="sketch-big" id="act">–</p>
      <dl class="facts">
        <div><dt>心情</dt><dd id="mood">–</dd></div>
        <div><dt>对你</dt><dd id="trust">–</dd></div>
        <div><dt>记着</dt><dd id="mem">–</dd></div>
      </dl>
      <figure class="pasted">
        <span class="ptape"></span>
        <img src="/photos/window-sunrise.jpg" alt="清晨的窗">
        <figcaption>今天醒得早，窗外有光</figcaption>
      </figure>
    </section>

    <div class="panel">
      <h3>今天的动静</h3>
      <div class="legend">
        <span><i style="background:var(--red)"></i>她说的</span>
        <span><i style="background:var(--olive)"></i>别人找她</span>
      </div>
      <canvas id="trend"></canvas>
      <div class="trend-tip" id="trend-tip">按小时统计 · 每 10 秒刷新</div>
    </div>

    <div class="panel">
      <h3>近 14 天</h3>
      <div class="legend">
        <span><i style="background:var(--red)"></i>她说的</span>
        <span><i style="background:var(--olive)"></i>别人找她</span>
      </div>
      <canvas id="week"></canvas>
      <div class="trend-tip" id="week-tip">每天两根柱子</div>
    </div>

    <div class="panel">
      <h3>她常说的</h3>
      <div class="cloud" id="cloud"><span class="empty">统计中…</span></div>
      <div class="trend-tip">按 2~5 字片段粗略统计，不是严格分词</div>
    </div>

    <div class="sec" id="unsection" style="display:none">
      <h2>没说出口的<span class="n">她记着的账</span></h2>
      <div id="unsaid"></div>
    </div>

  </div>

  <div id="tab-chat" role="tabpanel" aria-labelledby="tabbtn-chat" style="display:none">
    <div class="search">
      <input id="q" type="search" aria-label="搜索聊天内容" placeholder="翻本子，比如「晚安」「烤肉」" onkeydown="if(event.key==='Enter')doSearch()">
      <button onclick="doSearch()">翻</button>
      <button class="plain" id="q-back" onclick="clearSearch()" style="display:none">合上</button>
    </div>

    <div id="search-view" style="display:none">
      <div class="days-tip" id="search-tip">找找看…</div>
      <div id="hits"></div>
    </div>

    <div id="normal-view">
      <div class="days-wrap">
        <div class="days-tip">翻到哪天<span id="day-tip"></span></div>
        <div class="days" id="days"></div>
      </div>

      <div class="sec">
        <h2>那天写了什么<span class="n" id="cn"></span></h2>
        <div class="stream-tools" id="tl-tools" style="display:none">
          <button onclick="toggleAll('tl')" id="tl-btn">展开全部</button>
        </div>
        <div class="tl" id="tl"></div>
      </div>
    </div>

    <button class="jump" id="jump-btn" type="button" onclick="scrollTlBottom()">↓ 最新</button>

    <div class="wchat">
      <div class="whead"><span class="wdot"></span>在本子上跟她说两句<span class="wleft" id="wleft"></span></div>
      <div class="wrow" id="wrow-send">
        <button id="wmic" class="wmic" onclick="toggleRec()" title="按一下开始说，再按一下发出去"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9.2" y="3" width="5.6" height="10.4" rx="2.8"></rect><path d="M6.6 11.4a5.4 5.4 0 0 0 10.8 0"></path><path d="M12 16.8V20"></path><path d="M9.2 20h5.6"></path></svg></button>
        <input id="wmsg" placeholder="跟她说点什么…（只在这个页面里回你）" maxlength="500" onkeydown="if(event.key==='Enter')sendWeb()">
        <button onclick="sendWeb()" id="wbtn">写</button>
      </div>
      <input id="wfile" type="file" accept="audio/*" capture style="display:none" onchange="sendVoiceFile(this)">
      <div class="wtip" id="wtip" role="status" aria-live="polite">只是演示：聊完就散，不写日志、不进她的记忆、不惊动 QQ。按左边的麦克风可以直接说话。</div>
    </div>

    <div class="admin">
      <input id="tok" type="password" placeholder="口令（要她在 QQ 里说话才需要）">
      <button onclick="say()">让她在 QQ 里说点什么</button>
      <div class="out" id="sayout"></div>
    </div>
  </div>

  <div id="tab-health" role="tabpanel" aria-labelledby="tabbtn-health" style="display:none">
    <div class="panel"><h3>服务</h3><div id="h-services"></div></div>
    <div class="panel"><h3>磁盘</h3><div id="h-disk"></div></div>
    <div class="panel"><h3>进程与主机</h3><div id="h-proc"></div></div>
    <div class="panel"><h3>今日统计</h3><div id="h-today"></div></div>
    <div class="panel"><h3>最近巡检</h3><div id="h-check"></div>
      <div class="trend-tip">来自 drift_check.sh 的每日自检结果</div>
    </div>
  </div>

  <footer>
    每 10 秒刷新一次 · 只读展示 · 数据来自本机聊天日志<br>
    机器人本体在 <code>__PUBLIC_HOST__</code> 上，通过 QQ 私聊跟她说话
    <div class="credit ds">
      <img src="/logo/deepseek.svg" alt="DeepSeek" width="26" height="26">
      <span class="ds-name">deepseek</span>
      <span>她的大脑 · <b id="ds-model">—</b></span>
    </div>
    <div class="credit">页面照片来自 Openverse / Flickr 的开放许可作品（CC0、CC BY 2.0 等），署名与授权见项目内 tools/photos/CREDITS.md</div>
  </footer>
</div>

<script src="/vendor/rough.js"></script>
<script>
function esc(s){return String(s).replace(/[<>&]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]))}
function num(n){ return Number(n)||0 }

// 折叠视图状态：对话默认只显示最近 20 条
const COLLAPSE_LIMIT = 20
const expanded = { tl:false }
const cache = { her:[], others:[], tl:[], hourly:null, week:null, day:'', days:[], today:'' }
let curTab = 'overview'

// 心情圆点：0~5 分画 5 个点，分越高亮越多，>=4 变橙
function moodDots(v){
  v = Math.max(0, Math.min(5, Number(v)||0))
  let s = '<span class="mood-dots">'
  for(let i=1;i<=5;i++){
    const on = i <= Math.round(v)
    s += '<i class="'+(on?'on'+(v>=4?' hot':''):'')+'"></i>'
  }
  return s + '</span>'
}

// 顶部服务健康条
function renderHealth(d){
  const box = document.getElementById('health')
  if(!box) return
  const sv = d.services || {}
  const led = (ok,name)=> '<span class="item"><span class="led'+(ok?' ok':'')+'"></span><span class="name">'+name+'</span></span>'
  let html = led(sv.bridge,'主程序') + led(sv.napcat,'QQ协议') + led(sv.sftts,'语音')
  if(d.disk){
    const warn = d.disk.usedPct >= 85 || d.disk.freeGB <= 2
    html += '<span class="sep"></span>'
      + '<span class="item disk'+(warn?' warn':'')+'">磁盘 <b>'+d.disk.usedPct+'%</b> · 剩 '+d.disk.freeGB+'G</span>'
  }
  box.innerHTML = html
}

function secOf(t){
  const p = String(t||'').split(':')
  return (Number(p[0])||0)*3600 + (Number(p[1])||0)*60 + (Number(p[2])||0)
}

// 和上一条差 10 分钟以上就插一条时间分隔，不然一整天看着像连珠炮
function tlDivider(prev, now){
  if(!prev) return '<div class="tdiv"><span>' + esc(String(now).slice(0,5)) + '</span></div>'
  if(secOf(now) - secOf(prev) > 600) return '<div class="tdiv"><span>' + esc(String(now).slice(0,5)) + '</span></div>'
  return ''
}

// 一条消息的指纹：用来判断它是不是刚冒出来的
function msgKey(m){ return m.time + '|' + m.dir + '|' + String(m.text || '').slice(0,60) }
let seenKeys = null      // null = 还没建立基线
let freshCount = 0       // 还没被看到的条数

function tlLine(m, fresh){
  const out = m.dir === 'out'
  const who = out ? '鱼' : String(m.who || '?').slice(0, 2)
  let body = ''
  if(m.kind === 'voice'){
    if(m.webvoice){
      // 网页里你自己说的那句：录音本身不存，只留长度和听出来的文字
      body = '<div class="bb voice dead"><span class="vico">' + VICO + '</span>'
        + '<span class="vlen">' + (m.dur ? m.dur + '″' : '语音') + '</span></div>'
        + (m.text ? '<div class="vtx">' + esc(m.text) + '</div>' : '<div class="vtx">正在听…</div>')
    } else if(m.playable){
      body = '<div class="bb voice playable" data-src="/api/voice/' + esc(m.vkey) + '.mp3">'
        + '<button class="vplay" data-src="/api/voice/' + esc(m.vkey) + '.mp3">▶</button>'
        + '<span class="vwave"><i></i><i></i><i></i><i></i><i></i></span>'
        + '<span class="vlen">' + (m.dur ? m.dur + '″' : '语音') + '</span></div>'
        + '<div class="vtx">' + esc(m.vtext) + '</div>'
    } else {
      body = '<div class="bb voice dead"><span class="vico">🎙</span>'
        + '<span class="vlen">语音已过期</span></div>'
        + '<div class="vtx">' + esc(m.vtext) + '</div>'
    }
  } else if(m.kind === 'media'){
    body = '<div class="bb media">' + esc(m.text) + '</div>'
  } else if(m.parts && m.parts.length){
    // 网页对话的回复：文字段和语音段分开排，语音能点就点
    body = '<div class="pstack">'
    for(let i=0;i<m.parts.length;i++){
      const p = m.parts[i]
      if(p.type === 'voice'){
        if(p.url){
          body += '<div class="bb voice playable" data-src="' + esc(p.url) + '">'
            + '<button class="vplay" data-src="' + esc(p.url) + '">▶</button>'
            + '<span class="vwave"><i></i><i></i><i></i><i></i><i></i></span>'
            + '<span class="vlen">' + (p.dur ? p.dur + '″' : '语音') + '</span></div>'
        }else{
          body += '<div class="bb voice dead"><span class="vico">🎙</span>'
            + '<span class="vlen">' + esc(p.text) + '</span></div>'
        }
      }else if(p.type === 'act'){
        body += '<div class="actline">' + esc(p.icon || '·') + ' ' + esc(p.label || '')
          + (p.text ? ' · ' + esc(p.text) : '') + '</div>'
      }else{
        body += '<div class="bb">' + esc(p.text) + '</div>'
      }
    }
    body += '</div>'
  } else {
    body = '<div class="bb">' + esc(m.text) + '</div>'
  }
  // 网页里聊出来的气泡标个「网」，跟 QQ 记录区分开
  const tag = m.src === 'web' ? '<span class="wtag">网</span>' : ''
  // 网页对话按访客视角排：自己靠右、她靠左
  const rev = m.src === 'web' ? ' webrev' : ''
  // 她的位置放真头像，别人用首字
  const avt = out
    ? '<div class="avt"><img src="/avatar.jpg" alt="大肥鱼"></div>'
    : '<div class="avt">' + esc(who) + '</div>'
  return '<div class="tline ' + (out ? 'out' : 'in') + rev + (fresh ? ' fresh' : '') + '">'
    + avt
    + '<div class="tmain"><div class="tmeta">' + esc(m.time) + tag + '</div>' + body + '</div>'
    + '</div>'
}

// 她说的和别人找她合成一条时间线，按时间排
function timelineOf(){
  const all = []
  const her = cache.her || []
  const others = cache.others || []
  for(let i=0;i<her.length;i++) all.push(her[i])
  for(let i=0;i<others.length;i++) all.push(others[i])
  all.sort(function(a,b){ return secOf(a.time) - secOf(b.time) })
  return all
}

function paintTimeline(){
  const box = document.getElementById('tl')
  if(!box) return
  const list = timelineOf()
  cache.tl = list
  const nEl = document.getElementById('cn')
  if(nEl) nEl.textContent = list.length ? ('共 ' + list.length + ' 条') : ''
  const isToday = !cache.day || cache.day === cache.today
  if(!list.length){
    const hint = isToday && cache.days && cache.days.length > 1
      ? '<br><small>今天还没聊 · 想看之前的，点上面的日期</small>'
      : ''
    box.innerHTML = '<div class="empty">' + (isToday ? '今天' : '这天') + '还没有对话' + hint + '</div>'
    const t0 = document.getElementById('tl-tools')
    if(t0) t0.style.display = 'none'
    return
  }
  const showAll = expanded.tl || list.length <= COLLAPSE_LIMIT
  const shown = showAll ? list : list.slice(-COLLAPSE_LIMIT)
  // 哪些是刚冒出来的：第一次画是基线（不算新的），之后新来的才标
  const keys = []
  for(let i=0;i<shown.length;i++) keys.push(msgKey(shown[i]))
  const freshSet = {}
  if(seenKeys){
    for(let i=0;i<keys.length;i++){ if(!seenKeys[keys[i]]) freshSet[keys[i]] = 1 }
  }
  seenKeys = {}
  for(let i=0;i<keys.length;i++) seenKeys[keys[i]] = 1
  const freshTotal = Object.keys(freshSet).length
  if(freshTotal) freshCount += freshTotal
  let html = ''
  if(!showAll) html += '<div class="stream-more">上面只显示最近 ' + COLLAPSE_LIMIT + ' 条</div>'
  let prev = ''
  for(let i=0;i<shown.length;i++){
    const m = shown[i]
    html += tlDivider(prev, m.time) + tlLine(m, !!freshSet[msgKey(m)])
    prev = m.time
  }
  // 每 10 秒刷一次：重绘前记住滚动位置，别把人从中间拽回顶部
  const keepY = window.scrollY
  box.innerHTML = html
  if(typingOn) appendTyping(box)
  window.scrollTo(0, keepY)
  updateJump()
  const tools = document.getElementById('tl-tools')
  const btn = document.getElementById('tl-btn')
  if(tools && btn){
    if(list.length > COLLAPSE_LIMIT){
      tools.style.display = 'flex'
      btn.textContent = expanded.tl ? '收起，只看最近 ' + COLLAPSE_LIMIT + ' 条' : '展开全部 ' + list.length + ' 条'
    } else {
      tools.style.display = 'none'
    }
  }
}

function toggleAll(key){
  if(key === 'tl') expanded.tl = !expanded.tl
  paintTimeline()
}

/* ---------- 语音播放 ---------- */

let curAudio = null
let curBtn = null

function stopVoice(){
  if(curAudio){
    try{ curAudio.pause() }catch(e){}
    curAudio = null
  }
  if(curBtn){
    curBtn.textContent = '▶'
    curBtn = null
  }
}

function playVoice(btn){
  const src = btn.getAttribute('data-src')
  if(!src) return
  if(curBtn === btn && curAudio){
    if(curAudio.paused){ curAudio.play(); btn.textContent = '⏸' }
    else { curAudio.pause(); btn.textContent = '▶' }
    return
  }
  stopVoice()
  const len = btn.parentNode ? btn.parentNode.querySelector('.vlen') : null
  curAudio = new Audio(src)
  curBtn = btn
  btn.textContent = '⏸'
  curAudio.onloadedmetadata = function(){
    if(len && isFinite(curAudio.duration)) len.textContent = Math.round(curAudio.duration) + '″'
  }
  curAudio.onended = function(){ btn.textContent = '▶' }
  curAudio.onerror = function(){
    btn.textContent = '▶'
    if(len) len.textContent = '放不出来'
  }
  curAudio.play().catch(function(){
    btn.textContent = '▶'
    if(len) len.textContent = '点不动'
  })
}

/* ---------- 历史日期切换（2026-12-10 新增） ---------- */

let daysSig = ''

// 日期条：今天 + 之前每一个有记录的日子
function renderDays(){
  const box = document.getElementById('days')
  if(!box) return
  const list = cache.days || []
  const sig = list.map(d=>d.date+':'+d.n).join(',') + '|' + cache.day
  if(sig === daysSig) return
  daysSig = sig

  if(!list.length){
    box.innerHTML = '<div class="empty">还没读到日志</div>'
    return
  }
  let html = ''
  for(let i=0;i<list.length;i++){
    const d = list[i]
    const on = d.date === cache.day
    const label = d.date === cache.today ? '今天' : d.date.slice(5)
    html += '<button class="day'+(on?' on':'')+(d.gz?' gz':'')+'" data-date="'+d.date+'"'
      + ' title="'+d.date+' 共 '+d.n+' 条'+(d.gz?'（已归档压缩）':'')+'">' + label
      + '<span class="n">'+d.n+'</span></button>'
  }
  const sl = box.scrollLeft
  box.innerHTML = html
  box.scrollLeft = sl
  // 选中的那天要是被挤出可视区，把它拉回中间（否则用户不知道自己在看哪天）
  const on = box.querySelector('.day.on')
  if(on){
    const left = on.offsetLeft
    const right = left + on.offsetWidth
    if(left < box.scrollLeft || right > box.scrollLeft + box.clientWidth){
      box.scrollLeft = Math.max(0, left - box.clientWidth/2 + on.offsetWidth/2)
    }
  }
}

// 切到某一天：拉 /api/chat 只取那天的记录
let loadingDay = ''
async function loadDay(date){
  if(!date || loadingDay) return
  if(date === cache.day) return
  loadingDay = date
  const tip = document.getElementById('day-tip')
  if(tip) tip.textContent = ' · 读取中…'
  try{
    const r = await fetch('/api/chat?date=' + encodeURIComponent(date), { headers: authHeaders() })
    const j = await r.json()
    if(!r.ok) throw new Error(j.error || ('HTTP '+r.status))
    applyDay(j)
  }catch(e){
    if(tip) tip.textContent = ' · 读不到 ' + date + '：' + e.message
  }finally{
    loadingDay = ''
  }
}

function applyDay(j){
  const date = j.date || cache.day
  cache.day = date
  cache.her = j.her || []
  cache.others = j.others || []
  expanded.tl = false

  paintTimeline()
  renderDays()

  const tip = document.getElementById('day-tip')
  if(tip){
    const isToday = date === cache.today
    const shown = cache.her.length + cache.others.length
    const total = j.total || 0
    tip.textContent = j.exists === false
      ? ' · ' + date + ' 这天还没有记录'
      : ' · ' + date + (isToday ? '（今天）' : '') + ' · 共 ' + total + ' 条'
        + (total > shown ? '，这里显示最近 ' + shown + ' 条' : '')
  }
}

/* ---------- 跨天搜索 ---------- */

// 关键词高亮：不用正则（用户输入的 . * ? 会变语法，模板串里也不方便写转义）
function hl(text, q){
  text = String(text == null ? '' : text)
  q = String(q || '')
  if(!q) return esc(text)
  const low = text.toLowerCase()
  const k = q.toLowerCase()
  let out = ''
  let i = 0
  while(true){
    const j = low.indexOf(k, i)
    if(j < 0){ out += esc(text.slice(i)); break }
    out += esc(text.slice(i, j)) + '<mark>' + esc(text.slice(j, j + k.length)) + '</mark>'
    i = j + k.length
  }
  return out
}

let searchSeq = 0

async function doSearch(){
  const q = (document.getElementById('q').value || '').trim()
  if(!q) return
  const tip = document.getElementById('search-tip')
  const box = document.getElementById('hits')
  document.getElementById('search-view').style.display = ''
  document.getElementById('normal-view').style.display = 'none'
  document.getElementById('q-back').style.display = ''
  tip.textContent = '搜索中…'
  box.innerHTML = ''
  const mine = ++searchSeq
  try{
    const r = await fetch('/api/search?q=' + encodeURIComponent(q))
    const j = await r.json()
    if(!r.ok) throw new Error(j.error || ('HTTP ' + r.status))
    if(mine !== searchSeq) return   // 又搜了新词，这次结果作废
    renderHits(j)
  }catch(e){
    if(mine !== searchSeq) return
    tip.textContent = '搜不动：' + e.message
  }
}

function renderHits(j){
  const tip = document.getElementById('search-tip')
  const box = document.getElementById('hits')
  const hits = j.hits || []
  if(!hits.length){
    tip.textContent = '「' + j.q + '」没搜到，换个词试试'
    box.innerHTML = ''
    return
  }
  tip.textContent = '「' + j.q + '」共 ' + j.total + ' 条 · 跨 ' + j.days + ' 天'
    + (j.total > hits.length ? '，显示最近 ' + hits.length + ' 条' : '')
  let html = ''
  for(let i=0;i<hits.length;i++){
    const h = hits[i]
    // dir=out 时日志里的 who 其实是收件人（机主），标成「她」更不容易看岔
    const tag = h.dir === 'in'
      ? '<span class="who">← ' + esc(h.who) + '</span>'
      : '<span class="who her">她 →</span>'
    let tx
    if(h.kind === 'voice'){
      tx = (h.playable
        ? '<button class="vplay mini" data-src="/api/voice/' + esc(h.vkey) + '.mp3">▶</button> '
        : '<span class="vico">🎙</span> ')
        + hl(h.vtext || h.text, j.q)
    } else {
      tx = hl(h.text, j.q)
    }
    html += '<div class="hit" data-date="' + esc(h.date) + '" title="点一下看这一天">'
      + '<div class="hd">' + esc(h.date.slice(5)) + '<b>' + esc(h.time) + '</b></div>'
      + '<div class="bd">' + tag
      + '<span class="tx">' + tx + '</span></div>'
      + '</div>'
  }
  box.innerHTML = html
}

function clearSearch(){
  document.getElementById('q').value = ''
  document.getElementById('search-view').style.display = 'none'
  document.getElementById('normal-view').style.display = ''
  document.getElementById('q-back').style.display = 'none'
}

// 点搜索结果里的一条：退出搜索、跳到那天
function openFromHit(date){
  if(!date) return
  clearSearch()
  if(date !== cache.day){
    loadDay(date)
  } else {
    paintTimeline()
  }
  window.scrollTo(0, 0)
}

// 日期条/搜索结果点击走事件委托，避免拼 onclick 字符串
document.addEventListener('click', function(e){
  let el = e.target
  while(el && el !== document.body){
    if(el.classList){
      if(el.classList.contains('vplay')){
        playVoice(el)
        return
      }
      // 点语音条本身也能放，不用非得瞄那个小圆钮
      if(el.classList.contains('playable') && el.classList.contains('voice')){
        const b = el.querySelector('.vplay')
        if(b) playVoice(b)
        return
      }
      if(el.classList.contains('day')){
        loadDay(el.getAttribute('data-date'))
        return
      }
      if(el.classList.contains('hit')){
        openFromHit(el.getAttribute('data-date'))
        return
      }
    }
    el = el.parentNode
  }
})

// 今日互动趋势：纯 canvas 手画两条线，不引第三方库
function drawTrend(hourly){
  const cv = document.getElementById('trend')
  if(!cv || !hourly) return
  const w = cv.clientWidth
  if(!w) return
  const hgt = 120
  const dpr = window.devicePixelRatio || 1
  cv.width = Math.round(w*dpr); cv.height = Math.round(hgt*dpr)
  const g = cv.getContext('2d')
  g.setTransform(dpr,0,0,dpr,0,0)
  g.clearRect(0,0,w,hgt)

  const cs = getComputedStyle(document.body)
  const cGrid = (cs.getPropertyValue('--grid')||'').trim() || '#262b33'
  const cAcc = (cs.getPropertyValue('--accent')||'').trim() || '#e8a44f'
  const cGrn = (cs.getPropertyValue('--green')||'').trim() || '#3fb950'
  const cDim = (cs.getPropertyValue('--dim')||'').trim() || '#6e7681'

  const padL = 26, padR = 8, padT = 10, padB = 18
  const iw = Math.max(10, w-padL-padR)
  const ih = hgt-padT-padB

  let max = 1
  for(let i=0;i<hourly.length;i++){
    if(num(hourly[i].in) > max) max = num(hourly[i].in)
    if(num(hourly[i].out) > max) max = num(hourly[i].out)
  }
  max = Math.ceil(max/2)*2
  if(max < 2) max = 2

  // 横网格
  g.strokeStyle = cGrid; g.lineWidth = 1
  for(let i=0;i<=2;i++){
    const y = padT + ih*i/2
    g.beginPath(); g.moveTo(padL,y); g.lineTo(padL+iw,y); g.stroke()
  }
  // X 轴刻度
  g.fillStyle = cDim; g.textAlign = 'center'
  g.font = '10px system-ui,sans-serif'
  const ticks = [0,6,12,18,23]
  for(let i=0;i<ticks.length;i++){
    const x = padL + iw*(ticks[i]/23)
    g.fillText(String(ticks[i]), x, hgt-5)
  }

  const plot = function(key,color){
    g.beginPath()
    for(let i=0;i<hourly.length;i++){
      const x = padL + iw*(i/23)
      const y = padT + ih*(1 - num(hourly[i][key])/max)
      if(i) g.lineTo(x,y); else g.moveTo(x,y)
    }
    g.strokeStyle = color; g.lineWidth = 1.8; g.lineJoin = 'round'; g.stroke()
    g.fillStyle = color
    for(let i=0;i<hourly.length;i++){
      if(!num(hourly[i][key])) continue
      const x = padL + iw*(i/23)
      const y = padT + ih*(1 - num(hourly[i][key])/max)
      g.beginPath(); g.arc(x,y,1.9,0,Math.PI*2); g.fill()
    }
  }
  plot('in', cGrn)
  plot('out', cAcc)

  // Y 轴两侧刻度
  g.fillStyle = cDim; g.textAlign = 'right'
  g.fillText(String(max), padL-4, padT+4)
  g.fillText('0', padL-4, padT+ih)
}

// 近 7 天：每天两根柱子（她说的 / 别人找她）
function drawWeek(week){
  const cv = document.getElementById('week')
  if(!cv || !week || !week.length) return
  const w = cv.clientWidth
  if(!w) return
  const hgt = 130
  const dpr = window.devicePixelRatio || 1
  cv.width = Math.round(w*dpr); cv.height = Math.round(hgt*dpr)
  const g = cv.getContext('2d')
  g.setTransform(dpr,0,0,dpr,0,0)
  g.clearRect(0,0,w,hgt)

  const cs = getComputedStyle(document.body)
  const cGrid = (cs.getPropertyValue('--grid')||'').trim() || '#262b33'
  const cAcc = (cs.getPropertyValue('--accent')||'').trim() || '#e8a44f'
  const cGrn = (cs.getPropertyValue('--green')||'').trim() || '#3fb950'
  const cDim = (cs.getPropertyValue('--dim')||'').trim() || '#6e7681'

  const padL = 26, padR = 8, padT = 10, padB = 20
  const iw = Math.max(10, w-padL-padR)
  const ih = hgt-padT-padB

  let max = 1
  for(let i=0;i<week.length;i++){
    if(num(week[i].in) > max) max = num(week[i].in)
    if(num(week[i].out) > max) max = num(week[i].out)
  }
  max = Math.ceil(max/2)*2
  if(max < 2) max = 2

  g.strokeStyle = cGrid; g.lineWidth = 1
  for(let i=0;i<=2;i++){
    const y = padT + ih*i/2
    g.beginPath(); g.moveTo(padL,y); g.lineTo(padL+iw,y); g.stroke()
  }

  const slot = iw/week.length
  const bw = Math.min(16, Math.max(4, slot/3.2))
  for(let i=0;i<week.length;i++){
    const cx = padL + slot*(i+0.5)
    const ho = ih*(num(week[i].out)/max)
    const hi = ih*(num(week[i].in)/max)
    g.fillStyle = cAcc
    g.fillRect(cx-bw-1, padT+ih-ho, bw, ho)
    g.fillStyle = cGrn
    g.fillRect(cx+1, padT+ih-hi, bw, hi)
    if(i % (slot < 34 ? 2 : 1) === 0){
      g.fillStyle = cDim; g.textAlign = 'center'
      g.font = '10px system-ui,sans-serif'
      g.fillText(String(week[i].day), cx, hgt-6)
    }
  }
  g.fillStyle = cDim; g.textAlign = 'right'
  g.fillText(String(max), padL-4, padT+4)
  g.fillText('0', padL-4, padT+ih)
}

// 词云：字号按出现次数缩放
function renderCloud(words){
  const box = document.getElementById('cloud')
  if(!box) return
  if(!words || !words.length){
    box.innerHTML = '<span class="empty">这几天她还没说多少话</span>'
    return
  }
  let max = 1
  for(let i=0;i<words.length;i++) max = Math.max(max, num(words[i].n))
  box.innerHTML = words.map(function(it){
    const n = num(it.n)
    const ratio = n/max
    const size = Math.round(13 + ratio*12)
    return '<span class="'+(ratio>0.66?'big':'')+'" style="font-size:'+size+'px" title="'+n+' 次">'
      + esc(it.w)+'</span>'
  }).join('')
}

// 体检页四块面板
function renderPanels(d){
  const sv = d.services || {}
  const rows = [
    ['主程序 bridge', sv.bridge, '15500'],
    ['QQ 协议 napcat', sv.napcat, '3000'],
    ['语音 sf-tts', sv.sftts, '10098']
  ]
  const box = document.getElementById('h-services')
  if(box) box.innerHTML = rows.map(function(r){
    return '<div class="row"><span class="rk">'+r[0]+'<small>:'+r[2]+'</small></span>'
      + '<span class="'+(r[1]?'ok-t':'bad-t')+'">'+(r[1]?'在线':'离线')+'</span></div>'
  }).join('')

  const dk = d.disk
  const diskBox = document.getElementById('h-disk')
  if(diskBox){
    if(dk){
      const warn = dk.usedPct >= 85 || dk.freeGB <= 2
      diskBox.innerHTML =
        '<div class="row"><span class="rk">根分区 /</span>'
        + '<span><b>'+dk.usedPct+'%</b> 已用 · 剩 '+dk.freeGB+'G / 共 '+dk.totalGB+'G</span></div>'
        + '<div class="bar"><i class="'+(warn?'warn':'')+'" style="width:'+Math.max(2,Math.min(100,dk.usedPct))+'%"></i></div>'
        + '<div class="trend-tip">'+(warn?'空间偏紧，该清理了':'空间充足')+'</div>'
    } else {
      diskBox.innerHTML = '<div class="empty">读不到磁盘信息</div>'
    }
  }

  const sy = d.system || {}
  const h = d.health || {}
  const procBox = document.getElementById('h-proc')
  if(procBox){
    const list = [
      ['桥已运行', h.online ? Math.floor(num(h.uptime)/60)+' 分钟' : '—'],
      ['会话数', num(h.sessions)],
      ['正在回 / 排队', num(h.running)+' / '+num(h.queued)],
      ['Node 版本', sy.node || '—'],
      ['展示页内存', num(sy.memMB)+' MB'],
      ['系统负载', (sy.loadavg===undefined||sy.loadavg===null) ? '—' : Number(sy.loadavg).toFixed(2)],
      ['CPU 核数', num(sy.cpus)],
      ['主机名', sy.hostname || '—']
    ]
    procBox.innerHTML = list.map(function(r){
      return '<div class="row"><span class="rk">'+r[0]+'</span><span>'+r[1]+'</span></div>'
    }).join('')
  }

  const t = d.today || {}
  const todayBox = document.getElementById('h-today')
  if(todayBox){
    const hr = cache.hourly || []
    let peakH = 0, peakN = 0, tot = 0
    for(let i=0;i<hr.length;i++){
      const c = num(hr[i].in) + num(hr[i].out)
      tot += c
      if(c > peakN){ peakN = c; peakH = i }
    }
    const mood = (d.state && d.state.mood) ? d.state.mood : {}
    const list = [
      ['消息总数', tot+' 条'],
      ['她说的', (t.her?t.her.length:0)+' 条'],
      ['别人找她', (t.others?t.others.length:0)+' 条'],
      ['最活跃时段', peakN ? (peakH+':00 前后 · '+peakN+' 条') : '今天还没有消息'],
      ['情绪强度', (mood.intensity!==undefined ? Number(mood.intensity).toFixed(1) : '–')+' / 5'],
      ['信任值', d.state ? d.state.trust : '–']
    ]
    todayBox.innerHTML = list.map(function(r){
      return '<div class="row"><span class="rk">'+r[0]+'</span><span>'+r[1]+'</span></div>'
    }).join('')
  }

  // 最近几轮自动巡检（drift_check.sh 写的 health-daily.log）
  const ck = d.checks || []
  const ckBox = document.getElementById('h-check')
  if(ckBox){
    if(!ck.length){
      ckBox.innerHTML = '<div class="empty">还没有巡检记录</div>'
    } else {
      ckBox.innerHTML = ck.map(function(c, i){
        const st = String(c.final || c.head || '—')
        const bad = /^(WARN|FAIL)/.test(st)
        const mw = /weight=([0-9]+)/.exec(c.HEART || '')
        const mu = /maskUntil=([0-9]+)/.exec(c.HEART || '')
        const okH = /ok=([A-Za-z]+)/.exec(c.HEALTH || '')
        const onQ = /online=([A-Za-z]+)/.exec(c.QQ || '')
        const dk = String(c.DISK || '')
        const parts = [
          '怨气 '+ (mw ? mw[1] : '–') + (mu && mu[1] !== '0' ? '（冷战至 '+mu[1]+'）' : ''),
          '桥 ' + (okH ? (okH[1] === 'True' ? '正常' : '异常') : '–'),
          'QQ ' + (onQ ? (onQ[1] === 'True' ? '在线' : '离线') : '–'),
          dk ? dk.replace(/^([0-9]+)% used free=(.+)$/, '$1% 已用 · 剩 $2') : ''
        ].filter(Boolean)
        return '<div class="row"><span class="rk">'
          + (bad ? '<b class="bad-t">'+esc(st)+'</b>' : '<b class="ok-t">'+esc(st)+'</b>')
          + '<small>'+(i === 0 ? ' 最近一次' : ' 前 '+i+' 次')+'</small></span>'
          + '<span>'+esc(parts.join(' · '))+'</span></div>'
      }).join('')
    }
  }
}

function showTab(name){
  curTab = name
  const tabs = document.querySelectorAll('.tab')
  for(let i=0;i<tabs.length;i++){
    const on = tabs[i].getAttribute('data-tab') === name
    tabs[i].className = 'tab' + (on?' on':'')
    tabs[i].setAttribute('aria-selected', on ? 'true' : 'false')
    tabs[i].tabIndex = on ? 0 : -1
  }
  const map = { overview:'tab-overview', chat:'tab-chat', health:'tab-health' }
  for(const k in map){
    const el = document.getElementById(map[k])
    if(el) el.style.display = (k===name ? '' : 'none')
  }
  if(name==='overview' && cache.hourly){ drawTrend(cache.hourly); drawWeek(cache.week) }
  try{ localStorage.setItem('qqbot.tab', name) }catch(e){}
  updateJump()
}

// 键盘操作：左右方向键在三个页签之间走
document.addEventListener('keydown', function(e){
  if(e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const el = document.activeElement
  if(!el || !el.classList || !el.classList.contains('tab')) return
  const tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'))
  const i = tabs.indexOf(el)
  if(i < 0) return
  e.preventDefault()
  const step = e.key === 'ArrowRight' ? 1 : tabs.length - 1
  const next = tabs[(i + step) % tabs.length]
  showTab(next.getAttribute('data-tab'))
  next.focus()
})

// 三套主题：绘本纸（默认）→ 晴海晨光 → 深海夜航，按钮上写的是「下一套」
const THEMES = ['paper', 'light', 'dark']
const THEME_NAME = { paper: '绘本纸', light: '暖阳纸白', dark: '琥珀夜航' }
const THEME_KEY = 'qqbot.theme2'

function applyTheme(t){
  if(THEMES.indexOf(t) < 0) t = 'paper'
  document.body.setAttribute('data-theme', t)
  const btn = document.getElementById('theme-btn')
  if(btn){
    const next = THEMES[(THEMES.indexOf(t) + 1) % THEMES.length]
    btn.textContent = THEME_NAME[t]
    btn.title = '当前：' + THEME_NAME[t] + ' · 点一下换成「' + THEME_NAME[next] + '」'
  }
  try{ localStorage.setItem(THEME_KEY, t) }catch(e){}
  // 手机浏览器地址栏/状态栏跟着主题的底色走
  var meta = document.querySelector('meta[name=theme-color]')
  if(meta){
    var bgc = (getComputedStyle(document.body).getPropertyValue('--bg') || '').trim()
    if(bgc) meta.setAttribute('content', bgc)
  }
  if(cache.hourly && curTab==='overview'){ drawTrend(cache.hourly); drawWeek(cache.week) }
}

function toggleTheme(){
  const cur = document.body.getAttribute('data-theme') || 'paper'
  const i = THEMES.indexOf(cur)
  applyTheme(THEMES[(i + 1) % THEMES.length])
}

let lastTotal = null      // 上次看到的今日条数，用来判断有没有新消息
async function load(){
  let d
  try{ d = await (await fetch('/api/state', { headers: authHeaders() })).json() }
  catch(e){
    const st = document.getElementById('stat')
    if(st) st.textContent = '读取失败'
    return
  }

  const h = d.health
  const dot = document.getElementById('dot')
  const prevTotal = lastTotal
  lastTotal = d.today.total
  dot.className = 'dot ' + (h.online?'on':'off')
  // 今天多了消息：状态点跳一下，别让人错过
  if(prevTotal !== null && d.today.total > prevTotal){
    dot.classList.add('pulse')
    setTimeout(function(){ dot.classList.remove('pulse') }, 950)
  }
  document.getElementById('stat').textContent =
    (h.online?'在线':'离线')+' · 已运行 '+Math.floor(num(h.uptime)/60)+' 分钟'
    +' · 今日 '+d.today.total+' 条消息'
    +(h.running?' · 正在回':'')

  renderHealth(d)

  document.getElementById('mood').innerHTML =
    esc(d.state.mood.type)+' <small>'+num(d.state.mood.intensity).toFixed(1)+'/5</small>'+moodDots(d.state.mood.intensity)
    +(d.state.mood.cause?'<br><small>'+esc(d.state.mood.cause)+'</small>':'')
  document.getElementById('act').innerHTML =
    (d.state.activityText?esc(d.state.activityText):esc(d.state.activity||'–'))
  document.getElementById('trust').innerHTML = num(d.state.trust)+' <small>信任</small>'
  document.getElementById('mem').innerHTML =
    num(d.state.memoryCounts.warm)+' <small>温 · '+num(d.state.memoryCounts.cold)+' 冷</small>'

  cache.hourly = d.today.hourly || []
  cache.today = d.today.date || cache.today
  cache.days = d.days || []
  // 只有「正在看今天」时才让轮询覆盖，不然会把翻到的历史日顶回今天
  if(!cache.day || cache.day === cache.today){
    cache.day = cache.today
    cache.her = mergeLocalWeb(d.today.her, cache.her)
    cache.others = mergeLocalWeb(d.today.others, cache.others)
    paintTimeline()
  }
  renderDays()

  // 趋势图 + 一句话总结
  const tip = document.getElementById('trend-tip')
  const hr = cache.hourly
  let peakH = 0, peakN = 0, tot = 0
  for(let i=0;i<hr.length;i++){
    const c = num(hr[i].in) + num(hr[i].out)
    tot += c
    if(c > peakN){ peakN = c; peakH = i }
  }
  if(tip) tip.textContent = peakN
    ? ('全天 '+tot+' 条 · 最活跃 '+peakH+' 点前后（'+peakN+' 条）')
    : '今天还没有消息'

  // 近 7 天 + 词云
  cache.week = d.week || []
  const wk = cache.week
  let wsum = 0
  for(let i=0;i<wk.length;i++) wsum += num(wk[i].in) + num(wk[i].out)
  const wtip = document.getElementById('week-tip')
  if(wtip) wtip.textContent = wk.length ? (wk.length+' 天共 '+wsum+' 条 · 每根柱子是一天') : '还没有历史数据'
  renderCloud(d.words || [])
  if(curTab==='overview'){ drawTrend(cache.hourly); drawWeek(cache.week) }

  renderPanels(d)

  const un = d.state.unsaid || []
  const unsec = document.getElementById('unsection')
  if(un.length){
    unsec.style.display = ''
    document.getElementById('unsaid').innerHTML =
      un.map(t=>'<div class="note">'+esc(t)+'</div>').join('')
  } else {
    unsec.style.display = 'none'
  }
}

async function say(){
  const t0 = document.getElementById('tok')
  const tok = (t0.value || '').trim()
  const hint=prompt('想让她跟机主说什么？','我这边有人在看网页，跟机主打声招呼')
  if(hint===null) return
  const out=document.getElementById('sayout')
  out.textContent='发送中…'
  try{
    const r=await fetch('/api/say',{method:'POST',
      headers:{'content-type':'application/json','authorization':'Bearer '+tok},
      body:JSON.stringify({hint})})
    const j=await r.json()
    out.textContent = r.ok ? ('已发：'+j.text) : ('失败：'+(j.error||r.status))
  }catch(e){ out.textContent='失败：'+e.message }
}

/* ---------- 网页对话 ---------- */

/** 浏览器侧的会话号：只用来在服务端内存里串上下文，重启/换设备就换一串。 */
let webSid = ''
try{ webSid = localStorage.getItem('qqbot.sid') || '' }catch(e){}
if(!webSid){
  webSid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  try{ localStorage.setItem('qqbot.sid', webSid) }catch(e){}
}
let webBusy = false

function setWTip(s){
  const t = document.getElementById('wtip')
  if(t) t.textContent = s
}

/** 网页对话没有锁了：输入框一直在，谁进来都能说两句。 */
function setWState(){
  const send = document.getElementById('wrow-send')
  if(send) send.style.display = 'flex'
  // 走 http 打开时浏览器不给麦克风，先把预期讲清楚，别让人按了以为是坏的
  if(!micOK()){
    const m = micEl()
    if(m) m.title = '按一下选一段录音传上来（http 页面开不了麦克风）'
  }
}

/** 展示页不吃口令；要她在 QQ 里说话那条自己带 token。 */
function authHeaders(){
  return {}
}

/** 轮询拿回来的列表是服务端的真相，本地刚发出去的还没落盘。
 *  合并时只补「本地有、远端没有」的网页消息，不覆盖任何 QQ 记录。 */
function mergeLocalWeb(remote, local){
  const out = (remote || []).slice()
  const seen = {}
  for(let i=0;i<out.length;i++) seen[out[i].time+'|'+out[i].dir+'|'+out[i].text] = 1
  const loc = local || []
  for(let i=0;i<loc.length;i++){
    const m = loc[i]
    if(m.src !== 'web') continue
    if(seen[m.time+'|'+m.dir+'|'+m.text]) continue
    out.push(m)
  }
  return out
}

function nowHms(){
  const d = new Date(), p = n => String(n).padStart(2, '0')
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/** 拿今日剩余额度（不要口令，服务端按 ip 数） */
async function refreshQuota(){
  try{
    const r = await fetch('/api/webchat/ping')
    const j = await r.json().catch(function(){ return {} })
    const wl = document.getElementById('wleft')
    if(wl && r.ok) wl.textContent = j.left < 0 ? '随便聊，今天不限量' : '今天还能聊 ' + j.left + ' 句'
    const dm = document.getElementById('ds-model')
    if(dm && r.ok && j.model) dm.textContent = j.model
  }catch(e){}
}

// 「她正在敲字」那个点点：轮询会重绘整个时间线，所以状态得单独记，
// 重绘完再补回去，不然每 10 秒就闪一下没了。
let typingOn = false

function showTyping(on){
  typingOn = !!on
  const box = document.getElementById('tl')
  if(!box) return
  const el = document.getElementById('typing')
  if(!on){ if(el) el.remove(); return }
  if(el) return
  appendTyping(box)
}

function appendTyping(box){
  const el = document.createElement('div')
  el.id = 'typing'
  el.className = 'tline out typing'
  el.innerHTML = '<div class="avt"><img src="/avatar.jpg" alt="大肥鱼"></div>'
    + '<div class="tmain"><div class="tmeta">' + nowHms() + '</div>'
    + '<div class="bb"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div></div>'
  box.appendChild(el)
  el.scrollIntoView({ block: 'nearest' })
}

function scrollTlBottom(){
  freshCount = 0
  const list = document.querySelectorAll('#tl .tline')
  if(!list.length) return
  setTimeout(function(){ list[list.length - 1].scrollIntoView({ block: 'nearest' }) }, 30)
}

// 「回到最新」：页面滚远了才冒出来，免得一直挡着内容
function updateJump(){
  const btn = document.getElementById('jump-btn')
  if(!btn) return
  if(curTab !== 'chat'){ btn.classList.remove('on'); return }
  const far = window.innerHeight + window.scrollY < document.body.scrollHeight - 520
  btn.classList.toggle('on', far)
  // 已经看到最新了，计数就别一直挂着
  if(!far) freshCount = 0
  btn.textContent = freshCount > 0 ? ('↓ 最新 · ' + freshCount) : '↓ 最新'
}
window.addEventListener('scroll', updateJump, { passive: true })

/* ---- 网页里发语音：有麦克风就现场录，没有就传一段录音 ---- */

let rec = null, recChunks = [], recStart = 0, recTick = null, recBlobType = 'audio/webm'

// 线描麦克风：跟着 currentColor 走，不用彩色 emoji，暖色背景下才不跳
const MIC_SVG = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9.2" y="3" width="5.6" height="10.4" rx="2.8"></rect><path d="M6.6 11.4a5.4 5.4 0 0 0 10.8 0"></path><path d="M12 16.8V20"></path><path d="M9.2 20h5.6"></path></svg>'
const VICO = MIC_SVG.replace('width="17" height="17"', 'width="13" height="13"')

function micEl(){ return document.getElementById('wmic') }

/** 只有 https / localhost 才给麦克风权限，http 的公网地址会被浏览器直接拒掉 */
function micOK(){
  return !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder)
}

function paintMic(on, sec){
  const b = micEl()
  if(!b) return
  b.className = 'wmic' + (on ? ' on' : '')
  b.innerHTML = on ? ('<span class="mstop"></span>' + (sec||0) + '″') : MIC_SVG
  b.title = on ? '再按一下就发出去' : '按一下开始说，再按一下发出去'
}

function toggleRec(){
  if(rec){ stopRec(); return }
  if(webBusy) return
  if(!micOK()){
    // http 页面上浏览器不给开麦，退一步：让用户传一段录音（手机上会直接调起录音机）
    setWTip('这个页面是 http，浏览器不给开麦克风。点开文件选择，手机可以直接录，电脑传一段录音也行。')
    const f = document.getElementById('wfile')
    if(f) f.click()
    return
  }
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    .then(function(stream){
      recChunks = []
      recBlobType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus'
        : (MediaRecorder.isTypeSupported('audio/mp4') ? 'audio/mp4' : '')
      rec = recBlobType ? new MediaRecorder(stream, { mimeType: recBlobType }) : new MediaRecorder(stream)
      rec.ondataavailable = function(e){ if(e.data && e.data.size) recChunks.push(e.data) }
      rec.onstop = function(){
        stream.getTracks().forEach(function(t){ t.stop() })
        const useType = recBlobType || rec.mimeType || 'audio/webm'
        const blob = new Blob(recChunks, { type: useType })
        const dur = Math.max(1, Math.round((Date.now() - recStart) / 1000))
        rec = null
        paintMic(false)
        if(recTick){ clearInterval(recTick); recTick = null }
        if(dur < 1 || blob.size < 1500){ setWTip('太短了，按住多说两句'); return }
        sendVoiceBlob(blob, dur)
      }
      rec.start(200)
      recStart = Date.now()
      paintMic(true, 0)
      setWTip('正在听…说完再按一下麦克风')
      recTick = setInterval(function(){ paintMic(true, Math.round((Date.now() - recStart) / 1000)) }, 250)
    })
    .catch(function(e){
      setWTip('麦克风打不开：' + (e && (e.name || e.message) || '被拒了') + '（也可以再点一下麦克风改用上传录音）')
    })
}

function stopRec(){
  if(!rec) return
  if(recTick){ clearInterval(recTick); recTick = null }
  try{ rec.stop() }catch(e){}
}

function sendVoiceFile(inp){
  const f = inp.files && inp.files[0]
  inp.value = ''
  if(!f) return
  if(f.size > 6 * 1024 * 1024){ setWTip('文件太大，一分钟以内就好'); return }
  sendVoiceBlob(f, 0)
}

/** 语音气泡先挂上去，识别 + 回复回来再补文字 */
async function sendVoiceBlob(blob, dur){
  if(webBusy) return
  if(cache.day && cache.today && cache.day !== cache.today){
    setWTip('你正在看 ' + cache.day + ' 的历史，切回「今天」才能接着聊')
    return
  }
  webBusy = true
  const you = { time: nowHms(), dir: 'in', text: '', who: '你', kind: 'voice', src: 'web', webvoice: true, dur: dur }
  cache.others.push(you)
  paintTimeline()
  scrollTlBottom()
  showTyping(true)
  setWTip('在听你刚说的话…')
  try{
    const r = await fetch('/api/webvoice', {
      method: 'POST',
      headers: { 'content-type': blob.type || 'application/octet-stream', 'x-sid': webSid, 'x-dur': String(dur || 0) },
      body: blob,
    })
    const j = await r.json().catch(function(){ return {} })
    showTyping(false)
    if(!r.ok){
      const i = cache.others.indexOf(you)
      if(i >= 0) cache.others.splice(i, 1)
      paintTimeline()
      setWTip(j.error || ('没发出去（' + r.status + '）'))
      return
    }
    you.time = j.you.time
    you.text = j.you.text
    you.dur = j.you.dur || dur
    cache.her.push(j.her)
    paintTimeline()
    scrollTlBottom()
    setWTip('')
    if(j.left !== undefined){ const wl = document.getElementById('wleft'); if(wl) wl.textContent = j.left < 0 ? '随便聊，今天不限量' : '今天还能聊 ' + j.left + ' 句' }
  }catch(e){
    showTyping(false)
    const i = cache.others.indexOf(you)
    if(i >= 0) cache.others.splice(i, 1)
    paintTimeline()
    setWTip('连不上：' + e.message)
  }finally{
    webBusy = false
  }
}

async function sendWeb(){
  if(webBusy) return
  if(cache.day && cache.today && cache.day !== cache.today){
    setWTip('你正在看 ' + cache.day + ' 的历史，切回「今天」才能接着聊')
    return
  }
  const el = document.getElementById('wmsg')
  const text = (el.value || '').trim()
  if(!text) return
  webBusy = true
  const btn = document.getElementById('wbtn')
  btn.disabled = true
  btn.textContent = '…'
  setWTip('')
  // 先把你说的挂到右边，别对着空屏等（访客视角：自己靠右，她靠左）
  const you = { time: nowHms(), dir: 'in', text: text, who: '你', kind: 'text', src: 'web' }
  cache.others.push(you)
  el.value = ''
  paintTimeline()
  scrollTlBottom()
  showTyping(true)
  try{
    const r = await fetch('/api/webchat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: text, sid: webSid }),
    })
    const j = await r.json().catch(function(){ return {} })
    showTyping(false)
    if(!r.ok){
      // 她说不上话：撤回刚才那条乐观的独白，把话还回输入框
      const i = cache.others.indexOf(you)
      if(i >= 0) cache.others.splice(i, 1)
      paintTimeline()
      setWTip(j.error || ('没发出去（' + r.status + '）'))
      el.value = text
      return
    }
    you.time = j.you.time
    cache.her.push(j.her)
    paintTimeline()
    scrollTlBottom()
  }catch(e){
    showTyping(false)
    const i = cache.others.indexOf(you)
    if(i >= 0) cache.others.splice(i, 1)
    paintTimeline()
    setWTip('连不上：' + e.message)
    el.value = text
  }finally{
    webBusy = false
    btn.disabled = false
    btn.textContent = '发'
  }
}

// 启动：恢复上次的主题和标签，然后开始拉数据
let initTheme = 'paper', initTab = 'overview'
try{
  initTheme = localStorage.getItem(THEME_KEY) || 'paper'
  initTab = localStorage.getItem('qqbot.tab') || 'overview'
}catch(e){}
applyTheme(initTheme)
showTab(initTab)
setWState()
// 实时推送：服务端一有动静就推，页面立刻刷；断了也不怕，下面还有 10 秒轮询兜底
try{
  var es = new EventSource('/api/stream')
  es.addEventListener('change', function(){ load() })
  es.onerror = function(){ /* 断了就靠轮询 */ }
}catch(e){}
// 先验一下存着的口令，再拉数据 —— 不然第一次拿到的只是不含网页对话的公开视图
refreshQuota().then(function(){ load() })
// 页面切到后台就停轮询：省电，也免得回来时一堆请求排队
let pollTimer = null
function startPoll(){ if(!pollTimer) pollTimer = setInterval(load, 10000) }
function stopPoll(){ if(pollTimer){ clearInterval(pollTimer); pollTimer = null } }
document.addEventListener('visibilitychange', function(){
  if(document.hidden) stopPoll()
  else { load(); startPoll() }
})
startPoll()
// 另外两套主题的背景图提前拉好：切主题时不会空一瞬
setTimeout(function(){
  ;['/bg/bg-light-a.webp','/bg/bg-light-b.webp','/bg/bg-dark-a.webp'].forEach(function(u){
    var im = new Image(); im.src = u
  })
}, 1200)
window.addEventListener('resize', function(){ if(cache.hourly){ drawTrend(cache.hourly); drawWeek(cache.week) } })
</script>
<script>
(function(){
  var d = new Date()
  var wd = ['日','一','二','三','四','五','六'][d.getDay()]
  var sd = document.getElementById('stamp-day')
  if(sd) sd.textContent = d.getFullYear() + '.' + (d.getMonth()+1) + '.' + d.getDate() + ' 周' + wd

  function draw(anim){
    if(typeof rough === 'undefined') return
    var u = document.getElementById('rl-title')
    if(u){
      var h1 = document.querySelector('h1')
      var w = h1 ? Math.round(h1.getBoundingClientRect().width) : 140
      u.setAttribute('width', w)
      u.setAttribute('viewBox', '0 0 ' + w + ' 16')
      u.innerHTML = ''
      var r = rough.svg(u)
      // rough.js v4 的绘制方法只把节点返回给你，不会自己挂上去，得手动 append
      u.appendChild(r.line(1, 9, w - 1, 10, { stroke:'#000000', strokeWidth:2.4, roughness:1.8, bowing:1.4,
        strokeLinecap:'round', animation: anim ? { duration: 700, delay: 220 } : false }))
    }
    var bx = document.getElementById('rl-box')
    var sec = document.getElementById('sketch')
    if(bx && sec){
      var b = sec.getBoundingClientRect()
      // 速写区这会儿可能还藏着（在别的页签上），量不到尺寸就先不画
      if(b.width < 60 || b.height < 40){ return }
      bx.innerHTML = ''
      var r2 = rough.svg(bx)
      bx.appendChild(r2.rectangle(3, 3, Math.max(20, b.width - 6), Math.max(20, b.height - 6),
        { stroke:'#000000', strokeWidth:0.9, roughness:2.6, bowing:1.1,
          animation: anim ? { duration: 800, delay: 480 } : false }))
    }
  }
  draw(true)
  window.addEventListener('resize', function(){ draw(false) })
  if(document.fonts && document.fonts.ready){ document.fonts.ready.then(function(){ draw(false) }) }
  // 速写区一开始可能是藏着的，切到「今天」再量一次尺寸重画
  if(typeof window.showTab === 'function'){
    var origShowTab = window.showTab
    window.showTab = function(){
      var r = origShowTab.apply(this, arguments)
      draw(false)
      return r
    }
  }
})();
</script>

</body>
</html>
`

// 公网地址不进仓库：部署时用环境变量给，没给就写成「一台云服务器」
const PUBLIC_HOST = process.env.SHOWCASE_PUBLIC_HOST || '一台云服务器'
const PAGE = PAGE_RAW.split('__PUBLIC_HOST__').join(PUBLIC_HOST)

// ---- 实时推送（SSE）----
// 桥把新消息写进 logs/、把情绪写进 state/，这边一有变化就推给页面，
// 不用干等 10 秒轮询。页面断线也不慌，客户端还留着轮询兜底。
const SSE = new Set()
let sseTimer = null
function sseBroadcast(){
  if(sseTimer) return
  sseTimer = setTimeout(function(){
    sseTimer = null
    if(!SSE.size) return
    const payload = 'event: change\ndata: {"at":' + Date.now() + '}\n\n'
    for(const res of SSE){
      try { res.write(payload) } catch(e) { SSE.delete(res) }
    }
  }, 400)
}
function sseWatch(){
  const dirs = [LOG_DIR, ARCHIVE_DIR, STATE_DIR]
  for(const d of dirs){
    try { fs.watch(d, function(){ sseBroadcast() }) }
    catch(e) { /* 目录不在就算了，客户端还有轮询兜底 */ }
  }
}
sseWatch()

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const path = url.pathname

  try {
    if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
      return send(res, 200, 'text/html; charset=utf-8', PAGE)
    }

    // 实时流：页面订阅后，聊天日志或状态一变就推一条 change
    if (req.method === 'GET' && path === '/api/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write('retry: 3000\n\n')
      SSE.add(res)
      // 心跳：中间有隧道/反代，空闲久了连接会被掐掉
      const hb = setInterval(function(){ try { res.write(': ping\n\n') } catch(e){} }, 25000)
      req.on('close', function(){ clearInterval(hb); SSE.delete(res) })
      return
    }

    // 她的头像：/avatar.jpg（只读一个固定文件，带长缓存）
    // avatar.jpg 本来就是做 QQ 表情用的形象图，展示页用它不新增暴露面。
    if (req.method === 'GET' && path === '/avatar.jpg') {
      let buf
      // 注意：处理函数里 const path = url.pathname 把 node:path 模块遮住了，
      // 所以这里必须用字符串拼接，不能写 path.join()
      try { buf = fs.readFileSync(TOOLS_DIR + '/avatar.jpg') }
      catch { return json(res, 404, { error: '没有头像' }) }
      res.writeHead(200, {
        'content-type': 'image/jpeg',
        'content-length': buf.length,
        'cache-control': 'public, max-age=604800',
      })
      return res.end(buf)
    }

    // 页面照片：/photos/hero-notebook.jpg 这类，文件名写死白名单，不做目录穿越
    if (req.method === 'GET' && path.startsWith('/photos/')) {
      const pname = path.slice('/photos/'.length)
      if (!/^[a-z0-9-]+\.(jpg|webp|png)$/.test(pname)) return json(res, 400, { error: '没有这张照片' })
      const pmime = pname.endsWith('.webp') ? 'image/webp' : (pname.endsWith('.png') ? 'image/png' : 'image/jpeg')
      let pbuf
      // 注意：处理函数里 const path = url.pathname 遮蔽了 node:path 模块，
      // 这里必须字符串拼接，不能写 path.join()
      try { pbuf = fs.readFileSync(TOOLS_DIR + '/photos/' + pname) }
      catch { return json(res, 404, { error: '没有这张照片' }) }
      res.writeHead(200, {
        'content-type': pmime,
        'content-length': pbuf.length,
        'cache-control': 'public, max-age=86400',
      })
      return res.end(pbuf)
    }

    // 品牌标记：/logo/deepseek.svg（官方图标，白名单单文件）
    if (req.method === 'GET' && path === '/logo/deepseek.svg') {
      let lbuf
      try { lbuf = fs.readFileSync(TOOLS_DIR + '/logo/deepseek.svg') }
      catch { return json(res, 404, { error: '没有这个标记' }) }
      res.writeHead(200, {
        'content-type': 'image/svg+xml; charset=utf-8',
        'content-length': lbuf.length,
        'cache-control': 'public, max-age=604800',
      })
      return res.end(lbuf)
    }

    // 手绘库：/vendor/rough.js（本地托管，不吃 CDN 运行时）
    if (req.method === 'GET' && path === '/vendor/rough.js') {
      let rbuf
      try { rbuf = fs.readFileSync(TOOLS_DIR + '/vendor/rough.js') }
      catch { return json(res, 404, { error: '没有这个库' }) }
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'content-length': rbuf.length,
        'cache-control': 'public, max-age=604800',
      })
      return res.end(rbuf)
    }

    // 背景图：/bg/bg-light-a.webp 这类，文件名写死白名单，不做目录穿越
    if (req.method === 'GET' && path.startsWith('/bg/')) {
      const key = path.slice('/bg/'.length).replace(/\.webp$/, '')
      if (!/^bg-(light|dark)-[a-z]$/.test(key)) return json(res, 400, { error: '没有这张图' })
      let buf
      try {
        buf = fs.readFileSync(BG_DIR + '/' + key + '.webp')
      } catch {
        return json(res, 404, { error: '没有这张图' })
      }
      res.writeHead(200, {
        'content-type': 'image/webp',
        'content-length': buf.length,
        'cache-control': 'public, max-age=604800',
      })
      return res.end(buf)
    }

    // 只读接口：任何人都能看，但内容是脱敏后的
    if (req.method === 'GET' && path === '/api/state') {
      const today = dayKey()
      const { lines, hourly, total } = readChat(today)
      const { her, others } = splitChat(lines)
      // 网页里聊的也并入今天：否则轮询一覆盖，刚聊的那几句就从页面上消失了。
      // 只有持口令的人才看得到——网页对话是私事，公开视图里不该出现。
      const adminView = isAdmin(req)
      const webToday = adminView ? readWebChat(today) : []
      for (const m of webToday) (m.dir === 'out' ? her : others).push(m)
      const health = await bridgeHealth()
      const state = readState()
      const [services, disk] = await Promise.all([
        serviceStatus(health.online),
        Promise.resolve(diskInfo()),
      ])
      return json(res, 200, {
        health,
        state,
        services,
        disk,
        today: {
          date: today,
          total: (total ?? lines.length) + webToday.length,
          her,
          others,
          hourly,
        },
        // 有聊天记录的日子（倒序），聊天页用它做日期切换
        days: listChatDays(adminView),
        // 近 7 天每天收发条数 + 她最近常说的词（都是只读统计）
        week: weekTrend(14),
        words: wordCloud(14, 16),
        checks: healthLog(4),
        // 体检页要看的东西：进程自身 + 主机。都是只读的公开信息，不含密钥。
        system: {
          node: process.version,
          hostname: os.hostname(),
          memMB: Math.round(process.memoryUsage().rss / 1048576),
          loadavg: Number(os.loadavg()[0].toFixed(2)),
          cpus: os.cpus().length,
          showcaseUptime: Math.floor((Date.now() - STARTED_AT) / 1000),
          time: new Date().toISOString(),
        },
        server: {
          time: new Date().toISOString(),
          host: os.hostname(),
        },
      })
    }

    // 按天取历史聊天：/api/chat?date=2026-11-20
    // 只接受 YYYY-MM-DD，路径拼死，不接受任意文件名。
    if (req.method === 'GET' && path === '/api/chat') {
      const want = String(url.searchParams.get('date') || '').trim()
      const date = /^\d{4}-\d{2}-\d{2}$/.test(want) ? want : dayKey()
      // 按天翻是用户主动点的，可以多给一点；轮询的今日数据仍走 200 条
      const { lines, hourly, total } = readChat(date, 600)
      const { her, others } = splitChat(lines)
      // 网页里聊的那几句也进同一条时间线（src='web'，前端标个小角）。
      // 只给持口令的人，别人看到的仍是纯 QQ 记录。
      const adminView = isAdmin(req)
      const web = adminView ? readWebChat(date) : []
      for (const m of web) (m.dir === 'out' ? her : others).push(m)
      return json(res, 200, {
        date,
        today: date === dayKey(),
        total: (total ?? lines.length) + web.length,
        her,
        others,
        hourly,
        // 明文或归档里任一份在，或者网页里聊过，就算这天有记录
        exists: fs.existsSync(LOG_DIR + '/chat-' + date + '.log')
          || fs.existsSync(ARCHIVE_DIR + '/chat-' + date + '.log.gz')
          || web.length > 0,
        gz: !fs.existsSync(LOG_DIR + '/chat-' + date + '.log') && web.length === 0,
      })
    }

    // 网页对话：打开就能聊，不要口令。
    // 她的话不经过 QQ、不进日志、不进记忆，只活在这次浏览的进程内存里；
    // 花的是机主的 token，所以额度按 ip 数（同样只在内存，重启归零）。
    if (req.method === 'GET' && path === '/api/webchat/ping') {
      const ip = clientIp(req)
      return json(res, 200, {
        ok: true,
        model: DS_MODEL,
        left: leftFor(ip),
        perIpDay: WEB_PER_IP_DAY,
        voicePerIpDay: WEB_VOICE_PER_IP_DAY,
      })
    }

    if (req.method === 'POST' && path === '/api/webchat') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', c => { body += c; if (body.length > 20_000) req.destroy() })
      req.on('end', async () => {
        try {
          const o = JSON.parse(body || '{}')
          const text = String(o.text ?? '').trim().slice(0, WEB_TEXT_MAX)
          if (!text) return json(res, 400, { error: '说点什么' })
          const r = await chatTurn({
            text,
            sid: String(o.sid || '').slice(0, 40),
            ip: clientIp(req),
          })
          return json(res, r.code, r.body)
        } catch (error) {
          return json(res, 500, { error: String(error.message) })
        }
      })
      return
    }

    // 网页里发语音：请求体就是音频二进制（webm/opus、mp4 都行），
    // sid 和时长走请求头，省得为了加两个字段再套一层 base64 撑大 33%。
    if (req.method === 'POST' && path === '/api/webvoice') {
      if (!asrKey()) return json(res, 503, { error: '这台机器没配语音识别' })
      const ip = clientIp(req)
      const q = webQuota(ip)
      if (!WEB_UNLIMITED) {
        if (q.day >= WEB_PER_DAY) {
          return json(res, 429, { error: '今天全站聊够 ' + WEB_PER_DAY + ' 句了，她歇一会儿，明天再来' })
        }
        if (q.ipDay >= WEB_PER_IP_DAY) {
          return json(res, 429, { error: '你一个人今天聊了 ' + WEB_PER_IP_DAY + ' 句，给别人留点，明天接着来' })
        }
        if (q.ipVoice >= WEB_VOICE_PER_IP_DAY) {
          return json(res, 429, { error: '今天语音发够 ' + WEB_VOICE_PER_IP_DAY + ' 条了，打字也一样' })
        }
      }
      const chunks = []
      let n = 0
      let tooBig = false
      req.on('data', c => {
        n += c.length
        if (n > WEB_AUDIO_MAX) { tooBig = true; req.destroy(); return }
        chunks.push(c)
      })
      req.on('end', async () => {
        if (tooBig) return json(res, 413, { error: '太长啦，一分钟以内就好' })
        try {
          const buf = Buffer.concat(chunks)
          if (buf.length < 2000) return json(res, 400, { error: '太短了，按住多说一会儿' })
          const text = await transcribeAudio(buf)
          if (!text) return json(res, 400, { error: '没听清，再说一遍？' })
          let sid = ''
          try { sid = decodeURIComponent(String(req.headers['x-sid'] || '')).slice(0, 40) } catch { sid = '' }
          const dur = Math.max(0, Math.min(180, Number(req.headers['x-dur'] || 0) || 0))
          const r = await chatTurn({ text, sid, ip, kind: 'voice', dur })
          // 语音按成功条数单独计（TTS 是按字计费的，跟文字分开算）
          if (r.code === 200) ipDayBump(WEB_MEM.voiceDay, ip)
          return json(res, r.code, r.body)
        } catch (error) {
          return json(res, 502, { error: String(error.message) })
        }
      })
      return
    }

    if ((path === '/api/webchat' || path === '/api/webvoice') && req.method !== 'POST') {
      return json(res, 405, { error: '用 POST' })
    }

    // 语音文件：/api/voice/<20位hex>.mp3
    // 只认缓存目录里真实存在的那几个键，不接受任意路径。
    if (req.method === 'GET' && path.startsWith('/api/voice/')) {
      const key = path.slice('/api/voice/'.length).replace(/\.mp3$/, '')
      if (!/^[0-9a-f]{20}$/.test(key)) return json(res, 400, { error: '文件名不对' })
      let buf
      try {
        buf = fs.readFileSync(VOICE_DIR + '/' + key + '.mp3')
      } catch {
        return json(res, 404, { error: '这条语音的缓存已经被清掉了' })
      }
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': buf.length,
        'cache-control': 'public, max-age=86400',
      })
      return res.end(buf)
    }

    // 网页对话里合成出来的语音：/api/wvoice/<20位hex>.mp3（只活在内存里）
    if (req.method === 'GET' && path.startsWith('/api/wvoice/')) {
      const key = path.slice('/api/wvoice/'.length).replace(/\.mp3$/, '')
      if (!/^[0-9a-f]{20}$/.test(key)) return json(res, 400, { error: '文件名不对' })
      const hit = WEB_MEM.voice.get(key)
      if (!hit) return json(res, 404, { error: '这条语音没留下来（重启后就没了）' })
      const buf = hit.buf
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': buf.length,
        'cache-control': 'no-store',
      })
      return res.end(buf)
    }

    // 跨天搜索：/api/search?q=晚安（只读，内容照样打码）
    if (req.method === 'GET' && path === '/api/search') {
      const q = String(url.searchParams.get('q') || '').slice(0, 50)
      if (!q.trim()) return json(res, 400, { error: '给个关键词' })
      return json(res, 200, searchChat(q))
    }

    // 写操作：要口令
    if (req.method === 'POST' && path === '/api/say') {
      if (!ADMIN_TOKEN) {
        return json(res, 503, { error: '服务端没有配置 SHOWCASE_TOKEN，写操作已停用' })
      }
      if (!isAdmin(req)) {
        return json(res, 401, { error: '口令不对' })
      }
      let body = ''
      req.setEncoding('utf8')
      req.on('data', c => { body += c; if (body.length > 20_000) req.destroy() })
      req.on('end', async () => {
        try {
          const o = JSON.parse(body || '{}')
          const hint = String(o.hint ?? '').trim().slice(0, 300)
          // 2026-12-10：收件人固定成机主。
          // 原来读客户端传的 o.to —— 拿到口令的人就能让这条 QQ 号
          // 给任意 QQ 号发消息，等于把她的身份交出去了。
          // 现在口令只代表「可以让她说话」，不代表「可以让她对谁说话」。
          const to = OWNER_QQ
          const res2 = await fetch(`${BRIDGE}/say`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ to, hint }),
            signal: AbortSignal.timeout(120_000),
          })
          const j = await res2.json().catch(() => ({}))
          if (!res2.ok) return json(res, 502, { error: j.message || ('桥返回 ' + res2.status) })
          return json(res, 200, { ok: true, text: j.text ?? '' })
        } catch (error) {
          return json(res, 500, { error: String(error.message) })
        }
      })
      return
    }

    if (path === '/api/say' && req.method === 'GET') {
      return json(res, 405, { error: '用 POST' })
    }

    return json(res, 404, { error: '没有这个页面' })
  } catch (error) {
    return json(res, 500, { error: String(error.message) })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`展示页已启动: http://${HOST}:${PORT}  (口令: ${ADMIN_TOKEN ? '已配置' : '未配置——写操作停用'})`)
})
