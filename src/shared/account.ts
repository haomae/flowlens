// 个人账号数据舱：本地采集当前登录账号的推文公开指标，并做统计分析与推荐
// 数据全部来自浏览 x.com 时的只读响应旁路采集，不读取密码 / Cookie，不上传任何内容。

export const ACCOUNT_KEY = 'accountData'
const MAX_SELF = 500
const MAX_PEERS = 4000
const MAX_PEER_PROFILES = 400

export interface RawTweetSnapshot {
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

export interface RawUserProfile {
  screenName: string
  name?: string
  followers?: number
  following?: number
  tweets?: number
  likes?: number
  createdAt?: string
  avatar?: string
  premium?: boolean
  isSelf?: boolean
}

export interface AccountProfile {
  screenName: string
  name: string
  followers: number
  following: number
  tweets: number
  likes: number
  createdAt: string
  avatar: string
  premium: boolean
  updatedAt: number
}

export interface SelfTweet {
  id: string
  text: string
  createdAt: string
  views: number
  likes: number
  retweets: number
  replies: number
  bookmarks: number
  isReply: boolean
  url: string
  updatedAt: number
}

// 旁路观察到的任意推文（用于聚合参考博主）
export interface PeerSnapshot {
  h: string   // 作者 handle
  t: string   // 发布时间
  v: number; l: number; r: number; rp: number; b: number
  x: string   // 正文片段
  ir?: boolean // 是否回复
}

export interface PeerProfile {
  name: string
  followers: number
  following: number
  tweets: number
  likes: number
  createdAt: string
  avatar: string
  premium: boolean
  updatedAt: number
}

export interface FollowerSnapshot { t: number; v: number }

// 关注关系分析（直连 X GraphQL 拉取 Following 列表，用 followed_by 判断回关）
export interface RelationEntry {
  id: string
  screenName: string
  name: string
  followers: number
  followedBy: boolean
  verified: boolean
  avatar: string
}
export interface RelationSnapshot {
  at: number
  followingCount: number
  mutualCount: number
  nonFollowBackCount: number
  following: RelationEntry[]
}

// 创作者分析（/i/account_analytics）总览的官方汇总指标
export interface AnalyticsMetric { value: number; display: string }
export interface AnalyticsSnapshot {
  range: string                       // 时间范围：7天 / 2週 / 4W / 3個月 / 1年
  capturedAt: number
  metrics: Record<string, AnalyticsMetric>  // impressions / engagementRate / engagements / profileVisits / replies / likes / reposts / bookmarks / shares
}

export interface AccountData {
  handle: string
  profile: AccountProfile | null
  tweets: Record<string, SelfTweet>
  peers: Record<string, PeerSnapshot>
  peerProfiles: Record<string, PeerProfile>
  followersHistory: FollowerSnapshot[]
  analytics?: AnalyticsSnapshot | null
  relations?: RelationSnapshot | null
  updatedAt: number
}

export function normalizeAccount(raw: any): AccountData {
  const history = Array.isArray(raw?.followersHistory)
    ? raw.followersHistory.filter((x: any) => Number.isFinite(Number(x?.t)) && Number.isFinite(Number(x?.v)))
    : []
  const a = raw?.analytics
  const analytics: AnalyticsSnapshot | null = a && typeof a === 'object' && a.metrics
    ? {
        range: String(a.range || ''),
        capturedAt: Number(a.capturedAt) || 0,
        metrics: a.metrics,
      }
    : null
  return {
    handle: typeof raw?.handle === 'string' ? raw.handle : '',
    profile: raw?.profile && typeof raw.profile === 'object' ? raw.profile : null,
    tweets: raw?.tweets && typeof raw.tweets === 'object' ? raw.tweets : {},
    peers: raw?.peers && typeof raw.peers === 'object' ? raw.peers : {},
    peerProfiles: raw?.peerProfiles && typeof raw.peerProfiles === 'object' ? raw.peerProfiles : {},
    followersHistory: history,
    analytics,
    relations: raw?.relations && typeof raw.relations === 'object' && Array.isArray(raw.relations.following)
      ? raw.relations as RelationSnapshot
      : null,
    updatedAt: Number(raw?.updatedAt) || 0,
  }
}

export async function getAccountData(): Promise<AccountData> {
  const r = await chrome.storage.local.get(ACCOUNT_KEY)
  return normalizeAccount(r[ACCOUNT_KEY])
}

export async function saveAccountData(data: AccountData): Promise<void> {
  await chrome.storage.local.set({ [ACCOUNT_KEY]: data })
}

export async function clearAccountData(): Promise<void> {
  await chrome.storage.local.set({ [ACCOUNT_KEY]: normalizeAccount(null) })
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0)
const timeOf = (s: string) => {
  const t = Date.parse(s)
  return Number.isNaN(t) ? 0 : t
}

export function ingestTweets(data: AccountData, rawTweets: RawTweetSnapshot[]): void {
  const self = data.handle.toLowerCase()
  for (const t of rawTweets) {
    if (!t?.id || !t.createdAt) continue
    const h = String(t.screenName || '')
    const entry: PeerSnapshot = {
      h,
      t: t.createdAt,
      v: num(t.views),
      l: num(t.likes),
      r: num(t.retweets),
      rp: num(t.replies),
      b: num(t.bookmarks),
      x: String(t.text || '').slice(0, 160),
      ir: !!t.isReply,
    }
    // 同一推文可能来自网络钩子与 DOM 抓取，指标只增不减，文本取更完整的
    const prev = data.peers[t.id]
    if (prev) {
      entry.v = Math.max(prev.v, entry.v)
      entry.l = Math.max(prev.l, entry.l)
      entry.r = Math.max(prev.r, entry.r)
      entry.rp = Math.max(prev.rp, entry.rp)
      entry.b = Math.max(prev.b, entry.b)
      if ((prev.x || '').length > entry.x.length) entry.x = prev.x
      entry.ir = !!prev.ir || !!entry.ir
      entry.t = prev.t || entry.t
      entry.h = prev.h || entry.h
    }
    data.peers[t.id] = entry
    if (self && h.toLowerCase() === self && entry.x) {
      const prevSelf = data.tweets[t.id]
      data.tweets[t.id] = {
        id: t.id,
        text: prevSelf && prevSelf.text.length > entry.x.length ? prevSelf.text : entry.x,
        createdAt: prevSelf?.createdAt || t.createdAt,
        views: Math.max(prevSelf?.views ?? 0, entry.v),
        likes: Math.max(prevSelf?.likes ?? 0, entry.l),
        retweets: Math.max(prevSelf?.retweets ?? 0, entry.r),
        replies: Math.max(prevSelf?.replies ?? 0, entry.rp),
        bookmarks: Math.max(prevSelf?.bookmarks ?? 0, entry.b),
        isReply: !!t.isReply,
        url: `https://x.com/${h}/status/${t.id}`,
        updatedAt: Date.now(),
      }
    }
  }
  prunePeers(data)
  pruneSelf(data)
}

export function ingestProfiles(data: AccountData, profiles: RawUserProfile[]): void {
  for (const p of profiles) {
    const sn = String(p?.screenName || '')
    if (!sn) continue
    // viewer 返回的登录用户：以它为准确定当前账号
    if (p.isSelf) data.handle = sn
    const prevPeer = data.peerProfiles[sn]
    const rec: PeerProfile = {
      name: String(p.name || '') || prevPeer?.name || '',
      // 指标只增不减：被动抓取常缺字段（0），不能用 0 覆盖已抓到的真实数值
      followers: Math.max(num(p.followers), prevPeer?.followers ?? 0),
      following: Math.max(num(p.following), prevPeer?.following ?? 0),
      tweets: Math.max(num(p.tweets), prevPeer?.tweets ?? 0),
      likes: Math.max(num(p.likes), prevPeer?.likes ?? 0),
      createdAt: String(p.createdAt || '') || prevPeer?.createdAt || '',
      avatar: String(p.avatar || '') || prevPeer?.avatar || '',
      premium: !!p.premium || !!prevPeer?.premium,
      updatedAt: Date.now(),
    }
    data.peerProfiles[sn] = rec
    if (data.handle && sn.toLowerCase() === data.handle.toLowerCase()) {
      const prev = data.profile && data.profile.screenName.toLowerCase() === sn.toLowerCase() ? data.profile : null
      data.profile = {
        screenName: sn,
        name: rec.name || prev?.name || '',
        followers: Math.max(rec.followers, prev?.followers ?? 0),
        following: Math.max(rec.following, prev?.following ?? 0),
        tweets: Math.max(rec.tweets, prev?.tweets ?? 0),
        likes: Math.max(rec.likes, prev?.likes ?? 0),
        createdAt: rec.createdAt || prev?.createdAt || '',
        avatar: rec.avatar || prev?.avatar || '',
        premium: rec.premium || !!prev?.premium,
        updatedAt: Date.now(),
      }
    }
  }
  const keys = Object.keys(data.peerProfiles)
  if (keys.length > MAX_PEER_PROFILES) {
    keys.sort((a, b) => (data.peerProfiles[b]?.updatedAt ?? 0) - (data.peerProfiles[a]?.updatedAt ?? 0))
    for (const k of keys.slice(MAX_PEER_PROFILES)) delete data.peerProfiles[k]
  }
}

// 账号识别晚于资料采集时，从缓存里补全自己的资料
export function ensureSelfProfile(data: AccountData): void {
  if (!data.handle) return
  const cached = data.peerProfiles[data.handle]
  if (!cached) return
  if (data.profile && data.profile.updatedAt >= cached.updatedAt) return
  data.profile = { screenName: data.handle, ...cached }
}

// 每天记录一次粉丝快照，用于粉丝走势（只在取到真实粉丝数时记录）
export function recordFollowerSnapshot(data: AccountData): void {
  const followers = data.profile?.followers ?? 0
  if (followers <= 0) return
  const last = data.followersHistory[data.followersHistory.length - 1]
  const today = new Date().toDateString()
  if (last && new Date(last.t).toDateString() === today) {
    last.v = followers
    return
  }
  data.followersHistory.push({ t: Date.now(), v: followers })
  if (data.followersHistory.length > 365) data.followersHistory = data.followersHistory.slice(-365)
}

function prunePeers(data: AccountData) {
  const ids = Object.keys(data.peers)
  if (ids.length <= MAX_PEERS) return
  ids.sort((a, b) => timeOf(data.peers[b].t) - timeOf(data.peers[a].t))
  for (const id of ids.slice(MAX_PEERS)) delete data.peers[id]
}

function pruneSelf(data: AccountData) {
  const ids = Object.keys(data.tweets)
  if (ids.length <= MAX_SELF) return
  ids.sort((a, b) => timeOf(data.tweets[b].createdAt) - timeOf(data.tweets[a].createdAt))
  for (const id of ids.slice(MAX_SELF)) delete data.tweets[id]
}

// 账号确定得比采集晚时，把已旁路观察到的本人推文补录进自有数据
export function promoteSelfTweets(data: AccountData): void {
  const self = data.handle.toLowerCase()
  if (!self) return
  for (const [id, p] of Object.entries(data.peers)) {
    if (!p?.h || p.h.toLowerCase() !== self) continue
    if (data.tweets[id] || !p.x) continue
    data.tweets[id] = {
      id,
      text: p.x,
      createdAt: p.t,
      views: p.v,
      likes: p.l,
      retweets: p.r,
      replies: p.rp,
      bookmarks: p.b,
      isReply: !!p.ir,
      url: `https://x.com/${p.h}/status/${id}`,
      updatedAt: Date.now(),
    }
  }
  pruneSelf(data)
}

// 手动指定当前账号（自动识别失败时兜底）
export async function setAccountHandle(handle: string): Promise<AccountData> {
  const data = await getAccountData()
  data.handle = handle.replace(/^@/, '').trim()
  promoteSelfTweets(data)
  ensureSelfProfile(data)
  await saveAccountData(data)
  return data
}

// ---------- 创作者计划目标 ----------
export const CREATOR_GOALS_KEY = 'creatorGoals'

export interface CreatorGoals {
  followers: number
  views90: number
  posts30: number
  minAccountDays: number
  requirePremium: boolean
}

export const DEFAULT_CREATOR_GOALS: CreatorGoals = {
  followers: 500,
  views90: 5_000_000,
  posts30: 25,
  minAccountDays: 30,
  requirePremium: true,
}

export async function getCreatorGoals(): Promise<CreatorGoals> {
  const r = await chrome.storage.local.get(CREATOR_GOALS_KEY)
  const raw = r[CREATOR_GOALS_KEY] || {}
  return {
    followers: Number(raw.followers) > 0 ? Number(raw.followers) : DEFAULT_CREATOR_GOALS.followers,
    views90: Number(raw.views90) > 0 ? Number(raw.views90) : DEFAULT_CREATOR_GOALS.views90,
    posts30: Number(raw.posts30) > 0 ? Number(raw.posts30) : DEFAULT_CREATOR_GOALS.posts30,
    minAccountDays: Number(raw.minAccountDays) > 0 ? Number(raw.minAccountDays) : DEFAULT_CREATOR_GOALS.minAccountDays,
    requirePremium: raw.requirePremium !== false,
  }
}

export async function saveCreatorGoals(goals: CreatorGoals): Promise<void> {
  await chrome.storage.local.set({ [CREATOR_GOALS_KEY]: goals })
}

export interface GoalItem {
  key: keyof CreatorGoals
  label: string
  current: number
  target: number
  pct: number
  met: boolean
  remaining: string
}

export function evaluateCreatorGoals(goals: CreatorGoals, data: AccountData, a: AccountAnalysis): GoalItem[] {
  const days = data.profile?.createdAt ? Math.floor((Date.now() - timeOf(data.profile.createdAt)) / 86_400_000) : 0
  const premium = !!data.profile?.premium
  const pct = (cur: number, target: number) => target > 0 ? Math.min(100, Math.round((cur / target) * 100)) : 100
  const items: GoalItem[] = [
    {
      key: 'followers', label: '粉丝数', current: data.profile?.followers ?? 0, target: goals.followers,
      pct: pct(data.profile?.followers ?? 0, goals.followers),
      met: (data.profile?.followers ?? 0) >= goals.followers,
      remaining: `还差 ${Math.max(0, goals.followers - (data.profile?.followers ?? 0)).toLocaleString()} 粉丝`,
    },
    {
      key: 'views90', label: '近 90 天浏览量', current: a.last90.views, target: goals.views90,
      pct: pct(a.last90.views, goals.views90),
      met: a.last90.views >= goals.views90,
      remaining: `还差 ${Math.max(0, goals.views90 - a.last90.views).toLocaleString()} 浏览（基于已采集）`,
    },
    {
      key: 'posts30', label: '近 30 天发帖数', current: a.cadence.last30, target: goals.posts30,
      pct: pct(a.cadence.last30, goals.posts30),
      met: a.cadence.last30 >= goals.posts30,
      remaining: `还差 ${Math.max(0, goals.posts30 - a.cadence.last30)} 条`,
    },
    {
      key: 'minAccountDays', label: '账号年龄', current: days, target: goals.minAccountDays,
      pct: pct(days, goals.minAccountDays),
      met: days >= goals.minAccountDays,
      remaining: `还差 ${Math.max(0, goals.minAccountDays - days)} 天`,
    },
  ]
  if (goals.requirePremium) {
    items.push({
      key: 'requirePremium', label: 'X Premium / 蓝V', current: premium ? 1 : 0, target: 1,
      pct: premium ? 100 : 0, met: premium,
      remaining: premium ? '已认证' : '需要订阅 X Premium（蓝V）',
    })
  }
  return items
}

// ---------- 分析 ----------
export interface BucketStat { label: string; count: number; avgViews: number; avgEngagement: number }
export interface KeywordStat { word: string; count: number; avgViews: number; lift: number }
export interface PeerRow {
  handle: string
  posts: number
  avgViews: number
  engagementRate: number
  velocity: number
  followers?: number
  overlap: number
}
export interface DailyPoint { label: string; views: number; likes: number; engagement: number; posts: number }
export interface WeekPoint { label: string; views: number; posts: number }
export interface HourPoint { hour: number; avgViews: number; count: number }

export interface AccountAnalysis {
  handle: string
  profile: AccountProfile | null
  posts: SelfTweet[]
  rangeDays: number | null
  allPostCount: number
  totals: {
    views: number; likes: number; retweets: number; replies: number; bookmarks: number
    engagement: number; engagementRate: number; avgViews: number; avgEngagement: number
    rates: { like: number; retweet: number; reply: number; bookmark: number }
  }
  last7: { views: number; posts: number }
  prev7: { views: number; posts: number }
  last30: { views: number; posts: number }
  last90: { views: number; posts: number }
  growth: number | null
  cadence: { last30: number; last7: number; perWeek: number; lastPostAt: number | null }
  daily: DailyPoint[]
  weekly: WeekPoint[]
  hourly: HourPoint[]
  lengths: BucketStat[]
  formats: BucketStat[]
  keywords: KeywordStat[]
  hashtags: { tag: string; count: number }[]
  topPosts: SelfTweet[]
  topEngaged: SelfTweet[]
  peers: PeerRow[]
  bestHours: number[]
  bestLength: BucketStat | null
  bestFormat: BucketStat | null
}

const engagementOf = (p: SelfTweet) => p.likes + p.retweets + p.replies + p.bookmarks
const rateOf = (p: SelfTweet) => (p.views > 0 ? engagementOf(p) / p.views : 0)
const charLen = (s: string) => [...s].length
const roundRate = (v: number) => Math.round(v * 1000) / 10   // 百分比，保留 1 位

const STOP_ZH = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '就', '都', '也', '和', '与', '及', '或',
  '但', '而', '对', '从', '到', '把', '被', '让', '给', '很', '太', '更', '最', '会', '能', '可', '要', '不', '没',
  '有', '个', '上', '下', '中', '大', '小', '多', '少', '好', '就是', '可以', '我们', '你们', '他们', '这个', '那个',
  '什么', '怎么', '为什么', '因为', '所以', '如果', '还是', '已经', '现在', '今天', '之后', '然后', '感觉', '觉得',
  '真的', '应该', '需要', '大家', '一个', '没有', '自己', '时候', '东西', '事情', '问题', '其实', '只是', '这些',
  '那些', '不是', '很多', '非常', '比较', '一直', '开始', '知道', '看到', '发现', '分享', '内容', '用户', '产品',
  '时间', '工作', '生活', '朋友', '喜欢', '支持', '感谢', '欢迎', '关注', '转发', '回复', '评论', '链接', '视频',
  '图片', '今天', '昨天', '明天', '一次', '一下', '一点', '这样', '那样', '还有', '以及', '或者', '不过', '于是',
])

const STOP_EN = new Set([
  'the', 'and', 'for', 'you', 'with', 'this', 'that', 'are', 'was', 'were', 'have', 'has', 'had', 'not', 'but',
  'can', 'will', 'would', 'should', 'could', 'from', 'they', 'them', 'their', 'there', 'here', 'what', 'when',
  'where', 'which', 'who', 'how', 'why', 'all', 'any', 'some', 'out', 'get', 'got', 'make', 'made', 'use',
  'used', 'just', 'like', 'about', 'into', 'than', 'then', 'also', 'more', 'most', 'very', 'much', 'one', 'two',
  'new', 'now', 'our', 'your', 'his', 'her', 'its', 'via', 'http', 'https', 'www', 'com',
])

export function extractKeywords(text: string): string[] {
  const cleaned = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[@#][A-Za-z0-9_\u4e00-\u9fa5]+/g, ' ')
  const out: string[] = []
  const en = cleaned.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) || []
  for (const w of en) if (!STOP_EN.has(w)) out.push(w)
  const segs = cleaned.match(/[\u4e00-\u9fa5]{2,}/g) || []
  for (const seg of segs) {
    if (seg.length <= 6 && !STOP_ZH.has(seg)) out.push(seg)
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= seg.length; i++) {
        const g = seg.slice(i, i + n)
        if (!STOP_ZH.has(g)) out.push(g)
      }
    }
  }
  return out
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function analyzeAccount(data: AccountData, rangeDays: number | null = null): AccountAnalysis {
  const now = Date.now()
  const DAY = 86_400_000
  const allPosts = Object.values(data.tweets)
    .filter((p) => p.createdAt && timeOf(p.createdAt) > 0)
    .sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt))
  const posts = rangeDays ? allPosts.filter((p) => now - timeOf(p.createdAt) <= rangeDays * DAY) : allPosts

  const views = posts.reduce((s, p) => s + p.views, 0)
  const likes = posts.reduce((s, p) => s + p.likes, 0)
  const retweets = posts.reduce((s, p) => s + p.retweets, 0)
  const replies = posts.reduce((s, p) => s + p.replies, 0)
  const bookmarks = posts.reduce((s, p) => s + p.bookmarks, 0)
  const engagement = likes + retweets + replies + bookmarks
  const totals = {
    views, likes, retweets, replies, bookmarks, engagement,
    engagementRate: roundRate(views > 0 ? engagement / views : 0),
    avgViews: posts.length ? Math.round(views / posts.length) : 0,
    avgEngagement: posts.length ? Math.round(engagement / posts.length) : 0,
    rates: {
      like: views > 0 ? roundRate(likes / views) : 0,
      retweet: views > 0 ? roundRate(retweets / views) : 0,
      reply: views > 0 ? roundRate(replies / views) : 0,
      bookmark: views > 0 ? roundRate(bookmarks / views) : 0,
    },
  }

  const within = (p: SelfTweet, from: number, to: number) => {
    const t = timeOf(p.createdAt)
    return t >= now - from && t < now - to
  }
  const last7Posts = allPosts.filter((p) => within(p, 7 * DAY, 0))
  const prev7Posts = allPosts.filter((p) => within(p, 14 * DAY, 7 * DAY))
  const last7 = { views: last7Posts.reduce((s, p) => s + p.views, 0), posts: last7Posts.length }
  const prev7 = { views: prev7Posts.reduce((s, p) => s + p.views, 0), posts: prev7Posts.length }
  const growth = prev7.views > 0 ? Math.round(((last7.views - prev7.views) / prev7.views) * 100) : null

  const last30Posts = allPosts.filter((p) => now - timeOf(p.createdAt) <= 30 * DAY)
  const last30 = { views: last30Posts.reduce((s, p) => s + p.views, 0), posts: last30Posts.length }

  const last90Posts = allPosts.filter((p) => now - timeOf(p.createdAt) <= 90 * DAY)
  const last90 = { views: last90Posts.reduce((s, p) => s + p.views, 0), posts: last90Posts.length }

  const weekly: WeekPoint[] = []
  for (let i = 11; i >= 0; i--) {
    const start = now - (i + 1) * 7 * DAY
    const end = now - i * 7 * DAY
    const arr = allPosts.filter((p) => {
      const t = timeOf(p.createdAt)
      return t >= start && t < end
    })
    const d = new Date(end - 1)
    weekly.push({
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      views: arr.reduce((s, p) => s + p.views, 0),
      posts: arr.length,
    })
  }

  const cadence = {
    last30: last30Posts.length,
    last7: last7Posts.length,
    perWeek: Math.round((last30Posts.length / (30 / 7)) * 10) / 10,
    lastPostAt: allPosts.length ? timeOf(allPosts[0].createdAt) : null,
  }

  // 按发布日的表现（最多近 14 天）
  const chartDays = rangeDays && rangeDays < 14 ? rangeDays : 14
  const dailyMap = new Map<string, DailyPoint>()
  for (let i = chartDays - 1; i >= 0; i--) {
    const d = new Date(now - i * DAY)
    dailyMap.set(dayKey(d), { label: `${d.getMonth() + 1}/${d.getDate()}`, views: 0, likes: 0, engagement: 0, posts: 0 })
  }
  for (const p of posts) {
    const key = dayKey(new Date(timeOf(p.createdAt)))
    const cell = dailyMap.get(key)
    if (!cell) continue
    cell.views += p.views
    cell.likes += p.likes
    cell.engagement += engagementOf(p)
    cell.posts += 1
  }
  const daily = [...dailyMap.values()]

  // 按发布小时的平均浏览
  const hourAgg = Array.from({ length: 24 }, () => ({ views: 0, count: 0 }))
  for (const p of posts) {
    const h = new Date(timeOf(p.createdAt)).getHours()
    hourAgg[h].views += p.views
    hourAgg[h].count += 1
  }
  const hourly: HourPoint[] = hourAgg.map((x, h) => ({ hour: h, avgViews: x.count ? Math.round(x.views / x.count) : 0, count: x.count }))
  const bestHours = hourly
    .filter((x) => x.count > 0)
    .sort((a, b) => b.avgViews - a.avgViews)
    .slice(0, 3)
    .map((x) => x.hour)
    .sort((a, b) => a - b)

  const lengths = bucketize(posts, (p) => {
    const n = charLen(p.text)
    return n <= 60 ? '短（≤60字）' : n <= 140 ? '中（61–140字）' : n <= 280 ? '长（141–280字）' : '长文（>280字）'
  }, ['短（≤60字）', '中（61–140字）', '长（141–280字）', '长文（>280字）'])
  const formats = bucketize(posts, (p) => (p.isReply ? '回复' : '原创'), ['原创', '回复'])
  const pickBest = (arr: BucketStat[]) => arr.filter((x) => x.count > 0).sort((a, b) => b.avgViews - a.avgViews)[0] ?? null

  // 关键词表现：出现该词的推文平均浏览 vs 整体平均
  const kMap = new Map<string, { count: number; views: number }>()
  for (const p of posts) {
    for (const w of new Set(extractKeywords(p.text))) {
      const m = kMap.get(w) ?? { count: 0, views: 0 }
      m.count += 1
      m.views += p.views
      kMap.set(w, m)
    }
  }
  const base = totals.avgViews || 1
  const keywords: KeywordStat[] = [...kMap.entries()]
    .filter(([w, m]) => m.count >= 2 && w.length >= 2 && m.views > 0)
    .map(([w, m]) => {
      const avgViews = Math.round(m.views / m.count)
      return { word: w, count: m.count, avgViews, lift: Math.round((avgViews / base) * 100) / 100 }
    })
    .filter((x) => x.lift >= 1.1)
    .sort((a, b) => b.lift * Math.log2(b.count + 1) - a.lift * Math.log2(a.count + 1))
    .slice(0, 10)

  // 话题标签
  const tagMap = new Map<string, number>()
  for (const p of posts) {
    for (const m of p.text.matchAll(/#([\p{L}\p{N}_]{1,30})/gu)) {
      const tag = m[1]
      tagMap.set(tag, (tagMap.get(tag) ?? 0) + 1)
    }
  }
  const hashtags = [...tagMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([tag, count]) => ({ tag, count }))

  const topPosts = [...posts].sort((a, b) => b.views - a.views).slice(0, 10)
  const topEngaged = [...posts].sort((a, b) => rateOf(b) - rateOf(a)).slice(0, 10)

  // 参考博主聚合（排除自己）
  const self = data.handle.toLowerCase()
  const peerMap = new Map<string, { posts: number; views: number; likes: number; rt: number; replies: number; bm: number; vel: number; overlap: number }>()
  const focus = new Set(keywords.slice(0, 5).map((k) => k.word.toLowerCase()))
  for (const p of Object.values(data.peers)) {
    const h = p.h
    if (!h || (self && h.toLowerCase() === self)) continue
    const m = peerMap.get(h) ?? { posts: 0, views: 0, likes: 0, rt: 0, replies: 0, bm: 0, vel: 0, overlap: 0 }
    m.posts += 1
    m.views += p.v
    m.likes += p.l
    m.rt += p.r
    m.replies += p.rp
    m.bm += p.b
    const hours = Math.max((Date.now() - timeOf(p.t)) / 3_600_000, 0.1)
    m.vel += p.v / hours
    if (focus.size) {
      const low = p.x.toLowerCase()
      for (const w of focus) if (low.includes(w)) { m.overlap += 1; break }
    }
    peerMap.set(h, m)
  }
  const peers: PeerRow[] = [...peerMap.entries()]
    .map(([handle, m]) => {
      const avgViews = Math.round(m.views / m.posts)
      const engagementRate = m.views > 0 ? (m.likes + m.rt + m.replies + m.bm) / m.views : 0
      return {
        handle,
        posts: m.posts,
        avgViews,
        engagementRate: roundRate(engagementRate),
        velocity: Math.round(m.vel / m.posts),
        followers: data.peerProfiles[handle]?.followers,
        overlap: m.overlap,
      }
    })
    .sort((a, b) =>
      (b.overlap * 3 + Math.log10(b.avgViews + 10) + b.engagementRate / 10)
      - (a.overlap * 3 + Math.log10(a.avgViews + 10) + a.engagementRate / 10))
    .slice(0, 8)

  return {
    handle: data.handle,
    profile: data.profile,
    posts,
    rangeDays,
    allPostCount: allPosts.length,
    totals,
    last7,
    prev7,
    last30,
    last90,
    growth,
    cadence,
    daily,
    weekly,
    hourly,
    lengths,
    formats,
    keywords,
    hashtags,
    topPosts,
    topEngaged,
    peers,
    bestHours,
    bestLength: pickBest(lengths),
    bestFormat: pickBest(formats),
  }
}

function bucketize(posts: SelfTweet[], keyOf: (p: SelfTweet) => string, order: string[]): BucketStat[] {
  const map = new Map<string, SelfTweet[]>()
  for (const p of posts) {
    const k = keyOf(p)
    const arr = map.get(k) ?? []
    arr.push(p)
    map.set(k, arr)
  }
  return order.map((label) => {
    const arr = map.get(label) ?? []
    const views = arr.reduce((s, p) => s + p.views, 0)
    const eng = arr.reduce((s, p) => s + engagementOf(p), 0)
    return {
      label,
      count: arr.length,
      avgViews: arr.length ? Math.round(views / arr.length) : 0,
      avgEngagement: arr.length ? Math.round(eng / arr.length) : 0,
    }
  })
}
