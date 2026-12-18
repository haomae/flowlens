// 关注关系（互关 / 单向 / 被取关）——共享类型与本地存储
// 数据来源：直连 GraphQL 扫描「我的关注列表」，用 followed_by 判断对方是否回关；
// 与上一次扫描的互关名单做差集，得出「被取关」记录。全部只存本地，不上传。

export const RELATIONS_KEY = 'relationsStats'
export const RELATIONS_UI_KEY = 'relationsPanelUi'
const UNFOLLOWED_LIMIT = 200
const HISTORY_LIMIT = 30

export interface RelationsStats {
  at: number
  /** 我关注的总人数（以账号资料为准） */
  following: number
  /** 我的粉丝总数 */
  followers: number
  /** 本次实际扫描到的关注列表人数（< following 说明没扫全） */
  scanned: number
  /** 互关人数 */
  mutual: number
  /** 我关注了但对方没回关 */
  oneWay: number
  /** 本次扫描互关变化（相对上次，正数新增互关） */
  mutualDelta: number
}

export interface UnfollowedUser {
  id: string
  screenName: string
  name: string
  at: number
}

export interface RelationUserBrief {
  id: string
  screenName: string
  name: string
  followers: number
  verified: boolean
}

export interface RelationsState {
  stats: RelationsStats | null
  /** 互关趋势（新在前，最多 30 次） */
  history: { at: number; mutual: number; oneWay: number }[]
  /** 被取关记录（新在前） */
  unfollowed: UnfollowedUser[]
  /** 单向关注（我关注了、对方没回关）的明细，按粉丝数排序 */
  oneWayUsers: RelationUserBrief[]
  /** 上一次扫描到的互关名单，用于算差集 */
  mutualIds: string[]
  scanning: boolean
  /** 本次扫描开始时间，用于识别卡死的扫描（例如后台被回收） */
  scanStartedAt: number
  /** 已扫描人数，供悬浮窗显示进度 */
  scanProgress: number
  lastScanAt: number
  /** 最近一次检测到关注关系变化的时间 */
  lastChangeAt: number
  /** 自动扫描间隔（分钟）；实时监控本身跟随「自动化总开关 / 一键暂停」 */
  intervalMin: number
  error?: string
}

export const DEFAULT_RELATIONS: RelationsState = {
  stats: null,
  history: [],
  unfollowed: [],
  oneWayUsers: [],
  mutualIds: [],
  scanning: false,
  scanStartedAt: 0,
  scanProgress: 0,
  lastScanAt: 0,
  lastChangeAt: 0,
  intervalMin: 10,
}

/** 扫描卡死判定：超过 90 秒仍未结束就视为无效状态（正常全量扫描约 10~20 秒） */
export const SCAN_STALE_MS = 90_000

export async function getRelationsState(): Promise<RelationsState> {
  const r = await chrome.storage.local.get(RELATIONS_KEY)
  const raw = r?.[RELATIONS_KEY] || {}
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
  return {
    stats: raw.stats || null,
    history: arr<{ at: number; mutual: number; oneWay: number }>(raw.history).slice(0, HISTORY_LIMIT),
    unfollowed: arr<UnfollowedUser>(raw.unfollowed)
      .filter((u) => u && u.screenName)
      .slice(0, UNFOLLOWED_LIMIT),
    oneWayUsers: arr<RelationUserBrief>(raw.oneWayUsers)
      .filter((u) => u && u.screenName)
      .slice(0, 300),
    mutualIds: arr<string>(raw.mutualIds).map(String),
    scanning: !!raw.scanning,
    scanStartedAt: Number(raw.scanStartedAt) || 0,
    scanProgress: Number(raw.scanProgress) || 0,
    lastScanAt: Number(raw.lastScanAt) || 0,
    lastChangeAt: Number(raw.lastChangeAt) || 0,
    intervalMin: Math.max(1, Number(raw.intervalMin) || DEFAULT_RELATIONS.intervalMin),
    error: raw.error || undefined,
  }
}

export async function saveRelationsState(patch: Partial<RelationsState>): Promise<RelationsState> {
  const cur = await getRelationsState()
  const next: RelationsState = { ...cur, ...patch }
  await chrome.storage.local.set({ [RELATIONS_KEY]: next })
  return next
}

/** 扫描结果合并：算互关 / 单向 / 被取关，并写入趋势 */
export async function applyRelationsScan(input: {
  users: { id: string; screenName: string; name: string; followedBy: boolean; followers?: number; verified?: boolean }[]
  following: number
  followers: number
  scanned: number
}): Promise<RelationsState> {
  const cur = await getRelationsState()
  const now = Date.now()
  const mutualUsers = input.users.filter((u) => u.followedBy)
  const mutualIds = mutualUsers.map((u) => u.id)
  const mutualSet = new Set(mutualIds)

  // 被取关：上次互关、这次不再是互关
  const added: UnfollowedUser[] = cur.mutualIds
    .filter((id) => !mutualSet.has(id) && !cur.unfollowed.some((u) => u.id === id))
    .map((id) => {
      const u = input.users.find((x) => x.id === id)
      return { id, screenName: u?.screenName || '', name: u?.name || '', at: now }
    })
    .filter((u) => u.screenName)
  // 重新互关的用户从「被取关」列表移除（说明回来了）
  const unfollowed = [...added, ...cur.unfollowed]
    .filter((u) => !mutualSet.has(u.id))
    .slice(0, UNFOLLOWED_LIMIT)

  const mutual = mutualUsers.length
  const oneWayUsers: RelationUserBrief[] = input.users
    .filter((u) => !u.followedBy)
    .map((u) => ({
      id: u.id, screenName: u.screenName, name: u.name,
      followers: u.followers || 0, verified: !!u.verified,
    }))
    .sort((a, b) => b.followers - a.followers)
    .slice(0, 300)
  const stats: RelationsStats = {
    at: now,
    following: input.following || input.users.length,
    followers: input.followers || cur.stats?.followers || 0,
    scanned: input.scanned,
    mutual,
    oneWay: input.users.length - mutual,
    mutualDelta: cur.stats ? mutual - cur.stats.mutual : 0,
  }
  const history = [{ at: now, mutual, oneWay: stats.oneWay }, ...cur.history].slice(0, HISTORY_LIMIT)
  // 互关 / 单向数量变了就记一次变化时间，供 UI 提示「刚刚有变化」
  const changed = !!cur.stats && (cur.stats.mutual !== mutual || cur.stats.oneWay !== stats.oneWay)

  return saveRelationsState({
    stats,
    history,
    unfollowed,
    oneWayUsers,
    mutualIds,
    scanning: false,
    scanStartedAt: 0,
    scanProgress: input.scanned,
    lastScanAt: now,
    lastChangeAt: changed ? now : cur.lastChangeAt,
    error: undefined,
  })
}
