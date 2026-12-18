// 热点采集：原始条目归一化 + 领域/热度/时效自动分类 + 入灵感库
// 只做本地规则计算，不请求任何第三方接口。
import { Inspiration, HeatLevel, Freshness, InspirationSource, addInspiration, normalizeTags } from './inspiration'

export type { HeatLevel, Freshness, InspirationSource } from './inspiration'

export interface HotItemRaw {
  url: string
  title: string
  id?: string
  author?: string
  heatLabel?: string        // 「17.7万 曝光/时」
  heatUnit?: string         // 曝光/时、赞、帖…
  section?: string          // 来源板块
  source?: InspirationSource
  topics?: string[]
  publishedAt?: number
}

export interface HotCollectOptions {
  limit?: number            // 最多采集条数，默认 30
  typing?: boolean          // 是否拟人化操作（滚动/切换 Tab）
}

export interface HotCollectResponse {
  ok: boolean
  items?: HotItemRaw[]
  error?: string
}

export const DOMAIN_OPTIONS = ['AI/科技', '财经/加密', '创业/商业', '职场/效率', '生活/娱乐', '消费/产品', '其他'] as const
export type Domain = (typeof DOMAIN_OPTIONS)[number]

// 采集来源展示名（灵感库标签/筛选共用）
export const SOURCE_LABEL: Record<InspirationSource, string> = {
  x: 'X 点赞',
  xbangdan: 'X榜单',
  google_search: 'Google 搜索',
  bing_search: 'Bing 搜索',
  yahoo_search: 'Yahoo 搜索',
  google_news: 'Google 新闻',
  bing_news: 'Bing 新闻',
  zhihu: '知乎热榜',
  weibo: '微博热搜',
  baidu: '百度热搜',
  juejin: '掘金',
  '36kr': '36氪',
}

export const SOURCE_OPTIONS: { value: InspirationSource; label: string }[] = (
  Object.keys(SOURCE_LABEL) as InspirationSource[]
).map((value) => ({ value, label: SOURCE_LABEL[value] }))

export const HEAT_LEVEL_LABEL: Record<HeatLevel, string> = {
  viral: '爆款级',
  high: '高热度',
  mid: '中热度',
  low: '低热度',
}

export const FRESHNESS_LABEL: Record<Freshness, string> = {
  fresh: '6 小时内',
  recent: '48 小时内',
  stale: '较早',
}

// ---------- 数值解析 ----------
export function parseCompact(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : 0
  const s = String(raw || '').replace(/[,，\s\u00a0\u202f]/g, '')
  const m = s.match(/([\d.]+)\s*(万|萬|亿|億|千|k|m|b)?/i)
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

// ---------- 领域分类 ----------
const DOMAIN_RULES: { domain: Domain; re: RegExp }[] = [
  { domain: 'AI/科技', re: /(AI|人工智能|大模型|GPT|Claude|Gemini|Sora|Agent|提示词|prompt|算法|开发者|程序员|开源|代码|编程|芯片|机器人|算力|模型|软件|科技|数码|苹果|谷歌|OpenAI|硅谷)/i },
  { domain: '财经/加密', re: /(加密|比特币|BTC|ETH|以太坊|币圈|链上|空投|合约|美股|A股|港股|基金|股票|经济|通胀|美联储|利率|黄金|外汇|交易|投资|存款|关税|财报)/i },
  { domain: '创业/商业', re: /(创业|融资|天使轮|A轮|商业模式|增长|GMV|营收|净利润|公司|团队管理|裁员|招聘|副业|接单|报价|客户|品牌|营销|出海|电商|独立开发|个体户)/i },
  { domain: '职场/效率', re: /(职场|上班|打工|同事|领导|老板|跳槽|简历|面试|加班|效率|时间管理|复盘|方法论|协作|办公|远程|自由职业)/i },
  { domain: '消费/产品', re: /(产品|体验|测评|开箱|性价比|购买|价格|订阅|会员|用户|需求|设计|UI|UX|App|小程序|插件|工具|硬件|新品)/i },
  { domain: '生活/娱乐', re: /(生活|日常|旅行|美食|电影|剧集|音乐|游戏|追星|情感|婚姻|育儿|健身|健康|睡眠|猫|狗|宠物|搞笑|段子|八卦)/i },
]

export function classifyDomain(text: string): Domain {
  const s = String(text || '')
  let best: Domain = '其他'
  let bestScore = 0
  for (const r of DOMAIN_RULES) {
    const hits = (s.match(new RegExp(r.re.source, 'gi')) || []).length
    if (hits > bestScore) { bestScore = hits; best = r.domain }
  }
  return best
}

// ---------- 热度分级 ----------
export function classifyHeatLevel(heat: number): HeatLevel {
  if (heat >= 100_000) return 'viral'
  if (heat >= 30_000) return 'high'
  if (heat >= 8_000) return 'mid'
  return 'low'
}

// ---------- 时效分级 ----------
export function classifyFreshness(publishedAt?: number, now = Date.now()): Freshness {
  if (!publishedAt) return 'fresh'     // 榜单条目默认视为当前热点
  const age = now - publishedAt
  if (age <= 6 * 3600_000) return 'fresh'
  if (age <= 48 * 3600_000) return 'recent'
  return 'stale'
}

// ---------- 话题提取 ----------
export function extractTopics(raw: HotItemRaw): string[] {
  const text = `${raw.title || ''} ${(raw.topics || []).join(' ')}`
  const tags = normalizeTags(text.match(/#[^\s#，。！？!?]{1,20}/g) || [])
  if (tags.length) return tags
  // 无显式 # 话题时，用领域 + 板块作为弱标签，便于检索
  return normalizeTags([classifyDomain(text), raw.section || ''])
}

// ---------- 归一化 ----------
export interface NormalizedHot {
  author: string
  text: string
  url: string
  title: string
  heat?: number
  heatLabel?: string
  heatUnit?: string
  heatLevel?: HeatLevel
  freshness: Freshness
  domain: string
  topics: string[]
  publishedAt?: number
  section?: string
  source: InspirationSource
}

export function normalizeHotItem(raw: HotItemRaw, now = Date.now()): NormalizedHot {
  const title = String(raw.title || '').replace(/\s+/g, ' ').trim()
  const heat = parseCompact(raw.heatLabel)
  return {
    author: String(raw.author || '').replace(/^@/, '').trim(),
    text: title,
    url: raw.url,
    title,
    heat: heat || undefined,
    heatLabel: raw.heatLabel?.trim() || undefined,
    heatUnit: raw.heatUnit?.trim() || undefined,
    heatLevel: heat ? classifyHeatLevel(heat) : undefined,
    freshness: classifyFreshness(raw.publishedAt, now),
    domain: classifyDomain(`${title} ${(raw.topics || []).join(' ')}`),
    topics: extractTopics(raw),
    publishedAt: raw.publishedAt,
    section: raw.section,
    source: raw.source || 'xbangdan',
  }
}

// ---------- 入库 ----------
export async function addHotInspirations(items: HotItemRaw[]): Promise<{ added: number; skipped: number }> {
  let added = 0
  let skipped = 0
  for (const raw of items) {
    if (!raw?.url || !raw?.title) { skipped++; continue }
    const n = normalizeHotItem(raw)
    const ok = await addInspiration({
      author: n.author,
      text: n.text,
      url: n.url,
      title: n.title,
      source: n.source,
      heat: n.heat,
      heatLabel: n.heatLabel,
      heatUnit: n.heatUnit,
      heatLevel: n.heatLevel,
      freshness: n.freshness,
      domain: n.domain,
      topics: n.topics,
      publishedAt: n.publishedAt,
      section: n.section,
    })
    if (ok) added++
    else skipped++
  }
  return { added, skipped }
}
