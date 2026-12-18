// 全网热点采集（后台）：Google/Bing 新闻 RSS + 知乎/微博/百度/掘金/36氪热榜
// 全部为公开页面/公开接口，逐个容错：任一来源失败不影响其他来源。
import { HotItemRaw, parseCompact } from '../shared/hot'

export interface SourceStat { name: string; label: string; count: number; error?: string }
export interface ExternalHotResult { items: HotItemRaw[]; stats: SourceStat[] }

const TIMEOUT = 12_000

async function fetchText(url: string, init: RequestInit = {}): Promise<string> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT)
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      credentials: 'include',
      headers: { Accept: 'text/html,application/json,application/xml,*/*', ...(init.headers || {}) },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  return JSON.parse(await fetchText(url, init)) as T
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .trim()
}

function tagText(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
  return m ? decodeXml(m[1]) : ''
}

function parseRssItems(xml: string): { title: string; link: string; pubDate: string }[] {
  return [...xml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => ({
    title: tagText(m[1], 'title'),
    link: tagText(m[1], 'link'),
    pubDate: tagText(m[1], 'pubDate'),
  }))
}

function timeOf(raw: string): number | undefined {
  if (!raw) return undefined
  const t = Date.parse(raw)
  return Number.isNaN(t) ? undefined : t
}

// ---------- 各来源 ----------
async function googleNews(keyword: string, per: number): Promise<HotItemRaw[]> {
  const url = keyword
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(keyword)}&hl=zh-CN&gl=CN&ceid=CN:zh-Hans`
    : 'https://news.google.com/rss?hl=zh-CN&gl=CN&ceid=CN:zh-Hans'
  const xml = await fetchText(url)
  return parseRssItems(xml).slice(0, per)
    .filter((x) => x.title && x.link)
    .map((x) => ({
      url: x.link, title: x.title, section: keyword ? 'Google 新闻搜索' : 'Google 新闻',
      publishedAt: timeOf(x.pubDate), source: 'google_news' as const,
    }))
}

async function bingNews(keyword: string, per: number): Promise<HotItemRaw[]> {
  const q = keyword || '今日热点'
  const path = `/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=zh-cn`
  let xml = ''
  try {
    xml = await fetchText(`https://www.bing.com${path}`)
  } catch {
    // 国内网络常被重定向到 cn.bing.com，直接请求地区域名再试一次
    xml = await fetchText(`https://cn.bing.com${path}`)
  }
  return parseRssItems(xml).slice(0, per)
    .filter((x) => x.title && x.link)
    .map((x) => ({
      url: x.link, title: x.title, section: keyword ? 'Bing 新闻搜索' : 'Bing 新闻',
      publishedAt: timeOf(x.pubDate), source: 'bing_news' as const,
    }))
}

async function zhihuHot(_keyword: string, per: number): Promise<HotItemRaw[]> {
  const j: any = await fetchJson(`https://api.zhihu.com/topstory/hot-lists/total?limit=${per}`)
  const out: HotItemRaw[] = []
  for (const it of j?.data || []) {
    const t = it?.target
    if (!t?.title) continue
    out.push({
      url: `https://www.zhihu.com/question/${t.id}`,
      title: String(t.title),
      heatLabel: String(it.detail_text || '').replace(/\s*热度$/, ''),
      heatUnit: '热度',
      section: '知乎热榜',
      publishedAt: t.created ? Number(t.created) * 1000 : undefined,
      source: 'zhihu',
    })
  }
  return out
}

async function weiboHot(_keyword: string, per: number): Promise<HotItemRaw[]> {
  const j: any = await fetchJson('https://weibo.com/ajax/side/hotSearch')
  const list = j?.data?.realtime || []
  if (!Array.isArray(list)) throw new Error('未返回热榜数据')
  return list.slice(0, per).filter((x: any) => x?.word).map((x: any) => {
    const word = String(x.word)
    return {
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(word.startsWith('#') ? word : `#${word}#`)}`,
      title: word.replace(/^#|#$/g, ''),
      heatLabel: x.num ? String(x.num) : undefined,
      heatUnit: x.num ? '热度' : undefined,
      section: '微博热搜',
      source: 'weibo' as const,
    }
  })
}

async function baiduHot(_keyword: string, per: number): Promise<HotItemRaw[]> {
  const j: any = await fetchJson('https://top.baidu.com/api/board?platform=wise&tab=realtime')
  const flat: any[] = []
  for (const card of j?.data?.cards || []) {
    for (const group of card?.content || []) {
      for (const item of group?.content || []) if (item?.word) flat.push(item)
    }
  }
  return flat.slice(0, per).map((item: any) => ({
    url: item.url || `https://www.baidu.com/s?wd=${encodeURIComponent(item.word)}`,
    title: String(item.word),
    heatLabel: item.hotScore ? String(item.hotScore) : undefined,
    heatUnit: item.hotScore ? '热搜值' : undefined,
    section: '百度热搜',
    source: 'baidu' as const,
  }))
}

async function juejinHot(_keyword: string, per: number): Promise<HotItemRaw[]> {
  const j: any = await fetchJson('https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot')
  const out: HotItemRaw[] = []
  for (const it of j?.data || []) {
    const c = it?.content
    if (!c?.title || !c?.content_id) continue
    const views = Number(it?.content_counter?.view) || 0
    out.push({
      url: `https://juejin.cn/post/${c.content_id}`,
      title: String(c.title),
      heatLabel: views ? String(views) : undefined,
      heatUnit: views ? '阅读' : undefined,
      section: '掘金热榜',
      source: 'juejin',
    })
  }
  return out.slice(0, per)
}

async function kr36Hot(_keyword: string, per: number): Promise<HotItemRaw[]> {
  const body = JSON.stringify({ partner_id: 'web', param: { siteId: 1, platformId: 1 }, timestamp: Date.now() })
  const j: any = await fetchJson('https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  })
  const out: HotItemRaw[] = []
  for (const it of j?.data?.hotRankList || []) {
    const m = it?.templateMaterial
    if (!m?.widgetTitle || !it?.itemId) continue
    out.push({
      url: `https://36kr.com/p/${it.itemId}`,
      title: String(m.widgetTitle),
      heatLabel: m.statRead ? String(m.statRead) : undefined,
      heatUnit: m.statRead ? '阅读' : undefined,
      section: '36氪热榜',
      publishedAt: Number(m.publishTime) || undefined,
      source: '36kr',
    })
  }
  return out.slice(0, per)
}

// 搜索结果兜底：模拟访问失败时改用 RSS（Google/Bing）
export async function fetchSearchFallback(engine: 'google' | 'bing', keyword: string, per = 12): Promise<HotItemRaw[]> {
  return engine === 'google' ? googleNews(keyword, per) : bingNews(keyword, per)
}

const SOURCES: { name: string; label: string; run: (q: string, per: number) => Promise<HotItemRaw[]> }[] = [
  { name: 'zhihu', label: '知乎热榜', run: zhihuHot },
  { name: 'weibo', label: '微博热搜', run: weiboHot },
  { name: 'baidu', label: '百度热搜', run: baiduHot },
  { name: 'juejin', label: '掘金', run: juejinHot },
  { name: '36kr', label: '36氪', run: kr36Hot },
]

// 关键词优先排序：命中的排前面，其余补足数量（保证「相关 + 量大」兼顾）
function matchKeyword(items: HotItemRaw[], keyword: string): HotItemRaw[] {
  if (!keyword) return items
  const k = keyword.toLowerCase()
  const hit: HotItemRaw[] = []
  const rest: HotItemRaw[] = []
  for (const x of items) {
    if (`${x.title} ${x.section || ''}`.toLowerCase().includes(k)) hit.push(x)
    else rest.push(x)
  }
  return [...hit, ...rest]
}

function sortHot(items: HotItemRaw[]): HotItemRaw[] {
  return [...items].sort((a, b) => {
    const ha = parseCompact(a.heatLabel)
    const hb = parseCompact(b.heatLabel)
    if (hb !== ha) return hb - ha
    return (b.publishedAt || 0) - (a.publishedAt || 0)
  })
}

// 多源并发采集 + 轮转合并（保证每个来源都有代表条目，且量足够大）
export async function collectExternalHot(keyword: string, perSource = 25, limit = 120): Promise<ExternalHotResult> {
  const results = await Promise.allSettled(SOURCES.map(async (s) => {
    const items = await s.run(keyword, perSource)
    // 榜单类来源在有关键词时按相关性优先排序（命中在前、其余补量）
    const filtered = matchKeyword(items, keyword)
    return { name: s.name, label: s.label, items: sortHot(filtered) }
  }))

  const stats: SourceStat[] = []
  const groups: HotItemRaw[][] = []
  results.forEach((r, i) => {
    const s = SOURCES[i]
    if (r.status === 'fulfilled') {
      stats.push({ name: s.name, label: s.label, count: r.value.items.length })
      if (r.value.items.length) groups.push(r.value.items)
    } else {
      stats.push({ name: s.name, label: s.label, count: 0, error: String((r.reason as any)?.message || r.reason || '请求失败') })
    }
  })

  const out: HotItemRaw[] = []
  const seen = new Set<string>()
  let round = 0
  while (out.length < limit && groups.some((g) => g.length) && round < 5000) {
    const g = groups[round % groups.length]
    const item = g.shift()
    if (item) {
      const key = item.url
      if (key && !seen.has(key)) { seen.add(key); out.push(item) }
    }
    round++
  }
  return { items: out, stats }
}
