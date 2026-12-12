/**
 * 录入辅助：分段合并 + 解析预检
 *
 * 手机上一次性复制不完一整段聊天，用户通常会分几次粘。这个模块负责两件小事：
 *  1. 把新粘的一段并进去：重叠的行去掉，早于现有内容的时间段插到前面；
 *  2. 粘完立刻回一份「识别成了什么」——几个人、各多少条、时间跨度、有没有缺时间，
 *     让用户在点分析之前就能发现「昵称认错了」。
 */

const { parseChat, timestampBounds } = require('./parser')
const { stripNoise } = require('./noise')

function toLines(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((s) => s.trim().length > 0)
}

function countLines(text) {
  return toLines(text).length
}

/**
 * 把新的片段并进已有的文本
 * @returns {{text:string, action:'append'|'prepend'|'replace'|'duplicate', dropped:number, added:number}}
 */
function mergeSegments(existing, incoming) {
  const inc = String(incoming || '').trim()
  const cur = String(existing || '')

  if (!inc) {
    return { text: cur, action: 'duplicate', dropped: 0, added: 0 }
  }
  if (!cur.trim()) {
    return { text: inc, action: 'replace', dropped: 0, added: countLines(inc) }
  }

  // 只跟「已有的内容」比对去重，片段内部的重复保持原样
  // （聊天里连回两句「好」是真实内容，不该被删）
  const seen = {}
  toLines(cur).forEach((l) => {
    seen[l.trim()] = true
  })

  const kept = []
  let dropped = 0
  toLines(inc).forEach((l) => {
    if (seen[l.trim()]) {
      dropped += 1
      return
    }
    kept.push(l)
  })

  if (!kept.length) {
    return { text: cur, action: 'duplicate', dropped: dropped, added: 0 }
  }

  const incText = kept.join('\n')

  // 用户很可能是先复制最近的一屏、再往上翻复制更早的，
  // 这时新片段整体早于已有内容，应该插到前面而不是接在后面。
  const a = timestampBounds(cur)
  const b = timestampBounds(incText)
  const prepend = a.first !== null && b.last !== null && b.last < a.first

  const text = prepend ? incText + '\n' + cur : cur + '\n' + incText
  return {
    text: text,
    action: prepend ? 'prepend' : 'append',
    dropped: dropped,
    added: kept.length
  }
}

function spanText(messages) {
  let min = null
  let max = null
  for (let i = 0; i < messages.length; i += 1) {
    const ts = messages[i].ts
    if (!ts) continue
    if (min === null || ts < min) min = ts
    if (max === null || ts > max) max = ts
  }
  if (min === null || max === null || min === max) return ''
  // 与结果页的 formatSpan 保持同一口径（含首尾两天），
  // 否则同一段对话在录入页和结果页会显示不同的跨度
  const days = Math.max(1, Math.round((max - min) / 86400000) + 1)
  return days + ' 天'
}

/**
 * 解析预检（不做情感打分，只回答「我读到了什么」）
 */
function inspect(raw, targetName) {
  const text = String(raw || '')
  if (text.trim().length < 8) {
    return { ok: false }
  }

  const noise = stripNoise(text)
  const parsed = parseChat(text, targetName)
  if (!parsed.messages.length) return { ok: false }

  let taCount = 0
  let meCount = 0
  parsed.messages.forEach((m) => {
    if (m.who === 'ta') taCount += 1
    else meCount += 1
  })

  const names = parsed.names || []
  // 一个人的对话没必要给「谁是 TA」的选项
  const pickable = parsed.mode === 'thread' || names.length > 1

  return {
    ok: true,
    mode: parsed.mode,
    names: names,
    pickable: pickable,
    taName: parsed.speakers.ta || '',
    meName: parsed.speakers.me || '',
    taCount: taCount,
    meCount: meCount,
    total: parsed.messages.length,
    hasDate: parsed.hasDate,
    span: spanText(parsed.messages),
    dropped: noise.dropped,
    placeholders: noise.placeholders
  }
}

module.exports = {
  mergeSegments,
  inspect,
  spanText
}
