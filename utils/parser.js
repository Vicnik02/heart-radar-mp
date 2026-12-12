/**
 * 聊天记录解析器
 * 目标：尽量兼容用户从微信/QQ 复制出来的各种排版，解析不出来时降级为「整体语气」模式，
 * 而不是直接报错。
 *
 * 支持的排版：
 *  1. 时间 + 昵称（微信「聊天记录」导出的常见形态）
 *       2024-09-12 21:03:11 张小雨
 *       在干嘛呢
 *  2. 昵称 + 时间
 *       张小雨 2024-09-12 21:03:11
 *  3. 「昵称：内容」逐行
 *       张小雨：在干嘛呢
 *  4. 只有时分 + 昵称
 *       21:03 张小雨
 */

const { stripNoise } = require('./noise')

const RE_TIME_FIRST = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[\s,]+(\d{1,2}:\d{2})(?::(\d{2}))?\s+([^\s:：]{1,20})$/
const RE_NAME_FIRST = /^([^\s:：]{1,20})\s+(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s+(\d{1,2}:\d{2})(?::(\d{2}))?$/
const RE_CLOCK_FIRST = /^(上午|下午|凌晨|中午|晚上|早上)?\s*(\d{1,2}:\d{2})\s+([^\s:：]{1,20})$/
const RE_PREFIX = /^([\u4e00-\u9fa5A-Za-z0-9·_\-\.\u3000 ]{1,14})\s*[:：]\s*([\s\S]*)$/

const SELF_NAMES = /^(我|自己|本人|me|Me|ME|myself)$/

function toDate(y, m, d) {
  const year = parseInt(y, 10)
  const mon = parseInt(m, 10)
  const day = parseInt(d, 10)
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return null
  return new Date(year, mon - 1, day)
}

function splitDate(str) {
  const parts = str.split(/[-/.]/)
  return toDate(parts[0], parts[1], parts[2])
}

function clockToMinutes(h, m) {
  return parseInt(h, 10) * 60 + parseInt(m, 10)
}

/** 用某个日期 + 时分构造时间戳 */
function stamp(date, h, m, s) {
  if (!date) return null
  const d = new Date(date.getTime())
  d.setHours(parseInt(h, 10) || 0, parseInt(m, 10) || 0, parseInt(s, 10) || 0, 0)
  return d.getTime()
}

function countMatches(lines, re) {
  let n = 0
  for (let i = 0; i < lines.length; i += 1) {
    if (re.test(lines[i])) n += 1
  }
  return n
}

/** 从「表头 + 正文」结构抽出消息 */
function buildFromHeaders(lines, pick) {
  const out = []
  let current = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const hit = pick(line)
    if (hit) {
      if (current) out.push(current)
      current = {
        speaker: hit.speaker,
        text: '',
        ts: hit.ts,
        clock: hit.clock
      }
    } else if (current) {
      current.text = current.text ? current.text + '\n' + line : line
    }
  }
  if (current) out.push(current)
  return out
}

function parseChat(raw, targetName) {
  // 先清掉「[图片]」占位符、系统提示、单独成行的时间分隔线，
  // 否则这些行会被当成上一条消息的正文，把字数统计和情绪判断带偏。
  const cleaned = stripNoise(raw)
  const source = cleaned.text
  const lines = source
    .split('\n')
    .map((s) => s.replace(/\u00a0/g, ' ').trim())
    .filter((s) => s.length > 0)

  const empty = {
    messages: [],
    speakers: { ta: null, me: null },
    hasDate: false,
    hasClock: false,
    mode: 'flat',
    names: []
  }
  if (lines.length === 0) return empty

  const nTimeFirst = countMatches(lines, RE_TIME_FIRST)
  const nNameFirst = countMatches(lines, RE_NAME_FIRST)
  const nClock = countMatches(lines, RE_CLOCK_FIRST)

  let records = []
  let hasDate = true
  let hasClock = true

  if (nTimeFirst >= 2 && nTimeFirst >= nNameFirst) {
    records = buildFromHeaders(lines, (line) => {
      const m = line.match(RE_TIME_FIRST)
      if (!m) return null
      const date = splitDate(m[1])
      return {
        speaker: m[4],
        ts: stamp(date, m[2].split(':')[0], m[2].split(':')[1], m[3]),
        clock: clockToMinutes(m[2].split(':')[0], m[2].split(':')[1])
      }
    })
  } else if (nNameFirst >= 2) {
    records = buildFromHeaders(lines, (line) => {
      const m = line.match(RE_NAME_FIRST)
      if (!m) return null
      const date = splitDate(m[2])
      return {
        speaker: m[1],
        ts: stamp(date, m[3].split(':')[0], m[3].split(':')[1], m[4]),
        clock: clockToMinutes(m[3].split(':')[0], m[3].split(':')[1])
      }
    })
  } else if (nClock >= 2) {
    // 只有时分：无法跨天，只能用于「深夜」判定
    hasDate = false
    records = buildFromHeaders(lines, (line) => {
      const m = line.match(RE_CLOCK_FIRST)
      if (!m) return null
      const hm = m[2].split(':')
      let clock = clockToMinutes(hm[0], hm[1])
      if (m[1] === '下午' || m[1] === '晚上') clock += clock < 12 * 60 ? 12 * 60 : 0
      return { speaker: m[3], ts: null, clock }
    })
  } else {
    // 「昵称：内容」逐行
    const prefixHits = []
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(RE_PREFIX)
      if (!m) continue
      if (/^\d+$/.test(m[1])) continue
      prefixHits.push({ name: m[1].trim(), text: m[2] })
    }
    const namesOfPrefix = []
    prefixHits.forEach((h) => {
      if (namesOfPrefix.indexOf(h.name) === -1) namesOfPrefix.push(h.name)
    })
    if (prefixHits.length >= 3 && namesOfPrefix.length <= 6) {
      records = prefixHits.map((h) => ({ speaker: h.name, text: h.text, ts: null, clock: null }))
      hasDate = false
      hasClock = false
    } else {
      // 完全无结构：整体语气模式
      return {
        messages: [{ who: 'ta', text: source.trim(), ts: null, clock: null }],
        speakers: { ta: null, me: null },
        hasDate: false,
        hasClock: false,
        mode: 'flat',
        names: []
      }
    }
  }

  records = records.filter((r) => String(r.text || '').trim().length > 0)
  if (records.length === 0) return empty

  // ---- 说话人映射 ----
  const names = []
  const counts = {}
  records.forEach((r) => {
    if (names.indexOf(r.speaker) === -1) names.push(r.speaker)
    counts[r.speaker] = (counts[r.speaker] || 0) + 1
  })

  let meName = null
  let taName = null
  const target = String(targetName || '').trim()

  names.forEach((n) => {
    if (!meName && SELF_NAMES.test(n)) meName = n
  })

  if (target) {
    names.forEach((n) => {
      if (taName) return
      if (n === target || n.indexOf(target) >= 0 || target.indexOf(n) >= 0) taName = n
    })
  }

  const byCount = names.slice().sort((a, b) => (counts[b] || 0) - (counts[a] || 0))

  if (!taName) {
    const candidate = byCount.filter((n) => n !== meName)
    if (candidate.length === 0) {
      taName = byCount[0]
    } else if (meName) {
      taName = candidate[0]
    } else {
      // 未指定昵称：按出现顺序，第一个说话的人视为「我」
      meName = names[0]
      taName = candidate.filter((n) => n !== meName)[0] || null
    }
  }

  if (!meName) {
    const rest = names.filter((n) => n !== taName)
    meName = rest.length ? rest[0] : null
  }

  if (taName && meName && taName === meName) {
    // 用「我」作为对方昵称时（视角反选），把「我」还给对话的另一方
    const rest = names.filter((n) => n !== taName)
    meName = rest.length ? rest[0] : null
  }

  // 只有一方说话（或没识别出第二个人）时，改为「单边观察」模式
  const mode = !taName || !meName ? 'single' : 'thread'
  if (!taName) taName = names[0]

  const messages = records.map((r) => ({
    who: r.speaker === taName ? 'ta' : 'me',
    text: String(r.text || '').trim(),
    ts: r.ts || null,
    clock: typeof r.clock === 'number' ? r.clock : null
  }))

  return {
    messages,
    speakers: { ta: taName, me: meName },
    hasDate,
    hasClock,
    mode,
    names
  }
}

/**
 * 扫出文本里最早 / 最晚的时间戳。
 * 用途：用户分几次粘贴时，判断新粘的一段是「更早的」还是「更晚的」，
 * 好在前面插入而不是一律追加到末尾。
 */
function timestampBounds(raw) {
  const lines = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  let first = null
  let last = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line) continue
    let ts = null
    let m = line.match(RE_TIME_FIRST)
    if (m) {
      const hm = m[2].split(':')
      ts = stamp(splitDate(m[1]), hm[0], hm[1], m[3])
    } else if ((m = line.match(RE_NAME_FIRST))) {
      const hm = m[3].split(':')
      ts = stamp(splitDate(m[2]), hm[0], hm[1], m[4])
    }
    if (ts) {
      if (first === null) first = ts
      last = ts
    }
  }
  return { first: first, last: last }
}

module.exports = {
  parseChat,
  timestampBounds,
  SELF_NAMES
}
