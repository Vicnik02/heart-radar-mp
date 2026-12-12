/**
 * 本机历史记录（仅存于当前设备，不上传、不同步）
 * 只保留最近的 20 条，超出后自动淘汰最旧的。
 */
const KEY = 'heart_radar_history_v1'
const MAX = 20

function safeGet() {
  try {
    const v = wx.getStorageSync(KEY)
    if (!v) return []
    if (!Array.isArray(v)) return []
    return v
  } catch (e) {
    return []
  }
}

function safeSet(list) {
  try {
    wx.setStorageSync(KEY, list)
    return true
  } catch (e) {
    return false
  }
}

function list() {
  return safeGet()
}

function add(item) {
  const all = safeGet()
  const record = {
    id: 'hr_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
    createdAt: Date.now(),
    name: item.name || '未命名',
    relation: item.relation || '',
    score: item.score,
    tierLabel: item.tierLabel,
    level: item.level,
    summary: item.summary || '',
    result: item.result
  }
  all.unshift(record)
  safeSet(all.slice(0, MAX))
  return record
}

function remove(id) {
  const all = safeGet().filter((x) => x.id !== id)
  safeSet(all)
  return all
}

function clear() {
  safeSet([])
  return []
}

module.exports = {
  list,
  add,
  remove,
  clear
}
