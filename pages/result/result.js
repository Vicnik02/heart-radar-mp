const app = getApp()
const { analyze } = require('../../utils/engine')
const store = require('../../utils/store')

function toneOf(score) {
  if (score === null || score === undefined) return 'low'
  if (score >= 60) return 'high'
  if (score >= 40) return 'mid'
  return 'low'
}

Page({
  data: {
    r: null,
    displayName: '对方',
    dimsVm: [],
    modeNote: '',
    canSwap: false,
    ringStyle: ''
  },

  onLoad() {
    const r = app.globalData.result
    if (!r) {
      wx.redirectTo({ url: '/pages/input/input' })
      return
    }
    this.render(r)
    // 只有「刚分析完」的结果才落一条历史，从历史点进来不会重复保存
    const draft = app.globalData.draft || {}
    if (draft.raw && !r._saved) {
      r._saved = true
      this.saveToLocal(r)
    }
  },

  render(r) {
    const draft = app.globalData.draft || {}
    const dimsVm = (r.dims || []).map((d) => ({
      key: d.key,
      name: d.name,
      score: d.score,
      available: d.available,
      width: d.available ? Math.max(4, d.score) : 0,
      tone: toneOf(d.score)
    }))

    let modeNote = ''
    if (r.mode === 'flat') {
      modeNote =
        '没有识别出「谁说的话」，本次按整体语气评估，主动性与投入度不计入。整理成「昵称：内容」的形式再试一次会更准。'
    } else if (r.mode === 'single') {
      modeNote = '这段记录里只有一方的发言，只评估了语气强度和情绪浓度，互动结构类维度不计入。'
    }

    const name = draft.targetName || (r.speakers && r.speakers.ta) || '对方'
    const hasRaw = !!(draft.raw && draft.raw.length > 30)

    // conic-gradient 的 0deg 就是 12 点方向，顺时针增长
    const ringStyle =
      'background-image: conic-gradient(#ff6b80 0%, #ffa06d ' +
      r.total +
      '%, #fbe9ec ' +
      r.total +
      '%, #fbe9ec 100%)'

    this.setData({
      r: r,
      displayName: name,
      dimsVm: dimsVm,
      modeNote: modeNote,
      ringStyle: ringStyle,
      canSwap: !!(r.speakers && r.speakers.ta && r.speakers.me && r.mode === 'thread' && hasRaw)
    })
  },

  saveToLocal(r) {
    try {
      store.add({
        name: this.data.displayName,
        relation: (app.globalData.draft || {}).relation || '',
        score: r.total,
        tierLabel: r.tier.label,
        level: r.tier.index,
        summary: r.tier.desc,
        result: r
      })
    } catch (e) {
      // 本机存储失败不影响主流程
    }
  },

  copyTip(e) {
    const text = e.currentTarget.dataset.text || ''
    wx.setClipboardData({
      data: text,
      success() {
        wx.showToast({ title: '已复制', icon: 'none' })
      }
    })
  },

  goHistory() {
    wx.navigateTo({ url: '/pages/history/history' })
  },

  again() {
    app.globalData.draft = { targetName: '', relation: '', raw: '' }
    app.globalData.draftReset = true
    const pages = getCurrentPages()
    if (pages.length > 1) {
      wx.navigateBack()
    } else {
      wx.redirectTo({ url: '/pages/input/input' })
    }
  },

  swapView() {
    const r = this.data.r
    const draft = app.globalData.draft || {}
    const meName = r.speakers && r.speakers.me
    if (!meName || !draft.raw) return

    let next = null
    try {
      next = analyze({ raw: draft.raw, targetName: meName, relation: draft.relation })
    } catch (e) {
      next = null
    }
    if (!next || !next.ok) {
      wx.showToast({ title: '切换失败，请重试', icon: 'none' })
      return
    }
    app.globalData.result = next
    this.render(next)
    store.add({
      name: this.data.displayName,
      relation: draft.relation || '',
      score: next.total,
      tierLabel: next.tier.label,
      level: next.tier.index,
      summary: next.tier.desc,
      result: next
    })
    wx.showToast({ title: '已切换视角', icon: 'none' })
  },

  onShareAppMessage() {
    const r = this.data.r
    return {
      title: r ? 'TA 对我的好感度是 ' + r.total + ' 分 · ' + r.tier.label : '心动雷达',
      path: '/pages/index/index'
    }
  }
})
