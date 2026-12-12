/**
 * 评估脚本：跑标注集，输出命中率与平均误差
 * 运行：node tests/eval.js
 */
const { analyze } = require('../utils/engine')
const cases = require('./cases')

function padEnd(s, n) {
  s = String(s)
  let w = 0
  for (let i = 0; i < s.length; i += 1) w += s.charCodeAt(i) > 255 ? 2 : 1
  return s + new Array(Math.max(1, n - w + 1)).join(' ')
}

function padStart(s, n) {
  s = String(s)
  let w = 0
  for (let i = 0; i < s.length; i += 1) w += s.charCodeAt(i) > 255 ? 2 : 1
  return new Array(Math.max(1, n - w + 1)).join(' ') + s
}

let hits = 0
let sumErr = 0
const misses = []

console.log(padEnd('用例', 24) + padStart('预测', 6) + padStart('区间', 10) + padStart('误差', 6) + '  结论')
console.log('-'.repeat(72))

cases.forEach((c) => {
  const r = analyze({ raw: c.raw, targetName: c.target, relation: c.relation })
  const lo = c.expect[0]
  const hi = c.expect[1]
  const mid = (lo + hi) / 2
  const err = Math.abs(r.total - mid)
  const hit = r.total >= lo && r.total <= hi
  if (hit) hits += 1
  sumErr += err
  console.log(
    padEnd(c.id, 24) +
      padStart(r.total, 6) +
      padStart(lo + '-' + hi, 10) +
      padStart(err.toFixed(0), 6) +
      '  ' +
      (hit ? '命中' : '偏差 ' + r.tier.label)
  )
  if (!hit) {
    misses.push({ c: c, r: r, err: err })
  }
})

console.log('-'.repeat(72))
console.log(
  '命中率 ' + hits + '/' + cases.length + ' = ' + ((hits / cases.length) * 100).toFixed(0) + '%' +
    '   平均误差 ' + (sumErr / cases.length).toFixed(1) + ' 分'
)

if (misses.length) {
  console.log('\n偏出区间的用例：')
  misses.forEach((m) => {
    const dims = m.r.dims.map((d) => d.name + '=' + (d.available ? d.score : '-')).join(' ')
    console.log('· ' + m.c.id + '：' + m.c.desc + '（偏 ' + m.err.toFixed(0) + '）')
    console.log('  ' + dims)
  })
}
