const app = getApp()

Page({
  data: {},

  goInput() {
    wx.navigateTo({ url: '/pages/input/input' })
  },

  goHistory() {
    wx.navigateTo({ url: '/pages/history/history' })
  },

  showPrivacy() {
    wx.showModal({
      title: '关于你的聊天记录',
      content:
        '这个工具全程在本机完成计算：粘贴的聊天内容只存在于小程序内存中，不会上传、不会发送给任何服务器，关闭页面后即从内存释放。\n\n只有你主动点「保存到本机」的分析结论，会以纯文本存在你的手机上，可随时在历史记录里删除。',
      showCancel: false,
      confirmText: '我知道了',
      confirmColor: '#f0446a'
    })
  },

  onShareAppMessage() {
    return {
      title: '心动雷达 · 测一测 TA 对你的好感度',
      path: '/pages/index/index'
    }
  }
})
