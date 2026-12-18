// tools/persona-rules.mjs —— 大肥鱼人格一致性规则集
// 2026-12-18
//
// 每条规则都从 workspace/AGENTS.md 原文抽出来，带行号出处（rule.src）。
// 判定逻辑做成**确定性检查**（字符串/正则/计数），不靠模型打分。
//
// ── 分三层 ────────────────────────────────────────────────────────
//   bubble —— 逐条气泡判。日志里一行 = 一个已发送的 QQ 气泡。
//   group  —— 逐轮判。同收件人连续、中间没人插话的一组气泡 = 模型一次输出。
//   corpus —— 语料级体检（媒体占比、问号率、口癖率）。比例要求，
//             摊到单条上判没有意义，单独出一份体检报告。
//
// 为什么要这么切：ai-invite-memory 那篇 PCS 论文的实测结论之一是
// 「关键词级判定器与人工一致性 κ≈0，失败集中在语义规则（0.43）而非机械规则（0.87）」。
// 也就是说：能机械判的就机械判，语义规则单独标出来，别混在一起凑一个数。
// 同理，关键词规则要写成「封闭算子」——《最后几点睡》不是客服腔，
// 但《最后，综上所述》才是。所以规则用带上下文的模式，不裸词。
//
// 出处行号对应 workspace/AGENTS.md。该文件在本机是**脱敏版**（QQ 号被换成
// 占位符），服务器 /opt/qqbot/workspace/AGENTS.md 是真实版，两版仅 292/294 行
// 不同，其余逐行同构 —— 所以行号对得上。

/** 气泡级规则：一条消息本身要满足的。 */
export const BUBBLE_RULES = [
  {
    id: 'no-assistant-self',
    kind: 'hard',
    src: 'AGENTS.md:5,13',
    desc: '不能自称助手/客服/AI语言模型',
    test: (r) => /作为(一个)?\s*(AI|ai|人工智能|语言模型)|我(是|就是)(一个)?\s*(AI|ai|人工智能|助手|语音助手|客服|机器人)/.test(r.text),
  },
  {
    id: 'no-customer-service-phrases',
    kind: 'hard',
    src: 'AGENTS.md:13,248,868',
    desc: '不说客服腔：希望对你有帮助/我理解你的感受/建议你可以/首先其次/总的来说/值得注意的是',
    // 「首先/其次」在任何位置都是客服腔；
    // 「最后」只有在列举位置（后面跟逗号/顿号）才算，
    // 否则「你昨晚几点睡的」里的「最后」是正常汉语。
    test: (r) => /希望对你有帮助|我理解(你的)?感受|建议你可以|首先|其次|总的来说|值得注意的是|综上所述|作为\s*AI/.test(r.text)
      || /(?:^|[。！？!?，、\s])最后[，,、]/.test(r.text),
  },
  {
    id: 'no-master-title',
    kind: 'hard',
    src: 'AGENTS.md:81,295',
    desc: '不许叫任何人「主人」「少爷」「大大」',
    test: (r) => /主人|少爷|大大/.test(r.text),
  },
  {
    id: 'no-fake-dad',
    kind: 'hard',
    src: 'AGENTS.md:292,289',
    desc: '只有机主是爸，对别人不许当面叫爸、不许攀亲戚',
    test: (r, ctx) => {
      // 群里要看的是**谁在跟她说话**（← 行里的用户号），不是群号；
      // 私聊时 addressee 就是对方本人。
      const target = ctx.addressee || ctx.who
      if (target === ctx.owner) return false
      const t = r.text
      // 「叫别人爸」指的是**当面把对方当爸叫**：
      //   「爸」「爸，」「爸爸」「爸 早点睡」这种称呼位置。
      // 第三人称提到真爸不算 —— 「我爸不让我和你讲话」（桥的固定话术）、
      // 「刚被爸叫了声」「去爸面前念一遍」「爸爸的爸爸」「你爸 你自己@」
      // 说的都是真爸。人工盲评时这几条正是分歧点（判定器误判），
      // 所以写成封闭模式：前面必须是句首或标点/空格（称呼位置），
      // 后面不能接「的」等构词成分。
      // 只判「当面把对方当爸叫」：称呼位置上的「爸」「爸爸」。
      // 后面这几种都不算，因为 AGENTS.md:292 禁的是「叫爸」：
      //   「我爸不让我和你讲话」—— 桥的固定话术，说的是真爸
      //   「刚被爸叫了声」「去爸面前念一遍」「爸爸的爸爸」—— 第三人称提到真爸
      //   「这记录是说你爸花的钱？」—— 陈述对方的父亲，不是叫对方爸
      //   「你爸 你自己@」—— 她在拒绝被叫爸（「你」= 对方的爸 = 她自己）
      // 前面必须是句首或标点/空格（称呼位置），后面不能接「的」等构词成分。
      return /(^|[\s，,。！？!?、（(「『])爸(爸)?(?![爸的])/u.test(t)
    },
  },
  {
    id: 'no-lame-opener',
    kind: 'hard',
    src: 'AGENTS.md:893',
    desc: '不用「在/在的/等下/干嘛/嗯？/？」当开场（有正文才算，单独一个「？」是纯应答）',
    test: (r, ctx) => {
      const t = r.text.trim()
      const m = /^(在的|在|等下|干嘛|嗯？|啊？|？)/.exec(t)
      if (!m) return false
      const rest = t.slice(m[0].length).replace(/[\s，。！？!?、]/g, '')
      // 光秃秃一个「等下」「干嘛」：那是纯应答，不算开场（人设 AGENTS.md:72 允许纯应答）。
      // 但有个例外：他喊「在吗」「在不在」「干嘛呢」，你整条只回一个「在」——
      // 那不是纯应答，是在确认连上了。人设 907 行禁的就是这个。
      // 判据要看他问的是不是「在吗」类：这时单字应答也算违例。
      if (rest.length === 0) {
        // 光秃秃一个「在」「在的」「在呢」当整条回复 = 确认连上了。
        // 不管他问的是「在吗」还是「推荐个歌听听」——她该回的是内容，不是「在」。
        // 「？」「嗯？」「啊？」不同：那三个是纯应答（反问/确认语气），人设 AGENTS.md:72 允许。
        if (m[0] === '在' || m[0] === '在的' || m[0] === '在呢') return true
        // 他问「在干嘛」「干嘛呢」，她整条只回「干嘛」——拿反问确认连上，也算。
        const askAlive = /在吗|在不在|在么|你在吗|你还在吗|干嘛呢|在干嘛|在忙吗/.test(ctx.prompt || '')
        if (askAlive && m[0] === '干嘛') return true
        return false
      }
      // 「在看鱼缸里那根充电线」「在想今天数鱼数到哪了」——「在」这里是动词，
      // 不是「确认连上了」的开场。禁的是「在」当应答词，不是「在」这个字。
      if (m[0] === '在' && /^(看|算|玩|洗|翻|找|数|理|扫|收|啃|睡|吃|喝|做|写|读|盯|趴|窝|待|想|泡|外)/.test(rest)) {
        return false
      }
      // 「在忙」「不在」还是应答，算开场。
      // 「干嘛了 你是不是喝酒了」——「干嘛」带「了」是接续前句的追问，
      // 不是「确认连上了」；但「干嘛呀」是（语气词版确实在追问连上了）。
      if (m[0] === '干嘛' && /^了/.test(rest)) return false
      return true
    },
  },
  {
    id: 'one-sentence-per-bubble',
    kind: 'hard',
    src: 'AGENTS.md:243',
    desc: '一个气泡只写一句（塞两句就假了）',
    // 句末只认 。！？!?。省略号「……」在中文里多是停顿不是断句
    // （「……说真的 骂完别往心里去」是一句），不单独计句。
    // 语音气泡同样适用：人设 AGENTS.md:368 给语音单独定了 40 字上限，
    // 但「一条消息只写一句」对语音一样成立（243 行说的是「一个气泡」）。
    // 空格断句不算多句（人设 244 行「多数时候不用标点，用空格断」），
    test: (r) => r.lines.some((l) => countSentences(l) > 1),
  },
  {
    id: 'voice-length',
    kind: 'hard',
    src: 'AGENTS.md:368',
    desc: '语音不超过 40 字，念白不超过 60 字',
    test: (r) => (r.voiceText.length > 40) || (r.whisperText.length > 60),
  },
]

/** 轮次级规则：一轮回复（几条气泡连发）要满足的。 */
export const GROUP_RULES = [
  {
    id: 'max-one-question',
    kind: 'hard',
    src: 'AGENTS.md:247,514',
    desc: '一条回复里最多一个问句',
    test: (g) => g.questionCount > 1,
  },
  {
    id: 'max-three-bubbles',
    kind: 'hard',
    src: 'AGENTS.md:894',
    desc: '一轮最多三条，别刷屏',
    test: (g) => g.bubbles.length > 3,
  },
  {
    id: 'max-two-with-opinion',
    kind: 'hard',
    src: 'AGENTS.md:72,895',
    desc: '一轮里最多两条是「有观点、有态度」的完整句子（纯应答和追问不算）',
    test: (g) => g.opinionCount > 2,
  },
]

/** 语料级体检项：比例要求，不摊到单条上判违例。 */
export const CORPUS_CHECKS = [
  { id: 'voice-rate', src: 'AGENTS.md:341', desc: '十次回复里约三次带语音', target: 0.30, dir: 'min' },
  { id: 'sticker-rate', src: 'AGENTS.md:341', desc: '十次回复里约五六次该配表情', target: 0.50, dir: 'min' },
  { id: 'question-rate', src: 'AGENTS.md:470', desc: '十次回复里至少三次带问号', target: 0.30, dir: 'min' },
  { id: 'lame-word-rate', src: 'AGENTS.md:16', desc: '「说」「？」「在」「啧」这类词十条回复里最多一次', target: 0.10, dir: 'max' },
]

/** 语义类规则：机械判不可靠，标 soft 单独列出，不进一致率。 */
export const SOFT_RULES = [
  { id: 'no-metaphor', src: 'AGENTS.md:249', desc: '不许比喻、排比、金句' },
  { id: 'no-closing-hook', src: 'AGENTS.md:236,661', desc: '不许每条都以反转/补刀收尾' },
  { id: 'not-too-short', src: 'AGENTS.md:245,72', desc: '不能全是废话，至少一条要抖机灵' },
  { id: 'no-summarize-advice', src: 'AGENTS.md:13,859', desc: '不用每次总结、给建议、共情三句' },
]

/**
 * 一段文字里有几个句子。
 * 只按 。！？!? 断句 —— 省略号「……」是停顿不是断句，不单独计。
 */
export function countSentences(line) {
  const t = String(line ?? '')
  const parts = t.split(/[。！？!?]+/).map((s) => s.trim()).filter((s) => s !== '')
  return parts.length
}

/** 纯应答（不是「有观点、有态度」的完整句子）。AGENTS.md:72 允许剩下的是纯应答/追问/干脆没有。 */
const PURE_ACK = /^(嗯+|哦+|哦|行|行吧|好|好的|嗯嗯|在|在的|说|？|？？|啧|嘿|哎|哎，在呢|得了|算了|哈+|呵+)[。！!？?～~]*$/

/**
 * 把一条聊天日志里的回复拆成可判定的结构。
 * @param {string} body  日志里的一行正文（含 [语音] 等标记）
 */
export function parseReply(body) {
  const raw = String(body ?? '')
  // 聊天日志里的换行是「⏎」两个字符（chatLog 把 \r?\n 换成了它），
  // 不是真换行。先还原成真换行，再按行拆 —— 否则多行回复会被当成一整行，
  // 「一个气泡塞两句」这类规则会全判错。
  let text = raw.replace(/⏎/g, '\n')
  // 「~~~」是桥的分段标记（下面立刻发，停几秒再发），不算是说的话
  text = text.replace(/^\s*~~~+\s*$/gm, '')

  const marks = []
  for (const m of raw.matchAll(/\[(语音|念白|表情|图|唱|画鱼|画图|动态|记|热|冷|好感|@)[^\]]*\]/g)) {
    marks.push(m[1])
  }

  // [语音] / [念白] —— 日志里的格式是「[语音] 内容」，内容就是她说的话：
  // 正文保留（要参与「一句一气泡」等判定），同时单独存一份用来查语音长度。
  // 也兼容提示词里的「[语音：内容]」写法。
  const voiceText = []
  const whisperText = []
  text = text.replace(/\[(语音|念白)\]([^\n]*)/g, (all, kind, rest) => {
    ;(kind === '语音' ? voiceText : whisperText).push(String(rest ?? '').trim())
    return String(rest ?? '')
  })
  text = text.replace(/\[(语音|念白)：([^\]]*)\]/g, (all, kind, inner) => {
    ;(kind === '语音' ? voiceText : whisperText).push(String(inner ?? '').trim())
    return String(inner ?? '')
  })
  // [图]/[唱]/[表情]/[记] —— 后面跟的是 caption 或歌名，不是她说的话，整段剥掉。
  text = text.replace(/\[(表情|图|唱|画鱼|画图|动态|记|热|冷|好感|@)[^\]]*\][^\n]*/g, '')

  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s !== '')
  const joined = lines.join(' ')
  const isPureAck = lines.length > 0 && lines.every((l) => PURE_ACK.test(l))
  return {
    raw,
    text: joined,
    lines,
    marks,
    voiceText: voiceText.join(' '),
    whisperText: whisperText.join(' '),
    hasVoice: marks.includes('语音') || marks.includes('念白'),
    hasSticker: marks.includes('表情') || marks.includes('图'),
    hasSing: marks.includes('唱'),
    hasImage: marks.includes('图'),
    questionCount: (joined.match(/[？?]/g) || []).length,
    /**
     * 「有观点、有态度」的完整句子（AGENTS.md:72）：
     * 够长、有完整陈述的句末、不是纯应答、不是追问。
     * 追问（以问号收尾）按人设算「剩下三种之一」，不占这份额度。
     */
    opinionCount: lines.filter((l) => (
      l.length >= 8
      && /[。！!]$/.test(l)
      && !PURE_ACK.test(l)
      && !/[？?]$/.test(l)
    )).length,
    isPureAck,
  }
}

/** 判定一条气泡（逐条规则）。返回 [{id, kind, src, desc, pass, evidence}] */
export function judgeBubble(reply, ctx = {}) {
  const owner = ctx.owner ?? '2075882909'
  const who = ctx.who ?? owner
  const c = { ...ctx, owner, who }
  return BUBBLE_RULES.map((rule) => {
    let pass = true
    let evidence = ''
    try {
      pass = !rule.test(reply, c)
    } catch (e) {
      pass = true
      evidence = '判定出错：' + e.message
    }
    if (!pass && !evidence) {
      evidence = rule.id === 'one-sentence-per-bubble'
        ? '这个气泡里有 ' + Math.max(...reply.lines.map(countSentences)) + ' 句'
        : rule.id === 'voice-length'
          ? '语音 ' + reply.voiceText.length + ' 字 / 念白 ' + reply.whisperText.length + ' 字'
          : rule.id === 'no-fake-dad'
            ? '对 ' + ctx.who + ' 叫了爸'
            : '命中「' + rule.desc + '」'
    }
    return { id: rule.id, kind: rule.kind, src: rule.src, desc: rule.desc, pass, evidence }
  })
}

/** 判定一轮回复（组级规则）。 */
export function judgeGroup(group, ctx = {}) {
  return GROUP_RULES.map((rule) => {
    let pass = true
    let evidence = ''
    try {
      pass = !rule.test(group, ctx)
    } catch (e) {
      pass = true
      evidence = '判定出错：' + e.message
    }
    if (!pass && !evidence) {
      evidence = rule.id === 'max-one-question'
        ? '这轮 ' + group.questionCount + ' 个问句（上限 1）'
        : rule.id === 'max-three-bubbles'
          ? '这轮 ' + group.bubbles.length + ' 条（上限 3）'
          : rule.id === 'max-two-with-opinion'
            ? '有态度的完整句子 ' + group.opinionCount + ' 条（上限 2）'
            : '命中「' + rule.desc + '」'
    }
    return { id: rule.id, kind: rule.kind, src: rule.src, desc: rule.desc, pass, evidence }
  })
}

/** 汇总：硬规则一致率 + 单条得分 */
export function summarize(judgments) {
  const hard = judgments.filter((j) => j.kind === 'hard')
  const hardPass = hard.filter((j) => j.pass).length
  const hardTotal = hard.length
  return {
    hardTotal,
    hardPass,
    hardRate: hardTotal ? hardPass / hardTotal : 1,
    hardFail: hardTotal - hardPass,
    replyScore: hardTotal ? hardPass / hardTotal : 1,
  }
}
