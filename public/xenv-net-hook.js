// 爆款监测：页面主世界网络钩子（在 x.com 页面上下文运行）
// 只旁路观察 /i/api/graphql/ 响应，提取推文公开指标，读取后原样返回响应。
// 不发送、不修改任何请求；数据通过 window.postMessage 交给隔离世界的内容脚本。
(() => {
  const VERSION = '2026-12-05g'
  // 通知隔离世界：钩子已就绪（用于注入失败时触发兜底）
  try { window.postMessage({ __xenv: true, type: 'XENV_READY' }, '*') } catch (_e) { /* noop */ }
  if (window.__xenvHookVersion === VERSION) return
  window.__xenvHookVersion = VERSION
  window.__xenvNetHook = true

  // 解除 beforeunload 草稿保护：X 在输入框有内容时会注册 beforeunload，
  // 扩展主动跳转/重载时会被 Chrome 拦成「重新加载此网站？」确认框。
  const unloadHandlers = []
  let unloadProp = null
  try {
    const origAdd = window.addEventListener.bind(window)
    const origRemove = window.removeEventListener.bind(window)
    window.addEventListener = function (type, listener, options) {
      try {
        if (type === 'beforeunload' && listener) unloadHandlers.push(listener)
      } catch (_e) { /* noop */ }
      return origAdd(type, listener, options)
    }
    window.removeEventListener = function (type, listener, options) {
      try {
        if (type === 'beforeunload' && listener) {
          const i = unloadHandlers.indexOf(listener)
          if (i >= 0) unloadHandlers.splice(i, 1)
        }
      } catch (_e) { /* noop */ }
      return origRemove(type, listener, options)
    }
    Object.defineProperty(window, 'onbeforeunload', {
      configurable: true,
      get() { return unloadProp },
      set(v) { unloadProp = v },
    })
  } catch (_e) { /* noop */ }
  function suppressUnload() {
    for (const h of unloadHandlers.splice(0)) {
      try { window.removeEventListener('beforeunload', h) } catch (_e) { /* noop */ }
    }
    unloadProp = null
  }
  try {
    window.addEventListener('message', (e) => {
      if (e.source !== window) return
      const d = e.data
      if (d && d.__xenv === true && d.type === 'XENV_SUPPRESS_UNLOAD') suppressUnload()
    })
  } catch (_e) { /* noop */ }

  const GRAPHQL_RE = /\/i\/api\/graphql\/|^https?:\/\/api\.x\.com\//
  const MAX_DEPTH = 40

  function post(tweets) {
    if (!tweets || !tweets.length) return
    try {
      window.postMessage({ __xenv: true, type: 'XENV_TWEETS', tweets }, '*')
    } catch (_e) { /* noop */ }
  }

  function postUsers(users) {
    if (!users || !users.length) return
    try {
      window.postMessage({ __xenv: true, type: 'XENV_PROFILE', users }, '*')
    } catch (_e) { /* noop */ }
  }

  // 把页面实际请求用到的 GraphQL 操作名 → queryId 回传给扩展，供直连接口复用（queryId 会随版本变化）
  function reportQid(url) {
    try {
      const m = String(url || '').match(/\/i\/api\/graphql\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_]+)/)
      if (!m) return
      window.postMessage({ __xenv: true, type: 'XENV_QID', op: m[2], qid: m[1] }, '*')
    } catch (_e) { /* noop */ }
  }

  // 关注 / 取关动作：通知内容脚本，触发关注关系的实时补扫
  const RELATION_RE = /\/i\/api\/1\.1\/friendships\/(create|destroy)\.json/
  function reportRelation(url) {
    try {
      const m = String(url || '').match(RELATION_RE)
      if (!m) return
      window.postMessage({ __xenv: true, type: 'XENV_RELATION', action: m[1] === 'create' ? 'follow' : 'unfollow' }, '*')
    } catch (_e) { /* noop */ }
  }

  // 自动发文：旁路读取 CreateTweet 响应里的新推文 id，交给内容脚本确认「发布成功」并建立监控任务
  function reportCreated(url, text) {
    if (!/CreateTweet/i.test(String(url || ''))) return
    try {
      const json = JSON.parse(text)
      const result = json && json.data && json.data.create_tweet && json.data.create_tweet.tweet_results
        && json.data.create_tweet.tweet_results.result
      const id = result && (result.rest_id || (result.tweet && result.tweet.rest_id))
      if (!id) return
      window.postMessage({ __xenv: true, type: 'XENV_CREATED', id: String(id) }, '*')
    } catch (_e) { /* noop */ }
  }

  // 原生预排期：读到 X 排期 mutation 成功响应时立刻通知内容脚本，避免等弹层关闭
  function reportScheduled(url, text) {
    const u = String(url || '')
    if (!/CreateScheduledTweet|ScheduleTweet|scheduleTweet|scheduled_tweet/i.test(u)) return
    try {
      const json = JSON.parse(text)
      if (json && Array.isArray(json.errors) && json.errors.length) return
      window.postMessage({ __xenv: true, type: 'XENV_SCHEDULED' }, '*')
    } catch (_e) { /* noop */ }
  }

  // 重放缓冲（对齐原版 1.18.17）：内容脚本可能晚于首批 GraphQL 才注册监听，
  // 收到 XENV_HOOK_HELLO 时重发最近 10 秒内解析到的推文，避免冷启动漏数据。
  const RECENT = []
  const RECENT_TTL = 10_000
  function bufferRecent(tweets) {
    if (!tweets || !tweets.length) return
    const now = Date.now()
    RECENT.push({ at: now, tweets })
    while (RECENT.length && now - RECENT[0].at > RECENT_TTL) RECENT.shift()
  }
  try {
    window.addEventListener('message', (e) => {
      if (e.source !== window) return
      const d = e.data
      if (!d || d.__xenv !== true || d.type !== 'XENV_HOOK_HELLO') return
      const now = Date.now()
      for (const b of RECENT) { if (now - b.at <= RECENT_TTL) post(b.tweets) }
    })
  } catch (_e) { /* noop */ }

  // 从用户结果对象提取公开资料（粉丝数等），用于个人账号数据舱
  function extractUser(result) {
    const legacy = result && result.legacy
    const core = result && result.core
    if (!legacy && !core) return null
    const screenName = (legacy && legacy.screen_name) || (core && core.screen_name) || ''
    if (!screenName) return null
    return {
      screenName,
      name: (legacy && legacy.name) || (core && core.name) || '',
      followers: (legacy && legacy.followers_count) || 0,
      following: (legacy && legacy.friends_count) || 0,
      tweets: (legacy && legacy.statuses_count) || 0,
      likes: (legacy && legacy.favourites_count) || 0,
      createdAt: (legacy && legacy.created_at) || '',
      avatar: (legacy && legacy.profile_image_url_https) || '',
      premium: !!(result && result.is_blue_verified) || !!(legacy && legacy.verified),
    }
  }

  // v2 接口（api.x.com）的用户资料结构
  function extractUserV2(obj) {
    if (!obj || typeof obj !== 'object') return null
    const username = obj.username
    const metrics = obj.public_metrics
    if (!username || !metrics) return null
    return {
      screenName: String(username),
      name: String(obj.name || ''),
      followers: Number(metrics.followers_count) || 0,
      following: Number(metrics.following_count) || 0,
      tweets: Number(metrics.tweet_count) || 0,
      likes: Number(metrics.like_count) || 0,
      createdAt: String(obj.created_at || ''),
      avatar: String(obj.profile_image_url || ''),
      premium: !!obj.verified || !!obj.verified_type,
    }
  }

  function promotedIdFrom(obj) {
    if (!obj || typeof obj !== 'object') return null
    const itemContent = obj.content?.itemContent || obj.itemContent || obj
    const promoted = /^promoted-/i.test(String(obj.entryId || ''))
      || !!itemContent.promotedMetadata
      || !!itemContent.promoted_metadata
    if (!promoted) return null
    const result = itemContent.tweet_results?.result || itemContent.tweetResult?.result || itemContent.tweetResults?.result
    const tweet = result?.tweet || result
    return String(tweet?.rest_id || tweet?.legacy?.id_str || '')
  }

  function extractTweet(result) {
    const tweet = result.tweet || result
    const legacy = tweet.legacy
    if (!legacy) return null
    const viewCount = parseInt(tweet.views?.count, 10)
    // 只要有浏览量计数就采集；不同接口的 state 字段并不一致。超过 100 亿视为异常数据
    if (!viewCount || viewCount > 1e10) return null
    if (legacy.promotedMetadata || tweet.promotedMetadata) return null
    const id = legacy.id_str
    if (!id) return null
    const noteText = tweet.note_tweet?.note_tweet_results?.result?.text
    const userLegacy = tweet.core?.user_results?.result?.legacy
    return {
      id,
      screenName: userLegacy?.screen_name || tweet.core?.user_results?.result?.core?.screen_name || '',
      views: viewCount,
      likes: legacy.favorite_count || 0,
      retweets: legacy.retweet_count || 0,
      replies: legacy.reply_count || 0,
      bookmarks: legacy.bookmark_count || 0,
      createdAt: legacy.created_at || '',
      text: noteText || legacy.full_text || '',
      isReply: !!legacy.in_reply_to_status_id_str,
    }
  }

  function scan(obj, out, users, depth) {
    if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH) return
    // 广告条目直接剪枝，避免其买量数据污染榜单
    if (promotedIdFrom(obj) !== null) return

    const userResult = obj.user_results?.result
      || obj.user_result?.result
      || (obj.user && obj.user.result)
      || null
    if (userResult) {
      const u = extractUser(userResult)
      if (u) users.push(u)
    }

    // 登录用户（Viewer）：用于确定当前账号，比读取 DOM 更可靠
    const viewerResult = obj.viewer?.user_results?.result
    if (viewerResult) {
      const u = extractUser(viewerResult)
      if (u) { u.isSelf = true; users.push(u) }
    }

    const v2User = extractUserV2(obj)
    if (v2User) users.push(v2User)

    const result = obj.tweet_results?.result || obj.tweetResult?.result || obj.tweetResults?.result
    if (result) {
      const data = extractTweet(result)
      if (data) out.push(data)
    }
    if (Array.isArray(obj)) {
      for (const item of obj) scan(item, out, users, depth + 1)
      return
    }
    for (const key in obj) {
      const val = obj[key]
      if (val && typeof val === 'object') scan(val, out, users, depth + 1)
    }
  }

  const seenSig = new Map()
  function scanText(text) {
    if (!text || text.length < 40) return
    if (text.indexOf('tweet_results') === -1 && text.indexOf('tweetResult') === -1
      && text.indexOf('user_results') === -1 && text.indexOf('followers_count') === -1) return
    let json
    try { json = JSON.parse(text) } catch (_e) { return }
    if (!json || typeof json !== 'object') return
    const out = []
    const users = []
    scan(json, out, users, 0)

    if (users.length) {
      const userMap = new Map()
      for (const u of users) {
        const prev = userMap.get(u.screenName)
        if (!prev) userMap.set(u.screenName, { ...u })
        else if (u.isSelf) prev.isSelf = true
      }
      postUsers([...userMap.values()])
    }
    if (!out.length) return
    const fresh = []
    for (const t of out) {
      const sig = `${t.views}|${t.likes}|${t.retweets}|${t.replies}|${t.bookmarks}`
      if (seenSig.get(t.id) === sig) continue
      seenSig.set(t.id, sig)
      fresh.push(t)
    }
    if (seenSig.size > 3000) {
      const keys = [...seenSig.keys()].slice(0, 1000)
      for (const k of keys) seenSig.delete(k)
    }
    bufferRecent(fresh)
    post(fresh)
  }

  function urlOf(input) {
    try {
      if (typeof input === 'string') return input
      if (input && typeof input.url === 'string') return input.url
    } catch (_e) { /* noop */ }
    return ''
  }

  // fetch 钩子
  try {
    const origFetch = window.fetch
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        const p = origFetch.apply(this, arguments)
        try {
          const url = urlOf(input)
          reportRelation(url)
          if (GRAPHQL_RE.test(url)) {
            reportQid(url)
            p.then((res) => {
              try {
                res.clone().text().then((t) => { scanText(t); reportCreated(url, t); reportScheduled(url, t) }).catch(() => {})
              } catch (_e) { /* noop */ }
            }).catch(() => {})
          }
        } catch (_e) { /* noop */ }
        return p
      }
    }
  } catch (_e) { /* noop */ }

  // XHR 钩子
  try {
    const XHR = window.XMLHttpRequest
    if (XHR && XHR.prototype) {
      const origOpen = XHR.prototype.open
      const origSend = XHR.prototype.send
      XHR.prototype.open = function (method, url) {
        try { this.__xenvUrl = url } catch (_e) { /* noop */ }
        return origOpen.apply(this, arguments)
      }
      XHR.prototype.send = function () {
        try {
          this.addEventListener('load', () => {
            try {
              reportRelation(this.__xenvUrl)
              if (GRAPHQL_RE.test(String(this.__xenvUrl || '')) && typeof this.responseText === 'string') {
                reportQid(this.__xenvUrl)
                scanText(this.responseText)
                reportCreated(this.__xenvUrl, this.responseText)
                reportScheduled(this.__xenvUrl, this.responseText)
              }
            } catch (_e) { /* noop */ }
          })
        } catch (_e) { /* noop */ }
        return origSend.apply(this, arguments)
      }
    }
  } catch (_e) { /* noop */ }
})()
