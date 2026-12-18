// 时间线监控 + 检测数据存储
import { getAccountRules, normalizeHandle } from './accountRules'

// 黑名单账号的帖子/回复一律不进入待处理池（拉黑后立即生效）
async function getBlockedSet(): Promise<Set<string>> {
  try {
    const rules = await getAccountRules()
    return new Set(rules.blockedHandles || [])
  } catch {
    return new Set()
  }
}

export interface DetectedPost {
  id: string            // 推文 URL 提取的唯一 id
  url: string
  author: string
  text: string
  time: number          // 检测时间
  publishedAt?: number  // 原贴发布时间戳（优先页面 <time datetime>，否则按相对时间估算）

  status: 'pending' | 'drafted' | 'filled' | 'sent' | 'done' | 'ignored' | 'failed'
  isReply?: boolean     // 目标推文是否是对他人的回复
  inReplyTo?: string    // 目标推文回复的对象（handle）
  quoted?: string       // 目标推文引用的另一条推文内容
  thread?: string[]     // 可见的线程上文（原贴 / 父级回复）
  source?: 'timeline' | 'comment'  // 来源：时间线实时流 / 自己帖子下的评论
  views?: number        // 浏览量（来自当前页面推文操作栏）
  replies?: number      // 已有评论数，0 表示暂无评论（抢首评优先）
  likes?: number
  retweets?: number
  bookmarks?: number
  lang?: 'zh' | 'en' | 'ja' | 'ko' | 'other'  // 推文语言（用于回复语言占比）
  voiceName?: string    // 生成时使用的声音档案名
  drafts?: { tone: string; text: string }[]
  lastActionAt?: number // 最近一次自动/手动执行时间
  lastError?: string    // 最近一次执行失败原因
  skipReason?: string   // 未评论原因（流量不足 / 语言占比 / 账号类型等），用于实时流打标签
  authorVerified?: boolean  // 作者是否已认证（蓝V）
  spamFlag?: boolean        // 页面是否把作者标记为垃圾/可疑/受限账号
  accountLabel?: string     // 平台标记的具体文案（如“账号已被限制”）
  media?: string[]          // 推文图片/视频封面地址（用于图片 AI 识别）
  imageDesc?: string        // 图片 AI 识别结果（识别成功时缓存，避免重复调用）
}

export const MONITOR_KEY = 'monitor'        // { enabled: boolean }
export const DETECTED_KEY = 'detected'      // DetectedPost[]（最新 50 条）
export const MONITOR_SCAN_KEY = 'monitorLastScan' // 最近一次时间线扫描时间（心跳）
// 页面刷新后实时流不自动采集：'pending' 待用户确认刷新；'idle' 用户选择暂不刷新
export const LIVE_REFRESH_KEY = 'liveRefreshState'
// 自动评论前的阅读停留倒计时（侧边栏展示）：{ postId, author, kind, ms, endsAt }
export const COMMENT_PACE_KEY = 'commentPace'

// 评论流量门槛：低于 300 不评论；1000 以上优先
export const COMMENT_MIN_VIEWS = 300
export const COMMENT_PRIORITY_VIEWS = 1000
export function commentTier(views = 0): 0 | 1 | 2 {
  if (views >= COMMENT_PRIORITY_VIEWS) return 0
  if (views >= COMMENT_MIN_VIEWS) return 1
  return 2
}

export async function getDetected(): Promise<DetectedPost[]> {
  const r = await chrome.storage.local.get(DETECTED_KEY)
  return r[DETECTED_KEY] ?? []
}

const keyOf = (id: string) => id.match(/\/status\/(\d+)/)?.[1] ?? id
export const postKey = (id: string) => keyOf(String(id ?? ''))

// 已成功回复过的推文（状态 id），用于避免对同一条重复评论
export const REPLIED_KEY = 'repliedPostIds'
// 用户点过「忽略」的推文（状态 id），永久生效：以后不再生成/发送评论
export const IGNORED_KEY = 'ignoredPostIds'

export async function getRepliedIds(): Promise<string[]> {
  const r = await chrome.storage.local.get(REPLIED_KEY)
  return Array.isArray(r[REPLIED_KEY]) ? r[REPLIED_KEY] as string[] : []
}

export async function markReplied(id: string): Promise<void> {
  const key = postKey(id)
  if (!key) return
  const cur = await getRepliedIds()
  if (cur.includes(key)) return
  await chrome.storage.local.set({ [REPLIED_KEY]: [key, ...cur].slice(0, 1000) })
}

export async function getIgnoredIds(): Promise<string[]> {
  const r = await chrome.storage.local.get(IGNORED_KEY)
  return Array.isArray(r[IGNORED_KEY]) ? r[IGNORED_KEY] as string[] : []
}

// 忽略后永久拉黑：即使页面刷新、重新采集到同一条推文，也不会再评论
export async function markIgnored(id: string): Promise<void> {
  const key = postKey(id)
  if (!key) return
  const cur = await getIgnoredIds()
  if (cur.includes(key)) return
  await chrome.storage.local.set({ [IGNORED_KEY]: [key, ...cur].slice(0, 2000) })
}

// 实时流「最热」排序：按浏览量降序；浏览量相同优先评论少的，再按检测时间降序。
// 侧边栏展示与后台自动执行共用同一顺序，保证「流量最好的排在前面进行」。
export function sortByTraffic(posts: DetectedPost[]): DetectedPost[] {
  return [...posts].sort((a, b) => {
    const av = a.views ?? 0
    const bv = b.views ?? 0
    if (av !== bv) return bv - av
    const ar = a.replies ?? 0
    const br = b.replies ?? 0
    if (ar !== br) return ar - br
    return b.time - a.time
  })
}

// 时间线快照同步：让「实时流」列表始终与当前 x.com 页面可见推文保持一致。
// 用本次扫描到的快照替换 timeline 来源条目（保留原有状态/草稿进度），评论来源条目原样保留。
// 快照为空时不覆盖，避免停留在消息/设置等无时间线的页面时把列表清空。
export async function syncTimelineDetected(snapshot: DetectedPost[]): Promise<void> {
  if (!snapshot.length) return
  // 黑名单账号：任何来源的帖子/回复直接剔除，不进入待处理池
  const blocked = await getBlockedSet()
  const isBlocked = (p: { author?: string }) => blocked.has(normalizeHandle(p.author || ''))
  const safe = snapshot.filter((p) => !isBlocked(p))
  const cur = (await getDetected()).filter((p) => !isBlocked(p))
  const existing = new Map(cur.map((x) => [keyOf(x.id), x]))
  const merged = safe.map((p) => {
    const prev = existing.get(keyOf(p.id))
    if (!prev) return p
    return {
      ...p,
      // 保留处理进度，正文与指标以页面当前值为准
      status: prev.status,
      time: prev.time,
      drafts: prev.drafts,
      voiceName: prev.voiceName,
      lastActionAt: prev.lastActionAt,
      lastError: prev.lastError,
      skipReason: prev.skipReason,
      authorVerified: p.authorVerified ?? prev.authorVerified,
      spamFlag: p.spamFlag ?? prev.spamFlag,
      accountLabel: p.accountLabel ?? prev.accountLabel,
      media: p.media?.length ? p.media : prev.media,
      imageDesc: p.imageDesc ?? prev.imageDesc,
      publishedAt: p.publishedAt ?? prev.publishedAt,
      source: prev.source ?? p.source,
    }
  })
  const snapshotKeys = new Set(safe.map((p) => keyOf(p.id)))
  const kept = cur.filter((x) => x.source === 'comment' && !snapshotKeys.has(keyOf(x.id)))
  await chrome.storage.local.set({ [DETECTED_KEY]: [...merged, ...kept].slice(0, 50) })
}

export async function addDetected(posts: DetectedPost[]): Promise<number> {
  if (!posts.length) return 0
  const cur = await getDetected()
  const seen = new Set(cur.map((x) => keyOf(x.id)))
  // 已忽略的推文永久跳过，任何来源（时间线 / 评论）都不再进入待处理
  const ignored = new Set(await getIgnoredIds())
  // 黑名单账号的帖子/回复：直接丢弃，不进入队列
  const blocked = await getBlockedSet()
  const fresh = posts.filter((p) => !seen.has(keyOf(p.id)) && !ignored.has(keyOf(p.id))
    && !blocked.has(normalizeHandle(p.author || '')))
  if (!fresh.length) return 0
  await chrome.storage.local.set({ [DETECTED_KEY]: [...fresh, ...cur].slice(0, 50) })
  return fresh.length
}

export async function updateDetected(id: string, patch: Partial<DetectedPost>): Promise<void> {
  const cur = await getDetected()
  // postId 可能来自 URL（/user/status/123）或纯数字；统一按状态 id 归一后再匹配，
  // 避免自动执行回写 lastReplyResult 时因形态不一致而更新不到条目。
  const key = keyOf(String(id ?? ''))
  await chrome.storage.local.set({ [DETECTED_KEY]: cur.map((x) => (keyOf(String(x.id ?? '')) === key ? { ...x, ...patch } : x)) })
  // 已成功发送回复：记入「已回复」集合，后续自动流程跳过该推文，避免重复评论
  if (patch.status === 'sent') await markReplied(id)
  // 忽略：记入永久忽略黑名单，页面刷新/重新采集后也不会再评论
  if (patch.status === 'ignored') await markIgnored(id)
}

export async function clearDetected(): Promise<void> {
  await chrome.storage.local.set({ [DETECTED_KEY]: [] })
}
