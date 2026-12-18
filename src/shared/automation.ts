// 自动化模块：规则、队列、风控状态、审计日志
// 合规设计：所有「自动」仅到「自动入队」为止；任何对外发布/回复必须人工逐条确认（半自动），
// 并叠加每日上限、最小间隔、静默时段、重复内容拦截与一键暂停，符合 X 平台规则。

export interface ReplyRule {
  id: string
  enabled: boolean
  channel: 'post' | 'dm'    // 应用渠道：帖子回复 / 私信回复
  keywords: string[]        // 任一命中触发（不区分大小写；空数组 = 不触发，防止误触全量回复）
  template: string          // 内容模板，支持 {author} {keyword} 占位
  maxPerDay: number         // 该规则每日触发上限
}

export interface PublishContent {
  id: string
  text: string
  used: boolean             // 已确认发送过则标记，避免重复内容
}

export interface PublishRule {
  id: string
  enabled: boolean
  contents: PublishContent[] // 内容池（用户预先撰写/审核过的原创内容）
  maxPerDay: number
}

export interface QueueItem {
  id: string
  action: 'reply' | 'post' | 'dm'
  text: string
  ruleId: string
  postId?: string           // reply 目标推文 id（/user/status/123）
  url?: string              // 原帖/会话链接
  author?: string           // 目标对象 handle（私信场景）
  keyword?: string
  time: number              // 入队时间
  status: 'pending' | 'confirmed' | 'dismissed'
}

export interface AuditEntry {
  time: number
  event: string             // enqueue / confirm / dismiss / paused / limit / alert
  detail: string
}

export interface AutoState {
  enabled: boolean           // 自动化总开关
  paused: boolean            // 一键暂停（kill switch，命中后引擎停止入队）
  maxRepliesPerDay: number
  maxPostsPerDay: number
  maxDmsPerDay: number
  minIntervalMin: number     // 同类确认操作最小间隔（分钟）
  repliesToday: { date: string; count: number }
  postsToday: { date: string; count: number }
  dmsToday: { date: string; count: number }
  lastReplyConfirm: number
  lastPostConfirm: number
  lastDmConfirm: number
  alerts: { time: number; msg: string }[]
}

// ---------- 自动执行（后台真实执行） ----------
// 与「自动入队」不同：开启后由 background 自动生成、自动填入/发送。
// 默认全部关闭；自动发送默认关闭，必须显式开启并叠加限频、静默时段、暂停与审计。
export interface AutoRunSettings {
  enabled: boolean          // 自动运行总开关
  autoGenerate: boolean     // 检测到新帖后自动生成回复草稿
  autoFill: boolean         // 自动填入当前 x.com 标签页回复框
  autoSend: boolean         // 自动点击发送（高风险，默认关闭）
  maxPerHour: number        // 每小时自动执行上限（生成 / 发送分别计算）
  minIntervalSec: number    // 生成动作最小间隔（秒）
  publishGapSec: number     // 发布/发送动作间隔（秒）：等上一条发布完成后，再等这么久才发下一条
  maxPerDay: number         // 自动发送每日上限
  maxPerAuthorPerDay: number // 同一作者每天最多评论几条（避免同一用户被反复刷到）
  minTextLen: number        // 正文过短（少于 N 字）视为无法理解，直接跳过；0 表示关闭
  imageVision: boolean      // 图文帖先用 AI 识别图片内容，识别失败则跳过
  quietStart: number        // 静默时段开始（小时，0-23）
  quietEnd: number          // 静默时段结束（小时，0-23）
  refreshGapSec: number     // 当前批次评论完后，多久自动刷新实时流（秒）
  replyScanGapSec: number   // 自动回复（通知扫描）间隔（秒）
  proactiveGapSec: number   // 主动评论间隔（秒）
  keepAwake: boolean        // 自动运行期间保持屏幕不休眠（Screen Wake Lock）
  autoLike: boolean         // 自动评论时顺手给该推文点赞
}

export interface AutoRunRuntime {
  date: string
  generatedToday: number
  sentToday: number
  filledToday: number
  genStamps: number[]
  sendStamps: number[]
  fillStamps: number[]
  lastGenAt: number
  lastSendAt: number
  lastFillAt: number
}

export type AutoActionStage = 'generate' | 'send' | 'fill'

export const AUTO_STATE_KEY = 'autoState'
export const REPLY_RULES_KEY = 'replyRules'
export const PUBLISH_RULES_KEY = 'publishRules'
export const QUEUE_KEY = 'autoQueue'
export const AUDIT_KEY = 'auditLog'
export const AUTO_RUN_KEY = 'autoRunSettings'
export const AUTO_RUN_RUNTIME_KEY = 'autoRunRuntime'
// 自动引擎实时状态：告诉侧边栏「现在在做什么 / 为什么空闲」
export const AUTO_STATUS_KEY = 'autoStatusDetail'

export interface AutoStatusDetail {
  at: number
  phase: 'idle' | 'waiting' | 'generating' | 'liking' | 'sending' | 'navigating'
  reason: string
  nextAt?: number
  postAuthor?: string
  kind?: 'reply' | 'comment'   // 当前在做的任务：自动回复 / 主动评论
}

// 节奏：自动回复扫描间隔 / 主动评论间隔（默认值，可在自动化设置里改）
export const REPLY_SCAN_GAP = 120 * 1000
export const PROACTIVE_GAP = 180 * 1000
export const AUTO_CADENCE_KEY = 'autoCadence'
export interface AutoCadence { lastNotifScanAt: number; lastProactiveAt: number }
export const DEFAULT_CADENCE: AutoCadence = { lastNotifScanAt: 0, lastProactiveAt: 0 }

export const QUEUE_LIMIT = 50
export const AUDIT_LIMIT = 200
export const ALERT_LIMIT = 20

export const DEFAULT_AUTO_RUN_SETTINGS: AutoRunSettings = {
  enabled: false,
  autoGenerate: true,
  autoFill: false,
  autoSend: false,
  maxPerHour: 6,
  minIntervalSec: 90,
  publishGapSec: 5,
  maxPerDay: 10,
  maxPerAuthorPerDay: 2,
  minTextLen: 5,
  imageVision: true,
  quietStart: 2,
  quietEnd: 6,
  refreshGapSec: 10,
  replyScanGapSec: 120,
  proactiveGapSec: 180,
  keepAwake: true,
  autoLike: true,    // 评论前先等人工点赞闸门：点赞必须鼠标亲自点，扩展只负责检测 + 3s settle + 放行评论
}

const emptyRuntime = (): AutoRunRuntime => ({
  date: new Date().toDateString(),
  generatedToday: 0,
  sentToday: 0,
  filledToday: 0,
  genStamps: [],
  sendStamps: [],
  fillStamps: [],
  lastGenAt: 0,
  lastSendAt: 0,
  lastFillAt: 0,
})

// 按天/按小时归一化运行统计：切日清零，时间戳只保留最近 1 小时
function normalizeRuntime(raw: any, now = Date.now()): AutoRunRuntime {
  const d = new Date().toDateString()
  const base = emptyRuntime()
  if (!raw || raw.date !== d) return base
  const hour = (arr: unknown) => Array.isArray(arr)
    ? arr.map(Number).filter((t) => Number.isFinite(t) && now - t < 3_600_000)
    : []
  return {
    date: d,
    generatedToday: Number(raw.generatedToday) || 0,
    sentToday: Number(raw.sentToday) || 0,
    filledToday: Number(raw.filledToday) || 0,
    genStamps: hour(raw.genStamps),
    sendStamps: hour(raw.sendStamps),
    fillStamps: hour(raw.fillStamps),
    lastGenAt: Number(raw.lastGenAt) || 0,
    lastSendAt: Number(raw.lastSendAt) || 0,
    lastFillAt: Number(raw.lastFillAt) || 0,
  }
}

export async function getAutoRunSettings(): Promise<AutoRunSettings> {
  const raw = await get<Partial<AutoRunSettings>>(AUTO_RUN_KEY, {})
  const merged = { ...DEFAULT_AUTO_RUN_SETTINGS, ...raw }
  // 旧默认值迁移：避免历史保存的 180s/600s 继续生效
  if (merged.replyScanGapSec === 180) merged.replyScanGapSec = 120
  if (merged.proactiveGapSec === 600) merged.proactiveGapSec = 180
  return merged
}

export async function saveAutoRunSettings(s: AutoRunSettings): Promise<void> {
  await set(AUTO_RUN_KEY, s)
}

export async function patchAutoRunSettings(patch: Partial<AutoRunSettings>): Promise<AutoRunSettings> {
  const next = { ...(await getAutoRunSettings()), ...patch }
  await saveAutoRunSettings(next)
  return next
}

export async function getAutoRunRuntime(): Promise<AutoRunRuntime> {
  const raw = await get<Partial<AutoRunRuntime>>(AUTO_RUN_RUNTIME_KEY, {})
  return normalizeRuntime(raw)
}

export async function saveAutoRunRuntime(rt: AutoRunRuntime): Promise<void> {
  await set(AUTO_RUN_RUNTIME_KEY, rt)
}

// 判断某个自动动作是否可执行；返回 0 表示放行，否则为需要等待的毫秒数
// 「每小时上限」按生成 + 填入 + 发送的总动作数计算
export function autoActionWaitMs(
  rt: AutoRunRuntime,
  s: AutoRunSettings,
  stage: AutoActionStage,
  now = Date.now(),
): number {
  const all = [...rt.genStamps, ...rt.sendStamps, ...rt.fillStamps]
    .filter((t) => now - t < 3_600_000)
    .sort((a, b) => a - b)
  if (all.length >= Math.max(1, s.maxPerHour)) {
    const oldest = all[0] ?? now
    return Math.max(0, oldest + 3_600_000 - now)
  }
  const last = stage === 'generate' ? rt.lastGenAt : stage === 'send' ? rt.lastSendAt : rt.lastFillAt
  // 生成用「生成间隔」；发布/发送、填入用「发布间隔」（默认 5 秒，等上一条完成后再计时）
  const gap = Math.max(0, stage === 'generate' ? s.minIntervalSec : (s.publishGapSec ?? 5)) * 1000
  if (last && now - last < gap) return gap - (now - last)
  if (stage === 'send' && s.maxPerDay > 0 && rt.sentToday >= s.maxPerDay) {
    const nextDay = new Date(now)
    nextDay.setHours(24, 0, 0, 0)
    return Math.max(0, nextDay.getTime() - now)
  }
  return 0
}

export function recordAutoAction(
  rt: AutoRunRuntime,
  stage: AutoActionStage,
  now = Date.now(),
  countToday = true,
): AutoRunRuntime {
  const next: AutoRunRuntime = {
    ...rt,
    genStamps: rt.genStamps.filter((t) => now - t < 3_600_000),
    sendStamps: rt.sendStamps.filter((t) => now - t < 3_600_000),
    fillStamps: rt.fillStamps.filter((t) => now - t < 3_600_000),
  }
  if (stage === 'generate') {
    next.genStamps = [...next.genStamps, now]
    next.lastGenAt = now
    if (countToday) next.generatedToday += 1
  } else if (stage === 'send') {
    next.sendStamps = [...next.sendStamps, now]
    next.lastSendAt = now
    if (countToday) next.sentToday += 1
  } else {
    next.fillStamps = [...next.fillStamps, now]
    next.lastFillAt = now
    if (countToday) next.filledToday += 1
  }
  return next
}

// 静默时段：按配置的小时区间判断（支持跨午夜；结束填 24 表示到次日 0 点）
export function inQuietRange(now: Date, start: number, end: number): boolean {
  const clamp = (v: number) => Math.max(0, Math.min(24, Math.round(Number(v) || 0)))
  const h = now.getHours()
  const a = clamp(start) % 24
  const b = clamp(end)
  if (a === b) return false
  if (b === 24) return h >= a
  if (a < b) return h >= a && h < b
  return h >= a || h < b
}

export const DEFAULT_AUTO_STATE: AutoState = {
  enabled: false,
  paused: false,
  maxRepliesPerDay: 20,
  maxPostsPerDay: 5,
  maxDmsPerDay: 10,
  minIntervalMin: 30,
  repliesToday: { date: '', count: 0 },
  postsToday: { date: '', count: 0 },
  dmsToday: { date: '', count: 0 },
  lastReplyConfirm: 0,
  lastPostConfirm: 0,
  lastDmConfirm: 0,
  alerts: [],
}

// ---------- 存取 ----------
async function get<T>(key: string, fallback: T): Promise<T> {
  const r = await chrome.storage.local.get(key)
  return r[key] ?? fallback
}
async function set(key: string, value: unknown): Promise<void> {
  await chrome.storage.local.set({ [key]: value })
}

const getAutoStateRaw = () => get<Partial<AutoState>>(AUTO_STATE_KEY, {})
// 合并默认值，兼容旧版本存储缺少新字段（如 dmsToday）
export const getAutoState = async (): Promise<AutoState> => ({ ...DEFAULT_AUTO_STATE, ...(await getAutoStateRaw()) })
export const saveAutoState = (s: AutoState) => set(AUTO_STATE_KEY, s)
export const getReplyRules = () => get<ReplyRule[]>(REPLY_RULES_KEY, [])
export const saveReplyRules = (r: ReplyRule[]) => set(REPLY_RULES_KEY, r)
export const getPublishRules = () => get<PublishRule[]>(PUBLISH_RULES_KEY, [])
export const savePublishRules = (r: PublishRule[]) => set(PUBLISH_RULES_KEY, r)
export const getQueue = () => get<QueueItem[]>(QUEUE_KEY, [])
export const getAudit = () => get<AuditEntry[]>(AUDIT_KEY, [])

export async function appendAudit(event: string, detail: string): Promise<void> {
  const log = await get<AuditEntry[]>(AUDIT_KEY, [])
  await set(AUDIT_KEY, [{ time: Date.now(), event, detail }, ...log].slice(0, AUDIT_LIMIT))
}

export async function addAlert(msg: string): Promise<void> {
  const s = await getAutoState()
  await saveAutoState({ ...s, alerts: [{ time: Date.now(), msg }, ...s.alerts].slice(0, ALERT_LIMIT) })
  await appendAudit('alert', msg)
}

// ---------- 风控 ----------
const today = () => new Date().toDateString()

export function resetDaily(s: AutoState): AutoState {
  const d = today()
  const next = { ...s }
  if (next.repliesToday.date !== d) next.repliesToday = { date: d, count: 0 }
  if (next.postsToday.date !== d) next.postsToday = { date: d, count: 0 }
  if (next.dmsToday.date !== d) next.dmsToday = { date: d, count: 0 }
  return next
}

// 静默时段：每日 2:00-6:00 禁止入队（硬限制，降低账号异常风险）
export function inQuietHours(now = new Date()): boolean {
  const h = now.getHours()
  return h >= 2 && h < 6
}

export function todayCount(s: AutoState, action: QueueItem['action']): number {
  if (action === 'reply') return s.repliesToday.count
  if (action === 'post') return s.postsToday.count
  return s.dmsToday.count
}

export function dailyCap(s: AutoState, action: QueueItem['action']): number {
  if (action === 'reply') return s.maxRepliesPerDay
  if (action === 'post') return s.maxPostsPerDay
  return s.maxDmsPerDay
}

export function lastConfirm(s: AutoState, action: QueueItem['action']): number {
  if (action === 'reply') return s.lastReplyConfirm
  if (action === 'post') return s.lastPostConfirm
  return s.lastDmConfirm
}

// 渲染模板占位符
export function renderTemplate(tpl: string, vars: { author: string; keyword: string }): string {
  return tpl.split('{author}').join(vars.author || '').split('{keyword}').join(vars.keyword || '').trim()
}

// 规则匹配：关键词任一命中（不区分大小写）
export function matchRule(rule: ReplyRule, text: string): string | null {
  if (!rule.enabled || rule.keywords.length === 0) return null
  const lower = text.toLowerCase()
  for (const k of rule.keywords) {
    const kw = k.trim().toLowerCase()
    if (kw && lower.includes(kw)) return kw
  }
  return null
}

// ---------- 确认操作（人工逐条确认时调用） ----------
export async function confirmItem(item: QueueItem): Promise<{ ok: boolean; msg: string }> {
  const s = resetDaily(await getAutoState())
  if (s.paused) return { ok: false, msg: '自动化已暂停，请先恢复' }

  // 每日上限
  const used = todayCount(s, item.action)
  const cap = dailyCap(s, item.action)
  if (used >= cap) {
    await addAlert(`${item.action === 'reply' ? '回复' : '发布'}已达今日上限 ${cap}，已拦截`)
    return { ok: false, msg: `已达今日上限（${cap} 条），明日自动重置` }
  }

  // 最小间隔
  const last = lastConfirm(s, item.action)
  const gapMs = s.minIntervalMin * 60_000
  if (last && Date.now() - last < gapMs) {
    const waitMin = Math.ceil((gapMs - (Date.now() - last)) / 60_000)
    return { ok: false, msg: `距上次确认不足 ${s.minIntervalMin} 分钟，请约 ${waitMin} 分钟后再试` }
  }

  // 24h 内重复内容拦截（X 禁止重复发布相同内容）
  const queue = await getQueue()
  const dup = queue.some(
    (q) => q.id !== item.id && q.action === item.action && q.status === 'confirmed' &&
      q.text.trim() === item.text.trim() && Date.now() - q.time < 24 * 3600_000
  )
  if (dup) return { ok: false, msg: '该内容 24 小时内已确认过，禁止重复发送（平台重复内容规则）' }

  // 更新计数与队列
  const next: AutoState = {
    ...s,
    repliesToday: item.action === 'reply' ? { date: today(), count: used + 1 } : s.repliesToday,
    postsToday: item.action === 'post' ? { date: today(), count: used + 1 } : s.postsToday,
    dmsToday: item.action === 'dm' ? { date: today(), count: used + 1 } : s.dmsToday,
    lastReplyConfirm: item.action === 'reply' ? Date.now() : s.lastReplyConfirm,
    lastPostConfirm: item.action === 'post' ? Date.now() : s.lastPostConfirm,
    lastDmConfirm: item.action === 'dm' ? Date.now() : s.lastDmConfirm,
  }
  await saveAutoState(next)
  await set(QUEUE_KEY, queue.map((q) => (q.id === item.id ? { ...q, status: 'confirmed' as const } : q)))
  await appendAudit('confirm', `${item.action === 'reply' ? '回复' : '发布'}已人工确认：${item.text.slice(0, 40)}`)
  return { ok: true, msg: '已确认' }
}

export async function dismissItem(id: string): Promise<void> {
  const queue = await getQueue()
  await set(QUEUE_KEY, queue.map((q) => (q.id === id ? { ...q, status: 'dismissed' as const } : q)))
  await appendAudit('dismiss', `已忽略队列项 ${id}`)
}
