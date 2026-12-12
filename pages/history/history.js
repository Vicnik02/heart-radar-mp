const app = getApp()
const store = require('../../utils/store')

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}

function timeText(ts) {
  const d = new Date(ts)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes())
  if (sameDay) return '今天 ' + hm
  return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + hm
}

Page({
  data: {
    list: []
  },

  onShow() {
    this.reload()
  },

  reload() {
    const list = store.list().map((item) => ({
      id: item.id,
      name: item.name,
      relation: item.relation,
      score: item.score,
      tierLabel: item.tierLabel,
      level: typeof item.level === 'number' ? item.level : 3,
      timeText: timeText(item.createdAt),
      result: item.result
    }))
    this.setData({ list: list })
  },

  goInput() {
    app.globalData.draft = { targetName: '', relation: '', raw: '' }
    app.globalData.draftReset = true
    wx.redirectTo({ url: '/pages/input/input' })
  },

  openItem(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const item = this.data.list[idx]
    if (!item || !item.result) {
      wx.showToast({ title: '这条记录已损坏', icon: 'none' })
      return
    }
    app.globalData.result = item.result
    app.globalData.draft = { targetName: item.name, relation: item.relation, raw: '' }
    wx.navigateTo({ url: '/pages/result/result' })
  },

  askDelete(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const that = this
    wx.showModal({
      title: '删除这条记录？',
      content: '只会删掉这台手机上的这一条，无法恢复。',
      confirmText: '删除',
      confirmColor: '#f0446a',
      success(res) {
        if (!res.confirm) return
        store.remove(id)
        that.reload()
        wx.showToast({ title: '已删除', icon: 'none' })
      }
    })
  },

  askClear() {
    const that = this
    wx.showModal({
      title: '清空全部记录？',
      content: '这台手机上的所有测算记录都会被删除，无法恢复。',
      confirmText: '清空',
      confirmColor: '#f0446a',
      success(res) {
        if (!res.confirm) return
        store.clear()
        that.reload()
        wx.showToast({ title: '已清空', icon: 'none' })
      }
    })
  }
})
