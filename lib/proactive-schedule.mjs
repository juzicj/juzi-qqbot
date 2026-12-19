// lib/proactive-schedule.mjs —— 主动找人：按时段分布调度 + 待问事项
// 不读密钥、不连 QQ。没有历史日志时回退到保守的均匀间隔（不更勤）。

/**
 * 从聊天行提取小时直方图。
 * 接受 showcase/bridge 同款结构：{ time: 'HH:MM:SS', dir, who, text } 或原始 log 行。
 * @param {Array<object|string>} lines
 * @returns {number[]} length 24，每小时条数
 */
export function hourHistogramFromChatLines(lines) {
  const hist = Array.from({ length: 24 }, () => 0)
  for (const row of lines || []) {
    let hh = -1
    if (typeof row === 'string') {
      const m = /^\[(\d{2}):\d{2}:\d{2}\]/.exec(row)
      if (m) hh = Number(m[1])
    } else if (row && typeof row.time === 'string') {
      hh = Number(String(row.time).slice(0, 2))
    } else if (row && Number.isFinite(row.hour)) {
      hh = Number(row.hour)
    }
    if (Number.isInteger(hh) && hh >= 0 && hh <= 23) hist[hh] += 1
  }
  return hist
}

/**
 * 在 [activeFrom, activeTo) 内按历史权重抽一个小时。
 * 无数据或权重全 0：返回 null（调用方应回退保守均匀，且不提高频率）。
 */
export function pickWeightedHour(hist, { activeFrom = 9, activeTo = 23, random = Math.random } = {}) {
  const from = Math.max(0, Math.min(23, Number(activeFrom) || 0))
  const to = Math.max(from + 1, Math.min(24, Number(activeTo) || 24))
  const weights = []
  let sum = 0
  for (let h = from; h < to; h++) {
    const w = Number(hist?.[h]) || 0
    weights.push({ h, w })
    sum += w
  }
  if (sum <= 0) return null
  let roll = random() * sum
  for (const item of weights) {
    if (item.w <= 0) continue
    roll -= item.w
    if (roll <= 0) return item.h
  }
  return weights[weights.length - 1]?.h ?? null
}

/**
 * 计算下一次触发时刻。
 * - 有直方图：落到权重抽中的小时内的随机分钟（仍尊重 minMinutes 下限，避免更勤）
 * - 无数据：均匀 [minMinutes, maxMinutes]，与旧行为一致，不缩短间隔
 */
export function nextFireFromHistory({
  now = Date.now(),
  minMinutes = 90,
  maxMinutes = 180,
  hist = null,
  activeFrom = 9,
  activeTo = 23,
  random = Math.random,
} = {}) {
  const minMs = Math.max(1, Number(minMinutes) || 1) * 60_000
  const maxMs = Math.max(minMs, (Number(maxMinutes) || minMinutes) * 60_000)
  const uniformDelay = minMs + random() * (maxMs - minMs)

  const hour = hist ? pickWeightedHour(hist, { activeFrom, activeTo, random }) : null
  if (hour == null) {
    return { at: now + uniformDelay, mode: 'uniform-fallback', hour: null }
  }

  // 不比这一次均匀抽签更早，避免提高频率。
  // 若抽中的小时早于这个保守时刻，顺延到之后最近一次该小时，而不是改落到别的钟点。
  const conservative = now + uniformDelay
  const minute = Math.floor(random() * 60)
  let candidate = new Date(now)
  candidate.setSeconds(0, 0)
  candidate.setHours(hour, minute, 0, 0)
  let guard = 0
  while (candidate.getTime() < conservative && guard < 8) {
    candidate.setDate(candidate.getDate() + 1)
    guard += 1
  }
  const at = candidate.getTime()
  return { at, mode: 'history-weighted', hour }
}

/**
 * 待问事项：她说过要问、但还没问的事。按目标去重。
 * 存储形态纯数据，由调用方落盘。
 */
export function createPendingAskState(raw = {}) {
  return {
    items: Array.isArray(raw.items) ? raw.items.map(normalizeAsk).filter(Boolean) : [],
    askedKeys: Array.isArray(raw.askedKeys) ? raw.askedKeys.map(String).slice(-50) : [],
  }
}

function normalizeAsk(x) {
  if (!x || typeof x !== 'object') return null
  const target = String(x.target ?? x.uid ?? '').trim()
  const text = String(x.text ?? '').trim()
  if (!target || !text) return null
  return {
    target,
    text: text.slice(0, 120),
    key: askKey(target, text),
    at: x.at || new Date().toISOString(),
    source: String(x.source ?? ''),
  }
}

export function askKey(target, text) {
  return `${String(target)}::${String(text).replace(/\s+/g, '').slice(0, 20)}`
}

/** 登记一件要问的事；同一目标同一摘要不重复。 */
export function rememberPendingAsk(state, { target, text, source = '' } = {}) {
  const st = createPendingAskState(state)
  const item = normalizeAsk({ target, text, source })
  if (!item) return st
  if (st.askedKeys.includes(item.key)) return st
  if (st.items.some(x => x.key === item.key)) return st
  st.items = [...st.items, item].slice(-30)
  return st
}

/**
 * 取出一件待问（不重复发给同一目标已问过的）。
 * mark=true 时记入 askedKeys 并从队列移除。
 */
export function takePendingAsk(state, { target = null, mark = true } = {}) {
  const st = createPendingAskState(state)
  const asked = new Set(st.askedKeys)
  const idx = st.items.findIndex(x => {
    if (asked.has(x.key)) return false
    if (target != null && String(x.target) !== String(target)) return false
    return true
  })
  if (idx < 0) return { state: st, item: null }
  const item = st.items[idx]
  if (mark) {
    st.items = st.items.filter((_, i) => i !== idx)
    st.askedKeys = [...asked, item.key].slice(-50)
  }
  return { state: st, item }
}

/** 从她的回复里取出「之后再问」的片段。当前正在问的句子不取。 */
export function promisedAskSnippets(text) {
  const body = String(text ?? '')
  // 2026-12-19：说法放宽一点——时间词和「问」之间可以隔几个字（「回头我再问问你…」「明天想问问你…」），
  // 也认「有空 / 到时候 / 找时间 / 回头找你问」这类说法。
  // 仍然要求有「之后」的时间词；当前正在问的句子（「面试准备到哪了？」「我想问你…」）没有时间词，不记。
  const later = '(?:回头|下次|晚点|晚些|改天|之后|稍后|明天|过会儿|等会儿|一会儿|待会|有空|到时候|找时间|过两天)'
  const gap = '[^。！？!?\n，,]{0,6}?'
  const re = new RegExp(later + gap + '问[^。！？!?\n]{0,40}', 'g')
  const out = []
  for (const m of body.matchAll(re)) {
    const piece = String(m[0] ?? '').trim()
    // 「明天你问我」这类是让对方来问，不是她要问，不记
    if (/(?:你|他|她)(?:再|来|去)?问(?:我|她)/.test(piece)) continue
    if (piece && !out.includes(piece)) out.push(piece)
  }
  return out
}

/**
 * 发送成功后，把这一件待问标成已问：从队列移除并记入 askedKeys。
 * 发送前只用不标记的 takePendingAsk(..., { mark: false }) 预览。
 */
export function markPendingAskDone(state, item) {
  const st = createPendingAskState(state)
  if (!item || !item.key) return st
  st.items = st.items.filter(x => x.key !== item.key)
  if (!st.askedKeys.includes(item.key)) st.askedKeys = [...st.askedKeys, item.key].slice(-50)
  return st
}

/** 主动消息提示词片段：有待问则带上；无则空串。 */
export function pendingAskPrompt(item) {
  if (!item?.text) return ''
  return `\n\n【你之前想问他、一直还没问的事：${item.text}。这次若开口，就问这一件，别重复问已经问过的，也别一次两件。】\n`
}
