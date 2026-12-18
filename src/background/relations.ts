// 关注关系后台扫描：直连 GraphQL 拉取「我的关注列表」，统计互关 / 单向 / 被取关。
// 人数以实时账号资料（UserByScreenName）为准，关注列表尽量扫全，避免只扫前几页导致互关数偏低。
// 并发保护：同一时间只跑一个扫描；卡死超过 3 分钟的状态会被自动复位，避免一直显示「扫描中」。

import { scanFollowing, fetchOwnProfileDirect, fetchProfileCountsViaHtml, fetchProfileV11, fetchProfileCountsRelay, countFollowersExact } from '../shared/xapi'
import { getAccountData, saveAccountData } from '../shared/account'
import {
  applyRelationsScan, saveRelationsState, getRelationsState, SCAN_STALE_MS,
} from '../shared/relations'
import { getAutoState, getAutoRunSettings, inQuietRange } from '../shared/automation'

let task: Promise<void> | null = null

export function scanRelations(force = false): Promise<void> {
  if (task) return task
  task = run(force).finally(() => { task = null })
  return task
}

async function run(force: boolean): Promise<void> {
  try {
    const cur = await getRelationsState()
    // 卡死的旧扫描状态（后台被回收等）直接作废
    const stuck = cur.scanning && (!cur.scanStartedAt || Date.now() - cur.scanStartedAt > SCAN_STALE_MS)
    if (stuck) await saveRelationsState({ scanning: false, error: undefined })
    // 已有扫描在跑（且未超时）就不重复发起
    if (cur.scanning && !stuck) return
    // 10 分钟内扫描过且非强制，直接复用结果（避免频繁请求触发 429）
    if (!force && cur.lastScanAt && Date.now() - cur.lastScanAt < 10 * 60_000) return

    await saveRelationsState({
      scanning: true, scanStartedAt: Date.now(), scanProgress: 0, error: undefined,
    })

    const acct = await getAccountData().catch(() => null)

    // count=50/页，40 页 ≈ 2000 人，足够覆盖绝大多数账号的完整关注列表
    let lastSave = 0
    const res = await scanFollowing({
      maxPages: 40,
      onProgress: (n) => {
        // 进度节流写存储，悬浮窗可实时看到「已扫描 N 人」
        if (n - lastSave < 25) return
        lastSave = n
        saveRelationsState({ scanProgress: n }).catch(() => {})
      },
    })
    if (!res.users.length) {
      throw new Error(res.stopped || '未获取到关注列表，请确认已登录 x.com')
    }

    // 本人 handle：账号数据舱 > 扫描响应里识别到的本人
    const handle = acct?.handle || res.selfScreenName || ''
    // 新版 Relay 接口（唯一权威）：relationship_counts.followers / following
    const relay = await fetchProfileCountsRelay(handle).catch(() => null)
    const v11 = relay ? null : await fetchProfileV11(handle).catch(() => null)
    const profile = relay ? null : await fetchOwnProfileDirect(handle).catch(() => null)
    const html = (relay || v11) ? null : await fetchProfileCountsViaHtml(handle).catch(() => null)

    const following = relay?.following || v11?.following || html?.following || profile?.following || res.friendsCount || res.users.length
    // 粉丝数：Relay 权威值 > 直接数粉丝列表 > 其他兜底
    let followers = relay?.followers || 0
    if (!followers) {
      try { followers = await countFollowersExact() } catch { /* 继续兜底 */ }
    }
    if (!followers) followers = v11?.followers || html?.followers || res.selfFollowers || profile?.followers || acct?.profile?.followers || 0

    // 顺带把实时人数写回账号数据舱，保证选项页顶部「粉丝/关注」与悬浮窗一致
    if (acct && (following || followers)) {
      const prev = acct.profile
      await saveAccountData({
        ...acct,
        profile: {
          screenName: relay?.screenName || v11?.screenName || profile?.screenName || prev?.screenName || acct.handle,
          name: relay?.name || v11?.name || profile?.name || prev?.name || '',
          followers: followers || prev?.followers || 0,
          following: following || prev?.following || 0,
          tweets: relay?.tweets ?? v11?.tweets ?? profile?.tweets ?? prev?.tweets ?? 0,
          likes: v11?.likes ?? profile?.likes ?? prev?.likes ?? 0,
          createdAt: relay?.createdAt || v11?.createdAt || profile?.createdAt || prev?.createdAt || '',
          avatar: relay?.avatar || v11?.avatar || profile?.avatar || prev?.avatar || '',
          premium: !!(relay?.premium ?? v11?.premium ?? profile?.premium),
          updatedAt: Date.now(),
        },
        updatedAt: Date.now(),
      }).catch(() => {})
    }

    await applyRelationsScan({
      users: res.users.map((u) => ({
        id: u.id, screenName: u.screenName, name: u.name,
        followedBy: u.followedBy, followers: u.followers, verified: u.verified,
      })),
      following,
      followers,
      scanned: res.users.length,
    })
  } catch (e: any) {
    await saveRelationsState({
      scanning: false, scanStartedAt: 0, error: e?.message || '扫描失败，请确认已登录 x.com',
    })
  }
}

// Service Worker 启动时清理上一次被中断的扫描状态（否则 UI 会一直停在「扫描中」）
getRelationsState()
  .then((s) => {
    if (s.scanning && (!s.scanStartedAt || Date.now() - s.scanStartedAt > SCAN_STALE_MS)) {
      return saveRelationsState({ scanning: false, scanStartedAt: 0 })
    }
  })
  .catch(() => {})

// ---------- 实时监控 ----------
// 1) 每分钟唤醒一次，到达 intervalMin 就自动扫描对比，所有变化写本地；
// 2) 页面监测到自己的关注/取关操作时（RELATIONS_TOUCH），30 秒后补一次扫描，保证「实时」。
const TICK_ALARM = 'relationsTick'
const TOUCH_ALARM = 'relationsTouchOnce'

async function relationsTick(): Promise<void> {
  const s = await getRelationsState()
  // 与自动化统一：一键暂停时完全停止；静默时段内不自动扫描
  const st = await getAutoState().catch(() => null)
  if (st?.paused) return
  const run = await getAutoRunSettings().catch(() => null)
  if (run && inQuietRange(new Date(), run.quietStart, run.quietEnd)) return
  if (s.scanning) return
  if (Date.now() - s.lastScanAt < Math.max(1, s.intervalMin) * 60_000) return
  await scanRelations(true)
}

export function setupRelationsMonitor(): void {
  chrome.alarms.get(TICK_ALARM).then((existing) => {
    if (!existing) chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 })
  }).catch(() => {})
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === TICK_ALARM) relationsTick().catch(() => {})
    if (a.name === TOUCH_ALARM) relationsTouchScan().catch(() => {})
  })
  // 关注 / 取关事件：合并 30 秒内的多次操作，只补扫一次
  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg?.type !== 'RELATIONS_TOUCH') return
    chrome.alarms.create(TOUCH_ALARM, { delayInMinutes: 0.5 })
    sendResponse({ ok: true })
    return true
  })
}

// 关注/取关后的补扫：同样受「一键暂停」控制（手动扫描不受限制）
async function relationsTouchScan(): Promise<void> {
  const st = await getAutoState().catch(() => null)
  if (st?.paused) return
  const run = await getAutoRunSettings().catch(() => null)
  if (run && inQuietRange(new Date(), run.quietStart, run.quietEnd)) return
  await scanRelations(true)
}
