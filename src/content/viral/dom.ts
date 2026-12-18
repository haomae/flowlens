// 统一的推文 DOM 解析层：兼容 X 旧版 data-testid 与新版（article 不再稳定带 data-testid）结构。
// 徽章、流速榜、热帖过滤、书签数、内容屏蔽、AI 按钮注入都从这里取推文与字段。

export function isTopLevelArticle(el: Element): boolean {
  return el.closest('article') === el
}

function hasStatusLink(article: Element): boolean {
  return !!article.querySelector('a[href*="/status/"]')
}

// 推文自身的永久链接锚点：/用户名/status/数字（排除 analytics/photo/video 子路径）。
// 真实推文一定有它；推广帖通常只有 /analytics 链接、没有永久链接，是重要的广告信号。
export function getTweetPermalinkAnchor(article: Element): HTMLAnchorElement | null {
  for (const a of ownLinks(article, 'a[href*="/status/"]')) {
    const href = a.getAttribute('href') || ''
    if (/\/analytics|\/photo\/|\/video\//.test(href)) continue
    if (/^\/[A-Za-z0-9_]+\/status\/\d+(?:[/?#].*)?$/.test(href)) return a
  }
  return null
}

export function hasPromotedMarker(article: Element): boolean {
  if (article.querySelector('a[href*="/promoted"], a[href*="ad_keywords"], [data-testid="placementTracking"]')) return true
  // 广告帖：有 analytics 链接，却没有推文永久链接
  if (!getTweetPermalinkAnchor(article) && ownLinks(article, 'a[href*="/analytics"]').length) return true
  const labels = new Set(['ad', 'ads', 'promoted', 'promoted tweet', 'sponsored', '广告', '推广', '已推广', '広告', 'プロモーション'])
  for (const node of Array.from(article.querySelectorAll('span, div[dir]'))) {
    if (node.firstElementChild) continue
    if (node.closest('[data-testid="tweetText"]')) continue
    const text = (node.textContent || '').trim().toLowerCase()
    if (text && text.length <= 16 && labels.has(text)) return true
  }
  return false
}

// 是否是「看起来像推文」的 article：含 status 链接或 time[datetime]，且不是纯编辑器容器
export function looksLikeTweet(article: Element): boolean {
  if (!isTopLevelArticle(article)) return false
  if (!hasStatusLink(article) && !article.querySelector('time[datetime]')) return false
  if (!hasStatusLink(article) && article.querySelector('[data-testid="tweetTextarea_0"]')) return false
  return true
}

// 统一入口：优先旧版 article[data-testid="tweet"]，否则回退到所有符合推文特征的 article。
// includePromoted=true 用于广告清理场景，需要拿到推广帖本身。
export function getTweetArticles(includePromoted = false): HTMLElement[] {
  const strict = Array.from(document.querySelectorAll<HTMLElement>('article[data-testid="tweet"]'))
    .filter(isTopLevelArticle)
  if (strict.length) return includePromoted ? strict : strict.filter((a) => !hasPromotedMarker(a))
  const all = Array.from(document.querySelectorAll<HTMLElement>('article'))
    .filter(looksLikeTweet)
  return includePromoted ? all : all.filter((a) => !hasPromotedMarker(a))
}

// X 时间线是虚拟列表：整行隐藏必须作用在单元格（cellInnerDiv）上，
// 只隐藏 article 会让单元格高度塌成 0，把整条时间线挤成空白。
export function getTweetCell(article: Element): HTMLElement {
  return (article.closest('[data-testid="cellInnerDiv"]') as HTMLElement | null) ?? (article as HTMLElement)
}

export function isRowHidden(article: Element, ...classes: string[]): boolean {
  const cell = getTweetCell(article)
  return classes.some((cls) => article.classList.contains(cls) || (cell !== article && cell.classList.contains(cls)))
}

export function setRowHidden(article: Element, cls: string, hidden: boolean): void {
  const cell = getTweetCell(article)
  cell.classList.toggle(cls, hidden)
  if (cell !== article) article.classList.toggle(cls, hidden)
}

export function ownElement<T extends Element>(article: Element, selector: string): T | null {
  return (Array.from(article.querySelectorAll(selector)).find((n) => n.closest('article') === article) as T) ?? null
}

function ownLinks(article: Element, selector: string): HTMLAnchorElement[] {
  return Array.from(article.querySelectorAll<HTMLAnchorElement>(selector)).filter((a) => a.closest('article') === article)
}

export function idFromHref(href: string | undefined | null): string | null {
  return href?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1] ?? null
}

export function getTweetTime(article: Element): HTMLTimeElement | null {
  return ownElement<HTMLTimeElement>(article, 'time[datetime]')
}

// 新版 X 时间线没有 time[datetime]，只有「30 分鐘 / 2小時 / 3天」相对时间文本。
// 优先绝对时间；拿不到时按相对时间估算 createdAt，保证流速可计算。
export function getTweetCreatedAt(article: Element): string | null {
  const direct = getTweetTime(article)?.getAttribute('datetime')
  if (direct) return direct
  const anyDt = article.querySelector('[datetime]')?.getAttribute('datetime')
  if (anyDt) return anyDt
  const titled = Array.from(article.querySelectorAll('[title]'))
    .find((el) => /\d{4}[-/年]/.test(el.getAttribute('title') || ''))
  if (titled) {
    const d = new Date(titled.getAttribute('title')!)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  // 新版 X 的时间挂在推文自身永久链接上：可能是相对时间（6 分鐘），也可能是绝对日期（2025年12月5日）
  const permalink = getTweetPermalinkAnchor(article)
  if (permalink) {
    const cands = [permalink.textContent, permalink.getAttribute('aria-label'), permalink.getAttribute('title')]
    for (const raw of cands) {
      const s = String(raw || '').trim()
      if (!s) continue
      // 先判绝对日期（12月4日 / 2025-12-05 / Dec 5），避免被误当成「N 个月前」
      const abs = parseAbsoluteDate(s)
      if (abs) return abs
      if (s.length <= 24) {
        const delta = parseRelativeTime(s)
        if (delta !== null) return new Date(Date.now() - delta).toISOString()
      }
    }
  }
  const node = Array.from(article.querySelectorAll('a, span, div')).find((el) => {
    if (el.querySelector('*')) return false
    const s = (el.textContent || '').trim()
    return s.length > 0 && s.length <= 24 && parseRelativeTime(s) !== null
  })
  if (node) {
    const delta = parseRelativeTime((node.textContent || '').trim())
    if (delta !== null) return new Date(Date.now() - delta).toISOString()
  }
  return null
}

// 绝对日期：2025年12月5日 / 2025-12-05 / 12月5日 / Dec 5, 2025
function parseAbsoluteDate(raw: string): string | null {
  const s = String(raw || '').trim()
  if (!s) return null
  const m = s.match(/(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})/)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  const md = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/)
  if (md) {
    const d = new Date(new Date().getFullYear(), Number(md[1]) - 1, Number(md[2]))
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  if (/[A-Za-z]{3,9}\.?\s+\d{1,2}/.test(s) || /\d{1,2}\s+[A-Za-z]{3,9}/.test(s)) {
    const t = Date.parse(s)
    if (!Number.isNaN(t)) return new Date(t).toISOString()
  }
  return null
}

function parseRelativeTime(raw: string): number | null {
  const s = raw.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!s) return null
  if (/^(just now|now|剛剛|刚刚|刚刚|今|たった今|방금)/.test(s)) return 0
  if (/^(yesterday|昨天|昨日|きのう)/.test(s)) return 86_400_000
  if (/^前天/.test(s)) return 2 * 86_400_000
  const m = s.match(/(\d+(?:\.\d+)?)\s*([^\d\s]+)/)
  if (!m) return null
  const n = Number(m[1])
  const u = m[2]
  const SEC = 1000, MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000
  if (/(秒|sec|^s$)/.test(u)) return n * SEC
  if (/(分鐘|分钟|分|min|^m$)/.test(u) && !/月/.test(u)) return n * MIN
  if (/(小時|小时|時間|时|hour|^h$)/.test(u)) return n * HOUR
  if (/(天|日|day|^d$)/.test(u)) return n * DAY
  if (/(週|周|week|^w$)/.test(u)) return n * 7 * DAY
  if (/(個月|个月|月|month|mo)/.test(u)) return n * 30 * DAY
  if (/(年|year|^y$)/.test(u)) return n * 365 * DAY
  return null
}

// ---------- 正文 ----------
function longestTextNode(article: Element): string {
  let best = ''
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    const parent = node.parentElement
    const text = node.textContent?.trim() ?? ''
    if (parent && !parent.closest('button, [role="button"], [data-testid="User-Name"], script, style') && text.length > best.length) {
      best = text
    }
    node = walker.nextNode()
  }
  return best
}

export function getTweetText(article: Element): string {
  const direct = ownElement<HTMLElement>(article, '[data-testid="tweetText"]')
  if (direct?.textContent?.trim()) return direct.textContent.trim()
  for (const selector of ['div[lang]', '[data-post-text]']) {
    const el = ownElement<HTMLElement>(article, selector)
    if (el?.textContent?.trim()) return el.textContent.trim()
  }
  return longestTextNode(article).trim()
}

// 识别「这只是翻译显示」的原帖语言：X 翻译后推文下方会出现「翻译自 英语 / Translated from English」提示。
// 命中则返回原帖语言代码（en/zh/ja/ko/other），否则返回 null（未翻译，按正文识别）。
export function getTweetOriginalLang(article: Element): 'en' | 'zh' | 'ja' | 'ko' | 'other' | null {
  let text = ''
  try { text = article.textContent || '' } catch { return null }
  const m = text.match(/(?:翻译自|翻譯自|Translated from|翻訳元|번역 출처|번역한 언어)\s*[:：]?\s*([A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{1,16})/i)
  if (!m) return null
  const name = m[1].trim()
  if (/英语|英語|英文|English/i.test(name)) return 'en'
  if (/中文|汉语|漢語|中国|中國|Chinese|简体|繁體|繁体/i.test(name)) return 'zh'
  if (/日语|日語|日本|Japanese/i.test(name)) return 'ja'
  if (/韩语|韓語|한국|Korean/i.test(name)) return 'ko'
  return 'other'
}

// ---------- 作者 ----------
export function getTweetUserNameBlock(article: Element): HTMLElement | null {
  const withTestId = ownElement<HTMLElement>(article, 'div[data-testid="User-Name"]')
  if (withTestId) return withTestId
  // 新版 X 无 User-Name testid：取「包含 @handle 文本」的最小容器作为名称块
  const anchor = getTweetAuthorAnchor(article)
  if (!anchor) return null
  let node: HTMLElement | null = anchor.parentElement
  for (let i = 0; i < 4 && node; i++, node = node.parentElement) {
    if (/@[A-Za-z0-9_]{1,15}/.test(node.textContent || '')) return node
  }
  return anchor.parentElement
}

export function getTweetAuthorAnchor(article: Element): HTMLAnchorElement | null {
  // 直接用 testid 名称块（不调用 getTweetUserNameBlock，避免相互递归）
  const nameBlock = ownElement<HTMLElement>(article, 'div[data-testid="User-Name"]')
  const inName = nameBlock?.querySelector<HTMLAnchorElement>('a[href^="/"]')
  if (inName) return inName
  const reserved = /^\/(status|i|home|explore|notifications|messages|settings|search|compose|login|logout|signup|tos|privacy|help)(\/|$)/i
  for (const a of ownLinks(article, 'a[href^="/"]')) {
    const href = a.getAttribute('href') || ''
    if (href.includes('/status/')) continue
    const m = href.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/)
    if (m && !reserved.test(href)) return a
  }
  return null
}

export function getTweetAuthorHandle(article: Element): string {
  const href = getTweetAuthorAnchor(article)?.getAttribute('href') || ''
  return href.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/)?.[1] ?? ''
}

// ---------- 操作栏 / 计数 ----------
// 新版 X 操作按钮没有 data-testid，只有多语言 aria-label：
//   zh-TW：「3 回覆. 回覆」「0 轉貼. 轉貼」「2 喜歡. 喜歡」「書籤」「分享」
//   en：  「3 replies」「Repost」「Like」「Bookmark」
// 因此统一用关键词归类，覆盖简繁日韩英。
const ACTION_LABEL: Record<string, RegExp> = {
  reply: /回覆|回复|回應|回应|reply|返信|답글/i,
  retweet: /轉貼|转贴|轉推|转推|轉發|转发|repost|retweet|リポスト|리트윗/i,
  like: /喜歡|喜欢|讚|赞|like|いいね|좋아요/i,
  bookmark: /書籤|书签|bookmark|ブックマーク|북마크/i,
}

export function matchActionLabel(label: string): 'reply' | 'retweet' | 'like' | 'bookmark' | null {
  if (!label) return null
  for (const kind of ['bookmark', 'retweet', 'like', 'reply'] as const) {
    if (ACTION_LABEL[kind].test(label)) return kind
  }
  return null
}

// 从 aria-label 文本里按关键词取计数，如「3 則回覆、2 個喜歡和68 次觀看」
function metricFromAria(text: string, kind: keyof typeof ACTION_LABEL): number {
  const segs = String(text).split(/[、,，;；和及]/)
  for (const seg of segs) {
    if (!ACTION_LABEL[kind].test(seg)) continue
    const m = seg.match(/\d[\d.,\s\u00a0\u202f]*(?:[KMBkmb千万萬亿億])?/)
    if (m) return parseCompactNumber(m[0])
  }
  return 0
}

function isActionButton(el: Element): boolean {
  if (el.matches('[data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="unlike"]')) return true
  return matchActionLabel(el.getAttribute('aria-label') || '') !== null
}

export function getTweetActionGroup(article: Element): HTMLElement | null {
  const group = ownElement<HTMLElement>(article, '[role="group"]')
  if (group) return group
  const reply = ownElement<HTMLElement>(article, '[data-testid="reply"]')
  if (reply?.parentElement) return reply.parentElement
  for (const selector of ['[data-testid="retweet"]', '[data-testid="like"]', '[data-testid="unlike"]']) {
    const el = ownElement<HTMLElement>(article, selector)
    if (el?.parentElement) return el.parentElement
  }
  const candidates = Array.from(article.querySelectorAll<HTMLElement>('div, ul'))
    .filter((el) => {
      const buttons = Array.from(el.querySelectorAll<Element>('button, [role="button"]'))
      return buttons.some(isActionButton)
    })
  return candidates.sort((a, b) => a.children.length - b.children.length)[0] ?? null
}

export function getTweetReplyButton(article: Element): HTMLElement | null {
  const direct = ownElement<HTMLElement>(article, '[data-testid="reply"]')
  if (direct) return direct
  return Array.from(article.querySelectorAll<HTMLElement>('button, [role="button"]'))
    .find((el) => matchActionLabel(el.getAttribute('aria-label') || '') === 'reply') ?? null
}

export function readAriaCount(el: Element | null): number {
  if (!el) return 0
  const label = String(el.getAttribute('aria-label') || '')
  const match = label.match(/\d[\d.,\s\u00a0\u202f]*(?:[KMBkmb]|[千万亿])?/)
  if (match) return parseCompactNumber(match[0])
  // 新版 X 很多计数直接渲染成文本，没有 aria-label
  const text = (el.textContent || '').trim()
  const tm = text.match(/\d[\d.,\s\u00a0\u202f]*(?:[KMBkmb]|[千万亿])?/)
  return tm ? parseCompactNumber(tm[0]) : 0
}

export function readGroupCounts(group: Element | null): number[] {
  const src = String(group?.getAttribute('aria-label') || '')
  const matches = src.match(/\d[\d.,\s\u00a0\u202f]*(?:[KMBkmb]|[千万亿])?/g) || []
  return matches.map((v) => parseCompactNumber(v))
}

// 多语言计数单位：新版 X 繁体界面会出现「萬 / 億」，不能只认简体「万 / 亿」
export function parseCompactNumber(raw: string): number {
  const cleaned = raw.replace(/[,，\s\u00a0\u202f]/g, '')
  const m = cleaned.match(/([\d.]+)(万|萬|亿|億|千|k|m|b)?/i)
  if (!m) return 0
  const n = Number.parseFloat(m[1])
  if (!Number.isFinite(n)) return 0
  const unit = (m[2] || '').toUpperCase()
  if (unit === 'K' || unit === '千') return Math.round(n * 1_000)
  if (unit === 'M') return Math.round(n * 1_000_000)
  if (unit === 'B' || unit === '億') return Math.round(n * 100_000_000)
  if (unit === '万' || unit === '萬') return Math.round(n * 10_000)
  if (unit === '亿') return Math.round(n * 100_000_000)
  return Math.round(n)
}

// 浏览量合理性上限：100 亿（1e10）。超过基本是把推文正文里的「xx亿浏览」误当成计数
const MAX_SANE_VIEWS = 1e10
export function saneViews(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0
  if (n > MAX_SANE_VIEWS) return 0
  return Math.round(n)
}

// 浏览量：aria-label 优先，其次小号计数元素文本（1.2K 查看 / views），最后操作栏 aria-label 的最后一个数字
// 注意：只能在「本条推文自己的操作栏」里找计数。整条 article 里还嵌套着引用/转推的那条推文，
// 它的浏览量也在 DOM 里（如 181.6万），必须在作用域上排除，否则会把别人的浏览量算到这条头上。
const VIEW_LABEL_RE = /(\bviews?\b|view post analytics|查看|統計|统计|浏览|瀏覽|次查看|次浏览|表示|조회)/i

// 从 aria-label 里按关键词取出浏览量（兼容「3 则回复、2 个喜欢和68 次观看」这种合并文案）
function viewsFromAriaLabel(label: string): number {
  const segs = String(label || '').split(/[、,，;；和及]/)
  for (const seg of segs) {
    if (!VIEW_LABEL_RE.test(seg)) continue
    const m = seg.match(/\d[\d.,\s\u00a0\u202f]*(?:[KMBkmb千万萬亿億])?/)
    if (m) {
      const n = saneViews(parseCompactNumber(m[0]))
      if (n) return n
    }
  }
  return 0
}

export function readTweetViews(article: Element, id?: string | null): number {
  const group = getTweetActionGroup(article)
  // 1) 本条推文自己的 analytics 链接（指定 id 时绝不会串到引用推文）
  const analytics = (id ? ownLinks(article, `a[href*="/status/${id}/analytics"]`) : [])
    .concat(group ? Array.from(group.querySelectorAll<HTMLAnchorElement>('a[href*="/analytics"]')).filter((a) => a.closest('article') === article) : [])[0]
  const fromAnalytics = saneViews(readAriaCount(analytics))
  if (fromAnalytics) return fromAnalytics

  // 2) 只在本条推文的操作栏里找带「查看 / views」的 aria-label
  const scope: Element = group ?? article
  const candidates = Array.from(scope.querySelectorAll('[aria-label]'))
    .filter((el) => el.closest('article') === article)
  for (const el of candidates) {
    const v = viewsFromAriaLabel(el.getAttribute('aria-label') || '')
    if (v) return v
    // aria-label 只有「查看帖子分析」这类文案时，计数在元素文本里
    if (/查看|浏览|瀏覽|views?/i.test(el.getAttribute('aria-label') || '')) {
      const t = saneViews(readAriaCount(el))
      if (t) return t
    }
  }

  // 3) 操作栏里纯计数文本（如「27 查看」）
  const labelNode = Array.from(scope.querySelectorAll<HTMLElement>('span, div, a')).find((el) => {
    if (el.closest('article') !== article) return false
    if (el.children.length) return false
    const s = (el.textContent || '').trim()
    return s.length > 0 && s.length <= 32 && /^([\d.,\s]+[KMBkmb千万萬亿億]?)\s*(?:views?|查看|次查看|浏览|次浏览)$/i.test(s)
  })
  if (labelNode) {
    const m = (labelNode.textContent || '').trim().match(/^([\d.,\s]+[KMBkmb千万萬亿億]?)/)
    if (m) {
      const parsed = saneViews(parseCompactNumber(m[1]))
      if (parsed) return parsed
    }
  }

  // 4) 操作栏 aria-label 若本身带「查看」段，按段解析；否则宁可返回 0，也不拿书签数冒充浏览量
  return viewsFromAriaLabel(String(group?.getAttribute('aria-label') || ''))
}

export interface TweetMetricCounts {
  views: number
  likes: number
  retweets: number
  replies: number
  bookmarks: number
}

export function readTweetMetrics(article: Element, id?: string | null): TweetMetricCounts {
  const group = getTweetActionGroup(article)
  const counts = readGroupCounts(group)
  const groupAria = String(group?.getAttribute('aria-label') || '')
  const buttons = Array.from(group?.querySelectorAll<HTMLElement>('button, [role="button"]') || [])
  // 逐个按钮按 aria-label 归类后读计数（新版 X 无 data-testid）
  const fromBtn = (kind: 'reply' | 'retweet' | 'like' | 'bookmark') => {
    const el = buttons.find((b) => matchActionLabel(b.getAttribute('aria-label') || '') === kind)
    return readAriaCount(el || null)
  }
  return {
    views: readTweetViews(article, id),
    likes: fromBtn('like') || metricFromAria(groupAria, 'like'),
    retweets: fromBtn('retweet') || metricFromAria(groupAria, 'retweet'),
    replies: fromBtn('reply') || metricFromAria(groupAria, 'reply'),
    // 书签按钮通常不显示计数；操作栏若有 5 段计数，倒数第二段为书签
    bookmarks: fromBtn('bookmark') || (counts.length >= 5 ? counts[counts.length - 2] : 0),
  }
}

export function getTweetIdFromArticle(article: Element, knownIds?: Set<string>): string | null {
  const analytics = ownLinks(article, 'a[href*="/status/"][href*="/analytics"]')[0]
  const aid = idFromHref(analytics?.getAttribute('href'))
  if (aid) return aid
  const links = ownLinks(article, 'a[href*="/status/"]')
  if (knownIds) {
    for (const link of links) {
      const id = idFromHref(link.getAttribute('href'))
      if (id && knownIds.has(id)) return id
    }
  }
  return idFromHref(links[0]?.getAttribute('href'))
}

// 推文自身链接（/用户名/status/数字），用于构造可跳转 URL
export function getTweetStatusHref(article: Element): string | null {
  const permalink = getTweetPermalinkAnchor(article)
  if (permalink) return permalink.getAttribute('href')
  const links = ownLinks(article, 'a[href*="/status/"]')
  for (const link of links) {
    const href = link.getAttribute('href') || ''
    if (/^\/[A-Za-z0-9_]+\/status\/\d+/.test(href) && !/\/analytics/.test(href)) return href
  }
  return links[0]?.getAttribute('href') ?? null
}

// 推文对话上下文：目标文本、是否是对他人的回复、回复对象、被引用的推文、可见的线程上文
export interface TweetContextInfo {
  text: string
  isReply: boolean
  inReplyTo: string
  quoted: string
  thread: string[]
  comments: string[]   // 详情页目标推文下方的评论/回复（主贴过短、语义不明时用于理解原帖）
}

export function getTweetContextInfo(article: Element): TweetContextInfo {
  const text = getTweetText(article)
  const whole = article.textContent || ''
  // 回复标记：「回覆給 @x」「回复给 @x」「Replying to @x」（新版部分视图已无此文本）
  const rm = whole.match(/(?:Replying to|回覆給|回复给)\s*@?([A-Za-z0-9_]{1,15})/)
  let inReplyTo = rm ? rm[1] : ''
  // 引用推文：本文内嵌套的第一条 article
  const quotedEl = Array.from(article.querySelectorAll<HTMLElement>('article')).find((a) => a !== article)
  const quoted = quotedEl ? getTweetText(quotedEl) : ''
  // 可见线程上文：仅在推文详情页采集，避免时间线把相邻无关推文当成上下文
  const thread: string[] = []
  const onStatus = /\/status\/\d+/.test(location.pathname)
  if (onStatus) {
    let container: Element | null = article.parentElement
    for (let i = 0; i < 6 && container; i++, container = container.parentElement) {
      const siblings: Element[] = Array.from(container.querySelectorAll('article'))
        .filter((a) => a.closest('article') === a)
      if (siblings.length > 1 && siblings.includes(article)) {
        const idx = siblings.indexOf(article)
        for (const a of siblings.slice(Math.max(0, idx - 4), idx)) {
          const t = getTweetText(a)
          if (t) thread.push(t)
        }
        if (!inReplyTo && idx > 0) {
          // 详情页无「回覆給」文本时，用前一条推文作者推断回复对象
          inReplyTo = getTweetAuthorHandle(siblings[idx - 1])
        }
        break
      }
    }
  }
  // 详情页中目标前面还有上文，说明它是对上文（原贴/父级回复）的回复
  const isReply = !!rm || thread.length > 0
  // 评论区：详情页目标推文 DOM 之后的其他推文，用于理解过短/语义不明的主贴
  const comments: string[] = []
  if (onStatus) {
    try {
      const list = getTweetArticles()
      const idx = list.indexOf(article as HTMLElement)
      if (idx >= 0) {
        for (const a of list.slice(idx + 1, idx + 13)) {
          if (a.contains(article) || article.contains(a)) continue
          const t = getTweetText(a)
          if (!t) continue
          const h = getTweetAuthorHandle(a)
          const line = h ? `@${h}：${t}` : t
          if (comments.includes(line)) continue
          comments.push(line)
          if (comments.length >= 12) break
        }
      }
    } catch { /* 评论区采集失败不影响主流程 */ }
  }
  return { text, isReply, inReplyTo, quoted, thread, comments }
}
