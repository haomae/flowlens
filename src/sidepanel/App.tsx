import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert, Badge, Button, Card, Dropdown, Empty, InputNumber, Popconfirm, Progress, Segmented,
  Space, Switch, Tabs, Tag, Typography, message,
} from 'antd'
import {
  CheckOutlined, CopyOutlined, DeleteOutlined, PauseCircleOutlined, PlayCircleOutlined,
  ReloadOutlined, SendOutlined, SettingOutlined, ThunderboltOutlined,
} from '@ant-design/icons'
import { DetectedPost, MONITOR_KEY, DETECTED_KEY, MONITOR_SCAN_KEY, COMMENT_PACE_KEY, getDetected, getIgnoredIds, postKey, updateDetected, clearDetected } from '../shared/monitor'
import { getAccountRules, saveAccountRules, normalizeHandle } from '../shared/accountRules'
import { Settings } from '../shared/types'
import { isSensitive, matchContentFilter } from '../shared/moderation'
import { detectLang, getReplyLangPrefs, isLangAllowed, LANG_LABEL } from '../shared/lang'
import { addReplyLog, getReplyLog, REPLY_LOG_KEY, ReplyLogEntry } from '../shared/replylog'
import { scanFollowing, unfollowUser } from '../shared/xapi'
import { addViolationLog } from '../shared/violationlog'
import { blockHandle } from '../shared/accountRules'
import {
  FollowBackSettings, DEFAULT_FOLLOWBACK, FOLLOWBACK_KEY,
  getFollowBackSettings, saveFollowBackSettings,
} from '../shared/followback'
import { RELATIONS_KEY, getRelationsState } from '../shared/relations'
import {
  CommentReplySettings, DEFAULT_COMMENT_SETTINGS, COMMENT_SETTINGS_KEY,
  getCommentReplySettings, saveCommentReplySettings,
} from '../shared/publish'
import {
  AutoState, DEFAULT_AUTO_STATE, QueueItem, AuditEntry,
  AUTO_STATE_KEY, QUEUE_KEY, AUDIT_KEY, AUTO_RUN_KEY, AUTO_RUN_RUNTIME_KEY,
  getAutoState, getQueue, getAudit, confirmItem, dismissItem, saveAutoState, appendAudit,
  AutoRunSettings, DEFAULT_AUTO_RUN_SETTINGS, AutoRunRuntime,
  getAutoRunSettings, patchAutoRunSettings, getAutoRunRuntime, autoActionWaitMs, inQuietRange,
  AUTO_STATUS_KEY, AutoStatusDetail,
  AUTO_CADENCE_KEY, AutoCadence, DEFAULT_CADENCE,
} from '../shared/automation'
import './sidepanel.css'

const TONE_NAME: Record<string, string> = { adaptive: '自适应', humor: '幽默', opinion: '观点' }

// 互动数据紧凑展示：1.2K / 3.4万
function formatCount(n?: number): string {
  const v = Number(n) || 0
  // 超过 100 亿视为解析异常，不展示假数据
  if (!Number.isFinite(v) || v < 0 || v > 1e10) return '—'
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(1)}亿`
  if (v >= 10_000) return `${(v / 10_000).toFixed(1)}万`
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`
  return String(v)
}

// 等待时长：45 秒 / 3 分 / 1 小时 5 分
function formatWait(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return `${sec} 秒`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分`
  return `${Math.floor(min / 60)} 小时 ${min % 60} 分`
}

const STATUS_META: Record<DetectedPost['status'], { label: string; color: string }> = {
  pending: { label: '待处理', color: 'gold' },
  drafted: { label: '已出稿', color: 'orange' },
  filled: { label: '已填入', color: 'blue' },
  sent: { label: '已评论', color: 'green' },
  done: { label: '已完成', color: 'green' },
  ignored: { label: '已忽略', color: 'default' },
  failed: { label: '失败', color: 'red' },
}

const EMPTY_RUNTIME: AutoRunRuntime = {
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
}

type TabKey = 'live' | 'queue' | 'auto' | 'relations' | 'logs'

function openOptions() { chrome.runtime.openOptionsPage() }

async function findXTab(): Promise<chrome.tabs.Tab | null> {
  const patterns = ['https://x.com/*', 'https://twitter.com/*']
  // 只选普通窗口，避免命中静默采集的 popup 窗口
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: 'normal', url: patterns })
  if (active[0]) return active[0]
  const any = await chrome.tabs.query({ windowType: 'normal', url: patterns })
  return any.find((t) => t.active) ?? any[0] ?? null
}

function sendTabMessage<T>(tabId: number, msg: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('页面执行超时（90 秒），请检查 x.com 是否在目标推文页、回复框是否可编辑')), 90_000)
    chrome.tabs.sendMessage(tabId, msg, (r: T) => {
      clearTimeout(timer)
      const err = chrome.runtime.lastError
      if (err) reject(new Error(err.message || '无法访问页面'))
      else resolve(r)
    })
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function pingBridge(tabId: number): Promise<boolean> {
  try {
    const r = await sendTabMessage<{ ok?: boolean }>(tabId, { type: 'XENV_PING' })
    return !!r?.ok
  } catch { return false }
}

// 确保 x.com 页面里的内容脚本可通信：只补注入，绝不自动刷新/跳转页面
// （页面里有草稿时 Chrome 会弹「重新加载此网站？」确认框，打断自动流程）
async function ensureBridge(tabId: number): Promise<boolean> {
  if (await pingBridge(tabId)) return true
  const file = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0]
  if (file) await chrome.scripting.executeScript({ target: { tabId }, files: [file] }).catch(() => {})
  for (let i = 0; i < 20; i++) {
    await sleep(300)
    if (await pingBridge(tabId)) return true
  }
  return false
}

async function runContentAction(
  kind: 'fill' | 'send',
  post: DetectedPost,
  text: string,
): Promise<{ ok?: boolean; error?: string; code?: string }> {
  const tab = await findXTab()
  if (!tab?.id) throw new Error('未找到 x.com 标签页，请先打开并停留在 x.com')
  const tabId = tab.id
  const msg = { type: kind === 'send' ? 'XENV_SEND_REPLY' : 'XENV_FILL_REPLY', postId: post.id, postUrl: post.url, postAuthor: post.author, text }
  try {
    return await sendTabMessage(tabId, msg)
  } catch {
    // 扩展重载/旧标签页没有消息桥：补注入、轮询探活，仍不行则刷新后重试
    const ok = await ensureBridge(tabId)
    if (!ok) throw new Error('x.com 页面脚本未就绪，请刷新页面后重试')
    return await sendTabMessage(tabId, msg)
  }
}

// 自动化页的通用行：左标签+说明，右控件
function AutoRow({ label, hint, children, last }: { label: string; hint?: string; children?: any; last?: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 0', borderBottom: last ? 'none' : '1px solid #f4f7fb' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12.5, color: '#0f172a', lineHeight: 1.4 }}>{label}</div>
        {hint && <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 1, lineHeight: 1.45 }}>{hint}</div>}
      </div>
      {children}
    </div>
  )
}
function AutoGroupTitle({ children, hint }: { children: any; hint?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, margin: '2px 0 4px' }}>
      <b style={{ fontSize: 12.5, fontWeight: 600, color: '#475569' }}>{children}</b>
      {hint && <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{hint}</span>}
    </div>
  )
}

// 实时流 / 队列卡片用的展示辅助
const AV_PALETTE = ['#4a9bf5', '#2e9e6b', '#d98324', '#8b5cf6', '#e5484d', '#0ea5e9']
function avColor(seed: string): string {
  let h = 0
  for (const c of String(seed || '')) h = (h * 31 + c.charCodeAt(0)) % 9973
  return AV_PALETTE[h % AV_PALETTE.length]
}
function relTime(ts: number): string {
  if (!ts) return '—'
  const d = Date.now() - ts
  if (d < 60_000) return '刚刚'
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`
  return `${Math.floor(d / 86_400_000)} 天前`
}
const STATUS_BADGE: Record<string, { bg: string; fg: string }> = {
  pending: { bg: '#fff4e5', fg: '#b45309' },
  drafted: { bg: '#e8f3ff', fg: '#1f6fd0' },
  filled: { bg: '#ecfdf3', fg: '#0b7a5f' },
  sent: { bg: '#e6f7f1', fg: '#0b7a5f' },
  ignored: { bg: '#f1f5f9', fg: '#64748b' },
  failed: { bg: '#feecec', fg: '#b91c1c' },
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('live')
  // 实时流子分类：全部 / 主动评论 / 自动回复（别人回复我、提及我）
  const [liveKind, setLiveKind] = useState<'all' | 'comment' | 'auto'>('all')
  const [monitorOn, setMonitorOn] = useState(false)
  const [posts, setPosts] = useState<DetectedPost[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [autoState, setAutoState] = useState<AutoState>(DEFAULT_AUTO_STATE)
  const [autoRun, setAutoRun] = useState<AutoRunSettings>(DEFAULT_AUTO_RUN_SETTINGS)
  const [commentSet, setCommentSet] = useState<CommentReplySettings>(DEFAULT_COMMENT_SETTINGS)
  const [cadence, setCadence] = useState<AutoCadence>(DEFAULT_CADENCE)
  const [runtime, setRuntime] = useState<AutoRunRuntime>(EMPTY_RUNTIME)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [usageToday, setUsageToday] = useState(0)
  const [busy, setBusy] = useState<Record<string, string>>({})
  const [lastUpdate, setLastUpdate] = useState(0)
  const [relUsers, setRelUsers] = useState<{ id: string; screenName: string; name: string; followers: number; verified: boolean }[]>([])
  const [relScanned, setRelScanned] = useState(0)
  const [relBusy, setRelBusy] = useState(false)
  const [relError, setRelError] = useState('')
  const [ufRunning, setUfRunning] = useState(false)
  const [ufDone, setUfDone] = useState(0)
  const [ufMax, setUfMax] = useState(30)
  const [ufInterval, setUfInterval] = useState(3)
  const [ufUnit, setUfUnit] = useState<'sec' | 'min'>('sec')
  const [ufDailyMax, setUfDailyMax] = useState(100)
  const [ufToday, setUfToday] = useState(0)
  const [ufNextAt, setUfNextAt] = useState(0)
  // 卡片内草稿折叠状态 / 队列子分类
  const [openDrafts, setOpenDrafts] = useState<Record<string, boolean>>({})
  const [queueSub, setQueueSub] = useState<'draft' | 'rule'>('draft')
  const ufStopRef = useRef(false)
  const [followBack, setFollowBack] = useState<FollowBackSettings>(DEFAULT_FOLLOWBACK)
  const [relations, setRelations] = useState<{ mutual: number; oneWay: number; unfollowed: number; at: number; scanning: boolean; followers: number; following: number; intervalMin: number } | null>(null)
  const [nowTs, setNowTs] = useState(Date.now())
  const [commentPace, setCommentPace] = useState<null | {
    postId?: string; author?: string; kind?: 'short' | 'long'; ms?: number; startedAt?: number; endsAt?: number
  }>(null)
  const [autoDetail, setAutoDetail] = useState<AutoStatusDetail | null>(null)
  const [unattended, setUnattended] = useState(false)
  const [replyLog, setReplyLog] = useState<ReplyLogEntry[]>([])
  const [messageApi, contextHolder] = message.useMessage()

  const notify = (m: string) => { messageApi.success(m) }
  const setBusyFor = (id: string, action: string | null) => {
    setBusy((prev) => {
      const next = { ...prev }
      if (action) next[id] = action
      else delete next[id]
      return next
    })
  }

  // 取关节奏配置 + 今日取关计数（本地持久化）
  useEffect(() => {
    chrome.storage.local.get(['unfollowDaily', 'unfollowConfig']).then((r) => {
      const d = r.unfollowDaily
      const today = new Date().toDateString()
      setUfToday(d?.date === today ? Number(d.count) || 0 : 0)
      const c = r.unfollowConfig
      if (c) {
        if (typeof c.max === 'number') setUfMax(c.max)
        if (typeof c.interval === 'number') setUfInterval(c.interval)
        if (c.unit === 'sec' || c.unit === 'min') setUfUnit(c.unit)
        if (typeof c.dailyMax === 'number') setUfDailyMax(c.dailyMax)
      }
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const load = () => getRelationsState().then((rs) => {
      setRelations({
        mutual: rs.stats?.mutual || 0,
        oneWay: rs.stats?.oneWay || 0,
        unfollowed: rs.unfollowed.length,
        at: rs.lastScanAt,
        scanning: rs.scanning,
        followers: rs.stats?.followers || 0,
        following: rs.stats?.following || 0,
        intervalMin: rs.intervalMin,
      })
    }).catch(() => {})
    load()
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[RELATIONS_KEY]) load()
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [])

  useEffect(() => {
    chrome.storage.local.get([MONITOR_KEY, DETECTED_KEY, MONITOR_SCAN_KEY, COMMENT_PACE_KEY, AUTO_STATUS_KEY, 'settings', 'usage', 'unattendedMode', 'notifScanDebug', AUTO_CADENCE_KEY]).then((r) => {
      setMonitorOn(r[MONITOR_KEY]?.enabled ?? false)
      setPosts(r[DETECTED_KEY] ?? [])
      setSettings(r.settings ?? null)
      if (r[MONITOR_SCAN_KEY]) setLastUpdate(r[MONITOR_SCAN_KEY])
      setCommentPace((r as any)[COMMENT_PACE_KEY] ?? null)
      setAutoDetail((r as any)[AUTO_STATUS_KEY] ?? null)
      setUnattended(!!(r as any).unattendedMode?.on)
      setCadence({ ...DEFAULT_CADENCE, ...((r as any)[AUTO_CADENCE_KEY] || {}) })
      if (r.usage?.date === new Date().toDateString()) setUsageToday(r.usage.count ?? 0)
    })
    Promise.all([getAutoState(), getAutoRunSettings(), getAutoRunRuntime(), getQueue(), getAudit(), getFollowBackSettings(), getReplyLog(), getCommentReplySettings()])
      .then(([s, run, rt, q, logs, fb, rl, cs]) => {
        setAutoState({ ...DEFAULT_AUTO_STATE, ...s })
        setAutoRun({ ...DEFAULT_AUTO_RUN_SETTINGS, ...run })
        setRuntime(rt)
        setQueue(q)
        setAudit(logs)
        setFollowBack(fb)
        setReplyLog(rl)
        setCommentSet({ ...DEFAULT_COMMENT_SETTINGS, ...cs })
      })

    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return
      if (changes[DETECTED_KEY]) {
        setPosts(changes[DETECTED_KEY].newValue ?? [])
        setLastUpdate(Date.now())
      }
      if (changes[MONITOR_KEY]) setMonitorOn(changes[MONITOR_KEY].newValue?.enabled ?? false)
      if (changes[MONITOR_SCAN_KEY]) setLastUpdate(Number(changes[MONITOR_SCAN_KEY].newValue) || 0)
      if (changes[COMMENT_PACE_KEY]) setCommentPace(changes[COMMENT_PACE_KEY].newValue ?? null)
      if (changes[AUTO_STATUS_KEY]) setAutoDetail(changes[AUTO_STATUS_KEY].newValue ?? null)
      if (changes.unattendedMode) setUnattended(!!changes.unattendedMode.newValue?.on)
      if (changes.settings) setSettings(changes.settings.newValue ?? null)
      if (changes[QUEUE_KEY]) setQueue(changes[QUEUE_KEY].newValue ?? [])
      if (changes[AUTO_STATE_KEY]) setAutoState({ ...DEFAULT_AUTO_STATE, ...(changes[AUTO_STATE_KEY].newValue ?? {}) })
      if (changes[AUTO_RUN_KEY]) setAutoRun({ ...DEFAULT_AUTO_RUN_SETTINGS, ...(changes[AUTO_RUN_KEY].newValue ?? {}) })
      if (changes[COMMENT_SETTINGS_KEY]) setCommentSet({ ...DEFAULT_COMMENT_SETTINGS, ...(changes[COMMENT_SETTINGS_KEY].newValue ?? {}) })
      if (changes[AUTO_CADENCE_KEY]) setCadence({ ...DEFAULT_CADENCE, ...(changes[AUTO_CADENCE_KEY].newValue ?? {}) })
      if (changes[AUTO_RUN_RUNTIME_KEY]) setRuntime({ ...EMPTY_RUNTIME, ...(changes[AUTO_RUN_RUNTIME_KEY].newValue ?? {}) })
      if (changes[AUDIT_KEY]) setAudit(changes[AUDIT_KEY].newValue ?? [])
      if (changes[FOLLOWBACK_KEY]) setFollowBack({ ...DEFAULT_FOLLOWBACK, ...(changes[FOLLOWBACK_KEY].newValue ?? {}) })
      if (changes[REPLY_LOG_KEY]) setReplyLog(changes[REPLY_LOG_KEY].newValue ?? [])
      if (changes.usage) {
        const u = changes.usage.newValue
        setUsageToday(u?.date === new Date().toDateString() ? (u.count ?? 0) : 0)
      }
      // 页面跳转详情页后完成填入/发送的结果回传
      const lr = changes.lastReplyResult?.newValue as { ok?: boolean; error?: string; postId?: string; type?: string } | undefined
      if (lr?.postId) {
        const isSend = lr.type === 'XENV_SEND_REPLY'
        if (lr.ok) {
          updateDetected(String(lr.postId), { status: isSend ? 'sent' : 'filled', lastActionAt: Date.now(), lastError: undefined })
          notify(isSend ? '已发送回复' : '已填入回复框')
        } else {
          updateDetected(String(lr.postId), { status: 'failed', lastError: lr.error || '执行失败', lastActionAt: Date.now() })
          messageApi.error(lr.error || '执行失败')
        }
        chrome.storage.local.remove('lastReplyResult').catch(() => {})
      }
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [])

  // 实时流顺序：按页面时间线原始顺序（不再做最热/最新排序）
  const sortedPosts = posts
  const pendingPosts = useMemo(() => sortedPosts.filter((p) => p.status === 'pending'), [sortedPosts])
  // 自动回复 = 别人回复我 / 提及我（source='comment'）；主动评论 = 时间线帖子
  const commentPosts = useMemo(() => sortedPosts.filter((p) => p.source === 'comment'), [sortedPosts])
  const livePosts = useMemo(
    () => (liveKind === 'all'
      ? sortedPosts
      : liveKind === 'comment'
        ? commentPosts
        : sortedPosts.filter((p) => p.source !== 'comment')),
    [sortedPosts, commentPosts, liveKind],
  )
  // 每个作者今天已评论次数（来自评论留底，包含自动与手动）
  const authorTodayCount = useMemo(() => {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const map = new Map<string, number>()
    for (const e of replyLog) {
      if (Number(e.at) < start.getTime()) continue
      const h = normalizeHandle(String(e.author || ''))
      if (!h) continue
      map.set(h, (map.get(h) || 0) + 1)
    }
    return map
  }, [replyLog])
  const draftPosts = useMemo(
    () => sortedPosts.filter((p) => p.status === 'drafted' || p.status === 'failed'),
    [sortedPosts],
  )
  const pendingQueue = useMemo(() => queue.filter((q) => q.status === 'pending'), [queue])
  const paused = autoState.paused
  const autoStatus = autoRun.enabled ? (paused ? '已暂停' : '运行中') : '未开启'
  // 顶部状态卡：工作时显示评论倒计时，空闲时显示当前状态
  const paceActive = !!commentPace && (commentPace.endsAt || 0) > nowTs
  const idleStatus = !monitorOn
    ? '监控未启动'
    : paused
      ? '自动运行已暂停'
      : !autoRun.enabled
        ? '自动运行已关闭'
        : '空闲 · 等待下一批 ≥300 流量帖子'
  // 后台自动引擎的实时状态（为什么空闲 / 正在做什么）
  const detailFresh = !!autoDetail && Date.now() - autoDetail.at < 2 * 60_000
  const detailPhase = detailFresh ? autoDetail!.phase : 'idle'
  const workingPhase = detailPhase === 'generating' || detailPhase === 'liking' || detailPhase === 'sending' || detailPhase === 'navigating'
  const phaseLabel = detailPhase === 'generating' ? '正在生成评论'
    : detailPhase === 'liking' ? '正在点赞'
      : detailPhase === 'sending' ? '正在发送评论'
        : detailPhase === 'navigating' ? '正在打开帖子'
          : ''
  const detailNextIn = detailFresh && autoDetail?.nextAt ? Math.max(0, Math.ceil((autoDetail.nextAt - nowTs) / 1000)) : 0
  // 节奏与安全：按当前设置计算下一次允许自动动作的时间，用于界面反馈
  const genWaitMs = autoActionWaitMs(runtime, autoRun, 'generate')
  const sendWaitMs = autoActionWaitMs(runtime, autoRun, 'send')
  const autoWaits = [genWaitMs, sendWaitMs].filter((w) => w > 0)
  const nextAutoAt = autoRun.enabled && !paused && autoWaits.length ? nowTs + Math.min(...autoWaits) : 0
  const inQuietNow = inQuietRange(new Date(nowTs), autoRun.quietStart, autoRun.quietEnd)
  // 节奏可视化：自动回复扫描间隔、主动评论间隔均来自「自动化」配置
  const replyGapMs = Math.max(30, Number(autoRun.replyScanGapSec) || 120) * 1000
  const proactiveGapMs = Math.max(30, Number(autoRun.proactiveGapSec) || 180) * 1000
  const replyScanIn = commentSet.enabled ? Math.max(0, replyGapMs - (nowTs - cadence.lastNotifScanAt)) : 0
  const proactiveIn = Math.max(0, proactiveGapMs - (nowTs - cadence.lastProactiveAt))
  // 关注关系实时监控倒计时
  const relNextAt = relations?.at ? relations.at + Math.max(1, relations.intervalMin || 10) * 60_000 : 0
  const fmtCountdown = (ms: number) => {
    const s = Math.max(0, Math.ceil(ms / 1000))
    const m = Math.floor(s / 60)
    return m > 0 ? `${m}:${String(s % 60).padStart(2, '0')}` : `${s} 秒`
  }
  const pendingReplyCount = posts.filter((p) => p.source === 'comment' && (p.status === 'pending' || p.status === 'drafted')).length
  const pendingCommentCount = posts.filter((p) => p.source !== 'comment' && p.status === 'pending').length
  const currentKind = detailFresh ? autoDetail?.kind : undefined
  // 下次自动检测时间 = 上次检测 + 检测间隔
  const followBackNextAt = followBack.lastCheckAt
    ? followBack.lastCheckAt + Math.max(1, followBack.intervalMin) * 60_000
    : 0

  // 实时时钟：每秒跳动，保证时间/倒计时一直走、不“卡住”
  useEffect(() => {
    const t = window.setInterval(() => setNowTs(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])

  // 兜底看门狗：已开启但超过预计检测时间仍无更新（如后台被挂起）就主动触发一次，保证不中断
  const lastKickRef = useRef(0)
  useEffect(() => {
    if (!followBack.enabled || !followBackNextAt) return
    if (followBack.cooldownUntil && nowTs < followBack.cooldownUntil) return
    if (nowTs > followBackNextAt + 15_000 && nowTs - lastKickRef.current > 60_000) {
      lastKickRef.current = nowTs
      chrome.runtime.sendMessage({ type: 'FOLLOWBACK_RUN_NOW' }, () => { void chrome.runtime.lastError })
    }
  }, [nowTs, followBack.enabled, followBackNextAt, followBack.cooldownUntil])

  // 手动触发一次实时采集（页面加载时会自动采集，这里仅用于启动监控/手动）
  const triggerLiveRefresh = async (silent = false) => {
    try {
      const tab = await findXTab()
      if (!tab?.id) {
        if (!silent) messageApi.error('请先打开并停留在 x.com 页面')
        return
      }
      let ok = await pingBridge(tab.id)
      if (!ok) {
        const file = chrome.runtime.getManifest()?.content_scripts?.[0]?.js?.[0]
        if (file) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] }).catch(() => {})
        for (let i = 0; i < 10 && !ok; i++) {
          await sleep(300)
          ok = await pingBridge(tab.id)
        }
      }
      if (!ok) {
        if (!silent) messageApi.error('x.com 页面脚本未就绪，请刷新页面后重试')
        return
      }
      const r = await sendTabMessage<{ ok?: boolean }>(tab.id, { type: 'XENV_LIVE_REFRESH' })
      if (r?.ok) {
        if (!silent) notify('已刷新实时流')
      } else if (!silent) {
        messageApi.error('刷新实时流失败，请重试')
      }
    } catch (e: any) {
      if (!silent) messageApi.error(e?.message || '刷新实时流失败')
    }
  }

  const toggleMonitor = async () => {
    const next = !monitorOn
    setMonitorOn(next)
    await chrome.storage.local.set({ [MONITOR_KEY]: { enabled: next } })
    if (next) {
      notify('监控已开启，正在刷新实时流')
      triggerLiveRefresh(true)
    } else {
      notify('监控已停止')
    }
  }

  const togglePause = async () => {
    const next = !paused
    const nextState = { ...autoState, paused: next }
    setAutoState(nextState)
    await saveAutoState(nextState)
    if (next) {
      // 暂停：记住暂停前 monitor 状态，然后把监控也停掉，实现"总开关"效果
      await chrome.storage.local.set({
        autoPauseMeta: { monitorOn, at: Date.now() },
        [MONITOR_KEY]: { enabled: false },
      })
      setMonitorOn(false)
      await appendAudit('paused', '用户一键暂停：自动执行 + 实时监控已全部停止')
      notify('已一键暂停，所有自动化 + 实时监控已停止')
    } else {
      // 恢复：还原暂停前的 monitor 状态（如果暂停前本来是开的）
      const meta = (await chrome.storage.local.get('autoPauseMeta')).autoPauseMeta as { monitorOn?: boolean } | undefined
      const prevMonitorOn = !!meta?.monitorOn
      if (prevMonitorOn) {
        await chrome.storage.local.set({ [MONITOR_KEY]: { enabled: true } })
        setMonitorOn(true)
      }
      await chrome.storage.local.remove('autoPauseMeta')
      await appendAudit('resumed', `用户恢复自动执行${prevMonitorOn ? '，实时监控已同步恢复' : ''}`)
      notify(prevMonitorOn ? '已恢复自动执行与实时监控' : '已恢复自动执行')
    }
  }

  // 直连扫描非互关 + 半自动批量取关（带间隔/上限/手动停止）
  const scanNonFollowers = async () => {
    if (relBusy || ufRunning) return
    setRelBusy(true); setRelError(''); setRelScanned(0)
    try {
      const res = await scanFollowing({ onProgress: (n) => setRelScanned(n) })
      const list = res.users
        .filter((u) => !u.followedBy)
        .sort((a, b) => b.followers - a.followers)
        .map((u) => ({ id: u.id, screenName: u.screenName, name: u.name, followers: u.followers, verified: u.verified }))
      setRelUsers(list)
      if (res.stopped) setRelError(`扫描提前结束：${res.stopped}`)
      notify(`扫描完成：非互关 ${list.length} 位`)
    } catch (e: any) {
      setRelError(e?.message || '扫描失败，请确认已登录 x.com')
    } finally {
      setRelBusy(false)
    }
  }
  const saveUfConfig = (patch: Partial<{ max: number; interval: number; unit: 'sec' | 'min'; dailyMax: number }>) => {
    chrome.storage.local.set({
      unfollowConfig: { max: ufMax, interval: ufInterval, unit: ufUnit, dailyMax: ufDailyMax, ...patch },
    }).catch(() => {})
  }
  const startUnfollow = async () => {
    if (ufRunning || !relUsers.length) return
    // 读最新计数，跨天自动归零
    const store = await chrome.storage.local.get('unfollowDaily').catch(() => ({} as Record<string, any>))
    const todayStr = new Date().toDateString()
    const todayCount = store?.unfollowDaily?.date === todayStr ? Number(store.unfollowDaily.count) || 0 : 0
    setUfToday(todayCount)
    const intervalMs = (ufUnit === 'min' ? Math.max(1, ufInterval) * 60_000 : Math.max(1, ufInterval) * 1000)
    const dailyLeft = ufDailyMax > 0 ? Math.max(0, ufDailyMax - todayCount) : Number.POSITIVE_INFINITY
    const cap = Math.min(Math.max(1, ufMax), relUsers.length, dailyLeft)
    if (cap <= 0) {
      notify(ufDailyMax > 0 ? `今日取关已达上限（${ufDailyMax} 位）` : '没有可取消关注的用户')
      return
    }
    const per = ufUnit === 'min' ? `${Math.max(1, ufInterval)} 分钟` : `${Math.max(1, ufInterval)} 秒`
    const minutes = Math.round((cap * intervalMs) / 60_000)
    if (!confirm(`将取消关注 ${cap} 位非互关用户\n间隔：每 ${per} 一位\n今日已取关 ${todayCount} 位${ufDailyMax > 0 ? `（上限 ${ufDailyMax}）` : ''}\n预计耗时约 ${minutes >= 1 ? minutes + ' 分钟' : Math.round(cap * intervalMs / 1000) + ' 秒'}\n确定开始？`)) return

    ufStopRef.current = false
    setUfRunning(true); setUfDone(0); setRelError('')
    let done = 0
    let today = todayCount
    const removed = new Set<string>()
    try {
      for (const u of relUsers.slice(0, cap)) {
        if (ufStopRef.current) break
        try {
          await unfollowUser(u.id)
          done++; today++
          removed.add(u.id)
          setUfDone(done)
          setUfToday(today)
          chrome.storage.local.set({ unfollowDaily: { date: new Date().toDateString(), count: today } }).catch(() => {})
          await appendAudit('auto-unfollow', `取消关注 @${u.screenName}`)
        } catch (e: any) {
          if (e?.message === '429_RATE_LIMIT') { setRelError('触发 X 限流（429），已停止，请稍后再试'); break }
          setRelError(`取关 @${u.screenName} 失败：${e?.message || ''}`)
          break
        }
        if (ufStopRef.current) break
        // 到下一次取关的等待（面板显示倒计时）
        const wait = intervalMs + Math.random() * 800
        setUfNextAt(Date.now() + wait)
        await sleep(wait)
        setUfNextAt(0)
      }
      if (removed.size) setRelUsers((prev) => prev.filter((x) => !removed.has(x.id)))
      notify(`已取关 ${done} 位`)
    } finally {
      setUfNextAt(0)
      setUfRunning(false)
    }
  }

  const patchAuto = async (patch: Partial<AutoRunSettings>) => {
    // 打开任一自动动作子开关时自动启用总开关，避免「设置了节奏与安全却不执行」
    const enableMaster = patch.enabled === undefined
      && (patch.autoGenerate === true || patch.autoFill === true || patch.autoSend === true)
    const next = await patchAutoRunSettings(enableMaster ? { ...patch, enabled: true } : patch)
    setAutoRun(next)
    if (patch.enabled !== undefined) notify(patch.enabled ? '自动运行已开启' : '自动运行已关闭')
    else if (enableMaster) notify('已同步开启「自动运行总开关」')
    if (patch.autoSend !== undefined && patch.autoSend) messageApi.warning('自动发送已开启：存在账号风险，请谨慎使用')
  }

  const patchComment = async (patch: Partial<CommentReplySettings>) => {
    const next = { ...commentSet, ...patch }
    setCommentSet(next)
    await saveCommentReplySettings(next)
    if (patch.enabled !== undefined) notify(patch.enabled ? '评论自动回复已开启' : '评论自动回复已关闭')
  }

  const triggerFollowBackNow = () => {
    // 不带 manual：开启开关时也遵守静默时段与检测间隔
    chrome.runtime.sendMessage({ type: 'FOLLOWBACK_RUN_NOW' }, () => { void chrome.runtime.lastError })
  }

  const patchFollowBack = async (patch: Partial<FollowBackSettings>) => {
    const next = await saveFollowBackSettings(patch)
    setFollowBack(next)
    if (patch.enabled !== undefined) {
      notify(patch.enabled ? '已开启自动回关蓝V：后台将持续实时检测' : '已关闭自动回关蓝V')
      // 开启后立即跑一次，之后由后台按间隔自动检测，无需手动点击
      if (patch.enabled) triggerFollowBackNow()
    }
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制')
    } catch {
      messageApi.error('复制失败，请手动选择复制')
    }
  }

  const firstDraft = (p: DetectedPost) => p.drafts?.[0]?.text?.trim() ?? ''

  // 忽略过即永久跳过：生成/填入/发送前统一校验
  const assertNotIgnored = async (post: DetectedPost) => {
    const ids = await getIgnoredIds()
    if (ids.includes(postKey(post.id))) throw new Error('该帖已忽略，不会再评论')
  }
  // 回复语言占比校验：占比为 0 的语言不评论
  const assertLangAllowed = async (post: DetectedPost) => {
    const prefs = await getReplyLangPrefs()
    const lang = post.lang ?? detectLang(post.text)
    if (!isLangAllowed(lang, prefs)) {
      throw new Error(`该帖语言为「${LANG_LABEL[lang]}」，不在回复语言占比配置中`)
    }
  }

  const generateDraft = async (post: DetectedPost) => {
    if (busy[post.id]) return
    setBusyFor(post.id, 'generate')
    try {
      await assertNotIgnored(post)
      await assertLangAllowed(post)
      if (!settings?.apiKey) throw new Error('请先在设置中心配置 API Key')
      if (isSensitive(post.text)) {
        const hit = matchContentFilter(post.text)
        addViolationLog({
          postId: String(post.id), url: post.url, author: post.author, text: post.text,
          label: hit?.label || '违规内容', ruleId: hit?.id, src: 'sidepanel-manual',
        }).catch(() => {})
        if (post.author) blockHandle(post.author).catch(() => {})
        throw new Error(`该内容命中「${hit?.label || '违规内容'}」，已记录并拉黑账号`)
      }
      const res: { type?: string; replies?: { tone: string; text: string }[] | null; error?: string } | undefined =
        await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage(
            {
              type: 'GENERATE_REPLIES',
              kind: post.source === 'comment' ? 'comment' : undefined,
              context: {
                authorHandle: '@' + post.author,
                text: post.text,
                thread: post.thread ?? [],
                isReply: post.isReply,
                inReplyTo: post.inReplyTo,
                quoted: post.quoted,
              },
            },
            (r: { type?: string; replies?: { tone: string; text: string }[] | null; error?: string }) => {
              if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message))
              else resolve(r)
            },
          )
        })
      if (!res?.replies?.length) throw new Error(res?.error || '生成失败')
      const voice = settings.voices?.[settings.activeVoiceIndex]
      await updateDetected(post.id, {
        status: 'drafted',
        drafts: res.replies,
        voiceName: voice?.name,
        lastActionAt: Date.now(),
        lastError: undefined,
      })
      notify('草稿已生成')
    } catch (e: any) {
      messageApi.error(e?.message || '生成失败')
    } finally {
      setBusyFor(post.id, null)
    }
  }

  const fillPost = async (post: DetectedPost) => {
    const text = firstDraft(post)
    if (!text) { messageApi.warning('请先生成草稿'); return }
    if (busy[post.id]) return
    setBusyFor(post.id, 'fill')
    try {
      await assertNotIgnored(post)
      await assertLangAllowed(post)
      const r = await runContentAction('fill', post, text)
      if (r?.code === 'NAVIGATING') { messageApi.info('目标推文不在当前页，已跳转详情页并继续填入'); return }
      if (!r?.ok) throw new Error(r?.error || '填入失败')
      await updateDetected(post.id, { status: 'filled', lastActionAt: Date.now(), lastError: undefined })
      notify('已填入当前页面回复框')
    } catch (e: any) {
      messageApi.error(e?.message || '填入失败')
    } finally {
      setBusyFor(post.id, null)
    }
  }

  const sendPost = async (post: DetectedPost) => {
    const text = firstDraft(post)
    if (!text) { messageApi.warning('请先生成草稿'); return }
    if (busy[post.id]) return
    setBusyFor(post.id, 'send')
    try {
      await assertNotIgnored(post)
      await assertLangAllowed(post)
      const r = await runContentAction('send', post, text)
      if (r?.code === 'NAVIGATING') { messageApi.info('目标推文不在当前页，已跳转详情页并继续发送'); return }
      if (!r?.ok) throw new Error(r?.error || '发送失败')
      await updateDetected(post.id, { status: 'sent', lastActionAt: Date.now(), lastError: undefined })
      // 手动发送不计入自动执行的每日/每小时额度，仅写入日志用于统计
      await appendAudit('manual-send', `手动发送回复：@${post.author}`)
      await addReplyLog({
        postId: post.id,
        url: post.url,
        author: post.author,
        postText: post.text,
        replyText: text,
        kind: 'manual',
        tone: post.drafts?.[0]?.tone,
        voiceName: post.voiceName,
        lang: post.lang ?? detectLang(post.text),
        views: post.views,
      }).catch(() => {})
      notify('已发送回复')
    } catch (e: any) {
      messageApi.error(e?.message || '发送失败')
    } finally {
      setBusyFor(post.id, null)
    }
  }

  const ignorePost = async (post: DetectedPost) => {
    await updateDetected(post.id, { status: 'ignored', lastActionAt: Date.now(), skipReason: '手动忽略' })
    notify('已忽略')
  }

  // 账号黑名单：该账号以后的帖子都不评论
  const blockAuthor = async (post: DetectedPost) => {
    const handle = normalizeHandle(post.author || '')
    if (!handle) return
    const rules = await getAccountRules()
    if (!rules.blockedHandles.includes(handle)) {
      await saveAccountRules({ ...rules, blockedHandles: [...rules.blockedHandles, handle] })
    }
    const all = await getDetected()
    for (const x of all) {
      if (normalizeHandle(x.author || '') !== handle) continue
      if (x.status !== 'pending' && x.status !== 'drafted') continue
      await updateDetected(x.id, { status: 'ignored', lastActionAt: Date.now(), skipReason: '账号黑名单' })
    }
    notify(`已把 @${handle} 加入黑名单，以后不再评论`)
  }

  const actQueue = async (item: QueueItem, kind: 'confirm' | 'dismiss') => {
    if (kind === 'dismiss') {
      await dismissItem(item.id)
      notify('已忽略')
      return
    }
    const r = await confirmItem(item)
    if (!r.ok) { messageApi.warning(r.msg); return }
    await navigator.clipboard.writeText(item.text).catch(() => {})
    const target = item.action === 'reply'
      ? item.url ?? 'https://x.com/home'
      : item.action === 'dm'
        ? item.url ?? 'https://x.com/messages'
        : 'https://x.com/intent/post?text=' + encodeURIComponent(item.text)
    chrome.tabs.create({ url: target })
    notify(item.action === 'reply' ? '已复制回复，请打开原帖手动粘贴发送'
      : item.action === 'dm' ? '已复制私信回复，请在会话中手动粘贴发送'
        : '已打开发布框，请检查后手动点击发送')
  }

  const renderPostCard = (p: DetectedPost, mode: 'live' | 'draft') => {
    const meta = STATUS_META[p.status] ?? { label: p.status, color: 'default' }
    const text = firstDraft(p)
    const badge = STATUS_BADGE[p.status] ?? { bg: '#f1f5f9', fg: '#64748b' }
    const todayCount = authorTodayCount.get(normalizeHandle(p.author || '')) || 0
    const cap = Math.max(1, Number(autoRun.maxPerAuthorPerDay) || 2)
    const draftsOpen = !!openDrafts[p.id]
    const moreItems = [
      ...(mode === 'draft' ? [{ key: 'regen', label: '重新生成草稿' }] : []),
      { key: 'copy', label: '复制草稿', disabled: !text },
      { key: 'ignore', label: '忽略' },
      { key: 'block', label: '不评论该账号' },
      { key: 'open', label: '打开原帖' },
    ]
    return (
      <div className="feed-card" key={p.id}>
        <div className="fc-head">
          <span className="fc-av" style={{ background: avColor(p.author || '') }}>
            {(p.author || '?').slice(0, 1).toUpperCase()}
          </span>
          <div className="fc-who">
            <div className="fc-name">
              @{p.author || '未知作者'}
              {p.authorVerified && <span style={{ color: '#1d9bf0', marginLeft: 3, fontSize: 11 }}>✓</span>}
            </div>
            <div className="fc-time">{relTime(p.time)}</div>
          </div>
          <span className="fc-badge" style={{ background: badge.bg, color: badge.fg }}>
            {p.status === 'ignored' && p.skipReason ? `跳过` : meta.label}
          </span>
        </div>

        <div className="fc-meta">
          <span>{formatCount(p.views)} 浏览</span>
          <span className="sep">·</span>
          <span>{p.replies ?? 0} 评论</span>
          <span className="sep">·</span>
          <span>{LANG_LABEL[p.lang ?? detectLang(p.text)]}</span>
          {p.source === 'comment' && (<><span className="sep">·</span><span style={{ color: '#7c3aed' }}>自动回复</span></>)}
          {p.spamFlag && (<><span className="sep">·</span><span className="danger">{p.accountLabel || '垃圾/受限账号'}</span></>)}
          {mode === 'live' && p.source !== 'comment' && (
            <><span className="sep">·</span><span className={todayCount >= cap ? 'danger' : ''}>今日已评论 {todayCount}{todayCount >= cap ? ` / ${cap}` : ''}</span></>
          )}
          {p.skipReason && p.status !== 'sent' && (<><span className="sep">·</span><span className="warn">跳过：{p.skipReason}</span></>)}
        </div>

        <Typography.Paragraph
          className="fc-text"
          style={{ marginBottom: 0 }}
          ellipsis={{ rows: 3, expandable: true, symbol: '展开' }}
        >
          {p.text}
        </Typography.Paragraph>

        {p.drafts?.length ? (
          <div className="fc-drafts">
            <div
              className={`fc-drafts-head ${draftsOpen ? 'open' : ''}`}
              onClick={() => setOpenDrafts((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
            >
              <span className="arrow">▶</span>
              <span>{p.drafts.length} 条草稿</span>
              <span style={{ marginLeft: 'auto', color: '#94a3b8', fontSize: 10.5 }}>{draftsOpen ? '收起' : '展开'}</span>
            </div>
            {draftsOpen && (
              <div className="fc-drafts-body">
                {p.drafts.map((d, i) => (
                  <div className="draft-row" key={i} title="点击复制该草稿" onClick={() => copyText(d.text)}>
                    <Tag color="gold" style={{ marginInlineEnd: 0 }}>{TONE_NAME[d.tone] ?? d.tone}</Tag>
                    <span className="draft-text">{d.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {p.lastError ? <div className="error-line">上次失败：{p.lastError}</div> : null}

        <div className="fc-actions">
          {mode === 'live' ? (
            <Button
              size="small" type="primary" ghost icon={<ThunderboltOutlined />}
              disabled={p.status === 'ignored'} loading={busy[p.id] === 'generate'}
              onClick={() => generateDraft(p)}
            >
              {p.drafts?.length ? '重新生成' : '生成草稿'}
            </Button>
          ) : (
            <Button
              size="small" type="primary" icon={<CheckOutlined />}
              disabled={!text || p.status === 'ignored'} loading={busy[p.id] === 'fill'}
              onClick={() => fillPost(p)}
            >
              确认并填入
            </Button>
          )}
          {mode === 'live' && (
            <Button
              size="small" icon={<CheckOutlined />}
              disabled={!text || p.status === 'ignored'} loading={busy[p.id] === 'fill'}
              onClick={() => fillPost(p)}
            >
              填入
            </Button>
          )}
          <Popconfirm
            title="自动发布这条回复？"
            description="自动发送存在账号风险，请确认内容与目标账号无误。"
            okText="确认发送" cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => sendPost(p)}
          >
            <Button
              size="small" type="text" danger icon={<SendOutlined />}
              disabled={!text || p.status === 'ignored'} loading={busy[p.id] === 'send'}
            />
          </Popconfirm>
          <span className="spacer" />
          <Dropdown
            trigger={['click']}
            menu={{
              items: moreItems,
              onClick: ({ key }) => {
                if (key === 'regen') generateDraft(p)
                else if (key === 'copy') copyText(text)
                else if (key === 'ignore') ignorePost(p)
                else if (key === 'block') blockAuthor(p)
                else if (key === 'open') window.open(p.url, '_blank')
              },
            }}
          >
            <button className="fc-more" title="更多操作">⋯</button>
          </Dropdown>
        </div>
      </div>
    )
  }

  return (
    <div className="app">
      {contextHolder}

      <header className="top">
        <div className="brand-row">
          <span className="brand-title">FlowLens 控制台</span>
          <a className="gh-btn" href="https://github.com/haomae/flowlens" target="_blank" rel="noreferrer" title="GitHub 开源仓库">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>
          </a>
          <Button size="small" type="text" icon={<SettingOutlined />} onClick={openOptions} />
        </div>
        <div className={`comment-pace${(paceActive || workingPhase) ? '' : ' is-idle'}`}>
          <div className="comment-pace-head">
            <span className="pace-dot" />
            <strong>
              {paceActive
                ? `${currentKind === 'reply' ? '正在自动回复' : '正在评论'}${commentPace?.author ? ` @${String(commentPace.author).replace(/^@/, '')}` : ''}`
                : workingPhase
                  ? `${currentKind === 'reply' ? '自动回复 · ' : currentKind === 'comment' ? '主动评论 · ' : ''}${phaseLabel}${autoDetail?.postAuthor ? ` @${String(autoDetail.postAuthor).replace(/^@/, '')}` : ''}`
                  : '当前状态'}
            </strong>
            {unattended && !paceActive && (
              <span className="unattended-chip">无人值守</span>
            )}
            {paceActive
              ? <span className="pace-remain">{Math.max(0, Math.ceil(((commentPace?.endsAt || 0) - nowTs) / 1000))}s</span>
              : workingPhase
                ? <span className="pace-state">进行中</span>
                : detailFresh && autoDetail!.phase === 'waiting' && detailNextIn > 0
                  ? <span className="pace-remain">{detailNextIn}s</span>
                  : <span className="pace-state">{idleStatus}</span>}
          </div>
          {paceActive ? (
            <>
              <Progress
                percent={Math.min(100, Math.max(0, Math.round((1 - ((commentPace?.endsAt || 0) - nowTs) / Math.max(1, commentPace?.ms || 1)) * 100)))}
                showInfo={false}
                size="small"
                strokeColor={{ from: '#22c55e', to: '#15803d' }}
              />
              <div className="comment-pace-sub">
                {commentPace?.kind === 'long' ? '长内容阅读停留中' : '短内容阅读停留中'} · 结束后自动写入评论，每次只处理一条
              </div>
            </>
          ) : (
            <>
              {workingPhase && (
                <Progress percent={100} status="active" showInfo={false} size="small" strokeColor="#22c55e" />
              )}
              <div className="comment-pace-sub">
                {workingPhase
                  ? (autoDetail?.reason || '正在处理中…')
                  : detailFresh
                    ? `${autoDetail!.reason}${detailNextIn > 0 ? ` · ${detailNextIn}s 后继续` : ''}`
                    : (monitorOn && autoRun.enabled && !paused
                      ? '自动检测中：有新帖且流量 ≥300 时会开始评论'
                      : '开启监控与自动运行后，会在这里显示评论进度与倒计时')}
              </div>
            </>
          )}
          {/* 全部任务可视化：当前在做什么 + 两条节奏的排队情况 */}
          <div className="pace-chips">
            {paceActive || workingPhase ? (
              <span className={`pace-chip ${currentKind === 'reply' ? 'is-reply' : 'is-comment'}`}>
                {currentKind === 'reply' ? '自动回复进行中' : '主动评论进行中'}
              </span>
            ) : (
              <span className="pace-chip is-idle">串行执行 · 一次只处理一条</span>
            )}
            <span className={`pace-chip ${commentSet.enabled ? 'is-reply' : ''}`}>
              自动回复 {commentSet.enabled ? `待 ${pendingReplyCount} · 下次扫描 ${formatWait(replyScanIn)}` : '已关闭'}
            </span>
            <span className={`pace-chip ${autoRun.enabled && proactiveIn === 0 ? 'is-comment' : ''}`}>
              主动评论 待 {pendingCommentCount} · {autoRun.enabled ? `下轮 ${formatWait(proactiveIn)}` : '已关闭'}
            </span>
            {inQuietNow && <span className="pace-chip is-warn">静默时段</span>}
            {paused && <span className="pace-chip is-warn">已暂停</span>}
          </div>
        </div>
        <div className="status-grid">
          <div className="status-cell">
            <span className="status-label">监控</span>
            <div className="status-line">
              <Badge status={monitorOn ? 'processing' : 'default'} text={monitorOn ? '监控中' : '未启动'} />
              <Button size="small" type="link" onClick={toggleMonitor}>{monitorOn ? '停止' : '启动'}</Button>
            </div>
          </div>
          <div className="status-cell">
            <span className="status-label">自动运行</span>
            <div className="status-line">
              <span className="status-value">{autoStatus}</span>
              <Tag color={paused ? 'red' : autoRun.enabled ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
                {autoRun.autoSend ? '含自动发送' : autoRun.enabled ? '半自动' : '关闭'}
              </Tag>
            </div>
          </div>
          <div className="status-cell">
            <span className="status-label">今日已生成</span>
            <span className="status-value">
              {usageToday} 条{settings?.dailyLimit ? ` / ${settings.dailyLimit}` : ''}
            </span>
          </div>
          <div className="status-cell">
            <span className="status-label">今日已发送</span>
            <span className="status-value">{runtime.sentToday} 条</span>
          </div>
        </div>
        <div className="top-actions">
          <Button
            block
            size="small"
            type={paused ? 'primary' : 'default'}
            danger={!paused}
            icon={paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
            onClick={togglePause}
          >
            {paused ? '恢复自动运行' : '一键暂停'}
          </Button>
        </div>
      </header>

      <main className="main">
        <Tabs
          size="small"
          activeKey={tab}
          onChange={(k) => setTab(k as TabKey)}
          items={[
            {
              key: 'live',
              label: `实时流${pendingPosts.length ? ` ${pendingPosts.length}` : ''}`,
              children: (
                <>
                  <div className="feed-status">
                    <span className={`feed-dot ${monitorOn ? 'on' : ''}`} />
                    <span className="st">{monitorOn ? '实时检测中' : '监控未启动'}</span>
                    <span className="tm">{lastUpdate ? `${relTime(lastUpdate)}更新` : '等待数据'}</span>
                  </div>
                  <div className="chip-row">
                    {[
                      { k: 'all', label: '全部', n: sortedPosts.length },
                      { k: 'auto', label: '主动评论', n: sortedPosts.length - commentPosts.length },
                      { k: 'comment', label: '自动回复', n: commentPosts.length },
                    ].map((it) => (
                      <button
                        key={it.k}
                        className={`chip ${liveKind === it.k ? 'on' : ''}`}
                        onClick={() => setLiveKind(it.k as 'all' | 'comment' | 'auto')}
                      >
                        {it.label} <b>{it.n}</b>
                      </button>
                    ))}
                  </div>
                  {livePosts.length === 0 ? (
                    <div className="feed-empty">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M3 17l5-6 4 4 4-6 5 8" /><path d="M3 21h18" /></svg>
                      <div className="t">{!monitorOn ? '监控未启动' : liveKind === 'comment' ? '暂无自动回复' : '正在采集当前页面推文'}</div>
                      <div className="d">
                        {!monitorOn
                          ? '点击顶部「启动」开始检测，采集到的新帖会按流量从高到低排列'
                          : liveKind === 'comment'
                            ? '开启「自动化」里的评论自动回复后，别人回复/提及你会出现在这里'
                            : '最多采集 50 条，按浏览量排序，流量 ≥300 的帖子会优先进入评论队列'}
                      </div>
                    </div>
                  ) : (
                    <div className="card-list">{livePosts.map((p) => renderPostCard(p, 'live'))}</div>
                  )}
                </>
              ),
            },
            {
              key: 'queue',
              label: `队列${pendingQueue.length + draftPosts.length ? ` ${pendingQueue.length + draftPosts.length}` : ''}`,
              children: (
                <>
                  <div className="chip-row">
                    <button className={`chip ${queueSub === 'draft' ? 'on' : ''}`} onClick={() => setQueueSub('draft')}>
                      草稿待确认 <b>{draftPosts.length}</b>
                    </button>
                    <button className={`chip ${queueSub === 'rule' ? 'on' : ''}`} onClick={() => setQueueSub('rule')}>
                      规则命中 <b>{pendingQueue.length}</b>
                    </button>
                  </div>

                  {queueSub === 'draft' ? (
                    draftPosts.length === 0 ? (
                      <div className="feed-empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M4 5h16M4 12h10M4 19h7" /></svg>
                        <div className="t">暂无 AI 草稿</div>
                        <div className="d">在「实时流」里点「生成草稿」，生成的回复会先进入这里等待确认</div>
                      </div>
                    ) : (
                      <div className="card-list">{draftPosts.map((p) => renderPostCard(p, 'draft'))}</div>
                    )
                  ) : (
                    pendingQueue.length === 0 ? (
                      <div className="feed-empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>
                        <div className="t">没有待确认的自动化内容</div>
                        <div className="d">规则命中后的回复会先进入这里，确认后才会执行</div>
                      </div>
                    ) : (
                      <div className="card-list">
                        {pendingQueue.map((q) => (
                          <div className="feed-card" key={q.id}>
                            <div className="fc-head">
                              <span className="fc-av" style={{ background: avColor(q.author || '') }}>
                                {(q.author || '?').slice(0, 1).toUpperCase()}
                              </span>
                              <div className="fc-who">
                                <div className="fc-name">@{q.author || '未知作者'}</div>
                                <div className="fc-time">{relTime(q.time)}</div>
                              </div>
                              <span className="fc-badge" style={{
                                background: q.action === 'reply' ? '#e8f3ff' : q.action === 'dm' ? '#f3e8ff' : '#ecfdf3',
                                color: q.action === 'reply' ? '#1f6fd0' : q.action === 'dm' ? '#7c3aed' : '#0b7a5f',
                              }}>
                                {q.action === 'reply' ? '回复' : q.action === 'dm' ? '私信' : '发布'}
                              </span>
                            </div>
                            {q.keyword && (
                              <div className="fc-meta">
                                <span className="warn">命中「{q.keyword}」</span>
                              </div>
                            )}
                            <Typography.Paragraph
                              className="fc-text" style={{ marginBottom: 0 }}
                              ellipsis={{ rows: 3, expandable: true, symbol: '展开' }}
                            >
                              {q.text}
                            </Typography.Paragraph>
                            <div className="fc-actions">
                              <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => actQueue(q, 'confirm')}>
                                确认
                              </Button>
                              <Button size="small" icon={<CopyOutlined />} onClick={() => copyText(q.text)}>复制</Button>
                              <Button size="small" type="text" onClick={() => actQueue(q, 'dismiss')}>忽略</Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  )}
                </>
              ),
            },
            {
              key: 'auto',
              label: '自动化',
              children: (
                <div className="auto-section">
                  {/* 运行状态卡：三态 + 今日计数 + 下次动作倒计时 + 一键暂停 */}
                  <div style={{
                    background: '#fff', border: '1px solid #e8eef7', borderRadius: 12,
                    boxShadow: '0 1px 2px rgba(15,23,42,.05)', padding: '14px 14px 12px',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        width: 8, height: 8, borderRadius: '50%', flex: 'none',
                        background: paused ? '#d98324' : !autoRun.enabled ? '#cbd5e1' : inQuietNow ? '#94a3b8' : '#2e9e6b',
                        boxShadow: !paused && autoRun.enabled && !inQuietNow ? '0 0 0 3px rgba(46,158,107,.16)' : 'none',
                      }} />
                      <span style={{ fontSize: 18, fontWeight: 650, letterSpacing: '-.01em' }}>
                        {paused ? '已暂停' : !autoRun.enabled ? '已关闭' : inQuietNow ? '静默中' : '运行中'}
                      </span>
                      <span style={{ marginLeft: 'auto', fontSize: 10.5, color: '#94a3b8', fontVariantNumeric: 'tabular-nums' }}>
                        今日发送 {runtime.sentToday}{autoRun.maxPerDay > 0 ? `/${autoRun.maxPerDay}` : ''}
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#475569', marginTop: 4, lineHeight: 1.6 }}>
                      {paused
                        ? '所有自动动作已停止，恢复后按原节奏继续。'
                        : !autoRun.enabled
                          ? '总开关未开启，打开任一能力开关后自动生效。'
                          : inQuietNow
                            ? `静默时段 ${autoRun.quietStart}:00–${autoRun.quietEnd}:00 内不执行任何自动动作。`
                            : detailFresh && autoDetail?.phase && autoDetail.phase !== 'idle'
                              ? `${autoDetail.phase === 'generating' ? '生成中' : autoDetail.phase === 'sending' ? '发送中' : autoDetail.phase === 'liking' ? '点赞中' : autoDetail.phase === 'navigating' ? '跳转中' : '等待中'}${autoDetail.reason ? ` · ${autoDetail.reason}` : ''}`
                              : '等待下一轮检测。'}
                      {autoRun.enabled && !paused && !inQuietNow && nextAutoAt > 0 && (
                        <span style={{ color: '#2563eb' }}> · 距下次动作 {formatWait(nextAutoAt - nowTs)}</span>
                      )}
                    </div>
                    <div style={{ marginTop: 10 }}>
                      <Progress
                        percent={autoRun.maxPerDay > 0 ? Math.min(100, Math.round((runtime.sentToday / autoRun.maxPerDay) * 100)) : 0}
                        showInfo={false} size="small"
                        strokeColor={paused ? '#d98324' : '#4a9bf5'}
                      />
                      <div style={{ display: 'flex', gap: 12, marginTop: 4, fontSize: 10.5, color: '#8a94a6', fontVariantNumeric: 'tabular-nums' }}>
                        <span>生成 {runtime.generatedToday}</span>
                        <span>填入 {runtime.filledToday}</span>
                        <span>发送 {runtime.sentToday}</span>
                        <span style={{ marginLeft: 'auto' }}>
                          本小时 {runtime.genStamps.length + runtime.sendStamps.length + runtime.fillStamps.length}/{autoRun.maxPerHour}
                        </span>
                      </div>
                    </div>
                    <Button
                      block size="small" style={{ marginTop: 10 }}
                      danger={!paused} type={paused ? 'primary' : 'default'} onClick={togglePause}
                    >
                      {paused ? '恢复运行' : '立即暂停'}
                    </Button>
                  </div>

                  {/* 能力开关 */}
                  <Card size="small" className="settings-card" style={{ marginTop: 12 }}>
                    <AutoGroupTitle hint="总开关关闭时子开关不执行">能力开关</AutoGroupTitle>
                    <AutoRow label="自动运行总开关" hint="由后台引擎驱动，侧边栏关闭也会继续">
                      <Switch checked={autoRun.enabled} onChange={(v) => patchAuto({ enabled: v })} />
                    </AutoRow>
                    <AutoRow label="自动生成" hint="检测到新帖后调用 AI 生成回复草稿">
                      <Switch checked={autoRun.autoGenerate} onChange={(v) => patchAuto({ autoGenerate: v })} />
                    </AutoRow>
                    <AutoRow label="自动填入" hint="把草稿填入当前标签页回复框，不点击发送">
                      <Switch checked={autoRun.autoFill} onChange={(v) => patchAuto({ autoFill: v })} />
                    </AutoRow>
                    <AutoRow label="自动发送" hint="高风险：自动点击发送按钮，默认关闭" last>
                      <Popconfirm
                        title="确认开启自动发送？"
                        description="建议先设置每日上限、最小间隔并避开静默时段。"
                        okText="开启" cancelText="取消"
                        onConfirm={() => patchAuto({ autoSend: true })}
                      >
                        <Switch
                          checked={autoRun.autoSend}
                          onChange={(v) => { if (!v) patchAuto({ autoSend: false }) }}
                        />
                      </Popconfirm>
                    </AutoRow>
                    {autoRun.autoSend && (
                      <div style={{ marginTop: 8, fontSize: 10.5, color: '#b91c1c', lineHeight: 1.6 }}>
                        自动发送已开启，请确认今日上限与间隔设置合理。
                      </div>
                    )}
                    {!monitorOn && (
                      <div style={{ marginTop: 6, fontSize: 10.5, color: '#b45309', lineHeight: 1.6 }}>
                        页面监控未开启，x.com 时间线的新帖子不会被自动处理。
                      </div>
                    )}
                  </Card>

                  {/* 节奏与限额 */}
                  <Card size="small" className="settings-card" style={{ marginTop: 12 }}>
                    <AutoGroupTitle hint="超出限制自动跳过">节奏与限额</AutoGroupTitle>
                    <AutoRow label="每小时动作上限">
                      <InputNumber size="small" min={1} max={60} value={autoRun.maxPerHour}
                        onChange={(v) => { if (typeof v === 'number') patchAuto({ maxPerHour: v }) }} />
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>次</span>
                    </AutoRow>
                    <AutoRow label="生成间隔" hint="两次生成之间的最小间隔">
                      <InputNumber size="small" min={10} max={3600} step={10} value={autoRun.minIntervalSec}
                        onChange={(v) => { if (typeof v === 'number') patchAuto({ minIntervalSec: v }) }} />
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>秒</span>
                    </AutoRow>
                    <AutoRow label="发布间隔" hint="上一条发布完成后等待多久发下一条">
                      <InputNumber size="small" min={1} max={300} value={autoRun.publishGapSec}
                        onChange={(v) => { if (typeof v === 'number') patchAuto({ publishGapSec: v }) }} />
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>秒</span>
                    </AutoRow>
                    <AutoRow label="每日发送上限" hint="0 = 不限制">
                      <InputNumber size="small" min={0} value={autoRun.maxPerDay}
                        onChange={(v) => { if (typeof v === 'number') patchAuto({ maxPerDay: Math.max(0, Math.round(v)) }) }} />
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>条</span>
                    </AutoRow>
                    <AutoRow label="同一作者每日上限" hint="避免同一用户被反复刷到">
                      <InputNumber size="small" min={1} max={20} value={autoRun.maxPerAuthorPerDay}
                        onChange={(v) => { if (typeof v === 'number') patchAuto({ maxPerAuthorPerDay: v }) }} />
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>条</span>
                    </AutoRow>
                    <AutoRow label="正文过短跳过" hint="0 = 关闭，图文帖不受限">
                      <InputNumber size="small" min={0} max={50} value={autoRun.minTextLen}
                        onChange={(v) => { if (typeof v === 'number') patchAuto({ minTextLen: v }) }} />
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>字</span>
                    </AutoRow>
                    <AutoRow label="静默时段" hint="期间不执行任何自动动作">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <InputNumber size="small" style={{ width: 56 }} min={0} max={23} value={autoRun.quietStart}
                          onChange={(v) => { if (typeof v === 'number') patchAuto({ quietStart: v }) }} />
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>–</span>
                        <InputNumber size="small" style={{ width: 56 }} min={0} max={24} value={autoRun.quietEnd}
                          onChange={(v) => { if (typeof v === 'number') patchAuto({ quietEnd: v }) }} />
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>点</span>
                      </div>
                    </AutoRow>
                    <AutoRow label="图片 AI 识别" hint="图文帖先识别图片再评论，失败自动跳过" last>
                      <Switch size="small" checked={autoRun.imageVision !== false} onChange={(v) => patchAuto({ imageVision: v })} />
                    </AutoRow>
                  </Card>

                  {/* 高级：默认收起 */}
                  <details style={{ marginTop: 12 }}>
                    <summary style={{
                      cursor: 'pointer', fontSize: 12, fontWeight: 600, color: '#475569',
                      padding: '9px 12px', background: '#f8fafc', border: '1px solid #eef2f7', borderRadius: 10,
                    }}>
                      高级设置（评论、刷新、防休眠）
                    </summary>
                    <Card size="small" className="settings-card" style={{ marginTop: 8 }}>
                      <AutoRow label="评论自动回复" hint="别人回复/提及我时自动回复，与主动评论串行执行">
                        <Switch size="small" checked={commentSet.enabled} onChange={(v) => patchComment({ enabled: v })} />
                      </AutoRow>
                      <AutoRow label="自动回复扫描间隔">
                        <InputNumber size="small" min={30} max={86400} step={30} value={autoRun.replyScanGapSec}
                          onChange={(v) => { if (typeof v === 'number') patchAuto({ replyScanGapSec: v }) }} />
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>秒</span>
                      </AutoRow>
                      <AutoRow label="主动评论间隔" hint="没有待处理回复时切换主动评论">
                        <InputNumber size="small" min={30} max={86400} step={30} value={autoRun.proactiveGapSec}
                          onChange={(v) => { if (typeof v === 'number') patchAuto({ proactiveGapSec: v }) }} />
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>秒</span>
                      </AutoRow>
                      <AutoRow label="评论完自动刷新" hint="无帖可评论时刷新页面获取新帖">
                        <InputNumber size="small" min={10} max={3600} step={10} value={autoRun.refreshGapSec}
                          onChange={(v) => { if (typeof v === 'number') patchAuto({ refreshGapSec: v }) }} />
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>秒</span>
                      </AutoRow>
                      <AutoRow label="评论前先点赞" hint="点赞成功再等 3 秒评论；失败不阻塞">
                        <Switch size="small" checked={!!autoRun.autoLike} onChange={(v) => patchAuto({ autoLike: v })} />
                      </AutoRow>
                      <AutoRow label="保持屏幕不休眠" hint="需保持 x.com 标签页在前台" last>
                        <Switch size="small" checked={!!autoRun.keepAwake} onChange={(v) => patchAuto({ keepAwake: v })} />
                      </AutoRow>
                    </Card>
                  </details>

                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    <Button size="small" block icon={<SettingOutlined />} onClick={openOptions}>规则与模型设置</Button>
                  </div>
                </div>
              ),
            },
            {
              key: 'relations',
              label: '关注关系',
              children: (
                <div className="auto-section">
                  <Card size="small" className="settings-card" style={{ marginBottom: 12 }}>
                    <div style={{ marginBottom: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 14, fontWeight: 650 }}>关注关系</span>
                        <Badge
                          status={!followBack.enabled ? 'default' : (followBack.cooldownUntil > nowTs ? 'warning' : 'processing')}
                          text={!followBack.enabled ? '回关未开启' : (followBack.cooldownUntil > nowTs ? '限流冷却' : '实时回关中')}
                        />
                        <span className="muted" style={{ marginLeft: 'auto', fontSize: 11 }}>
                          {relations?.at ? `扫描 ${new Date(relations.at).toLocaleTimeString('zh-CN', { hour12: false })}` : '未扫描'}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, marginTop: 6 }}>
                        <span style={{ fontSize: 22, fontWeight: 680, fontVariantNumeric: 'tabular-nums', letterSpacing: '-.01em' }}>
                          {relations?.followers ?? '—'}
                        </span>
                        <span className="muted" style={{ fontSize: 11.5 }}>粉丝</span>
                        <span style={{ fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: '#475569' }}>
                          {relations?.following ?? '—'}
                        </span>
                        <span className="muted" style={{ fontSize: 11.5 }}>关注</span>
                        {relations?.following ? (
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            互关率 {Math.round(((relations?.mutual ?? 0) / relations.following) * 100)}%
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                      {[
                        { k: '互关', v: relations?.mutual ?? 0, c: '#0b7a5f', focus: 'overview' },
                        { k: '单向关注', v: relations?.oneWay ?? 0, c: '#b45309', focus: 'oneway' },
                        { k: '被取关', v: relations?.unfollowed ?? 0, c: '#e11d48', focus: 'unfollowed' },
                        { k: '待回关', v: followBack.lastFound || 0, c: '#475569', focus: 'blue' },
                      ].map((it) => (
                        <div
                          key={it.k}
                          role="button"
                          title={`在选项页查看${it.k}`}
                          onClick={() => {
                            try {
                              chrome.tabs.create({ url: chrome.runtime.getURL(`src/options/index.html?focus=${it.focus}#account`) })
                            } catch { /* noop */ }
                          }}
                          style={{
                            background: '#f8fafc', border: '1px solid #eef2f7', borderRadius: 10, padding: '8px 9px',
                            cursor: 'pointer', transition: 'background .15s, border-color .15s',
                          }}
                          onMouseEnter={(e) => { e.currentTarget.style.background = '#f1f5f9'; e.currentTarget.style.borderColor = '#e2e8f0' }}
                          onMouseLeave={(e) => { e.currentTarget.style.background = '#f8fafc'; e.currentTarget.style.borderColor = '#eef2f7' }}
                        >
                          <div style={{ fontSize: 17, fontWeight: 660, color: it.c, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>
                            {relations?.scanning && it.k !== '待回关' ? '…' : it.v}
                          </div>
                          <div style={{ fontSize: 10.5, color: '#8a94a6', marginTop: 1 }}>{it.k} ›</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                      <Button size="small" type="primary" ghost loading={!!relations?.scanning}
                        onClick={async () => {
                          try {
                            await chrome.runtime.sendMessage({ type: 'RELATIONS_SCAN', force: true })
                            notify('已开始扫描关注列表')
                          } catch { notify('扫描失败，请确认已登录 x.com') }
                        }}>
                        {relations?.scanning ? '扫描中' : '立即扫描'}
                      </Button>
                      <span className="muted" style={{ fontSize: 11, lineHeight: 1.5 }}>
                        {relations?.scanning
                          ? '正在扫描关注列表…'
                          : relNextAt > 0
                            ? `实时监控 · 下次对比 ${new Date(relNextAt).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)}（剩 ${fmtCountdown(relNextAt - nowTs)}）`
                            : `实时监控 · 每 ${relations?.intervalMin || 10} 分钟自动对比`}
                      </span>
                    </div>
                    <div className="auto-row" style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #f1f5f9' }}>
                      <div className="auto-row-main">
                        <div className="auto-row-title">自动回关蓝V</div>
                        <div className="auto-row-desc">蓝V 且我没关注的人自动回关；触发 429 自动停止。</div>
                      </div>
                      <Switch checked={followBack.enabled} onChange={(v) => patchFollowBack({ enabled: v })} />
                    </div>
                    <div style={{ marginTop: 12, border: '1px solid #eef2f7', borderRadius: 12, background: '#fcfdff', overflow: 'hidden' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', borderBottom: '1px solid #f1f5f9' }}>
                        {[
                          { k: '待回关', v: followBack.lastFound, c: '#2563eb' },
                          { k: '上次回关', v: followBack.lastFollowed, c: '#0b7a5f' },
                          { k: '累计回关', v: followBack.followedTotal, c: '#0f172a' },
                        ].map((it, i) => (
                          <div key={it.k} style={{ padding: '10px 12px', borderRight: i < 2 ? '1px solid #f1f5f9' : 'none' }}>
                            <div style={{ fontSize: 16, fontWeight: 660, color: it.c, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>{it.v}</div>
                            <div style={{ fontSize: 10.5, color: '#8a94a6', marginTop: 1 }}>{it.k}</div>
                          </div>
                        ))}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, padding: '10px 12px' }}>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span style={{ fontSize: 10.5, color: '#8a94a6' }}>检测间隔（分钟）</span>
                          <InputNumber size="small" style={{ width: '100%' }} min={1} max={120} value={followBack.intervalMin}
                            onChange={(v) => { if (typeof v === 'number') patchFollowBack({ intervalMin: v }) }} />
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span style={{ fontSize: 10.5, color: '#8a94a6' }}>每次最多（位）</span>
                          <InputNumber size="small" style={{ width: '100%' }} min={1} max={200} value={followBack.maxPerRun}
                            onChange={(v) => { if (typeof v === 'number') patchFollowBack({ maxPerRun: v }) }} />
                        </label>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span style={{ fontSize: 10.5, color: '#8a94a6' }}>回关间隔（秒）</span>
                          <InputNumber size="small" style={{ width: '100%' }} min={1} max={120} value={followBack.minWaitSec}
                            onChange={(v) => { if (typeof v === 'number') patchFollowBack({ minWaitSec: v }) }} />
                        </label>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '8px 12px', borderTop: '1px solid #f1f5f9', background: '#f8fafc', fontSize: 10.5, color: '#8a94a6' }}>
                        <span style={{
                          width: 6, height: 6, borderRadius: '50%', flex: 'none',
                          background: !followBack.enabled ? '#cbd5e1' : (followBack.cooldownUntil > nowTs ? '#f59e0b' : '#10a37f'),
                        }} />
                        <span>上次检测 {followBack.lastCheckAt ? new Date(followBack.lastCheckAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}</span>
                        {followBack.enabled && followBack.cooldownUntil > nowTs
                          ? <span style={{ color: '#b45309' }}>· 限流冷却至 {new Date(followBack.cooldownUntil).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                          : followBack.enabled && followBackNextAt > 0
                            ? <span>· {nowTs >= followBackNextAt ? '检测中…' : `下次 ${fmtCountdown(followBackNextAt - nowTs)} 后`}</span>
                            : null}
                      </div>
                    </div>
                    {followBack.lastError && (
                      <div style={{ marginTop: 6, fontSize: 12, color: '#e5484d', wordBreak: 'break-word' }}>
                        上次异常：{followBack.lastError}
                      </div>
                    )}
                    <div style={{ marginTop: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                        <span style={{ fontSize: 11.5, fontWeight: 600, color: '#475569' }}>运行日志</span>
                        <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{followBack.log.length} 条</span>
                      </div>
                      {followBack.log.length === 0 ? (
                        <div style={{ fontSize: 11.5, color: '#94a3b8', padding: '12px 0' }}>
                          {followBack.enabled ? '等待首次检测…' : '开启开关后自动开始检测，无需手动点按'}
                        </div>
                      ) : (
                        <div style={{ maxHeight: 210, overflow: 'auto', border: '1px solid #eef2f7', borderRadius: 10, background: '#fff' }}>
                          {followBack.log.map((l, i) => (
                            <div key={`${l.at}-${i}`} style={{ display: 'flex', gap: 8, padding: '7px 10px', borderBottom: i === followBack.log.length - 1 ? 'none' : '1px solid #f6f9fd', fontSize: 11.5, lineHeight: 1.5 }}>
                              <span style={{
                                width: 6, height: 6, borderRadius: 3, marginTop: 5, flex: 'none',
                                background: l.level === 'success' ? '#2e9e6b' : l.level === 'error' ? '#e5484d' : '#cbd5e1',
                              }} />
                              <span style={{ color: '#94a3b8', fontVariantNumeric: 'tabular-nums', flex: 'none' }}>
                                {l.at ? new Date(l.at).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}
                              </span>
                              <span style={{ color: l.level === 'success' ? '#0b7a5f' : l.level === 'error' ? '#b91c1c' : '#475569', wordBreak: 'break-word' }}>
                                {l.text}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </Card>
                  <Alert
                    type="warning"
                    showIcon
                    message="批量取关有账号风险"
                    description="默认手动触发，带间隔与上限；触发 429 自动停止。请自行评估后使用。"
                  />
                  <Card size="small" className="settings-card">
                    <div className="auto-row-main" style={{ marginBottom: 8 }}>
                      <div className="auto-row-title">直连扫描（非互关）</div>
                      <div className="auto-row-desc">读取你的关注列表，用对方是否回关来判断。</div>
                    </div>
                    <Space wrap>
                      <Button size="small" type="primary" loading={relBusy} disabled={ufRunning} onClick={scanNonFollowers}>
                        扫描非互关
                      </Button>
                      {relScanned > 0 && <span className="muted">已扫描 {relScanned}</span>}
                    </Space>
                    {relError && <Alert style={{ marginTop: 8 }} type="error" showIcon message={relError} />}
                    {relUsers.length > 0 && (
                      <>
                        <div style={{ marginTop: 10, border: '1px solid #eef2f7', borderRadius: 12, background: '#fcfdff', overflow: 'hidden' }}>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, padding: '10px 12px' }}>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span style={{ fontSize: 10.5, color: '#8a94a6' }}>每次数量（位）</span>
                              <InputNumber size="small" style={{ width: '100%' }} min={1} max={500} value={ufMax}
                                onChange={(v) => { if (typeof v === 'number') { setUfMax(v); saveUfConfig({ max: v }) } }} />
                            </label>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span style={{ fontSize: 10.5, color: '#8a94a6' }}>取关间隔</span>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <InputNumber size="small" style={{ flex: 1, minWidth: 0 }} min={1} max={ufUnit === 'min' ? 120 : 600} value={ufInterval}
                                  onChange={(v) => { if (typeof v === 'number') { setUfInterval(v); saveUfConfig({ interval: v }) } }} />
                                <Segmented size="small" value={ufUnit} options={[{ label: '秒', value: 'sec' }, { label: '分', value: 'min' }]}
                                  onChange={(v) => { const u = v as 'sec' | 'min'; setUfUnit(u); saveUfConfig({ unit: u }) }} />
                              </div>
                            </div>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span style={{ fontSize: 10.5, color: '#8a94a6' }}>每日上限（0=不限）</span>
                              <InputNumber size="small" style={{ width: '100%' }} min={0} max={500} value={ufDailyMax}
                                onChange={(v) => { if (typeof v === 'number') { setUfDailyMax(v); saveUfConfig({ dailyMax: v }) } }} />
                            </label>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '8px 12px', borderTop: '1px solid #f1f5f9', background: '#f8fafc', fontSize: 10.5, color: '#8a94a6' }}>
                            <span>今日已取关 <b style={{ color: '#475569' }}>{ufToday}</b>{ufDailyMax > 0 ? ` / ${ufDailyMax}` : ''}</span>
                            <span>·</span>
                            <span>待处理 {relUsers.length} 位</span>
                            {ufRunning && ufNextAt > nowTs && (
                              <span style={{ color: '#2563eb' }}>· 下一次 {fmtCountdown(ufNextAt - nowTs)}</span>
                            )}
                            {ufRunning && ufNextAt <= nowTs && <span style={{ color: '#2563eb' }}>· 正在取关…</span>}
                          </div>
                        </div>
                        <Space wrap style={{ marginTop: 8 }}>
                          <Button size="small" danger loading={ufRunning} onClick={startUnfollow}>
                            开始取关（{Math.min(ufMax, relUsers.length, ufDailyMax > 0 ? Math.max(0, ufDailyMax - ufToday) : Number.MAX_SAFE_INTEGER)}）
                          </Button>
                          <Button size="small" disabled={!ufRunning} onClick={() => { ufStopRef.current = true }}>
                            停止
                          </Button>
                          <span className="muted">
                            {ufDone > 0 ? `本次已取关 ${ufDone} 位` : '扫描结果按粉丝数从多到少处理'}
                          </span>
                        </Space>
                        {ufRunning && (
                          <Progress
                            percent={Math.round((ufDone / Math.max(1, Math.min(ufMax, relUsers.length))) * 100)}
                            size="small" showInfo={false} style={{ marginTop: 6 }}
                          />
                        )}
                        <div style={{ marginTop: 10, maxHeight: 260, overflow: 'auto', borderTop: '1px solid #eaf2fd' }}>
                          {relUsers.slice(0, 60).map((u) => (
                            <div key={u.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 2px', borderBottom: '1px solid #f2f7fe' }}>
                              <div style={{ flex: 1, minWidth: 0, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                @{u.screenName}{u.name ? ` · ${u.name}` : ''} · {u.followers.toLocaleString()} 粉丝
                              </div>
                              <a href={`https://x.com/${u.screenName}`} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>打开</a>
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </Card>
                </div>
              ),
            },
            {
              key: 'logs',
              label: '记录',
              children: audit.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无审计日志" />
              ) : (
                <div className="audit-list">
                  {audit.slice(0, 60).map((a, i) => (
                    <div className="audit-row" key={`${a.time}-${i}`}>
                      <span className="audit-time">{new Date(a.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                      <div className="audit-body">
                        <Tag>{a.event}</Tag>
                        <div className="audit-detail">{a.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ),
            },
          ]}
        />
      </main>

      <footer className="footer">
        <Button size="small" icon={<SettingOutlined />} onClick={openOptions}>设置中心</Button>
        <Popconfirm
          title="重载扩展以加载最新代码？"
          description="会强制重建后台 Service Worker 与所有页面，侧边栏会短暂关闭。"
          okText="重载"
          cancelText="取消"
          onConfirm={() => chrome.runtime.reload()}
        >
          <Button size="small" icon={<ReloadOutlined />}>重载扩展</Button>
        </Popconfirm>
        <Popconfirm
          title="清空全部检测记录？"
          okText="清空"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          onConfirm={async () => { await clearDetected(); notify('已清空') }}
        >
          <Button size="small" danger icon={<DeleteOutlined />}>清空</Button>
        </Popconfirm>
      </footer>
    </div>
  )
}
