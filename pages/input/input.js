const app = getApp()
const { analyze } = require('../../utils/engine')
const { SAMPLE_RAW, SAMPLE_TARGET } = require('../../utils/sample')
const { mergeSegments, inspect } = require('../../utils/intake')
const { stripNoise } = require('../../utils/noise')

const STEPS = [
  { text: '正在切分对话…', progress: 18 },
  { text: '识别双方发言与时间…', progress: 44 },
  { text: '统计情绪与互动特征…', progress: 72 },
  { text: '正在生成结论…', progress: 96 }
]

// 太长会拖慢本地运算，超出就只留最近的一段（越近越能代表当下关系）
const MAX_CHARS = 40000
const TEXT_EXT = ['txt', 'csv', 'md', 'log', 'text']

Page({
  data: {
    targetName: '',
    relation: '',
    relationIndex: 0,
    relations: ['同事 / 同学', '朋友', '正在了解 / 暧昧中', '相亲 / 网友', '前任', '其他'],
    raw: '',
    charCount: 0,
    canAnalyze: false,
    analyzing: false,
    stepText: STEPS[0].text,
    progress: 0,
    insp: { ok: false },
    mergeTip: ''
  },

  onLoad() {
    const draft = app.globalData.draft || {}
    this._raw = draft.raw || ''
    this._name = draft.targetName || ''
    const raw = this._raw
    this.setData({
      targetName: this._name,
      relation: draft.relation || '',
      raw: raw,
      charCount: raw.length,
      canAnalyze: raw.trim().length >= 30
    })
    this.scheduleInspect()
  },

  onShow() {
    if (app.globalData.draftReset) {
      app.globalData.draftReset = false
      this._raw = ''
      this._name = ''
      this.setData({
        targetName: '',
        relation: '',
        relationIndex: 0,
        raw: '',
        charCount: 0,
        canAnalyze: false,
        insp: { ok: false },
        mergeTip: ''
      })
    }
  },

  onUnload() {
    if (this._timer) clearInterval(this._timer)
    if (this._done) clearTimeout(this._done)
    if (this._inspTimer) clearTimeout(this._inspTimer)
  },

  /** 解析预检节流：边粘贴边更新「读到了什么」，但不打断输入 */
  scheduleInspect() {
    if (this._inspTimer) clearTimeout(this._inspTimer)
    // 长文本解析更费时，把节流间隔拉长，避免在低端机上边打字边卡
    const len = this.currentRaw().length
    const wait = len > 12000 ? 700 : 260
    this._inspTimer = setTimeout(() => {
      this._inspTimer = null
      this.doInspect()
    }, wait)
  },

  doInspect() {
    let info = { ok: false }
    try {
      info = inspect(this.currentRaw(), this.currentName())
    } catch (err) {
      info = { ok: false }
    }
    this.setData({ insp: info })
  },

  currentRaw() {
    if (typeof this._raw === 'string') return this._raw
    return this.data.raw || ''
  },

  currentName() {
    if (typeof this._name === 'string') return this._name
    return this.data.targetName || ''
  },

  onName(e) {
    this._name = e.detail.value || ''
    this.scheduleInspect()
  },

  onRelation(e) {
    const idx = Number(e.detail.value)
    this.setData({ relationIndex: idx, relation: this.data.relations[idx] })
  },

  onRaw(e) {
    const raw = e.detail.value || ''
    this._raw = raw
    this.setData({
      charCount: raw.length,
      canAnalyze: raw.trim().length >= 30
    })
    this.scheduleInspect()
  },

  /** 点一下某个人名，把他标成「TA」——省掉在手机上打昵称这一步 */
  pickTarget(e) {
    const name = (e.currentTarget.dataset.name || '').trim()
    if (!name) return
    this._name = name
    this.setData({ targetName: name })
    this.doInspect()
  },

  applyRaw(raw) {
    let text = raw || ''
    let trimmed = false
    if (text.length > MAX_CHARS) {
      text = text.slice(text.length - MAX_CHARS)
      trimmed = true
    }
    this._raw = text
    this.setData({
      raw: text,
      charCount: text.length,
      canAnalyze: text.trim().length >= 30
    })
    this.scheduleInspect()
    if (trimmed) {
      wx.showToast({
        title: '内容较长，只分析了最近的 ' + MAX_CHARS / 1000 + ' 千字',
        icon: 'none',
        duration: 2400
      })
    }
    return trimmed
  },

  /**
   * 收下一段新内容：先清噪声，再判断该追加还是插到前面，重叠的行自动去掉。
   * 手机上分三、四次粘贴时，这是「不重复、不乱序」的关键。
   */
  applySegment(text) {
    const noise = stripNoise(text)
    if (!noise.text.trim()) {
      wx.showToast({ title: '这段里没有文字', icon: 'none' })
      return false
    }
    const merged = mergeSegments(this.currentRaw(), noise.text)

    let tip = ''
    if (merged.action === 'duplicate') {
      tip = '这段内容已经在里面了'
    } else if (merged.action === 'prepend') {
      tip = '这段更早，已插到前面 · ' + merged.added + ' 行'
    } else if (merged.action === 'append') {
      tip = '已追加 ' + merged.added + ' 行'
    } else {
      tip = '已填入 ' + merged.added + ' 行'
    }
    if (noise.placeholders > 0) {
      tip += ' · 忽略 ' + noise.placeholders + ' 个图片/表情'
    }

    if (merged.action === 'duplicate') {
      this.setData({ mergeTip: tip })
      wx.showToast({ title: '这段已经在里面了', icon: 'none' })
      return false
    }

    this.applyRaw(merged.text)
    this.setData({ mergeTip: tip })
    wx.showToast({ title: tip.length > 14 ? tip.slice(0, 14) + '…' : tip, icon: 'none' })
    return true
  },

  /** 从微信聊天里直接选一个纯文本文件导入 */
  chooseChatFile() {
    const that = this
    if (!wx.chooseMessageFile) {
      wx.showModal({
        title: '当前微信版本不支持',
        content: '可以改用「粘贴」：聊天里长按消息 →「多选」→「复制」，再点粘贴。',
        showCancel: false,
        confirmColor: '#f0446a'
      })
      return
    }

    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: TEXT_EXT,
      success(res) {
        const file = res && res.tempFiles && res.tempFiles[0]
        if (!file || !file.path) return

        if (file.size && file.size > 4 * 1024 * 1024) {
          wx.showModal({
            title: '文件太大了',
            content: '请选一个 4MB 以内的纯文本文件。',
            showCancel: false,
            confirmColor: '#f0446a'
          })
          return
        }

        wx.showLoading({ title: '正在读取…', mask: true })
        wx.getFileSystemManager().readFile({
          filePath: file.path,
          encoding: 'utf8',
          success(r) {
            wx.hideLoading()
            const text = typeof r.data === 'string' ? r.data : ''
            if (!text.trim()) {
              wx.showToast({ title: '这个文件里没有文字', icon: 'none' })
              return
            }
            that.applySegment(text)
          },
          fail() {
            wx.hideLoading()
            wx.showModal({
              title: '读不出这个文件',
              content:
                '只支持纯文本（.txt / .csv / .md）。如果是微信导出的其它格式，先在电脑上另存为 txt，再发到「文件传输助手」。',
              showCancel: false,
              confirmColor: '#f0446a'
            })
          }
        })
      },
      fail(err) {
        const msg = (err && err.errMsg) || ''
        if (msg.indexOf('cancel') >= 0) return
        if (msg.indexOf('privacy') >= 0 || msg.indexOf('scope') >= 0) {
          wx.showModal({
            title: '文件权限未开启',
            content: '当前版本还没有声明「选中的文件」这一项隐私权限，暂时用不了文件导入。可以先点「粘贴」。',
            showCancel: false,
            confirmColor: '#f0446a'
          })
          return
        }
        wx.showModal({
          title: '没打开文件选择',
          content: '可以改用「粘贴」：聊天里长按消息 →「多选」→「复制」，回来点粘贴。',
          showCancel: false,
          confirmColor: '#f0446a'
        })
      }
    })
  },

  pasteFromClipboard() {
    const that = this
    wx.getClipboardData({
      success(res) {
        const text = (res && res.data) || ''
        if (!text.trim()) {
          wx.showToast({ title: '剪贴板是空的', icon: 'none' })
          return
        }
        that.applySegment(text)
      },
      fail() {
        wx.showModal({
          title: '无法读取剪贴板',
          content: '可以直接长按上面的输入框，选择「粘贴」。',
          showCancel: false,
          confirmColor: '#f0446a'
        })
      }
    })
  },

  loadSample() {
    this._name = SAMPLE_TARGET
    this.setData({ targetName: SAMPLE_TARGET, mergeTip: '已载入示例对话' })
    this.applyRaw(SAMPLE_RAW)
    wx.showToast({ title: '已载入示例对话', icon: 'none' })
  },

  clearAll() {
    this.setData({ insp: { ok: false }, mergeTip: '' })
    this.applyRaw('')
  },

  start() {
    if (this.data.analyzing) return
    const raw = this.currentRaw().trim()
    const name = this.currentName().trim()

    if (raw.length < 30) {
      wx.showToast({ title: '聊天内容太少了，再多一些', icon: 'none' })
      return
    }

    app.globalData.draft = {
      targetName: name,
      relation: this.data.relation,
      raw: raw
    }

    this.setData({ analyzing: true, stepText: STEPS[0].text, progress: STEPS[0].progress })

    let step = 0
    this._timer = setInterval(() => {
      step += 1
      if (step < STEPS.length) {
        this.setData({ stepText: STEPS[step].text, progress: STEPS[step].progress })
      }
    }, 430)

    this._done = setTimeout(() => {
      if (this._timer) clearInterval(this._timer)
      let result = null
      try {
        result = analyze({ raw: raw, targetName: name, relation: this.data.relation })
      } catch (err) {
        result = { ok: false, reason: 'error' }
      }

      if (!result || !result.ok) {
        this.setData({ analyzing: false, progress: 0 })
        wx.showModal({
          title: '这段内容读不出对话',
          content: '试试带上「昵称 + 内容」的排版，比如「林小满：在干嘛呢」，或换一段更完整的聊天记录。',
          showCancel: false,
          confirmColor: '#f0446a'
        })
        return
      }

      app.globalData.result = result
      this.setData({ analyzing: false, progress: 0 })
      wx.navigateTo({ url: '/pages/result/result' })
    }, 1780)
  }
})
