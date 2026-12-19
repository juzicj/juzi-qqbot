// lib/emotion.mjs —— 情感模块
// 职责：情绪状态机。每个对话对象一份独立情绪（A 惹她，B 不该跟着挨冷脸）。
// 2026-12-19：词库注入、精神值、最多 3 层叠加、同类冷却、冷门探索。
// 依赖注入：cfg、log、stateDir 由 initEmotion 给；只碰自己的 emotion.json。
import { createStateJson, isRecord } from './state-json.mjs'
import path from 'node:path'
import {
  EMOTION_CATALOG,
  EMOTION_BY_NAME,
  categoryOf,
  injectOf,
  spiritLabel,
  SPIRIT_DEFAULT,
  SPIRIT_SWITCH_COST,
  SPIRIT_CALM_GAIN,
  MAX_EMOTION_LAYERS,
  SAME_CATEGORY_COOLDOWN_ROUNDS,
} from './emotion-catalog.mjs'

let cfg = {}
let log = () => {}
let stateDir = ''
let EMOTION_FILE = ''
let coldWarEndedHook = null
let disk

export function initEmotion({ cfg: _cfg, log: _log, stateDir: _dir, onColdWarEnded: _cb } = {}) {
  cfg = _cfg
  log = _log
  stateDir = _dir
  coldWarEndedHook = typeof _cb === 'function' ? _cb : null
  EMOTION_FILE = path.join(stateDir, 'emotion.json')
  disk = createStateJson(EMOTION_FILE, {
    fallback: () => ({ people: {} }),
    validate: raw => isRecord(raw) && (isRecord(raw.people) || typeof raw.intensity === 'number'),
    log,
  })
  dirty = false
  load()
}

/**
 * 状态结构：
 * { people: { "p:1000000010": {intensity,type,cause,since,layers,spirit,dominantHistory,...}, ... } }
 * 老文件是单对象，加载时自动迁移到 people.default。
 */
const DEFAULT_STATE = () => ({
  type: '正常',
  intensity: 0,
  since: new Date().toISOString(),
  cause: '',
  halfLifeMin: 90,
  coldWarUntil: null,
  lastDecayAt: new Date().toISOString(),
  lastSulkAt: 0,
  history: [],
  layers: [],
  spirit: SPIRIT_DEFAULT,
  dominantHistory: [],
  recentTypes: [],
  disabledCategories: [],
})

let store = { people: {} }

function load() {
  const raw = disk.load()
  if (isRecord(raw.people)) store = { people: raw.people }
  else {
    store = { people: { default: { ...DEFAULT_STATE(), ...raw } } }
    log('EMOTION 老格式已迁移成按人独立')
  }
}

let dirty = false
function save() {
  if (!dirty) return
  if (disk.save(store)) dirty = false
}

let currentKey = 'default'
export function setEmotionContext(key) {
  currentKey = key || 'default'
}
export function emotionContextKey() {
  return currentKey
}

function stateOf(key = currentKey) {
  if (!store.people[key]) store.people[key] = DEFAULT_STATE()
  const s = store.people[key]
  // 旧状态补字段，不推翻 halfLifeMin
  if (!Array.isArray(s.layers)) s.layers = s.type && s.intensity > 0
    ? [{ type: s.type, intensity: s.intensity, cause: s.cause || '', at: s.since || new Date().toISOString() }]
    : []
  if (typeof s.spirit !== 'number' || !Number.isFinite(s.spirit)) s.spirit = SPIRIT_DEFAULT
  if (!Array.isArray(s.dominantHistory)) s.dominantHistory = []
  if (!Array.isArray(s.recentTypes)) s.recentTypes = []
  if (!Array.isArray(s.disabledCategories)) s.disabledCategories = []
  if (typeof s.halfLifeMin !== 'number' || s.halfLifeMin <= 0) s.halfLifeMin = 90
  return s
}

function enabled() {
  return cfg.policy?.inner?.emotion?.enable !== false
}

function clampSpirit(v) {
  return Math.max(0, Math.min(100, Math.round(Number(v) || 0)))
}

function syncPrimaryFromLayers(s) {
  if (!s.layers.length) {
    s.type = '正常'
    s.intensity = 0
    s.cause = ''
    return
  }
  s.layers.sort((a, b) => (Number(b.intensity) || 0) - (Number(a.intensity) || 0))
  const top = s.layers[0]
  s.type = top.type
  s.intensity = top.intensity
  s.cause = top.cause || ''
}

function upsertLayer(s, type, intensity, cause) {
  const name = String(type || '正常')
  const next = Math.max(0, Math.min(5, Number(intensity) || 0))
  const at = new Date().toISOString()
  const idx = s.layers.findIndex(l => l.type === name)
  if (next <= 0.5) {
    if (idx >= 0) s.layers.splice(idx, 1)
  } else if (idx >= 0) {
    // 同名取最高
    s.layers[idx].intensity = Math.max(s.layers[idx].intensity, next)
    if (cause) s.layers[idx].cause = cause
    s.layers[idx].at = at
  } else {
    s.layers.push({ type: name, intensity: next, cause: cause || '', at })
  }
  // 最多 3 个：按强度保留
  s.layers.sort((a, b) => (Number(b.intensity) || 0) - (Number(a.intensity) || 0))
  if (s.layers.length > MAX_EMOTION_LAYERS) s.layers = s.layers.slice(0, MAX_EMOTION_LAYERS)
  syncPrimaryFromLayers(s)
}

function noteDominant(s, type) {
  const cat = categoryOf(type)
  s.dominantHistory = [...(s.dominantHistory || []), cat].slice(-SAME_CATEGORY_COOLDOWN_ROUNDS)
  s.recentTypes = [...(s.recentTypes || []), String(type)].slice(-12)
  // 连续 3 轮同一主导类别 → 下轮禁用该类
  if (s.dominantHistory.length >= SAME_CATEGORY_COOLDOWN_ROUNDS
    && s.dominantHistory.every(c => c === cat)) {
    s.disabledCategories = [cat]
  } else {
    s.disabledCategories = []
  }
}

function isCategoryDisabled(s, type) {
  const cat = categoryOf(type)
  return (s.disabledCategories || []).includes(cat)
}

function adjustSpiritOnSwitch(s, prevType, nextType, delta) {
  if (!nextType || nextType === prevType) return
  if (delta > 0) {
    s.spirit = clampSpirit(s.spirit - SPIRIT_SWITCH_COST)
  }
}

function recoverSpiritCalm(s) {
  s.spirit = clampSpirit(s.spirit + SPIRIT_CALM_GAIN)
}

function emotionIntensity(key = currentKey) {
  if (!enabled()) return 0
  const s = stateOf(key)
  if (s.coldWarUntil && Date.now() > new Date(s.coldWarUntil).getTime()) {
    s.coldWarUntil = null
    if (s.intensity >= 5) {
      setIntensity(3, '冷战到点了，气下去一半', key)
      if (typeof coldWarEndedHook === 'function') coldWarEndedHook('冷战到点了，气自己消了一半')
    }
  }
  return Math.max(0, Math.min(5, Math.round(s.intensity * 10) / 10))
}

function setIntensity(v, cause, key = currentKey) {
  const s = stateOf(key)
  const before = s.intensity
  const prevType = s.type
  const next = Math.max(0, Math.min(5, v))
  if (next <= 0.5) {
    s.layers = []
    s.intensity = 0
    s.type = '正常'
    s.cause = ''
    s.coldWarUntil = null
  } else {
    upsertLayer(s, s.type || '憋着', next, cause || s.cause)
  }
  if (Math.abs(s.intensity - before) > 0.01) {
    s.lastDecayAt = new Date().toISOString()
    dirty = true
    save()
    log(`EMOTION[${key}] 强度 ${before.toFixed(1)} → ${s.intensity.toFixed(1)}${cause ? '（' + cause + '）' : ''}`)
  }
  if (s.type !== prevType && s.type !== '正常') noteDominant(s, s.type)
}

/** 加一份情绪。delta 正数=更不爽，负数=被安抚。 */
function applyEmotion(type, delta, cause, key = currentKey) {
  const c = cfg.policy?.inner?.emotion
  if (!c || c.enable === false) return
  const s = stateOf(key)
  const now = Date.now()
  const same = (s.history ?? []).filter(h => h.cause === cause)
  if (same.some(h => now - new Date(h.at).getTime() < 60_000)) return
  if (same.filter(h => now - new Date(h.at).getTime() < 3_600_000).length >= 3) return

  // 同类冷却：被禁用类别时改走冷门探索，避免翻来覆去同一种
  let useType = type
  if (delta > 0 && isCategoryDisabled(s, type)) {
    const alt = pickExplorationType(s, type)
    if (alt) {
      log(`EMOTION[${key}] 同类冷却，${type} → ${alt}`)
      useType = alt
    }
  }

  s.history = (s.history ?? []).concat([{ at: new Date(now).toISOString(), type: useType, delta, cause }]).slice(-20)
  const prevType = s.type
  if (delta > 0) {
    const nextIntensity = Math.min(5, s.intensity + delta)
    upsertLayer(s, useType, nextIntensity, cause)
    s.since = new Date(now).toISOString()
    adjustSpiritOnSwitch(s, prevType, useType, delta)
    noteDominant(s, useType)
  } else {
    const nextIntensity = s.intensity + delta
    if (nextIntensity <= 0.5) {
      s.layers = []
      s.type = '正常'
      s.intensity = 0
      s.cause = ''
      recoverSpiritCalm(s)
    } else {
      upsertLayer(s, s.type, nextIntensity, cause)
      recoverSpiritCalm(s)
    }
  }
  s.lastDecayAt = new Date(now).toISOString()
  dirty = true
  save()
  log(`EMOTION[${key}] 强度 → ${s.intensity.toFixed(1)}${cause ? '（' + cause + '）' : ''}`)
  if (s.intensity >= 5) {
    s.coldWarUntil = new Date(now + (c.coldWarMaxMin ?? 90) * 60_000).toISOString()
    log(`EMOTION[${key}] 进入冷战`)
    dirty = true
    save()
  }
}

/** 冷门探索：避开最近出现过的，优先未禁用类别 */
function pickExplorationType(s, avoidedType) {
  const recent = new Set(s.recentTypes || [])
  const disabled = new Set(s.disabledCategories || [])
  const pool = EMOTION_CATALOG.filter(e =>
    e.name !== avoidedType
    && !disabled.has(e.category)
    && !recent.has(e.name)
  )
  const fallback = EMOTION_CATALOG.filter(e => e.name !== avoidedType && !disabled.has(e.category))
  const list = pool.length > 0 ? pool : fallback
  if (list.length === 0) return null
  return list[Math.floor(Math.random() * list.length)].name
}

/** 定时衰减：每份情绪各自算。保留 halfLifeMin。 */
function tickEmotion() {
  const c = cfg.policy?.inner?.emotion
  if (!c || c.enable === false) return
  const now = Date.now()
  let changed = false
  for (const key of Object.keys(store.people)) {
    const s = stateOf(key)
    if (s.intensity <= 0 && (!s.layers || s.layers.length === 0)) continue
    const last = new Date(s.lastDecayAt ?? new Date().toISOString()).getTime()
    const minutes = (now - last) / 60_000
    if (minutes >= 1) {
      const half = s.halfLifeMin || c.halfLifeMin || 90
      // 每层各自衰减
      for (const layer of s.layers) {
        const decay = (minutes / half) * layer.intensity
        layer.intensity = Math.max(0, layer.intensity - decay)
      }
      s.layers = s.layers.filter(l => l.intensity > 0.5)
      syncPrimaryFromLayers(s)
      s.lastDecayAt = new Date(now).toISOString()
      // 平静时缓慢回精神
      if (s.intensity < 1) recoverSpiritCalm(s)
      dirty = true
      changed = true
    }
    const sinceH = (now - new Date(s.since).getTime()) / 3_600_000
    if (stateOf(key).intensity > 0 && sinceH >= (c.forceResetHours ?? 8)) {
      setIntensity(0, '气够了，自己消了', key)
      changed = true
    }
  }
  if (changed) save()
}

/** 从消息里读情绪。只在私聊里动，群里不掺和。 */
function updateEmotionFromMessage(text, { isGroup, idleMin }) {
  const c = cfg.policy?.inner?.emotion
  if (!c || c.enable === false || isGroup) return
  const said = String(text ?? '').trim()
  if (said === '') return

  if (idleMin >= 120) applyEmotion('憋着', 2.5, `隔了 ${Math.round(idleMin / 60)} 小时才说话`)
  if (/^(哦|嗯|好|行|啊|哈|ok|OK|知道了|收到)$/.test(said)) applyEmotion('憋着', 1.5, '回得敷衍')
  if (/随便|都行|看你|都可以|无所谓/.test(said)) applyEmotion('嫌烦', 1.5, '敷衍三连')

  // 「心疼」是共情线索，不是他自己身体不舒服。先把「心疼」抠掉再判「疼」，
  // 这样「我心疼他」能落到心疼；「我头疼/腿疼」仍先收住。
  const saidForPain = said.replace(/心疼/g, '××')
  if (/难受|崩溃|想哭|不舒服|疼|救|急死|怎么办|出事了|吵架了/.test(saidForPain)) {
    if (emotionIntensity() > 2) setIntensity(2, '他状态不好，先不闹了')
    log(`EMOTION[${currentKey}] 他状态不好，压到 2 以下`)
    return
  }
  if (/你烦|好烦|别烦|闭嘴|讨厌你|滚|少管|别说了|吵死|有病|神经病|tm|他妈|傻逼/.test(said)) {
    applyEmotion('生气', 2, '他说她烦')
    markMood('委屈', '被嫌烦了')
    return
  }
  if (/都怪你|怪你|你的错|因为你|又赖你/.test(said)) {
    applyEmotion('委屈', 1.5, '他怪她')
    return
  }
  if (/谢谢你|想你|爱你|辛苦了|对不起|别生气|我错了/.test(said)) {
    const before = emotionIntensity()
    if (before > 0.3) applyEmotion('心软', -Math.max(0.3, before * 0.4), '说了软话')
    else recoverSpiritOnCalmTalk()
  }
  if (/夸|厉害|好看|好听/.test(said)) {
    const before = emotionIntensity()
    if (before > 0.3) applyEmotion('心软', -Math.max(0.2, before * 0.25), '在夸她')
    else recoverSpiritOnCalmTalk()
  }

  if (/忘了|没空|改天|再说吧|下次/.test(said)) markMood('委屈', '他答应的事又往后推')
  if (/厉害|好看|好听|你最|只有你|离不开/.test(said)) markMood('得意', '被夸了，挺受用')
  if (/我先?睡|睡了|先忙|不聊了|下线|挂了|明天再聊|改天聊/.test(said)) markMood('失落', '他要走了')
  if (/想你|陪你|抱|乖|听话/.test(said)) markMood('撒娇', '气氛正好')

  // 内容线索落到更多具体情绪（原有几条规则没命中更具体的情绪时）
  const hit = moodFromContent(said)
  if (hit && emotionIntensity() < 2.5) markMood(hit.name, hit.cause)

  // 平静对话：无强度波动时回一点精神
  if (emotionIntensity() < 1 && !/烦|滚|讨厌|怪你/.test(said)) {
    recoverSpiritOnCalmTalk()
  }
}

/**
 * 2026-12-19：聊天内容能落到的情绪。
 * 之前从内容触发的只有憋着、嫌烦、生气、委屈、心软、得意、失落、撒娇几种；
 * 其余词库条目只能靠同类冷却后的随机探索出现。
 * 这里按内容线索直接落到具体情绪，每条：[正则, 情绪名, 起因]。
 * 只在对方状态不好的早退分支之后执行，不改变原有几条规则。
 */
const CONTENT_MOODS = [
  // 生气类
  [/凭什么|不公平|气死|太过分|欺负我|被骂|被批评|挨批/, '炸毛', '他说起让人火大的事'],
  [/哼|不理你|不跟你说了|你自己玩吧/, '赌气', '他在闹别扭'],
  [/你可真行|你真行|厉害了你|呵|呵呵/, '冷笑', '他话里带刺'],
  [/又来了|说了多少遍|烦不烦|能不能别|够了啊/, '翻白眼', '他又来这一套'],
  // 委屈类
  [/心酸|鼻酸|想哭的感觉/, '心酸', '他说到心酸的事'],
  [/都不理我|没人理我|被忽略|没人在乎|你们都不/, '被冷落', '他觉得被冷落'],
  [/憋屈|说不出口|有苦说不出|委屈死/, '憋屈', '他有话堵着'],
  [/羡慕|嫉妒|别人都|凭啥他|人家都有/, '酸涩', '他有点吃味'],
  [/一个人在|好孤单|没人陪|孤零零|自己待着/, '孤单', '他一个人待着'],
  // 开心类
  [/哈哈|笑死|好笑|乐死|太逗/, '开心', '聊得开心'],
  [/太棒了|好耶|耶+|成功了|过了|中了|赢了|拿到了|录取/, '兴奋', '有好消息'],
  [/终于|搞定|完成了|做完了|结束了这/, '满足', '事情做成了'],
  [/嘿嘿|偷偷|悄悄告诉你/, '偷乐', '他在偷乐'],
  [/好期待|期待|等不及|盼着|快到了吧/, '期待', '他在盼着什么'],
  // 撒娇类
  [/陪我聊|别走|再聊会|多陪我|不要走/, '粘人', '他想多聊会儿'],
  [/你都不关心我|你是不是忘了我|看看我|注意我/, '求关注', '他想被看见'],
  [/你凶我|你坏|讨厌啦|哼唧/, '哼哼', '他在轻轻不满'],
  [/我就要|偏要|就不|略略/, '撒野', '他在小任性'],
  // 冷淡类
  [/无聊|没意思|没啥|就那样|一般般/, '淡淡', '他兴致不高'],
  [/不想说话|别说话|让我静静|想静静/, '沉默', '他不想说话'],
  [/在忙|忙着呢|没空聊/, '礼貌疏离', '他在忙'],
  // 疲惫类
  [/好累|累死|累了|疲惫|好乏/, '疲惫', '他说累'],
  [/好困|困死|困了|想睡|没睡醒|熬夜/, '困倦', '他说困'],
  [/没精神|没劲|提不起/, '没精神', '他说没精神'],
  [/不想动|懒得动|什么都不想干|躺平/, '提不起劲', '他提不起劲'],
  [/脑子乱|头昏|昏沉|晕乎/, '昏沉', '他脑子昏沉'],
  // 焦虑类
  [/担心|担忧|怕他|怕她|会不会出事/, '担心', '他在担心'],
  [/不安|心里没底|不踏实|慌/, '不安', '他心里不踏实'],
  [/紧张|好慌|要考试|要面试|要答辩|要汇报/, '紧张', '他在紧张'],
  [/来不及|快点|赶紧|急着|马上要/, '着急', '他在赶时间'],
  [/还没结果|等结果|一直没消息|不知道能不能/, '悬着', '他在等结果'],
  // 思念 / 柔软
  [/好久不见|好久没聊|好久没见/, '想他', '好久没聊了'],
  [/好可怜|心疼|太惨了|他好难/, '心疼', '他说到让人心疼的事'],
  [/慢慢说|不急|你也早点休息|照顾好自己/, '温柔', '他语气很温和'],
  [/还记得|你记得吗|上次说的|之前说的那个/, '惦记', '他提起之前的事'],
  // 玩味
  [/摔了|出丑|翻车|社死|倒霉/, '幸灾乐祸', '他说到出糗的事'],
  [/哟|哦豁|是吗是吗/, '看好戏', '他在看热闹'],
  [/笨蛋|呆子|傻乎乎/, '调侃', '他在开玩笑'],
  [/无语|服了|醉了|离谱/, '无语', '他觉得离谱'],
  [/真会说|说得好听|嘴真甜/, '阴阳', '他在打趣'],
  // 细腻
  [/害羞|脸红|不好意思说|羞/, '害羞', '他有点害羞'],
  [/抱歉打扰|不好意思啊|打扰了|麻烦你了/, '不好意思', '他有点局促'],
  [/为什么|好奇|想知道|你猜|是什么东西|怎么回事/, '好奇', '他在好奇'],
  [/认真的|说正经的|严肃|仔细说/, '认真', '他要认真说'],
  [/什么意思|你想干嘛|你是不是有事|有什么目的/, '警惕', '他话里有别的意思'],
  [/算了|想开了|过去了|释然|没关系了/, '释然', '他放下了'],
  [/想起以前|那时候|时间过得|怀念|感慨/, '感慨', '他在感慨'],
]

/** 按内容找一条情绪：按顺序取第一条命中的。返回 null 表示内容没有明显线索。 */
function moodFromContent(said) {
  for (const [re, name, cause] of CONTENT_MOODS) {
    if (re.test(said)) return { name, cause }
  }
  return null
}

function recoverSpiritOnCalmTalk() {
  const s = stateOf()
  const before = s.spirit
  recoverSpiritCalm(s)
  if (s.spirit !== before) { dirty = true; save() }
}

function markMood(type, cause, key = currentKey) {
  const c = cfg.policy?.inner?.emotion
  if (!c || c.enable === false) return
  const s = stateOf(key)
  if (s.intensity >= 2.5) return
  // 小情绪也走叠加（强度很低），同名取最高
  if (!isCategoryDisabled(s, type)) {
    upsertLayer(s, type, Math.max(0.6, Math.min(1.2, (s.layers.find(l => l.type === type)?.intensity) || 0.8)), cause)
    noteDominant(s, type)
  } else {
    const alt = pickExplorationType(s, type)
    if (alt) {
      upsertLayer(s, alt, 0.8, cause)
      noteDominant(s, alt)
      type = alt
    }
  }
  s.mood = type
  s.moodCause = cause
  s.moodAt = new Date().toISOString()
  dirty = true
  save()
  log(`MOOD[${key}] ${type}（${cause}）`)
}

function currentMood(key = currentKey) {
  const s = stateOf(key)
  if (!s.mood) return null
  const age = (Date.now() - new Date(s.moodAt ?? 0).getTime()) / 60_000
  if (age > 30) { s.mood = ''; dirty = true; save(); return null }
  return { type: s.mood, cause: s.moodCause }
}

/** 拼情绪那一段。词库注入 + 叠加层 + 精神值状态词 + 冷门探索提示。 */
function emotionBlock() {
  const c = cfg.policy?.inner?.emotion
  if (!c || c.enable === false) return ''
  const i = emotionIntensity()
  const m = currentMood()
  const s = stateOf()
  const spirit = clampSpirit(s.spirit)
  const spiritWord = spiritLabel(spirit)

  const layerNames = (s.layers || []).map(l => l.type)
  const rareHint = explorationHint(s)

  if (i < 1 && m) {
    const inj = injectOf(m.type) || '不用明说，语气里带一点就行——一句话，别解释。'
    return `\n\n【你现在的小情绪：${m.type}（${m.cause}）。${inj} 精神：${spiritWord}（${spirit}）。${rareHint}】\n`
  }
  if (i < 1) {
    // 仍注入精神档，避免完全无情绪信息；保持短
    if (spiritWord === '精神饱满' || spiritWord === '亢奋') return ''
    return `\n\n【你现在的精神：${spiritWord}（${spirit}）。话可以略短，别硬撑。${rareHint}】\n`
  }

  const level = i >= 4.5 ? '5' : i >= 3.5 ? '4' : i >= 2.5 ? '3' : i >= 1.5 ? '2' : '1'
  const map = {
    1: '心里有点不舒服，但不点破。话比平时少一截。',
    2: '明显不痛快。句子缩短，不主动问他今天怎么样，不接他的茬。',
    3: '在生气。最多两句，语气硬，不要表情不要语音。',
    4: '火大。回得很短，几乎不解释，不哄他。',
    5: '冷战。只回一两个字，或者干脆不接话。',
  }
  const reason = s.cause ? `起因：${s.cause}。` : ''
  const mask = i >= 2.5
    ? '可以让他看出来你不高兴，但别解释原因。'
    : '别明说，但语气里带出来。'
  const primaryInject = injectOf(s.type)
  const stack = layerNames.length > 1
    ? `叠加情绪：${layerNames.map(n => `${n}${injectOf(n) ? '' : ''}`).join('、')}（最多 3 个，以最强的为主）。`
    : ''
  const injLine = primaryInject ? `语气：${primaryInject}` : map[level]

  return `\n\n【你现在情绪不好（${s.type}），强度 ${level}/5。${reason}
${injLine}
${stack}${mask}
精神：${spiritWord}（${spirit}）。${rareHint}
不许说"我没事""随便你"这种糊弄——要么明说，要么闭嘴。】\n`
}

function explorationHint(s) {
  const recent = new Set(s.recentTypes || [])
  const unused = EMOTION_CATALOG.filter(e => !recent.has(e.name)).slice(0, 4)
  if (unused.length === 0) return ''
  const disabled = (s.disabledCategories || []).join('、')
  const cool = disabled ? `本轮少用「${disabled}」类。` : ''
  return `${cool}最近少出现的情绪可偶尔带一点：${unused.map(u => u.name).join('、')}。`.trim()
}

function emotionDelayMs() {
  const c = cfg.policy?.inner?.emotion
  if (!c || c.enable === false) return 0
  const i = emotionIntensity()
  if (i < 4) return 0
  const s = stateOf()
  const now = Date.now()
  if (now - (s.lastSulkAt ?? 0) < 10 * 60_000) return 0
  s.lastSulkAt = now
  dirty = true
  save()
  const base = i >= 5 ? 15_000 : 6_000
  const jitter = i >= 5 ? 10_000 : 6_000
  return base + Math.random() * jitter
}

function emotionSnapshot(key = currentKey) {
  const s = stateOf(key)
  return {
    key,
    intensity: emotionIntensity(key),
    type: s.type,
    cause: s.cause,
    since: s.since,
    coldWarUntil: s.coldWarUntil,
    layers: (s.layers || []).map(l => ({ ...l })),
    spirit: clampSpirit(s.spirit),
    spiritLabel: spiritLabel(s.spirit),
    disabledCategories: [...(s.disabledCategories || [])],
    recentTypes: [...(s.recentTypes || [])],
  }
}

function emotionHistory(key = currentKey) {
  return [...(stateOf(key).history ?? [])]
}

/** 量提示词长度（字符）。供交付记录，不改预算常量。 */
function measureEmotionBlockChars() {
  return [...emotionBlock()].length
}

export {
  saveEmotion2 as saveEmotion,
  setIntensity, applyEmotion, tickEmotion,
  updateEmotionFromMessage, emotionBlock, emotionDelayMs, emotionIntensity,
  emotionSnapshot, markMood, currentMood, emotionHistory,
  measureEmotionBlockChars,
  EMOTION_CATALOG, EMOTION_BY_NAME, categoryOf, injectOf, spiritLabel,
}

function saveEmotion2() { save() }
