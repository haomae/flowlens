// 直连 X GraphQL（方法学自 UnfollowX 1.15.5）：
// 读取 x.com 的 ct0(CSRF) / twid(自己的 userId) cookie + Web 公共 Bearer，直接请求 X 的 Following 接口，
// 用响应里的 followed_by 判断对方是否回关，从而计算互关 / 非互关。
// 仅用于「账号数据舱」的关注关系分析：不读取密码，不上传任何数据，结果只存本地。
// 说明：访客需要登录 x.com；queryId 会随 X 发版变化，features 缺失时会按 400 报错自愈重试。

import type { RawUserProfile, RawTweetSnapshot } from './account'


export interface FollowingUser {
  id: string
  screenName: string
  name: string
  followers: number
  followedBy: boolean
  verified: boolean
  protected: boolean
  avatar: string
}

export interface FollowingPage {
  users: FollowingUser[]
  nextCursor: string
  self?: { screenName: string; friendsCount: number; followersCount: number }
}

export interface ScanFollowingResult {
  users: FollowingUser[]
  selfScreenName?: string
  friendsCount?: number
  /** 扫描响应里本人粉丝数（比本地缓存新，profile 接口失败时兜底） */
  selfFollowers?: number
  stopped?: string
}

const BEARER = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA'
const FOLLOWING_QID = 'M3LO-sJg6BCWdEliN_C2fQ'
const FOLLOWING_OP = 'Following'

// X GraphQL 公共 features（缺失会被 400 指出，届时自动补齐）
const GRAPHQL_FEATURES: Record<string, boolean> = {
  rweb_tipjar_consumption_enabled: true,
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  articles_preview_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  rweb_video_timestamps_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_enhance_cards_enabled: false,
  rweb_video_screen_enabled: true,
  responsive_web_grok_share_attachment_enabled: true,
  premium_content_api_read_enabled: false,
  responsive_web_grok_analyze_post_enabled: true,
  responsive_web_grok_analyze_button_enabled: true,
  responsive_web_grok_analysis_button_from_backend: true,
  responsive_web_jetfuel_frame: false,
  responsive_web_grok_imagine_annotation_enabled: true,
  responsive_web_grok_analyze_button_fetch_trends_enabled: true,
  responsive_web_grok_annotations_enabled: true,
  responsive_web_grok_image_annotation_new_dynamic_label_features_enabled: true,
  responsive_web_grok_community_note_auto_translation_is_enabled: true,
  responsive_web_grok_show_grok_translated_post: true,
  responsive_web_profile_redesign_enabled: true,
  post_ctas_fetch_enabled: true,
  responsive_web_grok_analyze_post_followups_enabled: true,
  responsive_web_profile_redirect_enabled: true,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  responsive_web_grok_image_annotation_enabled: true,
}

function getCookies(): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    try {
      chrome.cookies.getAll({ domain: '.x.com' }, (cookies) => {
        const map: Record<string, string> = {}
        for (const c of cookies || []) map[c.name] = c.value
        resolve(map)
      })
    } catch {
      resolve({})
    }
  })
}

export async function getCsrfToken(): Promise<string> {
  const c = await getCookies()
  return c.ct0 || ''
}

export async function getCurrentUserId(): Promise<string> {
  const c = await getCookies()
  if (!c.twid) throw new Error('未登录 x.com（缺少 twid），请先在浏览器登录 X')
  const decoded = decodeURIComponent(c.twid)
  const m = decoded.match(/u=(\d+)/)
  if (!m) throw new Error('无法解析当前账号 ID')
  return m[1]
}

function headers(csrf: string): Record<string, string> {
  return {
    authorization: `Bearer ${BEARER}`,
    'x-csrf-token': csrf,
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-active-user': 'yes',
    'content-type': 'application/json',
  }
}

function parseMissingFeatures(text: string): string[] {
  try {
    const data = JSON.parse(text)
    const msg = String(data?.errors?.[0]?.message || '')
    const m = msg.match(/cannot be null:\s*(.+)/i)
    if (m) return m[1].split(',').map((s) => s.trim()).filter(Boolean)
  } catch { /* noop */ }
  return []
}

async function graphqlGet<T>(queryId: string, op: string, variables: unknown, csrf: string, retries = 3, fieldToggles?: unknown): Promise<T> {
  for (let attempt = 0; attempt < retries; attempt++) {
    let url = `https://x.com/i/api/graphql/${queryId}/${op}?variables=${encodeURIComponent(JSON.stringify(variables))}&features=${encodeURIComponent(JSON.stringify(GRAPHQL_FEATURES))}`
    if (fieldToggles) url += `&fieldToggles=${encodeURIComponent(JSON.stringify(fieldToggles))}`
    const res = await fetch(url, { method: 'GET', headers: headers(csrf), credentials: 'include' })
    if (res.status === 429) throw new Error('429_RATE_LIMIT')
    if (res.status === 400) {
      const text = await res.text().catch(() => '')
      const missing = parseMissingFeatures(text)
      if (missing.length) {
        for (const f of missing) if (!(f in GRAPHQL_FEATURES)) GRAPHQL_FEATURES[f] = true
        continue
      }
      throw new Error(`HTTP 400: ${text.slice(0, 160)}`)
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`)
    }
    return await res.json() as T
  }
  throw new Error('GraphQL 重试次数超限')
}

function mapUser(u: any): FollowingUser | null {
  const result = u?.content?.itemContent?.user_results?.result
  if (!result || result.__typename === 'UserUnavailable') return null
  const legacy = result.legacy || {}
  const core = result.core || {}
  const perspective = result.relationship_perspectives || {}
  const screenName = core.screen_name || legacy.screen_name || ''
  if (!screenName) return null
  return {
    id: String(result.rest_id || legacy.id_str || ''),
    screenName,
    name: core.name || legacy.name || '',
    followers: Number(legacy.followers_count) || 0,
    followedBy: legacy.followed_by === true || perspective.followed_by === true,
    verified: !!result.is_blue_verified || !!legacy.verified,
    protected: !!legacy.protected,
    avatar: String(legacy.profile_image_url_https || '').replace('_normal', '_bigger'),
  }
}

export async function fetchFollowingPage(userId: string, csrf: string, cursor = ''): Promise<FollowingPage> {
  const variables: Record<string, unknown> = { userId, count: 50, includePromotedContent: false }
  if (cursor) variables.cursor = cursor
  const data = await graphqlGet<any>(FOLLOWING_QID, FOLLOWING_OP, variables, csrf)
  const instructions = data?.data?.user?.result?.timeline?.timeline?.instructions || []
  const entries: any[] = instructions.find((i: any) => i.type === 'TimelineAddEntries')?.entries || []
  const users: FollowingUser[] = []
  let nextCursor = ''
  for (const entry of entries) {
    const id = String(entry?.entryId || '')
    if (id.startsWith('user-')) {
      const u = mapUser(entry)
      if (u) users.push(u)
    } else if (id.startsWith('cursor-bottom')) {
      nextCursor = String(entry?.content?.value || '')
    }
  }
  const selfCore = data?.data?.user?.result?.core || {}
  const selfLegacy = data?.data?.user?.result?.legacy || {}
  const self = selfCore.screen_name
    ? {
        screenName: String(selfCore.screen_name),
        friendsCount: Number(selfLegacy.friends_count) || 0,
        followersCount: Number(selfLegacy.followers_count) || 0,
      }
    : undefined
  return { users, nextCursor, self }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// 扫描关注列表（分页）。maxPages 控制上限以避免 429；onProgress 回报已扫描数量。
export async function scanFollowing(opts: {
  maxPages?: number
  onProgress?: (scanned: number, total?: number) => void
  shouldStop?: () => boolean
} = {}): Promise<ScanFollowingResult> {
  const csrf = await getCsrfToken()
  if (!csrf) throw new Error('未登录 x.com（缺少 ct0），请先登录')
  const userId = await getCurrentUserId()
  const maxPages = Math.max(1, opts.maxPages ?? 40)
  const seen = new Map<string, FollowingUser>()
  let cursor = ''
  let selfScreenName: string | undefined
  let friendsCount: number | undefined
  let selfFollowers: number | undefined
  let stopped: string | undefined

  for (let page = 0; page < maxPages; page++) {
    if (opts.shouldStop?.()) { stopped = '用户停止'; break }
    let res: FollowingPage
    try {
      res = await fetchFollowingPage(userId, csrf, cursor)
    } catch (e: any) {
      stopped = e?.message === '429_RATE_LIMIT' ? '触发 X 限流（429），已停止，可稍后再试' : (e?.message || '请求失败')
      break
    }
    if (res.self && !selfScreenName) {
      selfScreenName = res.self.screenName
      friendsCount = res.self.friendsCount
      selfFollowers = res.self.followersCount
    }
    for (const u of res.users) if (!seen.has(u.id)) seen.set(u.id, u)
    opts.onProgress?.(seen.size, friendsCount)
    if (!res.nextCursor || !res.users.length) break
    cursor = res.nextCursor
    // 翻页间隔压到 120~250ms：关注列表几十页也能十几秒内扫完，同时留出基本限流缓冲
    await sleep(120 + Math.random() * 130)
  }

  return { users: [...seen.values()], selfScreenName, friendsCount, selfFollowers, stopped }
}

// 取消关注某个用户（直连 1.1 接口）。429 抛 429_RATE_LIMIT 由调用方停止。
export async function unfollowUser(userId: string): Promise<void> {
  const csrf = await getCsrfToken()
  if (!csrf) throw new Error('未登录 x.com（缺少 ct0）')
  const res = await fetch('https://x.com/i/api/1.1/friendships/destroy.json', {
    method: 'POST',
    headers: { ...headers(csrf), 'content-type': 'application/x-www-form-urlencoded' },
    credentials: 'include',
    body: `user_id=${encodeURIComponent(userId)}`,
  })
  if (res.status === 429) throw new Error('429_RATE_LIMIT')
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`)
  }
}

// 关注某个用户（回关 / 互关用）。429 抛 429_RATE_LIMIT。
export async function followUser(userId: string): Promise<void> {
  const csrf = await getCsrfToken()
  if (!csrf) throw new Error('未登录 x.com（缺少 ct0）')
  const res = await fetch('https://x.com/i/api/1.1/friendships/create.json', {
    method: 'POST',
    headers: { ...headers(csrf), 'content-type': 'application/x-www-form-urlencoded' },
    credentials: 'include',
    body: `user_id=${encodeURIComponent(userId)}`,
  })
  if (res.status === 429) throw new Error('429_RATE_LIMIT')
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`)
  }
}

// 粉丝列表：走稳定的 v1.1 REST（GraphQL Followers queryId 易失效）。v1.1 user 自带
// following（我是否已关注 TA）与 verified/verified_type（蓝V）。
export interface FollowerUser {
  id: string
  screenName: string
  name: string
  following: boolean
  verified: boolean
  followers: number
  avatar: string
}

export type XLog = (text: string, level?: 'info' | 'error' | 'success') => void

// 数粉丝：分页拉 followers/list（200/页）去重计数。这是最可靠的粉丝数来源，
// 不依赖 GraphQL queryId / SSR HTML，和「蓝V 粉丝扫描」用的是同一套接口。
export async function countFollowersExact(maxPages = 20): Promise<number> {
  const csrf = await getCsrfToken()
  if (!csrf) return 0
  const userId = await getCurrentUserId()
  const seen = new Set<string>()
  let cursor = ''
  for (let page = 0; page < maxPages; page++) {
    let res: { users: FollowerUser[]; nextCursor: string }
    try {
      res = await fetchFollowersPage(userId, csrf, cursor)
    } catch {
      break
    }
    for (const u of res.users) seen.add(u.id)
    if (!res.nextCursor || !res.users.length) break
    cursor = res.nextCursor
    await sleep(150)
  }
  return seen.size
}

async function fetchFollowersPage(userId: string, csrf: string, cursor = '', log?: XLog): Promise<{ users: FollowerUser[]; nextCursor: string }> {
  let url = `https://x.com/i/api/1.1/followers/list.json?user_id=${userId}&count=200&skip_status=true&include_user_entities=false`
  if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`
  const res = await fetch(url, { headers: headers(csrf), credentials: 'include' })
  if (res.status === 429) { log?.('粉丝接口 429 限流', 'error'); throw new Error('429_RATE_LIMIT') }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    log?.(`粉丝接口 HTTP ${res.status}：${text.slice(0, 200)}`, 'error')
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`)
  }
  const data = await res.json() as any
  const rawUsers: any[] = Array.isArray(data?.users) ? data.users : []
  if (!cursor) {
    log?.(`粉丝接口 HTTP ${res.status}，首屏 ${rawUsers.length} 位，next=${String(data?.next_cursor_str ?? '—')}`)
    const u0 = rawUsers[0]
    if (u0) {
      log?.(`首条字段：is_blue_verified=${u0.is_blue_verified} verified_type=${u0.verified_type} verified=${u0.verified} following=${u0.following} followers=${u0.followers_count}`)
    } else {
      log?.(`粉丝接口返回空 users（响应键：${Object.keys(data || {}).join(',') || '无'}）`, 'error')
    }
  }
  const users: FollowerUser[] = (rawUsers)
    .map((u: any) => ({
      id: String(u.id_str || u.id || ''),
      screenName: u.screen_name || '',
      name: u.name || '',
      following: u.following === true,
      // 兼容多种蓝V标识字段（v1.1 不同版本返回不一致）
      verified: u.is_blue_verified === true || u.ext_is_blue_verified === true
        || u.verified_type === 'blue' || u.verified === true || u.ext_verified === true,
      followers: Number(u.followers_count) || 0,
      avatar: String(u.profile_image_url_https || '').replace('_normal', '_bigger'),
    })).filter((u: FollowerUser) => u.id && u.screenName)
  const nextCursor = data?.next_cursor_str && data.next_cursor_str !== '0' ? String(data.next_cursor_str) : ''
  return { users, nextCursor }
}

// 认证粉丝（verified_followers）GraphQL —— 只有这个接口带蓝V标识，v1.1 粉丝列表没有。
type GraphQLFollower = FollowingUser & { following: boolean }

function mapGraphQLFollower(u: any): GraphQLFollower | null {
  const result = u?.content?.itemContent?.user_results?.result
  if (!result || result.__typename === 'UserUnavailable') return null
  const legacy = result.legacy || {}
  const core = result.core || {}
  const perspective = result.relationship_perspectives || {}
  const screenName = core.screen_name || legacy.screen_name || ''
  if (!screenName) return null
  return {
    id: String(result.rest_id || legacy.id_str || ''),
    screenName,
    name: core.name || legacy.name || '',
    followers: Number(legacy.followers_count) || 0,
    followedBy: legacy.followed_by === true || perspective.followed_by === true,
    verified: !!result.is_blue_verified || !!result.verified || !!legacy.verified,
    protected: !!legacy.protected,
    avatar: String(legacy.profile_image_url_https || '').replace('_normal', '_bigger'),
    following: legacy.following === true || perspective.following === true,
  }
}

function parseGraphQLFollowerList(data: any): { users: GraphQLFollower[]; nextCursor: string } {
  const instructions = data?.data?.user?.result?.timeline?.timeline?.instructions
    || data?.data?.user?.result?.timeline_v2?.timeline?.instructions || []
  const entries: any[] = []
  for (const ins of instructions) if (Array.isArray(ins?.entries)) entries.push(...ins.entries)
  const users: GraphQLFollower[] = []
  let nextCursor = ''
  for (const entry of entries) {
    const id = String(entry?.entryId || '')
    if (id.startsWith('cursor-bottom')) { nextCursor = String(entry?.content?.value || ''); continue }
    if (id.startsWith('user-')) {
      const u = mapGraphQLFollower(entry)
      if (u) users.push(u)
    }
  }
  return { users, nextCursor }
}

const VERIFIED_FOLLOWERS_OPS = ['BlueVerifiedFollowers', 'VerifiedFollowers']

// 拉取一页「认证粉丝」。优先用页面网络钩子回传的真实操作名/queryId，其次运行时发现。
async function fetchVerifiedFollowersPage(userId: string, csrf: string, cursor = ''): Promise<{ users: GraphQLFollower[]; nextCursor: string }> {
  const cache = await getQueryIdCache()
  const cachedOps = Object.keys(cache).filter((k) => /verified.*follower|blueverified/i.test(k))
  const ops = [...new Set([...cachedOps, ...VERIFIED_FOLLOWERS_OPS])]
  let lastErr = ''
  for (const op of ops) {
    const qid = cache[op] || await resolveQueryId(op)
    if (!qid) continue
    try {
      const variables: Record<string, unknown> = { userId, count: 50, includePromotedContent: false }
      if (cursor) variables.cursor = cursor
      const data = await graphqlGet<any>(qid, op, variables, csrf)
      return parseGraphQLFollowerList(data)
    } catch (e: any) {
      lastErr = e?.message || String(e)
    }
  }
  throw new Error(lastErr || '未获取到认证粉丝接口 ID（可先打开一次该账号的 verified_followers 页让扩展记录接口）')
}

// 直接抓认证粉丝页 HTML（SSR 内含数据），不依赖 queryId；返回本页认证粉丝及我的关注状态
export interface HtmlVerifiedFollower { id: string; screenName: string; name: string; following: boolean }

export async function fetchVerifiedFollowersViaHtml(handle: string): Promise<HtmlVerifiedFollower[]> {
  const h = String(handle || '').replace(/^@/, '').trim()
  if (!h) throw new Error('缺少账号 handle')
  const url = `https://x.com/${h}/verified_followers`
  const res = await fetch(url, { credentials: 'include', headers: { accept: 'text/html,application/xhtml+xml' } })
  if (res.status === 429) throw new Error('429_RATE_LIMIT')
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const html = await res.text()
  // 页面是 React flight 流，字段被转义成 \" ，先还原成普通 JSON 片段
  const norm = html.split('\\"').join('"')
  const boolByKey = (block: string, k: string): boolean | '' => {
    const token = '"' + k + '":'
    const idx = block.indexOf(token)
    if (idx < 0) return ''
    return block.slice(idx + token.length, idx + token.length + 5).startsWith('true')
  }
  const key = '"screen_name":"'
  const out: HtmlVerifiedFollower[] = []
  const seen = new Set<string>()
  let i = 0
  while ((i = norm.indexOf(key, i)) >= 0) {
    const snStart = i + key.length
    let e = snStart
    while (e < norm.length && norm[e] !== '"') e++
    const screenName = norm.slice(snStart, e)
    const back = norm.slice(Math.max(0, i - 400), i)
    const ni = back.lastIndexOf('"name":"')
    let name = ''
    if (ni >= 0) {
      const ns = ni + 8
      let ne = ns
      while (ne < back.length && back[ne] !== '"') ne++
      name = back.slice(ns, ne)
    }
    const block = norm.slice(i, i + 900)
    let id = ''
    const rk = '"rest_id":"'
    const ri = block.indexOf(rk)
    if (ri >= 0) {
      const rs = ri + rk.length
      let re = rs
      while (re < block.length && block[re] >= '0' && block[re] <= '9') re++
      id = block.slice(rs, re)
    }
    const isF = boolByKey(block, 'is_following')
    const rel = boolByKey(block, 'following')
    const following = isF !== '' ? isF === true : rel === true
    if (screenName && !seen.has(screenName)) {
      seen.add(screenName)
      out.push({ id, screenName, name, following })
    }
    i = e
    if (out.length > 200) break
  }
  return out
}

// 扫描「认证粉丝」，返回「蓝V 且我还没关注」的用户（用于自动互关）。
export async function scanBlueFollowers(opts: {
  maxPages?: number
  onProgress?: (scanned: number) => void
  shouldStop?: () => boolean
  log?: XLog
  handle?: string
} = {}): Promise<{ users: FollowerUser[]; scanned: number; verifiedTotal: number; stopped?: string }> {
  const log = opts.log
  const csrf = await getCsrfToken()
  if (!csrf) { log?.('未登录 x.com（缺少 ct0）', 'error'); throw new Error('未登录 x.com（缺少 ct0），请先登录') }
  const userId = await getCurrentUserId()
  const maxPages = Math.max(1, opts.maxPages ?? 20)

  // 0) 首选：直接抓认证粉丝页 HTML（SSR 含数据，无需 queryId，最稳）
  if (opts.handle) {
    try {
      log?.(`开始拉取认证粉丝（HTML）：@${opts.handle}`)
      const list = await fetchVerifiedFollowersViaHtml(opts.handle)
      const self = String(opts.handle).replace(/^@/, '').toLowerCase()
      const others = list.filter((u) => u.screenName.toLowerCase() !== self)
      const notFollow = others.filter((u) => !u.following && u.id)
      log?.(`认证粉丝（HTML）：本页 ${others.length} 位，我已关注 ${others.length - notFollow.length}，未回关 ${notFollow.length}`)
      return {
        users: notFollow.map((u) => ({
          id: u.id, screenName: u.screenName, name: u.name,
          following: false, verified: true, followers: 0, avatar: '',
        })),
        scanned: others.length,
        verifiedTotal: others.length,
      }
    } catch (e: any) {
      log?.(`认证粉丝 HTML 抓取失败：${e?.message || ''}，改用 GraphQL`, 'error')
    }
  }

  log?.(`开始拉取认证粉丝：userId=${userId}，最多 ${maxPages} 页`)

  // 1) 首选认证粉丝 GraphQL（带蓝V标识）
  const seen = new Map<string, GraphQLFollower>()
  let cursor = ''
  let scanned = 0
  let stopped: string | undefined
  let gqlFailed = ''
  for (let page = 0; page < maxPages; page++) {
    if (opts.shouldStop?.()) { stopped = '用户停止'; break }
    let res: { users: GraphQLFollower[]; nextCursor: string }
    try {
      res = await fetchVerifiedFollowersPage(userId, csrf, cursor)
    } catch (e: any) {
      gqlFailed = e?.message || '认证粉丝接口不可用'
      log?.(`认证粉丝接口失败：${gqlFailed}`, 'error')
      break
    }
    scanned += res.users.length
    for (const u of res.users) if (!seen.has(u.id)) seen.set(u.id, u)
    log?.(`第 ${page + 1} 页：返回 ${res.users.length} 位，累计 ${seen.size}${res.nextCursor ? '' : '（无更多）'}`)
    opts.onProgress?.(scanned)
    if (!res.nextCursor || !res.users.length) break
    cursor = res.nextCursor
    await sleep(350 + Math.random() * 250)
  }

  if (!gqlFailed) {
    const all = [...seen.values()]
    const followingCount = all.filter((u) => u.following).length
    const blue = all.filter((u) => u.verified && !u.following).sort((a, b) => b.followers - a.followers)
    log?.(`汇总（认证粉丝）：认证粉丝 ${all.length}，我已关注 ${followingCount}，未回关 ${blue.length}${stopped ? `（${stopped}）` : ''}`, stopped ? 'error' : 'info')
    return {
      users: blue.map((u) => ({ ...u })) as FollowerUser[],
      scanned,
      verifiedTotal: all.length,
      stopped,
    }
  }

  // 2) 回退：v1.1 全量粉丝（不含蓝V字段，无法识别，仅统计并明确提示）
  log?.('回退到 v1.1 粉丝列表：该接口不含蓝V标识，无法识别蓝V（请先打开一次 verified_followers 页）', 'error')
  const seen2 = new Map<string, FollowerUser>()
  cursor = ''
  scanned = 0
  for (let page = 0; page < maxPages; page++) {
    if (opts.shouldStop?.()) { stopped = '用户停止'; break }
    let res: { users: FollowerUser[]; nextCursor: string }
    try {
      res = await fetchFollowersPage(userId, csrf, cursor, log)
    } catch (e: any) {
      stopped = e?.message === '429_RATE_LIMIT' ? '触发 X 限流（429），已停止' : (e?.message || '请求失败')
      log?.(`第 ${page + 1} 页请求失败：${stopped}`, 'error')
      break
    }
    scanned += res.users.length
    for (const u of res.users) if (!seen2.has(u.id)) seen2.set(u.id, u)
    log?.(`（v1.1）第 ${page + 1} 页：返回 ${res.users.length} 位，累计 ${seen2.size}${res.nextCursor ? '' : '（无更多）'}`)
    opts.onProgress?.(scanned)
    if (!res.nextCursor || !res.users.length) break
    cursor = res.nextCursor
    await sleep(350 + Math.random() * 250)
  }
  const all2 = [...seen2.values()]
  log?.(`汇总（v1.1，无蓝V字段）：粉丝 ${all2.length}${stopped ? `（${stopped}）` : ''}`, 'error')
  return { users: [], scanned, verifiedTotal: 0, stopped: stopped || gqlFailed }
}

// ---------- 直连采集：本人资料 + 本人推文（含浏览量） ----------
// 学自 UnfollowX：全部走 cookies(ct0/twid) + Bearer 直连 GraphQL，不依赖滚动页面。
// X 的 queryId 每 2~4 周轮换，写死会失效；这里首次从 x.com 前端 bundle 运行时发现并缓存。

export const QID_CACHE_KEY = 'xQueryIds'
const QID_SEEDS: Record<string, string> = {
  Following: FOLLOWING_QID,
  UserByScreenName: 'xc8f1g7BYqr6VTzTbvNlGw',
  UserTweets: 'Y59DTUMfcKmUAATiT2SlTw',
  UserTweetsAndReplies: '',
}

function matchOpInText(text: string, op: string): string {
  if (!text) return ''
  const patterns = [
    `queryId:"([A-Za-z0-9_-]+)",operationName:"${op}"`,
    `operationName:"${op}"[^}]{0,300}?queryId:"([A-Za-z0-9_-]+)"`,
    `"queryId":"([A-Za-z0-9_-]+)"[^}]{0,300}?"operationName":"${op}"`,
    `"operationName":"${op}"[^}]{0,300}?"queryId":"([A-Za-z0-9_-]+)"`,
  ]
  for (const p of patterns) {
    const m = text.match(new RegExp(p))
    if (m) return m[1]
  }
  return ''
}

async function getQueryIdCache(): Promise<Record<string, string>> {
  try {
    const r = await chrome.storage.local.get(QID_CACHE_KEY)
    return (r?.[QID_CACHE_KEY] as Record<string, string>) || {}
  } catch { return {} }
}

// 解析某个 GraphQL 操作的 queryId：优先缓存，其次从 x.com 主 bundle 现场发现，最后用种子兜底
export async function resolveQueryId(op: string, forceDiscover = false): Promise<string> {
  const cache = await getQueryIdCache()
  if (!forceDiscover && cache[op]) return cache[op]
  let qid = ''
  try {
    const resp = await fetch('https://x.com/home', { credentials: 'include' })
    if (resp.ok) {
      const html = await resp.text()
      qid = matchOpInText(html, op)
      if (!qid) {
        const srcs = [...new Set([
          ...[...html.matchAll(/https:\/\/abs\.twimg\.com\/[^"'\\\s]+?\.js/g)].map((m) => m[0]),
          ...[...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => m[1]),
        ])]
        // 操作映射通常在 main/api/shared/entry 等 bundle 中，优先这些并限制数量
        srcs.sort((a, b) => (/main|api|shared|entry|client/.test(b) ? 1 : 0) - (/main|api|shared|entry|client/.test(a) ? 1 : 0))
        for (const src of srcs.slice(0, 40)) {
          try {
            const js = await (await fetch(src)).text()
            qid = matchOpInText(js, op)
            if (qid) break
          } catch { /* skip */ }
        }
      }
    }
  } catch { /* network */ }
  // 只缓存「从页面真实发现」的 queryId；种子/旧缓存不写回，避免把失效 ID 固化下来
  const discovered = qid
  if (!qid) qid = cache[op] || QID_SEEDS[op] || ''
  if (discovered) {
    const next = { ...cache, [op]: discovered }
    chrome.storage.local.set({ [QID_CACHE_KEY]: next }).catch(() => {})
  }
  return qid
}

function selfFromUserResult(result: any): RawUserProfile | null {
  if (!result || result.__typename === 'UserUnavailable') return null
  const legacy = result.legacy || {}
  const core = result.core || {}
  const screenName = core.screen_name || legacy.screen_name || ''
  if (!screenName) return null
  return {
    screenName,
    name: core.name || legacy.name || '',
    followers: Number(legacy.followers_count) || 0,
    following: Number(legacy.friends_count) || 0,
    tweets: Number(legacy.statuses_count) || 0,
    likes: Number(legacy.favourites_count) || 0,
    createdAt: String(legacy.created_at || ''),
    avatar: String(legacy.profile_image_url_https || '').replace('_normal', '_bigger'),
    premium: !!result.is_blue_verified || !!legacy.verified,
    isSelf: true,
  }
}

// 从 x.com/home HTML 中按 rest_id 定位本人实体对象（brace-match），再解析
function extractOwnUserFromHtml(html: string, myUserId: string): RawUserProfile | null {
  if (!html || !myUserId) return null
  const key = `"rest_id":"${myUserId}"`
  const idx = html.indexOf(key)
  if (idx === -1) return null
  let start = idx
  while (start > 0 && html[start] !== '{') start--
  if (html[start] !== '{') return null
  let depth = 0, end = -1, inStr = false, esc = false
  for (let i = start; i < html.length; i++) {
    const ch = html[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) { end = i; break } }
  }
  if (end === -1) return null
  try { return selfFromUserResult(JSON.parse(html.slice(start, end + 1))) } catch { return null }
}

// 新版 Relay 版 UserByScreenName（X 2026 改版后的结构）
// 返回：data.user_result_by_screen_name.result.relationship_counts = { followers, following }
// 旧版 legacy.followers_count 已不再返回，v1.1 users/show 也被 Cloudflare 拦截，这里是唯一权威来源。
const USER_RELAY_QID = '3RyYnwu-d2G4Ohnswl82Vw'

export interface ProfileRelay {
  screenName: string
  name: string
  followers: number
  following: number
  tweets: number
  premium: boolean
  createdAt: string
  avatar: string
}

export async function fetchProfileCountsRelay(handle: string): Promise<ProfileRelay | null> {
  const h = String(handle || '').replace(/^@/, '').trim()
  if (!h) return null
  const csrf = await getCsrfToken()
  if (!csrf) return null
  const cache = await getQueryIdCache()
  const candidates = [...new Set([cache.UserByScreenName, USER_RELAY_QID].filter(Boolean))]
  const variables = {
    screenName: h,
    withIdentity: true,
    __relay_internal__pv__xclientsfeaturesappviewercansendmoneyrelayprovider: false,
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
  }
  for (const qid of candidates) {
    try {
      const url = `https://x.com/i/api/graphql/${qid}/UserByScreenName?variables=${encodeURIComponent(JSON.stringify(variables))}`
      const res = await fetch(url, { headers: headers(csrf), credentials: 'include' })
      if (!res.ok) continue
      const data = await res.json() as any
      const result = data?.data?.user_result_by_screen_name?.result
        || data?.data?.user?.result
      if (!result) continue
      const counts = result.relationship_counts || {}
      const followers = Number(counts.followers ?? result.legacy?.followers_count ?? 0)
      const following = Number(counts.following ?? result.legacy?.friends_count ?? 0)
      if (!followers && !following) continue
      return {
        screenName: String(result.core?.screen_name || result.legacy?.screen_name || h),
        name: String(result.core?.name || result.legacy?.name || ''),
        followers,
        following,
        tweets: Number(result.tweet_counts?.tweets ?? result.legacy?.statuses_count ?? 0),
        premium: !!(result.verification?.is_blue_verified ?? result.is_blue_verified ?? result.legacy?.verified),
        createdAt: result.core?.created_at_ms
          ? new Date(Number(result.core.created_at_ms)).toISOString()
          : String(result.legacy?.created_at || ''),
        avatar: String(result.avatar?.image_url || result.legacy?.profile_image_url_https || '').replace('_normal', '_bigger'),
      }
    } catch { /* 换下一个 queryId */ }
  }
  return null
}

// v1.1 users/show：不依赖 GraphQL queryId，返回权威的 followers_count / friends_count。
// 注意：2026 年起该接口常被 Cloudflare 403，仅作兜底保留。
export interface ProfileV11 {
  screenName: string
  name: string
  followers: number
  following: number
  tweets: number
  likes: number
  premium: boolean
  createdAt: string
  avatar: string
}

export async function fetchProfileV11(handleOrId: string): Promise<ProfileV11 | null> {
  const key = String(handleOrId || '').replace(/^@/, '').trim()
  if (!key) return null
  const csrf = await getCsrfToken()
  if (!csrf) return null
  const q = /^\d+$/.test(key) ? `user_id=${key}` : `screen_name=${encodeURIComponent(key)}`
  const res = await fetch(`https://x.com/i/api/1.1/users/show.json?${q}&include_entities=false&skip_status=true`, {
    headers: headers(csrf), credentials: 'include',
  })
  if (res.status === 429) throw new Error('429_RATE_LIMIT')
  if (!res.ok) return null
  const u = await res.json() as any
  const followers = Number(u?.followers_count)
  if (!Number.isFinite(followers)) return null
  return {
    screenName: String(u.screen_name || key),
    name: String(u.name || ''),
    followers,
    following: Number(u.friends_count) || 0,
    tweets: Number(u.statuses_count) || 0,
    likes: Number(u.favourites_count) || 0,
    premium: u.is_blue_verified === true || u.verified === true,
    createdAt: String(u.created_at || ''),
    avatar: String(u.profile_image_url_https || '').replace('_normal', '_bigger'),
  }
}

// 从个人主页 HTML 直接读关注数 / 粉丝数（SSR 内嵌，和页面显示一致；不依赖 GraphQL queryId）
export async function fetchProfileCountsViaHtml(handle: string): Promise<{ followers: number; following: number } | null> {
  const h = String(handle || '').replace(/^@/, '').trim()
  if (!h) return null
  const res = await fetch(`https://x.com/${h}`, { credentials: 'include', headers: { accept: 'text/html,application/xhtml+xml' } })
  if (!res.ok) return null
  const html = (await res.text()).split('\\"').join('"')
  const num = (k: string): number => {
    const m = html.match(new RegExp(`"${k}":(\\d+)`))
    return m ? Number(m[1]) : 0
  }
  const followers = num('followers_count')
  const following = num('friends_count')
  if (!followers && !following) return null
  return { followers, following }
}

// 本人资料：先确定 handle，再用 UserByScreenName 拿权威完整字段（粉丝/关注/推文/点赞/注册时间）
export async function fetchOwnProfileDirect(preferredHandle = ''): Promise<RawUserProfile | null> {
  const csrf = await getCsrfToken()
  if (!csrf) throw new Error('未登录 x.com（缺少 ct0），请先登录')
  const userId = await getCurrentUserId()

  // 1) 确定 handle：优先传入，其次 Following 响应里的 data.user.result，最后 home HTML
  let handle = String(preferredHandle || '').replace(/^@/, '').trim()
  let fallback: RawUserProfile | null = null
  try {
    const data = await graphqlGet<any>(FOLLOWING_QID, FOLLOWING_OP, { userId, count: 20, includePromotedContent: false }, csrf)
    const me = selfFromUserResult(data?.data?.user?.result)
    if (me) {
      fallback = me
      if (me.screenName) handle = me.screenName
    }
  } catch { /* continue */ }
  if (!handle) {
    try {
      const resp = await fetch('https://x.com/home', { credentials: 'include' })
      if (resp.ok) {
        const me = extractOwnUserFromHtml(await resp.text(), userId)
        if (me) { fallback = fallback || me; if (me.screenName) handle = me.screenName }
      }
    } catch { /* noop */ }
  }

  // 2) UserByScreenName 拿权威资料（粉丝数等字段最全）；queryId 失效时强制重新发现一次
  if (handle) {
    for (const rediscover of [false, true]) {
      try {
        const qid = await resolveQueryId('UserByScreenName', rediscover)
        if (!qid) continue
        const data = await graphqlGet<any>(qid, 'UserByScreenName', { screen_name: handle, withSafetyModeUserFields: true }, csrf)
        const full = selfFromUserResult(data?.data?.user?.result)
        if (full) {
          return {
            ...fallback,
            ...full,
            screenName: full.screenName || handle,
            name: full.name || fallback?.name || '',
            createdAt: full.createdAt || fallback?.createdAt || '',
            avatar: full.avatar || fallback?.avatar || '',
            premium: full.premium || !!fallback?.premium,
            isSelf: true,
          }
        }
      } catch { /* 再试下一次 */ }
    }
  }
  return fallback
}

export interface DirectTimelineResult { tweets: RawTweetSnapshot[]; nextCursor: string }

function parseTweetResult(result: any): RawTweetSnapshot | null {
  if (!result) return null
  const tweet = result.tweet || result
  const legacy = tweet.legacy
  if (!legacy) return null
  const id = String(legacy.id_str || tweet.rest_id || '')
  if (!id) return null
  const views = parseInt(String(tweet.views?.count ?? result.views?.count ?? '0'), 10) || 0
  const userResult = tweet.core?.user_results?.result || result.core?.user_results?.result
  const screenName = userResult?.legacy?.screen_name || userResult?.core?.screen_name || ''
  const noteText = tweet.note_tweet?.note_tweet_results?.result?.text
  return {
    id,
    screenName,
    views,
    likes: Number(legacy.favorite_count) || 0,
    retweets: Number(legacy.retweet_count) || 0,
    replies: Number(legacy.reply_count) || 0,
    bookmarks: Number(legacy.bookmark_count) || 0,
    createdAt: String(legacy.created_at || ''),
    text: String(noteText || legacy.full_text || ''),
    isReply: !!legacy.in_reply_to_status_id_str,
  }
}

function parseUserTimeline(data: any): DirectTimelineResult {
  const instructions = data?.data?.user?.result?.timeline?.timeline?.instructions
    || data?.data?.user?.result?.timeline_v2?.timeline?.instructions || []
  const entries: any[] = []
  for (const ins of instructions) {
    if (Array.isArray(ins?.entries)) entries.push(...ins.entries)
    if (ins?.type === 'TimelinePinEntry' && ins.entry) entries.push(ins.entry)
  }
  const tweets: RawTweetSnapshot[] = []
  let nextCursor = ''
  for (const entry of entries) {
    const id = String(entry?.entryId || '')
    if (id.startsWith('cursor-bottom')) { nextCursor = String(entry?.content?.value || ''); continue }
    const t = parseTweetResult(entry?.content?.itemContent?.tweet_results?.result)
    if (t) tweets.push(t)
  }
  return { tweets, nextCursor }
}

// 拉取本人推文时间线一页（UserTweets / UserTweetsAndReplies）。queryId 失效时自动重新发现一次。
export async function fetchUserTimelinePage(
  op: 'UserTweets' | 'UserTweetsAndReplies',
  userId: string,
  csrf: string,
  cursor = '',
): Promise<DirectTimelineResult> {
  const run = async (rediscover: boolean) => {
    const qid = await resolveQueryId(op, rediscover)
    if (!qid) throw new Error(`未获取到 ${op} 的接口 ID（X 可能已改版）`)
    const variables: Record<string, unknown> = { userId, count: 40, includePromotedContent: true, withVoice: true }
    if (cursor) variables.cursor = cursor
    const data = await graphqlGet<any>(qid, op, variables, csrf, 3, { withArticlePlainText: false })
    return parseUserTimeline(data)
  }
  try {
    return await run(false)
  } catch (e: any) {
    const msg = String(e?.message || '')
    if (/HTTP 40[0-9]/.test(msg)) return await run(true)
    throw e
  }
}
