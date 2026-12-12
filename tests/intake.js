/**
 * 录入链路的回归测试：噪声清洗 / 分段合并 / 解析预检
 * 运行：node tests/intake.js
 */
const assert = require('assert')
const { stripNoise } = require('../utils/noise')
const { mergeSegments, inspect } = require('../utils/intake')
const { parseChat } = require('../utils/parser')

let pass = 0
function ok(name, fn) {
  try {
    fn()
    pass += 1
    console.log('  ✓ ' + name)
  } catch (err) {
    console.log('  ✗ ' + name + ' —— ' + err.message)
    process.exitCode = 1
  }
}

console.log('\n[1] 噪声清洗')

ok('去掉 [图片] / [表情] 占位符', () => {
  const r = stripNoise('2024-11-08 10:00 林一\n[图片]\n在吗\n[表情]')
  assert.strictEqual(r.text, '2024-11-08 10:00 林一\n在吗')
  assert.strictEqual(r.placeholders, 2)
})

ok('去掉系统提示', () => {
  const r = stripNoise('你已添加了林一，现在可以开始聊天了\n林一撤回了一条消息\n在吗')
  assert.strictEqual(r.text, '在吗')
})

ok('去掉单独成行的时间分隔', () => {
  const r = stripNoise('昨天 21:03\n在吗\n2024-11-08\n好的')
  assert.strictEqual(r.text, '在吗\n好的')
})

ok('保留正常的时间+昵称表头', () => {
  const r = stripNoise('2024-11-08 10:00 林一\n在吗')
  assert.strictEqual(r.text, '2024-11-08 10:00 林一\n在吗')
  assert.strictEqual(r.dropped, 0)
})

ok('解析时自动忽略噪声，不影响条数', () => {
  const raw = '2024-11-08 10:00 林一\n[图片]\n在吗\n2024-11-08 10:01 我\n在的'
  const p = parseChat(raw, '林一')
  assert.strictEqual(p.messages.length, 2)
  assert.strictEqual(p.messages[1].text, '在的')
})

console.log('\n[2] 分段合并')

const SEG_A = '2024-11-08 20:00 林一\n在吗\n2024-11-08 20:05 我\n在的'
const SEG_EARLIER = '2024-11-08 18:00 我\n忙完了\n2024-11-08 18:30 林一\n好'
const SEG_LATER = '2024-11-08 20:05 我\n在的\n2024-11-08 21:00 林一\n睡了吗'

ok('追加更晚的一段', () => {
  const r = mergeSegments(SEG_A, SEG_LATER)
  assert.strictEqual(r.action, 'append')
  assert.strictEqual(r.dropped, 2, '重叠的两行应被去掉')
  assert.ok(r.text.endsWith('睡了吗'))
})

ok('更早的一段插到前面', () => {
  const r = mergeSegments(SEG_A, SEG_EARLIER)
  assert.strictEqual(r.action, 'prepend')
  assert.ok(r.text.startsWith('2024-11-08 18:00 我'))
})

ok('重复粘贴同一段不产生副本', () => {
  const r = mergeSegments(SEG_A, SEG_A)
  assert.strictEqual(r.action, 'duplicate')
  assert.strictEqual(r.text, SEG_A)
})

ok('片段内部的重复保留', () => {
  const inc = '2024-11-08 22:00 林一\n好\n2024-11-08 22:01 林一\n好'
  const r = mergeSegments(SEG_A, inc)
  assert.strictEqual(r.added, 4, '4 行都应保留，不去重片段内部')
})

ok('空内容不破坏原文', () => {
  const r = mergeSegments(SEG_A, '   ')
  assert.strictEqual(r.text, SEG_A)
})

console.log('\n[3] 解析预检')

ok('识别双方与条数', () => {
  const merged = mergeSegments(SEG_A, SEG_LATER)
  const info = inspect(merged.text, '林一')
  assert.strictEqual(info.ok, true)
  assert.strictEqual(info.mode, 'thread')
  assert.strictEqual(info.taName, '林一')
  assert.strictEqual(info.total, 3, '重叠的一条应被合并掉')
  assert.strictEqual(info.pickable, true)
  assert.strictEqual(info.taCount, 2)
  assert.strictEqual(info.meCount, 1)
})

ok('未指定昵称时也能给出候选', () => {
  const info = inspect(SEG_A, '')
  assert.deepStrictEqual(info.names, ['林一', '我'])
  assert.strictEqual(info.ok, true)
})

ok('纯文本降级为 flat 且不给选择项', () => {
  const info = inspect('今天好累啊\n早点睡吧\n你也早点休息', '')
  assert.strictEqual(info.mode, 'flat')
  assert.strictEqual(info.pickable, false)
})

ok('过短内容不预检', () => {
  assert.strictEqual(inspect('好的', '').ok, false)
})

console.log('\n通过 ' + pass + ' 项' + (process.exitCode ? '，有失败' : '，全部通过') + '\n')
