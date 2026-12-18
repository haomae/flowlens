// 爆款监测内容脚本：徽章 / 流速榜 / 热帖过滤 / 广告清理 / 内容屏蔽 / 数据卡
import {
  ViralSettings, TweetSnapshot, DEFAULT_VIRAL_SETTINGS, VIRAL_SETTINGS_KEY,
  getViralSettings, patchViralSettings, computeScore, computeVelocity, formatCompact, detectLang,
  scopeFromPath, TIER_ICON, TIER_LABEL,
} from '../../shared/viral'
import { VIRAL_CSS } from './styles'
import { applyAdPrune, applyContentFilter, isPromotedArticle } from './filter'
import {
  getTweetArticles, getTweetIdFromArticle as resolveTweetId, getTweetText, getTweetAuthorHandle,
  getTweetAuthorAnchor, getTweetUserNameBlock, getTweetActionGroup, getTweetTime, getTweetCreatedAt,
  readTweetMetrics, ownElement, setRowHidden, isRowHidden,
} from './dom'
import { setupCopyMarkdown } from './copy'
import { setupImageTools, scanLongImages } from './image'
import { showToast } from './toast'
import { createLeaderboardMount } from './Leaderboard'
import type { LeaderboardMount, LbRow } from './Leaderboard'

let settings: ViralSettings = { ...DEFAULT_VIRAL_SETTINGS }
const store = new Map<string, TweetSnapshot>()

const PLUGIN_INFO = (() => {
  try {
    const m = chrome.runtime.getManifest()
    return { name: m.name || 'FlowLens', version: m.version || '' }
  } catch {
    return { name: 'FlowLens', version: '' }
  }
})()
let settingsReady = false

// ---------- 页面注入网络钩子 ----------
let hookReady = false
const HOOK_VERSION = '2026-12-05g'

function injectHook() {
  const root = document.documentElement
  if (!root) return
  if (root.dataset.xenvHook === HOOK_VERSION) return
  root.dataset.xenvHook = HOOK_VERSION
  // 优先由后台以 MAIN world 注入，避免页面 CSP 拦截
  try {
    chrome.runtime.sendMessage({ type: 'XENV_INJECT_HOOK' }, () => {
      if (chrome.runtime.lastError) injectHookByScript()
    })
  } catch {
    injectHookByScript()
  }
  // 2.5s 内未收到 READY，则用 script 标签兜底注入
  window.setTimeout(() => { if (!hookReady) injectHookByScript() }, 2500)
}

function injectHookByScript() {
  try {
    const s = document.createElement('script')
    s.src = chrome.runtime.getURL('xenv-net-hook.js')
    s.async = false
    s.onload = () => s.remove()
    ;(document.head || document.documentElement).appendChild(s)
  } catch { /* noop */ }
}

function injectStyles() {
  const parent = document.head || document.documentElement
  if (!parent) return
  let style = document.getElementById('xenv-style') as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = 'xenv-style'
    parent.appendChild(style)
  }
  // 扩展更新后覆盖旧样式，确保新样式生效
  if (style.textContent !== VIRAL_CSS) style.textContent = VIRAL_CSS
}

// ---------- 数据接收 ----------
function handleIncoming(raw: any) {
  if (!raw || !Array.isArray(raw)) return
  let changed = false
  for (const t of raw) {
    if (!t?.id || !t.createdAt) continue
    const prev = store.get(t.id)
    if (!prev || prev.views !== t.views || prev.likes !== t.likes || prev.retweets !== t.retweets) changed = true
    store.set(t.id, {
      id: t.id,
      screenName: t.screenName || '',
      views: Number(t.views) || 0,
      likes: Number(t.likes) || 0,
      retweets: Number(t.retweets) || 0,
      replies: Number(t.replies) || 0,
      bookmarks: Number(t.bookmarks) || 0,
      createdAt: t.createdAt,
      text: String(t.text || ''),
      isReply: !!t.isReply,
    })
  }
  if (changed) scheduleTick()
}

// ---------- DOM 提取 ----------
function getTweetIdFromArticle(article: Element): string | null {
  return resolveTweetId(article, new Set(store.keys()))
}

// 无网络数据时的 DOM 兜底：正文/作者/时间/互动均走统一兼容层
function getTweetData(article: Element, id: string): TweetSnapshot | null {
  const cached = store.get(id)
  if (cached) return cached
  // DOM 兜底：每一步单独容错，任何一项解析失败都不丢弃整条推文
  let createdAt: string | null = null
  try { createdAt = getTweetCreatedAt(article) } catch { /* ignore */ }
  if (!createdAt) return null
  let metrics = { views: 0, likes: 0, retweets: 0, replies: 0, bookmarks: 0 }
  try { metrics = readTweetMetrics(article, id) } catch { /* ignore */ }
  let screenName = ''
  try { screenName = getTweetAuthorHandle(article) } catch { /* ignore */ }
  let text = ''
  try { text = getTweetText(article) } catch { /* ignore */ }
  const data: TweetSnapshot = {
    id,
    screenName,
    views: metrics.views,
    likes: metrics.likes,
    retweets: metrics.retweets,
    replies: metrics.replies,
    bookmarks: metrics.bookmarks,
    createdAt,
    text,
  }
  if (!data.views && !data.likes && !data.retweets && !data.replies && !data.bookmarks) return null
  store.set(id, data)
  return data
}

// ---------- 徽章 + 数据卡 ----------
let tipEl: HTMLElement | null = null
function getTip(): HTMLElement {
  if (!tipEl) {
    tipEl = document.createElement('div')
    tipEl.className = 'xenv-tip'
    document.body.appendChild(tipEl)
  }
  return tipEl
}
function hideTip() { if (tipEl) tipEl.style.display = 'none' }

function renderBadges() {
  getTweetArticles().forEach((article) => {
    const existing = article.querySelector('.xenv-badge') as HTMLElement | null
    if (!settings.badges) { existing?.remove(); return }
    const id = getTweetIdFromArticle(article)
    if (!id) return
    const data = getTweetData(article, id)
    if (!data) return
    const metric = computeScore(data, settings)
    if (existing && existing.dataset.xenvBadgeId === id) {
      existing.className = `xenv-badge xenv-badge--${metric.tier}${settings.badgeStyle === 'inline' ? ' xenv-badge--inline' : ''}`
      const iconEl = existing.querySelector('.xenv-badge__icon')
      const numEl = existing.querySelector('.xenv-badge__num')
      if (iconEl) iconEl.textContent = TIER_ICON[metric.tier]
      if (numEl) numEl.textContent = formatCompact(metric.velocity)
      return
    }
    existing?.remove()

    const caretBtn = ownElement<HTMLElement>(article, '[data-testid="caret"]')
    const userName = getTweetUserNameBlock(article)
    const authorAnchor = getTweetAuthorAnchor(article)
    let headerRow: HTMLElement | null = null
    let el: HTMLElement | null = (caretBtn || userName || authorAnchor)?.parentElement ?? null
    while (el && el !== article) {
      const cs = getComputedStyle(el)
      if (cs.display === 'flex' && cs.flexDirection === 'row'
        && ((userName && el.contains(userName)) || (authorAnchor && el.contains(authorAnchor)))
        && (caretBtn || el.children.length > 1)) {
        headerRow = el
        break
      }
      el = el.parentElement
    }
    if (!headerRow) headerRow = (userName ?? authorAnchor)?.parentElement ?? null

    const { velocity, score, tier } = computeScore(data, settings)
    const vLabel = formatCompact(velocity)
    const badge = document.createElement('span')
    badge.className = `xenv-badge xenv-badge--${tier}${settings.badgeStyle === 'inline' ? ' xenv-badge--inline' : ''}`
    badge.dataset.xenvBadgeId = id
    badge.innerHTML = `<span class="xenv-badge__icon">${TIER_ICON[tier]}</span><span class="xenv-badge__num">${vLabel}</span><span class="xenv-badge__unit">/h</span>`

    badge.addEventListener('mouseenter', () => {
      const cur = getTweetData(article, id) || data
      const m = computeScore(cur, settings)
      const posted = new Date(cur.createdAt)
      const postedStr = Number.isNaN(posted.getTime()) ? '' : posted.toLocaleString('zh-CN')
      const tip = getTip()
      tip.innerHTML = `<span class="xenv-tip__head">${TIER_ICON[m.tier]} ${TIER_LABEL[m.tier]} · 爆帖指数 ${m.score}</span>` +
        `浏览 <b>${cur.views.toLocaleString()}</b>\n` +
        `点赞 <b>${cur.likes.toLocaleString()}</b>\n` +
        `转发 <b>${cur.retweets.toLocaleString()}</b>\n` +
        `回复 <b>${cur.replies.toLocaleString()}</b>\n` +
        `书签 <b>${cur.bookmarks.toLocaleString()}</b>\n` +
        `流速 <b>${formatCompact(m.velocity)}/h</b>\n` +
        `发布 ${postedStr}\n` +
        `<span style="opacity:.55">由 ${escapeHtml(PLUGIN_INFO.name)} 提供</span>`
      const rect = badge.getBoundingClientRect()
      tip.style.display = 'block'
      tip.style.top = `${rect.bottom + 6}px`
      const tipWidth = tip.offsetWidth
      tip.style.left = `${Math.max(8, rect.right - tipWidth)}px`
    })
    badge.addEventListener('mouseleave', () => hideTip())

    if (headerRow) {
      headerRow.insertBefore(badge, headerRow.lastElementChild)
    } else {
      const group = getTweetActionGroup(article)
      if (!group?.parentElement) return
      group.parentElement.insertBefore(badge, group)
    }
  })
}

// ---------- 书签收藏数 ----------
function renderBookmarkCounts() {
  const articles = getTweetArticles()
  if (!settings.bookmarkCount) {
    document.querySelectorAll('.xenv-bm').forEach((el) => el.remove())
    return
  }
  articles.forEach((article) => {
    const id = getTweetIdFromArticle(article)
    if (!id) return
    const data = getTweetData(article, id)
    if (!data || !data.bookmarks) return
    const btn = ownElement<HTMLElement>(article, 'button[data-testid="bookmark"], button[data-testid="removeBookmark"]')
      ?? Array.from(article.querySelectorAll<HTMLElement>('button'))
        .find((b) => /bookmark|书签|收藏/i.test(b.getAttribute('aria-label') || ''))
    if (!btn) return
    if (btn.querySelector('.xenv-bm')) return
    const span = document.createElement('span')
    span.className = 'xenv-bm'
    span.textContent = formatCompact(data.bookmarks)
    btn.appendChild(span)
  })
}

// ---------- 仅看热帖 ----------
function applyHotFilter() {
  const scope = scopeFromPath()
  const active = settings.hotOnly && settings.hotScopes.includes(scope)
  const articles = getTweetArticles()
  const focal = scope === 'status' ? articles[0] ?? null : null
  const toHide: HTMLElement[] = []

  articles.forEach((article) => {
    if (!active || article === focal) { setRowHidden(article, 'xenv-hot-hidden', false); return }
    const id = getTweetIdFromArticle(article)
    if (!id) { setRowHidden(article, 'xenv-hot-hidden', false); return }
    const data = getTweetData(article, id)
    if (!data) { setRowHidden(article, 'xenv-hot-hidden', false); return }
    const v = computeVelocity(data)
    if (v < settings.trendingThreshold) toHide.push(article)
    else setRowHidden(article, 'xenv-hot-hidden', false)
  })

  // 保护：如果会把整页可见推文全部隐藏（页面看起来就是全白），则不隐藏，保证时间线正常显示
  if (active && articles.length > 0 && toHide.length === articles.length) {
    toHide.forEach((article) => setRowHidden(article, 'xenv-hot-hidden', false))
    return
  }
  toHide.forEach((article) => setRowHidden(article, 'xenv-hot-hidden', true))
}

// ---------- 流速榜 ----------
let lbMount: LeaderboardMount | null = null
let selectedId: string | null = null
let lastScrollY: number | null = null

function renderLeaderboard() {
  const hasArticle = getTweetArticles().length > 0
  if (!settings.leaderboard || !hasArticle) {
    if (lbMount) { lbMount.unmount(); lbMount = null }
    return
  }
  if (!lbMount) {
    try { lbMount = createLeaderboardMount() } catch (e) { console.warn('[FlowLens] 流速榜挂载异常：', e); return }
  }
  let rows: LbRow[] = []
  try {
    rows = collectRanked().slice(0, 80).map((r) => ({
      id: r.id, velocity: r.velocity, views: r.views, handle: r.handle, text: r.text, tier: r.tier, score: r.score,
      lang: detectLang(r.text),
    }))
  } catch (e) {
    // 单条推文解析异常不能导致整个榜单空白
    console.warn('[FlowLens] 流速榜数据解析异常：', e)
  }
  try {
    lbMount.render({
      settings,
      rows,
      diag: lastRankDiag,
      onJump: jumpTo,
      onClose: () => {
        // 关闭面板 = 收成小胶囊（总开关仍在），不会彻底移除功能
        settings = { ...settings, leaderboardVisible: false }
        patchViralSettings({ leaderboardVisible: false }).catch(() => {})
      },
      onToggleHot: (on) => {
        settings = { ...settings, hotOnly: on }
        patchViralSettings({ hotOnly: on }).catch(() => {})
        applyHotFilter()
        showToast(on ? `仅看热帖已开启（≥${formatCompact(settings.trendingThreshold)}/h）` : '仅看热帖已关闭')
      },
      onChange: (patch) => {
        settings = { ...settings, ...patch }
        patchViralSettings(patch).catch(() => {})
        applyHotFilter()
        renderLeaderboard()
      },
      onOpenSettings: openViralSettingsFloating,
      onRefresh: () => { scheduleTick() },
    })
  } catch (e) {
    console.warn('[FlowLens] 流速榜渲染异常：', e)
  }
}

interface RankRow { id: string; article: Element; velocity: number; views: number; handle: string; text: string; tier: 'green' | 'orange' | 'red'; score: number }

// 诊断信息：当前页推文数 / 可计算数 / 解析异常数 / 首个异常信息，用于空态提示与排障
let lastRankDiag: { articles: number; candidates: number; errors: number; firstError?: string; storeSize?: number } = { articles: 0, candidates: 0, errors: 0 }

function collectRanked(): RankRow[] {
  const out: RankRow[] = []
  const seen = new Set<string>()
  lastRankDiag = { articles: 0, candidates: 0, errors: 0, storeSize: store.size }
  const articles = getTweetArticles()
  lastRankDiag.articles = articles.length
  for (const article of articles) {
    // 单条推文解析异常只跳过该条，绝不影响整页榜单
    try {
      if (isRowHidden(article, 'xenv-hot-hidden', 'xenv-ad-hidden')) continue
      try { if (isPromotedArticle(article)) continue } catch { /* 广告判定失败不阻断 */ }
      let id: string | null = null
      try { id = getTweetIdFromArticle(article) } catch { /* 取 id 失败则跳过该条 */ }
      if (!id || seen.has(id)) continue
      const data = getTweetData(article, id)
      if (!data) continue
      const { velocity, tier, score } = computeScore(data, settings)
      // 作者信息单独容错：解析失败也不能丢掉这条数据
      let handle = data.screenName || ''
      if (!handle) { try { handle = getTweetAuthorHandle(article) } catch { /* ignore */ } }
      if (!handle) {
        try { handle = getTweetUserNameBlock(article)?.querySelector('span')?.textContent?.trim() || '' } catch { /* ignore */ }
      }
      seen.add(id)
      lastRankDiag.candidates++
      out.push({ id, article, velocity, views: data.views, handle, text: data.text, tier, score })
    } catch (e) {
      lastRankDiag.errors++
      if (!lastRankDiag.firstError) {
        lastRankDiag.firstError = String((e as any)?.message || e)
        console.warn('[FlowLens] 流速榜单条解析失败：', e)
      }
    }
  }
  return out.sort((a, b) => b.velocity - a.velocity)
}

function jumpTo(id: string) {
  const row = collectRanked().find((r) => r.id === id)
  const article = row?.article ?? getTweetArticles().find((a) => getTweetIdFromArticle(a) === id)
  if (!article) { showToast('这条推文已不在当前页面'); return }
  if (lastScrollY === null) lastScrollY = window.scrollY
  selectedId = id
  article.scrollIntoView({ behavior: 'smooth', block: 'center' })
  renderLeaderboard()
}

// ---------- 悬浮设置窗（在 x.com 内打开，不跳转新标签页） ----------
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

let settingsOpen = false

async function openViralSettingsFloating() {
  if (settingsOpen) return
  settingsOpen = true
  try {
    // 按需加载设置浮层（含组件库），避免拖垮主内容脚本
    const mod = await import('./SettingsOverlay')
    mod.mountViralSettingsOverlay(() => { settingsOpen = false })
  } catch (e) {
    settingsOpen = false
    console.warn('[FlowLens] 悬浮设置加载失败，改为打开设置页', e)
    window.open(chrome.runtime.getURL('src/options/index.html#viral'), '_blank')
  }
}

// ---------- 调度 ----------
let tickTimer: number | undefined
function scheduleTick() {
  clearTimeout(tickTimer)
  tickTimer = window.setTimeout(tick, 220)
}

let lastPath = location.pathname
function step(name: string, fn: () => void) {
  try { fn() } catch (e) { console.warn(`[FlowLens] ${name} 异常：`, e) }
}
function tick() {
  if (!settingsReady) return
  step('样式', injectStyles)
  if (location.pathname !== lastPath) {
    lastPath = location.pathname
    selectedId = null
    lastScrollY = null
    hideTip()
  }
  // 各自独立兜底：任一模块异常不影响流速榜渲染
  step('徽章', renderBadges)
  step('书签数', renderBookmarkCounts)
  step('广告清理', () => applyAdPrune(settings))
  step('内容屏蔽', () => applyContentFilter(settings))
  step('热帖过滤', applyHotFilter)
  step('流速榜', renderLeaderboard)
  step('入口按钮', syncLauncher)
  step('长图', scanLongImages)
}

// ---------- 流速榜入口（关闭后仍可再次打开） ----------
let launcherEl: HTMLElement | null = null

function syncLauncher() {
  if (!settingsReady) return
  // 总开关关闭时不允许出现任何流速榜浮层/小按钮；展开状态由小胶囊控制
  if (!settings.leaderboard) {
    document.querySelectorAll('.xenv-launcher').forEach((n) => n.remove())
    launcherEl = null
    return
  }
  // 旧版「入口按钮」已废弃：关闭面板改为停靠小胶囊（可拖动）
  document.querySelectorAll('.xenv-launcher').forEach((n) => n.remove())
  launcherEl = null
}

async function loadSettings() {
  settings = await getViralSettings()
  settingsReady = true
  injectStyles()
  // 清理关闭项
  if (!settings.badges) document.querySelectorAll('.xenv-badge').forEach((el) => el.remove())
  tick()
}

export function initViralMonitor() {
  try {
    startViralMonitor()
  } catch (e) {
    console.warn('[FlowLens] 爆款监测启动异常：', e)
  }
}

function startViralMonitor() {
  injectStyles()

  window.addEventListener('message', (event) => {
    if (event.source !== window) return
    if (event.data?.__xenv && event.data.type === 'XENV_READY') { hookReady = true; return }
    if (event.data?.__xenv && event.data.type === 'XENV_TWEETS') handleIncoming(event.data.tweets)
  })

  // 监听注册后再注入，避免错过 READY 握手
  injectHook()
  // 请求钩子重放最近解析到的推文（对齐原版重放缓冲，解决冷启动漏数据）
  const hello = () => {
    try { window.postMessage({ __xenv: true, type: 'XENV_HOOK_HELLO' }, '*') } catch { /* noop */ }
  }
  hello()
  window.setTimeout(hello, 400)
  window.setTimeout(hello, 1500)
  window.setTimeout(hello, 3000)

  setupCopyMarkdown(() => settings)
  setupImageTools(() => settings)

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'XENV_PING') { sendResponse?.({ ok: true }); return true }
    if (msg?.type === 'XENV_OPEN_SETTINGS') openViralSettingsFloating()
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[VIRAL_SETTINGS_KEY]) return
    settings = { ...DEFAULT_VIRAL_SETTINGS, ...changes[VIRAL_SETTINGS_KEY].newValue }
    if (!settings.badges) document.querySelectorAll('.xenv-badge').forEach((el) => el.remove())
    if (!settings.bookmarkCount) document.querySelectorAll('.xenv-bm').forEach((el) => el.remove())
    if (!settings.adPrune) document.querySelectorAll('.xenv-ad-hidden').forEach((el) => el.classList.remove('xenv-ad-hidden'))
    if (!settings.contentFilter?.enabled) document.querySelectorAll('.xenv-cf-hidden').forEach((el) => el.classList.remove('xenv-cf-hidden'))
    if (!settings.hotOnly) document.querySelectorAll('.xenv-hot-hidden').forEach((el) => el.classList.remove('xenv-hot-hidden'))
    tick()
  })

  let moTimer: number | undefined
  const observer = new MutationObserver(() => {
    clearTimeout(moTimer)
    moTimer = window.setTimeout(scheduleTick, 500)
  })
  const attachObserver = () => {
    const root = document.body || document.documentElement
    if (!root) { window.setTimeout(attachObserver, 50); return }
    observer.observe(root, { childList: true, subtree: true })
  }
  attachObserver()

  let scrollTimer: number | undefined
  window.addEventListener('scroll', () => {
    if (!settings.leaderboard) return
    clearTimeout(scrollTimer)
    scrollTimer = window.setTimeout(() => renderLeaderboard(), 260)
  }, { passive: true })
  window.addEventListener('resize', () => scheduleTick())

  // 点击空白处关闭数据卡
  document.addEventListener('pointerdown', (e) => {
    const target = e.target as Element
    if (!target.closest?.('.xenv-badge, .xenv-tip')) hideTip()
  }, true)

  loadSettings().catch(() => { settingsReady = true })
  // 静态页面首屏兜底
  window.setTimeout(tick, 800)
  window.setInterval(tick, 2800)
}

// document_start：由主内容脚本导入后立即调用
