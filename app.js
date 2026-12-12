App({
  globalData: {
    // 输入页 -> 结果页 的草稿与分析结果都走内存，聊天内容不落盘
    draft: {
      targetName: '',
      relation: '',
      raw: ''
    },
    result: null,
    // 从结果页「再测一段」返回输入页时，用它清空上一次的录入
    draftReset: false,
    // 结果页视角切换用：缓存解析后的原始消息
    parsedCache: null
  },

  onLaunch() {
    // 版本提示等轻量初始化放这里
  }
})
