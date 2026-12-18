// 已发布内容监控 + 评论监听（运行在 x.com 内容脚本里）
// 数据来源双通道：
// 1) 网络钩子旁路解析到的推文指标（window message: XENV_TWEETS）
// 2) 当前页面DOM里可见推文的指标（兜底）
// 评论监听：只监听「自己已发布帖子」详情页下的新评论，加入待回复队列（默认不自动发送）。
import {
  getTweetArticles, getTweetIdFromArticle, getTweetText, getTweetAuthorHandle, readTweetMetrics,
} from './viral/dom'
import { getPublishTasks, recordTaskMetrics, getCommentReplySettings } from '../shared/publish'
import { addDetected } from '../shared/monitor'
import { isSensitive } from '../shared/moderation'

const ACCOUNT_KEY = 'accountData'
const DETECTED_SET = new Set<string>()   // 本次会话已入队的评论 id，减少存储读写

async function getSelfHandle(): Promise<string> {
  try {
    const r = await chrome.storage.local.get([ACCOUNT_KEY, 'accountPing'])
    const h = String(r?.[ACCOUNT_KEY]?.handle || r?.accountPing?.handle || '').replace(/^@/, '').toLowerCase()
    if (h) return h
  } catch { /* noop */ }
  // 兜底：从页面左侧导航的「个人资料」入口取当前登录账号
  try {
    const href = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href') || ''
    const m = href.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/)
    if (m) return m[1].toLowerCase()
  } catch { /* noop */ }
  return ''
}

function currentStatusId(): string | null {
  return location.pathname.match(/\/status\/(\d+)/)?.[1] ?? null
}

// ---------- 指标回写 ----------
const lastSig = new Map<string, { sig: string; at: number }>()

async function applyMetrics(postId: string, m: { views: number; likes: number; retweets: number; replies: number; bookmarks: number }) {
  const sig = `${m.views}|${m.likes}|${m.retweets}|${m.replies}|${m.bookmarks}`
  const prev = lastSig.get(postId)
  const now = Date.now()
  if (prev && prev.sig === sig && now - prev.at < 60_000) return
  lastSig.set(postId, { sig, at: now })
  await recordTaskMetrics(postId, m).catch(() => {})
}

async function scanVisibleMetrics(): Promise<number> {
  const tasks = await getPublishTasks()
  const ids = new Set(tasks.map((t) => t.postId).filter(Boolean))
  if (!ids.size) return 0
  let scanned = 0
  for (const article of getTweetArticles()) {
    const id = getTweetIdFromArticle(article)
    if (!id || !ids.has(id)) continue
    try {
      const m = readTweetMetrics(article, id)
      if (!m.views && !m.likes && !m.retweets && !m.replies) continue
      await applyMetrics(id, m)
      scanned++
    } catch { /* 单条解析失败不影响其他 */ }
  }
  return scanned
}

// ---------- 评论监听 ----------
let commentBusy = false

async function scanOwnPostComments() {
  if (commentBusy) return
  const postId = currentStatusId()
  if (!postId) return
  const settings = await getCommentReplySettings()
  if (!settings.enabled) return

  const tasks = await getPublishTasks()
  const task = tasks.find((t) => t.postId === postId)
  if (!task) return

  commentBusy = true
  try {
    const self = await getSelfHandle()
    const articles = getTweetArticles()
    const focal = articles[0] ?? null
    const focalId = focal ? getTweetIdFromArticle(focal) : null
    let queued = 0

    for (const article of articles) {
      if (queued >= Math.max(1, settings.maxPerScan)) break
      if (article === focal) continue
      const id = getTweetIdFromArticle(article)
      if (!id || id === postId || (focalId && id === focalId)) continue
      if (DETECTED_SET.has(id)) continue
      const author = getTweetAuthorHandle(article)
      if (!author || (self && author.toLowerCase() === self)) continue
      const text = getTweetText(article)
      if (!text || text.length < Math.max(2, settings.minCommentLength)) continue
      if (isSensitive(text)) continue

      DETECTED_SET.add(id)
      const added = await addDetected([{
        id,
        url: `https://x.com/${author}/status/${id}`,
        author,
        text: text.slice(0, 300),
        time: Date.now(),
        status: 'pending',
        isReply: true,
        inReplyTo: self || undefined,
        source: 'comment',
        // 把原帖正文作为线程上文，生成回复时不会脱离语境
        thread: [task.text.slice(0, 280)],
      }]).catch(() => 0)
      if (added) queued++
    }
  } finally {
    commentBusy = false
  }
}

// ---------- 通知监听：别人回复 / 提及我 ----------
// 与「自己帖子详情页下的评论监听」互补：覆盖别人回复我的评论、在任意帖子下 @ 我的场景。
// 生成阶段会打开该回复的详情页，读取原帖、我之前的回复（对话上文）与对方最新回复。
const NOTIF_SEEN = new Set<string>()

// 从 /user/status/123 解析出作者与状态 id
function parseStatusHref(href: string): { author: string; id: string } | null {
  const m = String(href || '').match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/)
  return m ? { author: m[1], id: m[2] } : null
}

export interface NotifScanDebug {
  at: number
  path: string
  ok: boolean
  reason?: string
  self?: string
  cells: number
  links: number
  captured: number
}
let lastNotifScanAt = 0

function saveNotifDebug(d: NotifScanDebug) {
  if (Date.now() - lastNotifScanAt < 3000) return // 避免高频写库
  lastNotifScanAt = Date.now()
  chrome.storage.local.set({ notifScanDebug: d }).catch(() => {})
}

// 取通知卡片里的推文正文：优先 tweetText，兜底取最长的 [lang] 文本块
function extractCellText(cell: HTMLElement): string {
  const t = cell.querySelector('[data-testid="tweetText"]')?.textContent || ''
  if (t.trim()) return t.trim()
  const langs = Array.from(cell.querySelectorAll('[lang]'))
    .map((e) => (e.textContent || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  return langs[0] || ''
}

// 通知页结构不稳定：直接按 cellInnerDiv 扫描，再从状态链接反推作者/推文，
// 比依赖 article[data-testid="tweet"] 更稳。点赞/转发通知的链接指向我自己的帖子 → 被 author===self 过滤。
export async function scanNotifications(): Promise<number> {
  const dbg: NotifScanDebug = { at: Date.now(), path: location.pathname, ok: false, cells: 0, links: 0, captured: 0 }
  if (!/^\/notifications(\/|$)/.test(location.pathname)) return 0
  const settings = await getCommentReplySettings()
  if (!settings.enabled) {
    dbg.reason = '评论自动回复未开启'
    saveNotifDebug(dbg)
    return 0
  }
  const self = await getSelfHandle()
  dbg.self = self
  if (!self) {
    dbg.reason = '未识别当前登录账号'
    saveNotifDebug(dbg)
    return 0
  }

  let cells = Array.from(document.querySelectorAll<HTMLElement>(
    '[data-testid="cellInnerDiv"], [data-testid="notification"]',
  ))
  // 兜底：通知页结构变化时，直接扫所有 article
  if (!cells.length) cells = Array.from(document.querySelectorAll<HTMLElement>('article'))
  dbg.cells = cells.length
  let queued = 0
  let links = 0
  const max = Math.max(1, settings.maxPerScan)
  for (const cell of cells) {
    if (queued >= max) break
    // 收集该通知里的推文状态链接，优先取「非我本人」的那条（回复/提及本身）
    const parsedList = Array.from(cell.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))
      .filter((a) => !/\/(analytics|photo|video)\//.test(a.getAttribute('href') || ''))
      .map((a) => parseStatusHref(a.getAttribute('href') || ''))
      .filter(Boolean) as { author: string; id: string }[]
    links += parsedList.length
    if (!parsedList.length) continue
    const target = parsedList.find((p) => p.author.toLowerCase() !== self) || parsedList[0]
    if (!target || NOTIF_SEEN.has(target.id)) continue
    if (target.author.toLowerCase() === self) continue // 点赞/转发等链接指向我自己的帖子
    const text = extractCellText(cell)
    if (!text || text.length < Math.max(2, settings.minCommentLength)) continue
    if (isSensitive(text)) continue
    // 只处理近 48 小时的新通知，避免一打开通知页就把历史回复全排进队列
    const dt = cell.querySelector('time[datetime]')?.getAttribute('datetime')
    if (dt) {
      const at = new Date(dt).getTime()
      if (Number.isFinite(at) && Date.now() - at > 48 * 3600_000) continue
    }

    NOTIF_SEEN.add(target.id)
    // 不带 thread：自动化打开详情页后会抓到「原帖 + 我之前的回复 + 对方最新回复」
    const added = await addDetected([{
      id: target.id,
      url: `https://x.com/${target.author}/status/${target.id}`,
      author: target.author,
      text: text.slice(0, 300),
      time: Date.now(),
      status: 'pending',
      isReply: true,
      inReplyTo: self,
      source: 'comment',
      thread: [],
    }]).catch(() => 0)
    if (added) {
      queued++
      console.info('[FlowLens][通知监听] 已采集待回复：', `@${target.author}`, text.slice(0, 40))
    }
  }
  dbg.links = links
  dbg.captured = queued
  dbg.ok = true
  dbg.reason = cells.length === 0 ? '通知页没有可扫描的卡片' : (queued ? `新采集 ${queued} 条` : '没有新的回复/提及')
  saveNotifDebug(dbg)
  return queued
}

// ---------- 初始化 ----------
export function initPublishWatch() {
  // 1) 网络钩子指标（只更新已追踪的帖子）
  window.addEventListener('message', (e) => {
    if (e.source !== window) return
    const d: any = e.data
    if (!d?.__xenv || d.type !== 'XENV_TWEETS' || !Array.isArray(d.tweets)) return
    for (const t of d.tweets) {
      if (!t?.id) continue
      applyMetrics(String(t.id), {
        views: Number(t.views) || 0,
        likes: Number(t.likes) || 0,
        retweets: Number(t.retweets) || 0,
        replies: Number(t.replies) || 0,
        bookmarks: Number(t.bookmarks) || 0,
      })
    }
  })

  // 2) DOM 兜底 + 评论轮询 + 通知轮询
  window.setInterval(() => { scanVisibleMetrics().catch(() => {}) }, 20_000)
  window.setInterval(() => { scanOwnPostComments().catch(() => {}) }, 8_000)
  window.setInterval(() => { scanNotifications().catch(() => {}) }, 6_000)
  window.setTimeout(() => { scanVisibleMetrics().catch(() => {}) }, 3000)
  window.setTimeout(() => { scanOwnPostComments().catch(() => {}) }, 5000)
  window.setTimeout(() => { scanNotifications().catch(() => {}) }, 4000)

  // 3) 供后台手动触发一次刷新
  chrome.runtime.onMessage.addListener((msg: any, _s, sendResponse) => {
    if (msg?.type === 'XENV_SCAN_PUBLISH_METRICS') {
      scanVisibleMetrics().then((n) => sendResponse({ ok: true, scanned: n })).catch(() => sendResponse({ ok: false }))
      return true
    }
    if (msg?.type === 'XENV_SCAN_NOTIFICATIONS') {
      scanNotifications().then((n) => sendResponse({ ok: true, captured: n })).catch(() => sendResponse({ ok: false }))
      return true
    }
  })
}
