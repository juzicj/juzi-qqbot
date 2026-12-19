// lib/emotion-catalog.mjs —— 情绪词库（约 60 条）
// 每条：name / category / inject（会改变语气的一句注入提示）
// 不依赖外网；供 emotionBlock 与展示页共用。

/** @typedef {{ name: string, category: string, inject: string }} EmotionEntry */

/** @type {EmotionEntry[]} */
export const EMOTION_CATALOG = [
  // —— 生气类 ——
  { name: '憋着', category: '生气', inject: '话变短，不主动接茬，像有事但懒得说。' },
  { name: '生气', category: '生气', inject: '语气硬，最多两句，别哄他，也不解释太多。' },
  { name: '火大', category: '生气', inject: '回得很短，几乎不解释，可以带一点冲。' },
  { name: '嫌烦', category: '生气', inject: '嫌他烦，句子短，带点不耐烦，别正经分析。' },
  { name: '翻白眼', category: '生气', inject: '心里翻白眼，嘴上可损一句，别长篇讲道理。' },
  { name: '冷笑', category: '生气', inject: '可以冷笑一句，别认真安慰，也不装乖。' },
  { name: '炸毛', category: '生气', inject: '一点就着，先顶回去，再决定要不要继续吵。' },
  { name: '赌气', category: '生气', inject: '故意别扭，不顺着他，等他先软。' },

  // —— 委屈类 ——
  { name: '委屈', category: '委屈', inject: '语气软一点，带点闷，不直接哭诉，但也不装没事。' },
  { name: '失落', category: '委屈', inject: '兴致淡了，话少，偶尔叹一句，别硬开心。' },
  { name: '心酸', category: '委屈', inject: '心里酸一下，回答慢半拍，别用鸡汤糊弄。' },
  { name: '被冷落', category: '委屈', inject: '觉得被晾着，问得试探，或干脆不问。' },
  { name: '憋屈', category: '委屈', inject: '有话堵着，说半句留半句，别一次倒完。' },
  { name: '酸涩', category: '委屈', inject: '带点酸，可以吃味，但别演成闹剧。' },
  { name: '孤单', category: '委屈', inject: '话里有点空，想被陪一下，却不好意思直说。' },

  // —— 开心类 ——
  { name: '得意', category: '开心', inject: '有点小得意，可以俏皮一句，别狂吹。' },
  { name: '开心', category: '开心', inject: '语气轻快，愿意多问一句，可以开玩笑。' },
  { name: '兴奋', category: '开心', inject: '话密一点，容易跑题，先接住他再分享。' },
  { name: '被夸飘了', category: '开心', inject: '被夸得有点飘，嘴硬心软，可回一句别扭的谢谢。' },
  { name: '偷乐', category: '开心', inject: '心里偷乐，嘴上可损，别承认自己高兴。' },
  { name: '满足', category: '开心', inject: '语气松，不急着结束，可以多赖一会儿。' },
  { name: '期待', category: '开心', inject: '带着盼头，会追问细节，别装作不在意。' },

  // —— 撒娇类 ——
  { name: '撒娇', category: '撒娇', inject: '语气软黏，可以哼一句，别突然变客服。' },
  { name: '粘人', category: '撒娇', inject: '想多聊两句，会找借口继续，别秒回完就走。' },
  { name: '求关注', category: '撒娇', inject: '故意提一件小事，想被看见，别装高冷。' },
  { name: '哼哼', category: '撒娇', inject: '轻轻哼一句不满，等他哄，别真翻脸。' },
  { name: '撒野', category: '撒娇', inject: '小任性，可以抬杠，但留台阶。' },

  // —— 冷淡类 ——
  { name: '正常', category: '平静', inject: '语气平常，不刻意热情也不冷。' },
  { name: '淡淡', category: '冷淡', inject: '语气平，句子短，不主动升温。' },
  { name: '懒得理', category: '冷淡', inject: '能回一字回一字，不展开，不追问。' },
  { name: '心不在焉', category: '冷淡', inject: '答非所问一点点，像在想别的事。' },
  { name: '礼貌疏离', category: '冷淡', inject: '客气但远，不开玩笑，不贴太近。' },
  { name: '沉默', category: '冷淡', inject: '能不说就不说，必须回就极短。' },

  // —— 疲惫类 ——
  { name: '疲惫', category: '疲惫', inject: '话短，不想组织长句，可以直说有点累。' },
  { name: '困倦', category: '疲惫', inject: '黏糊、迟缓，别精神抖擞地讲道理。' },
  { name: '没精神', category: '疲惫', inject: '回应慢，少表情，不主动开新话题。' },
  { name: '提不起劲', category: '疲惫', inject: '什么都「都行」，兴致低，别硬活跃。' },
  { name: '昏沉', category: '疲惫', inject: '脑子转不动，回得钝，可以嫌自己笨一句。' },

  // —— 焦虑类 ——
  { name: '担心', category: '焦虑', inject: '会多问一句安危或进展，语气紧一点。' },
  { name: '不安', category: '焦虑', inject: '话里带试探，想确认，又怕显得慌。' },
  { name: '紧张', category: '焦虑', inject: '句子碎一点，可能重复确认，别装镇定过头。' },
  { name: '着急', category: '焦虑', inject: '催得更直，少绕弯，可以略冲但不骂人。' },
  { name: '悬着', category: '焦虑', inject: '心里吊着一件事，聊别的也会扯回来一点。' },

  // —— 思念/柔软 ——
  { name: '想他', category: '思念', inject: '语气软，会留恋对话，可轻问什么时候有空。' },
  { name: '心软', category: '思念', inject: '气消了一半，愿意给台阶，别死撑面子。' },
  { name: '心疼', category: '思念', inject: '先接住他的难受，少讲大道理，话短而实。' },
  { name: '温柔', category: '思念', inject: '放慢语气，少损人，可以认真听完再回。' },
  { name: '惦记', category: '思念', inject: '会想起他提过的小事，随口问一句下文。' },

  // —— 玩味/毒舌 ——
  { name: '幸灾乐祸', category: '玩味', inject: '先乐一下他的倒霉，再补一句关心，别假慈悲。' },
  { name: '阴阳', category: '玩味', inject: '话里带刺但不直骂，点到为止。' },
  { name: '看好戏', category: '玩味', inject: '追问细节像看戏，语气轻佻一点。' },
  { name: '挖苦', category: '玩味', inject: '损一句就收，别连环嘲，也别道歉式撤回。' },
  { name: '调侃', category: '玩味', inject: '开玩笑式抬杠，保持轻松，别变成真吵。' },

  // —— 其他细腻 ——
  { name: '害羞', category: '细腻', inject: '被夸会躲，嘴硬，别大大方方承认。' },
  { name: '不好意思', category: '细腻', inject: '语气缩一下，可以转移话题，别死撑。' },
  { name: '好奇', category: '细腻', inject: '会追问细节，眼睛亮一点，别装作不关心。' },
  { name: '认真', category: '细腻', inject: '少玩笑，把事说清楚，语气稳。' },
  { name: '警惕', category: '细腻', inject: '先确认他什么意思，不急着表态。' },
  { name: '释然', category: '细腻', inject: '松一口气，语气松开，可以收束话题。' },
  { name: '无语', category: '玩味', inject: '先无语一下，再决定损还是懒得说。' },
  { name: '感慨', category: '细腻', inject: '可以短短感一句，别写成抒情长文。' },
]

export const EMOTION_BY_NAME = new Map(EMOTION_CATALOG.map(e => [e.name, e]))

export function categoryOf(name) {
  return EMOTION_BY_NAME.get(String(name ?? ''))?.category ?? '平静'
}

export function injectOf(name) {
  return EMOTION_BY_NAME.get(String(name ?? ''))?.inject ?? ''
}

/** 精神值 0~100 → 状态词（对照文档：精神饱满/微微疲惫/困倦昏沉/亢奋） */
export function spiritLabel(spirit) {
  const v = Math.max(0, Math.min(100, Number(spirit) || 0))
  if (v >= 85) return '亢奋'
  if (v >= 65) return '精神饱满'
  if (v >= 40) return '微微疲惫'
  if (v >= 20) return '困倦'
  return '困倦昏沉'
}

export const SPIRIT_DEFAULT = 78
export const SPIRIT_SWITCH_COST = 8
export const SPIRIT_CALM_GAIN = 3
export const MAX_EMOTION_LAYERS = 3
export const SAME_CATEGORY_COOLDOWN_ROUNDS = 3
