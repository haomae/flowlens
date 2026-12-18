// 账号直连采集编排（全局复用）
// 学自 UnfollowX：用 cookies(ct0/twid) + Bearer 直连 X GraphQL，一次性拉取本人资料与本人推文，
// 不打开页面、不滚动、不依赖内容脚本；结果写入本地账号数据舱。所有页面都可调用。

import type { AccountData } from './account'
import {
  getAccountData, saveAccountData, ingestTweets, ingestProfiles,
  recordFollowerSnapshot, promoteSelfTweets,
} from './account'
import { getCsrfToken, getCurrentUserId, fetchOwnProfileDirect, fetchUserTimelinePage, scanFollowing } from './xapi'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface DirectCollectOptions {
  /** 每个时间线最多翻多少页（每页约 40 条） */
  maxPages?: number
  /** 是否同时拉取完整关注列表（互关分析），默认关闭以免自动采集过重 */
  withRelations?: boolean
  onProgress?: (message: string, pct?: number) => void
}

export interface DirectCollectResult {
  tweets: number
  profile: boolean
  handle: string
  relations?: number
  stopped?: string
}

export async function collectAccountDirect(opts: DirectCollectOptions = {}): Promise<DirectCollectResult> {
  const onProgress = opts.onProgress || (() => {})
  const maxPages = Math.max(1, Math.min(opts.maxPages ?? 3, 40))

  const csrf = await getCsrfToken()
  if (!csrf) throw new Error('未登录 x.com（缺少 ct0），请先在浏览器登录 X')
  const userId = await getCurrentUserId()

  const data: AccountData = await getAccountData()

  // 1) 本人资料
  onProgress('获取账号资料…', 5)
  let profileOk = false
  try {
    const me = await fetchOwnProfileDirect(data.handle)
    if (me?.screenName) {
      ingestProfiles(data, [me])
      profileOk = true
    }
  } catch { /* 资料失败不阻断推文采集 */ }
  if (data.handle) promoteSelfTweets(data)

  // 2) 本人推文（UserTweets + UserTweetsAndReplies），含浏览量
  const ops: Array<'UserTweets' | 'UserTweetsAndReplies'> = ['UserTweets', 'UserTweetsAndReplies']
  const cursors: Record<string, string> = { UserTweets: '', UserTweetsAndReplies: '' }
  let total = 0
  let stopped: string | undefined

  for (let page = 0; page < maxPages; page++) {
    let progressed = false
    for (const op of ops) {
      if (page > 0 && !cursors[op]) continue
      try {
        const res = await fetchUserTimelinePage(op, userId, csrf, cursors[op])
        if (res.tweets.length) {
          ingestTweets(data, res.tweets)
          total += res.tweets.length
        }
        cursors[op] = res.nextCursor
        progressed = true
        const label = op === 'UserTweets' ? '推文' : '推文+回复'
        onProgress(`${label} 第 ${page + 1} 页 · 累计 ${total} 条`, 10 + Math.round(((page + 1) / maxPages) * 60))
      } catch (e: any) {
        const msg = String(e?.message || '')
        if (msg.includes('429')) { stopped = '触发 X 限流（429），已停止'; break }
        // 单个时间线失败不阻断另一个
        if (op === 'UserTweets' && !stopped) stopped = msg
      }
      await sleep(400 + Math.random() * 300)
    }
    if (stopped?.includes('429')) break
    if (!progressed) break
    if (!cursors.UserTweets && !cursors.UserTweetsAndReplies) break
  }

  // 3) 完整关注列表（用于互关 / 未回关分析）
  let relationsCount = 0
  if (opts.withRelations && !stopped?.includes('429')) {
    onProgress('拉取完整关注列表…', 72)
    try {
      const res = await scanFollowing({
        maxPages: 40,
        onProgress: (n) => onProgress(`关注列表已扫描 ${n} 位…`, 72 + Math.min(20, Math.round(n / 100))),
      })
      const users = res.users
      const mutual = users.filter((u) => u.followedBy).length
      data.relations = {
        at: Date.now(),
        followingCount: users.length,
        mutualCount: mutual,
        nonFollowBackCount: users.length - mutual,
        following: users.map((u) => ({
          id: u.id,
          screenName: u.screenName,
          name: u.name,
          followers: u.followers,
          followedBy: u.followedBy,
          verified: u.verified,
          avatar: u.avatar,
        })),
      }
      relationsCount = users.length
      if (res.stopped) stopped = stopped || res.stopped
    } catch (e: any) {
      stopped = stopped || (e?.message || '关注列表采集失败')
    }
  }

  recordFollowerSnapshot(data)
  data.updatedAt = Date.now()
  await saveAccountData(data)

  onProgress(`采集完成：${total} 条推文${relationsCount ? `，${relationsCount} 位关注` : ''}${profileOk ? '，资料已更新' : ''}`, 100)
  return { tweets: total, profile: profileOk, handle: data.handle, relations: relationsCount, stopped }
}
