import { useEffect, useMemo, useRef, useState } from 'react'
import { Tag, Tabs } from 'antd'
import {
  ACCOUNT_KEY, AccountAnalysis, AccountData, SelfTweet,
  analyzeAccount, clearAccountData, getAccountData, normalizeAccount,
  getCreatorGoals, saveCreatorGoals, evaluateCreatorGoals, DEFAULT_CREATOR_GOALS,
  CreatorGoals, setAccountHandle, saveAccountData,
} from '../shared/account'
import { scanBlueFollowers, followUser, fetchOwnProfileDirect, fetchProfileCountsViaHtml, fetchProfileV11, fetchProfileCountsRelay, countFollowersExact } from '../shared/xapi'
import { RELATIONS_KEY, RelationsState, DEFAULT_RELATIONS, getRelationsState } from '../shared/relations'
import {
  FOLLOWBACK_KEY, FollowBackSettings, DEFAULT_FOLLOWBACK, getFollowBackSettings,
} from '../shared/followback'
import { getSettings } from '../shared/storage'
import { collectAccountDirect } from '../shared/collect'
import { generatePosts, GeneratedPost } from '../shared/ai'
import { formatCompact } from '../shared/viral'
import { LineAreaChart, BarChart, DonutChart, HBarList, Sparkline } from '../shared/ui/charts'

const ACCENT = '#4a9bf5'
const PING_KEY = 'accountPing'
const RATE_ADVICE: Record<string, string> = {
  点赞率: '共鸣型内容，保持鲜明态度与易传播的金句',
  转发率: '传播型内容，多做总结、清单与强观点输出',
  回复率: '互动型内容，多用提问和开放结尾引导讨论',
  收藏率: '干货型内容，多给可复用的方法与清单',
}

function openTab(url: string) {
  chrome.tabs.create({ url })
}
function copy(text: string) {
  navigator.clipboard.writeText(text).catch(() => {})
}
function rate(p: SelfTweet): string {
  if (!p.views) return '0%'
  const e = p.likes + p.retweets + p.replies + p.bookmarks
  return `${((e / p.views) * 100).toFixed(1)}%`
}
function fmtDate(s: string | number): string {
  const t = typeof s === 'number' ? s : Date.parse(s)
  return Number.isNaN(t) ? String(s) : new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}
function accountAge(createdAt: string): string {
  const t = Date.parse(createdAt)
  if (Number.isNaN(t)) return '—'
  const days = Math.floor((Date.now() - t) / 86_400_000)
  if (days < 30) return `${days} 天`
  if (days < 365) return `${Math.floor(days / 30)} 个月`
  return `${(days / 365).toFixed(1)} 年`
}
// 相对时间：被取关记录里展示「2 天前」这种可读信息
function relAgo(ts: number): string {
  const d = Date.now() - ts
  if (!ts) return '—'
  if (d < 60_000) return '刚刚'
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时前`
  return `${Math.floor(d / 86_400_000)} 天前`
}
// 头像占位：按 handle 稳定取色
const AV_COLORS = ['#4a9bf5', '#2e9e6b', '#d98324', '#8b5cf6', '#e5484d', '#0ea5e9']
function avStyle(seed: string): { background: string } {
  let h = 0
  for (const c of String(seed || '')) h = (h * 31 + c.charCodeAt(0)) % 9973
  return { background: AV_COLORS[h % AV_COLORS.length] }
}
function Kpi({ label, value, foot, spark, sparkColor }: {
  label: string; value: string; foot?: string; spark?: number[]; sparkColor?: string
}) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {(foot || (spark && spark.length > 1)) && (
        <div className="stat-foot">
          {foot && <span>{foot}</span>}
          {spark && spark.length > 1 && (
            <span style={{ marginLeft: 'auto', display: 'inline-flex' }}>
              <Sparkline values={spark} color={sparkColor} width={60} height={20} />
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export function AccountCabin({ notify }: { notify: (m: string) => void }) {
  // 悬浮窗点击「单向关注 / 被取关 / 待回关蓝V」跳转过来时，用 ?focus= 定位到对应模块
  const focusParam = new URLSearchParams(location.search).get('focus') || ''
  const [acctTab, setAcctTab] = useState(focusParam ? 'relations' : 'overview')
  const [relFilter, setRelFilter] = useState<'all' | 'blue'>('all')
  const [relQuery, setRelQuery] = useState('')
  const [data, setData] = useState<AccountData | null>(null)
  const [ping, setPing] = useState<{ at: number; handle?: string } | null>(null)
  const [range, setRange] = useState<0 | 7 | 30 | 90>(0)
  const [boardMetric, setBoardMetric] = useState<'views' | 'engagement' | 'velocity' | 'bookmarks'>('views')
  const [ideas, setIdeas] = useState<GeneratedPost[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [goals, setGoals] = useState<CreatorGoals>(DEFAULT_CREATOR_GOALS)
  const [goalsDraft, setGoalsDraft] = useState<CreatorGoals>(DEFAULT_CREATOR_GOALS)
  const [handleInput, setHandleInput] = useState('')
  const [relState, setRelState] = useState<RelationsState>(DEFAULT_RELATIONS)
  const [fbSettings, setFbSettings] = useState<FollowBackSettings>(DEFAULT_FOLLOWBACK)
  const [blueScanning, setBlueScanning] = useState(false)
  const [blueProgress, setBlueProgress] = useState(0)
  const [blueUsers, setBlueUsers] = useState<{ id: string; screenName: string; name: string; followers: number }[]>([])
  const [blueRunning, setBlueRunning] = useState(false)
  const [blueDone, setBlueDone] = useState(0)
  const [blueMax, setBlueMax] = useState(20)
  const [blueInterval, setBlueInterval] = useState(4)
  const blueStopRef = useRef(false)
  const [collecting, setCollecting] = useState(false)
  const [collectMsg, setCollectMsg] = useState('')
  const collectingRef = useRef(false)

  // 跨页定位：等标签渲染完成后滚动到目标卡片并高亮一下
  useEffect(() => {
    if (!focusParam) return
    let tries = 0
    const tick = () => {
      const el = document.getElementById(`rel-${focusParam}`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.style.transition = 'box-shadow .35s ease'
        el.style.boxShadow = '0 0 0 3px rgba(74,155,245,.35)'
        window.setTimeout(() => { el.style.boxShadow = '' }, 1800)
        return
      }
      if (tries++ < 12) window.setTimeout(tick, 250)
    }
    const t = window.setTimeout(tick, 300)
    return () => window.clearTimeout(t)
  }, [focusParam])

  useEffect(() => {
    getAccountData().then(setData)
    getCreatorGoals().then((g) => { setGoals(g); setGoalsDraft(g) })
    chrome.storage.local.get(PING_KEY).then((r) => setPing(r[PING_KEY] || null))
    // 关注关系：与 x.com 悬浮窗共用同一份存储，保证两边数字实时一致
    getRelationsState().then(setRelState).catch(() => {})
    getFollowBackSettings().then(setFbSettings).catch(() => {})
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return
      if (changes[ACCOUNT_KEY]) setData(normalizeAccount(changes[ACCOUNT_KEY].newValue))
      if (changes[PING_KEY]) setPing(changes[PING_KEY].newValue || null)
      if (changes[RELATIONS_KEY]) setRelState({ ...DEFAULT_RELATIONS, ...(changes[RELATIONS_KEY].newValue || {}) })
      if (changes[FOLLOWBACK_KEY]) setFbSettings({ ...DEFAULT_FOLLOWBACK, ...(changes[FOLLOWBACK_KEY].newValue || {}) })
    }
    chrome.storage.onChanged.addListener(onChange)
    const timer = setInterval(() => {
      getAccountData().then((d) => setData((prev) => (prev && prev.updatedAt === d.updatedAt ? prev : d)))
      chrome.storage.local.get(PING_KEY).then((r) => setPing(r[PING_KEY] || null))
    }, 5000)

    // 数据缺失 / 过期时，直接用直连方式采一次（学自 UnfollowX：接口直连，不弹窗）
    const autoCollect = setTimeout(async () => {
      try {
        const [d, r] = await Promise.all([
          getAccountData(),
          chrome.storage.local.get('acctAutoCollectAt'),
        ])
        const lastAuto = Number(r.acctAutoCollectAt) || 0
        const stale = !d.updatedAt || Date.now() - d.updatedAt > 10 * 60_000
        if (stale && Date.now() - lastAuto > 5 * 60_000 && !collectingRef.current) {
          await chrome.storage.local.set({ acctAutoCollectAt: Date.now() })
          await collectAccountDirect({ maxPages: 2 }).catch(() => {})
        }
      } catch { /* noop */ }
    }, 1500)

    return () => {
      chrome.storage.onChanged.removeListener(onChange)
      clearInterval(timer)
      clearTimeout(autoCollect)
    }
  }, [])

  const a = useMemo<AccountAnalysis | null>(() => (data ? analyzeAccount(data, range || null) : null), [data, range])

  if (!data || !a) return null

  const profile = a.profile
  const hasPosts = a.allPostCount > 0
  const online = !!ping && Date.now() - ping.at < 12000
  const followersHistory = data.followersHistory
  const followerChange = followersHistory.length >= 2
    ? followersHistory[followersHistory.length - 1].v - followersHistory[0].v
    : null
  // 创作者目标进度
  const goalItems = evaluateCreatorGoals(goals, data, a)
  const goalsMet = goalItems.filter((g) => g.met).length
  const goalSegments = [
    { label: '已达标', value: goalsMet, color: '#2e9e6b' },
    { label: '未达标', value: goalItems.length - goalsMet, color: '#c6d9f0' },
  ].filter((s) => s.value > 0)
  const ratePairs: [string, number][] = [
    ['点赞率', a.totals.rates.like],
    ['转发率', a.totals.rates.retweet],
    ['回复率', a.totals.rates.reply],
    ['收藏率', a.totals.rates.bookmark],
  ]
  const topRate = [...ratePairs].sort((x, y) => y[1] - x[1])[0]
  const engSegments = [
    { label: '点赞', value: a.totals.likes, color: '#4a9bf5' },
    { label: '转发', value: a.totals.retweets, color: '#2e9e6b' },
    { label: '回复', value: a.totals.replies, color: '#d98324' },
    { label: '收藏', value: a.totals.bookmarks, color: '#7c6cf0' },
  ].filter((s) => s.value > 0)
  const formatSegments = a.formats
    .filter((f) => f.count > 0)
    .map((f, i) => ({ label: f.label, value: f.count, color: i === 0 ? '#4a9bf5' : '#7c6cf0' }))
  const followerSpark = followersHistory.map((x) => x.v)
  const weeklySpark = a.weekly.map((w) => w.views)
  const dailyPostsSpark = a.daily.map((d) => d.posts)
  const relStats = relState.stats
  const relSegments = relStats
    ? [
        { label: '已回关', value: relStats.mutual, color: '#2e9e6b' },
        { label: '未回关', value: relStats.oneWay, color: '#d98324' },
      ]
    : []
  const relationVerified = relState.oneWayUsers.filter((u) => u.verified).length

  const nowTs = Date.now()
  const board = [...a.posts]
    .map((p) => ({
      p,
      eng: p.likes + p.retweets + p.replies + p.bookmarks,
      vel: p.views / Math.max((nowTs - (Date.parse(p.createdAt) || nowTs)) / 3_600_000, 0.1),
    }))
    .sort((x, y) => {
      if (boardMetric === 'views') return y.p.views - x.p.views
      if (boardMetric === 'velocity') return y.vel - x.vel
      if (boardMetric === 'bookmarks') return y.p.bookmarks - x.p.bookmarks
      return (y.eng / Math.max(y.p.views, 1)) - (x.eng / Math.max(x.p.views, 1))
    })
    .slice(0, 10)

  // 首次采集时 data.handle 可能还没写入；优先用内容脚本心跳上报的实时 handle 定位本人主页
  const targetHandle = a.handle || ping?.handle || ''
  const captureUrl = targetHandle ? `https://x.com/${targetHandle}?xai_capture=1` : 'https://x.com/home?xai_capture=1'
  const startCapture = () => {
    // 静默采集：由后台开一个不抢焦点的小窗口，采完自动关闭
    chrome.runtime.sendMessage({ type: 'XENV_START_CAPTURE', url: captureUrl }).catch(() => {})
    notify('已开始静默采集：小窗口会自动完成并关闭，不影响当前页面')
  }
  // 直连采集：用 cookies + Bearer 直接调 X 接口，拉本人资料、全部推文与完整关注列表（不弹窗）
  const collectDirect = async () => {
    if (collectingRef.current) return
    collectingRef.current = true
    setCollecting(true)
    setCollectMsg('准备中…')
    try {
      const res = await collectAccountDirect({
        maxPages: 12,
        withRelations: true,
        onProgress: (m) => setCollectMsg(m),
      })
      setData(await getAccountData())
      if (res.tweets === 0) {
        notify('直连接口未取到推文，改用弹窗采集兜底…')
        startCapture()
      } else {
        const extra = res.relations ? `，关注 ${res.relations} 位` : ''
        notify(res.stopped
          ? `直连采集完成：${res.tweets} 条推文${extra}（${res.stopped}）`
          : `直连采集完成：${res.tweets} 条推文${extra}`)
      }
    } catch (e: any) {
      notify('直连采集失败：' + (e?.message || '请确认已登录 x.com'))
    } finally {
      collectingRef.current = false
      setCollecting(false)
      setCollectMsg('')
    }
  }
  const refresh = async () => {
    // 实时拉一次资料，避免一直显示旧的粉丝/关注数
    try {
      const relay = await fetchProfileCountsRelay(data.handle || '').catch(() => null)
      const v11 = relay ? null : await fetchProfileV11(data.handle || '').catch(() => null)
      const p = relay ? null : await fetchOwnProfileDirect(data.handle || '').catch(() => null)
      let counts = relay
        ? { followers: relay.followers, following: relay.following }
        : v11
          ? { followers: v11.followers, following: v11.following }
          : await fetchProfileCountsViaHtml(p?.screenName || data.handle || '').catch(() => null)
      if (!counts?.followers) {
        // 兜底：直接数粉丝列表
        const exact = await countFollowersExact().catch(() => 0)
        if (exact) counts = { followers: exact, following: counts?.following || 0 }
      }
      const prev = data.profile
      if (p || counts || v11 || relay) {
        const next: AccountData = {
          ...data,
          handle: data.handle || relay?.screenName || v11?.screenName || p?.screenName || '',
          profile: {
            screenName: relay?.screenName || v11?.screenName || p?.screenName || data.handle,
            name: relay?.name || v11?.name || p?.name || prev?.name || '',
            followers: counts?.followers || p?.followers || prev?.followers || 0,
            following: counts?.following || p?.following || prev?.following || 0,
            tweets: relay?.tweets ?? v11?.tweets ?? p?.tweets ?? prev?.tweets ?? 0,
            likes: v11?.likes ?? p?.likes ?? prev?.likes ?? 0,
            createdAt: relay?.createdAt || v11?.createdAt || p?.createdAt || prev?.createdAt || '',
            avatar: relay?.avatar || v11?.avatar || p?.avatar || prev?.avatar || '',
            premium: !!(relay?.premium ?? v11?.premium ?? p?.premium),
            updatedAt: Date.now(),
          },
          updatedAt: Date.now(),
        }
        await saveAccountData(next)
        setData(next)
        notify('已刷新（实时资料）')
        return
      }
    } catch { /* 未登录或无网络时退回本地数据 */ }
    setData(await getAccountData())
    notify('已刷新')
  }
  // 与 x.com 悬浮窗共用同一套扫描：统一写 relationsStats，两边数字实时一致
  const scanRelations = async () => {
    if (relState.scanning) return
    try {
      await chrome.runtime.sendMessage({ type: 'RELATIONS_SCAN', force: true })
      notify('已开始扫描关注关系')
    } catch {
      notify('扫描失败，请确认已登录 x.com')
    }
  }
  const relScanning = relState.scanning
  const relProgress = relState.scanProgress
  const nonFollowList = relState.oneWayUsers.filter((u) => {
    if (relFilter === 'blue' && !u.verified) return false
    const q = relQuery.trim().toLowerCase()
    if (!q) return true
    return u.screenName.toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q)
  })
  // 待回关蓝V：优先用本次手动扫描的结果，否则用后台监控落本地的名单
  const blueList = blueUsers.length ? blueUsers : fbSettings.lastTargets

  // 自动互关（仅蓝V）：扫描粉丝中「蓝V 且我未关注」的人，批量回关
  const scanBlue = async () => {
    if (blueScanning || blueRunning) return
    setBlueScanning(true); setBlueProgress(0)
    try {
      const res = await scanBlueFollowers({ onProgress: (n) => setBlueProgress(n) })
      setBlueUsers(res.users.map((u) => ({ id: u.id, screenName: u.screenName, name: u.name, followers: u.followers })))
      notify(res.users.length ? `找到未回关蓝V ${res.users.length} 位` : '没有需要回关的蓝V粉丝')
    } catch (e: any) {
      notify('扫描蓝V失败：' + (e?.message || '请确认已登录 x.com'))
    } finally {
      setBlueScanning(false)
    }
  }
  const startBlueFollow = async () => {
    if (blueRunning || !blueUsers.length) return
    const targets = blueUsers.slice(0, Math.max(1, blueMax))
    if (!confirm(`将自动关注 ${targets.length} 位蓝V粉丝，间隔约 ${blueInterval} 秒。确定继续？`)) return
    blueStopRef.current = false
    setBlueRunning(true); setBlueDone(0)
    let done = 0
    const removed = new Set<string>()
    try {
      for (const u of targets) {
        if (blueStopRef.current) break
        try {
          await followUser(u.id)
          done++; removed.add(u.id)
          setBlueDone(done)
        } catch (e: any) {
          if (e?.message === '429_RATE_LIMIT') { notify('触发 X 限流（429），已停止'); break }
          notify(`关注 @${u.screenName} 失败：${e?.message || ''}`)
          break
        }
        await new Promise((r) => setTimeout(r, Math.max(1, blueInterval) * 1000 + Math.random() * 800))
      }
      if (removed.size) setBlueUsers((prev) => prev.filter((x) => !removed.has(x.id)))
      notify(`已回关 ${done} 位蓝V`)
    } finally {
      setBlueRunning(false)
    }
  }
  const clear = async () => {
    if (!confirm('确定清空个人账号数据舱的全部采集数据？不可恢复。')) return
    await clearAccountData()
    setData(normalizeAccount(null))
    setIdeas(null)
    notify('已清空')
  }
  const confirmHandle = async () => {
    const h = handleInput.trim().replace(/^@/, '')
    if (!h) { notify('请输入你的 X 用户名'); return }
    const next = await setAccountHandle(h)
    setData(next)
    setHandleInput('')
    notify(`已设为 @${next.handle}`)
  }
  const applyGoals = async () => {
    const g: CreatorGoals = {
      followers: Math.max(1, Number(goalsDraft.followers) || DEFAULT_CREATOR_GOALS.followers),
      views90: Math.max(1, Number(goalsDraft.views90) || DEFAULT_CREATOR_GOALS.views90),
      posts30: Math.max(1, Number(goalsDraft.posts30) || DEFAULT_CREATOR_GOALS.posts30),
      minAccountDays: Math.max(1, Number(goalsDraft.minAccountDays) || DEFAULT_CREATOR_GOALS.minAccountDays),
      requirePremium: !!goalsDraft.requirePremium,
    }
    setGoals(g)
    setGoalsDraft(g)
    await saveCreatorGoals(g)
    notify('目标已保存')
  }
  const exportJson = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
    const el = document.createElement('a')
    el.href = url
    el.download = `x-account-${a.handle || 'me'}-${Date.now()}.json`
    el.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const exportCsv = () => {
    const head = ['id', 'createdAt', 'views', 'likes', 'retweets', 'replies', 'bookmarks', 'isReply', 'text']
    const rows = a.posts.map((p) => [
      p.id, p.createdAt, p.views, p.likes, p.retweets, p.replies, p.bookmarks, p.isReply ? 1 : 0,
      `"${p.text.replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`,
    ].join(','))
    const url = URL.createObjectURL(new Blob([`\uFEFF${head.join(',')}\n${rows.join('\n')}`], { type: 'text/csv;charset=utf-8' }))
    const el = document.createElement('a')
    el.href = url
    el.download = `x-account-${a.handle || 'me'}.csv`
    el.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const genIdeas = async () => {
    setErr('')
    setIdeas(null)
    setLoading(true)
    try {
      const s = await getSettings()
      if (!s.apiKey) throw new Error('请先在「模型配置」填写 API Key')
      const materials = a.topPosts.slice(0, 8).map((p) => ({ author: a.handle || 'me', text: p.text }))
      if (!materials.length) throw new Error('还没有采集到你的推文，请先完成采集')
      const hours = a.bestHours.length ? a.bestHours.map((h) => `${h}:00`).join('、') : '暂无'
      const kw = a.keywords.slice(0, 5).map((k) => k.word).join('、') || '暂无'
      const profileText = `为 @${a.handle} 创作推文。近30天发布 ${a.cadence.last30} 篇，平均浏览 ${a.totals.avgViews}，互动率 ${a.totals.engagementRate}%。高表现主题：${kw}。最佳发布时间：${hours}。表现最好的长度：${a.bestLength?.label ?? '未知'}。请延续有效方向，输出新的不重复选题。`
      const result = await generatePosts({ materials, profile: profileText, length: 'medium', language: 'auto' }, s)
      setIdeas(result)
    } catch (e: any) {
      setErr(e.message || '生成失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      {/* 账号信息 + 核心指标 */}
      <div className="card acct-hero">
        <div className="acct-hero-main">
          <div className="acct-avatar acct-avatar-lg">
            {profile?.avatar
              ? <img src={profile.avatar} alt="" />
              : <span>{(profile?.name || a.handle || 'X').slice(0, 1).toUpperCase()}</span>}
          </div>
          <div className="acct-ident">
            <div className="acct-name">
              {profile?.name || (a.handle ? `@${a.handle}` : '未识别账号')}
              {profile?.premium && <Tag color="blue" style={{ borderRadius: 999 }}>蓝V</Tag>}
              <span className={`acct-live-dot${online ? ' is-on' : ''}`} />
              <span className="acct-live-text">{online ? '已连接 x.com' : 'x.com 未连接'}</span>
            </div>
            <div className="acct-handle">
              {a.handle ? `@${a.handle}` : '请填写用户名或在 x.com 浏览后自动识别'}
            </div>
            <div className="acct-meta">
              {profile && <span>{formatCompact(profile.followers)} 粉丝</span>}
              {profile && <span>{formatCompact(profile.following)} 关注</span>}
              {profile && profile.tweets > 0 && <span>{formatCompact(profile.tweets)} 推文</span>}
              {profile && profile.likes > 0 && <span>{formatCompact(profile.likes)} 喜欢</span>}
              {profile && <span>运营 {accountAge(profile.createdAt)}</span>}
              {data.updatedAt > 0 && <span>更新 {fmtDate(data.updatedAt)}</span>}
            </div>
          </div>
          <div className="card-actions acct-hero-actions">
            <button className="btn btn-small btn-primary" onClick={collectDirect} disabled={collecting}>
              {collecting ? (collectMsg || '采集中…') : '直连采集'}
            </button>
            <button className="btn btn-small" onClick={refresh} disabled={collecting}>刷新</button>
          </div>
        </div>

        <div className="acct-kpis">
          <div className="acct-kpi">
            <span className="acct-kpi-label">粉丝</span>
            <strong className="acct-kpi-value">{profile ? formatCompact(profile.followers) : '—'}</strong>
            <div className="acct-kpi-foot">
              <span>{followerChange !== null ? `较首次 ${followerChange >= 0 ? '+' : ''}${followerChange}` : '暂无变化记录'}</span>
              {followerSpark.length > 1 && <Sparkline values={followerSpark} color="#2e9e6b" width={56} height={18} />}
            </div>
          </div>
          <div className="acct-kpi">
            <span className="acct-kpi-label">近 7 天浏览</span>
            <strong className="acct-kpi-value">{hasPosts ? formatCompact(a.last7.views) : '—'}</strong>
            <div className="acct-kpi-foot">
              <span style={{ color: a.growth == null ? undefined : a.growth >= 0 ? '#2e9e6b' : '#e5484d' }}>
                {a.growth === null ? '无对比' : `${a.growth >= 0 ? '+' : ''}${a.growth}%`}
              </span>
              <span>{a.last7.posts} 篇</span>
            </div>
          </div>
          <div className="acct-kpi">
            <span className="acct-kpi-label">近 30 天浏览</span>
            <strong className="acct-kpi-value">{hasPosts ? formatCompact(a.last30.views) : '—'}</strong>
            <div className="acct-kpi-foot">
              <span>{a.cadence.last30} 篇</span>
              {weeklySpark.length > 1 && <Sparkline values={weeklySpark} color="#1f6fd0" width={56} height={18} />}
            </div>
          </div>
          <div className="acct-kpi">
            <span className="acct-kpi-label">平均每条浏览</span>
            <strong className="acct-kpi-value">{hasPosts ? formatCompact(a.totals.avgViews) : '—'}</strong>
            <div className="acct-kpi-foot"><span>近 90 天 {formatCompact(a.last90.views)}</span></div>
          </div>
          <div className="acct-kpi">
            <span className="acct-kpi-label">互动率</span>
            <strong className="acct-kpi-value">{hasPosts ? `${a.totals.engagementRate}%` : '—'}</strong>
            <div className="acct-kpi-foot"><span>{formatCompact(a.totals.engagement)} 次互动</span></div>
          </div>
          <div className="acct-kpi">
            <span className="acct-kpi-label">已采集推文</span>
            <strong className="acct-kpi-value">{a.allPostCount}</strong>
            <div className="acct-kpi-foot">
              <span>{data.updatedAt ? fmtDate(data.updatedAt) : '尚未采集'}</span>
              {dailyPostsSpark.length > 1 && <Sparkline values={dailyPostsSpark} color="#7c6cf0" width={56} height={18} />}
            </div>
          </div>
        </div>

        {collecting && (
          <div className="acct-collect-bar">
            <div className="acct-collect-fill" />
            <span>{collectMsg || '正在采集…'}</span>
          </div>
        )}

        <div className="acct-toolbar">
          <span className="item-meta">统计范围</span>
          <div className="seg">
            {([7, 30, 90, 0] as const).map((r) => (
              <button key={r} className={`seg-item${range === r ? ' is-active' : ''}`} onClick={() => setRange(r)}>
                {r === 0 ? '全部' : `近 ${r} 天`}
              </button>
            ))}
          </div>
          <details className="acct-edit">
            <summary>{a.handle ? '修改账号' : '设定账号'}</summary>
            <div className="acct-edit-row">
              <input
                className="input"
                style={{ maxWidth: 220 }}
                placeholder="@你的 X 用户名"
                value={handleInput}
                onChange={(e) => setHandleInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') confirmHandle() }}
              />
              <button className="btn btn-small" onClick={confirmHandle}>保存</button>
            </div>
          </details>
          <span className="item-meta" style={{ marginLeft: 'auto' }}>
            直连采集会拉取：账号资料 · 全部推文与回复 · 完整关注列表
          </span>
        </div>
      </div>

      <Tabs
        activeKey={acctTab}
        onChange={setAcctTab}
        items={[
          {
            key: 'overview',
            label: '概览',
            children: (
              <>
                {!hasPosts && (
                  <div className="card">
                    <div className="card-head"><div><h3>还没有数据</h3><p className="card-desc">登录 x.com 后点右上角「直连采集」，会拉取账号资料、全部推文与回复、完整关注列表。</p></div></div>
                    <ol className="flow-list" style={{ listStyle: 'none' }}>
                      <li className="flow-item"><span className="flow-mark" /><span>确认浏览器已登录 x.com（扩展会读取本地 cookie 直连接口）。</span></li>
                      <li className="flow-item"><span className="flow-mark" /><span>点右上角「直连采集」，自动翻页拉取全部推文与关注关系，不弹窗、不跳页。</span></li>
                      <li className="flow-item"><span className="flow-mark" /><span>若账号仍未识别，可在上方「设定账号」手动填写用户名。</span></li>
                    </ol>
                  </div>
                )}

                <div className="acct-2col" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)' }}>
                  <div className="card">
                    <div className="card-head">
                      <div><h3>粉丝增长</h3><p className="card-desc">每日快照记录，观察关注者走势。</p></div>
                      {followerChange !== null && (
                        <span className="count-chip" style={{ color: followerChange >= 0 ? '#2e9e6b' : '#e5484d' }}>
                          较首次 {followerChange >= 0 ? '+' : ''}{followerChange}
                        </span>
                      )}
                    </div>
                    {followersHistory.length >= 2
                      ? <LineAreaChart points={followersHistory.map((x) => ({ label: new Date(x.t).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }), value: x.v }))} unit="粉丝" color="#2e9e6b" id="acct-followers" height={210} />
                      : <p className="muted empty">已记录 {followersHistory.length} 次快照，明天起显示趋势。</p>}
                  </div>
                  <div className="card">
                    <div className="card-head">
                      <div><h3>互动构成</h3><p className="card-desc">按互动类型拆解总量，判断内容吸引力来源。</p></div>
                    </div>
                    {engSegments.length
                      ? <DonutChart segments={engSegments} centerLabel="总互动" centerValue={formatCompact(a.totals.engagement)} />
                      : <p className="muted empty">暂无互动数据。</p>}
                    <div className="stat-foot" style={{ marginTop: 12 }}>
                      <span>互动率 {hasPosts ? `${a.totals.engagementRate}%` : '—'}</span>
                      <span>平均浏览 {hasPosts ? formatCompact(a.totals.avgViews) : '—'}</span>
                    </div>
                  </div>
                </div>

                <div className="card">
                  <div className="card-head">
                    <div><h3>近 12 周浏览与发帖</h3><p className="card-desc">按周汇总曝光与产出，判断产出节奏与流量的关系。</p></div>
                  </div>
                  <LineAreaChart points={a.weekly.map((w) => ({ label: w.label, value: w.views }))} unit="浏览" id="acct-weekly" height={200} color="#1f6fd0" />
                  <div className="field-label" style={{ margin: '14px 0 6px' }}>每周发帖数</div>
                  <BarChart points={a.weekly.map((w) => ({ label: w.label, value: w.posts }))} unit="篇" height={130} color="#7c6cf0" />
                </div>

                <div className="acct-2col">
                  <div className="card">
                    <div className="card-head">
                      <div><h3>内容形式</h3><p className="card-desc">原创与回复的产出占比。</p></div>
                    </div>
                    {formatSegments.length
                      ? <DonutChart segments={formatSegments} centerLabel="已采集" centerValue={a.posts.length} />
                      : <p className="muted empty">暂无内容。</p>}
                  </div>
                  <div className="card">
                    <div className="card-head">
                      <div><h3>近期高表现推文</h3><p className="card-desc">所选范围内浏览量最高的 5 条。</p></div>
                      <Tag color="blue" style={{ borderRadius: 999 }}>{a.rangeDays ? `近 ${a.rangeDays} 天` : '全部'}</Tag>
                    </div>
                    {a.topPosts.length === 0
                      ? <p className="muted empty">暂无推文。</p>
                      : a.topPosts.slice(0, 5).map((p, i) => (
                        <div className="list-item" key={p.id}>
                          <div style={{ width: 22, flex: 'none', fontWeight: 800, color: i < 3 ? '#d98324' : '#94a3b8' }}>{i + 1}</div>
                          <div className="item-text" style={{ fontSize: 12.5 }}>
                            {p.text.slice(0, 80)}{p.text.length > 80 ? '…' : ''}
                            <div className="item-meta">{formatCompact(p.views)} 浏览 · 互动率 {rate(p)} · {fmtDate(p.createdAt)}</div>
                          </div>
                          <div className="item-ops"><button onClick={() => openTab(p.url)}>打开</button></div>
                        </div>
                      ))}
                  </div>
                </div>
              </>
            ),
          },
          {
            key: 'content',
            label: '内容分析',
            children: (
              <>
                <div className="card">
                  <div className="card-head">
                    <div><h3>发布与互动（近 {a.daily.length} 天）</h3><p className="card-desc">按发布日汇总浏览与互动，观察内容产出与曝光的关系。</p></div>
                    <Tag color="blue" style={{ borderRadius: 999 }}>{a.cadence.last30} 篇 / 30 天</Tag>
                  </div>
                  <LineAreaChart points={a.daily.map((d) => ({ label: d.label, value: d.views }))} unit="浏览" id="acct-views" height={200} />
                  <div className="field-label" style={{ margin: '14px 0 6px' }}>互动走势</div>
                  <BarChart points={a.daily.map((d) => ({ label: d.label, value: d.engagement }))} unit="互动" height={150} color="#2e9e6b" />
                </div>

                <div className="acct-2col">
                  <div className="card">
                    <div className="card-head">
                      <div><h3>最佳发布时间</h3><p className="card-desc">按发布小时的平均浏览。</p></div>
                      {a.bestHours.length > 0 && <span className="count-chip">推荐 {a.bestHours.map((h) => `${h}:00`).join(' / ')}</span>}
                    </div>
                    <BarChart points={a.hourly.map((h) => ({ label: `${h.hour}`, value: h.avgViews }))} unit="均浏览" height={190} />
                  </div>
                  <div className="card">
                    <div className="card-head">
                      <div><h3>互动构成</h3><p className="card-desc">各互动类型占浏览的比例。</p></div>
                    </div>
                    <HBarList items={ratePairs.map(([label, value]) => ({ label, value }))} unit="%" formatter={(v) => `${v}%`} />
                    <div className="field-hint" style={{ marginTop: 10 }}>以「{topRate[0]}」见长 —— {RATE_ADVICE[topRate[0]]}。</div>
                    <div className="field-hint">内容长度：{a.bestLength ? `${a.bestLength.label} 平均浏览最高（${formatCompact(a.bestLength.avgViews)}）` : '数据不足'}。</div>
                  </div>
                </div>

                <div className="acct-2col">
                  <div className="card">
                    <div className="card-head"><div><h3>内容长度</h3><p className="card-desc">不同篇幅的平均浏览表现。</p></div></div>
                    <HBarList items={a.lengths.map((l) => ({ label: l.label, value: l.avgViews, hint: `${l.count} 篇` }))} unit="均浏览" formatter={(v) => formatCompact(v)} />
                  </div>
                  <div className="card">
                    <div className="card-head"><div><h3>高表现主题词</h3><p className="card-desc">平均浏览高于整体水平的主题（启发式）。</p></div></div>
                    {a.keywords.length
                      ? <HBarList items={a.keywords.map((k) => ({ label: k.word, value: k.avgViews, hint: `${k.count} 篇 · ${k.lift}×` }))} unit="均浏览" formatter={(v) => formatCompact(v)} />
                      : <p className="muted empty">数据还不够。</p>}
                    {a.hashtags.length > 0 && (
                      <div style={{ marginTop: 12, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {a.hashtags.map((h) => <Tag key={h.tag} style={{ borderRadius: 999 }}>#{h.tag} · {h.count}</Tag>)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="card">
                  <div className="card-head">
                    <div><h3>内容排行榜</h3><p className="card-desc">按指标给你的推文排名，快速找到可复用的选题与表达。</p></div>
                    <select className="select-input" value={boardMetric} onChange={(e) => setBoardMetric(e.target.value as any)}>
                      <option value="views">按浏览量</option>
                      <option value="engagement">按互动率</option>
                      <option value="velocity">按流速</option>
                      <option value="bookmarks">按收藏数</option>
                    </select>
                  </div>
                  {board.length === 0 && <p className="muted empty">所选范围内没有推文。</p>}
                  {board.map((row, i) => (
                    <div className="list-item" key={row.p.id}>
                      <div style={{ width: 26, flex: 'none', fontSize: 15, fontWeight: 800, color: i < 3 ? '#d98324' : '#94a3b8', fontVariantNumeric: 'tabular-nums' }}>{i + 1}</div>
                      <div className="item-text">
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 5 }}>
                          <Tag color="blue" style={{ borderRadius: 999 }}>{formatCompact(row.p.views)} 浏览</Tag>
                          <Tag style={{ borderRadius: 999 }}>互动率 {rate(row.p)}</Tag>
                          <Tag style={{ borderRadius: 999 }}>收藏 {formatCompact(row.p.bookmarks)}</Tag>
                          <Tag style={{ borderRadius: 999 }}>流速 {formatCompact(row.vel)}/h</Tag>
                        </div>
                        {row.p.text.slice(0, 110)}{row.p.text.length > 110 ? '…' : ''}
                        <div className="item-meta">{fmtDate(row.p.createdAt)} · {row.p.isReply ? '回复' : '原创'}</div>
                      </div>
                      <div className="item-ops">
                        <button onClick={() => openTab(row.p.url)}>打开</button>
                        <button onClick={() => copy(row.p.text)}>复制</button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ),
          },
          {
            key: 'relations',
            label: '关注关系',
            children: (
              <>
                <div className="card" id="rel-overview">
                  <div className="card-head">
                    <div>
                      <h3>关注关系</h3>
                      <p className="card-desc">直连 X 接口读取你的关注列表，用对方是否回关计算互关 / 单向 / 被取关。数据仅存本机。</p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 'none' }}>
                      <span className="item-meta">{relStats ? `更新 ${fmtDate(relState.lastScanAt)}` : '尚未扫描'}</span>
                      <button className="btn btn-small btn-primary" onClick={scanRelations} disabled={relScanning}>
                        {relScanning ? `扫描中 ${relProgress}` : '扫描关注'}
                      </button>
                    </div>
                  </div>
                  {relScanning && <div className="rel-progress"><i style={{ width: '100%' }} /></div>}
                  {relStats ? (
                    <>
                      <div className="rel-stats">
                        <div className="rel-stat">
                          <div className="label">关注总数</div>
                          <div className="value">{relStats.following}</div>
                          <div className="foot">粉丝 {formatCompact(relStats.followers || 0)}</div>
                        </div>
                        <div className="rel-stat ok">
                          <div className="label">互关</div>
                          <div className="value">{relStats.mutual}</div>
                          <div className="foot">回关率 {relStats.following ? Math.round((relStats.mutual / relStats.following) * 100) : 0}%</div>
                        </div>
                        <div className="rel-stat warn">
                          <div className="label">单向关注</div>
                          <div className="value">{relStats.oneWay}</div>
                          <div className="foot">我关注了，对方没回关</div>
                        </div>
                        <div className="rel-stat brand">
                          <div className="label">其中蓝V</div>
                          <div className="value">{relationVerified}</div>
                          <div className="foot">建议优先维护</div>
                        </div>
                      </div>

                      <div className="rel-grid">
                        <div className="card" style={{ margin: 0 }}>
                          <div className="card-head"><div><h3>关注构成</h3></div></div>
                          {relSegments.some((s) => s.value > 0)
                            ? <DonutChart segments={relSegments} centerLabel="关注总数" centerValue={relStats.following} />
                            : <p className="muted empty">暂无数据。</p>}
                          <div className="rel-legend">
                            <span><i className="rel-dot" style={{ background: '#2e9e6b' }} />互关 {relStats.mutual}</span>
                            <span><i className="rel-dot" style={{ background: '#d98324' }} />单向 {relStats.oneWay}</span>
                          </div>
                        </div>

                        <div id="rel-oneway" style={{ scrollMarginTop: 90 }}>
                          <div className="rel-sec-head">
                            <h3>单向关注</h3>
                            <span className="sub">我关注了、对方没回关 · 按粉丝数排序</span>
                          </div>
                          <div className="rel-toolbar">
                            <div className="rel-seg">
                              <button className={relFilter === 'all' ? 'on' : ''} onClick={() => setRelFilter('all')}>全部 {relStats.oneWay}</button>
                              <button className={relFilter === 'blue' ? 'on' : ''} onClick={() => setRelFilter('blue')}>仅蓝V {relationVerified}</button>
                            </div>
                            <label className="rel-search">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.2-3.2" /></svg>
                              <input value={relQuery} onChange={(e) => setRelQuery(e.target.value)} placeholder="搜索用户名 / 昵称" />
                            </label>
                          </div>
                          {nonFollowList.length === 0 ? (
                            <div className="rel-empty">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.2-3.2" /></svg>
                              <span>{relQuery ? '没有匹配的用户' : '全部已回关'}</span>
                            </div>
                          ) : (
                            <div className="rel-list">
                              {nonFollowList.slice(0, 200).map((u) => (
                                <div className="rel-row" key={u.id}>
                                  <span className="rel-av" style={avStyle(u.screenName)}>{(u.name || u.screenName).slice(0, 1)}</span>
                                  <div className="rel-main">
                                    <div className="rel-name">{u.name || `@${u.screenName}`}</div>
                                    <div className="rel-sub">@{u.screenName}</div>
                                  </div>
                                  <span className="rel-fans">{formatCompact(u.followers)} 粉丝</span>
                                  <a className="rel-open" href={`https://x.com/${u.screenName}`} target="_blank" rel="noreferrer">打开</a>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="rel-empty">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /></svg>
                      <span>还没有扫描记录</span>
                      <span style={{ fontSize: 11.5, color: '#b6bfcc' }}>点击右上角「扫描关注」，读取关注列表并统计互关情况</span>
                    </div>
                  )}
                </div>

                <div className="card" id="rel-unfollowed" style={{ scrollMarginTop: 90 }}>
                  <div className="card-head">
                    <div>
                      <h3>被取关</h3>
                      <p className="card-desc">上次扫描还是互关、这次不再回关你的人；重新互关后会自动从列表移除。</p>
                    </div>
                    <span className="count-chip">{relState.unfollowed.length}</span>
                  </div>
                  {relState.unfollowed.length === 0
                    ? (
                      <div className="rel-empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M20 6 9 17l-5-5" /></svg>
                        <span>暂无被取关记录</span>
                        <span style={{ fontSize: 11.5, color: '#b6bfcc' }}>需要至少两次扫描才能对比出变化</span>
                      </div>
                    )
                    : (
                      <div className="rel-list">
                        {relState.unfollowed.slice(0, 100).map((u) => (
                          <div className="rel-row" key={u.id}>
                            <span className="rel-av" style={avStyle(u.screenName)}>{(u.name || u.screenName).slice(0, 1)}</span>
                            <div className="rel-main">
                              <div className="rel-name">{u.name || `@${u.screenName}`}</div>
                              <div className="rel-sub">@{u.screenName}</div>
                            </div>
                            <span className="rel-fans" style={{ background: '#feecec', color: '#b91c1c' }}>取关 · {relAgo(u.at)}</span>
                            <a className="rel-open" href={`https://x.com/${u.screenName}`} target="_blank" rel="noreferrer">打开</a>
                          </div>
                        ))}
                      </div>
                    )}
                </div>

                <div className="card" id="rel-blue" style={{ scrollMarginTop: 90 }}>
                  <div className="card-head">
                    <div>
                      <h3>自动回关 · 蓝V</h3>
                      <p className="card-desc">扫描粉丝里「蓝V 且我还没关注」的人，批量回关形成互关。手动触发、有上限与间隔，429 自动停止。</p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 'none' }}>
                      <span className="count-chip">{fbSettings.lastFound || blueList.length}</span>
                      <button className="btn btn-small" onClick={scanBlue} disabled={blueScanning || blueRunning}>
                        {blueScanning ? `扫描中… ${blueProgress}` : '扫描蓝V粉丝'}
                      </button>
                    </div>
                  </div>
                  {blueList.length > 0 && (
                    <>
                      <div className="rel-toolbar" style={{ marginBottom: 10 }}>
                        <span className="item-meta">本次最多</span>
                        <input className="input" type="number" min={1} max={200} value={blueMax}
                          onChange={(e) => setBlueMax(Math.max(1, Number(e.target.value) || 1))} style={{ width: 80 }} />
                        <span className="item-meta">间隔</span>
                        <input className="input" type="number" min={1} max={60} value={blueInterval}
                          onChange={(e) => setBlueInterval(Math.max(1, Number(e.target.value) || 1))} style={{ width: 70 }} />
                        <span className="item-meta">秒</span>
                        <button className="btn btn-small btn-primary" onClick={startBlueFollow} disabled={blueRunning}>
                          {blueRunning ? `回关中… ${blueDone}` : `批量回关（${Math.min(blueMax, blueList.length)}）`}
                        </button>
                        <button className="btn btn-small" onClick={() => { blueStopRef.current = true }} disabled={!blueRunning}>停止</button>
                      </div>
                      <div className="rel-list" style={{ maxHeight: 300 }}>
                        {blueList.slice(0, 100).map((u) => (
                          <div className="rel-row" key={u.id}>
                            <span className="rel-av" style={avStyle(u.screenName)}>{(u.name || u.screenName).slice(0, 1)}</span>
                            <div className="rel-main">
                              <div className="rel-name">{u.name || `@${u.screenName}`}</div>
                              <div className="rel-sub">@{u.screenName}</div>
                            </div>
                            <span className="rel-fans">{formatCompact(u.followers)} 粉丝</span>
                            <a className="rel-open" href={`https://x.com/${u.screenName}`} target="_blank" rel="noreferrer">打开</a>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                  {blueList.length === 0 && (
                    <div className="rel-empty">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /></svg>
                      <span>暂无待回关蓝V</span>
                      <span style={{ fontSize: 11.5, color: '#b6bfcc' }}>后台监控发现蓝V粉丝后会出现在这里，也可点右上角「扫描蓝V粉丝」</span>
                    </div>
                  )}
                </div>
              </>
            ),
          },
          {
            key: 'goals',
            label: '目标与建议',
            children: (
              <>
                <div className="acct-2col">
                  <div className="card">
                    <div className="card-head">
                      <div><h3>创作者激励达标</h3><p className="card-desc">按常见准入门槛估算，目标值可调整。</p></div>
                      <span className="count-chip" style={{ color: goalsMet === goalItems.length ? '#2e9e6b' : '#d98324' }}>{goalsMet}/{goalItems.length}</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {goalItems.map((g) => (
                        <div key={String(g.key)}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12.5, marginBottom: 4 }}>
                            <span>{g.label}</span>
                            <span style={{ color: g.met ? '#2e9e6b' : '#475569' }}>
                              {g.met ? '✓' : (g.key === 'requirePremium' ? '未开通' : g.remaining)}
                            </span>
                          </div>
                          <div style={{ height: 6, borderRadius: 4, background: '#eaf2fd', overflow: 'hidden' }}>
                            <div style={{ width: `${g.pct}%`, height: '100%', background: g.met ? '#2e9e6b' : ACCENT, transition: 'width .4s ease' }} />
                          </div>
                        </div>
                      ))}
                    </div>
                    <details style={{ marginTop: 12 }}>
                      <summary style={{ fontSize: 12, color: '#1f6fd0', cursor: 'pointer' }}>调整目标</summary>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                        <label style={{ fontSize: 12, color: '#475569' }}>粉丝<input className="input" style={{ width: 80, marginLeft: 4 }} type="number" value={goalsDraft.followers} onChange={(e) => setGoalsDraft({ ...goalsDraft, followers: Number(e.target.value) })} /></label>
                        <label style={{ fontSize: 12, color: '#475569' }}>90天浏览<input className="input" style={{ width: 100, marginLeft: 4 }} type="number" value={goalsDraft.views90} onChange={(e) => setGoalsDraft({ ...goalsDraft, views90: Number(e.target.value) })} /></label>
                        <label style={{ fontSize: 12, color: '#475569' }}>30天发帖<input className="input" style={{ width: 70, marginLeft: 4 }} type="number" value={goalsDraft.posts30} onChange={(e) => setGoalsDraft({ ...goalsDraft, posts30: Number(e.target.value) })} /></label>
                        <label style={{ fontSize: 12, color: '#475569', display: 'flex', alignItems: 'center', gap: 4 }}>
                          <input type="checkbox" checked={goalsDraft.requirePremium} onChange={(e) => setGoalsDraft({ ...goalsDraft, requirePremium: e.target.checked })} />需要 Premium
                        </label>
                        <button className="btn btn-small" onClick={applyGoals}>保存</button>
                      </div>
                    </details>
                    {goalSegments.length > 0 && (
                      <div style={{ marginTop: 14 }}>
                        <DonutChart segments={goalSegments} centerLabel="目标达成" centerValue={`${goalsMet}/${goalItems.length}`} size={150} thickness={16} />
                      </div>
                    )}
                  </div>

                  <div className="card">
                    <div className="card-head">
                      <div><h3>下次发什么</h3><p className="card-desc">基于历史数据的方向建议。</p></div>
                      <button className="btn btn-small btn-primary" onClick={genIdeas} disabled={loading}>{loading ? '生成中…' : 'AI 生成选题'}</button>
                    </div>
                    <ul className="flow-list">
                      <li className="flow-item"><span className="flow-mark" /><span><strong>发布时间</strong>：{a.bestHours.length ? a.bestHours.map((h) => `${h}:00`).join('、') : '数据不足'}。</span></li>
                      <li className="flow-item"><span className="flow-mark" /><span><strong>内容长度</strong>：{a.bestLength ? a.bestLength.label : '数据不足'}。</span></li>
                      <li className="flow-item"><span className="flow-mark" /><span><strong>选题方向</strong>：{a.keywords.length ? a.keywords.slice(0, 5).map((k) => k.word).join('、') : '数据不足'}。</span></li>
                      <li className="flow-item"><span className="flow-mark" /><span><strong>发布频率</strong>：当前约 {a.cadence.perWeek} 篇/周。</span></li>
                    </ul>
                    {err && <p className="field-hint" style={{ color: '#e5484d' }}>{err}</p>}
                    {ideas && ideas.map((p, i) => (
                      <div className="list-item" key={i}>
                        <div className="item-text"><Tag style={{ borderRadius: 999 }}>{p.angle}</Tag><div style={{ marginTop: 5 }}>{p.text}</div></div>
                        <div className="item-ops"><button onClick={() => copy(p.text)}>复制</button></div>
                      </div>
                    ))}
                  </div>
                </div>

                {a.peers.length > 0 && (
                  <div className="card">
                    <div className="card-head"><div><h3>推荐参考博主</h3><p className="card-desc">来自你浏览过的时间线，按相关度与平均浏览排序。</p></div></div>
                    {a.peers.slice(0, 5).map((p) => (
                      <div className="list-item" key={p.handle}>
                        <div className="item-text">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 13.5 }}>@{p.handle}</strong>
                            {p.overlap > 0 && <Tag color="green" style={{ borderRadius: 999 }}>与你主题相关</Tag>}
                          </div>
                          <div className="item-meta">均浏览 {formatCompact(p.avgViews)} · 互动率 {p.engagementRate}% · 流速 {formatCompact(p.velocity)}/h{p.followers ? ` · 粉丝 ${formatCompact(p.followers)}` : ''}</div>
                        </div>
                        <div className="item-ops"><button onClick={() => openTab(`https://x.com/${p.handle}`)}>查看</button></div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ),
          },
          {
            key: 'data',
            label: '数据管理',
            children: (
              <>
                <div className="card">
                  <div className="card-head">
                    <div><h3>采集与数据管理</h3><p className="card-desc">数据全部保存在本机，只读取 x.com 页面已加载的公开信息。</p></div>
                  </div>
                  <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
                    <Kpi label="本人推文" value={String(a.allPostCount)} foot={data.updatedAt ? `更新 ${fmtDate(data.updatedAt)}` : '尚未采集'} />
                    <Kpi label="关注关系" value={relStats ? String(relStats.following) : '—'} foot={relStats ? `回关 ${relStats.mutual}` : '未采集'} />
                    <Kpi label="旁路观察推文" value={String(Object.keys(data.peers).length)} foot="含他人" />
                    <Kpi label="已识别作者" value={String(Object.keys(data.peerProfiles).length)} />
                    <Kpi label="粉丝快照" value={String(data.followersHistory.length)} foot="每日一条" />
                  </div>
                  <p className="field-hint" style={{ marginTop: 12 }}>
                    「直连采集」会一次性拉取：账号资料、全部原创与回复推文（自动翻页）、完整关注列表并计算互关。
                    使用本机 x.com 登录态（ct0/twid cookie）调用官方接口，只读取公开指标，不读取密码，数据仅保存在本地。
                  </p>
                  {!online && (
                    <div style={{ marginTop: 10, padding: '10px 12px', background: '#fff7e8', borderRadius: 8, fontSize: 12.5, lineHeight: 1.7 }}>
                      内容脚本未连接（仅影响「弹窗采集」，不影响「直连采集」）。若想用弹窗采集：请在 <code>chrome://extensions</code> 重新加载扩展并刷新 x.com 标签页。
                    </div>
                  )}
                  <div className="actions">
                    <button className="btn btn-small" onClick={exportCsv} disabled={!hasPosts}>导出 CSV</button>
                    <button className="btn btn-small" onClick={exportJson}>导出 JSON</button>
                    <button className="btn btn-small btn-primary" onClick={collectDirect} disabled={collecting}>{collecting ? (collectMsg || '采集…') : '直连全量采集'}</button>
                    <button className="btn btn-small" onClick={startCapture}>弹窗采集</button>
                    <button className="btn btn-small btn-danger" onClick={clear}>清空数据</button>
                  </div>
                </div>
              </>
            ),
          },
        ]}
      />
    </>
  )
}
