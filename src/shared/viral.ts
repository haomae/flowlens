// 爆款监测（从 X 爆款监测 1.18.17 提炼的本地能力）
// 全部数据只在浏览器本地处理，不上传任何推文内容。

export type ViralColumnId = 'rank' | 'icon' | 'handle' | 'preview' | 'views' | 'velocity'
export interface ViralColumn { id: ViralColumnId; visible: boolean }

export type HotScope = 'home' | 'list' | 'profile' | 'status'
export type BadgeStyle = 'inline' | 'pill'
export type FilterLevel = 'light' | 'standard' | 'strict'

export interface ContentFilterSettings {
  enabled: boolean
  level: FilterLevel
  customRules: string[]
  whitelistHandles: string[]
  whitelistDomains: string[]
  whitelistFollowing: boolean
}

export interface ViralSettings {
  badges: boolean
  badgeStyle: BadgeStyle
  leaderboard: boolean
  /** 页面上的流速榜是否展开（用户关闭/最小化后为 false，仅收起胶囊，不影响总开关） */
  leaderboardVisible: boolean
  leaderboardCount: number
  leaderboardColumns: ViralColumn[]
  trendingThreshold: number   // 浏览量/小时
  viralThreshold: number      // 浏览量/小时
  hotOnly: boolean
  hotScopes: HotScope[]
  adPrune: boolean
  copyMarkdown: boolean
  bookmarkCount: boolean
  contentFilter: ContentFilterSettings
  imageViewer: boolean
  longImageViewer: boolean
}

export interface TweetSnapshot {
  id: string
  screenName: string
  views: number
  likes: number
  retweets: number
  replies: number
  bookmarks: number
  createdAt: string
  text: string
  isReply?: boolean
}

export const VIRAL_SETTINGS_KEY = 'viralSettings'
export const VIRAL_POS_KEY = 'viralLeaderboardPos'
export const VIRAL_SIZE_KEY = 'viralLeaderboardSize'
export const VIRAL_LANG_KEY = 'viralLangFilter'

export type LangKey = 'all' | 'zh' | 'en' | 'ja' | 'ko' | 'other'

export const LANG_LABEL: Record<LangKey, string> = {
  all: '全部', zh: '中文', en: '英文', ja: '日文', ko: '韩文', other: '其他',
}

// 根据正文脚本判断语区
export function detectLang(text: string): LangKey {
  const s = (text || '').trim()
  if (!s) return 'other'
  const ja = (s.match(/[\u3040-\u30ff]/g) || []).length
  const ko = (s.match(/[\uac00-\ud7af\u1100-\u11ff]/g) || []).length
  const zh = (s.match(/[\u4e00-\u9fff]/g) || []).length
  const en = (s.match(/[A-Za-z]/g) || []).length
  if (ko > 0 && ko >= ja) return 'ko'
  if (ja > 0) return 'ja'
  if (zh > 0 && zh >= en * 0.15) return 'zh'
  if (en > 0) return 'en'
  return 'other'
}

export const DEFAULT_COLUMNS: ViralColumn[] = [
  { id: 'rank', visible: true },
  { id: 'icon', visible: true },
  { id: 'preview', visible: true },
  { id: 'views', visible: true },
  { id: 'velocity', visible: true },
  { id: 'handle', visible: false },
]

export const DEFAULT_VIRAL_SETTINGS: ViralSettings = {
  badges: true,
  badgeStyle: 'pill',
  leaderboard: true,
  leaderboardVisible: true,
  leaderboardCount: 10,
  leaderboardColumns: DEFAULT_COLUMNS,
  trendingThreshold: 1000,
  viralThreshold: 10000,
  hotOnly: false,
  hotScopes: ['home', 'list'],
  adPrune: true,
  copyMarkdown: true,
  bookmarkCount: true,
  contentFilter: {
    enabled: false,
    level: 'standard',
    customRules: [],
    whitelistHandles: [],
    whitelistDomains: [],
    whitelistFollowing: true,
  },
  imageViewer: true,
  longImageViewer: true,
}

export async function getViralSettings(): Promise<ViralSettings> {
  const r = await chrome.storage.local.get(VIRAL_SETTINGS_KEY)
  return normalizeViralSettings(r[VIRAL_SETTINGS_KEY])
}

export function normalizeViralSettings(raw: any): ViralSettings {
  const cf = raw?.contentFilter || {}
  const cols = Array.isArray(raw?.leaderboardColumns) && raw.leaderboardColumns.length
    ? DEFAULT_COLUMNS.map((d) => {
        const found = raw.leaderboardColumns.find((c: any) => c?.id === d.id)
        return { id: d.id, visible: found ? !!found.visible : d.visible }
      })
    : DEFAULT_COLUMNS.map((c) => ({ ...c }))
  return {
    ...DEFAULT_VIRAL_SETTINGS,
    ...raw,
    badgeStyle: raw?.badgeStyle === 'inline' ? 'inline' : 'pill',
    leaderboardVisible: raw?.leaderboardVisible !== false,
    leaderboardCount: Math.max(3, Math.min(30, Number(raw?.leaderboardCount) || 10)),
    leaderboardColumns: cols,
    trendingThreshold: Math.max(1, Number(raw?.trendingThreshold) || 1000),
    viralThreshold: Math.max(1, Number(raw?.viralThreshold) || 10000),
    hotScopes: Array.isArray(raw?.hotScopes) && raw.hotScopes.length ? raw.hotScopes : DEFAULT_VIRAL_SETTINGS.hotScopes,
    contentFilter: {
      ...DEFAULT_VIRAL_SETTINGS.contentFilter,
      ...cf,
      customRules: Array.isArray(cf.customRules) ? cf.customRules.filter((x: any) => typeof x === 'string') : [],
      whitelistHandles: Array.isArray(cf.whitelistHandles) ? cf.whitelistHandles.filter((x: any) => typeof x === 'string') : [],
      whitelistDomains: Array.isArray(cf.whitelistDomains) ? cf.whitelistDomains.filter((x: any) => typeof x === 'string') : [],
    },
  }
}

export async function saveViralSettings(s: ViralSettings): Promise<void> {
  await chrome.storage.local.set({ [VIRAL_SETTINGS_KEY]: s })
}

export async function patchViralSettings(patch: Partial<ViralSettings>): Promise<ViralSettings> {
  const next = { ...(await getViralSettings()), ...patch }
  await saveViralSettings(next)
  return next
}

// ---------- 指标计算 ----------
export interface TweetScore {
  velocity: number   // 浏览量 / 小时
  score: number      // 0-100 爆帖指数
  tier: 'green' | 'orange' | 'red'
}

export function computeVelocity(data: Pick<TweetSnapshot, 'views' | 'createdAt'>, now = Date.now()): number {
  const created = new Date(data.createdAt).getTime()
  if (!created || Number.isNaN(created)) return 0
  const hours = Math.max((now - created) / 3_600_000, 0.1)
  return data.views / hours
}

export function computeScore(data: TweetSnapshot, thresholds = DEFAULT_VIRAL_SETTINGS): TweetScore {
  const velocity = computeVelocity(data)
  const velocityScore = Math.min(velocity / 50000, 1) * 40
  const engagements = data.likes + data.retweets + data.replies
  const engagementRate = data.views > 0 ? engagements / data.views : 0
  const engagementScore = Math.min(engagementRate / 0.1, 1) * 25
  const rtRatio = data.likes > 0 ? data.retweets / data.likes : 0
  const rtScore = Math.min(rtRatio / 0.5, 1) * 20
  const bmRatio = data.likes > 0 ? data.bookmarks / data.likes : 0
  const bmScore = Math.min(bmRatio / 0.3, 1) * 15
  const score = Math.min(Math.round(velocityScore + engagementScore + rtScore + bmScore), 100)
  const tier: TweetScore['tier'] = velocity >= thresholds.viralThreshold ? 'red' : velocity >= thresholds.trendingThreshold ? 'orange' : 'green'
  return { velocity, score, tier }
}

export function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return Math.round(n).toString()
}

export function formatVelocity(v: number): string {
  return formatCompact(v)
}

export const TIER_ICON: Record<TweetScore['tier'], string> = {
  green: '🌱',
  orange: '🚀',
  red: '🔥',
}

export const TIER_LABEL: Record<TweetScore['tier'], string> = {
  green: '平稳传播',
  orange: '正在起量',
  red: '爆款传播',
}

// ---------- 页面范围 ----------
export function scopeFromPath(pathname = location.pathname): HotScope {
  if (/\/status\/\d+/.test(pathname)) return 'status'
  if (/\/lists?\//.test(pathname)) return 'list'
  if (/^\/[A-Za-z0-9_]+\/?$/.test(pathname) || /\/with_replies|\/media|\/likes/.test(pathname)) return 'profile'
  return 'home'
}

export const SCOPE_LABEL: Record<HotScope, string> = {
  home: '首页 / 推荐',
  list: '列表',
  profile: '个人主页',
  status: '推文详情',
}

export const COLUMN_LABEL: Record<ViralColumnId, string> = {
  rank: '排名',
  icon: '等级',
  handle: '作者',
  preview: '推文',
  views: '浏览',
  velocity: '流速',
}
