// lib/pre-decision.mjs —— 生成前决策层（最小可用版）
// 2026-12-19 第 3 步
//
// 抄 etherfunlab/eros-engine 的 Persona Decision Engine 的思路：
// 生成之前先决定「这一轮做什么」，再把决定作为明确指令拼进 prompt。
//
// 文档里 PDE 的做法是让模型判断。本轮不允许调用真实模型，所以这里是
// **本地规则**，不调模型、不联网、零依赖。输出结构与文档一致：
//   { act: 'reply' | 'ignore' | 'short', mood, reason }
//
// bridge 在拼进 prompt 之前看 act：ignore 这一轮不生成、不发送。
// 危机 / 急事 / 问句 / 群里点名在这里判成 reply，必须回。主动发送不受影响。

const CRISIS_RE = /想死(?!你|我)|不想活|自杀|轻生|活不下去|活着没意思|活着没意义|结束生命|割腕|跳楼|吞药|自残|伤害自己|一了百了|离开这个世界/
const URGENT_RE = /急|救命|马上|赶紧|出事|医院|报警|帮我/
const QUESTION_RE = /[？?]|(吗|呢|什么|怎么|为什么|哪|几|多少)[^。！!]*$/
// 自言自语、感慨、纯语气词、只有表情：可以不接
const FILLER_RE = /^(哈+|呵+|嘿+|哦+|噢+|喔+|嗯+|额+|呃+|唉+|哎+|好吧|行吧|随便|无所谓|没事|算了|晚安|早安|哈哈+|233+|6+|。+|…+|\[表情[^\]]*\]|\[图片\]|\[图\])[。！!~～…\s]*$/

export function decideBeforeReply({ text = '', isGroup = false, mentioned = false, vitality = 1, mood = '' } = {}) {
  const said = String(text ?? '').trim()
  const m = String(mood || '正常')
  if (CRISIS_RE.test(said)) return { act: 'reply', mood: m, reason: '他可能有危险，必须认真回应' }
  if (URGENT_RE.test(said)) return { act: 'reply', mood: m, reason: '像是急事' }
  if (said !== '' && QUESTION_RE.test(said)) return { act: 'reply', mood: m, reason: '他在问问题' }
  if (isGroup && mentioned) return { act: 'reply', mood: m, reason: '群里点了她的名' }
  if (said !== '' && FILLER_RE.test(said)) return { act: 'ignore', mood: m, reason: '自言自语、感慨或只有语气词，可以不接' }
  if ([...said].length > 0 && [...said].length <= 2) return { act: 'short', mood: m, reason: '他只说了一两个字' }
  if (Number(vitality) < 0.5) return { act: 'short', mood: m, reason: '她这会儿没什么精神' }
  return { act: 'reply', mood: m, reason: '正常接话' }
}

/** 把决策写成明确指令。 */
export function decisionBlock(d) {
  const head = '【这一轮先定好怎么接（生成前决策）：'
  if (d.act === 'ignore') {
    return head + '可以不接。' + d.reason + '。要是接，最多一个字或一个语气词，别展开，别追问。】'
  }
  if (d.act === 'short') {
    return head + '只回一句短的。' + d.reason + '。别展开，别连发。】'
  }
  return head + '正常回。' + d.reason + '。】'
}
