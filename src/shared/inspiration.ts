// 灵感库：本地存储，上限 600 条
// 兼容两类来源：
// 1) X 帖子详情页点赞采集（source 缺省 / 'x'）
// 2) X榜单（xbangdan.com）热点采集（source='xbangdan'，带标题/热度/话题/分类）
export type InspirationSource =
  | 'x'            // X 帖子详情页点赞
  | 'xbangdan'     // X榜单推文榜
  | 'google_search'
  | 'bing_search'
  | 'yahoo_search'
  | 'google_news'
  | 'bing_news'
  | 'zhihu'
  | 'weibo'
  | 'baidu'
  | 'juejin'
  | '36kr'
export type HeatLevel = 'low' | 'mid' | 'high' | 'viral'
export type Freshness = 'fresh' | 'recent' | 'stale'

export interface Inspiration {
  id: number
  time: number
  author: string
  text: string
  url: string
  used: boolean
  usedAt?: number           // 标记使用的时间（用于「今日已用」统计）
  // ---- 热点采集扩展字段（均可选，旧数据无需迁移）----
  source?: InspirationSource
  title?: string
  heat?: number             // 归一化后的热度数值
  heatLabel?: string        // 原始热度展示，如「17.7万 曝光/时」
  heatUnit?: string         // 曝光/时、赞、帖…
  heatLevel?: HeatLevel
  freshness?: Freshness
  domain?: string           // 内容领域
  topics?: string[]         // 关联话题/标签
  publishedAt?: number      // 原帖发布时间（拿得到才写）
  tags?: string[]           // 用户自定义标签
  section?: string          // 来源板块，如「24 小时最火推文」
}

const KEY = 'inspirations'
const CAP = 600

export async function getInspirations(): Promise<Inspiration[]> {
  const r = await chrome.storage.local.get(KEY)
  return r[KEY] ?? []
}

async function setInspirations(list: Inspiration[]): Promise<void> {
  await chrome.storage.local.set({ [KEY]: list.slice(0, CAP) })
}

export async function addInspiration(item: Omit<Inspiration, 'id' | 'time' | 'used'>): Promise<boolean> {
  const list = await getInspirations()
  if (list.some((x) => x.url === item.url && x.text === item.text)) return false
  await setInspirations([{ ...item, id: Date.now(), time: Date.now(), used: false }, ...list])
  return true
}

export async function removeInspirationByUrl(url: string): Promise<void> {
  await setInspirations((await getInspirations()).filter((x) => x.url !== url))
}

export async function updateInspiration(id: number, patch: Partial<Inspiration>): Promise<void> {
  await setInspirations((await getInspirations()).map((x) => (x.id === id ? { ...x, ...patch } : x)))
}

export async function clearInspirations(): Promise<void> {
  await chrome.storage.local.set({ [KEY]: [] })
}

// 标签归一化：去空、去重、限长
export function normalizeTags(raw: string[] | string | undefined): string[] {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[,，;；\s]+/)
  const out: string[] = []
  for (const t of arr) {
    const s = String(t || '').trim().replace(/^#/, '').slice(0, 20)
    if (s && !out.includes(s)) out.push(s)
  }
  return out.slice(0, 12)
}
