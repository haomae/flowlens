// 自动化模块（后台）：规则匹配 → 自动入队（半自动，需人工逐条确认）。
// 另含可选的「自动执行」引擎（autoRun，默认关闭），可按子开关自动生成/填入/发送。
import {
  AutoState, DEFAULT_AUTO_STATE, QueueItem, ReplyRule,
  AUTO_STATE_KEY, QUEUE_KEY, QUEUE_LIMIT, AUTO_RUN_KEY,
  getAutoState, saveAutoState, resetDaily,
  todayCount, dailyCap, lastConfirm, renderTemplate, matchRule,
  getReplyRules, getQueue, appendAudit, addAlert, getPublishRules,
  AutoRunRuntime,
  getAutoRunSettings, getAutoRunRuntime, saveAutoRunRuntime,
  autoActionWaitMs, recordAutoAction, inQuietRange,
  AUTO_STATUS_KEY, AutoStatusDetail,
  REPLY_SCAN_GAP, PROACTIVE_GAP, AUTO_CADENCE_KEY, AutoCadence, DEFAULT_CADENCE,
} from '../shared/automation'
import { DETECTED_KEY, DetectedPost, getDetected, updateDetected, getRepliedIds, getIgnoredIds, postKey, markReplied } from '../shared/monitor'
import { detectLang, getReplyLangPrefs, isLangAllowed, langQuotaReached, getTodayLangCounts, canReplyToLang, LANG_LABEL, ReplyLang } from '../shared/lang'
import { addReplyLog, getReplyLog } from '../shared/replylog'
import { isSensitive, matchContentFilter } from '../shared/moderation'
import { addViolationLog } from '../shared/violationlog'
import { generateReplies, generateCommentReply, describeTweetImages } from '../shared/ai'
import { getSettings } from '../shared/storage'
import { truncateXText } from '../shared/types'
import { getAccountRules, matchAccountRule, normalizeHandle, blockHandle } from '../shared/accountRules'
import { ACCOUNT_KEY } from '../shared/account'
import { getCommentReplySettings } from '../shared/publish'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)

async function pushQueue(item: QueueItem): Promise<void> {
  const queue = await getQueue()
  await chrome.storage.local.set({ [QUEUE_KEY]: [item, ...queue].slice(0, QUEUE_LIMIT) })
}

// pending 数按额度占用，防止一次规则命中把当日额度全部入队
function pendingCount(queue: QueueItem[], action: QueueItem['action']): number {
  return queue.filter((q) => q.action === action && q.status === 'pending').length
}

// ---------- 回复规则触发：检测到新推文时 ----------
async function handleDetectedChange(newValue: unknown): Promise<void> {
  const posts = (Array.isArray(newValue) ? newValue : []) as { id: string; url: string; author: string; text: string; time: number; status?: string; lang?: string; views?: number; source?: string; authorVerified?: boolean; spamFlag?: boolean; accountLabel?: string }[]
  if (!posts.length) return
  const state = resetDaily(await getAutoState())
  if (!state.enabled || state.paused) return
  // 总开关关闭：不再触发任何自动动作
  const autoRun = await getAutoRunSettings().catch(() => null)
  if (!autoRun?.enabled) return
  // 静默时段：使用用户配置的时间段（不再固定 2-6 点）
  if (inQuietRange(new Date(), autoRun.quietStart, autoRun.quietEnd)) return

  // 只处理最近 5 分钟内检测到、且仍处于 pending 的推文，避免重装/清空后重复触发，
  // 也避免把已生成草稿 / 已忽略 / 已发送的推文再次入队。
  const ignored = new Set(await getIgnoredIds())
  const langPrefs = await getReplyLangPrefs()
  const accountRules = await getAccountRules()
  // 互关作者集合：我关注且对方也回关
  const acctRaw = (await chrome.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY]
  const mutualSet = new Set<string>(
    (Array.isArray(acctRaw?.relations?.following) ? acctRaw.relations.following : [])
      .filter((e: any) => e?.followedBy)
      .map((e: any) => normalizeHandle(String(e?.screenName || '')))
      .filter(Boolean),
  )
  const gateOk = (p: any) => p.source === 'comment'
    || (mutualSet.has(normalizeHandle(String(p.author || ''))) ? (p.views ?? 0) > 0 : (p.views ?? 0) > 150)
  const fresh = posts.filter((p) => p.status === 'pending' && !ignored.has(postKey(String(p.id)))
    && !matchAccountRule(p, accountRules)
    && gateOk(p)
    && isLangAllowed((p.lang as any) || detectLang(String(p.text || '')), langPrefs)
    && Date.now() - p.time < 5 * 60_000)
  if (!fresh.length) return

  const rules = (await getReplyRules()).filter((r) => r.enabled && (r.channel ?? 'post') === 'post')
  if (!rules.length) return
  const queue = await getQueue()
  // 已入过队的推文不再触发
  const queuedPostIds = new Set(queue.map((q) => q.postId))

  const next: AutoState = { ...state }
  for (const post of fresh) {
    if (!post.text) continue
    const hit = matchContentFilter(post.text) || (isSensitive(post.text) ? { id: 'base', label: '违规内容' } : null)
    if (hit) {
      // 命中违规 → 留底 + 拉黑作者 + 标记 ignored，不再进入待处理池
      await addViolationLog({
        postId: String(post.id), url: post.url, author: post.author, text: post.text,
        label: hit.label, ruleId: hit.id, src: 'enqueue',
      }).catch(() => {})
      if (post.author) await blockHandle(post.author).catch(() => {})
      await updateDetected(post.id, {
        status: 'ignored', skipReason: `命中内容过滤：${hit.label}`, lastActionAt: Date.now(),
      }).catch(() => {})
      continue
    }
    if (queuedPostIds.has(post.id)) continue
    for (const rule of rules) {
      const kw = matchRule(rule, post.text)
      if (!kw) continue

      // 规则每日上限（含该规则 pending 占用）
      const ruleQueued = queue.filter((q) => q.ruleId === rule.id && Date.now() - q.time < 24 * 3600_000).length
      if (ruleQueued >= rule.maxPerDay) break

      // 全局额度：已用 + pending 不得超过上限
      if (todayCount(next, 'reply') + pendingCount(queue, 'reply') >= dailyCap(next, 'reply')) {
        await addAlert('回复额度将满，已停止自动入队')
        return
      }
      // 最小间隔：距上次确认不足间隔则跳过本轮
      if (lastConfirm(next, 'reply') && Date.now() - lastConfirm(next, 'reply') < next.minIntervalMin * 60_000) break

      const item: QueueItem = {
        id: uid(),
        action: 'reply',
        text: truncateXText(renderTemplate(rule.template, { author: post.author, keyword: kw })),
        ruleId: rule.id,
        postId: post.id,
        url: post.url,
        keyword: kw,
        time: Date.now(),
        status: 'pending',
      }
      await pushQueue(item)
      queue.unshift(item)
      await appendAudit('enqueue', `规则命中「${kw}」→ 已入队回复草稿（待人工确认）：${item.text.slice(0, 30)}`)
      break // 一条推文只入一条队列
    }
  }
  await saveAutoState(next)
}

// ---------- 发布规则触发：定时从内容池入队 ----------
let publishing = false
async function handlePublishTick(): Promise<void> {
  if (publishing) return
  publishing = true
  try {
    const state = resetDaily(await getAutoState())
    if (!state.enabled || state.paused) return
    // 总开关关闭：不自动入队发布规则
    const autoRun = await getAutoRunSettings().catch(() => null)
    if (!autoRun?.enabled) return
    // 静默时段：使用用户配置的时间段（不再固定 2-6 点）
    if (inQuietRange(new Date(), autoRun.quietStart, autoRun.quietEnd)) return
    const rules = (await getPublishRules()).filter((r) => r.enabled)
    if (!rules.length) return
    const queue = await getQueue()
    const next: AutoState = { ...state }

    for (const rule of rules) {
      const unused = rule.contents.filter((c) => !c.used)
      if (!unused.length) continue
      const todayQueued = queue.filter((q) => q.ruleId === rule.id && q.action === 'post' && Date.now() - q.time < 24 * 3600_000 && q.status !== 'dismissed')
      if (todayQueued.length >= rule.maxPerDay) continue
      if (todayCount(next, 'post') + pendingCount(queue, 'post') >= dailyCap(next, 'post')) {
        await addAlert('发布额度将满，已停止自动入队')
        return
      }
      if (lastConfirm(next, 'post') && Date.now() - lastConfirm(next, 'post') < next.minIntervalMin * 60_000) continue

      const content = unused[0]
      const item: QueueItem = {
        id: uid(),
        action: 'post',
        text: truncateXText(content.text),
        ruleId: rule.id,
        time: Date.now(),
        status: 'pending',
      }
      await pushQueue(item)
      queue.unshift(item)
      await appendAudit('enqueue', `发布规则入队原创帖文（待人工确认）：${item.text.slice(0, 30)}`)
    }
    await saveAutoState(next)
  } finally {
    publishing = false
  }
}

// ---------- 私信规则触发：content script 检测到新来信时 ----------
export interface DmDetectedMsg {
  type: 'DM_DETECTED'
  conversationId: string
  author: string
  text: string
}

async function handleDmDetected(msg: DmDetectedMsg): Promise<void> {
  if (!msg.text || isSensitive(msg.text)) return
  const state = resetDaily(await getAutoState())
  if (!state.enabled || state.paused) return
  // 静默时段：使用用户配置的时间段（不再固定 2-6 点）
  const run = await getAutoRunSettings().catch(() => null)
  if (run?.enabled && inQuietRange(new Date(), run.quietStart, run.quietEnd)) return

  const rules = (await getReplyRules()).filter((r) => r.enabled && r.channel === 'dm')
  if (!rules.length) return
  const queue = await getQueue()
  // 同一会话 1 小时内不重复入队，避免刷屏式触发
  const recent = queue.some(
    (q) => q.action === 'dm' && q.postId === msg.conversationId && Date.now() - q.time < 3600_000
  )
  if (recent) return

  for (const rule of rules) {
    const kw = matchRule(rule, msg.text)
    if (!kw) continue
    const ruleQueued = queue.filter((q) => q.ruleId === rule.id && Date.now() - q.time < 24 * 3600_000).length
    if (ruleQueued >= rule.maxPerDay) break
    if (todayCount(state, 'dm') + pendingCount(queue, 'dm') >= dailyCap(state, 'dm')) {
      await addAlert('私信额度将满，已停止自动入队')
      return
    }
    if (lastConfirm(state, 'dm') && Date.now() - lastConfirm(state, 'dm') < state.minIntervalMin * 60_000) break

    const item: QueueItem = {
      id: uid(),
      action: 'dm',
      text: truncateXText(renderTemplate(rule.template, { author: msg.author, keyword: kw })),
      ruleId: rule.id,
      postId: msg.conversationId,
      url: `https://x.com/messages/${msg.conversationId}`,
      author: msg.author,
      keyword: kw,
      time: Date.now(),
      status: 'pending',
    }
    await pushQueue(item)
    queue.unshift(item)
    await appendAudit('enqueue', `私信规则命中「${kw}」→ 已入队回复草稿（待人工确认）：${item.text.slice(0, 30)}`)
    break
  }
}

// ---------- 自动执行引擎 ----------
interface ContentReplyResult {
  ok?: boolean
  error?: string
  code?: string
}

let autoRunning = false
let autoTimer: number | undefined
let autoErrorUntil = 0
let lastAutoErrorMsg = ''
let lastSkipAuditAt = 0
// 已跳转到详情页、等待页面加载完成的帖子，避免心跳重复触发
const navigatingPosts = new Map<string, number>()

function scheduleAutoRun(delay = 800) {
  clearTimeout(autoTimer)
  autoTimer = setTimeout(() => { runAutoRun().catch(() => {}) }, delay)
}

// 实时状态：告诉侧边栏现在在做什么、空闲的原因是什么（去重，避免频繁写库）
let lastStatusSig = ''
export async function setAutoStatus(status: Omit<AutoStatusDetail, 'at'>): Promise<void> {
  const sig = `${status.phase}|${status.reason}|${status.nextAt ?? ''}|${status.postAuthor ?? ''}`
  if (sig === lastStatusSig) return
  lastStatusSig = sig
  await chrome.storage.local.set({ [AUTO_STATUS_KEY]: { ...status, at: Date.now() } }).catch(() => {})
}

// ---------- 评论完后自动刷新实时流 ----------
const AUTO_REFRESH_ALARM = 'autoLiveRefresh'
const AUTO_REFRESH_AT_KEY = 'autoRefreshAt'

let refreshTimer: ReturnType<typeof setTimeout> | undefined

async function refreshListTab(): Promise<void> {
  // 总开关关闭：不触发自动刷新
  const [posts, autoRun] = await Promise.all([
    getDetected().catch(() => [] as DetectedPost[]),
    getAutoRunSettings().catch(() => null),
  ])
  if (!autoRun?.enabled) {
    await chrome.storage.local.remove(AUTO_REFRESH_AT_KEY).catch(() => {})
    return
  }
  // 静默时段内不刷新页面，避免打扰
  if (inQuietRange(new Date(), autoRun.quietStart, autoRun.quietEnd)) {
    await cancelAutoRefresh()
    return
  }
  // 只有「当前开关下真的能推进」的帖子才阻止刷新。
  // 注意不能只看 pending + 流量：被规则跳过的帖子（skipReason 非空）会永远卡住刷新，
  // 导致状态一直停在「将按配置自动刷新」却从不刷新。
  const canSend = !!autoRun?.autoSend
  const hasWork = posts.some((p) => {
    if (p.status !== 'pending' && p.status !== 'drafted') return false
    if (Date.now() - p.time >= 30 * 60_000) return false
    if (p.skipReason) return false
    // 页面加载超时 / 回复框未就绪的冷却帖不算「有活」，否则会一直不刷新页面
    if (/^(PAGE_LOAD_TIMEOUT|REPLY_NOT_READY)/.test(String(p.lastError || ''))
      && Date.now() - Number(p.lastActionAt || 0) < 5 * 60_000) return false
    if (p.status === 'pending' && !autoRun?.autoGenerate) return false
    if (p.status === 'drafted' && !(autoRun?.autoFill || canSend)) return false
    return p.source === 'comment' || (p.views ?? 0) > 150
  })
  if (hasWork) return
  await chrome.storage.local.remove(AUTO_REFRESH_AT_KEY).catch(() => {})
  const tabs = await chrome.tabs.query({
    url: ['https://x.com/*', 'https://twitter.com/*'],
  }).catch(() => [])
  const listTab = tabs.find((t) => t.id != null && !/\/status\/\d+/.test(t.url || '')) ?? tabs.find((t) => t.id != null)
  if (!listTab?.id) {
    // 没有可刷新的 x.com 标签页：明确提示，而不是静默卡住
    await setAutoStatus({ phase: 'idle', reason: '未找到 x.com 标签页，无法自动刷新实时流', nextAt: Date.now() + 30_000 })
    return
  }
  try {
    // 真正刷新页面：内容脚本会先解除 beforeunload 保护，避免弹「重新加载此网站？」
    await sendTabMessage(listTab.id, { type: 'XENV_RELOAD' }, 10_000)
  } catch {
    await chrome.tabs.reload(listTab.id).catch(() => {})
  }
  await setAutoStatus({ phase: 'waiting', reason: '已自动刷新页面，正在重新采集', nextAt: Date.now() + 20_000 })
}

async function cancelAutoRefresh(): Promise<void> {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = undefined }
  await chrome.storage.local.remove(AUTO_REFRESH_AT_KEY).catch(() => {})
  await chrome.alarms.clear(AUTO_REFRESH_ALARM).catch(() => {})
}

// 没有可评论的帖子时，按配置的间隔安排一次页面刷新（已安排则不重置）
async function ensureAutoRefresh(gapSec: number): Promise<number> {
  const gap = Math.max(10, Math.floor(gapSec || 10))
  const st = await chrome.storage.local.get(AUTO_REFRESH_AT_KEY).catch(() => null)
  const at = Number((st as any)?.[AUTO_REFRESH_AT_KEY]) || 0
  if (at > Date.now()) return at
  const next = Date.now() + gap * 1000
  await chrome.storage.local.set({ [AUTO_REFRESH_AT_KEY]: next }).catch(() => {})
  // 10 秒级用 setTimeout 精确定时；同时保留 alarm 兜底（SW 被回收时仍会触发）
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { refreshTimer = undefined; refreshListTab().catch(() => {}) }, gap * 1000)
  chrome.alarms.create(AUTO_REFRESH_ALARM, { delayInMinutes: Math.max(30, gap) / 60 })
  return next
}

async function getDailyUsage(): Promise<number> {
  const { usage } = await chrome.storage.local.get('usage')
  return usage?.date === new Date().toDateString() ? Number(usage.count) || 0 : 0
}

async function bumpDailyUsage(): Promise<void> {
  const today = new Date().toDateString()
  const count = (await getDailyUsage()) + 1
  await chrome.storage.local.set({ usage: { date: today, count } })
}

function sendTabMessage<T>(tabId: number, msg: unknown, timeoutMs = 90_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('页面执行超时，请检查 x.com 是否停留在目标推文页')), timeoutMs)
    chrome.tabs.sendMessage(tabId, msg, (r: T) => {
      clearTimeout(timer)
      const err = chrome.runtime.lastError
      if (err) reject(new Error(err.message || '无法访问页面'))
      else resolve(r)
    })
  })
}

async function findXTab(): Promise<chrome.tabs.Tab | null> {
  const patterns = ['https://x.com/*', 'https://twitter.com/*']
  // 只选普通窗口：静默采集的 popup 窗口也是 x.com，不能被自动执行误用（否则会扰动/关闭采集窗口）
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: 'normal', url: patterns })
  if (active[0]) return active[0]
  const any = await chrome.tabs.query({ windowType: 'normal', url: patterns })
  return any.find((t) => t.active) ?? any[0] ?? null
}

async function waitTabReady(tabId: number, timeoutMs: number): Promise<boolean> {
  if (timeoutMs <= 0) return false
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    // 标签页已被关闭/崩溃：直接结束，避免空等到超时
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) return false
    // Chrome 错误页（断网 / DNS 失败 / 连接被重置）不会注入内容脚本，重试也没用，直接结束等待
    if (String(tab.url || '').startsWith('chrome-error://')) return false
    try {
      // 探活必须短超时：默认 90s 会让单次 ping 挂住整个等待，误报「加载超时」
      const r = await sendTabMessage<{ ok?: boolean }>(tabId, { type: 'XENV_PING' }, 2500)
      if (r?.ok) return true
    } catch { /* 页面加载中会抛错，继续等 */ }
    await sleep(350)
  }
  return false
}

function normalizePermalink(postUrl?: string): string | null {
  if (!postUrl || !/\/status\/\d+/.test(postUrl)) return null
  return postUrl.replace(/^https?:\/\/(?:www\.)?(?:twitter|x)\.com/i, 'https://x.com').split('#')[0]
}

function permalinkOf(postId?: string, postUrl?: string, postAuthor?: string): string | null {  const direct = normalizePermalink(postUrl)
  if (direct) return direct
  const id = String(postId || '').match(/(\d{6,})/)?.[1]
  const author = String(postAuthor || postId || '').match(/^\/?@?([A-Za-z0-9_]+)/)?.[1] ?? ''
  if (id && author) return `https://x.com/${author}/status/${id}`
  return null
}

// 等待页面把动作结果写入 storage（内容脚本 ack 后异步执行，页面跳转/bfcache 也不会丢结果）
async function waitReplyActionResult(postId: string | undefined, timeoutMs: number): Promise<any | null> {
  const want = postKey(String(postId || ''))
  if (!want) return null
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = (await chrome.storage.local.get('replyActionResult').catch(() => ({} as any)))?.replyActionResult
    if (v && postKey(String(v.postId || '')) === want) {
      await chrome.storage.local.remove('replyActionResult').catch(() => {})
      return v
    }
    await sleep(800)
  }
  return null
}

// 每条评论都新开独立标签页：评论完自动关闭，不占用/刷新原列表窗口
async function callContentReply(
  postId: string | undefined,
  text: string,
  autoSend: boolean,
  postUrl?: string,
  postAuthor?: string,
  prepareText?: (tabId: number) => Promise<string>,
  kind?: 'comment',
): Promise<{ ok: boolean; error?: string; code?: string; noTab?: boolean }> {
  const url = permalinkOf(postId, postUrl, postAuthor)
  if (!url) return { ok: false, error: '缺少帖子链接，无法打开详情页' }
  const tab = await chrome.tabs.create({ url, active: true }).catch(() => null)
  if (!tab?.id) return { ok: false, error: '无法打开帖子标签页', noTab: true }
  let tabId = tab.id
  let sentOk = false
  try {
    // 页面就绪探测：偶发加载失败（网络抖动 / 新标签页初始化异常）时关掉重开，最多 3 次
    let ready = await waitTabReady(tabId, 60_000)
    for (let attempt = 0; !ready && attempt < 2; attempt++) {
      await chrome.tabs.remove(tabId).catch(() => {})
      const retry = await chrome.tabs.create({ url, active: true }).catch(() => null)
      if (!retry?.id) break
      tabId = retry.id
      ready = await waitTabReady(tabId, 60_000)
    }
    // 仍失败按「页面加载超时」处理：保留帖子待下一轮重试，不永久标记失败
    if (!ready) return { ok: false, code: 'PAGE_LOAD_TIMEOUT', error: '帖子页面加载超时（网络慢或被拦截），稍后重试' }
    // 保持评论标签页在前台，避免后台标签页被浏览器节流导致逐字输入变慢/超时
    await chrome.tabs.update(tabId, { active: true }).catch(() => {})
    // 详情页就绪后再生成评论文案：此时能拿到完整 thread / 引用 / 图片，比列表页文本更准
    if (prepareText) {
      try {
        text = await prepareText(tabId)
      } catch (e: any) {
        return { ok: false, error: e?.message || '生成评论失败', code: e?.code || 'GEN_FAILED' }
      }
      if (!text) return { ok: false, error: '生成结果为空', code: 'GEN_FAILED' }
    }
    // 清掉上一次残留的动作结果，避免误读旧结果
    await chrome.storage.local.remove('replyActionResult').catch(() => {})
    const msg = { type: autoSend ? 'XENV_SEND_REPLY' : 'XENV_FILL_REPLY', postId, postUrl: url, postAuthor, text, auto: true, kind }
    let r: any = null
    let lastErr = ''
    let persisted: any = null
    // 新标签页渲染慢 / 通道被页面刷新打断：重试（最多 3 次）
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        r = await sendTabMessage<any>(tabId, msg, 300_000)
        lastErr = ''
      } catch (e: any) {
        lastErr = e?.message || '帖子页执行失败'
        // 通道断了也先看动作结果有没有落库（可能已执行成功）
        persisted = await waitReplyActionResult(postId, 3000)
        if (persisted) break
        const channelErr = /channel closed|channel is closed|message port closed|receiving end does not exist|Extension context invalidated|back\/forward cache|bfcache/i.test(lastErr)
        if (!channelErr) break
        const alive = await chrome.tabs.get(tabId).catch(() => null)
        if (!alive) break
        // 页面进了 bfcache / 内容脚本上下文失效：第一次重载，之后直接换一个全新标签页再试
        if (attempt === 0) {
          await chrome.tabs.reload(tabId).catch(() => {})
          await waitTabReady(tabId, 30_000)
        } else {
          await chrome.tabs.remove(tabId).catch(() => {})
          const nt = await chrome.tabs.create({ url, active: true }).catch(() => null)
          if (!nt?.id) break
          tabId = nt.id
          await waitTabReady(tabId, 45_000)
        }
        continue
      }
      // 内容脚本已 ack，动作仍在页面里执行：等它把结果写库
      if ((r as any)?.code === 'STARTED') {
        persisted = await waitReplyActionResult(postId, 180_000)
        break
      }
      if ((r as any)?.ok || (r as any)?.code !== 'REPLY_NOT_READY') break
      await sleep(5000)
    }
    const final = persisted || r
    if (!final) return { ok: false, code: 'REPLY_NOT_READY', error: lastErr || '帖子页执行失败' }
    if ((final as any).ok) { sentOk = true; return { ok: true } }
    return { ok: false, error: (final as any).error || '页面执行失败', code: (final as any).code }
  } catch (e: any) {
    return { ok: false, error: e?.message || '帖子页执行失败' }
  } finally {
    // 评论发送成功后停留 3 秒再关闭标签页，避免刚发送就秒关（给人留出确认/回看的时间）
    if (sentOk) {
      await setAutoStatus({ phase: 'sending', reason: '评论已发送，3 秒后关闭页面' })
      await sleep(3_000)
    }
    await chrome.tabs.remove(tabId).catch(() => {})
  }
}

async function auditSkip(detail: string): Promise<void> {
  if (Date.now() - lastSkipAuditAt < 60_000) return
  lastSkipAuditAt = Date.now()
  await appendAudit('auto-skip', detail)
}

async function runAutoRun(): Promise<void> {
  if (autoRunning) return
  autoRunning = true
  try {
    const [settings, autoRun, autoStateRaw] = await Promise.all([
      getSettings(), getAutoRunSettings(), getAutoState(),
    ])
    const autoState = resetDaily(autoStateRaw)
    if (!autoRun.enabled) { await setAutoStatus({ phase: 'idle', reason: '自动运行未开启' }); return }
    if (autoState.paused) { await setAutoStatus({ phase: 'idle', reason: '已一键暂停自动执行' }); return }
    if (inQuietRange(new Date(), autoRun.quietStart, autoRun.quietEnd)) {
      await setAutoStatus({ phase: 'idle', reason: `静默时段（${autoRun.quietStart}:00–${autoRun.quietEnd}:00），暂不执行` })
      return
    }
    if (!settings.apiKey) {
      await setAutoStatus({ phase: 'idle', reason: '未配置模型 API Key，无法生成评论' })
      await auditSkip('未配置模型 API Key，自动生成/执行已跳过')
      return
    }
    if (Date.now() < autoErrorUntil) {
      await setAutoStatus({ phase: 'waiting', reason: `模型调用刚失败，冷却中${lastAutoErrorMsg ? `：${lastAutoErrorMsg.slice(0, 100)}` : ''}`, nextAt: autoErrorUntil })
      return
    }

    let runtime: AutoRunRuntime = await getAutoRunRuntime()
    let runtimeChanged = false
    // 避免自动回复自己刚发出的回复（否则会形成自回复循环）
    const accountRaw = (await chrome.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY]
    const selfHandle = String(accountRaw?.handle || '').toLowerCase()
    const notSelf = (p: { author?: string }) => !selfHandle || String(p.author || '').toLowerCase() !== selfHandle
    // 互关作者集合：我关注且对方也回关（following 列表里 followedBy === true）
    const mutualSet = new Set<string>(
      (Array.isArray(accountRaw?.relations?.following) ? accountRaw.relations.following : [])
        .filter((e: any) => e?.followedBy)
        .map((e: any) => normalizeHandle(String(e?.screenName || '')))
        .filter(Boolean),
    )
    const isMutualAuthor = (p: { author?: string }) => mutualSet.has(normalizeHandle(String(p.author || '')))
    // 已回复过的推文：直接跳过，避免重复评论
    const repliedIds = new Set(await getRepliedIds())
    const notReplied = (p: { id?: string }) => !repliedIds.has(postKey(String(p.id || '')))
    // 用户点过「忽略」的推文：永久不再生成/发送评论
    const ignoredIds = new Set(await getIgnoredIds())
    const notIgnored = (p: { id?: string }) => !ignoredIds.has(postKey(String(p.id || '')))
    // 回复语言占比：占比 0 的语言直接跳过；今日该语言条数超出配置占比 → 自动跳过该语言
    const langPrefs = await getReplyLangPrefs()
    const langOf = (p: { lang?: string; text?: string }) => (p.lang as any) || detectLang(String(p.text || ''))
    const todayStart = new Date().setHours(0, 0, 0, 0)
    // 今日各语言已发送条数（评论留底统计，自动回复也计入总量）；发送成功后刷新，防止同批连发超占比
    let langToday = await getTodayLangCounts()
    // 占比超出只限制「主动评论」；别人回复我的评论照常回复，不受语言比例限制
    const langQuotaOk = (p: { lang?: string; text?: string; source?: string }) =>
      p.source === 'comment' || !langQuotaReached(langOf(p), langToday, langPrefs)
    const langOk = (p: { lang?: string; text?: string; source?: string }) =>
      p.source === 'comment' || (isLangAllowed(langOf(p), langPrefs) && langQuotaOk(p))
    // 账号类型规则：黑名单 / 平台标记的垃圾、受限账号 / 蓝V 跳过
    const accountRules = await getAccountRules()
    const accountSkip = (p: { author?: string; authorVerified?: boolean; spamFlag?: boolean; accountLabel?: string }) =>
      matchAccountRule(p, accountRules)
    // 流量门槛：互关的只要浏览量 > 0 就评论；非互关的需 > 150；自己帖子下的评论不受限制
    const viewsOk = (p: { views?: number; source?: string; author?: string }) =>
      p.source === 'comment'
      || (isMutualAuthor(p) ? (p.views ?? 0) > 0 : (p.views ?? 0) > 150)
    // 同一作者每日评论上限：统计今天已成功评论的作者次数（按评论留底，含手动）
    const authorCap = Math.max(1, Number(autoRun.maxPerAuthorPerDay) || 2)
    const authorToday = new Map<string, number>()
    for (const e of await getReplyLog()) {
      if (Number(e.at) < todayStart) continue
      const h = normalizeHandle(String(e.author || ''))
      if (!h) continue
      authorToday.set(h, (authorToday.get(h) || 0) + 1)
    }
    const authorCount = (p: { author?: string }) => authorToday.get(normalizeHandle(String(p.author || ''))) || 0
    // 单作者每日上限只限制「主动评论」；自动回复（别人回复我/提及我）不受此限制
    const authorQuotaOk = (p: { author?: string; source?: string }) =>
      p.source === 'comment' || authorCount(p) < authorCap
    // 内容可理解性：正文过短（三四个字、纯表情/符号）无法理解 ⇒ 跳过；
    // 图文帖在开启「图片 AI 识别」时先放行，由生成阶段识别图片，识别失败再跳过
    const minTextLen = Math.max(0, Number(autoRun.minTextLen) || 0)
    const textLenOf = (p: { text?: string }) => String(p.text || '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, '')
      .length
    const hasUsableMedia = (p: { media?: string[] }) => !!(autoRun.imageVision && p.media?.length)
    const contentOk = (p: { text?: string; media?: string[]; source?: string }) => {
      // 别人回复我的评论：文字再短也要回，生成时会结合原帖/对话上文理解
      if (p.source === 'comment') return true
      if (minTextLen <= 0) return true
      return textLenOf(p) >= minTextLen || hasUsableMedia(p)
    }
    // 页面加载超时 / 回复框未就绪：5 分钟内不再重复开标签页，避免连续失败刷屏
    const pageRetryBlocked = (p: { lastError?: string; lastActionAt?: number }) =>
      /^(PAGE_LOAD_TIMEOUT|REPLY_NOT_READY)/.test(String(p.lastError || ''))
      && Date.now() - Number(p.lastActionAt || 0) < 5 * 60_000
    // 任务排序：先处理「别人回复我」的自动回复（互动更及时）；主动评论按页面时间线原始顺序，
    // 符合条件就评论，不符合就下一条（不再按最热/最新排序）。稳定排序保持原数组顺序。
    const byTaskPriority = (a: any, b: any) =>
      (a.source === 'comment' ? 0 : 1) - (b.source === 'comment' ? 0 : 1)

    // 标记「为什么不评论」，供实时流展示标签（只在变化时写库）
    const detectedNow = await getDetected()
    for (const p of detectedNow) {
      if (p.status !== 'pending' && p.status !== 'drafted') continue
      let reason = ''
      const acc = accountSkip(p)
      if (acc) reason = acc
      else if (!viewsOk(p)) reason = isMutualAuthor(p) ? `互关帖浏览量需 > 0（当前 ${p.views ?? 0}）` : `流量未达 150（当前 ${p.views ?? 0}）`
      else if (p.source !== 'comment' && !isLangAllowed(langOf(p), langPrefs)) reason = '语言占比跳过（该语言未启用）'
      else if (p.source !== 'comment' && !langQuotaOk(p)) reason = `今日「${LANG_LABEL[langOf(p) as ReplyLang] || langOf(p)}」已超出占比，自动跳过`
      else if (!authorQuotaOk(p)) reason = `该作者今日已评论 ${authorCount(p)}/${authorCap}，已达上限`
      else if (minTextLen > 0 && !contentOk(p)) reason = `正文仅 ${textLenOf(p)} 字，无法理解，已跳过`
      else {
        const hit = matchContentFilter(p.text)
        if (hit) reason = `命中内容过滤：${hit.label}`
        else if (selfHandle && String(p.author || '').replace(/^@/, '').toLowerCase() === selfHandle) reason = '自己发布'
      }
      // 命中违规内容过滤：直接标记忽略 + 拉黑作者，不再重复重试
      const isViolation = reason.startsWith('命中内容过滤')
      // 语言占比跳过（该语言未启用 / 今日已超出占比）：直接作废，避免刷新后反复出现
      const isLangSkip = reason.startsWith('语言占比跳过') || reason.includes('已超出占比')
      if (isViolation && p.author) {
        await blockHandle(p.author).catch(() => {})
        const hit = matchContentFilter(p.text)
        await addViolationLog({
          postId: String(p.id), url: p.url, author: p.author, text: p.text,
          label: hit?.label || '违规内容', ruleId: hit?.id, src: 'text',
        }).catch(() => {})
      }
      if ((p.skipReason || '') !== reason) {
        const patch: any = { skipReason: reason || undefined }
        // 命中跳过规则（含内容过滤 / 语言占比）时直接作废：草稿置 ignored，待处理帖也直接跳过
        if (reason && (p.status === 'drafted' || ((isViolation || isLangSkip) && p.status === 'pending'))) {
          patch.status = 'ignored'
          patch.lastActionAt = Date.now()
        }
        await updateDetected(p.id, patch)
        // 语言占比跳过：写入审计日志，实时流「记录」与日志都能查到，不再反复处理
        if (isLangSkip && p.status === 'pending') {
          await appendAudit('auto-skip', `${reason}：@${p.author}，已跳过不再处理`)
        }
      }
    }

    // 1) 预生成已移除：评论一律在打开帖子详情页、拿到真实上下文后再生成，
    //    避免用列表页截断文本提前生成、以及为最终被跳过的帖子浪费 API 配额。

    // 账号未识别时禁止自动发送（否则无法过滤自己，可能形成自回复循环），降级为只填入
    const canSend = autoRun.autoSend && !!selfHandle
    if (autoRun.autoSend && !selfHandle) {
      await auditSkip('未识别当前登录账号，自动发送已降级为自动填入')
    }

    // 串行闸门：上一条详情页任务（跳转 / 填入 / 发送）还没回传结果时，暂停开新任务，
    // 避免「主动评论」和「评论自动回复」同时开标签页、挤在一起执行。
    const inflight = Array.from(navigatingPosts.values()).some((t) => Date.now() - t < 120_000)
    if (inflight) {
      await setAutoStatus({ phase: 'navigating', reason: '上一条评论/回复仍在执行，等待完成后再继续' })
      return
    }

    // 节奏调度（与主动评论共用同一个串行引擎，不并行）：
    // - 自动回复扫描间隔、主动评论间隔均由「自动化」配置（秒），默认 180 / 600
    const cadence = await getCadence()
    const nowCad = Date.now()
    const replyGap = Math.max(30, Number(autoRun.replyScanGapSec) || REPLY_SCAN_GAP / 1000) * 1000
    const proactiveGap = Math.max(30, Number(autoRun.proactiveGapSec) || PROACTIVE_GAP / 1000) * 1000
    const commentSet = await getCommentReplySettings().catch(() => ({ enabled: false } as any))
    const hasPendingReply = (await getDetected()).some((p) => p.source === 'comment' && (p.status === 'pending' || p.status === 'drafted'))
    const replyScanDue = !!commentSet.enabled && !hasPendingReply && nowCad - cadence.lastNotifScanAt >= replyGap
    if (replyScanDue) {
      await setAutoStatus({ phase: 'generating', reason: '正在扫描通知：别人对我的回复/提及', kind: 'reply' })
      await setCadence({ lastNotifScanAt: nowCad })
      await scanNotificationsTab().catch(() => {})
    }
    // 扫描完通知后重新取时间：没有待处理回复就立刻转到主动评论，不再空等
    const proactiveDue = Date.now() - cadence.lastProactiveAt >= proactiveGap

    // 2) 自动填入 / 自动发送：有草稿的直接推进；没有草稿的待处理帖，先打开详情页再现场生成
    if (autoRun.autoFill || canSend) {
      const latest = await getDetected()
      const targets = latest
        .filter((p) => {
          if (!p.text || !notSelf(p) || !notReplied(p) || !notIgnored(p) || !langOk(p) || !viewsOk(p) || !authorQuotaOk(p) || !contentOk(p) || accountSkip(p) || isSensitive(p.text) || pageRetryBlocked(p) || Date.now() - p.time >= 30 * 60_000) return false
          // 主动评论每 10 分钟一轮；别人回复我的评论不受此限制（3 分钟扫描后随时处理）
          if (p.source !== 'comment' && !proactiveDue) return false
          const navAt = navigatingPosts.get(p.id)
          if (navAt && Date.now() - navAt < 90_000) return false
          if (p.status === 'drafted') return autoRun.autoFill || canSend
          if (p.status === 'filled') return canSend
          // 待处理帖且开启自动生成：走「打开详情页 → 现场生成 → 发送」
          if (p.status === 'pending' && autoRun.autoGenerate) return autoRun.autoFill || canSend
          return false
        })
        .sort(byTaskPriority)
        .slice(0, 1)

      for (const post of targets) {
        // 自动回复（别人回复我的帖子）独立处理：不受主动评论的发送/生成间隔限制，有要回的直接回
        const isReplyTask = post.source === 'comment'
        const sendWait = isReplyTask ? 0 : autoActionWaitMs(runtime, autoRun, 'send')
        if (sendWait > 0) {
          await setAutoStatus({ phase: 'waiting', reason: '评论间隔限制：等待下一条评论', nextAt: Date.now() + sendWait })
          scheduleAutoRun(Math.min(sendWait + 500, 5 * 60_000))
          break
        }
        if (inQuietRange(new Date(), autoRun.quietStart, autoRun.quietEnd)) break
        let text = truncateXText(post.drafts?.[0]?.text?.trim() ?? '')
        const needGenerate = !text && autoRun.autoGenerate
        if (needGenerate) {
          // 生成限频 / 每日额度：在打开标签页之前先拦，避免白开页面（自动回复不受间隔限制）
          const genWait = isReplyTask ? 0 : autoActionWaitMs(runtime, autoRun, 'generate')
          if (genWait > 0) {
            await setAutoStatus({ phase: 'waiting', reason: '生成间隔限制：等待生成', nextAt: Date.now() + genWait })
            scheduleAutoRun(Math.min(genWait + 500, 5 * 60_000))
            break
          }
          const used = await getDailyUsage()
          if (settings.dailyLimit > 0 && used >= settings.dailyLimit) {
            await setAutoStatus({ phase: 'idle', reason: `已达 API 今日上限 ${settings.dailyLimit} 次` })
            await appendAudit('limit', `自动生成已暂停：已达 API 今日上限 ${settings.dailyLimit} 次`)
            break
          }
          await setAutoStatus({ phase: 'generating', reason: post.source === 'comment' ? '正在生成自动回复' : '正在打开帖子并生成评论', postAuthor: post.author, kind: post.source === 'comment' ? 'reply' : 'comment' })
        } else {
          await setAutoStatus({ phase: 'sending', reason: post.source === 'comment' ? '正在发送自动回复' : '正在填写并发送评论', postAuthor: post.author, kind: post.source === 'comment' ? 'reply' : 'comment' })
        }
        if (!text && !needGenerate) continue
        // 语言占比发送前兜底：草稿可能是在占比超出前生成的，真正执行前按当前占比再拦一次（别人回复我的评论不受限）
        if (post.source !== 'comment') {
          const quotaLang = detectLang(String(post.text || ''))
          const quota = await canReplyToLang(quotaLang)
          if (!quota.ok) {
            // 直接标记跳过（不再是 pending，刷新后不会再被反复处理），实时流保留标签便于监控
            await updateDetected(post.id, {
              status: 'ignored', lang: quotaLang,
              skipReason: `${quota.reason}，已跳过`, lastActionAt: Date.now(),
            })
            await appendAudit('auto-skip', `${quota.reason}，已跳过并拉黑不再处理：@${post.author}`)
            break
          }
        }
        // 发送前拦截 24 小时内重复内容（X 平台规则）；仅拦截真正对外发送，纯填入不受影响
        const isDuplicateText = async (t: string): Promise<boolean> => {
          if (!canSend) return false
          const [hits, confirmed] = await Promise.all([getDetected(), getQueue()])
          return hits.some((h) => h.id !== post.id && h.status === 'sent'
              && Date.now() - (h.lastActionAt ?? h.time) < 24 * 3600_000
              && truncateXText(h.drafts?.[0]?.text?.trim() ?? '') === t)
            || confirmed.some((q) => q.action === 'reply' && q.status === 'confirmed'
              && Date.now() - q.time < 24 * 3600_000 && q.text.trim() === t)
        }
        if (text && await isDuplicateText(text)) {
          await updateDetected(post.id, { status: 'failed', lastError: '24 小时内重复内容，已拦截', lastActionAt: Date.now() })
          await appendAudit('auto-skip', `重复内容已拦截：@${post.author}「${text.slice(0, 30)}」`)
          continue
        }
        // 详情页现场生成：先取真实上下文（完整 thread / 引用 / 图片），再生成并落库草稿
        const prepareText = needGenerate ? async (tabId: number): Promise<string> => {
          const ctxRes = await sendTabMessage<any>(tabId, { type: 'XENV_GET_CONTEXT', postId: post.id }, 30_000).catch(() => null)
          const ctx = ctxRes?.ok ? ctxRes.context : null
          // 已回复检测（生成前）：详情页目标推文下方已有我的回复 → 不调用 AI、不再回复，直接标记跳过。
          // 仅用于主动评论：自动回复打开的是「别人回复我」的推文，其下方常出现我自己的推文（原帖/历史回复），
          // 会被误判成「已回复过」，因此自动回复不做这个 DOM 判断，只依赖后台 repliedIds 去重。
          if (post.source !== 'comment' && ctx?.alreadyReplied) {
            await markReplied(post.id).catch(() => {})
            await updateDetected(post.id, { status: 'ignored', skipReason: '已回复过，自动跳过', lastActionAt: Date.now() })
            await appendAudit('auto-skip', `已回复过，自动跳过：@${post.author}`)
            throw Object.assign(new Error('已回复过，自动跳过'), { code: 'ALREADY_REPLIED' })
          }
          // 对方已把我拉黑：无法打字/回复，直接拉黑作者并跳过
          if (ctx?.blocked) {
            await blockHandle(post.author).catch(() => {})
            await updateDetected(post.id, { status: 'ignored', skipReason: '对方已屏蔽你，已拉黑跳过', lastActionAt: Date.now() })
            await appendAudit('auto-skip', `对方已屏蔽你，已拉黑并跳过：@${post.author}`)
            throw Object.assign(new Error('对方已屏蔽你，已跳过'), { code: 'ACCOUNT_BLOCKED' })
          }
          let postTextForAi = String(ctx?.text || post.text || '')
          // 语言占比二次校验：用详情页真实正文识别语言，避免列表页判断偏差导致超比例的那类帖继续被评论
          const actualLang = detectLang(String(ctx?.text || post.text || ''))
          if (post.source !== 'comment') {
            post.lang = actualLang
            const quota = await canReplyToLang(actualLang)
            if (!quota.ok) {
              // 直接标记跳过（不再是 pending），实时流保留标签与审计日志，便于确认已处理
              await updateDetected(post.id, {
                status: 'ignored', lang: actualLang,
                skipReason: `${quota.reason || '语言占比已超出'}，已跳过`,
                lastActionAt: Date.now(),
              })
              await appendAudit('auto-skip', `${quota.reason || '语言占比已超出'}，已跳过并拉黑不再处理：@${post.author}`)
              throw Object.assign(new Error(quota.reason || '语言占比已超出'), { code: 'LANG_QUOTA' })
            }
          }
          const thread: string[] = Array.isArray(ctx?.thread) && ctx.thread.length ? ctx.thread : (post.thread ?? [])
          // 评论区：评论是理解原帖和讨论方向的重要参考，所有帖子都带上；15 字以下更依赖评论区理解
          const comments: string[] = Array.isArray(ctx?.comments)
            ? ctx.comments.filter(Boolean).slice(0, 10).map((c: string) => c.slice(0, 200))
            : []
          // 违规内容校验：命中即拉黑作者 + 忽略该帖 + 记入违规留底 + 不再生成/评论
          const rejectIfViolation = async (t: string, src: string): Promise<void> => {
            const hit = matchContentFilter(t) || (isSensitive(t) ? { id: 'base', label: '违规内容' } : null)
            if (!hit) return
            await blockHandle(post.author).catch(() => {})
            await addViolationLog({
              postId: String(post.id), url: post.url, author: post.author, text: t,
              label: hit.label, ruleId: hit.id, src: src === '配图' ? 'image' : 'text',
            }).catch(() => {})
            await updateDetected(post.id, {
              status: 'ignored', skipReason: `命中内容过滤：${hit.label}`, lastActionAt: Date.now(),
            })
            await appendAudit('auto-skip', `命中内容过滤（${hit.label}，${src}），已跳过并标记账号：@${post.author}`)
            throw Object.assign(new Error(`命中内容过滤：${hit.label}`), { code: 'CONTENT_FILTER' })
          }
          // 详情页文本更完整（列表页可能被截断），这里再校验一次
          await rejectIfViolation(postTextForAi, '正文')
          // 图文帖：识别配图；识别失败直接跳过该帖
          if (autoRun.imageVision && post.media?.length) {
            let desc = post.imageDesc || ''
            if (!desc) {
              await setAutoStatus({ phase: 'generating', reason: '正在识别配图内容', postAuthor: post.author })
              desc = await describeTweetImages(post.media, settings)
              if (desc) await updateDetected(post.id, { imageDesc: desc })
            }
            if (!desc) {
              // 识别失败不再一刀切跳过：正文信息足够时按纯文本继续生成，避免图文帖被大量误杀
              const textLen = String(postTextForAi || '')
                .replace(/https?:\/\/\S+/g, '').replace(/\s+/g, '').length
              if (textLen < Math.max(10, minTextLen)) {
                await updateDetected(post.id, { status: 'ignored', lastActionAt: Date.now(), skipReason: '图片识别失败且正文过短，已跳过' })
                await appendAudit('auto-skip', `图片识别失败且正文仅 ${textLen} 字，已跳过：@${post.author}`)
                throw Object.assign(new Error('图片识别失败，已跳过该帖'), { code: 'IMAGE_SKIP' })
              }
              await appendAudit('auto-skip', `图片识别失败，已按正文继续生成：@${post.author}`)
              console.warn('[FlowLens][图片识别] 识别失败，按正文继续：', post.id)
            } else {
              // 图片里同样可能出现黄赌毒内容，识别结果也要过过滤
              await rejectIfViolation(desc, '配图')
              postTextForAi = `${postTextForAi}\n【图片内容】${desc}`
            }
          }
          await setAutoStatus({ phase: 'generating', reason: post.source === 'comment' ? '正在按对话上下文生成自动回复' : '正在按详情页上下文生成评论', postAuthor: post.author, kind: post.source === 'comment' ? 'reply' : 'comment' })
          const voice = settings.voices?.[settings.activeVoiceIndex]
          const replies = post.source === 'comment'
            ? await (async () => {
                // 回复别人对我评论的回复：原帖 + 我之前的回复（对话上文的最后一条）+ 对方最新回复
                const myPreviousReply = thread.length > 1 ? thread[thread.length - 1] : ''
                const t = await generateCommentReply({
                  commentAuthor: post.author,
                  commentText: String(ctx?.text || post.text || ''),
                  postText: thread[0] || '',
                  thread,
                  myPreviousReply,
                  comments,
                }, settings)
                return t ? [{ tone: 'adaptive' as const, text: t }] : []
              })()
            : await generateReplies({
                authorHandle: '@' + post.author,
                text: postTextForAi,
                thread,
                comments,
                isReply: ctx?.isReply ?? post.isReply,
                inReplyTo: ctx?.inReplyTo ?? post.inReplyTo,
                quoted: ctx?.quoted ?? post.quoted,
                publishedAt: post.publishedAt,
              }, settings)
          if (!replies.length) {
            // 生成不出合规草稿：直接关闭该帖（标 ignored），不占位、不重试
            await updateDetected(post.id, {
              status: 'ignored', skipReason: 'AI 未返回合规草稿，已跳过',
              lastError: undefined, lastActionAt: Date.now(),
            })
            await appendAudit('auto-skip', `生成无有效草稿，已跳过该帖：@${post.author}`)
            throw Object.assign(new Error('AI 未返回合规草稿'), { code: 'GEN_FAILED' })
          }
          const genText = truncateXText(replies[0].text.trim())
          if (await isDuplicateText(genText)) {
            await updateDetected(post.id, {
              status: 'ignored', skipReason: '24 小时内重复内容，已跳过',
              lastError: undefined, lastActionAt: Date.now(),
            })
            await appendAudit('auto-skip', `重复内容已跳过：@${post.author}「${genText.slice(0, 30)}」`)
            throw Object.assign(new Error('24 小时内重复内容，已拦截'), { code: 'DUPLICATE' })
          }
          await updateDetected(post.id, {
            status: 'drafted', drafts: replies, voiceName: voice?.name,
            lastActionAt: Date.now(), lastError: undefined, skipReason: undefined,
          })
          runtime = recordAutoAction(runtime, 'generate')
          runtimeChanged = true
          await bumpDailyUsage()
          await appendAudit('auto-generate', `详情页生成评论：@${post.author}「${String(post.text || '').slice(0, 30)}」`)
          text = genText
          lastAutoErrorMsg = ''
          return genText
        } : undefined

        const res = await callContentReply(post.id, text, canSend, post.url, post.author, prepareText, post.source === 'comment' ? 'comment' : undefined)
        if (res.ok) {
          const nextStatus = canSend ? 'sent' : 'filled'
          await updateDetected(post.id, { status: nextStatus, lastActionAt: Date.now(), lastError: undefined, skipReason: undefined })
          // 主动评论成功后重置 10 分钟节奏；自动回复不受影响
          if (post.source !== 'comment') await setCadence({ lastProactiveAt: Date.now() })
          // 发送计入「今日已发送」；仅填入计「今日已填入」，两者都计入每小时动作数
          runtime = recordAutoAction(runtime, canSend ? 'send' : 'fill')
          runtimeChanged = true
          await appendAudit(
            canSend ? 'auto-send' : 'auto-fill',
            `${canSend ? '自动发送' : '自动填入'}：@${post.author}「${text.slice(0, 30)}」`,
          )
          // 成功发送 → 写入评论留底（永久历史）
          if (canSend) {
            await addReplyLog({
              postId: String(post.id),
              url: post.url,
              author: post.author,
              postText: post.text,
              replyText: text,
              kind: 'auto',
              tone: post.drafts?.[0]?.tone,
              voiceName: post.voiceName,
              lang: post.lang || detectLang(post.text),
              views: post.views,
            })
            // 发送成功后立刻刷新语言计数：同批后续帖子按最新占比判定，避免连发超标的语言
            langToday = await getTodayLangCounts()
          }
        } else if (res.code === 'ALREADY_REPLIED') {
          // 主动评论：页面检测到已存在我的回复 → 记为已回复并跳过，绝不重复评论。
          // 自动回复：该判定易误伤（详情页下方常有我的推文），不标忽略，保留待处理避免误杀。
          if (post.source === 'comment') {
            await updateDetected(post.id, { lastError: '页面提示已回复过，已保留待处理', lastActionAt: Date.now() })
          } else {
            await markReplied(post.id).catch(() => {})
            await updateDetected(post.id, {
              status: 'ignored', skipReason: '已回复过，自动跳过', lastActionAt: Date.now(),
            })
            await appendAudit('auto-skip', `已回复过，自动跳过：@${post.author}`)
          }
          continue
        } else if (res.code === 'IMAGE_SKIP' || res.code === 'CONTENT_FILTER') {
          // 图片识别失败 / 命中违规内容：生成阶段已标记 ignored 并拉黑作者，这里不再改写状态
          break
        } else if (res.code === 'GEN_FAILED' || res.code === 'DUPLICATE') {
          // 生成失败 / 重复内容：该帖已标记跳过，直接处理下一条（不再冷却等待）
          await updateDetected(post.id, {
            status: 'ignored',
            skipReason: res.code === 'DUPLICATE' ? '24 小时内重复内容，已跳过' : 'AI 未返回合规草稿，已跳过',
            lastError: undefined,
            lastActionAt: Date.now(),
          })
          await appendAudit('auto-skip', `已跳过该帖：@${post.author} ${res.error || ''}`.trim())
          continue
        } else if (res.code === 'NAVIGATING') {
          // 内容脚本已跳转原帖详情页，等待其加载后由 lastReplyResult 回传结果
          navigatingPosts.set(post.id, Date.now())
          await setAutoStatus({ phase: 'navigating', reason: '已打开帖子详情页，阅读停留后评论', postAuthor: post.author })
          await appendAudit('auto-nav', `已跳转原帖，等待加载后继续：@${post.author}`)
          break
        } else if (res.noTab || res.code === 'POST_NOT_FOUND') {
          // 目标不可用：记为 ignored，不再无限重试
          await updateDetected(post.id, {
            status: 'ignored', skipReason: res.error || '目标推文暂不可用', lastActionAt: Date.now(),
          })
          await auditSkip(`跳过自动执行：${res.error || '目标推文暂不可用'}，已标记 ignored`)
          break
        } else if (res.code === 'ACCOUNT_BLOCKED') {
          // 对方把我拉黑：自动拉黑该账号并跳过，不再重试
          await blockHandle(post.author).catch(() => {})
          await updateDetected(post.id, {
            status: 'ignored', skipReason: '对方已屏蔽你，已拉黑跳过', lastActionAt: Date.now(),
          })
          await appendAudit('auto-skip', `对方已屏蔽你，已拉黑并跳过：@${post.author}`)
          break
        } else if (res.code === 'ACCOUNT_SKIP') {
          // 平台已把该账号标记为垃圾/受限：永久不评论
          await updateDetected(post.id, {
            status: 'ignored',
            skipReason: res.error || '平台标记账号，已跳过',
            lastActionAt: Date.now(),
          })
          await appendAudit('auto-skip', `账号类型跳过：@${post.author} ${res.error || ''}`.trim())
          break
        } else if (res.code === 'LANG_QUOTA') {
          // 语言占比已超出：直接标记跳过（不再是 pending），避免刷新后反复出现反复处理
          await updateDetected(post.id, {
            status: 'ignored',
            skipReason: `${res.error || '语言占比已超出'}，已跳过`,
            lastActionAt: Date.now(),
          })
          await appendAudit('auto-skip', `${res.error || '语言占比已超出'}，已跳过并拉黑不再处理：@${post.author}`)
          break
        } else if (res.code === 'PAGE_LOAD_TIMEOUT') {
          // 页面加载超时（网络慢 / 被拦截）：保留待处理，5 分钟内不再重试，避免反复开标签页
          await updateDetected(post.id, {
            lastError: `${res.code}：${res.error || '帖子页面加载超时'}`,
            lastActionAt: Date.now(),
          })
          await appendAudit('auto-error', `页面加载超时，稍后重试：@${post.author}`)
          break
        } else if (res.code === 'WRONG_TARGET' || res.code === 'REPLY_NOT_READY' || res.code === 'PAUSED') {
          // 页面定位错误 / 回复框未就绪：
          // 连续 2 次重试同一错误（lastActionAt 在 60s 内 + 同 lastError）→ 标记 failed，避免 15s 轮询无限死循环
          const prevAt = Number(post.lastActionAt || 0)
          const prevErr = String(post.lastError || '')
          const sameErrRecently = Date.now() - prevAt < 60_000 && prevErr === (res.error || res.code)
          if (sameErrRecently) {
            await updateDetected(post.id, {
              status: 'failed',
              lastError: `${res.code}：${res.error || ''}（连续重试失败，已挂起）`,
              lastActionAt: Date.now(),
            })
            await appendAudit('auto-error',
              `自动执行连续 ${res.code} 失败 → 标记 failed：@${post.author}`.trim())
          } else {
            // 第一次遇到：仅记录，下一轮会重试
            await updateDetected(post.id, {
              lastError: `${res.code}：${res.error || ''}`,
              lastActionAt: Date.now(),
            })
            await appendAudit('auto-error',
              `自动执行未就绪：@${post.author} ${res.code} ${res.error || ''}`.trim())
          }
          break
        } else {
          await updateDetected(post.id, { status: 'failed', lastError: res.error || '执行失败', lastActionAt: Date.now() })
          await appendAudit('auto-error', `自动执行失败：@${post.author} ${res.error || ''}`.trim())
        }
      }
    }

    // 仅开启「自动生成」（未开自动填入 / 自动发送）：在后台生成草稿进队列，不打开帖子页面
    if (autoRun.autoGenerate && !autoRun.autoFill && !canSend) {
      const detected = await getDetected()
      const pending = detected
        .filter((p) => {
          if (p.status !== 'pending' || !p.text || !notSelf(p) || !notReplied(p) || !notIgnored(p) || !langOk(p) || !viewsOk(p) || !authorQuotaOk(p) || !contentOk(p) || accountSkip(p) || Date.now() - p.time >= 30 * 60_000) return false
          if (p.source !== 'comment' && !proactiveDue) return false
          return true
        })
        .sort(byTaskPriority)
        .slice(0, 1)
      for (const post of pending) {
        // 单独开 autoGenerate 时也必须拦截违规（防止 monitor 还没跑的窗口漏过）
        const hit = matchContentFilter(post.text)
        if (hit) {
          await addViolationLog({
            postId: String(post.id), url: post.url, author: post.author, text: post.text,
            label: hit.label, ruleId: hit.id, src: 'enqueue',
          }).catch(() => {})
          if (post.author) await blockHandle(post.author).catch(() => {})
          await updateDetected(post.id, {
            status: 'ignored', skipReason: `命中内容过滤：${hit.label}`, lastActionAt: Date.now(),
          }).catch(() => {})
          continue
        }
        // 自动回复不受主动评论生成间隔限制，有要回的直接生成
        const genWait = post.source === 'comment' ? 0 : autoActionWaitMs(runtime, autoRun, 'generate')
        if (genWait > 0) {
          await setAutoStatus({ phase: 'waiting', reason: '生成间隔限制：等待下一条生成', nextAt: Date.now() + genWait })
          scheduleAutoRun(Math.min(genWait + 500, 5 * 60_000))
          break
        }
        const used = await getDailyUsage()
        if (settings.dailyLimit > 0 && used >= settings.dailyLimit) {
          await setAutoStatus({ phase: 'idle', reason: `已达 API 今日上限 ${settings.dailyLimit} 次` })
          break
        }
        try {
          let postTextForAi = post.text
          if (autoRun.imageVision && post.media?.length) {
            let desc = post.imageDesc || ''
            if (!desc) {
              await setAutoStatus({ phase: 'generating', reason: '正在识别配图内容', postAuthor: post.author })
              desc = await describeTweetImages(post.media, settings)
              if (desc) await updateDetected(post.id, { imageDesc: desc })
            }
            if (desc) postTextForAi = `${post.text}\n【图片内容】${desc}`
          }
          await setAutoStatus({ phase: 'generating', reason: '正在生成评论草稿', postAuthor: post.author })
          const voice = settings.voices?.[settings.activeVoiceIndex]
          const replies = post.source === 'comment'
            ? await (async () => {
                const thread = post.thread ?? []
                const myPreviousReply = thread.length > 1 ? thread[thread.length - 1] : ''
                const t = await generateCommentReply({
                  commentAuthor: post.author,
                  commentText: post.text,
                  postText: thread[0] || '',
                  thread,
                  myPreviousReply,
                }, settings)
                return t ? [{ tone: 'adaptive' as const, text: t }] : []
              })()
            : await generateReplies({
                authorHandle: '@' + post.author,
                text: postTextForAi,
                thread: post.thread ?? [],
                isReply: post.isReply,
                inReplyTo: post.inReplyTo,
                quoted: post.quoted,
                publishedAt: post.publishedAt,
              }, settings)
          if (!replies.length) {
            // 生成不出合规草稿：标记跳过并立刻处理下一条
            await updateDetected(post.id, {
              status: 'ignored', skipReason: 'AI 未返回合规草稿，已跳过',
              lastError: undefined, lastActionAt: Date.now(),
            })
            await appendAudit('auto-skip', `生成无有效草稿，已跳过该帖：@${post.author}`)
            break
          }
          await updateDetected(post.id, {
            status: 'drafted', drafts: replies, voiceName: voice?.name,
            lastActionAt: Date.now(), lastError: undefined, skipReason: undefined,
          })
          if (post.source !== 'comment') await setCadence({ lastProactiveAt: Date.now() })
          runtime = recordAutoAction(runtime, 'generate')
          runtimeChanged = true
          await bumpDailyUsage()
          await appendAudit('auto-generate', `自动生成回复：@${post.author}「${post.text.slice(0, 30)}」`)
          lastAutoErrorMsg = ''
        } catch (e: any) {
          const msg = e?.message || String(e)
          if (/未返回合规草稿|重复内容/.test(msg)) {
            // 内容类失败：该帖已标记跳过，直接下一条，不进入 60 秒冷却
            await updateDetected(post.id, {
              status: 'ignored', skipReason: `${msg}，已跳过`, lastError: undefined, lastActionAt: Date.now(),
            }).catch(() => {})
            await appendAudit('auto-skip', `已跳过该帖：@${post.author} ${msg}`)
          } else {
            autoErrorUntil = Date.now() + 60_000
            lastAutoErrorMsg = msg
            await appendAudit('auto-error', `自动生成失败：${msg}`)
          }
        }
        break
      }
    }

    // 本轮结束：给出「为什么现在空闲」的实时原因；没有可评论的帖子则按配置定时刷新
    const after = await getDetected()
    // 先兜底清走 navigatingPosts 里 120s 没回传的（SW 重启/内容脚本丢失 都能覆盖）
    const now = Date.now()
    for (const [pid, t] of Array.from(navigatingPosts.entries())) {
      if (now - t > 120_000) navigatingPosts.delete(pid)
    }
    const openPosts = after.filter((p) => (p.status === 'pending' || p.status === 'drafted' || p.status === 'filled')
      && Date.now() - p.time < 30 * 60_000)
    // 只有「当前配置下真的能被推进」的帖子才算 eligible，避免开关没开时显示空转的「正在逐条处理」
    const eligible = openPosts.filter((p) => {
      if (!p.text || !notSelf(p) || !notReplied(p) || !notIgnored(p) || !langOk(p) || !viewsOk(p) || !authorQuotaOk(p) || !contentOk(p) || accountSkip(p)) return false
      // 页面加载超时 / 回复框未就绪的冷却帖不算「有活可干」，否则会一直阻止刷新页面
      if (pageRetryBlocked(p)) return false
      // 主动评论没到 10 分钟节奏时不算「有活可干」，避免空转
      if (p.source !== 'comment' && !proactiveDue) return false
      if (p.status === 'pending') return !!autoRun.autoGenerate
      if (p.status === 'drafted') return !!(autoRun.autoFill || canSend)
      // filled 状态 = 已填好草稿，没开 send 就别再捞了（循环填一遍一样的）
      if (p.status === 'filled') return !!canSend
      return false
    })
    const canWork = autoRun.autoGenerate || autoRun.autoFill || canSend
    // 只开「自动生成」时，草稿只是进队列等人工确认，不应显示「正在逐条处理」的空转状态
    const manualOnly = autoRun.autoGenerate && !autoRun.autoFill && !canSend
    if (eligible.length && canWork) {
      await cancelAutoRefresh()
      await setAutoStatus({
        phase: 'waiting',
        reason: manualOnly ? '草稿已进入队列，等待你确认填入 / 发送' : '还有可评论帖子，正在逐条处理',
        nextAt: Date.now() + (manualOnly ? 60_000 : 15_000),
      })
      scheduleAutoRun(manualOnly ? 60_000 : 15_000)
    } else {
      // 主动评论有 10 分钟节奏：还没到点且有可评论帖时，等节奏而不是每 10 秒刷新空转
      const nextProactiveIn = Math.max(0, proactiveGap - (Date.now() - cadence.lastProactiveAt))
      if (!proactiveDue && openPosts.some((p) => p.source !== 'comment')) {
        await cancelAutoRefresh()
        await setAutoStatus({
          phase: 'waiting',
          reason: `主动评论节奏冷却中，约 ${Math.max(1, Math.ceil(nextProactiveIn / 60_000))} 分钟后执行`,
          nextAt: Date.now() + nextProactiveIn,
        })
        scheduleAutoRun(Math.min(nextProactiveIn, 60_000))
        if (runtimeChanged) await saveAutoRunRuntime(runtime)
        return
      }
      // 实时检测中：没有符合条件（可评论）的帖子时，按配置尽快刷新页面，拉取新帖子
      // 尊重侧边栏配置（最小 10 秒），不再强制 30 秒下限
      const gap = Math.max(10, Math.floor(autoRun.refreshGapSec || 10))
      const at = await ensureAutoRefresh(gap)
      const low = openPosts.filter((p) => p.source !== 'comment' && !viewsOk(p)).length
      const reason = !openPosts.length
        ? '当前批次已评论完，等待自动刷新实时流'
        : !eligible.length
          ? (low > 0 ? `剩余 ${low} 条流量未达门槛（互关>0 / 其他>150），无可评论帖子` : '剩余帖子均被规则跳过，无可评论帖子')
          : '检测到可评论帖子，但自动生成/发送子开关未开启'
      await setAutoStatus({ phase: 'waiting', reason: `${reason}，${Math.max(0, Math.ceil((at - Date.now()) / 1000))}s 后自动刷新`, nextAt: at })
      scheduleAutoRun(Math.min(20_000, gap * 1000 + 2_000))
    }

    if (runtimeChanged) await saveAutoRunRuntime(runtime)
  } finally {
    autoRunning = false
  }
}

// ---------- 通知页轮询：自动打开 x.com/notifications 采集「回复我/提及我」 ----------
// 主动评论 / 自动回复的节奏统一由自动引擎驱动（不再单独开 alarm，避免并行）：
//   - 每 3 分钟：扫描通知页，采集别人对我的回复/提及
//   - 每 10 分钟：跑一轮主动评论
// 两者都在 runAutoRun 里串行执行，同一时间只做一件事。
async function getCadence(): Promise<AutoCadence> {
  const r = await chrome.storage.local.get(AUTO_CADENCE_KEY).catch(() => ({} as any))
  return { ...DEFAULT_CADENCE, ...(r?.[AUTO_CADENCE_KEY] || {}) }
}
async function setCadence(patch: Partial<AutoCadence>): Promise<void> {
  const cur = await getCadence()
  await chrome.storage.local.set({ [AUTO_CADENCE_KEY]: { ...cur, ...patch } }).catch(() => {})
}

async function scanNotificationsTab(): Promise<number> {
  const countReplies = async () => (await getDetected()).filter((p) => p.source === 'comment').length
  const before = await countReplies()
  const tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }).catch(() => [])
  const existing = tabs.find((t) => /\/notifications/.test(t.url || ''))
  if (existing?.id != null) {
    // 已有通知页：直接让它的内容脚本立刻扫描
    await sendTabMessage(existing.id, { type: 'XENV_SCAN_NOTIFICATIONS' }, 20_000).catch(() => null)
  } else {
    const tab = await chrome.tabs.create({ url: 'https://x.com/notifications', active: false }).catch(() => null)
    if (!tab?.id) return 0
    // 等页面加载 + 内容脚本注入（后台标签定时器约 1s 节流）
    await sleep(15_000)
    // 主动触发一次扫描，避免首轮定时器被节流延迟
    await sendTabMessage(tab.id, { type: 'XENV_SCAN_NOTIFICATIONS' }, 15_000).catch(() => null)
    await sleep(1200)
    chrome.tabs.remove(tab.id).catch(() => {})
  }
  const after = await countReplies()
  return Math.max(0, after - before)
}

// ---------- 引导（自动恢复未确认项告警） ----------
async function bootAlert(): Promise<void> {
  const state = await getAutoState()
  const queue = await getQueue()
  const stale = queue.filter((q) => q.status === 'pending' && Date.now() - q.time > 24 * 3600_000)
  if (stale.length) await addAlert(`有 ${stale.length} 条待确认项已超 24 小时，建议处理或忽略`)
  if (state !== DEFAULT_AUTO_STATE) await saveAutoState(resetDaily(state))
}

export function setupAutomation() {
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === AUTO_REFRESH_ALARM) refreshListTab().catch(() => {})
  })
  chrome.storage.onChanged.addListener(async (changes) => {
    // 「硬停所有」：一键暂停 或 自动运行总开关关闭 都走这一套清理
    const hardStopAll = async (reason: string) => {
      clearTimeout(autoTimer); autoTimer = undefined
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = undefined }
      await chrome.storage.local.remove(AUTO_REFRESH_AT_KEY).catch(() => {})
      await chrome.alarms.clear(AUTO_REFRESH_ALARM).catch(() => {})
      navigatingPosts.clear()
      autoErrorUntil = 0
      await setAutoStatus({ phase: 'idle', reason })
    }
    // 自动运行总开关（autoRunSettings.enabled）翻转 true → false
    const autoRunChange = changes[AUTO_RUN_KEY]
    if (autoRunChange) {
      const wasOn = !!(autoRunChange.oldValue as any)?.enabled
      const nowOn = !!(autoRunChange.newValue as any)?.enabled
      if (wasOn && !nowOn) hardStopAll('自动运行总开关已关闭，所有动作已停止').catch(() => {})
    }
    // 一键暂停（autoState.paused）翻转 false → true：总开关级别的硬停
    const stateChange = changes[AUTO_STATE_KEY]
    if (stateChange) {
      const wasOn = !(stateChange.oldValue as any)?.paused
      const nowOn = !!(stateChange.newValue as any)?.paused
      if (wasOn && nowOn) hardStopAll('已一键暂停，所有自动化已停止').catch(() => {})
    }
    if (changes[DETECTED_KEY]) handleDetectedChange(changes[DETECTED_KEY].newValue).catch(() => {})
    if (changes[DETECTED_KEY] || changes[AUTO_RUN_KEY] || changes[AUTO_STATE_KEY]) scheduleAutoRun()
    // 跳转详情页后完成的结果回传（侧边栏关闭时也能落库）
    const lr = changes.lastReplyResult?.newValue as { ok?: boolean; error?: string; code?: string; postId?: string; type?: string; text?: string } | undefined
    if (lr?.postId) {
      const key = String(lr.postId)
      const wasAuto = navigatingPosts.has(key)
      navigatingPosts.delete(key)
      const isSend = lr.type === 'XENV_SEND_REPLY'
      const blocked = !lr.ok && lr.code === 'ACCOUNT_BLOCKED'
      // 自动回复的「已回复」判定易误伤（详情页下方常有我的推文）：仅对主动评论生效
      const curPosts = await getDetected().catch(() => [] as DetectedPost[])
      const targetPost = curPosts.find((x) => postKey(String(x.id)) === postKey(key))
      const already = !lr.ok && lr.code === 'ALREADY_REPLIED' && targetPost?.source !== 'comment'
      // 语言占比超出：保留待处理，等比例恢复后再评论；自动回复的「已回复」也保留待处理
      const langQuota = !lr.ok && lr.code === 'LANG_QUOTA'
      const replyAlreadyPending = !lr.ok && lr.code === 'ALREADY_REPLIED' && targetPost?.source === 'comment'
      updateDetected(key, {
        status: lr.ok ? (isSend ? 'sent' : 'filled') : (blocked || already ? 'ignored' : (langQuota || replyAlreadyPending) ? 'pending' : 'failed'),
        skipReason: blocked ? '对方已屏蔽你，已拉黑跳过'
          : already ? '已回复过，自动跳过'
            : langQuota ? `${lr.error || '语言占比已超出'}，自动跳过`
              : replyAlreadyPending ? '页面提示已回复过，已保留待处理' : undefined,
        lastError: lr.ok || blocked || already || langQuota || replyAlreadyPending ? undefined : (lr.error || '执行失败'),
        lastActionAt: Date.now(),
      }).then(async () => {
        if (blocked) {
          const p = (await getDetected()).find((x) => postKey(String(x.id)) === postKey(key))
          if (p?.author) await blockHandle(p.author).catch(() => {})
          await appendAudit('auto-skip', `对方已屏蔽你，已拉黑并跳过：${key}`)
        }
        // 跳转详情页后回传的成功结果写入日志，供「已发送」统计与评论留底
        if (lr.ok && isSend) {
          await appendAudit(wasAuto ? 'auto-send' : 'manual-send', `回复已发送（跳转执行）：${key}`)
          const post = (await getDetected()).find((p) => postKey(String(p.id)) === postKey(key))
          await addReplyLog({
            postId: key,
            url: post?.url,
            author: post?.author,
            postText: post?.text,
            replyText: lr.text || post?.drafts?.[0]?.text || '',
            kind: wasAuto ? 'auto' : 'manual',
            tone: post?.drafts?.[0]?.tone,
            voiceName: post?.voiceName,
            lang: post?.lang || detectLang(post?.text || lr.text || ''),
            views: post?.views,
          })
        }
        await chrome.storage.local.remove('lastReplyResult')
      }).catch(() => {})
    }
  })
  // 手动触发一次通知扫描（侧边栏「立即扫描」按钮）
  chrome.runtime.onMessage.addListener((msg: any, _s, sendResponse) => {
    if (msg?.type !== 'XENV_NOTIF_SCAN_NOW') return
    ;(async () => {
      try {
        const added = await scanNotificationsTab()
        sendResponse({ ok: true, added })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  })
  chrome.runtime.onMessage.addListener((msg: DmDetectedMsg, _s, sendResponse) => {
    if (msg?.type !== 'DM_DETECTED') return
    handleDmDetected(msg).catch(() => {}).finally(() => sendResponse({ ok: true }))
    return true
  })
  // 发布规则：每 60s 检查一次时间窗与间隔
  setInterval(handlePublishTick, 60_000)
  // 自动执行：后台心跳兜底，防止 storage 事件遗漏（页面关闭后仍按草稿推进）
  setInterval(() => scheduleAutoRun(0), 30_000)
  chrome.runtime.onStartup?.addListener(() => bootAlert().catch(() => {}))
  bootAlert().catch(() => {})
  scheduleAutoRun(1500)
}
