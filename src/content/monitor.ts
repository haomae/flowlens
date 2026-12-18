import { DetectedPost, MONITOR_KEY, MONITOR_SCAN_KEY, LIVE_REFRESH_KEY, IGNORED_KEY, getDetected, syncTimelineDetected } from '../shared/monitor'
import { isSensitive, matchContentFilter } from '../shared/moderation'
import { blockHandle } from '../shared/accountRules'
import { addViolationLog } from '../shared/violationlog'
import { detectLang } from '../shared/lang'
import { consumeSelfNavigation, markSelfNavigation } from './nav'
import {
  getTweetArticles, getTweetIdFromArticle, getTweetStatusHref, getTweetText, getTweetAuthorHandle,
  getTweetContextInfo, hasPromotedMarker, readTweetMetrics, getTweetCreatedAt, saneViews, getTweetOriginalLang,
} from './viral/dom'

// 实时流目标条数：一次性收集 50 条，再按流量排名
const TARGET_COUNT = 50
const POOL_TTL = 30 * 60_000
const POOL_MAX = 300

// 推文池：DOM 可见推文 + 页面网络钩子回传的推文（含完整浏览量）。
// page 记录采集时所在页面，保证「实时流」只展示当前页面上的内容，跨页不串数据。
interface PoolItem {
  id: string
  url: string
  author: string
  text: string
  seenAt: number
  page: string
  views: number
  replies: number
  likes: number
  retweets: number
  bookmarks: number
  isReply?: boolean
  inReplyTo?: string
  quoted?: string
  thread?: string[]
  authorVerified?: boolean
  spamFlag?: boolean
  accountLabel?: string
  media?: string[]
  publishedAt?: number
  // 翻译显示时的原帖语言（检测到「翻译自 英语」等提示后覆盖，避免把译文当成本地语言）
  langOverride?: 'zh' | 'en' | 'ja' | 'ko' | 'other'
}

const pool = new Map<string, PoolItem>()
let selfHandle = ''
let lastSyncSig = ''
// 最近一次检测到「实时流有新内容变化」的时间（无人值守看门狗用）
let lastFeedChangeAt = Date.now()
// 页面刷新后默认不采集：等用户点「刷新实时流」才启动（只缓冲数据，不写入实时流）
let liveArmed = false
// 用户点过「忽略」的推文：永久不再进入实时流，也不会被评论
let ignoredSet = new Set<string>()
function refreshIgnored() {
  chrome.storage.local.get(IGNORED_KEY)
    .then((r) => { ignoredSet = new Set((Array.isArray(r[IGNORED_KEY]) ? r[IGNORED_KEY] : []).map(String)) })
    .catch(() => {})
}

const pageKey = () => location.pathname + location.search

function isListPage(): boolean {
  return !/\/status\/\d+/.test(location.pathname)
}

function prunePool() {
  const now = Date.now()
  for (const [id, item] of pool) {
    if (now - item.seenAt > POOL_TTL) pool.delete(id)
  }
  if (pool.size > POOL_MAX) {
    const extra = [...pool.values()].sort((a, b) => a.seenAt - b.seenAt).slice(0, pool.size - POOL_MAX)
    for (const x of extra) pool.delete(x.id)
  }
}

function pageItems(): PoolItem[] {
  const key = pageKey()
  return [...pool.values()].filter((x) => x.page === key)
}

// 同一条推文以首次采集时间为准，正文/指标用最新值；浏览量取历史最大合理值，避免 DOM 解析失败把有效值覆盖成 0
function upsert(item: PoolItem) {
  const prev = pool.get(item.id)
  if (!prev) { pool.set(item.id, item); return }
  const merged = { ...prev, ...item, seenAt: prev.seenAt }
  merged.views = Math.max(saneViews(prev.views), saneViews(item.views))
  // 翻译原语言提示偶尔解析不到：保留已识别的原语言，避免被后续空值覆盖
  if (!item.langOverride && prev.langOverride) merged.langOverride = prev.langOverride
  pool.set(item.id, merged)
}

// 网络钩子：X 的 GraphQL 响应里一次可能带 20+ 条推文（含浏览量），比可视区 DOM 多得多
function absorbHookTweets(tweets: any[]) {
  const key = pageKey()
  for (const t of tweets) {
    if (!t?.id || !t?.screenName) continue
    if (selfHandle && String(t.screenName).replace(/^@/, '').toLowerCase() === selfHandle) continue
    if (!saneViews(Number(t.views))) continue
    const text = String(t.text || '')
    if (!text || text.length < 5) continue
    upsert({
      id: String(t.id),
      url: `https://x.com/${t.screenName}/status/${t.id}`,
      author: String(t.screenName),
      text: text.slice(0, 300),
      seenAt: Date.now(),
      page: key,
      views: saneViews(Number(t.views)) || 0,
      replies: Number(t.replies) || 0,
      likes: Number(t.likes) || 0,
      retweets: Number(t.retweets) || 0,
      bookmarks: Number(t.bookmarks) || 0,
      isReply: !!t.isReply,
    })
  }
  prunePool()
}

// 账号类型识别：蓝V + 页面自行标记的垃圾/可疑/受限账号
function readAccountFlags(article: HTMLElement): { verified: boolean; spamFlag: boolean; accountLabel?: string } {
  let verified = false
  try {
    verified = !!article.querySelector('[data-testid="icon-verified"], svg[aria-label*="Verified" i], [aria-label*="已认证"], [aria-label*="已認證"], [aria-label*="認證"]')
  } catch { /* noop */ }
  const t = article.textContent || ''
  const patterns: [RegExp, string][] = [
    [/垃圾账号|垃圾帳號|垃圾訊息|spam account/i, '垃圾账号'],
    [/可疑账号|可疑帳號|suspicious account/i, '可疑账号'],
    [/账号已被限制|帳號已被限制|temporarily restricted/i, '账号已被限制'],
    [/账号已被暂停|帳號已被暫停|account suspended|account withheld/i, '账号已被暂停'],
    [/可能包含敏感内容|可能包含敏感內容|sensitive content/i, '敏感内容账号'],
  ]
  for (const [re, label] of patterns) {
    if (re.test(t)) return { verified, spamFlag: true, accountLabel: label }
  }
  return { verified, spamFlag: false }
}

// 图片/视频封面地址：只取本条推文自己的媒体（排除头像、emoji、引用推文），用于图片 AI 识别
function readMediaUrls(article: HTMLElement): string[] {
  const out: string[] = []
  const push = (src?: string | null) => {
    if (!src || out.includes(src)) return
    if (/profile_images|emoji|abs\.twimg\.com/i.test(src)) return
    out.push(src)
  }
  try {
    article.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      if (img.closest('article') !== article) return
      // 懒加载时 currentSrc 可能为空：依次回退到 src / data-src（属性值可能是相对路径，用 resolve 补全）
      const raw = img.currentSrc || img.src || img.getAttribute('src') || img.getAttribute('data-src') || ''
      const src = raw ? new URL(raw, location.href).href : ''
      if (!/pbs\.twimg\.com\/(media|ext_tw_video_thumb|amplify_video_thumb|card_img)/i.test(src)) return
      push(src)
    })
    article.querySelectorAll<HTMLVideoElement>('video[poster]').forEach((v) => {
      if (v.closest('article') !== article) return
      push(v.poster)
    })
  } catch { /* noop */ }
  return out.slice(0, 4)
}

// DOM 兜底：钩子不可用或响应未覆盖时，从当前可见推文补齐
function scanDomIntoPool() {
  const key = pageKey()
  getTweetArticles().forEach((article) => {
    if (hasPromotedMarker(article)) return
    const href = getTweetStatusHref(article)
    const id = getTweetIdFromArticle(article)
    if (!href || !id) return
    const author = getTweetAuthorHandle(article)
    if (selfHandle && String(author || '').replace(/^@/, '').toLowerCase() === selfHandle) return
    const text = getTweetText(article)
    const media0 = readMediaUrls(article)
    // 纯图/短视频帖可能没有文字，不能因为正文短就直接丢弃
    if ((!text || text.length < 5) && media0.length === 0) return
    const info = getTweetContextInfo(article)
    let m = { views: 0, replies: 0, likes: 0, retweets: 0, bookmarks: 0 }
    try { m = readTweetMetrics(article, id) } catch { /* 单条解析失败不影响整体 */ }
    const flags = readAccountFlags(article)
    const media = media0
    let publishedAt: number | undefined
    try {
      const raw = getTweetCreatedAt(article)
      if (raw) {
        const t = new Date(raw).getTime()
        if (Number.isFinite(t) && t > 0 && t < Date.now() + 60_000) publishedAt = t
      }
    } catch { /* noop */ }
    upsert({
      id,
      url: `https://x.com${href}`,
      author,
      text: text.slice(0, 300),
      seenAt: Date.now(),
      page: key,
      views: m.views,
      replies: m.replies,
      likes: m.likes,
      retweets: m.retweets,
      bookmarks: m.bookmarks,
      authorVerified: flags.verified,
      spamFlag: flags.spamFlag,
      accountLabel: flags.accountLabel,
      media: media.length ? media : undefined,
      publishedAt,
      langOverride: getTweetOriginalLang(article) ?? undefined,
      isReply: info.isReply,
      inReplyTo: info.inReplyTo || undefined,
      quoted: info.quoted ? info.quoted.slice(0, 300) : undefined,
      thread: info.thread.length ? info.thread.map((t) => t.slice(0, 300)) : undefined,
    })
  })
  prunePool()
}

// 把当前页面推文池按流量排序，取前 50 条写入实时流
async function syncSnapshot() {
  if (!liveArmed) return
  if (!isListPage()) return
  // 按 x.com 时间线刷新出来的 DOM 顺序（页面从上到下）输出，符合条件就评论，不符合就下一条
  const domOrder: string[] = []
  try {
    getTweetArticles().forEach((article) => {
      if (hasPromotedMarker(article)) return
      const id = getTweetIdFromArticle(article)
      if (id) domOrder.push(String(id))
    })
  } catch { /* noop */ }
  const orderIndex = new Map(domOrder.map((id, i) => [id, i]))
  const top = [...pageItems()]
    .filter((x) => !ignoredSet.has(x.id))
    // DOM 中存在的按页面位置排序；网络钩子独有的（不在当前 DOM）排在后面，保持原采集顺序
    .sort((a, b) => (orderIndex.get(a.id) ?? 1e9) - (orderIndex.get(b.id) ?? 1e9))
    .slice(0, TARGET_COUNT)
  if (!top.length) return
  const sig = top.map((x) => `${x.id}:${x.views}:${x.replies}:${x.likes}:${x.retweets}:${x.text.length}:${x.spamFlag ? 1 : 0}:${x.authorVerified ? 1 : 0}`).join('|')
  if (sig === lastSyncSig) return
  lastSyncSig = sig
  lastFeedChangeAt = Date.now()
  const posts: DetectedPost[] = top.map((x) => ({
    id: x.id,
    url: x.url,
    author: x.author,
    text: x.text,
    time: x.seenAt,
    // 黄赌毒等违规内容：直接跳过，不进入待处理；同时把作者拉黑（下面统一写入）
    status: isSensitive(x.text) ? 'done' : 'pending',
    skipReason: isSensitive(x.text) ? '命中内容过滤（违规内容），已跳过并标记账号' : undefined,
    isReply: x.isReply,
    inReplyTo: x.inReplyTo,
    quoted: x.quoted,
    thread: x.thread,
    views: x.views,
    replies: x.replies,
    likes: x.likes,
    retweets: x.retweets,
    bookmarks: x.bookmarks,
    lang: x.langOverride || detectLang(x.text),
    authorVerified: x.authorVerified,
    spamFlag: x.spamFlag,
    accountLabel: x.accountLabel,
    media: x.media,
    publishedAt: x.publishedAt,
    source: 'timeline',
  }))
  await syncTimelineDetected(posts)
  // 违规内容 → 自动拉黑作者 + 记入违规留底（幂等 / 10 分钟内同帖去重）
  for (const p of posts) {
    if (p.status !== 'done' || !p.skipReason) continue
    blockHandle(p.author).catch(() => {})
    const label = matchContentFilter(p.text)?.label || '违规内容'
    addViolationLog({
      postId: p.id, url: p.url, author: p.author, text: p.text,
      label, ruleId: matchContentFilter(p.text)?.id, src: 'timeline',
    }).catch(() => {})
  }
}

// 监控开启时：采集当前页面推文（可视化 + 网络钩子），一次最多 50 条，按流量排名
export function setupTimelineScanner() {
  let running = false
  let lastBeat = 0
  let selfPruned = false
  let lastPath = ''

  refreshIgnored()
  chrome.storage.onChanged.addListener((changes) => {
    if (changes[IGNORED_KEY]) refreshIgnored()
  })

  const scan = async () => {
    if (running) return
    running = true
    try {
      const { monitor, accountData, accountPing } = await chrome.storage.local.get([MONITOR_KEY, 'accountData', 'accountPing'])
      if (!monitor?.enabled) return
      // 当前登录账号：实时流不检测自己的推文（自己的回复功能后续单独开发）
      selfHandle = String(accountData?.handle || accountPing?.handle || '').replace(/^@/, '').toLowerCase()
      // 只扫时间线主列表，跳过详情页
      if (!isListPage()) return

      // 页面切换后清空旧页池，避免上一页的推文混入实时流
      const curPath = pageKey()
      if (curPath !== lastPath) {
        lastPath = curPath
        pool.clear()
        lastSyncSig = ''
      }

      // 页面刷新后默认不刷新实时流：只做内存缓冲，等用户点「刷新实时流」后才写入
      if (!liveArmed) return

      // 心跳：即使没有新增推文，也让侧边栏知道「仍在实时检测」（最多每秒写一次，避免过多写入）
      if (Date.now() - lastBeat > 1000) {
        lastBeat = Date.now()
        chrome.storage.local.set({ [MONITOR_SCAN_KEY]: lastBeat }).catch(() => {})
      }

      // 首次识别到自身账号时，清掉历史条目里自己发的推文
      if (selfHandle && !selfPruned) {
        selfPruned = true
        const cur = await getDetected()
        const cleaned = cur.filter((x) => String(x.author || '').replace(/^@/, '').toLowerCase() !== selfHandle)
        if (cleaned.length !== cur.length) await chrome.storage.local.set({ detected: cleaned })
      }

      scanDomIntoPool()
      await syncSnapshot()
    } finally {
      running = false
    }
  }

  // 实时检测：DOM 变化用节流（throttle）触发，避免持续变动导致定时器被无限重置而卡住；
  // 另加固定兜底轮询，保证即使没有 DOM 事件也会持续扫描。
  let scheduled = false
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    window.setTimeout(() => { scheduled = false; scan() }, 350)
  }
  const observer = new MutationObserver(schedule)
  // document_start 时 body 可能还不存在，等 DOM 就绪再挂载，避免 observe(null) 抛错
  const startObserve = () => {
    const root = document.body || document.documentElement
    if (root) observer.observe(root, { childList: true, subtree: true })
  }
  if (document.body) startObserve()
  else document.addEventListener('DOMContentLoaded', startObserve, { once: true })
  setInterval(schedule, 1500)

  // 页面加载后直接进入实时采集（不再弹「是否刷新」确认）：
  // 想停止评论/自动化用侧边栏「一键暂停」即可。
  if (consumeSelfNavigation()) {
    liveArmed = true
    chrome.storage.local.remove(LIVE_REFRESH_KEY).catch(() => {})
  } else {
    chrome.storage.local.get(MONITOR_KEY).then((r) => {
      if (r?.[MONITOR_KEY]?.enabled) {
        liveArmed = true
        chrome.storage.local.remove(LIVE_REFRESH_KEY).catch(() => {})
        scanDomIntoPool()
        scan().catch(() => {})
      }
    }).catch(() => {})
  }
  scan()

  // 用户在侧边栏点击「刷新实时流」后才正式采集并覆盖实时流
  chrome.runtime.onMessage.addListener((msg: any, _s, sendResponse) => {
    if (msg?.type !== 'XENV_LIVE_REFRESH') return
    liveArmed = true
    chrome.storage.local.remove(LIVE_REFRESH_KEY).catch(() => {})
    // 立即回执，避免采集耗时导致消息通道被关闭
    sendResponse({ ok: true })
    ;(async () => {
      scanDomIntoPool()
      await scan()
      await syncSnapshot()
    })().catch(() => {})
  })

  // 网络钩子推文：一次响应即可拿到几十条（含浏览量），是「一次 50 条」的主要来源
  window.addEventListener('message', (e) => {
    if (e.source !== window) return
    const d: any = e.data
    if (!d?.__xenv || d.type !== 'XENV_TWEETS' || !Array.isArray(d.tweets)) return
    absorbHookTweets(d.tweets)
    syncSnapshot().catch(() => {})
  })

  // X 顶部会出现「显示 209 则贴文」的新帖提示：自动化开启时主动点击载入新帖
  let autoRunOn = false
  let autoPaused = false
  chrome.storage.local.get(['autoRunSettings', 'autoState'])
    .then((r) => {
      autoRunOn = !!(r as any)?.autoRunSettings?.enabled
      autoPaused = !!(r as any)?.autoState?.paused
    })
    .catch(() => {})
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.autoRunSettings) autoRunOn = !!(changes.autoRunSettings.newValue as any)?.enabled
    if (changes.autoState) autoPaused = !!(changes.autoState.newValue as any)?.paused
  })
  const findShowNewPosts = (): HTMLElement | null => {
    const re = /(顯示|显示|show)\s*[\d,]+\s*(則|则|条|條|posts?|tweets?)/i
    const els = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], div, span'))
      .filter((el) => {
        if (el.closest('article')) return false
        const r = el.getBoundingClientRect()
        if (r.width < 2 || r.height < 2) return false
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim()
        return t.length > 0 && t.length < 40 && re.test(t)
      })
    const hit = els[els.length - 1]
    if (!hit) return null
    return (hit.closest('button, [role="button"]') as HTMLElement) ?? hit
  }
  const clickShowNewPosts = async () => {
    if (!liveArmed || !autoRunOn || !isListPage() || document.visibilityState !== 'visible') return
    const btn = findShowNewPosts()
    if (!btn) return
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    btn.click()
    await new Promise((r) => setTimeout(r, 1500))
    scanDomIntoPool()
    await syncSnapshot()
  }
  setInterval(() => { clickShowNewPosts().catch(() => {}) }, 3000)

  // ---------- 无人值守模式：鼠标长时间不动时，监控自动化是否卡住并自愈 ----------
  const IDLE_MS = 60_000        // 60 秒无鼠标/键盘操作 → 无人值守
  const STUCK_MS = 120_000      // 120 秒没有任何进展 → 判定卡住
  const RECOVER_COOLDOWN = 60_000
  let lastUserAt = Date.now()
  let lastAutoActivityAt = Date.now()
  let lastRecoveryAt = 0
  let unattended = false
  const onUserInput = (e: Event) => {
    if ((e as any).isTrusted) lastUserAt = Date.now()
  }
  for (const t of ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'] as const) {
    window.addEventListener(t, onUserInput, { passive: true })
  }
  // 自动引擎的进展（评论倒计时/状态变化/回复结果）也算活动，避免误判卡住
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.commentPace || changes.autoStatusDetail || changes.lastReplyResult || changes.detected) {
      lastAutoActivityAt = Date.now()
    }
  })
  const setUnattended = (on: boolean) => {
    if (on === unattended) return
    unattended = on
    chrome.storage.local.set({
      unattendedMode: on ? { on: true, since: Date.now() } : { on: false },
    }).catch(() => {})
  }
  const recoverStuck = async () => {
    // 1) 先点首页图标（X 会重新拉取首页时间线）
    const home = document.querySelector<HTMLElement>(
      'a[data-testid="AppTabBar_Home_Link"], a[aria-label="Home"], a[aria-label="主页"], a[href="/home"]',
    )
    if (home && !home.closest('article')) {
      home.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
      home.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
      home.click()
      await new Promise((r) => setTimeout(r, 5000))
      if (Date.now() - lastFeedChangeAt < STUCK_MS) return
    }
    // 2) 仍卡住：解除 beforeunload 后真正刷新页面
    window.postMessage({ __xenv: true, type: 'XENV_SUPPRESS_UNLOAD' }, '*')
    markSelfNavigation()
    window.setTimeout(() => {
      try { location.reload() } catch { /* noop */ }
    }, 200)
  }
  window.setInterval(() => {
    if (!liveArmed || !autoRunOn || autoPaused) { setUnattended(false); return }
    const idle = Date.now() - lastUserAt > IDLE_MS
    setUnattended(idle)
    if (!idle) return
    const lastActivity = Math.max(lastFeedChangeAt, lastAutoActivityAt, lastRecoveryAt)
    if (Date.now() - lastActivity < STUCK_MS) return
    if (Date.now() - lastRecoveryAt < RECOVER_COOLDOWN) return
    lastRecoveryAt = Date.now()
    chrome.storage.local.set({ autoRecoveryAt: lastRecoveryAt }).catch(() => {})
    recoverStuck().catch(() => {})
  }, 10_000)

  // 清理：只保留最近 24h 的历史条目
  setInterval(async () => {
    const cur = await getDetected()
    const cutoff = Date.now() - 24 * 3600 * 1000
    if (cur.some((x) => x.time < cutoff)) {
      await chrome.storage.local.set({ detected: cur.filter((x) => x.time >= cutoff) })
    }
  }, 60_000)
}
