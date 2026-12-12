/**
 * 情感分析引擎（本地运算）
 *
 * 设计原则：
 *  1. 全本地、零上传 —— 聊天内容只在内存里跑一遍，不出设备；
 *  2. 可解释 —— 每个维度都由可数的语言特征推出，结论能回溯到具体原话；
 *  3. 有边界 —— 输出是「倾向推测」，不做人格诊断、不做承诺。
 *
 * 打分链路：
 *   文本 → 词法极性（含否定/程度修正）→ 6 个维度 → 距离折扣 → 加权 → 置信收缩 → 档位
 */

const L = require('./lexicon')
const { parseChat } = require('./parser')

const SESSION_GAP = 45 * 60 * 1000
// 「主动开启」按更大的时间跨度判断：隔了 6 小时以上还回来找你，才算发起
const INIT_GAP = 6 * 3600 * 1000

/* 维度权重：关心与行为投入是最难伪装的信号，给最高权重；暧昧是强信号但不是必需 */
const WEIGHTS = {
  initiative: 0.18,
  investment: 0.2,
  warmth: 0.14,
  care: 0.24,
  flirt: 0.13,
  future: 0.11
}

/* 最终校准：把加权分（0-100）映射到体验分，用 S 曲线压住两端 */
const CALIB = { pivot: 42, k: 15.5 }

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function clamp(v, lo, hi) {
  if (isNaN(v)) return lo
  return Math.max(lo, Math.min(hi, v))
}

function round(v) {
  return Math.round(v)
}

function countIn(text, word) {
  let c = 0
  let i = 0
  while (i <= text.length) {
    const p = text.indexOf(word, i)
    if (p === -1) break
    c += 1
    i = p + word.length
  }
  return c
}

function countWords(text, words) {
  let total = 0
  for (let i = 0; i < words.length; i += 1) {
    if (text.indexOf(words[i]) === -1) continue
    total += countIn(text, words[i])
  }
  return total
}

/**
 * 带「否定 + 程度副词」修正的词表扫描。
 * 「不喜欢」会被判成负向，「很喜欢」会被放大，「有点想」会被削弱。
 */
function scanAffect(text, words, sign) {
  let score = 0
  let first = ''
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i]
    let from = 0
    while (from <= text.length) {
      const p = text.indexOf(w, from)
      if (p === -1) break
      from = p + w.length

      const before = text.slice(Math.max(0, p - 3), p)
      let v = 1

      // 否定词只作用于紧跟在它后面的那个词（允许中间夹一个程度副词，
      // 例如「不太」「没那么」「不怎么」）。原来「3 字窗口里出现否定词就翻转」
      // 会让「你别嫌弃哈哈」把 哈哈 判成负面，把正常的玩笑话打成零温度。
      let negated = false
      for (let k = 0; k < L.NEGATORS.length; k += 1) {
        const nw = L.NEGATORS[k]
        const at = before.indexOf(nw)
        if (at < 0) continue
        const after = before.slice(at + nw.length)
        if (after.length <= 1 || /^[太很怎那多够是样么]/.test(after)) {
          negated = true
          break
        }
      }
      if (negated) {
        v = -0.9
      } else {
        for (let k = 0; k < L.INTENSIFIERS.length; k += 1) {
          if (before.indexOf(L.INTENSIFIERS[k][0]) >= 0) {
            v *= L.INTENSIFIERS[k][1]
            break
          }
        }
        for (let k = 0; k < L.WEAKENERS.length; k += 1) {
          if (before.indexOf(L.WEAKENERS[k][0]) >= 0) {
            v *= L.WEAKENERS[k][1]
            break
          }
        }
      }

      score += v * sign
      if (!first && sign > 0 && !negated) first = w
    }
  }
  return { score: score, first: first }
}

function firstWord(text, words) {
  for (let i = 0; i < words.length; i += 1) {
    if (text.indexOf(words[i]) >= 0) return words[i]
  }
  return ''
}

/** 表情的极性计数（emoji 与微信文字表情分开看） */
function countEmojiPolarity(text) {
  let pos = 0
  let neg = 0
  const bracket = text.match(L.BRACKET_EMOJI) || []
  for (let i = 0; i < bracket.length; i += 1) {
    const name = bracket[i].replace(/[\[\]]/g, '')
    if (L.BRACKET_POS.indexOf(name) >= 0) pos += 1
    else if (L.BRACKET_NEG.indexOf(name) >= 0) neg += 1
  }
  const real = text.match(L.REAL_EMOJI) || []
  for (let i = 0; i < real.length; i += 1) {
    if (L.EMOJI_POS.indexOf(real[i]) >= 0) pos += 1
    else if (L.EMOJI_NEG.indexOf(real[i]) >= 0) neg += 1
  }
  return { pos: pos, neg: neg, total: bracket.length + real.length }
}

/** 平滑比率：给极小的先验，避免零命中被抬到中段，也避免一条消息就拉满 */
function rate(hits, n) {
  return (hits + 0.08) / (n + 2.5)
}

/** 饱和曲线：把无上界的密度压到 0-100，小值区更敏感、大值区收敛 */
function saturate(base, span, x, k) {
  const kk = k || 1
  // x 只允许非负：被否定的「正向词」会让密度算成负数，
  // 一旦喂进指数就会把分数压到 base 以下（例如「别嫌弃」把情绪温度打到 2 分）
  const xx = x > 0 ? x : 0
  return base + span * (1 - Math.exp(-kk * xx))
}

/** 截取包含某个词的一句话，用于「原话证据」 */
function snippet(text, word, width) {
  const w = width || 26
  if (!text) return ''
  let idx = word ? text.indexOf(word) : 0
  if (idx < 0) idx = 0
  let start = Math.max(0, idx - Math.floor(w / 3))
  let end = Math.min(text.length, start + w)
  start = Math.max(0, end - w)
  let out = text.slice(start, end).replace(/\n+/g, ' ')
  out = out.trim()
  if (end < text.length) out += '…'
  return out
}

function isNightHour(h) {
  return h >= L.NIGHT_START || h < L.NIGHT_END
}

function median(arr) {
  if (!arr.length) return null
  const a = arr.slice().sort((x, y) => x - y)
  const mid = Math.floor(a.length / 2)
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

/* ------------------------------------------------------------------ */
/* 单方聚合                                                            */
/* ------------------------------------------------------------------ */

function aggregate(msgs, opts) {
  const useClock = opts && opts.useClock
  const agg = {
    n: msgs.length,
    chars: 0,
    pos: 0,
    neg: 0,
    emojiPos: 0,
    emojiNeg: 0,
    emoji: 0,
    laugh: 0,
    exclaim: 0,
    question: 0,
    particle: 0,
    care: 0,
    flirt: 0,
    future: 0,
    deep: 0,
    effort: 0,
    formal: 0,
    long: 0,
    tiny: 0,
    night: 0,
    sample: {}
  }
  const textAll = []

  for (let i = 0; i < msgs.length; i += 1) {
    const m = msgs[i]
    const t = String(m.text || '')
    textAll.push(t)
    agg.chars += t.length

    const emo = countEmojiPolarity(t)
    agg.emojiPos += emo.pos
    agg.emojiNeg += emo.neg
    agg.emoji += emo.total

    const posScan = scanAffect(t, L.POSITIVE, 1)
    const negScan = scanAffect(t, L.COLD, -1)
    agg.pos += posScan.score + emo.pos * 0.8
    agg.neg += -negScan.score + emo.neg * 0.8

    agg.laugh += countWords(t, L.LAUGH)
    agg.exclaim += countIn(t, '！') + countIn(t, '!')
    agg.question += countWords(t, L.QUESTION_WORDS)
    agg.particle += countWords(t, L.PARTICLE)
    agg.care += countWords(t, L.CARE)
    // 单条消息内的信号按「事件」计，不按「词」计：
    // 一句「路过我们以前常去的那家店」同时命中 以前/常去，算成两次自我暴露会把
    // 一条长消息炸成满格亲密感。同一条消息里最多算 1 次暴露、2 次暧昧 / 邀约。
    agg.flirt += Math.min(2, countWords(t, L.FLIRT))
    agg.future += Math.min(2, countWords(t, L.FUTURE))
    agg.deep += Math.min(2, countWords(t, L.DEEP))
    agg.effort += countWords(t, L.EFFORT)
    agg.formal += countWords(t, L.FORMAL)

    if (t.length >= 28) agg.long += 1
    if (t.length <= 2) agg.tiny += 1

    let hour = null
    if (useClock && typeof m.clock === 'number') {
      hour = Math.floor(m.clock / 60)
    } else if (m.ts) {
      hour = new Date(m.ts).getHours()
    }
    if (hour !== null && isNightHour(hour)) {
      agg.night += 1
      if (!agg.nightSample) agg.nightSample = t
    }

    // 记录每个维度第一次命中的原话，用于结果页引用
    const pairs = [
      ['care', L.CARE],
      ['flirt', L.FLIRT],
      ['future', L.FUTURE],
      ['deep', L.DEEP],
      ['effort', L.EFFORT],
      ['cold', L.COLD]
    ]
    for (let k = 0; k < pairs.length; k += 1) {
      const key = pairs[k][0]
      if (agg.sample[key]) continue
      const word = firstWord(t, pairs[k][1])
      if (word) agg.sample[key] = { word: word, text: t }
    }
    if (!agg.sample.positive && posScan.first) {
      agg.sample.positive = { word: posScan.first, text: t }
    }
  }

  agg.textAll = textAll
  agg.avgLen = agg.n ? agg.chars / agg.n : 0
  agg.longRatio = agg.n ? agg.long / agg.n : 0
  agg.tinyRatio = agg.n ? agg.tiny / agg.n : 0
  agg.nightRatio = agg.n ? agg.night / agg.n : 0
  return agg
}

/* ------------------------------------------------------------------ */
/* 会话结构                                                            */
/* ------------------------------------------------------------------ */

/**
 * 「哦」「不用」「好的」这类低信息接话，即使隔了很久也不算 TA 主动开启话题。
 * 典型案例：昨晚我说「明天给你带粥」，第二天早上 TA 回一句「不用」——
 * 时间上是新会话，语义上只是隔夜的回复，算成主动开启会把冷淡聊成有戏。
 */
function isLowInfoOpen(text) {
  const t = String(text || '').trim()
  if (!t) return true
  if (t.length <= 3 && /^[嗯哦噢喔啊哈呃唉哎]+[的了吧啊呀哟]*$/.test(t)) return true
  if (t.length <= 8 && /^(不用|不用了|不必|算了|没事|没有|没什么|不用谢|不客气|知道了|收到|好的)/.test(t)) {
    return true
  }
  return false
}

function sessionInfo(messages, hasDate) {
  const info = {
    count: 0,
    taOpen: 0,
    meOpen: 0,
    taLowInfoOpen: 0,
    taOpenRate: null,
    taLatencies: [],
    meLatencies: [],
    lastOpenWho: null
  }
  if (!messages.length) return info
  // 没有时间信息就不猜「谁先开口」，交给提问占比之类的替代指标
  if (!hasDate) return info

  let prevTs = null
  let prevWho = null
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]
    const ts = m.ts
    const isNew = prevTs === null || (ts && ts - prevTs > INIT_GAP)
    if (isNew) {
      info.count += 1
      if (m.who === 'ta') {
        if (prevWho === 'me' && isLowInfoOpen(m.text)) info.taLowInfoOpen += 1
        else info.taOpen += 1
      } else {
        info.meOpen += 1
      }
      info.lastOpenWho = m.who
    } else if (ts && messages[i - 1].ts) {
      const gap = ts - messages[i - 1].ts
      const prev = messages[i - 1]
      if (gap >= 0 && gap < 12 * 3600 * 1000 && prev.who !== m.who) {
        // 只统计「对方说完我回」和「我说完对方回」的间隔
        if (m.who === 'ta') info.taLatencies.push(gap)
        else info.meLatencies.push(gap)
      }
    }
    if (ts) prevTs = ts
    prevWho = m.who
  }
  info.taOpenRate = info.count ? info.taOpen / info.count : null
  return info
}

/* ------------------------------------------------------------------ */
/* 打分                                                                */
/* ------------------------------------------------------------------ */

function scoreAll(ctx) {
  const { ta, me, hasBoth, session } = ctx
  const n = ta.n || 1
  const scores = {}

  // 情绪温度：情绪表达的浓度（含负向情绪的倾诉，正负由极性另行计分）
  const xWarm =
    (ta.pos / n) * 2.0 +
    (ta.laugh / n) * 1.5 +
    (ta.exclaim / n) * 0.8 +
    (ta.particle / n) * 0.4 +
    (ta.deep / n) * 1.8
  scores.warmth = clamp(saturate(6, 94, xWarm, 0.9), 0, 100)

  // 关心浓度：照料语言 + 行为投入（带伞、接送、请吃饭这类）
  const xCare = rate(ta.care, n) * 5.0 + rate(ta.effort, n) * 4.2 + rate(ta.deep, n) * 0.6
  scores.care = clamp(saturate(4, 96, xCare, 1.0), 0, 100)

  // 暧昧试探：亲近语言 + 深夜 + 自我暴露（亲密感的三种典型载体）
  // 深夜本身不算暧昧——配上情绪或自我暴露才算，否则「凌晨回你一句『累』」也会被当成心动
  const engageGate = ta.flirt + ta.deep + ta.pos > 0.4 ? 1 : 0.25
  const xFlirt = rate(ta.flirt, n) * 7 + ta.nightRatio * 1.1 * engageGate + rate(ta.deep, n) * 3.0
  scores.flirt = clamp(saturate(3, 97, xFlirt, 1.0), 0, 100)

  // 未来指向
  const xFuture = rate(ta.future, n) * 7
  scores.future = clamp(saturate(3, 97, xFuture, 1.0), 0, 100)

  const taShare = ta.n / Math.max(1, ta.n + me.n)
  const qTotal = ta.question + me.question
  const taQShare = qTotal > 0 ? ta.question / qTotal : 0.5

  if (hasBoth) {
    if (session.taOpenRate !== null) {
      scores.initiative = clamp((0.45 * session.taOpenRate + 0.35 * taShare + 0.2 * taQShare) * 100, 0, 100)
    } else {
      scores.initiative = clamp((0.6 * taShare + 0.4 * taQShare) * 100, 0, 100)
    }
  } else {
    scores.initiative = null
  }

  // 说明：这里曾试过「私人词命中 ≤1 就压低主动性」，用意是压住同事对接这类
  // 事务性对话的结构分。但真实的拉扯型对话往往一个词典词都不命中，会被误判成
  // 事务性（push_pull 就从 39 掉到 33），代价大于收益，因此不参与打分。

  if (hasBoth && me.avgLen > 0 && ta.avgLen > 0) {
    const r = ta.avgLen / me.avgLen
    const lenScore = clamp(50 + (r - 1) * 45, 0, 100)
    const longScore = clamp(ta.longRatio * 160, 0, 100)

    // 回复速度：TA 的回话间隔 vs 我的回话间隔，越快越说明在意
    let delayScore = null
    const taDelay = median(session.taLatencies)
    const meDelay = median(session.meLatencies)
    if (taDelay !== null && meDelay !== null) {
      const ratio = Math.max(0.08, (taDelay + 60000) / (meDelay + 60000))
      delayScore = clamp(50 - 35 * (Math.log(ratio) / Math.LN2), 5, 95)
    }

    // 连发：你没回的时候对方又追了一条，是很强的投入信号
    const doubleCount = ctx.doubleCount || 0
    const doubleScore = clamp((doubleCount / Math.max(1, ta.n)) * 180, 0, 100)

    if (delayScore === null) {
      scores.investment = clamp(lenScore * 0.62 + longScore * 0.24 + doubleScore * 0.14, 0, 100)
    } else {
      scores.investment = clamp(
        lenScore * 0.4 + longScore * 0.2 + delayScore * 0.25 + doubleScore * 0.15,
        0,
        100
      )
    }
  } else {
    scores.investment = null
  }

  // 关系距离：敬语与服务话术是「我们只是办事关系」的最强标记
  const formalRate = rate(ta.formal, n)
  const distance = clamp(formalRate * 2.2, 0, 1)

  // 冷信号惩罚：按样本量缩放，短对话里的「再说吧」反而更应该被当真
  const coldRate = ta.neg / (n + 4)
  let penalty = 0
  penalty += Math.min(12, Math.max(0, ta.neg / n - 0.06) * 120) * (n / (n + 1))
  if (hasBoth) {
    penalty += Math.min(6, Math.max(0, ta.tinyRatio - 0.3) * 40)
  }

  let sum = 0
  let wsum = 0
  let structure = 0
  let content = 0
  Object.keys(WEIGHTS).forEach((key) => {
    const v = scores[key]
    if (v === null || v === undefined) return
    const w = WEIGHTS[key]
    // 距离感只削弱「结构热度」，不会抹掉真实的情感表达
    const isStructure = key === 'initiative' || key === 'investment'
    const adj = isStructure ? 1 - 0.62 * distance : 1 - 0.5 * distance
    const weighted = v * w * adj
    sum += weighted
    wsum += w
    if (isStructure) structure += weighted
    else content += weighted
  })

  const base = wsum > 0 ? sum / wsum : 45
  let composite = base - penalty

  // 深夜 + 自我暴露同时出现，是关系跃迁的典型组合，单看任一维度都会低估
  if (ta.night >= 2 && ta.deep >= 2) {
    composite += 8
  }
  composite = clamp(composite, 0, 100)
  const total = clamp(100 / (1 + Math.exp(-(composite - CALIB.pivot) / CALIB.k)), 2, 98)

  return {
    scores: scores,
    total: total,
    penalty: penalty,
    composite: composite,
    distance: distance,
    coldRate: coldRate,
    structure: structure,
    content: content
  }
}

const TIERS = [
  {
    min: 84,
    label: '心跳同频',
    desc: '对方在这段对话里的在意是持续的：会主动起话、会接住细节、也愿意把时间花在你身上。',
    color: '#e8405f'
  },
  {
    min: 71,
    label: '明显在意',
    desc: '好感已经能被观察到，尤其是回应速度和情绪浓度。差的往往是「说出来」的那一步。',
    color: '#f2566f'
  },
  {
    min: 57,
    label: '好感萌芽',
    desc: '有明显的正面信号，但还不稳定。这个阶段的推进靠具体的事，而不是靠更频繁的聊天。',
    color: '#f4713f'
  },
  {
    min: 43,
    label: '友好观望',
    desc: '对方是愿意聊的，但还停留在「舒服的熟人」区间，没有为你打破自己的节奏。',
    color: '#d9924a'
  },
  {
    min: 28,
    label: '礼貌保持',
    desc: '回应偏功能性和礼貌，情绪投入有限。此时的推进容易变成单方面加码。',
    color: '#9c8b8b'
  },
  {
    min: -1,
    label: '客套疏离',
    desc: '对话以信息交换为主，几乎看不到情绪和好奇。先把关系从「有事说事」挪出来。',
    color: '#8b7f7f'
  }
]

function pickTier(score) {
  for (let i = 0; i < TIERS.length; i += 1) {
    if (score >= TIERS[i].min) {
      return { index: i, label: TIERS[i].label, desc: TIERS[i].desc, color: TIERS[i].color }
    }
  }
  const last = TIERS[TIERS.length - 1]
  return { index: TIERS.length - 1, label: last.label, desc: last.desc, color: last.color }
}

/* ------------------------------------------------------------------ */
/* 证据（信号）                                                        */
/* ------------------------------------------------------------------ */

function buildSignals(ctx) {
  const { ta, me, hasBoth, session, scores } = ctx
  const out = []

  function push(tone, title, quote, note, weight) {
    out.push({ tone: tone, title: title, quote: quote || '', note: note, w: weight })
  }

  if (ta.sample.flirt) {
    push(
      'pos',
      '出现了明确的亲近试探',
      snippet(ta.sample.flirt.text, ta.sample.flirt.word, 26),
      '「' + ta.sample.flirt.word + '」这类词出现在对方嘴里，通常意味着 TA 已经在测试边界。',
      95
    )
  }
  if (ta.sample.effort) {
    push(
      'pos',
      '愿意为这件事花力气',
      snippet(ta.sample.effort.text, ta.sample.effort.word, 26),
      '「' + ta.sample.effort.word + '」是行为投入，比一句「下次约」重得多——嘴上说说的成本几乎为零。',
      92
    )
  }
  if (ta.sample.care) {
    push(
      'pos',
      '会照看你的状态',
      snippet(ta.sample.care.text, ta.sample.care.word, 26),
      '关心你的作息、身体或情绪，是把注意力放在你身上的直接证据。',
      85
    )
  }
  if (ta.sample.future) {
    push(
      'pos',
      '话题里留了「下次」',
      snippet(ta.sample.future.text, ta.sample.future.word, 26),
      '愿意把对话延伸到未来，说明 TA 默认你们还会有后续。',
      80
    )
  }
  if (ta.night >= 2) {
    push(
      'pos',
      '深夜还在回你',
      snippet(ta.nightSample || '', '', 24),
      '22 点后仍在聊，等于对方愿意为你让出一部分休息时间，这是最贵的一种投入。',
      78
    )
  }
  if (ta.deep >= 2) {
    push(
      'pos',
      '愿意交出私人的部分',
      snippet(ta.sample.deep ? ta.sample.deep.text : '', ta.sample.deep ? ta.sample.deep.word : '', 26),
      '聊到家庭、压力或过去的伤口，是关系里最难伪造的一步：自我暴露只会发生在觉得安全的人面前。',
      82
    )
  }
  if (ta.longRatio >= 0.28) {
    push(
      'pos',
      '愿意说长句',
      snippet(ta.textAll.find((t) => t.length >= 28) || '', '', 26),
      Math.round(ta.longRatio * 100) + '% 的消息超过 28 字，说明 TA 在认真组织表达，而不是敷衍应答。',
      70
    )
  }
  if (hasBoth && scores.investment !== null && scores.investment >= 72) {
    push(
      'pos',
      '投入比你还重',
      '',
      '对方的平均消息长度是你 ' + (ta.avgLen / Math.max(1, me.avgLen)).toFixed(1) + ' 倍，这在聊天里是很难伪装的信号。',
      74
    )
  }

  // ---- 负向 ----
  if (ta.sample.cold) {
    push(
      'neg',
      '有收口的措辞',
      snippet(ta.sample.cold.text, ta.sample.cold.word, 22),
      '「' + ta.sample.cold.word + '」把话题关上的成本很低，出现的次数值得留意。',
      72
    )
  }
  if (hasBoth && ta.tinyRatio >= 0.35) {
    push(
      'neg',
      '短回复占比偏高',
      '',
      Math.round(ta.tinyRatio * 100) + '% 的消息在两个字以内，回应更像是「保持在线」而不是「参与对话」。',
      68
    )
  }
  if (hasBoth && me.avgLen > 0 && ta.avgLen / me.avgLen < 0.62) {
    push(
      'neg',
      '信息量不对等',
      '',
      '你平均 ' + Math.round(me.avgLen) + ' 字，TA 平均 ' + Math.round(ta.avgLen) + ' 字。长期单向输出会消耗主动权。',
      66
    )
  }
  if (session.taLatencies.length >= 3) {
    const med = median(session.taLatencies)
    if (med !== null && med > 90 * 60 * 1000) {
      push(
        'neg',
        '回复节奏偏慢',
        '',
        'TA 回复你的中位间隔约 ' + Math.round(med / 60000) + ' 分钟。这不是拒绝，但说明你不在 TA 的优先队列前排。',
        60
      )
    }
  }
  if (hasBoth && scores.initiative !== null && scores.initiative < 40) {
    push(
      'neg',
      '大多是你先开口',
      '',
      '会话里由 TA 主动开启的比例只有 ' + Math.round((session.taOpenRate || 0) * 100) + '%。',
      64
    )
  }
  if (ctx.distance > 0.5) {
    push(
      'neg',
      '全程在用「您」',
      snippet(ta.textAll[0] || '', '', 22),
      '敬语和「为您…」这类话术说明对方在维持一个明确的角色边界，不是在和你相处。',
      70
    )
  }
  if (scores.warmth < 38 && scores.flirt < 25) {
    push(
      'neg',
      '情绪浓度偏低',
      '',
      '整段对话几乎没有情绪词、表情或玩笑，更像工作沟通。',
      55
    )
  }

  out.sort((a, b) => b.w - a.w)
  const pos = out.filter((s) => s.tone === 'pos').slice(0, 4)
  const neg = out.filter((s) => s.tone === 'neg').slice(0, 3)

  if (pos.length === 0) {
    pos.push({
      tone: 'pos',
      title: '暂未捕捉到明显正面信号',
      quote: '',
      note: '这段样本里没有出现亲近、关心或邀约类的表达。样本太少时也可能是原因。',
      w: 0
    })
  }
  if (neg.length === 0) {
    neg.push({
      tone: 'neg',
      title: '没有发现明显负面信号',
      quote: '',
      note: '冷词、敷衍和失衡都没有出现，至少说明 TA 和你聊天是舒服的。',
      w: 0
    })
  }
  return { positive: pos, negative: neg }
}

/* ------------------------------------------------------------------ */
/* 建议                                                                */
/* ------------------------------------------------------------------ */

function buildAdvice(ctx) {
  const { scores, total, ta, me } = ctx
  const rules = []

  function add(cond, w, title, detail) {
    if (cond) rules.push({ w: w, title: title, detail: detail })
  }

  const iWriteMore = me && me.avgLen >= ta.avgLen * 1.15
  const taWritesMore = me && ta.avgLen >= me.avgLen * 1.15

  add(
    scores.initiative !== null && scores.initiative < 45,
    90,
    '把主动权还回去一半',
    '这段对话里你先开口的次数更多。下次别急着补最后一句，留一段空白，看 TA 会不会把话接回来——愿意主动找话题的人，才是真的在往里走。'
  )

  add(
    scores.investment !== null && scores.investment < 45 && iWriteMore,
    85,
    '缩短单条长度，换成一个提问',
    '你一条说三行，TA 常常回一句。信息量不对等会带来压力。把长段落拆成一个问题，只问一个，让对话变回「来回」而不是「汇报」。'
  )

  add(
    scores.investment !== null && scores.investment < 45 && taWritesMore,
    76,
    '让 TA 愿意多说的那部分，你也接一点',
    '这几段里 TA 明显比你更愿意展开，而你常常只回一句。多给一点具体信息——你的感受、细节、后续，对话的重量是靠双向撑起来的。'
  )

  add(
    scores.care >= 58 && scores.flirt < 42,
    82,
    '你在 TA 那里是「安全区」',
    'TA 会关心你、照顾你的状态，但还没出现试探性的亲近。安全区离心动只差一点「不确定」：偶尔没空一次、偶尔有点自己的事，反而会让 TA 开始留意。'
  )

  add(
    scores.flirt >= 52 && scores.future < 45,
    80,
    '气氛够了，缺一个落地的邀约',
    '暧昧信号已经出现，但对话还停在屏幕里。给一个具体到时间地点的小邀约，二选一的问法最容易得到答复。'
  )

  add(
    scores.future >= 52,
    78,
    '接住 TA 递过来的台阶',
    'TA 已经在话里留了「下次」「有空」的口子。别只回「好啊」，直接把口子变成约定：「那周六下午？」'
  )

  add(
    scores.warmth < 42,
    72,
    '先让气氛松下来',
    '对话偏「办事模式」。加一点无关紧要的分享——今天遇到的一件小事、一句吐槽，情绪先流动起来，好感才有地方长。'
  )

  add(
    ta.deep === 0 && total >= 50,
    68,
    '找机会往深处聊一次',
    '现在的话题还停在表层。自我暴露是升温最快的方式：先讲一点你自己的（童年、最近的压力），对方才敢交出对等的部分。'
  )

  add(
    total < 46,
    74,
    '先降低频率，重建好奇',
    '现在的热度不足以支撑高频联系。把节奏放慢，让 TA 有一次「你怎么没来」的察觉，比继续加码更有效。'
  )

  rules.sort((a, b) => b.w - a.w)
  const picked = rules.slice(0, 3)
  while (picked.length < 3) {
    const fillers = [
      {
        title: '保持现在的节奏',
        detail: '互动是健康的，不需要额外加码。让关系在日常里自然生长，比刻意推进更稳。'
      },
      {
        title: '记住 TA 说过的细节',
        detail: '下次提一句 TA 上次随口说的事，被记住的感觉比赞美更有穿透力。'
      },
      {
        title: '给对话一个轻收尾',
        detail: '在情绪最高处主动结束一次（「我先去忙，晚点聊」），留一个未完成感，TA 更可能主动回来。'
      }
    ]
    picked.push(fillers[picked.length % fillers.length])
  }
  return picked
}

function buildTips(ctx) {
  const { ta } = ctx
  const last = ta.textAll.length ? ta.textAll[ta.textAll.length - 1] : ''
  const snip = last ? last.replace(/\n+/g, ' ').slice(0, 16) : ''
  const tips = []

  if (snip) {
    tips.push('顺着 TA 上一句「' + snip + '」再挖一层：「那你当时是怎么想的？」细节比夸奖更容易让人愿意继续讲。')
  } else {
    tips.push('从 TA 最近提过的一件小事开口，比「在干嘛」更容易得到真实的回复。')
  }

  tips.push('把「你在干嘛」换成「刚看到个东西想到你」+ 一句具体描述。联系需要一个理由，而不是一个问候。')

  if (ctx.scores.future >= 52) {
    tips.push('邀约用二选一：「周五晚上还是周六下午？」开放式提问容易得到「再看吧」。')
  } else if (ctx.scores.flirt >= 52) {
    tips.push('在气氛最好的那一句之后停两小时再回。节奏感本身就是一种暧昧。')
  } else {
    tips.push('分享一件今天真实发生的小事，结尾不带问题。让对方有主动追问的空间。')
  }
  return tips
}

/* ------------------------------------------------------------------ */
/* 数据速览                                                            */
/* ------------------------------------------------------------------ */

function formatSpan(messages) {
  const stamps = messages.map((m) => m.ts).filter((t) => !!t)
  if (stamps.length < 2) return ''
  const min = Math.min.apply(null, stamps)
  const max = Math.max.apply(null, stamps)
  const days = Math.max(1, Math.round((max - min) / (24 * 3600 * 1000)) + 1)
  return days + ' 天'
}

/* ------------------------------------------------------------------ */
/* 主入口                                                              */
/* ------------------------------------------------------------------ */

function analyze(input) {
  const parsed = parseChat(input.raw, input.targetName)
  const messages = parsed.messages

  if (!messages.length) {
    return { ok: false, reason: 'empty' }
  }

  const hasBoth = parsed.mode === 'thread'
  let taMsgs = messages.filter((m) => m.who === 'ta')
  let meMsgs = messages.filter((m) => m.who === 'me')

  // 「整体语气」模式：把整段话拆成句子后，按单方样本处理
  if (parsed.mode === 'flat' || parsed.mode === 'single') {
    const flatSentences = String(input.raw || '')
      .split(/[。！？!?\n~～]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
      .map((s) => ({ who: 'ta', text: s, ts: null, clock: null }))
    taMsgs = flatSentences.length ? flatSentences : messages
    meMsgs = []
  }

  const useClock = !parsed.hasDate
  const ta = aggregate(taMsgs, { useClock: useClock })
  const me = aggregate(meMsgs, { useClock: useClock })

  if (ta.n === 0 && me.n > 0) {
    return { ok: false, reason: 'empty' }
  }

  // 连发：TA 在自己上一条之后紧接着又发，说明没等到回复也要继续说
  let doubleCount = 0
  let prevWasTa = false
  for (let i = 0; i < messages.length; i += 1) {
    const cur = messages[i].who === 'ta'
    if (cur && prevWasTa) doubleCount += 1
    prevWasTa = cur
  }

  const session = sessionInfo(messages, parsed.hasDate)
  const ctx = {
    ta: ta,
    me: me,
    hasBoth: hasBoth,
    session: session,
    doubleCount: doubleCount,
    scores: null,
    total: 0,
    distance: 0
  }

  const scored = scoreAll(ctx)
  ctx.scores = scored.scores
  ctx.total = scored.total
  ctx.distance = scored.distance
  const tier = pickTier(scored.total)

  // 置信度：数据量 + 是否识别双方 + 是否有时间
  let conf = 0.32
  conf += Math.min(0.3, (ta.n / 90) * 0.3)
  if (hasBoth) conf += 0.16
  if (parsed.hasDate) conf += 0.12
  conf += Math.min(0.08, ta.chars / 2600 * 0.08)
  conf = clamp(Math.round(conf * 100), 28, 94)

  // 样本极少时只把「高分」往下压：三句话不足以证明 90 分，但足以证明冷淡
  const shrinkFactor = ta.n >= 6 ? 1 : 0.55 + 0.09 * ta.n
  const shrunk = scored.total > 55 ? 55 + (scored.total - 55) * shrinkFactor : scored.total
  // 证据上限：分数是「持续在意的证据量」，四条消息撑不起 80 分以上。
  // 每条对方的真实消息大约能支撑 6.5 分，加上 46 分的底，构成可解释的天花板。
  const evidenceCap = ta.n > 0 ? 46 + 6.5 * ta.n : 98
  const finalScore = clamp(Math.round(Math.min(shrunk, evidenceCap)), 2, 98)
  const finalTier = pickTier(finalScore)

  const signals = buildSignals(ctx)
  const advice = buildAdvice(ctx)
  const tips = buildTips(ctx)

  const dims = [
    { key: 'initiative', name: '主动性', score: scored.scores.initiative },
    { key: 'investment', name: '投入度', score: scored.scores.investment },
    { key: 'warmth', name: '情绪温度', score: round(scored.scores.warmth) },
    { key: 'care', name: '关心浓度', score: round(scored.scores.care) },
    { key: 'flirt', name: '暧昧试探', score: round(scored.scores.flirt) },
    { key: 'future', name: '未来指向', score: round(scored.scores.future) }
  ].map((d) => ({
    key: d.key,
    name: d.name,
    score: d.score === null || d.score === undefined ? null : round(clamp(d.score, 0, 100)),
    available: d.score !== null && d.score !== undefined
  }))

  const taShare = ta.n + me.n > 0 ? ta.n / (ta.n + me.n) : 0.5

  return {
    ok: true,
    total: finalScore,
    tier: finalTier,
    confidence: conf,
    dims: dims,
    positive: signals.positive,
    negative: signals.negative,
    advice: advice,
    tips: tips,
    speakers: parsed.speakers,
    mode: parsed.mode,
    debug: {
      composite: round(scored.composite),
      distance: round(scored.distance * 100),
      penalty: round(scored.penalty)
    },
    overview: {
      total: hasBoth ? messages.length : ta.n,
      taCount: ta.n,
      meCount: me.n,
      taShare: hasBoth ? Math.round(taShare * 100) : null,
      taShareText: hasBoth ? Math.round(taShare * 100) + '%' : '—',
      taAvgLen: Math.round(ta.avgLen),
      meAvgLen: Math.round(me.avgLen),
      nightCount: ta.night,
      sessions: session.count,
      taOpenRate: session.taOpenRate === null ? null : Math.round(session.taOpenRate * 100),
      span: formatSpan(messages),
      hasDate: parsed.hasDate
    },
    keyword: {
      care: ta.care,
      flirt: ta.flirt,
      future: ta.future
    }
  }
}

module.exports = {
  analyze
}
