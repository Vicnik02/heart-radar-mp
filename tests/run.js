/**
 * 本地回归脚本（仅开发用，不参与小程序打包）
 * 运行：node tests/run.js
 */
const { analyze } = require('../utils/engine')
const { parseChat } = require('../utils/parser')
const { SAMPLE_RAW, SAMPLE_TARGET } = require('../utils/sample')

function line(t) {
  console.log(t)
}

line('=== 1. 官方示例（时间 + 昵称） ===')
let r = analyze({ raw: SAMPLE_RAW, targetName: SAMPLE_TARGET, relation: '正在了解 / 暧昧中' })
line('parse speakers: ' + JSON.stringify(r.speakers))
line('mode=' + r.mode + ' total=' + r.total + ' tier=' + r.tier.label + ' conf=' + r.confidence)
line('dims: ' + r.dims.map((d) => d.name + '=' + (d.available ? d.score : '-')).join('  '))
line('overview: ' + JSON.stringify(r.overview))
line('signals+: ' + r.positive.map((s) => s.title).join(' | '))
line('signals-: ' + r.negative.map((s) => s.title).join(' | '))
line('advice: ' + r.advice.map((a) => a.title).join(' | '))
line('tips: ' + r.tips.length)

line('\n=== 2. 昵称：内容 逐行 ===')
const p2 = [
  '我：今天下班好晚',
  '小雅：辛苦啦，吃饭了吗',
  '我：还没，刚出公司',
  '小雅：那快去吃点东西，别饿着',
  '我：你呢',
  '小雅：我也刚忙完，要不一起吃点什么',
  '我：好啊，你想吃什么',
  '小雅：都行，主要想见你😂',
  '我：那我现在过去',
  '小雅：路上小心，我等你'
].join('\n')
r = analyze({ raw: p2, targetName: '小雅' })
line('speakers=' + JSON.stringify(r.speakers) + ' mode=' + r.mode)
line('total=' + r.total + ' tier=' + r.tier.label)
line('dims: ' + r.dims.map((d) => d.name + '=' + (d.available ? d.score : '-')).join('  '))

line('\n=== 3. 无结构纯文本 ===')
const p3 = '今天天气不错，我们聊了很多，从工作聊到小时候的事。她说她最近压力挺大的，我陪她聊到很晚。哈哈，其实还挺开心的。'
r = analyze({ raw: p3, targetName: '' })
line('mode=' + r.mode + ' total=' + r.total + ' tier=' + r.tier.label + ' conf=' + r.confidence)

line('\n=== 4. 冷淡样本 ===')
const p4 = [
  '2024-10-11 10:00 我',
  '在忙吗，想问一下那个表怎么填',
  '2024-10-11 11:40 老王',
  '哦',
  '2024-10-11 11:41 我',
  '就是第二页的预算那栏，是要填总额还是分项',
  '2024-10-11 12:30 老王',
  '随便',
  '2024-10-11 12:31 我',
  '好的那我按总额来',
  '2024-10-11 14:02 老王',
  '嗯'
].join('\n')
r = analyze({ raw: p4, targetName: '老王' })
line('total=' + r.total + ' tier=' + r.tier.label)
line('dims: ' + r.dims.map((d) => d.name + '=' + (d.available ? d.score : '-')).join('  '))
line('neg: ' + r.negative.map((s) => s.title).join(' | '))

line('\n=== 5. 昵称 + 时间（微信导出形态） ===')
const p5 = [
  '阿泽 2024-09-01 21:12:03',
  '在干嘛呢',
  '我 2024-09-01 21:15:40',
  '躺着，你呢',
  '阿泽 2024-09-01 21:16:02',
  '我也没事，就想着找你聊两句',
  '阿泽 2024-09-01 21:20:11',
  '对了，你上次说的那部电影我去看了，比想象中好看',
  '我 2024-09-01 21:22:30',
  '是吧！我就说',
  '阿泽 2024-09-01 21:23:45',
  '下次有好看的记得叫我一起'
].join('\n')
const parsed5 = parseChat(p5, '阿泽')
line('names=' + JSON.stringify(parsed5.names) + ' speakers=' + JSON.stringify(parsed5.speakers))
r = analyze({ raw: p5, targetName: '阿泽' })
line('total=' + r.total + ' tier=' + r.tier.label + ' dims=' + r.dims.map((d) => d.name + '=' + (d.available ? d.score : '-')).join(' '))

line('\n=== 6. 视角反转 ===')
r = analyze({ raw: SAMPLE_RAW, targetName: '我' })
line('speakers=' + JSON.stringify(r.speakers) + ' total=' + r.total + ' tier=' + r.tier.label)
