/**
 * 调试脚本：打印某条用例的原始特征，用来定位打分为何偏离
 * 运行：node tests/probe.js service_formal
 */
const L = require('../utils/lexicon')
const { parseChat } = require('../utils/parser')
const cases = require('./cases')

const id = process.argv[2]
const c = cases.filter((x) => x.id === id)[0]
if (!c) {
  console.log('没有这个用例，可选：' + cases.map((x) => x.id).join(', '))
  process.exit(1)
}

const parsed = parseChat(c.raw, c.target)
console.log('== ' + c.id + ' ==')
console.log('mode=' + parsed.mode + ' speakers=' + JSON.stringify(parsed.speakers))
console.log('期望区间 ' + c.expect[0] + '-' + c.expect[1])

const ta = parsed.messages.filter((m) => m.who === 'ta')
const me = parsed.messages.filter((m) => m.who === 'me')
console.log('TA ' + ta.length + ' 条 / 我 ' + me.length + ' 条')

function count(text, words) {
  let n = 0
  words.forEach((w) => {
    let i = 0
    while (true) {
      const p = text.indexOf(w, i)
      if (p === -1) break
      n += 1
      i = p + w.length
    }
  })
  return n
}

function dump(name, msgs) {
  const text = msgs.map((m) => m.text).join('\n')
  const n = msgs.length || 1
  const chars = text.replace(/\n/g, '').length
  const hit = (words) => {
    const c2 = count(text, words)
    return c2 + '(' + (c2 / n).toFixed(2) + '/条)'
  }
  console.log('\n-- ' + name + ' --')
  console.log('平均字数 ' + (chars / n).toFixed(1))
  console.log('正向词 ' + hit(L.POSITIVE))
  console.log('冷淡词 ' + hit(L.COLD))
  console.log('关心词 ' + hit(L.CARE))
  console.log('暧昧词 ' + hit(L.FLIRT))
  console.log('未来词 ' + hit(L.FUTURE))
  console.log('自我暴露 ' + hit(L.DEEP))
  console.log('笑 ' + hit(L.LAUGH))
  console.log('语气词 ' + hit(L.PARTICLE))
  console.log('问句 ' + hit(L.QUESTION_WORDS))
  console.log('感叹号 ' + count(text, ['！', '!']))
  const emoji = text.match(L.BRACKET_EMOJI)
  const real = text.match(L.REAL_EMOJI)
  console.log('表情 ' + ((emoji ? emoji.length : 0) + (real ? real.length : 0)))
}

dump('TA', ta)
dump('我', me)
