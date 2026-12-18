// 个人账号数据采集：识别当前登录账号，被动接收网络钩子解析出的推文与用户公开资料
// 只读取 x.com 页面已经返回的响应数据，不额外发请求、不读取密码 / Cookie。
import {
  ACCOUNT_KEY, RawTweetSnapshot, RawUserProfile,
  getAccountData, ingestTweets, ingestProfiles, ensureSelfProfile, promoteSelfTweets,
  recordFollowerSnapshot, saveAccountData,
} from '../shared/account'
import {
  getTweetArticles, getTweetIdFromArticle, getTweetText, getTweetAuthorHandle,
  getTweetCreatedAt, readTweetMetrics, hasPromotedMarker,
} from './viral/dom'
import { QID_CACHE_KEY } from '../shared/xapi'

let handle = ''
let handleLoaded = false
let dirty = false
let queueTweets: RawTweetSnapshot[] = []
let queueProfiles: RawUserProfile[] = []
let flushTimer: number | undefined

// 运行状态心跳：管理端据此判断采集脚本是否生效，并携带已识别的账号（用于首次采集定位本人主页）
function pingStatus() {
  try {
    chrome.storage.local.set({ accountPing: { at: Date.now(), host: location.host, path: location.pathname, handle } })
  } catch { /* noop */ }
}

export function initAccountCapture() {
  getAccountData()
    .then((d) => { handle = d.handle; handleLoaded = true; detectHandle() })
    .catch(() => { handleLoaded = true })

  window.addEventListener('message', onMessage)
  setInterval(detectHandle, 3500)

  // 运行状态心跳：管理端据此判断采集脚本是否已生效，并携带已识别的账号（用于首次采集定位主页）
  pingStatus()
  setInterval(pingStatus, 8000)

  // DOM 兜底采集：不依赖网络钩子，直接读取页面上已渲染的推文指标
  setInterval(scanDomTweets, 4000)
  let scrollTimer: number | undefined
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer)
    scrollTimer = window.setTimeout(scanDomTweets, 1200)
  }, { passive: true })

  // 管理端手动设置/清空账号时同步本地状态
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[ACCOUNT_KEY]) return
    const next = changes[ACCOUNT_KEY].newValue
    if (next?.handle) {
      handle = next.handle
      handleLoaded = true
    } else {
      handle = ''
    }
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
  window.addEventListener('pagehide', () => { flush() })

  // 创作者分析总览：进入 /i/account_analytics 时自动采集官方汇总指标
  window.setTimeout(scanAnalyticsOverview, 3000)
  window.setTimeout(scanAnalyticsOverview, 7000)
  setInterval(scanAnalyticsOverview, 10_000)

  // 由管理端「静默采集」触发（URL 标记或 storage 指令，二者其一即可）
  window.setTimeout(maybeAutoCapture, 2500)
  window.setTimeout(maybeAutoCapture, 6000)
  window.setTimeout(maybeAutoCapture, 10000)
}

function onMessage(event: MessageEvent) {
  if (event.source !== window) return
  const d = event.data
  if (!d || !d.__xenv) return
  if (d.type === 'XENV_TWEETS' && Array.isArray(d.tweets)) {
    queueTweets.push(...d.tweets)
    scheduleFlush()
  } else if (d.type === 'XENV_PROFILE' && Array.isArray(d.users)) {
    queueProfiles.push(...d.users)
    scheduleFlush()
  } else if (d.type === 'XENV_QID' && d.op && d.qid) {
    // 记录页面实际用到的 GraphQL 操作名 → queryId，供直连接口复用（queryId 会随版本变化）
    chrome.storage.local.get(QID_CACHE_KEY).then((r) => {
      const map = { ...(r?.[QID_CACHE_KEY] || {}), [String(d.op)]: String(d.qid) }
      chrome.storage.local.set({ [QID_CACHE_KEY]: map }).catch(() => {})
    }).catch(() => {})
  } else if (d.type === 'XENV_RELATION') {
    // 自己关注 / 取关后，通知后台合并补扫，保证关注关系数据实时更新
    try { chrome.runtime.sendMessage({ type: 'RELATIONS_TOUCH' }).catch(() => {}) } catch { /* noop */ }
  }
}

// 从未读入口读取当前登录账号（新版 X 已移除 SideNav_AccountSwitcher_Button 等 testid）
function detectHandle() {
  if (!handleLoaded) return
  let h = ''
  // 1) 左侧导航「個人資料 / Profile」链接，href 即当前账号
  const navProfile = Array.from(document.querySelectorAll<HTMLAnchorElement>('nav a[href^="/"]'))
    .find((a) => /個人資料|个人资料|profile/i.test(a.getAttribute('aria-label') || '')
      && /^\/[A-Za-z0-9_]{1,15}$/.test(a.getAttribute('href') || ''))
  if (navProfile) h = (navProfile.getAttribute('href') || '').slice(1)
  // 2) 旧版 testid 兜底
  if (!h) {
    const btn = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')
    if (btn) h = (btn.textContent || '').match(/@([A-Za-z0-9_]{1,15})/)?.[1] ?? ''
  }
  if (!h) {
    const link = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')
    const href = link?.getAttribute('href') ?? ''
    h = href.match(/^\/([A-Za-z0-9_]{1,15})$/)?.[1] ?? ''
  }
  if (!h) {
    // 2b) 导航中唯一一个「裸 /handle」链接且非保留路径，视为本人主页入口
    const reserved = /^(home|explore|notifications|messages|i|settings|search|compose|login|logout|signup|tos|privacy|help|premium)$/i
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('nav a[href^="/"]'))
    const cand = links.map((a) => (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})$/)?.[1] || '')
      .filter((v) => v && !reserved.test(v))
    if (cand.length) h = cand[0]
  }
  if (!h) {
    // 只有在自己主页才存在「编辑个人资料」按钮，用它安全地判断本人
    const editBtn = document.querySelector('[data-testid="editProfileButton"], a[href="/settings/profile"]')
    if (editBtn) {
      const link = document.querySelector('div[data-testid="UserName"] a[href^="/"], a[href^="/"][role="link"]') as HTMLAnchorElement | null
      h = (link?.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})$/)?.[1] ?? ''
    }
  }
  if (h && h.toLowerCase() !== handle.toLowerCase()) {
    handle = h
    pingStatus()
    scheduleFlush(400)
  }
}

// ---------- DOM 兜底采集 ----------
const domSeen = new Map<string, string>()

function scanDomTweets() {
  const items: RawTweetSnapshot[] = []
  getTweetArticles().forEach((article) => {
    if (hasPromotedMarker(article)) return
    const id = getTweetIdFromArticle(article)
    const screenName = getTweetAuthorHandle(article)
    if (!id || !screenName) return
    const createdAt = getTweetCreatedAt(article)
    const text = getTweetText(article)
    if (!createdAt || !text) return
    const metrics = readTweetMetrics(article, id)
    const item: RawTweetSnapshot = {
      id,
      screenName,
      views: metrics.views,
      likes: metrics.likes,
      retweets: metrics.retweets,
      replies: metrics.replies,
      bookmarks: metrics.bookmarks,
      createdAt,
      text,
      isReply: /(Replying to\s+@|回覆給\s*@|回复给\s*@|回覆\s*@|回复\s*@)/.test(article.textContent || ''),
    }
    if (!item.views && !item.likes && !item.retweets && !item.replies) return
    const sig = `${item.views}|${item.likes}|${item.retweets}|${item.replies}|${item.bookmarks}`
    if (domSeen.get(id) === sig) return
    domSeen.set(id, sig)
    items.push(item)
  })
  if (items.length) {
    queueTweets.push(...items)
    scheduleFlush(800)
  }
}

// ---------- 创作者分析总览采集（/i/account_analytics）----------
// 该页有官方汇总指标按钮，文本形如「曝光次數 1.1萬」「參與率 4.9%」，值是该按钮内首个数字叶子。
// 注意：图表系列的同名按钮（如「回覆」图例）没有数字，必须用「含标签且含数字」排除。
const ANALYTICS_PATH = /\/account_analytics(\/|$|\?)/
const KPI_LABELS: { key: string; re: RegExp }[] = [
  { key: 'impressions', re: /曝光/ },
  { key: 'engagementRate', re: /參與率|参与率|互动率/i },
  { key: 'engagements', re: /參與次數|参与次数|互动次数/i },
  { key: 'profileVisits', re: /個人資料造訪|个人资料访问|Profile visits/i },
  { key: 'replies', re: /回覆|回复|Replies/i },
  { key: 'likes', re: /喜歡的內容|喜欢的內容|Likes/i },
  { key: 'reposts', re: /轉發|转发|Reposts/i },
  { key: 'bookmarks', re: /書籤|书签|Bookmarks/i },
  { key: 'shares', re: /分享次數|分享次数|Shares/i },
]

function parseAnalyticsValue(raw: string): number {
  const isPct = raw.includes('%')
  const c = raw.replace('%', '')
  const m = c.match(/([0-9.]+)([KMBkmb万萬亿億千]?)/i)
  if (!m) return 0
  const n = Number.parseFloat(m[1])
  if (!Number.isFinite(n)) return 0
  const u = (m[2] || '').toUpperCase()
  let v = n
  if (u === 'K' || u === '千') v = n * 1_000
  else if (u === 'M') v = n * 1_000_000
  else if (u === 'B' || u === '億') v = n * 100_000_000
  else if (u === '万' || u === '萬') v = n * 10_000
  return isPct ? Math.round(v * 10) / 10 : Math.round(v)
}

function parseKpiButton(buttons: HTMLElement[], re: RegExp): { value: number; display: string } | null {
  for (const b of buttons) {
    const inner = (b.innerText || '').split('\n').join(' ').trim()
    if (!re.test(inner) || !/[0-9]/.test(inner)) continue
    const leaves = Array.from(b.querySelectorAll<HTMLElement>('*'))
      .filter((e) => !e.firstElementChild)
      .map((e) => (e.textContent || '').trim())
      .filter(Boolean)
    for (const s of leaves) {
      if (!/[0-9]/.test(s)) continue
      if (/^[0-9.,]+[KMBkmb万萬亿億千]?%?$/i.test(s)) return { value: parseAnalyticsValue(s), display: s }
    }
  }
  return null
}

function detectAnalyticsRange(buttons: HTMLElement[]): string {
  const RANGE = /^(7 ?天|2 ?週|2 ?周|4W|3 ?個月|3 ?个月|1 ?年)$/
  let first = ''
  for (const b of buttons) {
    const t = (b.textContent || '').trim()
    if (!RANGE.test(t)) continue
    if (!first) first = t
    if (b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-selected') === 'true' || /selected|active/i.test(b.className)) return t
  }
  return first
}

let analyticsSig = ''
function scanAnalyticsOverview() {
  if (!ANALYTICS_PATH.test(location.pathname)) return
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('button'))
  const metrics: Record<string, { value: number; display: string }> = {}
  for (const L of KPI_LABELS) {
    const hit = parseKpiButton(buttons, L.re)
    if (hit) metrics[L.key] = hit
  }
  // 少于 3 项视为不是总览页 / 尚未渲染完成
  if (Object.keys(metrics).length < 3) return
  const range = detectAnalyticsRange(buttons) || '7天'
  const sig = range + '|' + JSON.stringify(metrics)
  if (sig === analyticsSig) return
  analyticsSig = sig
  getAccountData().then((data) => {
    data.analytics = { range, capturedAt: Date.now(), metrics }
    data.updatedAt = Date.now()
    return saveAccountData(data)
  }).catch(() => { /* noop */ })
}

// 静默采集：URL 带标记，或后台写入 storage 指令时启动（避免 X 路由重写 URL 丢参数）
let captureStarted = false

// 获取自身 tabId：让只在目标标签响应采集指令，避免同路径的其他 x.com 标签误触发
let myTabId: number | null = null
let tabIdRequest: Promise<number | null> | null = null
function getMyTabId(): Promise<number | null> {
  if (myTabId != null) return Promise.resolve(myTabId)
  if (tabIdRequest) return tabIdRequest
  tabIdRequest = new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'XENV_WHOAMI' }, (r: { tabId?: number } | undefined) => {
        if (chrome.runtime.lastError) { tabIdRequest = null; resolve(null); return }
        myTabId = typeof r?.tabId === 'number' ? r.tabId : null
        if (myTabId == null) tabIdRequest = null
        resolve(myTabId)
      })
    } catch {
      tabIdRequest = null
      resolve(null)
    }
  })
  return tabIdRequest
}

function maybeAutoCapture() {
  if (captureStarted) return
  let url: URL
  try { url = new URL(location.href) } catch { return }
  const fromUrl = url.searchParams.get('xai_capture') === '1' || url.hash.includes('xai_capture=1')
  chrome.storage.local.get('accountCaptureRequest').then(async (r) => {
    const req = r.accountCaptureRequest
    if (!req || Date.now() - Number(req.at) >= 90_000) return
    // 指定了目标标签时，只允许该标签响应（后台已在打开采集窗口后写入 tabId）
    if (req.tabId != null) {
      const tabId = await getMyTabId()
      if (tabId != null && req.tabId !== tabId) return
    }
    if (req.path && location.pathname !== req.path && !fromUrl) return
    startCapture(url)
  }).catch(() => {
    if (fromUrl) startCapture(url)
  })
}

function startCapture(url: URL) {
  if (captureStarted) return
  captureStarted = true
  try { chrome.storage.local.remove('accountCaptureRequest') } catch { /* noop */ }
  try {
    // 由我们打开的采集链接通常是个人主页路径，可直接作为账号提示
    const m = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/?$/)
    const reserved = /^(home|explore|notifications|messages|i|settings|search|compose|login|logout)$/i
    if (m && !reserved.test(m[1]) && !handle) {
      handle = m[1]
      handleLoaded = true
      scheduleFlush(300)
    }
    url.searchParams.delete('xai_capture')
    history.replaceState(null, '', url.pathname + url.search + url.hash.replace(/[#&]?xai_capture=1/, ''))
  } catch { /* noop */ }

  // 先立刻扫一轮已渲染内容，再开始滚动
  scanDomTweets()
  detectHandle()

  let steps = 0
  const maxSteps = 22
  const timer = window.setInterval(() => {
    steps += 1
    if (steps > maxSteps) {
      clearInterval(timer)
      // 先落盘，再通知后台关闭采集窗口
      flush().finally(() => {
        try { chrome.runtime.sendMessage({ type: 'XENV_CAPTURE_DONE' }) } catch { /* noop */ }
      })
      return
    }
    window.scrollBy({ top: Math.round(window.innerHeight * 0.92), behavior: 'auto' })
    // 滚动后立刻扫描，尽量不依赖 4s 定时器
    scanDomTweets()
    detectHandle()
  }, 900)
}

function scheduleFlush(delay = 1600) {
  dirty = true
  clearTimeout(flushTimer)
  flushTimer = window.setTimeout(flush, delay)
}

async function flush() {
  if (!dirty) return
  const tweets = queueTweets
  const profiles = queueProfiles
  queueTweets = []
  queueProfiles = []
  dirty = false
  try {
    const data = await getAccountData()
    if (handle && data.handle !== handle) data.handle = handle
    // 先处理资料（可能包含 viewer 登录用户），确定账号后再归类自有推文
    if (profiles.length) ingestProfiles(data, profiles)
    if (tweets.length) ingestTweets(data, tweets)
    ensureSelfProfile(data)
    if (data.handle) handle = data.handle
    promoteSelfTweets(data)
    recordFollowerSnapshot(data)
    data.updatedAt = Date.now()
    await saveAccountData(data)
  } catch {
    // 写入失败：回填队列，稍后重试
    queueTweets = tweets.concat(queueTweets)
    queueProfiles = profiles.concat(queueProfiles)
    dirty = true
    scheduleFlush(5000)
  }
}
