#!/usr/bin/env node
// lib/will-gate.mjs —— 主动行为意愿门
// 2026-12-19
//
// 抄自 Yuralume 的「three-gate proactive messaging」：
//   cheap heuristic gate → LLM intention judge → LLM decider
//   （README 原文："They message you when it matters; they stay quiet when it doesn't."）
//
// 为什么需要：改动前大肥鱼的三条主动路径（proactive 定时消息 / chatter 自动闲聊 /
// poke 拍一拍）都是「到点就发」。定时器只回答「什么时候」，不回答「她现在想不想说」。
// poke 那一路已经有状态判断（精力、淡了、刚戳过），但那不是意愿 —— 它回答的是
// 「她有力气吗」，不是「她想说话吗」。
//
// 本模块只做**判定**，不调模型、不发消息：
//   第一层 cheap gate  —— 纯本地、零成本、毫秒级，先挡掉明显不该发的
//   第二层 intention   —— 由调用方注入 judge 函数（默认可以是 LLM，也可以是本地启发式）
//   第三层 decider     —— 由调用方注入；决定最终发不发、发什么
//
// 零依赖：只用 node: 内置模块。

import fs from 'node:fs'
import path from 'node:path'

/**
 * 第一层：廉价启发式门。
 * 输入一组信号，输出 { pass, reason, score }。
 * 全部是本地算的，不花一分钱、不等一次模型往返。
 *
 * 判据（每条都能在 bridge.mjs 里找到对应的现成信号）：
 *   精力 vitality   —— 低于 0.5 今天不主动（跟 chatter/poke 现有口径一致）
 *   怨气 resentment —— 心里有事没说的时候不想搭理人
 *   冷淡 cold       —— 说完反话之后的冷淡期
 *   好感 affection  —— 陌生人不够熟，不主动凑上去
 *   信任 trust      —— 信任低的人不主动
 *   静默夜 quiet    —— 愿望一直没下文的那几晚
 *   淡了 drifted    —— 完整的一生里，人走了就不再使劲
 */
export function cheapGate(signals = {}) {
  const {
    vitality = 1,
    resentment = 0,
    coldFactor = 1,
    affection = 50,
    trust = 50,
    isQuietNight = false,
    drifted = false,
    idleMinutes = 999,
    channel = 'private',
    channelOptIn = true,
    dailyCap = 99,
    sentToday = 0,
  } = signals

  // 通道开关：Yuralume 是 per-channel opt-in，大肥鱼目前只有私聊
  if (!channelOptIn) return { pass: false, reason: 'channel 未开启', score: 0 }
  // 每日上限（Yuralume 有 daily cap）
  if (sentToday >= dailyCap) return { pass: false, reason: `今天已主动 ${sentToday}/${dailyCap} 次`, score: 0 }
  // 静默夜：她自己说了今晚不主动
  if (isQuietNight) return { pass: false, reason: '静默夜', score: 0 }
  // 淡了：完整的一生里有「失去」，人走了就不使劲
  if (drifted) return { pass: false, reason: '这人淡了', score: 0 }
  // 精力：蔫了不主动（跟现有 chatter/poke 口径一致）
  if (vitality < 0.5) return { pass: false, reason: `精力 ${vitality.toFixed(2)}，蔫了`, score: 0 }
  // 怨气：心里有事没说的时候不想搭理人
  if (resentment >= 3) return { pass: false, reason: `怨气 ${resentment}，心里有事`, score: 0 }
  // 冷淡期：说完反话在冷她
  if (coldFactor < 0.6) return { pass: false, reason: `冷淡期 ${coldFactor.toFixed(2)}`, score: 0 }
  // 刚聊过就不打扰
  if (idleMinutes < 30) return { pass: false, reason: `${Math.round(idleMinutes)} 分钟前刚聊过`, score: 0 }
  // 好感：陌生人不主动凑上去
  if (affection < 25) return { pass: false, reason: `好感 ${affection}，还不够熟`, score: 0 }

  // 通过第一层。给一个 0~1 的「想说话的倾向」，给后两层做参考。
  let score = 0.5
  score += Math.min(0.3, Math.max(0, (affection - 50) / 200))
  score += Math.min(0.2, Math.max(0, (trust - 50) / 250))
  score += Math.min(0.2, (vitality - 0.5) * 0.4)
  score = Math.max(0, Math.min(1, score))
  return { pass: true, reason: 'cheap gate 过了', score: Number(score.toFixed(3)) }
}

/**
 * 第二层 + 第三层的编排。
 *
 * judge    —— 意愿评审。返回 { want: boolean, why?: string }。
 *              默认不做判断（返回 null），表示「没装评审器」，直接放行到第三层。
 * decide   —— 决策。返回 { send: boolean, text?: string, topic?: string }。
 *              默认没有决策器就不发（宁可不发，也不要乱发）。
 *
 * 返回 { sent, stage, reason, score }：
 *   stage = 'cheap' | 'judge' | 'decide' | 'blocked'
 * 调用方拿这个对象既可以决定发不发，也可以写日志说明「为什么没发」。
 */
export async function runWillGate({ signals = {}, judge = null, decide = null } = {}) {
  const cheap = cheapGate(signals)
  if (!cheap.pass) {
    return { sent: false, stage: 'cheap', reason: cheap.reason, score: cheap.score }
  }

  // 第二层：意愿评审
  if (typeof judge === 'function') {
    let verdict = null
    try {
      verdict = await judge({ ...signals, cheapScore: cheap.score })
    } catch (error) {
      // 评审出错**不阻断**主动行为：意愿门要防的是「不该说的时候说了」，
      // 不是「该说的时候没说」。第一层已经挡过明显不该发的，
      // 剩下这种「判断不出来」的情况，放行比全堵死更合理。
      return { sent: true, stage: 'judge', reason: '评审出错，当作想说：' + error.message, score: cheap.score, judgeError: true }
    }
    if (verdict && verdict.want === false) {
      return { sent: false, stage: 'judge', reason: verdict.why || '她现在不想说', score: cheap.score }
    }
  }

  // 第三层：决策
  if (typeof decide !== 'function') {
    return { sent: false, stage: 'decide', reason: '没有决策器，不发', score: cheap.score }
  }
  let plan = null
  try {
    plan = await decide({ ...signals, cheapScore: cheap.score })
  } catch (error) {
    return { sent: false, stage: 'decide', reason: '决策出错：' + error.message, score: cheap.score }
  }
  if (!plan || plan.send !== true) {
    return { sent: false, stage: 'decide', reason: (plan && plan.why) || '决定不说', score: cheap.score }
  }
  return { sent: true, stage: 'decide', reason: (plan && plan.why) || '决定说', score: cheap.score, plan }
}

/**
 * 每日主动次数的计数，落盘到 state/ 下。
 * Yuralume 有 daily cap，大肥鱼原来没有 —— 这一条补上。
 */
export function initWillGate({ stateDir, log = () => {} } = {}) {
  const FILE = path.join(stateDir, 'will-gate.json')
  let state = { days: {} }
  try {
    if (fs.existsSync(FILE)) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8').replace(/^\uFEFF/, ''))
      if (raw && typeof raw === 'object') state = raw
    }
  } catch (error) {
    log('WARN will-gate.json 读不出来 ' + error.message + '，这次从零开始')
  }
  if (!state.days || typeof state.days !== 'object') state.days = {}

  function dayKey(now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0')
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  }

  function todayCount(day = dayKey()) {
    return Number(state.days[day]?.count ?? 0)
  }

  /**
   * 记一次主动说话。
   * kind 用来区分来源（proactive / chatter / poke-say），
   * 这样跑一段时间后能按类型看真实分布，而不是只有一个总数。
   * 调用：bump('chatter')；不传 kind 就是 'unknown'。
   */
  function bump(kind = 'unknown', day = dayKey()) {
    const rec = state.days[day] || { count: 0 }
    rec.count = Number(rec.count ?? 0) + 1
    rec.byKind = rec.byKind || {}
    rec.byKind[kind] = Number(rec.byKind[kind] ?? 0) + 1
    rec.at = new Date().toISOString()
    state.days[day] = rec
    // 只留最近 30 天，别让文件无限长
    const keys = Object.keys(state.days).sort()
    while (keys.length > 30) { delete state.days[keys.shift()] }
    try {
      fs.writeFileSync(FILE, JSON.stringify(state, null, 1), 'utf8')
    } catch (error) {
      log('WARN will-gate.json 写不进去 ' + error.message)
    }
  }

  return { todayCount, bump, dayKey, file: FILE }
}
