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
<style>
*{box-sizing:border-box}
/* 双主题：默认「深海夜航」（暗），body[data-theme=light] 是「晴海晨光」 */
:root{
  --bg:#1d1611;--fg:#f1e8db;--muted:#b4a390;--dim:#8e7d6b;--line:#4b3a2b;
  --font-display:"KaiTi","STKaiti","Kaiti SC","楷体","Songti SC","STSong","SimSun",serif;
  --font-body:"Microsoft YaHei","PingFang SC",system-ui,-apple-system,sans-serif;
  --card:#2a211a;--card2:#342820;--accent:#e8a44f;--green:#7fa86a;--red:#d9563f;
  --orange:#e8913f;--warn:#d8a03a;--band:#241c15;--dotoff:#4a3b2e;--grid:#3d3125;
  --notebg:#1a1712;--noteline:#7a5a2b;--notefg:#e8d5b5;--btn:#b4563c;--btnhover:#c4684d;
  /* 暖色背景图：三套主题各一张，上面再压一层同色遮罩，保证正文对比度 */
  --bgimg:url(/bg/bg-dark-a.webp);--bgveil:rgba(18,14,10,.50);
  --hero-sky:#243040;--hero-hill:#31443a;--hero-ground:#2b2620;--hero-brick:#8c4a37;--hero-brick2:#a25c44;
  --hero-paper:#d9cdb4;--hero-roof:#3f5c3a;--hero-tree:#2f4a31;--hero-tree2:#3d5c3c;--hero-trunk:#4a3729;
}
body[data-theme="light"]{
  --bg:#f7f2e9;--fg:#2b241c;--muted:#6b6152;--dim:#8a7d69;--line:#e3d8c6;
  --card:#fffdf7;--card2:#f7ecdb;--accent:#b4563c;--green:#5c7c4f;--red:#bf3a2b;
  --orange:#c2610b;--warn:#a9600a;--band:#f1e8d5;--dotoff:#e0d5c2;--grid:#e6dcc9;
  --notebg:#fffaf0;--noteline:#e3bf85;--notefg:#7a5620;--btn:#b4563c;--btnhover:#9d4630;
  --bgimg:url(/bg/bg-light-a.webp);--bgveil:rgba(247,242,233,.62);
  --hero-sky:#d9e8ea;--hero-hill:#a9bf88;--hero-ground:#efe5c9;--hero-brick:#b4563c;--hero-brick2:#c4684d;
  --hero-paper:#fbf7ec;--hero-roof:#5c7c4f;--hero-tree:#4e6e45;--hero-tree2:#6e8f5e;--hero-trunk:#8a6642;
}

/* 绘本风：奶油纸底 + 砖红 + 橄榄绿 + 深墨描边（默认主题） */
body[data-theme="paper"]{
  --bg:#f5efdf;--fg:#2e2a24;--muted:#5f5647;--dim:#8a7d69;--line:#d8cdb3;
  --card:#fffdf3;--card2:#fbefd8;--accent:#b4563c;--green:#5c7c4f;--red:#bf3a2b;
  --orange:#c97b2a;--warn:#a9701a;--band:#f1e8d3;--dotoff:#e2d8c1;--grid:#e3d9c1;
  --notebg:#fff8e8;--noteline:#e0c48e;--notefg:#7a5620;--btn:#b4563c;--btnhover:#9d4630;
  --hero-sky:#cbdee4;--hero-hill:#9db37e;--hero-ground:#e8dcc0;--hero-brick:#b4563c;
  --hero-brick2:#c4684d;--hero-paper:#fbf7ec;--hero-roof:#5c7c4f;--hero-tree:#4e6e45;
  --hero-tree2:#6e8f5e;--hero-trunk:#8a6642;
  --bgimg:url(/bg/bg-light-b.webp);--bgveil:rgba(247,241,229,.44);
}
body[data-theme="paper"] .card,
body[data-theme="paper"] .panel,
body[data-theme="paper"] .health,
body[data-theme="paper"] .bubble,
body[data-theme="paper"] .bb,
body[data-theme="paper"] .stream-tools button{border-color:#2e2a24}
body[data-theme="paper"] .card,
body[data-theme="paper"] .panel{border-width:1.5px;border-radius:14px;box-shadow:0 2px 0 rgba(46,42,36,.07)}
body[data-theme="paper"] .tab.on{border-bottom-width:3px}
body[data-theme="paper"] .hero{border-color:#2e2a24}
.hero{display:block;height:112px;margin:0 0 16px;border:1.5px solid var(--line);border-radius:14px;
  overflow:hidden;box-sizing:border-box;background:var(--bg)}
.hero svg{display:block;width:100%;height:100%}
body{margin:0;padding:0;color:var(--fg);
  font-family:var(--font-body);font-size:14px;line-height:1.6;
  transition:color .22s ease}
/* 背景层单独放在固定定位的伪元素里：手机浏览器不认 background-attachment:fixed，
   但认 position:fixed，这样滚动时背景才真的不动，也不会被整页高度拉变形 */
body::before{content:'';position:fixed;top:0;right:0;bottom:0;left:0;z-index:-1;pointer-events:none;
  background-color:var(--bg);
  background-image:linear-gradient(var(--bgveil),var(--bgveil)),var(--bgimg);
  background-size:cover;background-position:center top;background-repeat:no-repeat;
  transition:background-color .22s ease}
.wrap{max-width:860px;margin:0 auto;padding:24px 20px calc(56px + env(safe-area-inset-bottom, 0px))}
header{border-bottom:1px solid var(--line);padding-bottom:15px;margin-bottom:15px}
.hd{display:flex;align-items:center;justify-content:space-between;gap:12px}
h1{font-family:var(--font-display);font-size:26px;margin:0;line-height:1.3}
.theme-btn{background:var(--card);border:1px solid var(--line);color:var(--muted);padding:5px 12px;
  border-radius:20px;cursor:pointer;font-size:12px;white-space:nowrap;font-family:inherit}
.theme-btn:hover{color:var(--fg);border-color:var(--accent)}
.sub{color:var(--muted);font-size:13px;margin-top:6px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle;background:var(--red)}
.dot.on{background:var(--green)}.dot.off{background:var(--red)}
/* 顶部标签分栏 */
.tabs{display:flex;gap:2px;margin:0 0 18px;border-bottom:1px solid var(--line)}
.tab{background:none;border:none;border-bottom:2px solid transparent;color:var(--muted);
  padding:9px 15px;cursor:pointer;font-size:14px;font-family:inherit;margin-bottom:-1px}
.tab:hover{color:var(--fg)}
.tab.on{color:var(--accent);border-bottom-color:var(--accent);font-weight:600}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px}
.card .k{color:var(--muted);font-size:11px;letter-spacing:1px;margin-bottom:5px}
.card .v{font-size:17px}
.card .v small{font-size:12px;color:var(--muted);font-weight:400}
h2{font-family:var(--font-display);font-size:18px;font-weight:500;margin:0 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h2 .n{color:var(--muted);font-size:12px;font-weight:400;margin-left:6px}
/* 面板 */
.panel{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:13px 16px;margin-bottom:16px}
.panel h3{margin:0 0 10px;font-size:12px;font-weight:500;color:var(--muted);letter-spacing:1px}
.legend{display:flex;gap:16px;font-size:12px;color:var(--muted);margin-bottom:6px}
.legend i{display:inline-block;width:14px;height:3px;border-radius:2px;vertical-align:middle;margin-right:5px}
#trend{width:100%;height:120px;display:block}
.trend-tip{font-size:12px;color:var(--dim);margin-top:6px}
.msg{display:flex;gap:10px;margin-bottom:12px;align-items:flex-start}
.who{flex:0 0 96px;color:var(--muted);font-size:12px;text-align:right;padding-top:1px}
.who .t{display:block;color:var(--dim);font-size:11px}
.bubble{background:var(--card);border:1px solid var(--line);border-radius:9px;padding:9px 13px;max-width:100%;word-break:break-word}
.msg.her .bubble{background:var(--card2);border-color:var(--line)}
.msg.her .who{color:var(--accent)}
.her .bubble:before{content:"大肥鱼";display:block;font-size:10px;color:var(--accent);margin-bottom:3px;letter-spacing:1px}
.sec{margin-bottom:24px}

/* 对话时间线（2026-12-11）：左右气泡，像聊天窗口 */
.tl{padding-top:2px}
.tline{display:flex;gap:9px;margin-bottom:13px;align-items:flex-start}
.tline.out{flex-direction:row-reverse}
/* 网页访客视角：自己靠右、她靠左（跟 QQ 记录视角相反），加 webrev 翻转 */
.tline.webrev{flex-direction:row-reverse}
.tline.out.webrev{flex-direction:row}
.tline.webrev .tmain{text-align:right}
.tline.out.webrev .tmain{text-align:left}
.tline.webrev .pstack{align-items:flex-end}
.tline.out.webrev .pstack{align-items:flex-start}
.avt{flex:0 0 30px;width:30px;height:30px;border-radius:50%;background:var(--card2);color:var(--muted);
  display:flex;align-items:center;justify-content:center;font-size:11px;border:1px solid var(--line);overflow:hidden}
.tline.out .avt{background:var(--accent);color:#fff;border-color:var(--accent)}
.tmain{max-width:min(calc(100% - 48px),620px);min-width:0}
.tline.out .tmain{text-align:right}
.tmeta{font-size:11px;color:var(--dim);margin-bottom:3px}
.bb{display:inline-block;text-align:left;background:var(--card);border:1px solid var(--line);
  border-radius:10px;padding:8px 12px;font-size:13px;line-height:1.6;word-break:break-word;max-width:100%;
  white-space:pre-wrap}
/* 一条回复里既有文字又有语音时，纵向排开 */
.pstack{display:flex;flex-direction:column;gap:5px;align-items:flex-start;max-width:100%}
.tline.out .pstack{align-items:flex-end}
.actline{font-size:11.5px;color:var(--dim);line-height:1.5;padding:1px 2px}
.tline.out .bb{background:var(--card2)}
.bb.media{color:var(--muted);font-size:12px;padding:6px 11px}
.tdiv{text-align:center;color:var(--dim);font-size:11px;margin:8px 0 13px}
.tdiv span{background:var(--card);border:1px solid var(--line);border-radius:9px;padding:1px 8px}
.bb.voice{display:inline-flex;align-items:center;gap:8px;padding:7px 12px;vertical-align:top}
.vplay{width:26px;height:26px;border-radius:50%;border:none;background:var(--accent);color:#fff;
  font-size:10px;cursor:pointer;flex:0 0 26px;line-height:1;padding:0}
.vplay:hover{background:var(--btnhover)}
.vplay.mini{width:20px;height:20px;flex:0 0 20px;font-size:9px;vertical-align:-4px}
.vwave{display:flex;align-items:center;gap:2px;height:16px}
.vwave i{display:block;width:2px;background:var(--muted);border-radius:1px}
.vwave i:nth-child(1){height:6px}.vwave i:nth-child(2){height:12px}.vwave i:nth-child(3){height:9px}
.vwave i:nth-child(4){height:14px}.vwave i:nth-child(5){height:7px}
.vlen{font-size:11px;color:var(--muted);white-space:nowrap}
.vtx{font-size:12px;color:var(--muted);margin-top:5px;line-height:1.5}
.tline.out .vtx{text-align:right}
.bb.dead{opacity:.7}
.bb.playable{cursor:pointer}
.bb.playable:hover{border-color:var(--accent)}
.vico{font-size:12px}
.days-wrap{margin-bottom:18px}
.days-tip{color:var(--dim);font-size:12px;margin-bottom:7px}
.days{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;-webkit-overflow-scrolling:touch}
.days::-webkit-scrollbar{height:5px}
.days::-webkit-scrollbar-thumb{background:var(--line);border-radius:3px}
.day{flex:0 0 auto;background:var(--card);border:1px solid var(--line);color:var(--muted);
  padding:5px 10px;border-radius:14px;font-size:12px;cursor:pointer;white-space:nowrap;line-height:1.5}
.day:hover{color:var(--fg);border-color:var(--muted)}
.day.on{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.day .n{opacity:.7;font-size:11px;margin-left:4px}
.day.on .n{opacity:.9}
.day.gz{border-style:dashed}
.search{display:flex;gap:6px;margin-bottom:16px}
.search input{flex:1;min-width:0;background:var(--card);border:1px solid var(--line);color:var(--fg);
  padding:8px 12px;border-radius:8px;font-size:13px;outline:none}
.search input:focus{border-color:var(--accent)}
.search button{background:var(--btn);border:none;color:#fff;padding:8px 14px;border-radius:8px;cursor:pointer;font-size:13px}
.search button:hover{background:var(--btnhover)}
.search button.plain{background:none;border:1px solid var(--line);color:var(--muted)}
.search button.plain:hover{color:var(--fg);border-color:var(--muted);background:none}
.hit{display:flex;gap:9px;padding:8px 0;border-bottom:1px dashed var(--line);font-size:13px;line-height:1.55;cursor:pointer}
.hit:hover .tx{color:var(--accent)}
.hit .bd .who.her{color:var(--accent)}
.hit:last-child{border-bottom:none}
.hit .hd{flex:0 0 88px;color:var(--dim);font-size:11px;text-align:right;padding-top:2px}
.hit .hd b{display:block;color:var(--muted);font-weight:500;font-size:11px}
.hit .bd{flex:1;min-width:0}
.hit .bd .who{color:var(--muted);font-size:11px;margin-right:5px}
.hit .bd .tx{word-break:break-word}
mark{background:var(--accent);color:#fff;border-radius:3px;padding:0 2px}
.note{background:var(--notebg);border:1px dashed var(--noteline);border-radius:8px;padding:11px 14px;margin-bottom:8px;color:var(--notefg);font-size:13px}
.empty{color:var(--dim);font-size:13px;padding:14px 0}
footer{border-top:1px solid var(--line);padding-top:14px;color:var(--dim);font-size:12px;margin-top:22px}
footer code{background:var(--card);padding:1px 5px;border-radius:3px;font-size:11px}
.admin{margin-top:14px}
.admin input{background:var(--card);border:1px solid var(--line);color:var(--fg);padding:7px 11px;border-radius:6px;width:190px;font-size:13px}
.admin button{background:var(--btn);border:none;color:#fff;padding:7px 13px;border-radius:6px;cursor:pointer;font-size:13px;margin-left:6px}
.admin button:hover{background:var(--btnhover)}
.admin .out{margin-top:9px;color:var(--muted);font-size:13px;white-space:pre-wrap}
/* 网页对话：解锁后是输入条，锁着时只有口令框 */
.wchat{margin-top:20px;border-top:1px solid var(--line);padding-top:14px}
.whead{display:flex;align-items:center;gap:7px;font-size:13px;color:var(--muted);margin-bottom:10px}
.wdot{width:6px;height:6px;border-radius:50%;background:var(--green);flex:none}
.wleft{margin-left:auto;font-size:11.5px;color:var(--dim)}
.wrow{display:flex;gap:7px}
.wrow input{flex:1;min-width:0;background:var(--card);border:1px solid var(--line);color:var(--fg);
  padding:10px 13px;border-radius:10px;font-size:13.5px;font-family:inherit}
.wrow input:focus{outline:none;border-color:var(--accent)}
.wrow button{background:var(--btn);border:none;color:#fff;padding:10px 18px;border-radius:10px;
  cursor:pointer;font-size:13px;font-family:inherit;white-space:nowrap;flex:none}
.wrow button:hover{background:var(--btnhover)}
.wrow button:disabled{opacity:.55;cursor:default}
.wmic{background:var(--card) !important;border:1px solid var(--line) !important;color:var(--fg) !important;
  padding:0 12px !important;font-size:13px;line-height:1;display:inline-flex;align-items:center;
  justify-content:center;gap:5px;min-width:46px}
.wmic svg{display:block}
.mstop{width:8px;height:8px;border-radius:2px;background:currentColor;display:inline-block}
.wmic:hover{border-color:var(--accent) !important}
.wmic.on{background:var(--btn) !important;border-color:var(--btn) !important;color:#fff !important;
  animation:wrec 1.1s ease-in-out infinite}
@keyframes wrec{0%,100%{opacity:1}50%{opacity:.55}}
.wtip b{color:var(--accent);font-weight:600}
.wtip{font-size:11.5px;color:var(--dim);margin-top:8px;min-height:15px}
.wtag{font-size:9.5px;padding:0 4px;border-radius:3px;border:1px solid var(--line);color:var(--dim);margin-left:6px}
.typing .bb{display:flex;gap:4px;align-items:center;padding:13px 15px}
.typing .dot{width:5px;height:5px;border-radius:50%;background:var(--muted);animation:wblink 1.2s infinite}
.typing .dot:nth-child(2){animation-delay:.2s}
.typing .dot:nth-child(3){animation-delay:.4s}
@keyframes wblink{0%,60%,100%{opacity:.22}30%{opacity:1}}
/* 服务健康条 */
.health{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;margin:0 0 16px;padding:10px 15px;
  background:var(--band);border:1px solid var(--line);border-radius:8px;font-size:12.5px;color:var(--muted)}
.health .item{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.health .led{width:8px;height:8px;border-radius:50%;background:var(--red);box-shadow:0 0 6px rgba(248,81,73,.5)}
.health .led.ok{background:var(--green);box-shadow:0 0 6px rgba(63,185,80,.5)}
.health .name{color:var(--muted)}
.health .sep{width:1px;height:14px;background:var(--line)}
.health .disk{color:var(--muted)}
.health .disk b{color:var(--fg);font-weight:600}
.health .disk.warn b{color:var(--warn)}
/* 心情圆点 */
.mood-dots{display:inline-flex;gap:3px;margin-left:7px;vertical-align:middle}
.mood-dots i{width:7px;height:7px;border-radius:50%;background:var(--dotoff);display:inline-block}
.mood-dots i.on{background:var(--accent)}
.mood-dots i.on.hot{background:var(--orange)}
/* 聊天流折叠 */
.stream-tools{display:flex;justify-content:flex-end;margin:-4px 0 10px}
.stream-tools button{background:var(--card);border:1px solid var(--line);color:var(--muted);padding:4px 11px;
  border-radius:6px;cursor:pointer;font-size:12px;font-family:inherit}
.stream-tools button:hover{color:var(--fg);border-color:var(--accent)}
.stream-more{text-align:center;color:var(--dim);font-size:12px;padding:6px 0 2px}
/* 体检面板 */
.row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px dashed var(--line);font-size:13px}
.row:last-child{border-bottom:none}
.row .rk{color:var(--muted)}
.row .rk small{color:var(--dim);font-size:11px;margin-left:4px}
.ok-t{color:var(--green)}.bad-t{color:var(--red)}
.bar{height:8px;background:var(--dotoff);border-radius:5px;overflow:hidden;margin:10px 0 4px}
.bar i{display:block;height:100%;background:var(--green);border-radius:5px;transition:width .3s}
.bar i.warn{background:var(--warn)}
/* 近 7 天柱状图 */
#week{width:100%;height:130px;display:block}
/* 词云 */
.cloud{display:flex;flex-wrap:wrap;gap:4px 13px;align-items:baseline;padding:2px 0 4px}
.cloud span{color:var(--accent);line-height:1.45}
.cloud span.big{font-weight:600;color:var(--orange)}
/* 键盘焦点要看得见 */
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:5px}
input:focus{outline:none}
input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
/* 日期条：藏滚动条，两边做渐隐 */
.days{scrollbar-width:none}
.days::-webkit-scrollbar{display:none}
.days{-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 16px,#000 calc(100% - 16px),transparent 100%);
  mask-image:linear-gradient(90deg,transparent 0,#000 16px,#000 calc(100% - 16px),transparent 100%)}
/* 头像：她用真图，别人用首字 */
.avt img{width:100%;height:100%;object-fit:cover;display:block}
/* 回到最新 */
.jump{position:fixed;right:16px;bottom:16px;z-index:40;display:none;background:var(--accent);color:#fff;
  border:none;border-radius:999px;padding:9px 16px;font-size:12.5px;font-family:inherit;cursor:pointer;
  box-shadow:0 2px 10px rgba(0,0,0,.2)}
.jump.on{display:block}
.jump:hover{background:var(--btnhover)}
/* 尊重系统的「减少动效」 */
@media (prefers-reduced-motion:reduce){
  *{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}
/* 手机：一列到底，别让人左右横滑 */
@media (max-width:640px){
  .wrap{padding:16px 12px 44px}
  h1{font-size:19px}
  .theme-btn{padding:4px 10px;font-size:11.5px}
  .sub{font-size:12px}
  .tabs{overflow-x:auto}
  .tab{padding:8px 12px;font-size:13.5px;white-space:nowrap}
  .health{gap:6px 12px;padding:9px 11px;font-size:12px}
  .health .sep{display:none}
  .cards{grid-template-columns:repeat(2,1fr);gap:8px}
  .card{padding:10px 11px}
  .card .k{font-size:10.5px}
  .card .v{font-size:15px}
  .panel{padding:11px 12px;border-radius:9px}
  #trend{height:108px}
  #week{height:112px}
  .msg{flex-direction:column;gap:3px;margin-bottom:14px}
  .who{flex:0 0 auto;text-align:left;font-size:11.5px}
  .who .t{display:inline;margin-left:6px}
  .bubble{font-size:13.5px;padding:8px 11px}
  .row{font-size:12.5px;flex-wrap:wrap}
  .row .rk small{margin-left:3px}
  .admin input{width:100%;margin-bottom:6px}
  .admin button{margin-left:0;width:100%}
  .wrap{padding-bottom:calc(44px + env(safe-area-inset-bottom, 0px))}
  .hero{height:86px}
  .jump{right:8px;bottom:8px;padding:7px 12px;font-size:12px;opacity:.92}
}
</style>
</head>
<body data-theme="paper">
<div class="wrap">
<div class="hero" aria-hidden="true">
<svg viewBox="0 0 1200 190" preserveAspectRatio="xMidYMid slice">
  <rect width="1200" height="190" fill="var(--hero-sky)"/>
  <path d="M0 138 L110 100 L220 132 L340 96 L450 130 L560 92 L680 128 L800 94 L920 130 L1040 100 L1200 132 L1200 190 L0 190 Z" fill="var(--hero-hill)"/>
  <rect y="150" width="1200" height="40" fill="var(--hero-ground)"/>
  <rect x="268" y="116" width="94" height="34" fill="var(--hero-brick2)"/>
  <rect x="282" y="126" width="12" height="14" fill="var(--hero-paper)"/>
  <rect x="304" y="126" width="12" height="14" fill="var(--hero-paper)"/>
  <rect x="326" y="126" width="12" height="14" fill="var(--hero-paper)"/>
  <rect x="360" y="98" width="400" height="52" fill="var(--hero-brick)"/>
  <rect x="376" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="404" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="432" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="460" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="488" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="630" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="658" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="686" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="714" y="112" width="14" height="16" fill="var(--hero-paper)"/>
  <rect x="562" y="38" width="76" height="60" fill="var(--hero-paper)"/>
  <rect x="584" y="12" width="32" height="26" fill="var(--hero-paper)"/>
  <path d="M600 0 L622 12 L578 12 Z" fill="var(--hero-roof)"/>
  <rect x="588" y="50" width="24" height="18" fill="var(--hero-brick2)"/>
  <rect x="760" y="110" width="124" height="40" fill="var(--hero-brick2)"/>
  <rect x="776" y="120" width="12" height="14" fill="var(--hero-paper)"/>
  <rect x="798" y="120" width="12" height="14" fill="var(--hero-paper)"/>
  <rect x="820" y="120" width="12" height="14" fill="var(--hero-paper)"/>
  <rect x="146" y="166" width="10" height="24" fill="var(--hero-trunk)"/>
  <circle cx="151" cy="146" r="38" fill="var(--hero-tree)"/>
  <circle cx="112" cy="160" r="26" fill="var(--hero-tree2)"/>
  <circle cx="190" cy="158" r="24" fill="var(--hero-tree2)"/>
  <rect x="1026" y="164" width="9" height="26" fill="var(--hero-trunk)"/>
  <circle cx="1030" cy="144" r="36" fill="var(--hero-tree)"/>
  <circle cx="1072" cy="158" r="22" fill="var(--hero-tree2)"/>
  <circle cx="992" cy="160" r="20" fill="var(--hero-tree2)"/>
  <circle cx="242" cy="146" r="14" fill="var(--hero-tree2)"/>
  <circle cx="930" cy="144" r="16" fill="var(--hero-tree2)"/>
  <circle cx="1140" cy="150" r="18" fill="var(--hero-tree2)"/>
  <path d="M0 190 L0 180 Q130 172 260 180 Q390 188 520 182 Q650 176 780 182 Q910 188 1040 180 Q1120 176 1200 182 L1200 190 Z" fill="var(--hero-hill)" opacity=".45"/>
</svg>
</div>
<header>
  <div class="hd">
    <h1>大肥鱼</h1>
    <button class="theme-btn" id="theme-btn" onclick="toggleTheme()">晴海晨光</button>
  </div>
  <div class="sub"><span class="dot" id="dot"></span><span id="stat" aria-live="polite">读取中…</span></div>
</header>

<div class="health" id="health"></div>

<nav class="tabs" role="tablist" aria-label="展示内容">
  <button class="tab on" role="tab" id="tabbtn-overview" aria-controls="tab-overview" aria-selected="true" data-tab="overview" onclick="showTab('overview')">总览</button>
  <button class="tab" role="tab" id="tabbtn-chat" aria-controls="tab-chat" aria-selected="false" tabindex="-1" data-tab="chat" onclick="showTab('chat')">聊天</button>
  <button class="tab" role="tab" id="tabbtn-health" aria-controls="tab-health" aria-selected="false" tabindex="-1" data-tab="health" onclick="showTab('health')">体检</button>
</nav>

<div id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview">
  <div class="cards">
    <div class="card"><div class="k">心情</div><div class="v" id="mood">–</div></div>
    <div class="card"><div class="k">正在</div><div class="v" id="act">–</div></div>
    <div class="card"><div class="k">对你</div><div class="v" id="trust">–</div></div>
    <div class="card"><div class="k">记着</div><div class="v" id="mem">–</div></div>
  </div>

  <div class="panel">
    <h3>今日互动趋势</h3>
    <div class="legend">
      <span><i style="background:var(--accent)"></i>她说的</span>
      <span><i style="background:var(--green)"></i>别人找她</span>
    </div>
    <canvas id="trend"></canvas>
    <div class="trend-tip" id="trend-tip">按小时统计 · 每 10 秒刷新</div>
  </div>

  <div class="panel">
    <h3>近 14 天</h3>
    <div class="legend">
      <span><i style="background:var(--accent)"></i>她说的</span>
      <span><i style="background:var(--green)"></i>别人找她</span>
    </div>
    <canvas id="week"></canvas>
    <div class="trend-tip" id="week-tip">每天两根柱子</div>
  </div>

  <div class="panel">
    <h3>她最近常说的 · 近 14 天</h3>
    <div class="cloud" id="cloud"><span class="empty">统计中…</span></div>
    <div class="trend-tip">按 2~5 字片段粗略统计，不是严格分词</div>
  </div>

  <div class="sec" id="unsection" style="display:none">
    <h2>没说出口的</h2>
    <div id="unsaid"></div>
  </div>
</div>

<div id="tab-chat" role="tabpanel" aria-labelledby="tabbtn-chat" style="display:none">
  <div class="search">
    <input id="q" type="search" aria-label="搜索聊天内容" placeholder="搜聊天内容，比如「晚安」「烤肉」" onkeydown="if(event.key==='Enter')doSearch()">
    <button onclick="doSearch()">搜</button>
    <button class="plain" id="q-back" onclick="clearSearch()" style="display:none">退出搜索</button>
  </div>

  <div id="search-view" style="display:none">
    <div class="days-tip" id="search-tip">搜索中…</div>
    <div id="hits"></div>
  </div>

  <div id="normal-view">
  <div class="days-wrap">
    <div class="days-tip">看哪一天<span id="day-tip"></span></div>
    <div class="days" id="days"></div>
  </div>

  <div class="sec">
    <h2>对话<span class="n" id="cn"></span></h2>
    <div class="stream-tools" id="tl-tools" style="display:none">
      <button onclick="toggleAll('tl')" id="tl-btn">展开全部</button>
    </div>
    <div class="tl" id="tl"></div>
  </div>
  <button class="jump" id="jump-btn" type="button" onclick="scrollTlBottom()">↓ 最新</button>
  </div>

  <div class="wchat">
    <div class="whead"><span class="wdot"></span>在网页里跟她说两句<span class="wleft" id="wleft"></span></div>
    <div class="wrow" id="wrow-send">
      <button id="wmic" class="wmic" onclick="toggleRec()" title="按一下开始说，再按一下发出去"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9.2" y="3" width="5.6" height="10.4" rx="2.8"></rect><path d="M6.6 11.4a5.4 5.4 0 0 0 10.8 0"></path><path d="M12 16.8V20"></path><path d="M9.2 20h5.6"></path></svg></button>
      <input id="wmsg" placeholder="跟她说点什么…（只在这个页面里回你）" maxlength="500" onkeydown="if(event.key==='Enter')sendWeb()">
      <button onclick="sendWeb()" id="wbtn">发</button>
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
</footer>
</div>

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

function tlLine(m){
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
  return '<div class="tline ' + (out ? 'out' : 'in') + rev + '">'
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
  let html = ''
  if(!showAll) html += '<div class="stream-more">上面只显示最近 ' + COLLAPSE_LIMIT + ' 条</div>'
  let prev = ''
  for(let i=0;i<shown.length;i++){
    const m = shown[i]
    html += tlDivider(prev, m.time) + tlLine(m)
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

async function load(){
  let d
  try{ d = await (await fetch('/api/state', { headers: authHeaders() })).json() }
  catch(e){
    const st = document.getElementById('stat')
    if(st) st.textContent = '读取失败'
    return
  }

  const h = d.health
  document.getElementById('dot').className = 'dot ' + (h.online?'on':'off')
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
</body>
</html>
`

// 公网地址不进仓库：部署时用环境变量给，没给就写成「一台云服务器」
const PUBLIC_HOST = process.env.SHOWCASE_PUBLIC_HOST || '一台云服务器'
const PAGE = PAGE_RAW.split('__PUBLIC_HOST__').join(PUBLIC_HOST)

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const path = url.pathname

  try {
    if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
      return send(res, 200, 'text/html; charset=utf-8', PAGE)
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
