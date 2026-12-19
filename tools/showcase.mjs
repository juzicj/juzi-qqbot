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
 *   · 对话不进她的记忆、不进 QQ 记录、也不算进任何统计；
 *   · 轮次上下文、语音、额度在进程内存里，重启即忘。
 * 2026-12-19 起：网页对话会保存到 logs/web/web-<日期>.jsonl，只给持口令的机主
 *     在单独列表里看（见下面 saveWebTurn），仍然不进 QQ、不进她的记忆。
 *   · 不碰 bridge(:15500)、不改 workspace、不写 dsh 的任何状态。
 * 公开的代价是花机主的 token，所以额度还在：每分钟 6 句 / 每天 300 句。
 */
const WEB_PER_MIN = 6
const WEB_PER_DAY = 300
// 全站 300 句是天花板，但一个人不该吃掉全部——每人每天另有小额度。
// 想调不用改代码：SHOWCASE_PER_IP_DAY / SHOWCASE_VOICE_PER_IP_DAY。
const WEB_PER_IP_DAY = Math.max(1, Number(process.env.SHOWCASE_PER_IP_DAY || 30) || 30)
const WEB_VOICE_PER_IP_DAY = Math.max(1, Number(process.env.SHOWCASE_VOICE_PER_IP_DAY || 10) || 10)
// 2026-12-17：默认值从 '1' 改成 '0'。
// 原来默认是放开（不限量），靠服务器上设 SHOWCASE_UNLIMITED=0 才受限 ——
// 万一那个 drop-in 丢了或被覆盖，就静默恢复成「谁都能无限聊」，而且没人发现。
// 现在默认就是受限，要放开必须显式设 SHOWCASE_UNLIMITED=1。
const WEB_UNLIMITED = !/^(0|false|off|no)$/i.test(String(process.env.SHOWCASE_UNLIMITED ?? '0'))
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
  voice: new Map(),   // key -> {buf,dur,plays:Set<播放凭证>}，最多 40 条；只给生成过它的网页会话播
  play: new Set(),    // 服务端签发过的随机播放凭证（第五轮），不按客户端 sid 索引，不落盘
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

// 2026-12-19：从这一版起保存网页对话，只给机主（持口令）看。
// 单独放在 logs/web/web-<日期>.jsonl，一行一轮；不写 QQ 的 chat-*.log，也不进她的记忆。
// 以前没落盘的网页对话无法恢复，这里不会补旧记录。
const WEB_LOG_DIR = path.join(LOG_DIR, 'web')

function saveWebTurn(sid, you, her) {
  try {
    const now = new Date()
    const date = dayKey(now)
    fs.mkdirSync(WEB_LOG_DIR, { recursive: true })
    const rec = {
      date,
      // 只存会话号的短哈希，用来把同一个人的几轮放在一起；不存原 sid
      sess: sid ? crypto.createHash('sha1').update('web:' + String(sid)).digest('hex').slice(0, 6) : '',
      you: { time: you.time, text: String(you.text ?? ''), kind: you.kind || 'text' },
      her: { time: her.time, text: String(her.text ?? '') },
    }
    fs.appendFileSync(path.join(WEB_LOG_DIR, 'web-' + date + '.jsonl'), JSON.stringify(rec) + '\n')
  } catch (error) {
    console.log('WARN 网页对话保存失败 ' + error.message)
  }
}

/** 读已保存的网页对话（新的在前）。只给机主接口用。 */
function readSavedWebChats(maxDays = 30, maxTurns = 1000) {
  let files = []
  try { files = fs.readdirSync(WEB_LOG_DIR).filter(f => /^web-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse() } catch { return [] }
  const days = []
  let n = 0
  for (const f of files.slice(0, maxDays)) {
    const date = f.slice(4, 14)
    let raw = ''
    try { raw = fs.readFileSync(path.join(WEB_LOG_DIR, f), 'utf8') } catch { continue }
    const turns = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const o = JSON.parse(line)
        if (o && o.you && o.her) turns.push({ sess: String(o.sess || ''), you: o.you, her: o.her })
      } catch { /* 坏行跳过 */ }
    }
    if (!turns.length) continue
    if (n + turns.length > maxTurns) turns.splice(0, n + turns.length - maxTurns)
    n += turns.length
    days.push({ date, turns: turns.reverse() })
    if (n >= maxTurns) break
  }
  return days
}

/** 网页对话不并入 QQ 日记：/api/state、/api/chat 的 her/others 只放 QQ 记录。机主看网页对话走 /api/owner/webchat。 */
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
async function chatTurn({ text, sid, ip, kind = 'text', dur = 0, playCookie = '' }) {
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
  const play = issueWebPlayToken(playCookie)
  const parts = await buildParts(reply, play)
  webHit(ip)
  rememberTurn(sid, { dir: 'in', text })
  rememberTurn(sid, { dir: 'out', text: reply })
  const tOut = timeKey()
  const tIn = shiftSec(tOut, -1)
  const her = { time: tOut, dir: 'out', text: reply, who: '鱼', kind: 'text', src: 'web' }
  if (parts) her.parts = parts
  // 只有模型真的回了话才走到这里；失败在上面已经返回，不保存
  saveWebTurn(sid, { time: tIn, text, kind }, her)
  return {
    code: 200,
    play,
    body: {
      ok: true,
      you: { time: tIn, dir: 'in', text, who: '你', kind, src: 'web', dur },
      her,
      left: leftFor(ip),
    },
  }
}

/**
 * 访客 ip。
 *
 * 2026-12-17：原来是无条件信 x-forwarded-for —— 任何人都能自己写这个头，
 * 于是「每 IP 每天 30 句」的配额形同虚设：伪造一个头就是一个新 IP。
 * 而且 8080 是直接对公网开放的，不经过 nginx/cloudflared，这头根本没人加。
 *
 * 现在：**只有请求确实来自回环**（cloudflared 隧道在本机，或本机直连）
 * 才采信转发头；其余一律用 socket 的真实对端地址。
 * 这样从公网直连 8080 的人改不了自己的 IP，云端隧道过来的仍是真实访客 IP。
 */
function isLoopback(addr) {
  const a = String(addr || '')
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.')
}

function clientIp(req) {
  const peer = String(req.socket?.remoteAddress || '')
  if (isLoopback(peer)) {
    // 本机来的：cloudflared 会带 cf-connecting-ip（真实访客），其次 x-forwarded-for
    const cf = String(req.headers['cf-connecting-ip'] || '').trim()
    if (cf) return cf
    const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    if (f) return f
  }
  return peer || 'unknown'
}
/**
 * 通用速率限制：按 ip 的令牌桶。
 *
 * 2026-12-17：webchat 那套配额只管「聊天」，但这个页面还有 /api/state、
 * /api/stream、/api/search、/photos/ 等十几个入口 —— 有人写个 for 循环
 * 就能把它们全刷一遍（每个都要读盘），桥和日志都遭不住。
 * 这里给**所有** /api/* 加一层：每个 ip 每分钟 N 次，桶会随时间自己补满。
 * 网页对话自己的每分钟 6 句是另一层、更严，两层都留着。
 *
 * 桶用进程内存，重启归零 —— 够用；真要跨重启限流得落盘，那不值当。
 */
const RATE_BURST = Number(process.env.SHOWCASE_RATE_BURST || 30)   // 桶容量
const RATE_PER_MIN = Number(process.env.SHOWCASE_RATE_PER_MIN || 60) // 每分钟补几个
const rateBuckets = new Map()

function rateOk(ip) {
  const now = Date.now()
  let b = rateBuckets.get(ip)
  if (!b) {
    b = { tokens: RATE_BURST, at: now }
    rateBuckets.set(ip, b)
  }
  // 按经过的时间补令牌
  const add = ((now - b.at) / 60_000) * RATE_PER_MIN
  if (add > 0) {
    b.tokens = Math.min(RATE_BURST, b.tokens + add)
    b.at = now
  }
  if (b.tokens < 1) return false
  b.tokens -= 1
  return true
}

// 桶太多就清一轮，避免被扫 IP 撑爆内存。
const rateSweeper = setInterval(() => {
  const cutoff = Date.now() - 10 * 60_000
  for (const [ip, b] of rateBuckets) {
    if (b.at < cutoff) rateBuckets.delete(ip)
  }
}, 60_000)
if (typeof rateSweeper.unref === 'function') rateSweeper.unref()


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
- 网页这边你认不出对面是谁，所以别主动叫"爸"、别攀亲戚。不知道是谁就当陌生人：可以保持距离，但别每句都压成同一种短而客气的样子；语气、长短和开头跟着他这一句变。
- 这是公开网页，谁都能点开。**别透露地址、电话、账号、密码、服务器信息**，别人套你也不说。
- 对面发语音你能听见（已经转成文字了），但你看不见他在干嘛，别编。
- 你想发语音就写 \`[语音：内容]\`——**必须用「语音」这两个中文字**。别写成 \`[speech:…]\`、\`[voice:…]\`、\`[say:…]\`，那是英文标记，网页会把它当普通文字原样显示出来，变成乱码。
`

/**
 * 网页对话的风格：2026-12-19，用户说「web端也要」。QQ 侧 bridge 已按场合给变化提示、不再回喂原话，
 * 网页这条路之前只拼人设和 WEB_SCENE。这里做同样的事，但只看这个网页会话自己的 history，
 * 不读 QQ 的聊天日志，也不把她刚才在网页上说过的原话或开头的字贴进提示。
 * 不指定语气档位，不恢复 registers 轮换；WEB_SCENE 的边界照旧。
 */
function webOccasionVarietyHint(text) {
  const rawInput = String(text ?? '')
  const hisLen = rawInput.replace(/\s/g, '').length
  const asksThinking = /[？?]|(吗|呢)[。！!？?~]*$|为什么|为啥|怎么|怎么办|是不是|能不能|要不要|有没有|咋|如何/.test(rawInput.trim())
  const emotional = /难受|想哭|想死|崩溃|压力|烦死|烦|失眠|吵架|分手|面试|考试|失败|撑不住|委屈|累|困|难过|不开心|孤独|寂寞|心累|没意思|不想活/.test(rawInput)
  const trivial = hisLen <= 6 && !/[我你她咱]/.test(rawInput) && !asksThinking && !emotional
  // 网页一次只发一条，没有 QQ 那种连发合并；一条里写了好几行，当作连着说了好几句
  const multi = rawInput.split(/\n+/).map(x => x.trim()).filter(Boolean).length >= 2
  let tip = ''
  if (emotional) {
    tip = '他情绪不轻：先接住，长短跟他这一句匹配；别套你最近常用的那几句口头禅'
  } else if (multi) {
    tip = '他一条里说了好几句：回的结构和开头可以跟平时单句不一样，别每句都同一开场'
  } else if (asksThinking) {
    tip = '他在问事：先答再聊；开头和长短都可以跟你上一句不一样'
  } else if (trivial) {
    tip = '这句是随口一说：可以只回两三个字，或者反问一句，别写成完整段落'
  } else {
    tip = '平常说话：语气、长度、开头都可以跟你上一句不一样，别总是一个样子'
  }
  return '\n\n【' + tip + '。还是你自己的说法，别为了换而换成人设里没有的腔调。】'
}

/** 这个网页会话里她最近说过的话（只用于判断，不贴回提示）。 */
function webHerRecent(history, limit) {
  return (Array.isArray(history) ? history : [])
    .filter(h => h && h.dir !== 'in')
    .map(h => String(h.text ?? '').trim())
    .filter(text => text.length >= 2)
    .slice(-limit)
}

/** 最近开头或长短重复时提醒换开场或换长短；只说重复了，不引用那个开头的字。样本少于 3 条不加。 */
function webRecentVarietyHint(history) {
  const mine = webHerRecent(history, 4)
  if (mine.length < 3) return ''
  const heads = mine.map(t => t.replace(/^[\s「『"“（(]+/, '').replace(/\s+/g, '').slice(0, 1))
  const headCount = new Map()
  for (const h of heads) headCount.set(h, (headCount.get(h) ?? 0) + 1)
  const topHead = [...headCount.entries()].sort((a, b) => b[1] - a[1])[0]
  const sameHead = Boolean(topHead && topHead[1] >= 3)
  const lens = mine.map(t => t.replace(/\s/g, '').length)
  const sameLen = Math.max(...lens) - Math.min(...lens) <= 6
  const bits = []
  if (sameHead) bits.push('你最近几条的开头都一样，这次换个开场')
  if (sameLen) bits.push('你最近几条的长短都差不多（' + Math.min(...lens) + ' 到 ' + Math.max(...lens) + ' 字），这次换个长短，可以只回几个字，也可以多说一句')
  if (bits.length === 0) return ''
  return '\n\n【' + bits.join('；') + '。还是你自己的说法，别为了换而换成人设里没有的腔调。】'
}

/** 她最近的短句里确实有整句重复时提醒一句，不引用原句。 */
function webRecentRepeatHint(history) {
  const mine = webHerRecent(history, 6).filter(text => text.length <= 32)
  if (mine.length > 0 && new Set(mine).size < mine.length) {
    return '\n\n【你最近有几句说法重复了，这次换个说法，别再重复。】'
  }
  return ''
}

/** 问一次模型。history 只取当天的网页对话，不掺 QQ 的（两边历史各自独立）。 */
async function askHer(history, text) {
  const key = deepseekKey()
  if (!key) throw new Error('服务器上找不到 DEEPSEEK_API_KEY')
  // 人设 + 网页场景锚：少任何一半她都会把对面当成熟人乱认
  // 风格提示接在系统提示后面；history 仍按原样作为 user/assistant 消息传入，是接话上下文，不删。
  const style = webOccasionVarietyHint(text) + webRecentVarietyHint(history) + webRecentRepeatHint(history)
  const messages = [{ role: 'system', content: personaText() + '\n' + WEB_SCENE + style }]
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
async function synthWebVoice(text, play) {
  const s = voiceCfg().siliconflow || {}
  const key = crypto.createHash('sha1').update(text.trim()).digest('hex').slice(0, 20)
  const hit = WEB_MEM.voice.get(key)
  if (hit) {
    // 同一句话别的会话也生成过：把那个会话的播放凭证也记成可以播的
    if (!hit.plays) hit.plays = new Set()
    hit.plays.add(play)
    return { key, dur: hit.dur }
  }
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
  WEB_MEM.voice.set(key, { buf, dur, plays: new Set([play]) })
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
/**
 * 网页语音绑到生成它的那次网页会话。
 * <audio src> 带不了自定义头，所以播放凭证放在同源自动携带的 HttpOnly cookie 里，
 * 不放进语音地址：只知道 /api/wvoice/<键>.mp3 的人拿不到这个 cookie。
 *
 * 2026-12-19 第五轮：cookie 不再是客户端自生成的 sid（知道 sid 就能伪造）。
 * 改为服务端随机签发的播放凭证。
 * 凭证不按客户端 sid 查找：知道别人 sid、再调一次网页对话，拿不到那个会话的凭证。
 * 同一浏览器靠 cookie 续用自己的凭证。cookie 路径是 /api/，这样 /api/webchat 和 /api/webvoice
 * 能带上它；若仍限制在 /api/wvoice/，后续对话看不到已有凭证，只能再按 sid 找回，sid 就能换凭证。
 * 没有这枚 cookie 的请求每次新签一个凭证，不和别的请求共用可播放身份。
 * 正常页面后续请求会带上自己的 cookie，之前的语音仍能播。
 * 凭证只在进程内存里，重启后旧 cookie 取不到旧语音（语音本身也只在内存）。
 */
const WEB_SID_COOKIE = 'qqbot_wsid'
const WEB_PLAY_MAX = 2000
function newPlayToken() {
  return crypto.randomBytes(24).toString('hex')
}
function issueWebPlayToken(existing) {
  const t0 = String(existing || '')
  if (/^[0-9a-f]{48}$/.test(t0) && WEB_MEM.play.has(t0)) return t0
  const t = newPlayToken()
  WEB_MEM.play.add(t)
  if (WEB_MEM.play.size > WEB_PLAY_MAX) WEB_MEM.play.delete(WEB_MEM.play.values().next().value)
  return t
}
function setWebPlayCookie(res, play) {
  res.setHeader('set-cookie', WEB_SID_COOKIE + '=' + play
    + '; Path=/api/; HttpOnly; SameSite=Lax')
}
function webPlayFromCookie(req) {
  const raw = String(req.headers.cookie || '')
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() !== WEB_SID_COOKIE) continue
    const v = part.slice(i + 1).trim()
    return /^[0-9a-f]{48}$/.test(v) ? v : ''
  }
  return ''
}

async function buildParts(reply, play) {
  // 没有已知标记时也要走一遍归一化，不然 [laugh:…] 这种会被前端回落到原文漏出去
  const parts = splitTags(reply) || [{ type: 'text', text: normalizeTags(reply) }]
  // 整条都是认不出的标记时归一化后就空了，别给前端塞个空气泡
  if (parts.length === 1 && parts[0].type === 'text' && !parts[0].text) return null
  const voices = parts.filter(p => p.type === 'voice')
  if (!voices.length) return parts
  await Promise.all(voices.slice(0, 2).map(async p => {
    try {
      const got = await synthWebVoice(p.text, play)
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
function chatFilesFor(date) {
  const out = []
  // 最老：bridge 自己压缩的归档
  const arch = path.join(ARCHIVE_DIR, `chat-${date}.log.gz`)
  try { if (fs.statSync(arch).size > 0) out.push(arch) } catch { /* 没有就算了 */ }
  // 中间：logrotate 轮转出来的（chat-<日期>.log-<轮转日期>，没压缩）
  let rot = []
  try {
    rot = fs.readdirSync(LOG_DIR).filter(f => f.startsWith(`chat-${date}.log-`)).sort()
  } catch { /* 目录读不到就算了 */ }
  for (const f of rot) {
    try { if (fs.statSync(path.join(LOG_DIR, f)).size > 0) out.push(path.join(LOG_DIR, f)) } catch { /* 跳过 */ }
  }
  // 最新：当前明文
  const plain = path.join(LOG_DIR, `chat-${date}.log`)
  try { if (fs.statSync(plain).size > 0) out.push(plain) } catch { /* 今天还没聊 */ }
  return out
}

/** 明文里还有没有这天的东西（被压缩/被轮转走就是 false）。 */
function hasPlainChat(date) {
  try { return fs.statSync(path.join(LOG_DIR, `chat-${date}.log`)).size > 0 } catch { return false }
}

function readChatRaw(date) {
  let raw = ''
  for (const f of chatFilesFor(date)) {
    try {
      const buf = fs.readFileSync(f)
      const text = f.endsWith('.gz') ? gunzipSync(buf).toString('utf8') : buf.toString('utf8')
      if (text) raw += text
    } catch { /* 读不到就跳过 */ }
  }
  return raw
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

/** 从已筛选的行算小时分布和条数；公开视图必须先筛再统计。 */
function statsFromLines(lines) {
  const buckets = emptyHourly()
  for (const l of lines) {
    const h = Number(String(l?.time ?? '').slice(0, 2))
    if (!Number.isInteger(h) || h < 0 || h > 23) continue
    if (l.dir === 'in') buckets[h].in += 1
    else buckets[h].out += 1
  }
  return { hourly: buckets, total: lines.length }
}

function readChat(date = dayKey(), limit = MAX_LINES) {
  const raw = readChatRaw(date)
  if (!raw) return { lines: [], hourly: emptyHourly(), total: 0, all: [] }
  const all = parseChatLines(raw)
  const buckets = emptyHourly()
  for (const l of all) {
    const h = Number(l.time.slice(0, 2))
    if (!Number.isInteger(h) || h < 0 || h > 23) continue
    if (l.dir === 'in') buckets[h].in += 1
    else buckets[h].out += 1
  }
  // all 留给统计：展示行会按 limit 截断，条数和小时分布不能跟着被切掉
  return { lines: all.slice(-limit), hourly: buckets, total: all.length, all }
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
  scan(LOG_DIR, /^chat-(\d{4}-\d{2}-\d{2})\.log(-\d{8})?$/)
  scan(ARCHIVE_DIR, /^chat-(\d{4}-\d{2}-\d{2})\.log\.gz$/)

  const out = []
  for (const date of seen) {
    const raw = readChatRaw(date)
    const parsed = parseChatLines(raw)
    // 公开日期条只数和机主的私聊，避免访客从「今天 N 条」看出她和别人聊了多少
    const n = withWeb ? parsed.length : parsed.filter(isOwnerPrivateLine).length
    if (!n) continue
    out.push({
      date,
      n,
      // 明文里已经没东西了（被压缩或被轮转走），前端标一下
      gz: !hasPlainChat(date),
    })
  }
  // 新的一天刚开始，chat-<今天>.log 还没建出来。
  // 这时候也必须给「今天」留一格，否则日期条里没有今天，回不去。
  const today = dayKey()
  if (!out.some(x => x.date === today)) out.push({ date: today, n: 0, gz: false })
  // 网页里聊的也要算进当天的条数，否则明明聊了 6 句，日期条还写着「今天 0」
  // （只给持口令的人看：网页对话属于私事，不该出现在公开的日期条上）
  // 2026-12-19：网页对话和 QQ 日记分开，日期条只数 QQ 记录，不再加网页条数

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

/**
 * 2026-12-19：公开视图不给别人的聊天记录。
 * 日志里 who 的形态：私聊是对方 QQ 号；群聊收到是「群<群号>/<QQ>」，发出是「群<群号>」；
 * 另有「空间动态」。只有和机主的私聊（who 等于 OWNER_QQ）能公开，
 * 别人的来信、她回给别人的话、群里的来往都不给没口令的访客。
 */
function isOwnerPrivateLine(l) {
  return String(l?.who ?? '') === String(OWNER_QQ)
}

function publicChatLines(lines, adminView) {
  return adminView ? lines : lines.filter(isOwnerPrivateLine)
}

/**
 * 语音缓存键 → 出现过的对话对象（who）。
 * 键由语音正文算出来，和 parseChatLines 里的 vkey 同一套规则。
 * 扫明文 + 归档；结果缓存几十秒，避免每次取语音都解压一遍。
 * 返回 Map；若某键不在表里，表示日志里完全找不到（无法判断归属）。
 */
let voiceOwnerCache = { at: 0, map: null }
function voiceOwnerMap() {
  if (voiceOwnerCache.map && Date.now() - voiceOwnerCache.at < 60_000) return voiceOwnerCache.map
  const map = new Map()
  const dates = new Set()
  try {
    for (const f of fs.readdirSync(LOG_DIR)) {
      const m = /^chat-(\d{4}-\d{2}-\d{2})\.log/.exec(f)
      if (m) dates.add(m[1])
    }
  } catch { /* 没有日志目录就空表 */ }
  try {
    for (const f of fs.readdirSync(ARCHIVE_DIR)) {
      const m = /^chat-(\d{4}-\d{2}-\d{2})\.log\.gz$/.exec(f)
      if (m) dates.add(m[1])
    }
  } catch { /* 没有归档就跳过 */ }
  for (const date of dates) {
    for (const l of parseChatLines(readChatRaw(date))) {
      if (l.kind !== 'voice' || !l.vkey) continue
      if (!map.has(l.vkey)) map.set(l.vkey, new Set())
      map.get(l.vkey).add(String(l.who))
    }
  }
  voiceOwnerCache = { at: Date.now(), map }
  return map
}

/**
 * 没口令时能不能取这条 QQ 语音缓存。
 * - 日志里能对上，且全部出现在机主私聊（who === OWNER_QQ）→ 放行
 * - 日志里出现过别人 → 拒绝
 * - 日志里完全找不到 → 无法判断，拒绝（优先不泄露）
 */
function allowPublicVoice(key) {
  const map = voiceOwnerMap()
  const whos = map.get(key)
  if (!whos || whos.size === 0) return false
  const owner = String(OWNER_QQ)
  for (const w of whos) {
    if (w !== owner) return false
  }
  return true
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
function searchChat(q, limit = 80, adminView = false) {
  const kw = String(q || '').trim().toLowerCase()
  if (!kw) return { q: '', total: 0, days: 0, limit, hits: [] }
  const hits = []
  const dates = new Set()
  // 口令视图要扫全部日期；公开日期条会丢掉只有别人的日子，不能拿来给口令搜索
  for (const info of listChatDays(adminView)) {
    const all = publicChatLines(parseChatLines(readChatRaw(info.date)), adminView)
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

/**
 * 人格判定结果。判定器 tools/persona-judge.mjs 实际写的是
 * state/persona/judgments-all.json（含 baseline.rate / hardPass / hardTotal），
 * 也可能另有 state/persona/report.txt。旧路径 state/persona-judge.json 仍兼容。
 * 只读已有结果；读不到或里面没有可用的数，就返回 null，页面显示空状态，不编分数。
 */
function readPersonaJudge() {
  const candidates = [
    path.join(STATE_DIR, 'persona', 'judgments-all.json'),
    path.join(STATE_DIR, 'persona-judge.json'),
  ]
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      const j = readJson(file, null)
      if (!j || typeof j !== 'object' || Array.isArray(j)) continue
      const b = j.baseline
      if (b && typeof b === 'object' && Number.isFinite(Number(b.rate))) {
        const pct = (Number(b.rate) * 100).toFixed(1) + '%'
        const cnt = Number.isFinite(Number(b.hardPass)) && Number.isFinite(Number(b.hardTotal))
          ? `（${b.hardPass}/${b.hardTotal}）` : ''
        const groups = Number.isFinite(Number(j.totals?.groups)) ? `，共 ${j.totals.groups} 轮` : ''
        const pcs = Number.isFinite(Number(j.pcs)) && j.pcs !== null ? `；PCS ${j.pcs}` : '；PCS 未测'
        return {
          score: Number(b.rate),
          summary: `硬规则一致率 ${pct}${cnt}${groups}${pcs}`,
          generatedAt: j.generatedAt ?? null,
          source: path.basename(file),
        }
      }
      if (j.score != null || j.kappa != null || j.pcs != null || j.summary || j.detail) return j
    } catch { /* 读坏了就看下一个 */ }
  }
  try {
    const rp = path.join(STATE_DIR, 'persona', 'report.txt')
    if (fs.existsSync(rp)) {
      const text = fs.readFileSync(rp, 'utf8').replace(/^\uFEFF/, '').trim()
      if (text) return { summary: text.slice(0, 300), source: 'report.txt' }
    }
  } catch { /* 忽略 */ }
  return null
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

  const layers = Array.isArray(owner.layers) ? owner.layers : []
  const spirit = Number.isFinite(Number(owner.spirit)) ? Number(owner.spirit) : null
  const history = Array.isArray(owner.history) ? owner.history.slice(-12) : []
  const personaJudge = readPersonaJudge()

  const hotSample = []
  for (const [day, arr] of Object.entries(memory.hot ?? {})) {
    for (const x of (Array.isArray(arr) ? arr : [])) {
      const t = typeof x === 'string' ? x : (x && x.text) || ''
      if (t) hotSample.push({ day, text: String(t).slice(0, 80), uid: (x && x.uid) || null })
    }
  }
  const warmSample = Object.entries(memory.warm ?? {}).slice(-8).map(([day, text]) => ({
    day,
    text: String(typeof text === 'string' ? text : (text?.text ?? '')).slice(0, 100),
  }))
  const coldSample = (Array.isArray(memory.cold) ? memory.cold : []).slice(-8).map(x => {
    if (typeof x === 'string') return { text: x.slice(0, 100), uid: null }
    return { text: String(x?.text ?? '').slice(0, 100), uid: x?.uid ?? null }
  })

  return {
    mood: {
      type: owner.type ?? '正常',
      intensity: Number(owner.intensity ?? 0),
      cause: owner.cause ?? '',
      layers: layers.map(l => ({
        type: l.type ?? '',
        intensity: Number(l.intensity ?? 0),
        cause: l.cause ?? '',
      })),
      spirit,
      spiritLabel: spirit == null ? null : (
        spirit >= 85 ? '亢奋' : spirit >= 65 ? '精神饱满' : spirit >= 40 ? '微微疲惫' : spirit >= 20 ? '困倦' : '困倦昏沉'
      ),
      history: history.map(h => ({
        at: h.at ?? '',
        type: h.type ?? '',
        delta: h.delta,
        cause: h.cause ?? '',
      })),
      disabledCategories: Array.isArray(owner.disabledCategories) ? owner.disabledCategories : [],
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
    memoryDetail: {
      hot: hotSample.slice(-12),
      warm: warmSample,
      cold: coldSample,
    },
    unsaid: unsaid.slice(-5),
    quietNight: Boolean(heart.quietNight),
    personaJudge,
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
function weekTrend(days = 7, adminView = true) {
  const list = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000)
    // 走 readChatRaw：这里也要能读归档，否则超过 14 天的柱子和词就凭空没了
    // 公开视图只统计和机主的私聊，口令视图保留全量
    const all = publicChatLines(parseChatLines(readChatRaw(dayKey(d))), adminView)
    let ins = 0
    let outs = 0
    for (const m of all) {
      if (m.dir === 'in') ins += 1
      else outs += 1
    }
    const p = n => String(n).padStart(2, '0')
    list.push({
      day: p(d.getMonth() + 1) + '-' + p(d.getDate()),
      in: ins,
      out: outs,
    })
  }
  return list
}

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
function wordCloud(days = 7, topN = 16, adminView = true) {
  const texts = []
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000)
    const all = publicChatLines(parseChatLines(readChatRaw(dayKey(d))), adminView)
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

// 2026-12-17：安全响应头。页面里有内联脚本和样式，所以 CSP 只能
// 用 'unsafe-inline' 配 'self'；不引外部 CDN（本来就一个都没有）。
const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'geolocation=(), microphone=(), camera=()',
}

function send(res, code, type, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  res.writeHead(code, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-store',
    ...SEC_HEADERS,
  })
  res.end(buf)
}

/**
 * 发一个静态文件。走 send()，所以安全头全都带上。
 *
 * 2026-12-17：原来这些路由各自 res.writeHead，绕过了 send() 里的安全头 ——
 * 于是 /bg/、/photos/、/fonts/、/api/voice/ 这些响应一个安全头都没有。
 */
function sendFile(res, type, buf, cacheControl) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  res.writeHead(200, {
    'content-type': type,
    'content-length': b.length,
    'cache-control': cacheControl || 'public, max-age=300',
    ...SEC_HEADERS,
  })
  res.end(b)
}
function json(res, code, obj) {
  send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj))
}


// ── 2026-12-19 第 1 步：她记住了什么（只给持口令的人看内容）──
// 记忆内容跟心事、信任值同级：不持口令只给计数，不给内容。
// 展示页只读 state/memory.json、state/pinned.json；删记忆不在这里做，
// 交给桥的 POST /forget（只允许本机），由桥调用已有的 forgetMemory()，
// 免得展示页直接改文件、又被桥内存里的那份覆盖回去。
const MEMORY_TEXT_MAX = 60

function maskMemoryText(text) {
  let s = String(text ?? '').replace(/\s+/g, ' ').trim()
  // 长数字串（QQ 号、手机号之类）打码
  s = s.replace(/\d{5,}/g, (d) => d.slice(0, 2) + '***')
  if (s.length > MEMORY_TEXT_MAX) s = s.slice(0, MEMORY_TEXT_MAX) + '…'
  return s
}

function memoryCountsAll(memory, pinned) {
  const hot = Object.values(memory.hot ?? {}).reduce((a, v) => a + (Array.isArray(v) ? v.length : 0), 0)
  const people = Object.values(memory.people ?? {}).reduce((a, v) => a + (Array.isArray(v) ? v.length : 0), 0)
  return {
    hot,
    warm: Object.keys(memory.warm ?? {}).length,
    cold: Array.isArray(memory.cold) ? memory.cold.length : 0,
    people,
    pinned: Array.isArray(pinned?.list) ? pinned.list.length : 0,
  }
}

/** 列出记忆条目：截断 + 来源 + 时间。最近的排前面，最多 limit 条。 */
function listMemoryEntries(limit = 60) {
  const memory = readJson(STATE_DIR + '/memory.json', {})
  const pinned = readJson(STATE_DIR + '/pinned.json', { list: [] })
  const out = []
  const isDate = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k))
  for (const [day, arr] of Object.entries(memory.hot ?? {})) {
    if (!Array.isArray(arr)) continue
    for (const x of arr) out.push({ source: '热记忆', time: isDate(day) ? day : '', text: maskMemoryText(x) })
  }
  for (const [day, tx] of Object.entries(memory.warm ?? {})) {
    out.push({ source: '温记忆（当天摘要）', time: isDate(day) ? day : '', text: maskMemoryText(tx) })
  }
  for (const x of (Array.isArray(memory.cold) ? memory.cold : [])) {
    out.push({ source: '冷记忆', time: '', text: maskMemoryText(x) })
  }
  for (const arr of Object.values(memory.people ?? {})) {
    if (!Array.isArray(arr)) continue
    // 不带 QQ 号，只标来源
    for (const x of arr) out.push({ source: '关于某个人', time: '', text: maskMemoryText(x) })
  }
  for (const p of (Array.isArray(pinned?.list) ? pinned.list : [])) {
    const text = typeof p === 'string' ? p : (p?.text ?? '')
    const at = typeof p === 'object' && p ? String(p.at ?? p.date ?? '').slice(0, 10) : ''
    out.push({ source: '钉住的原话', time: at, text: maskMemoryText(text) })
  }
  const filtered = out.filter(e => e.text !== '')
  // 有日期的按日期倒序排前面，没日期的保持原顺序放后面
  const dated = filtered.filter(e => e.time).sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0))
  const undated = filtered.filter(e => !e.time)
  return {
    counts: memoryCountsAll(memory, pinned),
    total: filtered.length,
    entries: [...dated, ...undated].slice(0, limit),
  }
}

async function forgetViaBridge(keyword) {
  const res = await fetch(BRIDGE + '/forget', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keyword }),
    signal: AbortSignal.timeout(10_000),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.error || ('桥返回 ' + res.status))
  return j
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
<meta name="theme-color" content="#faf9f5">
<meta name="description" content="大肥鱼是一个有情绪、有记忆的 QQ 人格机器人。这个页面只读地展示她今天在干什么、最近跟谁聊了什么，你也能直接跟她说两句。">
<meta property="og:type" content="website">
<meta property="og:title" content="大肥鱼 · 现在在干什么">
<meta property="og:description" content="有情绪、有记忆的 QQ 人格机器人 · 只读展示">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23c2410c'/%3E%3Cpath d='M7 12c4-4 14-4 18 0-1 8-4 11-9 11s-8-3-9-11z' fill='%23fafafa'/%3E%3Ccircle cx='13' cy='16' r='1.7' fill='%23c2410c'/%3E%3Ccircle cx='19' cy='16' r='1.7' fill='%23c2410c'/%3E%3C/svg%3E">
<title>大肥鱼 · 现在在干什么</title>
<style>


*{box-sizing:border-box}
:root, body[data-theme="light"], body[data-theme="paper"]{
  /* Official shadcn zinc (HSL channels) — ui.shadcn.com/r/themes.css .theme-zinc */
  --background: 0 0% 100%;
  --foreground: 240 10% 3.9%;
  --muted: 240 4.8% 95.9%;
  --muted-foreground: 240 3.8% 46.1%;
  --popover: 0 0% 100%;
  --popover-foreground: 240 10% 3.9%;
  --card: 0 0% 100%;
  --card-foreground: 240 10% 3.9%;
  --border: 240 5.9% 90%;
  --input: 240 5.9% 90%;
  --primary: 240 5.9% 10%;
  --primary-foreground: 0 0% 98%;
  --secondary: 240 4.8% 95.9%;
  --secondary-foreground: 240 5.9% 10%;
  --accent: 240 4.8% 95.9%;
  --accent-foreground: 240 5.9% 10%;
  --destructive: 0 84.2% 60.2%;
  --destructive-foreground: 0 0% 98%;
  --ring: 240 5.9% 10%;
  --radius: 0.5rem;
  /* chart colors (shadcn charts zinc-ish) */
  --chart-1: 240 5.9% 10%;
  --chart-2: 240 3.8% 46.1%;
  --chart-3: 173 58% 39%;
  --chart-4: 43 74% 66%;
  --chart-5: 27 87% 67%;
  /* bridge old page vars so existing JS/CSS class names keep working */
  --paper: hsl(var(--background));
  --slip: hsl(var(--card));
  --ink: hsl(var(--foreground));
  --ink2: hsl(var(--muted-foreground));
  --dim: hsl(var(--muted-foreground));
  --line: hsl(var(--border));
  --rule: hsl(var(--border));
  --rule2: hsl(var(--muted));
  --card-bg: hsl(var(--card));
  --btn: hsl(var(--primary));
  --btnhover: hsl(var(--primary) / 0.9);
  --red: hsl(var(--chart-1));
  --red-hi: hsl(var(--foreground));
  --olive: hsl(var(--chart-2));
  --gold: hsl(var(--chart-4));
  --amber: hsl(var(--chart-5));
  --blue: hsl(221 83% 53%);
  --green: hsl(var(--chart-3));
  --grid: hsl(var(--muted));
  --dim-c: hsl(var(--muted-foreground));
  --accent-c: hsl(var(--primary));
  --bg: hsl(var(--background));
  --font-body: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  --font-serif: var(--font-body);
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
}
body[data-theme="dark"]{
  /* .dark .theme-zinc */
  --background: 240 10% 3.9%;
  --foreground: 0 0% 98%;
  --muted: 240 3.7% 15.9%;
  --muted-foreground: 240 5% 64.9%;
  --popover: 240 10% 3.9%;
  --popover-foreground: 0 0% 98%;
  --card: 240 10% 3.9%;
  --card-foreground: 0 0% 98%;
  --border: 240 3.7% 15.9%;
  --input: 240 3.7% 15.9%;
  --primary: 0 0% 98%;
  --primary-foreground: 240 5.9% 10%;
  --secondary: 240 3.7% 15.9%;
  --secondary-foreground: 0 0% 98%;
  --accent: 240 3.7% 15.9%;
  --accent-foreground: 0 0% 98%;
  --destructive: 0 62.8% 30.6%;
  --destructive-foreground: 0 0% 98%;
  --ring: 240 4.9% 83.9%;
  --chart-1: 220 70% 50%;
  --chart-2: 160 60% 45%;
  --chart-3: 30 80% 55%;
  --chart-4: 280 65% 60%;
  --chart-5: 340 75% 55%;
  --paper: hsl(var(--background));
  --slip: hsl(var(--card));
  --ink: hsl(var(--foreground));
  --ink2: hsl(var(--muted-foreground));
  --dim: hsl(var(--muted-foreground));
  --line: hsl(var(--border));
  --rule: hsl(var(--border));
  --rule2: hsl(var(--muted));
  --card-bg: hsl(var(--card));
  --btn: hsl(var(--primary));
  --btnhover: hsl(var(--primary) / 0.9);
  --red: hsl(var(--chart-1));
  --red-hi: hsl(var(--foreground));
  --olive: hsl(var(--chart-2));
  --gold: hsl(var(--chart-4));
  --amber: hsl(var(--chart-5));
  --green: hsl(var(--chart-2));
  --grid: hsl(var(--muted));
  --dim-c: hsl(var(--muted-foreground));
  --accent-c: hsl(var(--primary));
  --bg: hsl(var(--background));
}
html,body{margin:0;padding:0;color:hsl(var(--foreground));background:hsl(var(--background));
  font-family:var(--font-body);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased}
body{min-height:100vh}
.wrap{max-width:1100px;margin:0 auto;padding:32px 24px 64px}

/* Header — dashboard shell */
.dash-top{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:24px}
.id{display:flex;align-items:center;gap:14px}
.id-face{width:48px;height:48px;flex:none;object-fit:cover;border-radius:calc(var(--radius) + 2px);border:1px solid hsl(var(--border));background:hsl(var(--muted))}
.id-txt h1{font-family:var(--font-body);font-size:22px;line-height:1.2;margin:0;font-weight:600;letter-spacing:-0.02em;color:hsl(var(--foreground))}
.hand{display:none}
.id-sub{margin:6px 0 0;color:hsl(var(--muted-foreground));font-size:13px;max-width:42rem;line-height:1.5}
.hd-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.sub{color:hsl(var(--muted-foreground));font-size:13px;display:inline-flex;align-items:center;gap:0}
.dot{display:inline-block;width:8px;height:8px;border-radius:999px;margin-right:8px;vertical-align:middle;background:hsl(var(--destructive))}
.dot.on{background:hsl(142 71% 45%)}.dot.off{background:hsl(var(--destructive))}

/* Button — registry new-york button (outline / default) */
.theme-btn,.btn,.wrow button,#wbtn,.admin button,.search button,.stream-tools button,.day,.plain{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;
  border-radius:calc(var(--radius) - 2px);font-size:13px;font-weight:500;font-family:var(--font-body);
  height:36px;padding:0 16px;cursor:pointer;transition:background-color .15s,color .15s,border-color .15s,opacity .15s;
  border:1px solid transparent;line-height:1}
.theme-btn,.plain,.day,.wmic,.stream-tools button{
  background:hsl(var(--background));border-color:hsl(var(--input));color:hsl(var(--foreground));
  box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05)}
.theme-btn:hover,.plain:hover,.day:hover,.stream-tools button:hover{background:hsl(var(--accent));color:hsl(var(--accent-foreground))}
.search button,.wrow button:not(.wmic),.admin button{
  background:hsl(var(--primary));color:hsl(var(--primary-foreground));box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05)}
.search button:hover,.wrow button:not(.wmic):hover,.admin button:hover{background:hsl(var(--primary) / 0.9)}
.wrow button:disabled,.search button:disabled{opacity:.5;cursor:default}

/* Badge — health strip */
.health{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 20px}
.health .item{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;
  border:1px solid hsl(var(--border));background:hsl(var(--background));
  border-radius:calc(var(--radius) - 2px);padding:4px 10px;font-size:12px;font-weight:500;color:hsl(var(--foreground))}
.health .led{width:6px;height:6px;border-radius:999px;background:hsl(var(--destructive))}
.health .led.ok{background:hsl(142 71% 45%)}
.health .name{color:hsl(var(--muted-foreground));font-weight:500}
.health .sep{display:none}
.health .disk{color:hsl(var(--muted-foreground));font-size:12px}
.health .disk b{color:hsl(var(--foreground));font-weight:600}

/* TabsList + TabsTrigger — registry new-york tabs */
.tabs{display:inline-flex;height:36px;align-items:center;justify-content:center;border-radius:calc(var(--radius));
  background:hsl(var(--muted));padding:4px;color:hsl(var(--muted-foreground));margin:0 0 24px;border:0;gap:0;width:auto;max-width:100%}
.tab{background:transparent;border:0;border-bottom:0;color:hsl(var(--muted-foreground));
  display:inline-flex;align-items:center;justify-content:center;white-space:nowrap;
  border-radius:calc(var(--radius) - 2px);padding:0 12px;height:28px;font-size:13px;font-weight:500;
  font-family:var(--font-body);cursor:pointer;transition:all .15s;margin:0}
.tab:hover{color:hsl(var(--foreground))}
.tab.on{background:hsl(var(--background));color:hsl(var(--foreground));box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05);font-weight:500}

/* Card — registry new-york-v4 card: rounded-xl border bg-card shadow-sm */
.panel,.sketch,.sec,.wchat,.admin,.days-wrap,.search-card{
  background:hsl(var(--card));color:hsl(var(--card-foreground));
  border:1px solid hsl(var(--border));border-radius:calc(var(--radius) + 4px);
  box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05);padding:24px;margin:0 0 16px}
.panel h3,.sec h2,.whead{margin:0 0 4px;font-size:16px;font-weight:600;letter-spacing:-0.01em;color:hsl(var(--card-foreground));
  font-family:var(--font-body);border:0;padding:0;text-transform:none}
.panel .card-desc,.trend-tip,.days-tip,.id-sub,.wtip,.sketch-label{color:hsl(var(--muted-foreground));font-size:13px;font-weight:400}
.panel h3 + .legend,.panel h3 + .card-desc{margin-top:2px}
.trend-tip{margin-top:10px}
.legend{display:flex;gap:16px;font-size:12px;color:hsl(var(--muted-foreground));margin:8px 0 14px}
.legend i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;vertical-align:middle}

/* Today hero metric cards */
.sketch{padding:24px}
.sketch-label{font-size:12px;font-weight:500;text-transform:none;letter-spacing:0;margin:0 0 8px;color:hsl(var(--muted-foreground))}
.sketch-big{font-family:var(--font-body);font-size:28px;line-height:1.25;margin:0 0 20px;color:hsl(var(--foreground));font-weight:600;letter-spacing:-0.02em}
.sketch-big small{font-size:13px;color:hsl(var(--muted-foreground));font-weight:400;display:block;margin-top:6px}
.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:0;padding:0;border:0}
.facts>div{min-width:0;padding:14px 16px;border:1px solid hsl(var(--border));border-radius:var(--radius);background:hsl(var(--background));border-left:1px solid hsl(var(--border))}
.facts dt{margin:0;font-size:12px;font-weight:500;color:hsl(var(--muted-foreground))}
.facts dd{margin:6px 0 0;font-size:20px;color:hsl(var(--foreground));font-family:var(--font-body);font-weight:600;letter-spacing:-0.02em}
.facts dd small{font-size:12px;color:hsl(var(--muted-foreground));font-weight:400;font-family:var(--font-body)}
.mood-dots{display:inline-flex;gap:4px;vertical-align:middle}
.mood-dots i{width:7px;height:7px;border-radius:999px;background:hsl(var(--border));display:inline-block}
.mood-dots i.on{background:hsl(var(--primary))}

canvas#trend,canvas#week{width:100%!important;max-width:100%;height:180px!important;display:block}
.cloud{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.cloud span{color:hsl(var(--foreground));padding:4px 10px;font-size:13px;background:hsl(var(--secondary));
  border:1px solid transparent;border-radius:calc(var(--radius) - 2px);font-weight:500}
.cloud span.big{color:hsl(var(--primary-foreground));background:hsl(var(--primary));font-size:13px;font-family:var(--font-body)}
.cloud span.empty{background:transparent;border:0;color:hsl(var(--muted-foreground));padding:0;font-weight:400}
.note{background:hsl(var(--background));border:1px solid hsl(var(--border));border-left:3px solid hsl(var(--primary));
  border-radius:var(--radius);padding:14px 16px;margin-bottom:10px;color:hsl(var(--foreground));font-size:14px;line-height:1.6}
.sec .n,.wleft{font-size:12px;font-weight:400;color:hsl(var(--muted-foreground));margin-left:8px}

/* Diary search + days */
.search{display:flex;gap:8px;margin:0 0 16px;align-items:center}
.search input,#q,#wmsg,#tok,input[type=search],input[type=password],input[type=text]{
  display:flex;height:36px;width:100%;border-radius:calc(var(--radius) - 2px);
  border:1px solid hsl(var(--input));background:transparent;padding:4px 12px;
  font-size:14px;color:hsl(var(--foreground));font-family:var(--font-body);
  box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05);outline:none;transition:box-shadow .15s,border-color .15s}
.search input:focus,#q:focus,#wmsg:focus,#tok:focus{outline:none;box-shadow:0 0 0 1px hsl(var(--ring));border-color:hsl(var(--ring))}
.search input::placeholder,#wmsg::placeholder,#tok::placeholder,#q::placeholder{color:hsl(var(--muted-foreground))}
.search{background:hsl(var(--card));border:1px solid hsl(var(--border));border-radius:calc(var(--radius) + 4px);
  box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05);padding:16px}
.days-wrap{padding:20px 24px}
.days{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.day{height:32px;padding:0 12px;font-size:12px}
.day.on{background:hsl(var(--primary));color:hsl(var(--primary-foreground));border-color:transparent}
.day .n{opacity:.7;margin-left:4px}

/* Timeline bubbles — keep readable, shadcn-neutral */
.tl{display:flex;flex-direction:column;gap:10px;margin-top:14px}
.msg{display:flex;gap:10px;align-items:flex-start}
.msg .t{font-size:11px;color:hsl(var(--muted-foreground));font-family:var(--font-mono);min-width:52px;padding-top:8px}
.bb{background:hsl(var(--muted));border:1px solid hsl(var(--border));border-radius:var(--radius);padding:10px 14px;
  font-size:14px;line-height:1.55;color:hsl(var(--foreground));max-width:100%}
.msg.her .bb{background:hsl(var(--primary));color:hsl(var(--primary-foreground));border-color:transparent}
.msg.me .bb,.msg.other .bb{background:hsl(var(--secondary));color:hsl(var(--secondary-foreground))}
.stream-tools{margin:8px 0}
.stream-tools button{height:32px;font-size:12px;padding:0 12px}

/* Web chat card */
.wchat{margin-top:16px}
/* 2026-12-19：网页对话自己的列表，和上面的 QQ 日记时间线分开 */
.wtl{margin:0 0 12px;max-height:420px;overflow-y:auto}
.wtl:empty{display:none}
.whead{display:flex;align-items:center;gap:8px;margin-bottom:12px;font-size:16px;font-weight:600}
.wdot{width:8px;height:8px;border-radius:999px;background:hsl(142 71% 45%);flex:none}
.wleft{margin-left:auto;font-size:12px;color:hsl(var(--muted-foreground));font-weight:400}
.wrow{display:flex;gap:8px}
.wrow input{flex:1;min-width:0}
.wmic{background:hsl(var(--background))!important;border:1px solid hsl(var(--input))!important;color:hsl(var(--foreground))!important;
  padding:0 12px!important;min-width:40px;height:36px;box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05)}
.wmic:hover{background:hsl(var(--accent))!important}
.wmic.on{background:hsl(var(--destructive))!important;border-color:transparent!important;color:#fff!important;animation:wrec 1.1s ease-in-out infinite}
@keyframes wrec{0%,100%{opacity:1}50%{opacity:.55}}
.wtip{font-size:12px;color:hsl(var(--muted-foreground));margin-top:10px;min-height:15px}
.wtip b{color:hsl(var(--foreground));font-weight:600}
.admin{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.admin input{width:220px;max-width:100%}
.admin .out{width:100%;margin-top:8px;color:hsl(var(--muted-foreground));font-size:13px;white-space:pre-wrap}
.admin button{margin-left:0}

/* Health panels rows */
.row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid hsl(var(--border));font-size:13px}
.row:last-child{border-bottom:none}
.row .rk{color:hsl(var(--muted-foreground))}
.ok-t{color:hsl(142 71% 45%)}.bad-t{color:hsl(var(--destructive))}
.bar{height:8px;background:hsl(var(--muted));border-radius:999px;overflow:hidden;margin:10px 0 4px}
.bar i{display:block;height:100%;background:hsl(var(--primary));border-radius:999px;transition:width .3s}
.bar i.warn{background:hsl(var(--chart-5))}

footer{border-top:1px solid hsl(var(--border));padding-top:20px;color:hsl(var(--muted-foreground));font-size:12px;margin-top:28px;line-height:1.7}
footer code{background:hsl(var(--muted));padding:2px 6px;border-radius:4px;font-size:11px;font-family:var(--font-mono)}
footer .credit{margin-top:8px;font-size:12px}
footer .credit.ds{display:flex;align-items:center;gap:8px;margin-top:12px;color:hsl(var(--muted-foreground))}
footer .credit.ds img{display:block;width:18px;height:18px;flex:none}
footer .credit.ds .ds-name{font-weight:600;color:hsl(var(--foreground))}

.hit{border:1px solid hsl(var(--border));border-radius:var(--radius);padding:12px 14px;margin-bottom:8px;background:hsl(var(--card))}
.hit .meta{font-size:12px;color:hsl(var(--muted-foreground));margin-bottom:6px}
.vplay{border:1px solid hsl(var(--input));background:hsl(var(--background));border-radius:calc(var(--radius) - 2px);
  height:28px;padding:0 10px;font-size:12px;cursor:pointer;color:hsl(var(--foreground))}
.typing .bb{display:flex;gap:4px;align-items:center;padding:14px 16px}
.typing .dot{width:5px;height:5px;border-radius:50%;background:hsl(var(--muted-foreground));animation:wblink 1.2s infinite;margin:0}
.typing .dot:nth-child(2){animation-delay:.2s}
.typing .dot:nth-child(3){animation-delay:.4s}
@keyframes wblink{0%,60%,100%{opacity:.22}30%{opacity:1}}
.mstop{width:8px;height:8px;border-radius:2px;background:currentColor;display:inline-block}
.wtag{font-size:10px;padding:0 4px;border-radius:4px;border:1px solid hsl(var(--border));color:hsl(var(--muted-foreground));margin-left:6px}
.empty{color:hsl(var(--muted-foreground))}

@media (max-width:720px){
  .facts{grid-template-columns:1fr}
  .wrap{padding:20px 14px 48px}
  .dash-top{flex-direction:column;align-items:stretch}
  .sketch-big{font-size:22px}
}


/* diary timeline layout, same structure as the live page */
.tline{display:flex;gap:10px;margin-bottom:14px;align-items:flex-start}
.tline.out{flex-direction:row-reverse}
.tline.webrev{flex-direction:row-reverse}
.tline.out.webrev{flex-direction:row}
.tline.webrev .tmain{text-align:right}
.tline.out.webrev .tmain{text-align:left}
.avt{flex:0 0 32px;width:32px;height:32px;border-radius:999px;overflow:hidden;
  display:flex;align-items:center;justify-content:center;font-size:12px;
  background:hsl(var(--muted));color:hsl(var(--muted-foreground));border:1px solid hsl(var(--border))}
.avt img{width:100%;height:100%;object-fit:cover;display:block}
.tmain{max-width:min(calc(100% - 44px),640px);min-width:0}
.tline.out .tmain{text-align:right}
.tmeta{font-size:12px;color:hsl(var(--muted-foreground));margin-bottom:4px}
.bb{display:inline-block;text-align:left;max-width:100%;white-space:pre-wrap;word-break:break-word}
.tline.out .bb{background:hsl(var(--primary));color:hsl(var(--primary-foreground));border-color:transparent}
/* 一条消息拆成多个气泡时：上下排列，她靠左、你靠右 */
.pstack{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.tline.out .pstack{align-items:flex-end}
.tline.webrev .pstack{align-items:flex-end}
.tline.out.webrev .pstack{align-items:flex-start}
/* 时间线重画后，已经显示过的消息不再播入场动画；只有新冒出来的轻微浮现 */
#tl.tl-redrawn .tline{animation:none}
#tl.tl-redrawn .tline.fresh{animation:tlFreshIn .35s var(--ease-warm) both}
@keyframes tlFreshIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}



/* ===== shadcn dashboard-01 shell (sidebar + inset) ===== */
@font-face{
  font-family:"Noto Sans CJK SC";
  src:local("Noto Sans CJK SC"),local("NotoSansCJK-Regular"),
      url("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc") format("truetype");
  font-weight:400;font-style:normal;font-display:swap;
}
@font-face{
  font-family:"Noto Sans CJK SC";
  src:local("Noto Sans CJK SC"),local("NotoSansCJK-Bold"),
      url("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc") format("truetype");
  font-weight:600;font-style:normal;font-display:swap;
}
:root, body[data-theme="light"], body[data-theme="paper"]{
  --sidebar: 0 0% 98%;
  --sidebar-foreground: 240 5.3% 26.1%;
  --sidebar-border: 220 13% 91%;
  --sidebar-accent: 240 4.8% 95.9%;
  --sidebar-accent-foreground: 240 5.9% 10%;
  --sidebar-primary: 240 5.9% 10%;
  --sidebar-primary-foreground: 0 0% 98%;
  --sidebar-ring: 217.2 91.2% 59.8%;
  --font-body: "Noto Sans CJK SC", "Noto Sans SC", ui-sans-serif, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}
body[data-theme="dark"]{
  --sidebar: 240 5.9% 10%;
  --sidebar-foreground: 240 4.8% 95.9%;
  --sidebar-border: 240 3.7% 15.9%;
  --sidebar-accent: 240 3.7% 15.9%;
  --sidebar-accent-foreground: 240 4.8% 95.9%;
  --sidebar-primary: 224.3 76.3% 48%;
  --sidebar-primary-foreground: 0 0% 100%;
}

html,body{margin:0;padding:0;height:100%;}
body{
  min-height:100vh;color:hsl(var(--foreground));background:hsl(var(--background));
  font-family:var(--font-body);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;
}

/* Kill old single-column wrap */
.wrap{max-width:none;margin:0;padding:0}

.app{
  display:flex;min-height:100vh;width:100%;
  --sidebar-width:16rem; --header-height:3.25rem;
}
.sidebar{
  width:var(--sidebar-width);flex:none;display:flex;flex-direction:column;
  background:hsl(var(--sidebar));color:hsl(var(--sidebar-foreground));
  border-right:1px solid hsl(var(--sidebar-border));
  position:sticky;top:0;height:100vh;overflow:auto;
}
.sidebar-header{
  display:flex;align-items:center;gap:12px;padding:14px 16px;
  border-bottom:1px solid hsl(var(--sidebar-border));
}
.sidebar-logo{
  width:36px;height:36px;border-radius:calc(var(--radius));object-fit:cover;
  border:1px solid hsl(var(--sidebar-border));background:hsl(var(--muted));flex:none;
}
.sidebar-brand{min-width:0}
.sidebar-brand .name{font-weight:600;font-size:14px;letter-spacing:-0.01em;color:hsl(var(--sidebar-foreground));line-height:1.2}
.sidebar-brand .sub{font-size:11px;color:hsl(var(--muted-foreground));margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.sidebar-content{flex:1;padding:12px 10px;display:flex;flex-direction:column;gap:18px}
.nav-group-label{
  font-size:11px;font-weight:500;color:hsl(var(--muted-foreground));
  padding:0 10px 6px;letter-spacing:0.02em;
}
.nav-main{display:flex;flex-direction:column;gap:2px}

/* Sidebar nav items reuse .tab for showTab() */
.sidebar .tab, .sidebar button.tab{
  display:flex;align-items:center;gap:10px;width:100%;
  height:36px;padding:0 12px;margin:0;
  border:0;border-radius:calc(var(--radius) - 2px);
  background:transparent;color:hsl(var(--sidebar-foreground));
  font-size:13px;font-weight:500;font-family:var(--font-body);
  cursor:pointer;text-align:left;box-shadow:none!important;
  justify-content:flex-start;
}
.sidebar .tab:hover{background:hsl(var(--sidebar-accent));color:hsl(var(--sidebar-accent-foreground))}
.sidebar .tab.on{
  background:hsl(var(--sidebar-accent));color:hsl(var(--sidebar-accent-foreground));
  font-weight:600;box-shadow:none!important;
}
.sidebar .tab .ico{
  width:16px;height:16px;flex:none;opacity:.85;display:inline-flex;align-items:center;justify-content:center;
}
.sidebar .tab .ico svg{width:16px;height:16px;display:block}

.sidebar-footer{
  border-top:1px solid hsl(var(--sidebar-border));
  padding:12px 12px 14px;display:flex;flex-direction:column;gap:10px;
}
.sidebar-health{display:flex;flex-wrap:wrap;gap:6px}
.sidebar-health .item{
  display:inline-flex;align-items:center;gap:5px;
  border:1px solid hsl(var(--sidebar-border));background:hsl(var(--background));
  border-radius:calc(var(--radius) - 2px);padding:2px 8px;font-size:11px;font-weight:500;
}
.sidebar-user{
  display:flex;align-items:center;gap:10px;padding:8px 8px;
  border-radius:calc(var(--radius));border:1px solid hsl(var(--sidebar-border));
  background:hsl(var(--background));
}
.sidebar-user img{width:32px;height:32px;border-radius:999px;object-fit:cover;flex:none;border:1px solid hsl(var(--border))}
.sidebar-user .meta{min-width:0;flex:1}
.sidebar-user .meta .u{font-size:13px;font-weight:600;line-height:1.2}
.sidebar-user .meta .s{font-size:11px;color:hsl(var(--muted-foreground));margin-top:2px;display:flex;align-items:center;gap:0}
.sidebar-user .theme-btn{height:30px;padding:0 10px;font-size:12px;flex:none}

.main{
  flex:1;min-width:0;display:flex;flex-direction:column;
  background:hsl(var(--background));
}
.site-header{
  height:var(--header-height);flex:none;
  display:flex;align-items:center;gap:12px;
  padding:0 16px 0 16px;border-bottom:1px solid hsl(var(--border));
  background:hsl(var(--background));
  position:sticky;top:0;z-index:20;
}
.site-header .page-title{font-size:15px;font-weight:600;letter-spacing:-0.01em;margin:0}
.site-header .sep{width:1px;height:16px;background:hsl(var(--border));margin:0 4px}
.site-header .hd-right{margin-left:auto;display:flex;align-items:center;gap:10px}
.site-header .sub{color:hsl(var(--muted-foreground));font-size:13px;display:inline-flex;align-items:center}
.site-header .theme-btn{height:32px;padding:0 12px;font-size:12px}

.content{flex:1;display:flex;flex-direction:column}
.content-inner{padding:16px 16px 28px;display:flex;flex-direction:column;gap:16px}
@media (min-width:1024px){
  .content-inner{padding:20px 24px 36px;gap:20px}
}

/* Hide old top tabs — navigation lives in sidebar */
.tabs.top-tabs{display:none!important}

/* Section cards — 4-up like dashboard-01 */
.section-cards{
  display:grid;grid-template-columns:1fr;gap:14px;
}
@media (min-width:768px){ .section-cards{grid-template-columns:repeat(2,minmax(0,1fr))} }
@media (min-width:1200px){ .section-cards{grid-template-columns:repeat(4,minmax(0,1fr))} }

.stat-card{
  background:hsl(var(--card));color:hsl(var(--card-foreground));
  border:1px solid hsl(var(--border));border-radius:calc(var(--radius) + 4px);
  box-shadow:0 1px 2px 0 rgb(0 0 0 / 0.05);
  padding:16px 18px 14px;display:flex;flex-direction:column;gap:6px;
  position:relative;overflow:hidden;
  background-image:linear-gradient(to top, hsl(var(--primary) / 0.04), hsl(var(--card)));
}
body[data-theme="dark"] .stat-card{background-image:none}
.stat-card .sc-desc{font-size:12px;font-weight:500;color:hsl(var(--muted-foreground))}
.stat-card .sc-title{
  font-size:22px;font-weight:600;letter-spacing:-0.02em;line-height:1.25;
  color:hsl(var(--foreground));margin:2px 0 0;word-break:break-word;
}
.stat-card.act-card .sc-title{font-size:18px;line-height:1.35}
.stat-card .sc-foot{margin-top:8px;font-size:12px;color:hsl(var(--muted-foreground));line-height:1.4}
.stat-card .sc-badge{
  position:absolute;top:14px;right:14px;
  display:inline-flex;align-items:center;gap:4px;
  border:1px solid hsl(var(--border));border-radius:999px;
  padding:2px 8px;font-size:11px;font-weight:500;background:hsl(var(--background));
  color:hsl(var(--foreground));
}

/* Charts / lists side-by-side */
.grid-2{
  display:grid;grid-template-columns:1fr;gap:14px;
}
@media (min-width:960px){ .grid-2{grid-template-columns:repeat(2,minmax(0,1fr))} }

.panel,.sketch,.sec,.wchat,.admin,.days-wrap{
  margin:0; /* gap handled by parent grid / content-inner */
}
.panel canvas#trend, .panel canvas#week{height:200px!important}

/* Health tab 2-col */
.health-grid{
  display:grid;grid-template-columns:1fr;gap:14px;
}
@media (min-width:900px){ .health-grid{grid-template-columns:repeat(2,minmax(0,1fr))} }
.health-grid .panel.span-2{grid-column:1 / -1}

/* Move #health into sidebar — compact */
#health.health{margin:0}
#health.health .item{font-size:11px;padding:2px 8px}
#health.health .disk{font-size:11px}
#health.health .sep{display:none}

footer{
  border-top:1px solid hsl(var(--border));padding:16px 4px 4px;
  color:hsl(var(--muted-foreground));font-size:12px;margin:8px 0 0;line-height:1.7;
}

/* Mobile: collapse sidebar to top strip */
@media (max-width:800px){
  .app{flex-direction:column}
  .sidebar{
    width:100%;height:auto;position:relative;border-right:0;border-bottom:1px solid hsl(var(--sidebar-border));
  }
  .sidebar-content{padding:8px 10px}
  .nav-main{flex-direction:row;flex-wrap:wrap;gap:4px}
  .sidebar .tab{width:auto;padding:0 14px}
  .sidebar-footer{display:none}
  .section-cards{grid-template-columns:1fr}
}

/* ensure health visible once moved */
#sidebar-health #health{display:flex!important;margin:0;flex-wrap:wrap}

/* ===== 暖色：沿用线上大肥鱼页面的纸色 / 砖橙 / 橄榄绿 ===== */
:root, body[data-theme="light"], body[data-theme="paper"]{
  --background: 48 33.3% 97.1%;        /* #faf9f5 纸色 */
  --foreground: 60 2.6% 7.6%;         /* #141413 */
  --card: 0 0% 100%;                  /* #ffffff */
  --card-foreground: 60 2.6% 7.6%;
  --popover: 0 0% 100%;
  --popover-foreground: 60 2.6% 7.6%;
  --muted: 42.9 18.9% 92.7%;          /* #f0eee9 */
  --muted-foreground: 30 7.8% 40.4%;  /* #6f675f */
  --border: 50.8 16.5% 84.5%;         /* #dedcd1 */
  --input: 50.8 16.5% 84.5%;
  --primary: 17.5 88.3% 40.4%;        /* #c2410c 砖橙 */
  --primary-foreground: 48 33.3% 97.1%;
  --secondary: 42.9 18.9% 92.7%;
  --secondary-foreground: 60 2.6% 7.6%;
  --accent: 42.9 18.9% 92.7%;
  --accent-foreground: 60 2.6% 7.6%;
  --destructive: 15 79.1% 33.7%;      /* #9a3412 */
  --ring: 17.5 88.3% 40.4%;
  --chart-1: 17.5 88.3% 40.4%;        /* 她说的：砖橙 */
  --chart-2: 103.9 19.6% 41% ;        /* 别人找她：橄榄绿 #5f7d54 */
  --chart-4: 36.1 73.3% 38.2%;
  --chart-5: 36.1 73.3% 38.2%;
  --sidebar: 46.7 31% 94.3%;          /* #f5f3ec 略深一点的暖纸色 */
  --sidebar-foreground: 60 2.6% 7.6%;
  --sidebar-border: 50.8 16.5% 84.5%;
  --sidebar-accent: 42.9 18.9% 92.7%;
  --sidebar-accent-foreground: 60 2.6% 7.6%;
  --sidebar-primary: 17.5 88.3% 40.4%;
  --sidebar-ring: 17.5 88.3% 40.4%;
  --warm-sel: #fbeee6;                /* 选中态的浅砖橙底 */
  --warm-sel-ink: #9a3412;
  --olive-ok: #5f7d54;
  --ink2-warm: #5a5955;
}
body[data-theme="dark"]{
  /* 暖夜棕，不用冷灰 */
  --background: 36 9.8% 10%;
  --foreground: 39.2 40.6% 87.5%;
  --card: 42 16.7% 11.8%;
  --card-foreground: 39.2 40.6% 87.5%;
  --popover: 42 16.7% 11.8%;
  --popover-foreground: 39.2 40.6% 87.5%;
  --muted: 40 15.4% 15.3%;
  --muted-foreground: 38.6 14.4% 62%;
  --border: 36.9 13.1% 19.4%;
  --input: 36.9 13.1% 19.4%;
  --primary: 25.1 70.5% 58.8%;
  --primary-foreground: 36 9.8% 10%;
  --secondary: 40 15.4% 15.3%;
  --secondary-foreground: 39.2 40.6% 87.5%;
  --accent: 40 15.4% 15.3%;
  --accent-foreground: 39.2 40.6% 87.5%;
  --destructive: 25.1 70.5% 58.8%;
  --ring: 25.1 70.5% 58.8%;
  --chart-1: 25.1 70.5% 58.8%;
  --chart-2: 102.4 23.9% 58.2%;
  --sidebar: 40 15.4% 8.5%;
  --sidebar-foreground: 39.2 40.6% 87.5%;
  --sidebar-border: 36.9 13.1% 19.4%;
  --sidebar-accent: 40 15.4% 15.3%;
  --sidebar-accent-foreground: 39.2 40.6% 87.5%;
  --warm-sel: #3a2a20;
  --warm-sel-ink: #eda065;
  --olive-ok: #8aae7b;
  --ink2-warm: #aca290;
}
/* 在线 / 正常：橄榄绿，不用冷绿 */
.dot.on, .health .led.ok, .wdot{background:var(--olive-ok)}
.ok-t{color:var(--olive-ok)}
/* 侧栏选中：浅砖橙底 + 深砖橙字 */
.sidebar .tab.on{
  background:var(--warm-sel);color:var(--warm-sel-ink);
}
.sidebar .tab.on .ico{opacity:1;color:hsl(var(--primary))}
.sidebar .tab:hover:not(.on){background:hsl(var(--muted));color:hsl(var(--foreground))}
/* 卡片底部极淡的暖色，不用灰 */
.stat-card{background-image:linear-gradient(to top, hsl(var(--primary) / 0.035), hsl(var(--card)))}
body[data-theme="dark"] .stat-card{background-image:none}
.stat-card .sc-badge{color:var(--warm-sel-ink);border-color:hsl(var(--primary) / 0.25);background:var(--warm-sel)}

/* ===== 一点动态 ===== */
:root{--ease-warm:cubic-bezier(0.22,1,0.36,1)}
/* 切标签：约 0.3 秒淡入，只带 4px 的轻微上移，不大幅滑动 */
[role="tabpanel"].tab-in{animation:tabFadeIn .3s var(--ease-warm) both}
@keyframes tabFadeIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
#page-title.title-in{animation:titleFadeIn .3s var(--ease-warm) both}
@keyframes titleFadeIn{from{opacity:0}to{opacity:1}}
/* 侧栏选中底色平滑过渡 */
.sidebar .tab{transition:background-color .22s ease,color .22s ease}
/* 卡片、按钮、日期标签：很轻的悬停反馈 */
.stat-card,.panel,.sketch,.sec,.wchat,.admin,.days-wrap,.search{
  transition:border-color .18s ease,box-shadow .18s ease}
.stat-card:hover,.panel:hover,.sec:hover,.wchat:hover,.days-wrap:hover,.search:hover{
  border-color:hsl(var(--primary) / 0.28);
  box-shadow:0 1px 2px rgba(60,40,20,.05),0 3px 10px rgba(60,40,20,.05)}
.theme-btn,.day,.plain,.stream-tools button,.wmic{transition:background-color .16s ease,border-color .16s ease,color .16s ease}
.theme-btn:hover,.plain:hover,.day:not(.on):hover,.stream-tools button:hover{border-color:hsl(var(--primary) / 0.35)}
.search button,.wrow button:not(.wmic),.admin button{transition:background-color .16s ease}
.cloud span,.note,.tline .bb{transition:border-color .18s ease}
@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}

/* ===== 字体：霞鹜文楷 LXGW WenKai（SIL OFL），本地子集 woff2；缺字回退 Noto Serif CJK SC ===== */
@font-face{
  font-family:"LXGW WenKai";
  src:url("/fonts/LXGWWenKai-Regular.subset.woff2") format("woff2");
  font-weight:100 450;font-style:normal;font-display:block;
}
@font-face{
  font-family:"LXGW WenKai";
  src:url("/fonts/LXGWWenKai-Medium.subset.woff2") format("woff2");
  font-weight:451 900;font-style:normal;font-display:block;
}
:root, body[data-theme="light"], body[data-theme="paper"], body[data-theme="dark"]{
  --font-body:"LXGW WenKai","Noto Serif CJK SC","Songti SC",serif;
  --font-serif:var(--font-body);
}
html,body,button,input,select,textarea{font-family:var(--font-body)}
body{font-size:14.5px;line-height:1.6}
/* 文楷本身笔画有手写感，去掉黑体用的负字距 */
.id-txt h1,.panel h3,.sec h2,.whead,.sidebar-brand .name,.site-header .page-title,
.sketch-big,.facts dd,.stat-card .sc-title{letter-spacing:0}
.sidebar-brand .name,.site-header .page-title,.panel h3,.sec h2,.whead{font-weight:600}
.stat-card .sc-title{font-size:23px}
.bb,.note{line-height:1.7}

/* ===== 更多动态（仍克制：只淡入、轻微位移，不弹跳、不加光晕） ===== */
/* 首屏入场：侧栏 → 顶栏 → 四张统计卡 → 图表 → 下方词云/便签，依次错开 */
.intro .sidebar{animation:introSide .6s var(--ease-warm) both}
.intro .site-header{animation:introDown .55s var(--ease-warm) .08s both}
.intro .section-cards .stat-card{animation:introUp .6s var(--ease-warm) both}
.intro .section-cards .stat-card:nth-child(1){animation-delay:.16s}
.intro .section-cards .stat-card:nth-child(2){animation-delay:.24s}
.intro .section-cards .stat-card:nth-child(3){animation-delay:.32s}
.intro .section-cards .stat-card:nth-child(4){animation-delay:.40s}
.intro #tab-overview > .grid-2:nth-of-type(2) > .panel{animation:introUp .65s var(--ease-warm) both}
.intro #tab-overview > .grid-2:nth-of-type(2) > .panel:nth-child(1){animation-delay:.48s}
.intro #tab-overview > .grid-2:nth-of-type(2) > .panel:nth-child(2){animation-delay:.56s}
.intro #tab-overview > .grid-2:nth-of-type(3) > *{animation:introUp .65s var(--ease-warm) both}
.intro #tab-overview > .grid-2:nth-of-type(3) > *:nth-child(1){animation-delay:.66s}
.intro #tab-overview > .grid-2:nth-of-type(3) > *:nth-child(2){animation-delay:.74s}
.intro .content-inner > footer{animation:introFade .6s ease .9s both}
@keyframes introSide{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}
@keyframes introDown{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:none}}
@keyframes introUp{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
@keyframes introFade{from{opacity:0}to{opacity:1}}

/* 词云、便签：数据到了以后逐个错开出现（只在首次） */
.stag-in > *{animation:stagIn .5s var(--ease-warm) both;animation-delay:calc(var(--i,0) * 45ms)}
@keyframes stagIn{from{opacity:0;transform:translateY(8px) scale(.94)}to{opacity:1;transform:none}}
#unsaid.stag-in > .note{animation-name:noteIn;animation-delay:calc(var(--i,0) * 90ms)}
@keyframes noteIn{from{opacity:0;transform:translateX(12px)}to{opacity:1;transform:none}}

/* 切标签：约 0.45 秒淡入 + 上移 14px，里面的卡片再依次错开 */
[role="tabpanel"].tab-in{animation:tabFadeIn2 .42s var(--ease-warm) both}
@keyframes tabFadeIn2{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
[role="tabpanel"].tab-in .section-cards .stat-card,
[role="tabpanel"].tab-in > .grid-2 > *,
[role="tabpanel"].tab-in > .search,
[role="tabpanel"].tab-in #normal-view > *,
[role="tabpanel"].tab-in > .wchat,
[role="tabpanel"].tab-in > .admin,
[role="tabpanel"].tab-in > .health-grid > *{animation:introUp .5s var(--ease-warm) both}
[role="tabpanel"].tab-in .section-cards .stat-card:nth-child(1){animation-delay:.04s}
[role="tabpanel"].tab-in .section-cards .stat-card:nth-child(2){animation-delay:.09s}
[role="tabpanel"].tab-in .section-cards .stat-card:nth-child(3){animation-delay:.14s}
[role="tabpanel"].tab-in .section-cards .stat-card:nth-child(4){animation-delay:.19s}
[role="tabpanel"].tab-in > .grid-2:nth-of-type(2) > *:nth-child(1),
[role="tabpanel"].tab-in > .search,
[role="tabpanel"].tab-in > .health-grid > *:nth-child(1){animation-delay:.1s}
[role="tabpanel"].tab-in > .grid-2:nth-of-type(2) > *:nth-child(2),
[role="tabpanel"].tab-in #normal-view > *:nth-child(1),
[role="tabpanel"].tab-in > .health-grid > *:nth-child(2){animation-delay:.16s}
[role="tabpanel"].tab-in > .grid-2:nth-of-type(3) > *:nth-child(1),
[role="tabpanel"].tab-in #normal-view > *:nth-child(2),
[role="tabpanel"].tab-in > .health-grid > *:nth-child(3){animation-delay:.22s}
[role="tabpanel"].tab-in > .grid-2:nth-of-type(3) > *:nth-child(2),
[role="tabpanel"].tab-in > .wchat,
[role="tabpanel"].tab-in > .health-grid > *:nth-child(4){animation-delay:.28s}
[role="tabpanel"].tab-in > .admin,
[role="tabpanel"].tab-in > .health-grid > *:nth-child(5){animation-delay:.34s}
/* 日记里的消息逐条浮现 */
[role="tabpanel"].tab-in .tl .tline{animation:introUp .45s var(--ease-warm) both;animation-delay:calc(var(--i,0) * 35ms + .18s)}
/* 顶栏标题：切换时从下方滑入 */
#page-title.title-in{animation:titleSlide .4s var(--ease-warm) both}
@keyframes titleSlide{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}

/* 侧栏选中项：左侧一条细砖橙标记，平滑展开 */
.sidebar .tab{position:relative;transition:background-color .25s ease,color .25s ease,transform .2s var(--ease-warm)}
.sidebar .tab::before{
  content:"";position:absolute;left:3px;top:50%;width:3px;height:16px;margin-top:-8px;border-radius:2px;
  background:hsl(var(--primary));transform:scaleY(0);transition:transform .28s var(--ease-warm)}
.sidebar .tab.on::before{transform:scaleY(1)}
.sidebar .tab:hover:not(.on){transform:translateX(2px)}
.sidebar .tab .ico{transition:transform .22s var(--ease-warm)}
.sidebar .tab:hover .ico{transform:scale(1.08)}

/* 悬停：卡片轻微抬起 + 暖色阴影 */
.stat-card,.panel,.sketch,.sec,.wchat,.admin,.days-wrap,.search{
  transition:border-color .2s ease,box-shadow .24s ease,transform .24s var(--ease-warm)}
.stat-card:hover,.panel:hover,.sec:hover,.wchat:hover,.days-wrap:hover,.search:hover{
  transform:translateY(-3px);
  border-color:hsl(var(--primary) / 0.32);
  box-shadow:0 2px 4px rgba(90,50,20,.06),0 10px 22px rgba(90,50,20,.09)}
.theme-btn,.day,.plain,.stream-tools button,.wmic,.search button,.wrow button{
  transition:background-color .16s ease,border-color .16s ease,color .16s ease,transform .18s var(--ease-warm),box-shadow .18s ease}
.theme-btn:hover,.day:hover,.plain:hover,.stream-tools button:hover,.wmic:hover,.search button:hover,.wrow button:hover{transform:translateY(-1px)}
.cloud span{transition:transform .18s var(--ease-warm),background-color .18s ease,border-color .18s ease}
.cloud span:not(.empty):hover{transform:translateY(-2px)}
.note{transition:transform .2s var(--ease-warm),border-color .18s ease,box-shadow .2s ease}
.note:hover{transform:translateX(3px)}
.tline .bb{transition:transform .2s var(--ease-warm)}
.sidebar-user,.sidebar-logo{transition:box-shadow .2s ease,transform .2s var(--ease-warm)}

@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation:none !important;transition-duration:.01ms !important}
  .intro .sidebar,.intro .site-header,.intro .section-cards .stat-card,.intro #tab-overview .panel,
  .intro #tab-overview .sec,.intro footer,.stag-in > *{opacity:1 !important;transform:none !important}
}

/* ===== Inspira UI 效果的原生复刻（仅本地示意） ===== */
/* 1) Blur Reveal：入场时从模糊到清晰（原库 blur 20px，这里收小到 6px，避免糊成一团） */
@keyframes inspBlurUp{from{opacity:0;transform:translateY(14px);filter:blur(6px)}60%{filter:blur(1.5px)}to{opacity:1;transform:none;filter:blur(0)}}
@keyframes inspBlurSide{from{opacity:0;transform:translateX(-14px);filter:blur(5px)}to{opacity:1;transform:none;filter:blur(0)}}
@keyframes inspBlurDown{from{opacity:0;transform:translateY(-10px);filter:blur(5px)}to{opacity:1;transform:none;filter:blur(0)}}
.intro .sidebar{animation-name:inspBlurSide}
.intro .site-header{animation-name:inspBlurDown}
.intro .section-cards .stat-card,
.intro #tab-overview > .grid-2 > *,.intro .content-inner > footer{animation-name:inspBlurUp}
[role="tabpanel"].tab-in .section-cards .stat-card,
[role="tabpanel"].tab-in > .grid-2 > *,
[role="tabpanel"].tab-in > .search,
[role="tabpanel"].tab-in #normal-view > *,
[role="tabpanel"].tab-in > .wchat,
[role="tabpanel"].tab-in > .admin,
[role="tabpanel"].tab-in > .health-grid > *{animation-name:inspBlurUp}

/* 2) Card Spotlight：鼠标跟随的一团很淡的暖色光，悬停时边框也跟着亮一点 */
.insp-spot{position:relative;isolation:isolate}
.insp-spot::after{
  content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:2;
  opacity:0;transition:opacity .35s ease;
  background:
    radial-gradient(240px circle at var(--mx,-999px) var(--my,-999px), hsl(var(--primary) / .07), transparent 70%),
    radial-gradient(180px circle at var(--mx,-999px) var(--my,-999px), hsl(var(--primary) / .38), transparent 72%) border-box;
  border:1px solid transparent;
  -webkit-mask:linear-gradient(#000 0 0) padding-box, linear-gradient(#000 0 0);
  -webkit-mask-composite:xor;
          mask:linear-gradient(#000 0 0) padding-box, linear-gradient(#000 0 0);
          mask-composite:exclude;
}
.insp-spot::before{
  content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:0;
  opacity:0;transition:opacity .35s ease;
  background:radial-gradient(260px circle at var(--mx,-999px) var(--my,-999px), hsl(var(--primary) / .065), transparent 70%);
}
.insp-spot:hover::after,.insp-spot:hover::before{opacity:1}
.insp-spot > *:not(.sc-badge){position:relative;z-index:1}
body[data-theme="dark"] .insp-spot::before{background:radial-gradient(260px circle at var(--mx,-999px) var(--my,-999px), hsl(var(--primary) / .10), transparent 70%)}

/* 3) Text Generate Effect：按字从模糊里浮出来（中文逐字，而不是按空格分词） */
.tg > span{display:inline-block;opacity:0;filter:blur(5px);animation:tgIn .7s ease-in-out both;animation-delay:calc(var(--i,0) * 60ms)}
@keyframes tgIn{to{opacity:1;filter:blur(0)}}

/* 4) 日记 Tracing Beam 的暖色版：左侧细线随滚动从砖橙描到橄榄，原版的蓝紫渐变不用 */
#tl.insp-beam{position:relative;padding-left:22px}
#tl.insp-beam .beam-track,#tl.insp-beam .beam-fill{position:absolute;left:6px;top:6px;width:2px;border-radius:2px;pointer-events:none}
#tl.insp-beam .beam-track{bottom:6px;background:hsl(var(--border))}
#tl.insp-beam .beam-fill{background:linear-gradient(to bottom,#c2410c,#d97706 60%,#5f7d54);height:0;transition:height .18s ease-out}
#tl.insp-beam .beam-fill::after{content:"";position:absolute;left:-3px;bottom:-4px;width:8px;height:8px;border-radius:50%;background:#c2410c;box-shadow:0 0 0 3px hsl(var(--card))}
#tl.insp-beam .tline{position:relative}
#tl.insp-beam .tline::before{content:"";position:absolute;left:-19px;top:12px;width:6px;height:6px;border-radius:50%;background:hsl(var(--card));border:1.5px solid hsl(var(--border));transition:border-color .3s ease,background-color .3s ease}
#tl.insp-beam .tline.beam-on::before{border-color:#c2410c;background:#c2410c}
#tl.insp-beam .tline.out.beam-on::before{border-color:#5f7d54;background:#5f7d54}

@media (prefers-reduced-motion:reduce){
  .tg > span{opacity:1!important;filter:none!important}
  .insp-spot::after,.insp-spot::before{display:none}
  #tl.insp-beam .beam-fill{transition:none}
}
</style>

</head>
<body data-theme="light" class="theme-zinc">
<div class="app">

  <aside class="sidebar" aria-label="主导航">
    <div class="sidebar-header">
      <img class="sidebar-logo" src="/photos/dafeiyu-chibi.webp" alt="大肥鱼">
      <div class="sidebar-brand">
        <div class="name">大肥鱼</div>
        <div class="sub">QQ 人格机器人 · 有记忆</div>
      </div>
    </div>

    <div class="sidebar-content">
      <div>
        <div class="nav-group-label">展示</div>
        <nav class="nav-main tabs" role="tablist" aria-label="展示内容">
          <button class="tab on" role="tab" id="tabbtn-overview" aria-controls="tab-overview" aria-selected="true" data-tab="overview" onclick="showTab('overview')"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h7v7H4z"/><path d="M13 4h7v4h-7z"/><path d="M13 10h7v10h-7z"/><path d="M4 13h7v7H4z"/></svg></span>今天</button>
          <button class="tab" role="tab" id="tabbtn-chat" aria-controls="tab-chat" aria-selected="false" tabindex="-1" data-tab="chat" onclick="showTab('chat')"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></span>日记</button>
          <button class="tab" role="tab" id="tabbtn-health" aria-controls="tab-health" aria-selected="false" tabindex="-1" data-tab="health" onclick="showTab('health')"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg></span>体检</button>
          <button class="tab" role="tab" id="tabbtn-inner" aria-controls="tab-inner" aria-selected="false" tabindex="-1" data-tab="inner" onclick="showTab('inner')"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-4.4-7-10a4 4 0 0 1 7-2 4 4 0 0 1 7 2c0 5.6-7 10-7 10z"/></svg></span>内心</button>
        </nav>
      </div>
      <div>
        <div class="nav-group-label">主机</div>
        <div class="sidebar-health" id="sidebar-health"><!-- #health moved here --></div>
      </div>
    </div>

    <div class="sidebar-footer">
      <div class="sidebar-user">
        <img src="/photos/dafeiyu-chibi.webp" alt="">
        <div class="meta">
          <div class="u">大肥鱼</div>
          <div class="s"><span class="dot" id="dot-side"></span><span id="stat-side">读取中…</span></div>
        </div>
        <button class="theme-btn" onclick="toggleTheme()" title="切换主题">主题</button>
      </div>
    </div>
  </aside>

  <div class="main">
    <header class="site-header">
      <h1 class="page-title" id="page-title">今天</h1>
      <div class="sep" aria-hidden="true"></div>
      <div class="sub"><span class="dot" id="dot"></span><span id="stat" aria-live="polite">读取中…</span></div>
      <div class="hd-right">
        <button class="theme-btn" id="theme-btn" onclick="toggleTheme()">Light</button>
      </div>
    </header>

    <div class="content">
      <div class="content-inner">

        <!-- hidden placeholder health source; moved to sidebar by patch -->
        <div class="health" id="health" style="display:none"></div>

        <div id="tab-overview" role="tabpanel" aria-labelledby="tabbtn-overview">
          <div class="section-cards">
            <div class="stat-card act-card">
              <div class="sc-desc">今日活动 · <span id="stamp-day">—</span></div>
              <div class="sc-title" id="act">–</div>
              <div class="sc-foot">她现在在干什么</div>
              <span class="sc-badge">实时</span>
            </div>
            <div class="stat-card">
              <div class="sc-desc">心情</div>
              <div class="sc-title" id="mood">–</div>
              <div class="sc-foot">0~5 分 · 越高越亮</div>
            </div>
            <div class="stat-card">
              <div class="sc-desc">对你</div>
              <div class="sc-title" id="trust">–</div>
              <div class="sc-foot">信任 / 亲近程度</div>
            </div>
            <div class="stat-card">
              <div class="sc-desc">记着</div>
              <div class="sc-title" id="mem">–</div>
              <div class="sc-foot">她还记得的事</div>
            </div>
          </div>

          <div class="grid-2" style="margin-top:4px">
            <div class="panel">
              <h3>今天的动静</h3>
              <p class="card-desc">按小时统计她说的和别人找她的条数</p>
              <div class="legend">
                <span><i style="background:hsl(var(--chart-1))"></i>她说的</span>
                <span><i style="background:hsl(var(--chart-2))"></i>别人找她</span>
              </div>
              <canvas id="trend"></canvas>
              <div class="trend-tip" id="trend-tip">按小时统计 · 每 10 秒刷新</div>
            </div>
            <div class="panel">
              <h3>近 14 天</h3>
              <p class="card-desc">每天两根柱子，对照近期活跃度</p>
              <div class="legend">
                <span><i style="background:hsl(var(--chart-1))"></i>她说的</span>
                <span><i style="background:hsl(var(--chart-2))"></i>别人找她</span>
              </div>
              <canvas id="week"></canvas>
              <div class="trend-tip" id="week-tip">每天两根柱子</div>
            </div>
          </div>

          <div class="grid-2">
            <div class="panel">
              <h3>她常说的</h3>
              <p class="card-desc">按 2~5 字片段粗略统计，不是严格分词</p>
              <div class="cloud" id="cloud" style="margin-top:14px"><span class="empty">统计中…</span></div>
            </div>
            <div class="sec" id="unsection" style="display:none">
              <h2>没说出口的<span class="n">她记着的账</span></h2>
              <div id="unsaid" style="margin-top:14px"></div>
            </div>
            <div class="panel" id="unsaid-placeholder" style="display:none"></div>
          </div>
        </div>


          <div class="panel" id="memory-panel" style="margin-top:14px">
            <h3>她记住了什么</h3>
            <p class="card-desc" id="memory-desc">记忆内容只给持口令的人看。在下面的口令框里填口令，再点「查看」。</p>
            <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" id="memory-load" onclick="loadMemory()">查看（要口令）</button>
            </div>
            <div id="memory-list" role="status" aria-live="polite" style="margin-top:10px"></div>
          </div>

          <div class="panel" id="style-panel" style="margin-top:14px">
            <h3>她说话的样子</h3>
            <p class="card-desc">风格画像只给持口令的人看。只统计，不改她怎么说话。</p>
            <div style="margin-top:10px"><button type="button" onclick="loadStyle()">查看风格画像（要口令）</button></div>
            <div id="style-list" role="status" aria-live="polite" style="margin-top:10px"></div>
          </div>

        <div id="tab-chat" role="tabpanel" aria-labelledby="tabbtn-chat" style="display:none">
          <div class="search">
            <input id="q" type="search" aria-label="搜索聊天内容" placeholder="搜聊天内容，比如「晚安」「烤肉」" onkeydown="if(event.key==='Enter')doSearch()">
            <button onclick="doSearch()">搜</button>
            <button class="plain" id="q-back" onclick="clearSearch()" style="display:none">退出搜索</button>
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

          <div class="wchat">
            <div class="whead"><span class="wdot"></span>在网页里跟她说两句<span class="wleft" id="wleft"></span></div>
            <div class="tl wtl" id="wtl" aria-live="polite"></div>
            <div class="wrow" id="wrow-send">
              <button id="wmic" class="wmic" onclick="toggleRec()" title="按一下开始说，再按一下发出去"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9.2" y="3" width="5.6" height="10.4" rx="2.8"></rect><path d="M6.6 11.4a5.4 5.4 0 0 0 10.8 0"></path><path d="M12 16.8V20"></path><path d="M9.2 20h5.6"></path></svg></button>
              <input id="wmsg" placeholder="跟她说点什么…（只在这个页面里回你）" maxlength="500" onkeydown="if(event.key==='Enter')sendWeb()">
              <button onclick="sendWeb()" id="wbtn">发</button>
            </div>
            <input id="wfile" type="file" accept="audio/*" capture style="display:none" onchange="sendVoiceFile(this)">
            <div class="wtip" id="wtip" role="status" aria-live="polite">网页里聊的会保存下来给机主看，不进 QQ、不进她的记忆。按左边的麦克风可以直接说话。</div>
          </div>

          <div class="admin">
            <input id="tok" type="password" placeholder="口令（要她在 QQ 里说话才需要）">
            <button onclick="say()">让她在 QQ 里说点什么</button>
            <button class="plain" onclick="ownerWebView()" id="owner-web-btn">查看网页对话（机主）</button>
            <div class="out" id="sayout"></div>
            <div class="owner-web" id="owner-web" style="display:none">
              <div class="whead">网页里别人跟她聊过的<span class="wleft" id="owner-web-n"></span></div>
              <div class="tl" id="owner-wtl"></div>
            </div>
          </div>
        </div>

        <div id="tab-inner" role="tabpanel" aria-labelledby="tabbtn-inner" style="display:none">
          <div class="grid-2">
            <div class="panel">
              <h3>情绪怎么变</h3>
              <p class="card-desc">叠加层 · 精神值 · 最近变化（变化原因只给持口令的人）</p>
              <div id="inner-emotion"><div class="empty">加载中…</div></div>
            </div>
            <div class="panel">
              <h3>没说出口的话</h3>
              <p class="card-desc">她憋着没说的话（需口令）</p>
              <div id="inner-heart"><div class="empty">加载中…</div></div>
            </div>
          </div>
          <div class="grid-2" style="margin-top:4px">
            <div class="panel">
              <h3>记忆</h3>
              <p class="card-desc">热/温/冷摘要只给持口令的人；没口令只看数量</p>
              <div id="inner-memory"><div class="empty">加载中…</div></div>
            </div>
            <div class="panel">
              <h3>人格判定</h3>
              <p class="card-desc">只展示已落盘结果；没有就不编分数（需口令）</p>
              <div id="inner-persona"><div class="empty">加载中…</div></div>
            </div>
          </div>
          <div class="panel" style="margin-top:4px">
            <h3>最近对话</h3>
            <p class="card-desc">今天的 QQ 对话（与日记页同源；没口令只显示和机主的私聊）</p>
            <div id="inner-chat"><div class="empty">加载中…</div></div>
          </div>
        </div>

        <div id="tab-health" role="tabpanel" aria-labelledby="tabbtn-health" style="display:none">
          <div class="health-grid">
            <div class="panel"><h3>服务</h3><p class="card-desc">桥接与依赖是否在线</p><div id="h-services" style="margin-top:12px"></div></div>
            <div class="panel"><h3>磁盘</h3><p class="card-desc">主机磁盘用量</p><div id="h-disk" style="margin-top:12px"></div></div>
            <div class="panel"><h3>进程与主机</h3><p class="card-desc">运行时与负载</p><div id="h-proc" style="margin-top:12px"></div></div>
            <div class="panel"><h3>今日统计</h3><p class="card-desc">今天聊了多少</p><div id="h-today" style="margin-top:12px"></div></div>
            <div class="panel span-2"><h3>最近巡检</h3><p class="card-desc">来自 drift_check.sh 的每日自检结果</p><div id="h-check" style="margin-top:12px"></div></div>
          </div>
        </div>

        <footer>
          每 10 秒刷新一次 · 只读展示 · 数据来自本机聊天日志<br>
          机器人本体在 <code>__PUBLIC_HOST__</code> 上，通过 QQ 私聊跟她说话
          <div class="credit ds">
            <img src="/logo/deepseek.svg" alt="DeepSeek" width="22" height="22">
            <span class="ds-name">deepseek</span>
            <span>她的大脑 · <b id="ds-model">—</b></span>
          </div>
          <div class="credit">页面形象图来自 aigengtu.com 的社区二创（作者：梗鲸 / 上善无形 / ZipZipPipe），署名与授权见项目内 tools/photos/CREDITS.md</div>
        </footer>

      </div>
    </div>
  </div>
</div>


<script>


function esc(s){return String(s).replace(/[<>&]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]))}
function num(n){ return Number(n)||0 }

// 折叠视图状态：对话默认只显示最近 20 条
const COLLAPSE_LIMIT = 20
const expanded = { tl:false }
const cache = { her:[], others:[], web:[], tl:[], hourly:null, week:null, day:'', days:[], today:'' }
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

// 网页消息：按换行拆成多个气泡，空行不生成空气泡（和 QQ 那边 splitBubbles 一样按 \\n+ 拆）
function splitWebLines(text){
  return String(text == null ? '' : text).split(/\\n+/).map(function(s){ return s.trim() }).filter(function(s){ return s !== '' })
}
function webTextBubbles(text){
  const segs = splitWebLines(text)
  if(segs.length <= 1) return '<div class="bb">' + esc(segs.length ? segs[0] : String(text == null ? '' : text)) + '</div>'
  let s = '<div class="pstack">'
  for(let i=0;i<segs.length;i++) s += '<div class="bb">' + esc(segs[i]) + '</div>'
  return s + '</div>'
}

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
  } else if(m.src === 'web' && !(m.parts && m.parts.length)){
    body = webTextBubbles(m.text)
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
      }else if(m.src === 'web'){
        const segs = splitWebLines(p.text)
        for(let k=0;k<segs.length;k++) body += '<div class="bb">' + esc(segs[k]) + '</div>'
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

let tlPaintedSig = null   // 上一次画出来的内容，没变就不重画
let tlPaintedOnce = false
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
    const emptyHtml = '<div class="empty">' + (isToday ? '今天' : '这天') + '还没有对话' + hint + '</div>'
    const esig = 'E|' + emptyHtml + (typingOn ? '|T' : '')
    if(tlPaintedSig === esig && box.childNodes.length) return
    tlPaintedSig = esig
    box.innerHTML = emptyHtml
    if(tlPaintedOnce) box.classList.add('tl-redrawn')
    tlPaintedOnce = true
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
  // 内容没变（轮询、推送）就不碰 DOM，也不动滚动位置，免得看着像刷新
  const sig = 'L|' + html + (typingOn ? '|T' : '')
  if(tlPaintedSig === sig && box.childNodes.length) return
  const redraw = tlPaintedOnce
  tlPaintedSig = sig
  tlPaintedOnce = true
  // 每 10 秒刷一次：重绘前记住滚动位置，别把人从中间拽回顶部
  const keepY = window.scrollY
  if(redraw) box.classList.add('tl-redrawn')
  box.innerHTML = html
  // 2026-12-19：「正在敲字」属于网页对话，画在网页列表里，不进 QQ 日记时间线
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

// 2026-12-19：网页里跟她聊的那块只画网页对话（cache.web），不画 QQ 记录。
// QQ 记录仍由 paintTimeline 画在日记的 #tl 里。
let wtlPaintedSig = null
function paintWebTimeline(){
  const box = document.getElementById('wtl')
  if(!box) return
  const list = cache.web || []
  let html = ''
  let prev = ''
  for(let i=0;i<list.length;i++){
    const m = list[i]
    html += tlDivider(prev, m.time) + tlLine(m, false)
    prev = m.time
  }
  const sig = html + (typingOn ? '|T' : '')
  if(wtlPaintedSig === sig && (box.childNodes.length || !html)) return
  wtlPaintedSig = sig
  box.innerHTML = html
  if(typingOn) appendTyping(box)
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
      + ' title="'+d.date+' 共 '+d.n+' 条'+(d.gz?'（已归档）':'')+'">' + label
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
function drawTrend(hourly, prog){
  if(prog === undefined) prog = 1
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
  const cAcc = (cs.getPropertyValue('--red')||'').trim() || '#18181b'
  const cGrn = (cs.getPropertyValue('--olive')||'').trim() || '#71717a'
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

  // 加载动画：从左往右逐步画出折线
  g.save()
  g.beginPath(); g.rect(0, 0, padL + iw*prog + (prog < 1 ? 0 : padR), hgt); g.clip()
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
  g.restore()

  // Y 轴两侧刻度
  g.fillStyle = cDim; g.textAlign = 'right'
  g.fillText(String(max), padL-4, padT+4)
  g.fillText('0', padL-4, padT+ih)
}

// 近 7 天：每天两根柱子（她说的 / 别人找她）
function drawWeek(week, prog){
  if(prog === undefined) prog = 1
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
  const cAcc = (cs.getPropertyValue('--red')||'').trim() || '#18181b'
  const cGrn = (cs.getPropertyValue('--olive')||'').trim() || '#71717a'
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
    // 加载动画：柱子从底部长上来，从左到右轻微错开
    const n = week.length
    const span = 0.7
    let lp = (prog - (1-span) * (i/Math.max(1,n-1))) / span
    lp = Math.max(0, Math.min(1, lp))
    lp = 1 - Math.pow(1-lp, 3)
    const ho = ih*(num(week[i].out)/max) * lp
    const hi = ih*(num(week[i].in)/max) * lp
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

// 图表加载动画：只在第一次拿到数据和切回「今天」时播，10 秒轮询刷新时不重播
let chartAnimId = 0
let chartsAnimated = false
let chartAnimating = false
let chartProg = 1
function reduceMotion(){
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
}
let chartFirstRun = true
function animateCharts(){
  if(!cache.hourly) return
  const id = ++chartAnimId
  if(chartFirstRun && !reduceMotion()){
    // 首屏：等图表卡片入场（约 0.5s 起、1.2s 结束）后再开始画，录像里能看到画线过程
    chartFirstRun = false
    chartAnimating = true; chartProg = 0
    drawTrend(cache.hourly, 0); drawWeek(cache.week, 0)
    setTimeout(function(){ if(id === chartAnimId){ chartAnimId--; animateCharts() } }, 560)
    return
  }
  chartFirstRun = false
  if(reduceMotion()){ chartAnimating = false; chartProg = 1; drawTrend(cache.hourly, 1); drawWeek(cache.week, 1); return }
  const dur = 1000
  const t0 = performance.now()
  const ease = t => 1 - Math.pow(1 - t, 3)
  chartAnimating = true
  const step = now => {
    if(id !== chartAnimId) return
    const t = Math.min(1, (now - t0) / dur)
    chartProg = t >= 1 ? 1 : ease(t)
    drawTrend(cache.hourly, chartProg)
    drawWeek(cache.week, chartProg)
    if(t < 1) requestAnimationFrame(step)
    else { chartAnimating = false; chartProg = 1 }
  }
  chartProg = 0
  drawTrend(cache.hourly, 0)
  drawWeek(cache.week, 0)
  requestAnimationFrame(step)
}
function stopChartAnim(){ chartAnimId++; chartAnimating = false; chartProg = 1 }
// 数据刷新 / 改窗口大小时重画：动画进行中就接着当前进度画，不从头播
function redrawCharts(){
  if(!cache.hourly) return
  const p = chartAnimating ? chartProg : 1
  drawTrend(cache.hourly, p); drawWeek(cache.week, p)
}

function showTab(name){
  const changed = curTab !== name
  curTab = name
  const tabs = document.querySelectorAll('.tab')
  for(let i=0;i<tabs.length;i++){
    const on = tabs[i].getAttribute('data-tab') === name
    tabs[i].className = 'tab' + (on?' on':'')
    tabs[i].setAttribute('aria-selected', on ? 'true' : 'false')
    tabs[i].tabIndex = on ? 0 : -1
  }
  const map = { overview:'tab-overview', chat:'tab-chat', health:'tab-health', inner:'tab-inner' }
  for(const k in map){
    const el = document.getElementById(map[k])
    if(!el) continue
    if(k===name){
      el.style.display = ''
      if(changed && !reduceMotion()){
        el.classList.remove('tab-in')
        void el.offsetWidth
        el.classList.add('tab-in')
        // 切进日记时恢复逐条浮现；之后的重画再由 tl-redrawn 压住
        if(k==='chat'){ const tlb = document.getElementById('tl'); if(tlb) tlb.classList.remove('tl-redrawn') }
      }
    } else {
      el.style.display = 'none'
      el.classList.remove('tab-in')
    }
  }
  const pt = document.getElementById('page-title')
  if(pt && changed && !reduceMotion()){
    pt.classList.remove('title-in'); void pt.offsetWidth; pt.classList.add('title-in')
  }
  if(name==='overview' && cache.hourly){
    if(changed || !chartsAnimated){ chartsAnimated = true; animateCharts() }
    else { stopChartAnim(); drawTrend(cache.hourly); drawWeek(cache.week) }
  } else if(name!=='overview'){
    stopChartAnim()
  }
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
const THEMES = ['light', 'dark']
const THEME_NAME = { light: 'Light', dark: 'Dark', paper: 'Light' }
const THEME_KEY = 'qqbot.theme2'

function applyTheme(t){
  if(THEMES.indexOf(t) < 0) t = 'light'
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
  if(cache.hourly && curTab==='overview'){ redrawCharts() }
}

function toggleTheme(){
  const cur = document.body.getAttribute('data-theme') || 'light'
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
    for(const id of ['inner-emotion','inner-heart','inner-memory','inner-persona','inner-chat']){
      const el = document.getElementById(id)
      if(el) el.innerHTML = '<div class="empty">出错了：读取失败，稍后会自动重试</div>'
    }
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

  
function renderInner(d){
  const emoBox = document.getElementById('inner-emotion')
  const heartBox = document.getElementById('inner-heart')
  const memBox = document.getElementById('inner-memory')
  const personaBox = document.getElementById('inner-persona')
  const chatBox = document.getElementById('inner-chat')
  if(!emoBox || !heartBox || !memBox || !personaBox || !chatBox) return
  if(!d || !d.state){
    emoBox.innerHTML = '<div class="empty">出错了：还没读到状态</div>'
    heartBox.innerHTML = '<div class="empty">出错了：还没读到状态</div>'
    memBox.innerHTML = '<div class="empty">出错了：还没读到状态</div>'
    personaBox.innerHTML = '<div class="empty">出错了：还没读到状态</div>'
    chatBox.innerHTML = '<div class="empty">出错了：还没读到状态</div>'
    return
  }
  const mood = d.state.mood || {}
  const layers = Array.isArray(mood.layers) ? mood.layers : []
  const hist = Array.isArray(mood.history) ? mood.history : []
  if(!layers.length && !(mood.type) && !hist.length){
    emoBox.innerHTML = '<div class="empty">还没有可展示的情绪变化</div>'
  } else {
    const layerHtml = layers.length
      ? ('<div class="row"><span class="rk">叠加</span><span>'+ layers.map(function(l){ return esc(l.type)+' '+Number(l.intensity||0).toFixed(1) }).join(' · ') +'</span></div>')
      : '<div class="row"><span class="rk">当前</span><span>'+esc(mood.type||'正常')+' '+Number(mood.intensity||0).toFixed(1)+'/5</span></div>'
    const spiritHtml = (mood.spiritLabel!=null)
      ? ('<div class="row"><span class="rk">精神</span><span>'+esc(mood.spiritLabel)+'（'+esc(String(mood.spirit))+'）</span></div>')
      : '<div class="row"><span class="rk">精神</span><span class="empty">暂无</span></div>'
    const histHtml = hist.length
      ? hist.slice(-6).map(function(h){ return '<div class="row"><span class="rk">'+esc(String(h.at||'').slice(11,19))+'</span><span>'+esc(h.type||'')+(h.cause?(' · '+esc(h.cause)):'')+'</span></div>' }).join('')
      : '<div class="empty">还没有情绪切换记录</div>'
    emoBox.innerHTML = layerHtml + spiritHtml + '<div style="margin-top:8px">'+histHtml+'</div>'
  }

  const un = d.state.unsaid || []
  if(!un.length){
    heartBox.innerHTML = '<div class="empty">没有可展示的心事（或需口令）</div>'
  } else {
    heartBox.innerHTML = un.map(function(t){ return '<div class="note">'+esc(t)+'</div>' }).join('')
  }

  const md = d.state.memoryDetail || {}
  const mc = d.state.memoryCounts || {}
  const parts = []
  parts.push('<div class="row"><span class="rk">计数</span><span>热 '+esc(String(mc.hot||0))+' · 温 '+esc(String(mc.warm||0))+' · 冷 '+esc(String(mc.cold||0))+'</span></div>')
  const samples = [].concat(md.hot||[], md.warm||[], md.cold||[])
  if(!samples.length){
    parts.push('<div class="empty">公开视图已脱敏；持口令可看摘要</div>')
  } else {
    samples.slice(-8).forEach(function(s){
      parts.push('<div class="row"><span class="rk">'+esc(s.day||'冷')+'</span><span>'+esc(s.text||'')+'</span></div>')
    })
  }
  memBox.innerHTML = parts.join('')

  const pj = d.state.personaJudge
  if(!pj){
    personaBox.innerHTML = '<div class="empty">还没有可展示的判定结果</div>'
  } else {
    const score = (pj.score!=null || pj.kappa!=null || pj.pcs!=null) ? (pj.score??pj.kappa??pj.pcs) : null
    if(score==null && !pj.summary && !pj.detail){
      personaBox.innerHTML = '<div class="empty">还没有可展示的判定结果</div>'
    } else {
      personaBox.innerHTML = '<div class="row"><span class="rk">摘要</span><span>'+esc(String(pj.summary||pj.detail||'已有判定记录'))+'</span></div>'
        + (score!=null ? '<div class="row"><span class="rk">分数</span><span>'+esc(String(score))+'</span></div>' : '')
    }
  }

  const today = d.today || {}
  const her = today.her || []
  const others = today.others || []
  const merged = her.concat(others).slice().sort(function(a,b){ return String(a.time).localeCompare(String(b.time)) }).slice(-12)
  if(!merged.length){
    chatBox.innerHTML = '<div class="empty">今天还没有对话</div>'
  } else {
    chatBox.innerHTML = merged.map(function(m){
      const who = m.dir==='out' ? '她' : '对方'
      return '<div class="row"><span class="rk">'+esc(m.time||'')+' '+who+'</span><span>'+esc(String(m.text||'').slice(0,120))+'</span></div>'
    }).join('')
  }
}

document.getElementById('mood').innerHTML =
    esc(d.state.mood.type)+' <small>'+num(d.state.mood.intensity).toFixed(1)+'/5</small>'+moodDots(d.state.mood.intensity)
    +(d.state.mood.cause?'<br><small>'+esc(d.state.mood.cause)+'</small>':'')
  document.getElementById('act').innerHTML =
    (d.state.activityText?esc(d.state.activityText):esc(d.state.activity||'–'))
  document.getElementById('trust').innerHTML = num(d.state.trust)+' <small>信任</small>'
  try { renderInner(d) } catch(e) { console.warn('renderInner', e) }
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
  if(curTab==='overview'){
    if(!chartsAnimated){ chartsAnimated = true; animateCharts() }
    else redrawCharts()
  }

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


/** 第 1 步：她记住了什么。口令只从口令框读，放在请求头里，不写进地址。 */
function ownerHeaders(){
  const el = document.getElementById('tok')
  const t = el ? String(el.value || '') : ''
  return t ? { authorization: 'Bearer ' + t } : {}
}
function memoryCountsText(c){
  c = c || {}
  return '热 '+num(c.hot)+' · 温 '+num(c.warm)+' · 冷 '+num(c.cold)+' · 关于人 '+num(c.people)+' · 钉住 '+num(c.pinned)
}
async function loadMemory(){
  const box = document.getElementById('memory-list')
  if(!box) return
  try{
    const r = await fetch('/api/memory', { headers: ownerHeaders(), cache: 'no-store' })
    const j = await r.json()
    if(!j.admin){
      box.innerHTML = '<span class="empty">没有口令或口令不对，只显示计数：'+esc(memoryCountsText(j.counts))+'</span>'
      return
    }
    const list = j.entries || []
    if(!list.length){
      box.innerHTML = '<span class="empty">她现在没有记下的条目（'+esc(memoryCountsText(j.counts))+'）</span>'
      return
    }
    box.innerHTML = '<div class="card-desc">'+esc(memoryCountsText(j.counts))+' · 列出 '+list.length+' / '+num(j.total)+' 条</div>'
      + list.map(function(e, i){
        return '<div class="note" style="display:flex;gap:8px;align-items:flex-start;justify-content:space-between">'
          + '<span><small>'+esc(e.source)+(e.time ? ' · '+esc(e.time) : '')+'</small><br>'+esc(e.text)+'</span>'
          + '<button type="button" data-i="'+i+'" onclick="forgetMemoryEntry(this)">忘掉这段</button>'
          + '</div>'
      }).join('')
    box._entries = list
  }catch(err){
    box.textContent = '读取失败'
  }
}
async function forgetMemoryEntry(btn){
  const box = document.getElementById('memory-list')
  const e = box && box._entries ? box._entries[Number(btn.getAttribute('data-i'))] : null
  if(!e) return
  const kw = prompt('要忘掉哪一段？填这段里的关键词（含这个词的记忆都会删掉）', String(e.text).replace(/…$/, '').slice(0, 12))
  if(kw === null) return
  const keyword = String(kw).trim()
  if(!keyword) return
  if(!confirm('确定忘掉含「'+keyword+'」的记忆？')) return
  try{
    const r = await fetch('/api/memory/forget', {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, ownerHeaders()),
      body: JSON.stringify({ keyword })
    })
    const j = await r.json().catch(function(){ return {} })
    if(!r.ok){ alert(j.error || ('没删成 ' + r.status)); return }
    alert('删掉 ' + num(j.removed) + ' 条')
    loadMemory()
  }catch(err){
    alert('没删成')
  }
}

/** 第 2 步：风格画像，只给持口令的人看。 */
async function loadStyle(){
  const box = document.getElementById('style-list')
  if(!box) return
  try{
    const r = await fetch('/api/style', { headers: ownerHeaders(), cache: 'no-store' })
    const j = await r.json()
    if(!j.admin){ box.innerHTML = '<span class="empty">没有口令或口令不对，看不到风格画像</span>'; return }
    if(!j.generated || !j.profile){ box.innerHTML = '<span class="empty">还没有生成风格画像</span>'; return }
    const p = j.profile
    if(p.empty){ box.innerHTML = '<span class="empty">' + esc(p.reason || '没有样本') + '</span>'; return }
    const top = function(arr){ return (arr || []).slice(0, 8).map(function(x){ return esc(x.text) + ' ' + num(x.count) }).join('、') || '无' }
    const pu = Object.keys(p.punctuation || {}).map(function(k){ return esc(k) + ' ' + num(p.punctuation[k].count) }).join('、')
    box.innerHTML = '<div class="note">样本 ' + num(p.sampleCount) + ' 条回复 · ' + num(p.sentences) + ' 句<br>'
      + '句首：' + top(p.sentenceStart) + '<br>句首两字：' + top(p.sentenceStart2) + '<br>'
      + '句末：' + top(p.sentenceEnd) + '<br>句末两字：' + top(p.sentenceEnd2) + '<br>'
      + '平均句长：' + esc(p.avgSentenceLength) + ' 字 · 问句比例：' + (Math.round(num(p.questionRatio) * 1000) / 10) + '%<br>'
      + '标点：' + pu + '</div>'
  }catch(err){ box.textContent = '读取失败' }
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

/* ---------- 机主查看已保存的网页对话 ---------- */
// 口令只从 #tok 读，放在 Authorization 头里，不进网址，也不存到本地。
// 已保存的网页对话画在单独的 #owner-wtl，不进日记 #tl，也不进访客自己的 #wtl。
let ownerWebTok = ''
let ownerWebTimer = null
async function ownerWebView(){
  const t0 = document.getElementById('tok')
  const tok = ((t0 && t0.value) || '').trim()
  const box = document.getElementById('owner-web')
  const out = document.getElementById('sayout')
  if(!tok){ if(out) out.textContent = '先填口令，再点「查看网页对话」'; return }
  const ok = await loadOwnerWeb(tok)
  if(ok){
    ownerWebTok = tok
    if(out) out.textContent = ''
    if(!ownerWebTimer) ownerWebTimer = setInterval(function(){ if(ownerWebTok) loadOwnerWeb(ownerWebTok) }, 15000)
  } else {
    ownerWebTok = ''
    if(box) box.style.display = 'none'
    if(out) out.textContent = '口令不对，看不到网页对话'
  }
}
async function loadOwnerWeb(tok){
  try{
    const r = await fetch('/api/owner/webchat', { headers: { authorization: 'Bearer ' + tok }, cache: 'no-store' })
    if(!r.ok) return false
    const j = await r.json()
    paintOwnerWeb(j.days || [])
    return true
  }catch(e){ return ownerWebTok ? true : false }
}
function paintOwnerWeb(days){
  const box = document.getElementById('owner-web')
  const list = document.getElementById('owner-wtl')
  const nEl = document.getElementById('owner-web-n')
  if(!box || !list) return
  box.style.display = ''
  let n = 0
  let html = ''
  for(let d=0;d<days.length;d++){
    const day = days[d]
    const turns = day.turns || []
    html += '<div class="tdiv"><span>' + esc(day.date) + '</span></div>'
    for(let i=0;i<turns.length;i++){
      const t = turns[i]
      n++
      const tag = t.sess ? (' · 访客 ' + esc(t.sess)) : ''
      const vin = t.you && t.you.kind === 'voice' ? '语音 ' : ''
      html += '<div class="tline in"><div class="tmain"><div class="tmeta">' + esc((t.you && t.you.time) || '') + ' 对方' + (vin ? '（' + vin.trim() + '）' : '') + tag + '</div><div class="bb">' + esc((t.you && t.you.text) || '') + '</div></div></div>'
      html += '<div class="tline out"><div class="tmain"><div class="tmeta">' + esc((t.her && t.her.time) || '') + ' 她</div><div class="bb">' + esc((t.her && t.her.text) || '') + '</div></div></div>'
    }
  }
  if(!n) html = '<div class="empty">还没有保存下来的网页对话</div>'
  if(nEl) nEl.textContent = n ? ('共 ' + n + ' 轮') : ''
  if(list.getAttribute('data-sig') !== html){ list.setAttribute('data-sig', html); list.innerHTML = html }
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
  const box = document.getElementById('wtl')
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
  const list = document.querySelectorAll('#wtl .tline')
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
  cache.web.push(you)
  paintWebTimeline()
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
      const i = cache.web.indexOf(you)
      if(i >= 0) cache.web.splice(i, 1)
      paintWebTimeline()
      setWTip(j.error || ('没发出去（' + r.status + '）'))
      return
    }
    you.time = j.you.time
    you.text = j.you.text
    you.dur = j.you.dur || dur
    cache.web.push(j.her)
    paintWebTimeline()
    scrollTlBottom()
    setWTip('')
    if(j.left !== undefined){ const wl = document.getElementById('wleft'); if(wl) wl.textContent = j.left < 0 ? '随便聊，今天不限量' : '今天还能聊 ' + j.left + ' 句' }
  }catch(e){
    showTyping(false)
    const i = cache.web.indexOf(you)
    if(i >= 0) cache.web.splice(i, 1)
    paintWebTimeline()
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
  cache.web.push(you)
  el.value = ''
  paintWebTimeline()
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
      const i = cache.web.indexOf(you)
      if(i >= 0) cache.web.splice(i, 1)
      paintWebTimeline()
      setWTip(j.error || ('没发出去（' + r.status + '）'))
      el.value = text
      return
    }
    you.time = j.you.time
    cache.web.push(j.her)
    paintWebTimeline()
    scrollTlBottom()
  }catch(e){
    showTyping(false)
    const i = cache.web.indexOf(you)
    if(i >= 0) cache.web.splice(i, 1)
    paintWebTimeline()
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
  initTheme = localStorage.getItem(THEME_KEY) || 'light'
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
// 背景现在是纯 CSS 纸纹，不需要预拉图片
window.addEventListener('resize', function(){ if(cache.hourly){ redrawCharts() } })


</script>
<script>

(function(){
  var d = new Date()
  var wd = ['日','一','二','三','四','五','六'][d.getDay()]
  var sd = document.getElementById('stamp-day')
  if(sd) sd.textContent = d.getFullYear() + '.' + (d.getMonth()+1) + '.' + d.getDate() + ' 周' + wd
})();

</script>
<script>

(function(){
  var titles = { overview: '今天', chat: '日记', health: '体检' };
  var _show = showTab;
  showTab = function(name){
    _show(name);
    var h = document.getElementById('page-title');
    if(h) h.textContent = titles[name] || name;
    // mirror status into sidebar user line
    var st = document.getElementById('stat');
    var st2 = document.getElementById('stat-side');
    if(st && st2) st2.textContent = st.textContent;
  };
  // keep sidebar status in sync when load() updates #stat
  var st = document.getElementById('stat');
  if(st && window.MutationObserver){
    new MutationObserver(function(){
      var st2 = document.getElementById('stat-side');
      if(st2) st2.textContent = st.textContent;
      var d2 = document.getElementById('dot-side');
      var d1 = document.getElementById('dot');
      if(d1 && d2) d2.className = d1.className;
    }).observe(st, { childList:true, characterData:true, subtree:true });
  }
  // move #health into sidebar slot if present
  var health = document.getElementById('health');
  var slot = document.getElementById('sidebar-health');
  if(health && slot){ slot.appendChild(health); }
})();

</script>

<script>
/* 更多动态：首屏错开入场、统计数字从 0 数到实际值、词云/便签错开出现、日记消息逐条浮现。
   10 秒自动刷新不重播；prefers-reduced-motion 时直接显示完成状态。 */
(function(){
  var reduce = function(){ return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) };
  var body = document.body;
  if(!reduce()){
    body.classList.add('intro');
    setTimeout(function(){ body.classList.remove('intro') }, 2400);
  }

  /* 统计数字：只数第一次出现的值 */
  var counted = {};
  function countUp(root, key){
    if(counted[key] || reduce()) { counted[key] = true; return }
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node, target = null;
    while((node = walker.nextNode())){
      if(/\\d/.test(node.nodeValue)){ target = node; break }
    }
    if(!target) return;
    var m = /(\\d+(?:\\.\\d+)?)/.exec(target.nodeValue);
    var end = parseFloat(m[1]);
    var dec = (m[1].split('.')[1] || '').length;
    counted[key] = true;
    if(!end) return;
    var pre = target.nodeValue.slice(0, m.index), post = target.nodeValue.slice(m.index + m[1].length);
    var dur = 900, t0 = performance.now();
    var ease = function(t){ return 1 - Math.pow(1 - t, 3) };
    var step = function(now){
      if(!target.parentNode) return;
      var t = Math.min(1, (now - t0) / dur);
      target.nodeValue = pre + (end * ease(t)).toFixed(dec) + post;
      if(t < 1) requestAnimationFrame(step);
      else target.nodeValue = pre + m[1] + post;
    };
    target.nodeValue = pre + (0).toFixed(dec) + post;
    requestAnimationFrame(step);
  }
  ['mood','trust','mem'].forEach(function(id){
    var el = document.getElementById(id);
    if(!el || !window.MutationObserver) return;
    new MutationObserver(function(){ countUp(el, id) }).observe(el, { childList:true, subtree:true, characterData:true });
  });

  /* 词云、便签：首次渲染后错开出现 */
  var staged = {};
  function stagger(el, key, step){
    if(!el || staged[key]) return;
    var kids = Array.prototype.filter.call(el.children, function(c){ return !c.classList.contains('empty') });
    if(!kids.length) return;
    staged[key] = true;
    if(reduce()) return;
    kids.forEach(function(c, i){ c.style.setProperty('--i', i) });
    el.classList.add('stag-in');
    setTimeout(function(){ el.classList.remove('stag-in') }, 600 + kids.length * (step || 45) + 200);
  }
  [['cloud','cloud',45],['unsaid','unsaid',90]].forEach(function(cfg){
    var el = document.getElementById(cfg[0]);
    if(!el || !window.MutationObserver) return;
    new MutationObserver(function(){ stagger(el, cfg[1], cfg[2]) }).observe(el, { childList:true });
  });

  /* 日记消息：给每条编号，切到日记时逐条浮现 */
  function indexLines(){
    var lines = document.querySelectorAll('#tl .tline');
    for(var i=0;i<lines.length;i++) lines[i].style.setProperty('--i', Math.min(i, 14));
  }
  var tl = document.getElementById('tl');
  if(tl && window.MutationObserver) new MutationObserver(indexLines).observe(tl, { childList:true });
  indexLines();
})();
</script>

<script>
/* ===== Inspira UI 效果的原生复刻（仅本地示意，零依赖） ===== */
(function(){
  var reduce = function(){ return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) };

  /* Card Spotlight：记录鼠标在卡片里的位置 */
  var spotSel = '.stat-card,.panel,.sec,.wchat,.admin,.days-wrap,.search';
  document.querySelectorAll(spotSel).forEach(function(el){ el.classList.add('insp-spot') });
  document.addEventListener('pointermove', function(e){
    var el = e.target && e.target.closest ? e.target.closest('.insp-spot') : null;
    if(!el) return;
    var r = el.getBoundingClientRect();
    el.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    el.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, {passive:true});

  /* Text Generate Effect：「今日活动」那句话 */
  var act = document.getElementById('act'), lastAct = null;
  function genText(){
    if(!act) return;
    if(act.querySelector('.tg')) return;
    var txt = act.textContent;
    if(!txt || txt === '–' || txt === lastAct) return;
    lastAct = txt;
    if(reduce()) return;
    var chars = Array.from(txt);
    act.innerHTML = '<span class="tg">' + chars.map(function(c,i){
      return '<span style="--i:' + i + '">' + c.replace(/[<>&]/g, function(x){return {'<':'&lt;','>':'&gt;','&':'&amp;'}[x]}) + '</span>';
    }).join('') + '</span>';
  }
  if(act && window.MutationObserver) new MutationObserver(genText).observe(act, {childList:true, characterData:true, subtree:true});
  genText();

  /* Tracing Beam：日记左侧细线 */
  var tl = document.getElementById('tl');
  function ensureBeam(){
    if(!tl || tl.querySelector('.beam-track')) return;
    tl.classList.add('insp-beam');
    var t = document.createElement('i'), f = document.createElement('i');
    t.className = 'beam-track'; f.className = 'beam-fill';
    tl.insertBefore(f, tl.firstChild); tl.insertBefore(t, tl.firstChild);
  }
  function updateBeam(){
    if(!tl) return;
    ensureBeam();
    var fill = tl.querySelector('.beam-fill');
    if(!fill) return;
    var panel = document.getElementById('tab-chat');
    if(panel && panel.style.display === 'none') return;
    var r = tl.getBoundingClientRect();
    var total = Math.max(0, r.height - 12);
    var focus = window.innerHeight * 0.62;
    var p = reduce() ? 1 : Math.max(0, Math.min(1, (focus - r.top - 6) / (total || 1)));
    fill.style.height = (total * p) + 'px';
    var tipY = r.top + 6 + total * p;
    tl.querySelectorAll('.tline').forEach(function(l){
      l.classList.toggle('beam-on', l.getBoundingClientRect().top + 12 <= tipY + 2);
    });
  }
  var ticking = false;
  function onScroll(){ if(ticking) return; ticking = true; requestAnimationFrame(function(){ ticking = false; updateBeam() }) }
  window.addEventListener('scroll', onScroll, {passive:true});
  window.addEventListener('resize', onScroll);
  document.addEventListener('click', function(e){ if(e.target.closest && e.target.closest('.tab')) setTimeout(updateBeam, 60) });
  if(tl && window.MutationObserver) new MutationObserver(function(){ ensureBeam(); onScroll() }).observe(tl, {childList:true});
  setTimeout(updateBeam, 300);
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

  // 2026-12-17：通用限流。
  // 只拦 /api/*：页面、照片、背景这些静态资源是正常浏览的一部分，
  // 限了会让页面自己都加载不全。api 才是能被人写循环刷的地方。
  // 用 clientIp(req)（可信来源才采信转发头）算桶，所以伪造 XFF 没用。
  if (path.startsWith('/api/')) {
    const ip = clientIp(req)
    if (!rateOk(ip)) {
      console.log(`RATE 429 ${ip} ${path}`)
      res.setHeader('retry-after', '30')
      return json(res, 429, { error: '请求太频繁了，慢一点。' })
    }
  }

  try {
    if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
      return send(res, 200, 'text/html; charset=utf-8', PAGE)
    }

    // 实时流：页面订阅后，聊天日志或状态一变就推一条 change
    // 落地页三版：库组件版 / 手写版 / 换皮肤版
    const LANDING_PAGES = {
      '/landing/': 'landing/index.html',
      '/landing/hand/': 'landing-hand/index.html',
      '/landing/basecoat/': 'landing-basecoat.html',
    }
    if (req.method === 'GET' && LANDING_PAGES[path]) {
      let lbuf
      try { lbuf = fs.readFileSync(TOOLS_DIR + '/' + LANDING_PAGES[path]) }
      catch { return json(res, 404, { error: '没有这个页面' }) }
      return sendFile(res, 'text/html; charset=utf-8', lbuf, 'public, max-age=300')
    }

    // 静态目录托管：/dash/ 与 /mantine/，文件名白名单，不做目录穿越
    const STATIC_MOUNTS = { '/dash/': 'dashboard', '/mantine/': 'mantine-landing', '/mantine-docs/': 'mantine-docs' }
    if (req.method === 'GET') {
      for (const prefix of Object.keys(STATIC_MOUNTS)) {
        if (path !== prefix && !path.startsWith(prefix)) continue
        const rel = path === prefix ? 'index.html' : path.slice(prefix.length)
        if (!/^[a-zA-Z0-9._\/-]+$/.test(rel) || rel.indexOf('..') >= 0) {
          return json(res, 400, { error: '路径不合法' })
        }
        const smime = rel.endsWith('.html') ? 'text/html; charset=utf-8'
          : rel.endsWith('.js') ? 'text/javascript; charset=utf-8'
          : rel.endsWith('.css') ? 'text/css; charset=utf-8'
          : rel.endsWith('.svg') ? 'image/svg+xml'
          : rel.endsWith('.woff2') ? 'font/woff2'
          : rel.endsWith('.json') ? 'application/json'
          : 'application/octet-stream'
        let sbuf
        try { sbuf = fs.readFileSync(TOOLS_DIR + '/' + STATIC_MOUNTS[prefix] + '/' + rel) }
        catch { return json(res, 404, { error: '没有这个文件' }) }
        return sendFile(res, smime, sbuf, 'public, max-age=300')
      }
    }

    if (req.method === 'GET' && path === '/api/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
        ...SEC_HEADERS,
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
      return sendFile(res, 'image/jpeg', buf, 'public, max-age=604800')
    }

    // 页面图片：/photos/dafeiyu-chibi.webp 这类，文件名写死白名单，不做目录穿越
    if (req.method === 'GET' && path.startsWith('/photos/')) {
      const pname = path.slice('/photos/'.length)
      if (!/^[a-z0-9-]+\.(jpg|webp|png)$/.test(pname)) return json(res, 400, { error: '没有这张照片' })
      const pmime = pname.endsWith('.webp') ? 'image/webp' : (pname.endsWith('.png') ? 'image/png' : 'image/jpeg')
      let pbuf
      // 注意：处理函数里 const path = url.pathname 遮蔽了 node:path 模块，
      // 这里必须字符串拼接，不能写 path.join()
      try { pbuf = fs.readFileSync(TOOLS_DIR + '/photos/' + pname) }
      catch { return json(res, 404, { error: '没有这张照片' }) }
      return sendFile(res, pmime, pbuf, 'public, max-age=86400')
    }

    // 品牌标记：/logo/deepseek.svg（官方图标，白名单单文件）
    if (req.method === 'GET' && path === '/logo/deepseek.svg') {
      let lbuf
      try { lbuf = fs.readFileSync(TOOLS_DIR + '/logo/deepseek.svg') }
      catch { return json(res, 404, { error: '没有这个标记' }) }
      return sendFile(res, 'image/svg+xml; charset=utf-8', lbuf, 'public, max-age=604800')
    }

        // 字体：/fonts/LXGWWenKai-*.subset.woff2（霞鹜文楷子集，白名单只读）
    if (req.method === 'GET' && path.startsWith('/fonts/')) {
      const fname = path.slice('/fonts/'.length)
      if (!/^LXGWWenKai-(Regular|Medium)\.subset\.woff2$/.test(fname)) {
        return json(res, 400, { error: '没有这个字体' })
      }
      let fbuf
      try { fbuf = fs.readFileSync(TOOLS_DIR + '/fonts/' + fname) }
      catch { return json(res, 404, { error: '没有这个字体' }) }
      return sendFile(res, 'font/woff2', fbuf, 'public, max-age=604800')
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
      return sendFile(res, 'image/webp', buf, 'public, max-age=604800')
    }

    // 只读接口：任何人都能看，但内容是脱敏后的
    if (req.method === 'GET' && path === '/api/state') {
      const today = dayKey()
      const { all: dayLines } = readChat(today)
      // 网页里聊的也并入今天：否则轮询一覆盖，刚聊的那几句就从页面上消失了。
      // 只有持口令的人才看得到——网页对话是私事，公开视图里不该出现。
      const adminView = isAdmin(req)
      // 公开视图只留和机主的私聊；别人的聊天正文不给没口令的访客
      // 先按公开/口令筛当天全量，再取最近 MAX_LINES 条展示
      const visibleDay = publicChatLines(dayLines || [], adminView)
      const lines = visibleDay.slice(-MAX_LINES)
      // 公开计数也只算机主私聊；统计用当天全量筛选后的结果，不用截断后的展示行
      const { hourly, total } = statsFromLines(visibleDay)
      const { her, others } = splitChat(lines)
      const webToday = adminView ? readWebChat(today) : []
      for (const m of webToday) (m.dir === 'out' ? her : others).push(m)
      const health = await bridgeHealth()
      const state = readState()
      // 2026-12-17：心事和信任值只给持口令的人看。
      // 它们是她的内部状态（憋着的话、她给你的分数），公开等于把她的心事摊给所有人。
      // 字段保留但抹掉值 —— 前端读 d.state.trust / d.state.unsaid，
      // 直接删字段会让页面白屏。
      const publicState = adminView
        ? state
        : {
            ...state,
            trust: 0,
            unsaid: [],
            quietNight: false,
            memoryDetail: { hot: [], warm: [], cold: [] },
            personaJudge: null,
            mood: {
              ...(state.mood || {}),
              cause: '',
              history: [],
              layers: (state.mood && state.mood.layers) ? state.mood.layers.map(l => ({ type: l.type, intensity: l.intensity, cause: '' })) : [],
            },
          }
      const [services, disk] = await Promise.all([
        serviceStatus(health.online),
        Promise.resolve(diskInfo()),
      ])
      return json(res, 200, {
        health,
        state: publicState,
        services,
        disk,
        today: {
          date: today,
          total: total + webToday.length,
          her,
          others,
          hourly,
        },
        // 有聊天记录的日子（倒序），聊天页用它做日期切换
        days: listChatDays(adminView),
        // 近 7 天每天收发条数 + 她最近常说的词（都是只读统计）
        // 公开 week 也只算机主私聊
        week: weekTrend(14, adminView),
        words: wordCloud(14, 16, adminView),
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
      const { all: dayLines } = readChat(date, 600)
      // 网页里聊的那几句也进同一条时间线（src='web'，前端标个小角）。
      // 只给持口令的人，别人看到的仍是纯 QQ 记录。
      const adminView = isAdmin(req)
      // 同 /api/state，先筛再取最近 600 条；计数按全天筛选后的结果
      const visibleDay = publicChatLines(dayLines || [], adminView)
      const lines = visibleDay.slice(-600)
      const { hourly, total } = statsFromLines(visibleDay)
      const { her, others } = splitChat(lines)
      const web = adminView ? readWebChat(date) : []
      for (const m of web) (m.dir === 'out' ? her : others).push(m)
      return json(res, 200, {
        date,
        today: date === dayKey(),
        total: total + web.length,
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

    // 机主看已保存的网页对话：要口令（只认 Authorization 头），和 QQ 日记分开返回
    if (req.method === 'GET' && path === '/api/owner/webchat') {
      const header = String(req.headers.authorization ?? '')
      if (!ADMIN_TOKEN || !header.startsWith('Bearer ') || !isAdmin(req)) {
        return json(res, 401, { error: '口令不对' })
      }
      return json(res, 200, { days: readSavedWebChats() })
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
          const sid = String(o.sid || '').slice(0, 40)
          const r = await chatTurn({
            text,
            sid,
            ip: clientIp(req),
            playCookie: webPlayFromCookie(req),
          })
          // 记下这次网页会话，之后 <audio> 取 /api/wvoice/ 时浏览器会自动带上
          if (r.code === 200) setWebPlayCookie(res, r.play)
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
          const r = await chatTurn({ text, sid, ip, kind: 'voice', dur, playCookie: webPlayFromCookie(req) })
          // 语音按成功条数单独计（TTS 是按字计费的，跟文字分开算）
          if (r.code === 200) {
            ipDayBump(WEB_MEM.voiceDay, ip)
            setWebPlayCookie(res, r.play)
          }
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
      // 没口令时只放行能确认属于机主私聊的键；对不上日志的拒绝，优先不泄露别人的语音。
      if (!isAdmin(req) && !allowPublicVoice(key)) {
        return json(res, 404, { error: '这条语音的缓存已经被清掉了' })
      }
      let buf
      try {
        buf = fs.readFileSync(VOICE_DIR + '/' + key + '.mp3')
      } catch {
        return json(res, 404, { error: '这条语音的缓存已经被清掉了' })
      }
      return sendFile(res, 'audio/mpeg', buf, 'public, max-age=86400')
    }

    // 网页对话里合成出来的语音：/api/wvoice/<20位hex>.mp3（只活在内存里）
    // 网页对话本身不要口令，所以这里也不要口令。
    // 2026-12-19 第四轮：键是这句话的哈希，知道那句话就能算出地址，所以改为绑定会话：
    // 只有带着生成过这条语音的那次网页会话的播放凭证 cookie（qqbot_wsid，服务端随机签发）才放行；
    // 别的会话、或不带会话标识只知道地址的人，一律 404。本人网页对话照常能播。
    if (req.method === 'GET' && path.startsWith('/api/wvoice/')) {
      const key = path.slice('/api/wvoice/'.length).replace(/\.mp3$/, '')
      if (!/^[0-9a-f]{20}$/.test(key)) return json(res, 400, { error: '文件名不对' })
      const hit = WEB_MEM.voice.get(key)
      if (!hit) return json(res, 404, { error: '这条语音没留下来（重启后就没了）' })
      const reqPlay = webPlayFromCookie(req)
      if (!reqPlay || !hit.plays || !hit.plays.has(reqPlay)) {
        return json(res, 404, { error: '这条语音没留下来（重启后就没了）' })
      }
      const buf = hit.buf
      return sendFile(res, 'audio/mpeg', buf, 'no-store')
    }

    // 跨天搜索：/api/search?q=晚安（只读，内容照样打码）
    if (req.method === 'GET' && path === '/api/search') {
      const q = String(url.searchParams.get('q') || '').slice(0, 50)
      if (!q.trim()) return json(res, 400, { error: '给个关键词' })
      return json(res, 200, searchChat(q, 80, isAdmin(req)))
    }


    // 第 1 步：她记住了什么。不持口令只给计数；持口令才给条目（截断、来源、时间）。
    if (req.method === 'GET' && path === '/api/memory') {
      const memory = readJson(STATE_DIR + '/memory.json', {})
      const pinned = readJson(STATE_DIR + '/pinned.json', { list: [] })
      if (!isAdmin(req)) {
        return json(res, 200, { admin: false, counts: memoryCountsAll(memory, pinned) })
      }
      return json(res, 200, { admin: true, ...listMemoryEntries(60) })
    }

    // 第 1 步：忘掉一段。必须持口令；真正的删除交给桥里已有的 forgetMemory()。
    if (req.method === 'POST' && path === '/api/memory/forget') {
      if (!ADMIN_TOKEN) {
        return json(res, 503, { error: '服务端没有配置 SHOWCASE_TOKEN，写操作已停用' })
      }
      if (!isAdmin(req)) {
        return json(res, 401, { error: '口令不对' })
      }
      let body = ''
      req.setEncoding('utf8')
      req.on('data', c => { body += c; if (body.length > 4_000) req.destroy() })
      req.on('end', async () => {
        try {
          const o = JSON.parse(body || '{}')
          const keyword = String(o.keyword ?? '').trim().slice(0, 60)
          if (keyword === '') return json(res, 400, { error: '要给一个关键词' })
          const j = await forgetViaBridge(keyword)
          return json(res, 200, { ok: true, removed: Number(j.removed ?? 0) })
        } catch (error) {
          return json(res, 502, { error: '没删成：' + String(error.message) })
        }
      })
      return
    }

    // 第 2 步：风格画像。只读 state/style-profile.json（由 node lib/style-profile.mjs 生成），只给持口令的人。
    if (req.method === 'GET' && path === '/api/style') {
      if (!isAdmin(req)) return json(res, 200, { admin: false })
      const file = STATE_DIR + '/style-profile.json'
      if (!fs.existsSync(file)) return json(res, 200, { admin: true, generated: false })
      return json(res, 200, { admin: true, generated: true, profile: readJson(file, null) })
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
