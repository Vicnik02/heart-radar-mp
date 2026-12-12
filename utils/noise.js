/**
 * 聊天记录噪声清洗
 *
 * 用户从手机微信里复制出来的内容，往往夹着一堆没有语义的行：
 *   [图片] [表情] [语音] [链接]
 *   你已添加了林小满，现在可以开始聊天了
 *   林小满撤回了一条消息
 *   昨天 21:03        （只有时间，没有昵称）
 *
 * 这些行如果不删，会被解析器当成「上一条消息的正文」，把那条消息的字数撑大，
 * 进而影响「投入度」和「情绪温度」。所以在解析之前统一清掉。
 */

// 「[图片]」这类单独占一行的占位符
const RE_PLACEHOLDER_ALONE = /^\[[^[\]\n]{1,10}\]\s*$/
const RE_PLACEHOLDER_LABEL = /^\[(图片|表情|动画表情|语音|视频|文件|位置|链接|红包|转账|名片|小程序|聊天记录|视频通话|语音通话)\][\s\S]{0,40}$/

// 只有日期 / 只有时间 / 「昨天 21:03」这类时间分隔行
const RE_DATE_ONLY = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/
const RE_CN_DATE =
  /^(\d{4}年)?\d{1,2}月\d{1,2}日(\s*(上午|下午|凌晨|中午|晚上|早上)?\s*\d{1,2}:\d{2})?$/
const RE_REL_DATE =
  /^(昨天|前天|今天|大前天|星期[一二三四五六日天]|周[一二三四五六日天])(\s*(上午|下午|凌晨|中午|晚上|早上)?\s*\d{1,2}:\d{2})?$/
const RE_CLOCK_ONLY = /^(上午|下午|凌晨|中午|晚上|早上)?\s*\d{1,2}:\d{2}$/

// 系统提示：出现在中间会打断「表头 + 正文」的配对
const SYSTEM_MARKS = [
  '撤回了一条消息',
  '以上是打招呼的内容',
  '以下是新消息',
  '以下为新消息',
  '现在可以开始聊天了',
  '对方正在输入',
  '拍了拍',
  '加入了群聊',
  '开启了朋友验证',
  '消息已发出，但被对方拒收',
  '请先添加对方为好友',
  '该消息已过期',
  '已被清理',
  '查看更多消息',
  '发送失败',
  '重新发送'
]

function isNoiseLine(line) {
  const t = line.trim()
  if (!t) return true
  if (RE_PLACEHOLDER_ALONE.test(t)) return true
  if (RE_PLACEHOLDER_LABEL.test(t)) return true
  if (RE_DATE_ONLY.test(t)) return true
  if (RE_CN_DATE.test(t)) return true
  if (RE_REL_DATE.test(t)) return true
  if (RE_CLOCK_ONLY.test(t)) return true
  for (let i = 0; i < SYSTEM_MARKS.length; i += 1) {
    if (t.indexOf(SYSTEM_MARKS[i]) >= 0) return true
  }
  if (t.indexOf('你已添加了') >= 0 && t.length <= 40) return true
  return false
}

/**
 * @param {string} raw
 * @returns {{text: string, dropped: number, placeholders: number}}
 */
function stripNoise(raw) {
  const source = String(raw || '').replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const kept = []
  let dropped = 0
  let placeholders = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) continue
    if (isNoiseLine(line)) {
      dropped += 1
      if (RE_PLACEHOLDER_ALONE.test(line.trim()) || RE_PLACEHOLDER_LABEL.test(line.trim())) {
        placeholders += 1
      }
      continue
    }
    kept.push(line.trim())
  }
  return { text: kept.join('\n'), dropped: dropped, placeholders: placeholders }
}

module.exports = {
  stripNoise,
  isNoiseLine
}
