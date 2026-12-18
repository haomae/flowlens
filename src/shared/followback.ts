// 自动回关蓝V（实时检测）——共享配置
// 后台定时检测粉丝里「已认证蓝V 且我尚未关注」的人并自动回关；设置、状态与运行日志存本地。

export const FOLLOWBACK_KEY = 'followBackBlue'

export type FollowBackLogLevel = 'info' | 'success' | 'error'

export interface FollowBackLogEntry {
  at: number
  level: FollowBackLogLevel
  text: string
}

export interface FollowBackTarget {
  id: string
  screenName: string
  name: string
  followers: number
}

export interface FollowBackSettings {
  enabled: boolean
  /** 检测间隔（分钟） */
  intervalMin: number
  /** 每次最多回关人数 */
  maxPerRun: number
  /** 每次回关之间的最小间隔（秒） */
  minWaitSec: number
  lastCheckAt: number
  lastRunAt: number
  /** 上次检测到的待回关蓝V数量 */
  lastFound: number
  /** 上次检测到的待回关蓝V名单（用于控制台 / 悬浮窗点击查看） */
  lastTargets: FollowBackTarget[]
  /** 上次实际回关数量 */
  lastFollowed: number
  /** 累计回关数量 */
  followedTotal: number
  lastError?: string
  /** 触发 429 后的冷却截止时间（毫秒时间戳），期间不检测 */
  cooldownUntil: number
  /** 最近运行日志（成功 / 失败 / 信息），新在前 */
  log: FollowBackLogEntry[]
}

export const DEFAULT_FOLLOWBACK: FollowBackSettings = {
  enabled: false,
  intervalMin: 1,
  maxPerRun: 20,
  minWaitSec: 5,
  lastCheckAt: 0,
  lastRunAt: 0,
  lastFound: 0,
  lastTargets: [],
  lastFollowed: 0,
  followedTotal: 0,
  cooldownUntil: 0,
  log: [],
}

export const FOLLOWBACK_LOG_LIMIT = 200

export async function getFollowBackSettings(): Promise<FollowBackSettings> {
  const r = await chrome.storage.local.get(FOLLOWBACK_KEY)
  const raw = r?.[FOLLOWBACK_KEY] || {}
  const num = (v: unknown, d: number) => (Number(v) > 0 ? Number(v) : d)
  const log: FollowBackLogEntry[] = Array.isArray(raw.log)
    ? raw.log.filter((x: any) => x && typeof x.text === 'string').map((x: any) => ({
        at: Number(x.at) || 0,
        level: (x.level === 'success' || x.level === 'error') ? x.level : 'info',
        text: String(x.text),
      }))
    : []
  return {
    enabled: !!raw.enabled,
    // 迁移：旧版本默认过大，用户要求「实时」，>=10 一律降到 1 分钟
    intervalMin: Number(raw.intervalMin) >= 10 ? 1 : num(raw.intervalMin, DEFAULT_FOLLOWBACK.intervalMin),
    maxPerRun: num(raw.maxPerRun, DEFAULT_FOLLOWBACK.maxPerRun),
    minWaitSec: num(raw.minWaitSec, DEFAULT_FOLLOWBACK.minWaitSec),
    lastCheckAt: Number(raw.lastCheckAt) || 0,
    lastRunAt: Number(raw.lastRunAt) || 0,
    lastFound: Number(raw.lastFound) || 0,
    lastTargets: Array.isArray(raw.lastTargets)
      ? raw.lastTargets
          .filter((u: any) => u && u.id && u.screenName)
          .map((u: any) => ({
            id: String(u.id), screenName: String(u.screenName),
            name: String(u.name || ''), followers: Number(u.followers) || 0,
          }))
          .slice(0, 200)
      : [],
    lastFollowed: Number(raw.lastFollowed) || 0,
    followedTotal: Number(raw.followedTotal) || 0,
    lastError: raw.lastError || undefined,
    cooldownUntil: Number(raw.cooldownUntil) || 0,
    log,
  }
}

export async function saveFollowBackSettings(patch: Partial<FollowBackSettings>): Promise<FollowBackSettings> {
  const cur = await getFollowBackSettings()
  const next: FollowBackSettings = { ...cur, ...patch }
  await chrome.storage.local.set({ [FOLLOWBACK_KEY]: next })
  return next
}

/** 追加一条运行日志（新在前，最多 FOLLOWBACK_LOG_LIMIT 条） */
export async function appendFollowBackLog(level: FollowBackLogLevel, text: string): Promise<void> {
  const cur = await getFollowBackSettings()
  const log = [{ at: Date.now(), level, text }, ...cur.log].slice(0, FOLLOWBACK_LOG_LIMIT)
  await saveFollowBackSettings({ log })
}
