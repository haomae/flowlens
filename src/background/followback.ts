// 自动回关蓝V（后台引擎）
// 定时（chrome.alarms 每分钟唤醒一次，内部按 intervalMin 控制真实频率）检测粉丝列表中
// 「已认证蓝V 且我尚未关注」的人，按上限与间隔自动回关；429 自动停止。
// 全流程逐步写日志：接口状态码、每页数量、字段样例、汇总、每次回关结果、错误体，便于直接看日志定位。

import {
  getFollowBackSettings, saveFollowBackSettings, appendFollowBackLog, FollowBackLogLevel,
} from '../shared/followback'
import { scanBlueFollowers, followUser } from '../shared/xapi'
import { appendAudit, getAutoRunSettings, getAutoState, inQuietRange } from '../shared/automation'
import { getAccountData } from '../shared/account'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let running = false
// 串行化日志写入，避免并发读改写把彼此覆盖
let logChain: Promise<void> = Promise.resolve()
const pushLog = (text: string, level: FollowBackLogLevel = 'info') => {
  logChain = logChain.then(() => appendFollowBackLog(level, text)).catch(() => {})
}

const COOLDOWN_MS = 30 * 60_000

// 进入 429 冷却：暂停 30 分钟后自动恢复
async function enterCooldown(reason: string, extra?: Partial<import('../shared/followback').FollowBackSettings>): Promise<void> {
  const until = Date.now() + COOLDOWN_MS
  const hhmmss = new Date(until).toLocaleTimeString('zh-CN', { hour12: false })
  pushLog(`${reason}：进入 30 分钟冷却，将于 ${hhmmss} 自动恢复检测`, 'error')
  await logChain
  await saveFollowBackSettings({ cooldownUntil: until, lastError: reason, lastRunAt: Date.now(), ...extra })
}

export async function followBackTick(force = false): Promise<void> {
  if (running) return
  running = true
  try {
    const s = await getFollowBackSettings()
    if (!s.enabled && !force) return
    // 静默时段：自动回关也一起休息（手动触发不受限制）
    if (!force) {
      // 一键暂停 = 全局总开关：暂停期间不自动回关
      const st = await getAutoState().catch(() => null)
      if (st?.paused) return
      const run = await getAutoRunSettings().catch(() => null)
      if (run && inQuietRange(new Date(), run.quietStart, run.quietEnd)) return
    }
    // 429 冷却期内不检测（冷却结束自动恢复）
    if (s.cooldownUntil && Date.now() < s.cooldownUntil) return
    // 未到检测间隔则跳过（手动触发忽略间隔）；留 3 秒容差，保证 1 分钟节拍能稳定触发
    if (!force && Date.now() - (s.lastCheckAt || 0) < Math.max(1, s.intervalMin) * 60_000 - 3_000) return

    // 先标记检测时间，避免并发/异常时重复触发
    await saveFollowBackSettings({ lastCheckAt: Date.now(), lastError: undefined })
    pushLog(`开始检测（间隔 ${s.intervalMin} 分钟，每次最多 ${s.maxPerRun} 位，回关间隔 ${s.minWaitSec}s）`)

    let res: Awaited<ReturnType<typeof scanBlueFollowers>>
    try {
      const acct = await getAccountData()
      res = await scanBlueFollowers({
        maxPages: 6,
        onProgress: () => {},
        log: (t, l) => pushLog(t, l || 'info'),
        handle: acct.handle,
      })
    } catch (e: any) {
      const msg = e?.message || '检测失败，请确认已登录 x.com'
      if (/429/.test(msg)) { await enterCooldown('触发 X 限流（429）'); return }
      pushLog(msg, 'error')
      await logChain
      await saveFollowBackSettings({ lastError: msg, lastRunAt: Date.now() })
      return
    }

    if (!res.users.length) {
      if (res.stopped && /429/.test(res.stopped)) {
        await enterCooldown('触发 X 限流（429）', { lastFound: 0, lastFollowed: 0, lastTargets: [] })
        return
      }
      if (res.stopped) {
        pushLog(`检测未完成：${res.stopped}`, 'error')
        await logChain
        await saveFollowBackSettings({ lastRunAt: Date.now(), lastFound: 0, lastFollowed: 0, lastTargets: [], lastError: res.stopped })
      } else {
        pushLog('蓝V 粉丝均已回关，暂无新增')
        await logChain
        await saveFollowBackSettings({ lastRunAt: Date.now(), lastFound: 0, lastFollowed: 0, lastTargets: [], lastError: undefined })
      }
      return
    }

    const targets = res.users.slice(0, Math.max(1, s.maxPerRun))
    pushLog(`待回关蓝V ${res.users.length} 位，本轮最多回关 ${targets.length} 位`)
    // 待回关名单落本地，控制台 / 悬浮窗点击可查看
    await saveFollowBackSettings({
      lastFound: res.users.length,
      lastTargets: res.users.slice(0, 200).map((u) => ({
        id: u.id, screenName: u.screenName, name: u.name || '', followers: u.followers || 0,
      })),
    })

    let done = 0
    let err: string | undefined
    let cooling = false
    for (const u of targets) {
      pushLog(`尝试回关 @${u.screenName}（${u.followers.toLocaleString()} 粉丝）`)
      try {
        await followUser(u.id)
        done += 1
        pushLog(`✓ 回关成功 @${u.screenName}`, 'success')
        await appendAudit('auto-follow', `自动回关蓝V @${u.screenName}（${u.followers.toLocaleString()} 粉丝）`)
      } catch (e: any) {
        if (e?.message === '429_RATE_LIMIT' || /429/.test(String(e?.message || ''))) {
          cooling = true
          err = '回关时触发 X 限流（429）'
          break
        }
        err = `回关 @${u.screenName} 失败：${e?.message || ''}`
        pushLog(err, 'error')
        break
      }
      await sleep(Math.max(1, s.minWaitSec) * 1000 + Math.random() * 600)
    }

    const followedTotal = (s.followedTotal || 0) + done
    if (cooling) {
      await enterCooldown(err || '触发 X 限流（429）', { lastFound: res.users.length, lastFollowed: done, followedTotal })
      return
    }
    if (res.stopped && !err) {
      if (/429/.test(res.stopped)) {
        await enterCooldown('触发 X 限流（429）', { lastFound: res.users.length, lastFollowed: done, followedTotal })
        return
      }
      err = res.stopped
      pushLog(res.stopped, 'error')
    }

    pushLog(`本轮完成：成功 ${done} 位${err ? `，中止原因：${err}` : ''}`, err ? 'error' : 'success')
    await logChain
    await saveFollowBackSettings({
      lastRunAt: Date.now(),
      lastFound: res.users.length,
      lastFollowed: done,
      followedTotal,
      lastError: err,
    })
  } catch (e: any) {
    const msg = e?.message || '检测失败，请确认已登录 x.com'
    if (/429/.test(msg)) { await enterCooldown('触发 X 限流（429）').catch(() => {}); return }
    pushLog(msg, 'error')
    await logChain.catch(() => {})
    await saveFollowBackSettings({ lastError: msg }).catch(() => {})
  } finally {
    running = false
  }
}

export function setupFollowBack(): void {
  // 每分钟唤醒一次（后台休眠也会被 alarm 唤醒）；真实扫描频率由 intervalMin 控制。
  // 注意：只在不存在时创建。Service Worker 会被事件频繁唤醒并重新执行本文件，
  // 每次 create 都会把已有 alarm 替换掉、重置倒计时，高频唤醒时 alarm 永远等不到触发。
  chrome.alarms.get('followBackTick').then((existing) => {
    if (!existing) chrome.alarms.create('followBackTick', { periodInMinutes: 1 })
  }).catch(() => {})
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === 'followBackTick') followBackTick().catch(() => {})
  })
  // 侧边栏开启开关 / 手动触发时立即跑一次；看门狗（自动兜底）不带 manual，仍需遵守静默/间隔
  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg?.type !== 'FOLLOWBACK_RUN_NOW') return
    followBackTick(msg.manual === true)
      .then(() => sendResponse({ ok: true }))
      .catch((e: any) => sendResponse({ ok: false, error: e?.message || '检测失败' }))
    return true
  })
  followBackTick().catch(() => {})
}
