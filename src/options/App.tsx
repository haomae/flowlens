import { useEffect, useRef, useState } from 'react'
import { Typography, Tag, message, Card, Switch, InputNumber, Select, Checkbox, Flex, Space, Divider, Input, Button, Tabs, Row, Col, Badge, Progress, List, Empty, Statistic, AutoComplete, Slider, Alert, Modal, Table } from 'antd'
import { DEFAULT_SETTINGS, DEFAULT_VOICE, GeneratedReply, HistoryEntry, Provider, PROVIDER_GROUPS, PROVIDER_META, Settings, Tone, getActiveVoice } from '../shared/types'
import { getSettings, saveSettings } from '../shared/storage'
import { DetectedPost, MONITOR_KEY, DETECTED_KEY } from '../shared/monitor'
import {
  AutoState, DEFAULT_AUTO_STATE, PublishRule, ReplyRule, QueueItem, AuditEntry,
  AUTO_STATE_KEY, QUEUE_KEY, AUDIT_KEY,
  getAutoState, saveAutoState, getReplyRules, saveReplyRules, getPublishRules, savePublishRules, getQueue, getAudit,
} from '../shared/automation'
import { getInspirations, clearInspirations, updateInspiration, removeInspirationByUrl, normalizeTags, Inspiration } from '../shared/inspiration'
import { ReplyLogEntry, REPLY_LOG_KEY, getReplyLog, clearReplyLog } from '../shared/replylog'
import { DOMAIN_OPTIONS, HEAT_LEVEL_LABEL, FRESHNESS_LABEL, HeatLevel, SOURCE_LABEL, SOURCE_OPTIONS } from '../shared/hot'
import {
  PublishTask, PublishSummary, PUBLISH_TASKS_KEY, COMMENT_SETTINGS_KEY,
  getPublishTasks, summarizeTasks, latestSnapshot,
  CommentReplySettings, DEFAULT_COMMENT_SETTINGS, getCommentReplySettings, saveCommentReplySettings,
} from '../shared/publish'
import { ViralSettingsPanel } from '../shared/ui/ViralSettingsPanel'
import { AccountCabin } from './AccountCabin'
import { LineAreaChart, BarChart, DonutChart, HBarList, Sparkline } from '../shared/ui/charts'
import { fetchProviderModels } from '../shared/models'
import { generatePosts, generateArticle, generateCoverPrompt, scorePosts, GeneratedPost, GeneratedArticle, PostScore } from '../shared/ai'
import {
  DraftBatch, DRAFT_HISTORY_KEY, getDraftBatches, addDraftBatch, patchDraftBatch,
  recordDraftPublish, removeDraftBatch, clearDraftBatches,
} from '../shared/drafts'
import {
  AgentPrompts, DEFAULT_AGENTS, getAgents, saveAgents,
} from '../shared/agents'
import { ViralSettings, ContentFilterSettings, DEFAULT_VIRAL_SETTINGS,
  getViralSettings, saveViralSettings, HotScope, SCOPE_LABEL, COLUMN_LABEL, ViralColumnId,
} from '../shared/viral'
import {
  ContentFilterSettings as ModerationRules, FilterRule, DEFAULT_CONTENT_FILTER,
  getContentFilter, saveContentFilter, matchContentFilter,
} from '../shared/moderation'
import {
  ReplyLangPrefs, DEFAULT_REPLY_LANG_PREFS, LANG_LABEL, LANG_ORDER,
  detectLang, getReplyLangPrefs, saveReplyLangPrefs, langTotalWeight, isLangAllowed,
} from '../shared/lang'
import {
  AccountRules, DEFAULT_ACCOUNT_RULES, getAccountRules, saveAccountRules, normalizeHandle,
} from '../shared/accountRules'
import { ViolationEntry, VIOLATION_LOG_KEY, getViolationLog, clearViolationLog } from '../shared/violationlog'
import {
  PublishSchedule, DEFAULT_PUBLISH_SCHEDULE, PUBLISH_SCHEDULE_KEY,
  getPublishSchedule, savePublishSchedule, parseScheduledPosts, applyScheduleTimes,
} from '../shared/publishSchedule'

const PAGES = [
  ['dash', '01', '数据舱'],
  ['account', '02', '我的账号'],
  ['workbench', '03', 'AI 帖文创作'],
  ['schedule', '04', '批量定时发布'],
  ['auto', '05', '自动化规则'],
  ['violations', '06', '违规内容'],
  ['viral', '07', '爆款监测'],
  ['agents', '08', '智能体配置'],
  ['model', '09', '模型配置'],
  ['replies', '10', '回复偏好'],
  ['voice', '11', '我的风格'],
  ['behavior', '12', '插件行为'],
  ['inspiration', '13', '灵感库'],
  ['data', '14', '历史与数据'],
  ['about', '15', '关于'],
] as const

type PageKey = typeof PAGES[number][0]

// 设置中心：合并为二级菜单 + Tabs 展示
const SETTINGS_KEYS = ['agents', 'model', 'replies', 'voice', 'behavior', 'inspiration', 'data', 'about'] as const
const labelOf = (k: string) => (PAGES.find((p) => p[0] === k)?.[2]) ?? k
const NAV_GROUPS: { title: string; keys: PageKey[] }[] = [
  { title: '工作台', keys: ['dash', 'account', 'workbench', 'schedule'] },
  { title: '自动化', keys: ['auto', 'violations', 'viral'] },
  { title: '设置中心', keys: [...SETTINGS_KEYS] as unknown as PageKey[] },
]

const TONE_NAMES: Record<Tone, string> = { adaptive: '自适应', humor: '幽默', opinion: '观点' }
const DASH_STATUS_META: Record<DetectedPost['status'], { label: string; color: string }> = {
  pending: { label: '待处理', color: 'gold' },
  drafted: { label: '已出稿', color: 'blue' },
  filled: { label: '已填入', color: 'cyan' },
  sent: { label: '已发送', color: 'green' },
  done: { label: '已完成', color: 'green' },
  ignored: { label: '已忽略', color: 'default' },
  failed: { label: '失败', color: 'red' },
}

export default function App() {
  const [s, setS] = useState<Settings | null>(null)
  const [page, setPage] = useState<PageKey>('dash')
  const [autoTab, setAutoTab] = useState<'rules' | 'filter'>('rules')
  const [inspVersion, setInspVersion] = useState(0)  // 灵感库变更信号
  const [messageApi, contextHolder] = message.useMessage()

  useEffect(() => {
    getSettings().then(setS)
    const h = location.hash.replace('#', '')
    // 兼容旧入口：#filter 直接打开「自动化 → 内容过滤」标签
    if (h === 'filter') { setPage('auto'); setAutoTab('filter'); return }
    if (PAGES.some(([k]) => k === h)) setPage(h as PageKey)
  }, [])

  if (!s) return null

  const update = (patch: Partial<Settings>) => setS({ ...s, ...patch })
  const notify = (msg: string) => { messageApi.success(msg) }
  const persist = async (patch?: Partial<Settings>) => {
    const next = { ...s, ...patch }
    setS(next)
    await saveSettings(next)
    notify('已保存')
  }

  return (
    <div className="app">
      {contextHolder}
      <aside className="sidebar">
        <div className="sidebar-head">
          <span className="brand-mark">AI</span>
          <div>
            <span className="brand-name">FlowLens 控制台</span>
            <span className="brand-sub">设置中心 · v0.1.0</span>
            <a className="gh-btn gh-btn-sm" href="https://github.com/haomae/flowlens" target="_blank" rel="noreferrer" title="GitHub 开源仓库">
              <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>
              <span>GitHub</span>
            </a>
          </div>
        </div>
        <nav className="nav">
          {NAV_GROUPS.map((g) => (
            <div key={g.title}>
              <div className="nav-group-title">{g.title}</div>
              {g.keys.map((key) => (
                <button
                  key={key}
                  className={`nav-link${page === key ? ' active' : ''}`}
                  onClick={() => { setPage(key); location.hash = key }}
                >
                  <span className="nav-num">{PAGES.find((p) => p[0] === key)?.[1]}</span>
                  {labelOf(key)}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <strong>本机设置</strong>
          <p>所有选项只写入浏览器本地存储，不会上传。API Key 仅存本机。</p>
        </div>
      </aside>

      <main className="content">
        <div className="content-inner">
          <div className="content-head">
            <span className="version-chip">v0.1.0</span>
            <Typography.Title level={3} style={{ margin: 0, letterSpacing: '-.01em' }}>
              {page === 'dash' ? '运营数据舱'
                : page === 'account' ? '我的账号数据舱'
                  : page === 'workbench' ? 'AI 写作工作台'
                    : page === 'schedule' ? '批量定时发布'
                    : page === 'auto' ? '自动化中心'
                      : page === 'violations' ? '违规内容管理'
                        : page === 'viral' ? '爆款监测'
                          : '设置中心'}
            </Typography.Title>
            <Typography.Paragraph type="secondary" className="content-desc">
              {page === 'dash'
                ? '检测推文、回复生成与账号运营的全量数据概况。'
                : page === 'account'
                  ? '当前登录账号的推文表现、内容分析与发布建议，数据仅保存在本机。'
                  : page === 'workbench'
                    ? '独立写作智能体：调用设置中心的写文智能体，生成不像 AI 的帖文并直接发布。'
                    : page === 'schedule'
                      ? '批量粘贴稿件，自动识别序号、时间和分类，逐条创建 X 原生预排期帖子，由 X 到点发布。'
                    : page === 'auto'
                      ? '自动化规则、内容过滤、回复语言占比集中管理。'
                      : page === 'violations'
                        ? '命中违规内容（黄赌毒等）的帖子与账号全量统计：账号违规量排名、类型排名与帖子明细。'
                        : '模型、回复偏好、个人风格与本机数据集中配置。'}
            </Typography.Paragraph>
          </div>
          <div className="content-head-actions">
            <a className="gh-btn" href="https://github.com/haomae/flowlens" target="_blank" rel="noreferrer" title="GitHub 开源仓库">
              <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>
              <span>haomae/flowlens</span>
            </a>
          </div>

          {page === 'dash' && <DashPage />}
          {page === 'account' && <AccountCabin notify={notify} />}
          {page === 'workbench' && <WorkbenchPage s={s} notify={notify} inspVersion={inspVersion} />}
          {page === 'schedule' && <SchedulePage notify={notify} />}
          {page === 'viral' && <ViralPage />}
          {page === 'violations' && <ViolationPage notify={notify} />}

          {page === 'auto' && (
            <Tabs
              activeKey={autoTab}
              onChange={(k) => {
                setAutoTab(k as 'rules' | 'filter')
                location.hash = k === 'filter' ? '#filter' : '#auto'
              }}
              items={[
                { key: 'rules', label: '自动化规则', children: <AutoRulesPage notify={notify} /> },
                { key: 'filter', label: '内容过滤与语言', children: <ContentFilterPage notify={notify} /> },
              ]}
            />
          )}

          {(SETTINGS_KEYS as readonly string[]).includes(page) && (
            <Tabs
              activeKey={page}
              onChange={(k) => { setPage(k as PageKey); location.hash = k }}
              items={[
                { key: 'agents', label: '智能体配置', children: <AgentsPage notify={notify} /> },
                { key: 'model', label: '模型配置', children: <ModelPage s={s} update={update} persist={persist} /> },
                { key: 'replies', label: '回复偏好', children: <RepliesPage s={s} persist={persist} /> },
                { key: 'voice', label: '我的风格', children: <VoicePage s={s} persist={persist} /> },
                { key: 'behavior', label: '插件行为', children: <BehaviorPage s={s} persist={persist} /> },
                { key: 'inspiration', label: '灵感库', children: <InspirationPage notify={notify} bump={() => setInspVersion((v) => v + 1)} /> },
                { key: 'data', label: '历史与数据', children: <DataPage s={s} persist={persist} notify={notify} /> },
                { key: 'about', label: '关于', children: <AboutPage /> },
              ]}
            />
          )}
        </div>
      </main>
    </div>
  )
}

/* ---------- 00 数据舱 ---------- */
function DashPage() {
  const [posts, setPosts] = useState<DetectedPost[]>([])
  const [used, setUsed] = useState(0)
  const [s, setS] = useState<Settings | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [auto, setAuto] = useState<AutoState>(DEFAULT_AUTO_STATE)
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [insp, setInsp] = useState<Inspiration[]>([])
  // 评论留底（成功发出的评论/回复，永久保存）
  const [replyLog, setReplyLog] = useState<ReplyLogEntry[]>([])
  const [logKind, setLogKind] = useState<'all' | 'auto' | 'manual'>('all')
  const [logRange, setLogRange] = useState<0 | 1 | 7 | 30>(0)
  const [logQuery, setLogQuery] = useState('')

  useEffect(() => {
    const read = async () => {
      const r = await chrome.storage.local.get([DETECTED_KEY, 'usage', 'settings', MONITOR_KEY])
      setPosts(r[DETECTED_KEY] ?? [])
      setUsed(r.usage?.date === new Date().toDateString() ? r.usage.count : 0)
      setS(r.settings ?? null)
      setEnabled(r[MONITOR_KEY]?.enabled ?? false)
    }
    read()
    getAutoState().then((a) => setAuto({ ...DEFAULT_AUTO_STATE, ...a }))
    getQueue().then(setQueue)
    getAudit().then(setAudit)
    getInspirations().then(setInsp)
    getReplyLog().then(setReplyLog)

    const onChanged = (changes: any) => {
      if (changes[DETECTED_KEY]) setPosts(changes[DETECTED_KEY].newValue ?? [])
      if (changes.usage) setUsed(changes.usage.newValue?.date === new Date().toDateString() ? changes.usage.newValue.count : 0)
      if (changes.settings) setS(changes.settings.newValue ?? null)
      if (changes[MONITOR_KEY]) setEnabled(changes[MONITOR_KEY].newValue?.enabled ?? false)
      if (changes[AUTO_STATE_KEY]) setAuto({ ...DEFAULT_AUTO_STATE, ...(changes[AUTO_STATE_KEY].newValue ?? {}) })
      if (changes[QUEUE_KEY]) setQueue(changes[QUEUE_KEY].newValue ?? [])
      if (changes[AUDIT_KEY]) setAudit(changes[AUDIT_KEY].newValue ?? [])
      if (changes.inspirations) setInsp(changes.inspirations.newValue ?? [])
      if (changes[REPLY_LOG_KEY]) setReplyLog(changes[REPLY_LOG_KEY].newValue ?? [])
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  // 统计口径统一按「当天」+「当前列表」，不做历史累计
  const isToday = (t: number) => new Date(t).toDateString() === new Date().toDateString()
  const todayPosts = posts.filter((p) => isToday(p.time))
  const todayAudit = audit.filter((a) => isToday(a.time))
  const total = todayPosts.length
  const pending = todayPosts.filter((p) => p.status === 'pending')
  // 「现在还有多少没处理」= 当前列表中所有待处理（不限当天）
  const pendingAll = posts.filter((p) => p.status === 'pending')
  const draftedAll = todayPosts.filter((p) => p.status === 'drafted' || p.status === 'filled' || p.status === 'sent')
  const filledAll = todayPosts.filter((p) => p.status === 'filled' || p.status === 'sent')
  const sentPosts = todayPosts.filter((p) => p.status === 'sent')
  const drafted = todayPosts.filter((p) => p.status === 'drafted' || p.status === 'filled')
  const done = sentPosts
  // 草稿转化：以操作日志为准统计「成功发出」的回复条数（日志缺失时回退到当前列表的已发送数）
  const auditSent = todayAudit.filter((a) => a.event === 'auto-send' || a.event === 'manual-send').length
  const sentToday = Math.max(auditSent, sentPosts.length)
  const limit = s?.dailyLimit ?? 0
  const quotaPct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0
  const doneRate = total > 0 ? Math.min(100, Math.round((sentToday / total) * 100)) : 0

  const hourly = Array.from({ length: 24 }, () => 0)
  todayPosts.forEach((p) => { hourly[new Date(p.time).getHours()]++ })
  const hourlyPoints = hourly.map((v, i) => ({ label: `${i}:00`, value: v }))

  // 互动对象：和我互动越深权重越高（已发送 3 / 已填入 2 / 已出稿 1 / 对方评论给我 +2）
  const byAuthor = new Map<string, { score: number; count: number }>()
  todayPosts.forEach((p) => {
    if (!p.author) return
    const prev = byAuthor.get(p.author) ?? { score: 0, count: 0 }
    const score = (p.status === 'sent' ? 3 : p.status === 'filled' ? 2 : p.status === 'drafted' ? 1 : 0)
      + (p.source === 'comment' ? 2 : 0)
    byAuthor.set(p.author, { score: prev.score + score, count: prev.count + 1 })
  })
  const topAuthors = [...byAuthor.entries()]
    .map(([a, v]) => [a, v] as [string, { score: number; count: number }])
    .sort((a, b) => (b[1].score - a[1].score) || (b[1].count - a[1].count))
    .slice(0, 15)
    .map(([a, v]) => [a, v.score > 0 ? v.score : v.count] as [string, number])
  const byVoice = new Map<string, number>()
  todayPosts.forEach((p) => { if (p.voiceName) byVoice.set(p.voiceName, (byVoice.get(p.voiceName) ?? 0) + 1) })
  const topVoices = [...byVoice.entries()].sort((a, b) => b[1] - a[1])
  const voiceTotal = topVoices.reduce((sum, [, n]) => sum + n, 0)
  const activeVoiceName = s?.voices?.[s.activeVoiceIndex]?.name

  const statusSegments = [
    { label: '待处理', value: pending.length, color: '#f5b544' },
    { label: '已出稿', value: drafted.length, color: '#4a9bf5' },
    { label: '已完成', value: done.length, color: '#2e9e6b' },
  ]
  const todayQueue = queue.filter((q) => isToday(q.time))
  const queuePending = todayQueue.filter((q) => q.status === 'pending').length
  const queueConfirmed = todayQueue.filter((q) => q.status === 'confirmed').length
  const queueDismissed = todayQueue.filter((q) => q.status === 'dismissed').length
  // 自动化执行统计（今日日志）
  const autoGenCount = todayAudit.filter((a) => a.event === 'auto-generate').length
  const autoFillCount = todayAudit.filter((a) => a.event === 'auto-fill').length
  const autoSendCount = todayAudit.filter((a) => a.event === 'auto-send').length
  const autoSkipCount = todayAudit.filter((a) => a.event === 'auto-skip' || a.event === 'auto-error').length
  const inspToday = insp.filter((x) => isToday(x.time))
  const inspUsedToday = insp.filter((x) => x.used && isToday(x.usedAt ?? 0)).length
  const inspUsed = insp.filter((x) => x.used).length
  const inspUnused = insp.length - inspUsed

  const Metric = ({ en, cn, value, suffix, foot, spark, accent }: any) => (
    <div className="stat stat-dash">
      <i className="stat-accent" style={{ background: accent }} />
      <div className="stat-top">
        <div className="stat-titles">
          <div className="stat-label">{cn}</div>
          <div className="stat-en">{en}</div>
        </div>
        {spark}
      </div>
      <div className="stat-value">
        {value}
        {suffix && <span className="stat-suffix">{suffix}</span>}
      </div>
      <div className="stat-foot">{foot}</div>
    </div>
  )

  const overview = (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <Row className="stat-row" gutter={[12, 12]}>
        <Col xs={24} sm={12} lg={6}>
          <Metric en="POSTS TODAY" cn="今日检测" value={total} foot="当日实时检测条数（当前列表）"
            accent="#4a9bf5"
            spark={<Sparkline values={hourly} />} />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Metric en="INBOX" cn="待处理" value={pendingAll.length}
            accent="#f5b544"
            foot={pendingAll.length ? `最早 ${new Date(Math.min(...pendingAll.map((p) => p.time))).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '当前无待处理'}
            spark={<Sparkline values={hourly.map((v) => v * 0.6)} color="#f5b544" />} />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Metric en="SENT TODAY" cn="已发送" value={sentToday} suffix="条" foot={`草稿转化 · 生成 ${used} 条`}
            accent="#2e9e6b"
            spark={<Sparkline values={hourly.map((v) => v * 0.8)} color="#4a9bf5" />} />
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Metric en="COMPLETION" cn="完成率" value={doneRate} suffix="%" foot={`${sentToday} / ${total} 条已发出`}
            accent="#7c5cf0"
            spark={<Sparkline values={hourly.map((v) => v * 0.5)} color="#2e9e6b" />} />
        </Col>
      </Row>

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={15}>
          <Card size="small" className="xenv-card" title="检测趋势" extra={<Tag>今日 · 按小时</Tag>}>
            {total === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据，启动监控后自动生成" /> :
              <LineAreaChart id="dash-line" points={hourlyPoints} unit="条" />}
          </Card>
        </Col>
        <Col xs={24} lg={9}>
          <Card size="small" className="xenv-card" title="状态分布" extra={<Tag>今日 {total} 条</Tag>} style={{ height: '100%' }}>
            {total === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" /> :
              <DonutChart segments={statusSegments} centerLabel="今日检测" centerValue={total} />}
          </Card>
        </Col>
      </Row>

      <Card size="small" title="最近检测" extra={<Tag>今日 {total} 条</Tag>}>
        {total === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无记录" /> : (
          <List
            size="small"
            dataSource={todayPosts.slice(0, 8)}
            renderItem={(p) => (
              <List.Item style={{ overflow: 'hidden' }}>
                <Flex align="flex-start" gap={8} style={{ width: '100%', minWidth: 0 }}>
                  <Tag color={DASH_STATUS_META[p.status]?.color ?? 'default'} style={{ flex: 'none', marginInlineEnd: 0 }}>
                    {DASH_STATUS_META[p.status]?.label ?? p.status}
                  </Tag>
                  <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                    <Typography.Text ellipsis style={{ display: 'block', fontSize: 12.5 }}>{p.text}</Typography.Text>
                    <Typography.Text type="secondary" ellipsis style={{ display: 'block', fontSize: 11 }}>
                      @{p.author || '未知'} · {new Date(p.time).toLocaleString('zh-CN')}
                    </Typography.Text>
                  </div>
                </Flex>
              </List.Item>
            )}
          />
        )}
      </Card>
    </Space>
  )

  const content = (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <Card size="small" className="xenv-card" title="捕捉节奏" extra={<Tag>今日 · 按小时</Tag>}>
        {total === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无数据" /> :
          <BarChart points={hourlyPoints} unit="条" />}
      </Card>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <Card size="small" className="xenv-card" title="互动对象 Top 15" extra={<Tag>今日互动</Tag>} style={{ height: '100%' }}>
            {topAuthors.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无作者数据" /> :
              <HBarList items={topAuthors.map(([a, n]) => ({ label: `@${a}`, value: n }))} />}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" className="xenv-card" title="语气档案使用" extra={<Tag>今日共 {voiceTotal} 条{activeVoiceName ? ` · 当前 ${activeVoiceName}` : ''}</Tag>} style={{ height: '100%' }}>
            {topVoices.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无生成记录" /> :
              <HBarList items={topVoices.map(([name, n]) => ({ label: name, value: n }))} color="#7db9ff" />}
          </Card>
        </Col>
      </Row>
      <Card size="small" title="状态漏斗" extra={<Tag>今日转化</Tag>}>
        <div className="funnel">
          {[
            { label: '检测推文', n: total, pct: total ? 100 : 0, color: '#8792a2' },
            { label: '已出稿', n: draftedAll.length, pct: total ? Math.round((draftedAll.length / total) * 100) : 0, color: '#4a9bf5' },
            { label: '已填入', n: filledAll.length, pct: total ? Math.round((filledAll.length / total) * 100) : 0, color: '#7c5cf0' },
            { label: '已发送', n: sentPosts.length, pct: total ? Math.round((sentPosts.length / total) * 100) : 0, color: '#2e9e6b' },
          ].map((x) => (
            <div key={x.label} className="funnel-row">
              <div className="funnel-head">
                <span className="funnel-label">{x.label}</span>
                <span className="funnel-num"><b>{x.n}</b> 条 · {x.pct}%</span>
              </div>
              <div className="funnel-track">
                <i style={{ width: `${x.pct}%`, background: x.color }} />
              </div>
            </div>
          ))}
        </div>
      </Card>
    </Space>
  )

  const efficiency = (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={8}>
          <Card size="small" className="xenv-card" style={{ height: '100%' }}>
            <div className="quota">
              <div className="stat-label">今日生成额度</div>
              <div className="stat-value" style={{ marginTop: 8 }}>
                {limit > 0 ? `${used}` : '∞'}
                {limit > 0 && <span className="stat-suffix">/ {limit}</span>}
              </div>
              <div className="quota-track">
                <i
                  style={{
                    width: `${limit > 0 ? quotaPct : 6}%`,
                    background: quotaPct >= 90 ? '#e5484d' : '#4a9bf5',
                  }}
                />
              </div>
              <div className="stat-foot" style={{ marginTop: 8 }}>
                {limit > 0 ? (quotaPct >= 90 ? '额度即将用尽' : `剩余 ${Math.max(0, limit - used)} 次`) : '未设置每日上限'}
              </div>
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={16}>
          <Row gutter={[12, 12]}>
            <Col span={12}>
              <Card size="small" className="xenv-card">
                <div className="stat-sm">
                  <div className="stat-label">今日已发送（日志）</div>
                  <div className="stat-value stat-sm-value">{sentToday}<span className="stat-suffix">条</span></div>
                  <div className="stat-foot">生成 {used} 条 · auto/manual-send</div>
                </div>
              </Card>
            </Col>
            <Col span={12}>
              <Card size="small" className="xenv-card">
                <div className="stat-sm">
                  <div className="stat-label">完成率</div>
                  <div className="stat-value stat-sm-value" style={{ color: '#2e9e6b' }}>{doneRate}<span className="stat-suffix">%</span></div>
                  <div className="quota-track"><i style={{ width: `${doneRate}%`, background: '#2e9e6b' }} /></div>
                </div>
              </Card>
            </Col>
            <Col span={24}>
              <Card size="small">
                <div className="mini-metrics">
                  <div className="mini-metric">
                    <div className="stat-label">今日自动生成</div>
                    <div className="mini-num">{autoGenCount}</div>
                  </div>
                  <div className="mini-metric">
                    <div className="stat-label">自动填入</div>
                    <div className="mini-num" style={{ color: '#4a9bf5' }}>{autoFillCount}</div>
                  </div>
                  <div className="mini-metric">
                    <div className="stat-label">自动发送</div>
                    <div className="mini-num" style={{ color: '#2e9e6b' }}>{autoSendCount}</div>
                  </div>
                  <div className="mini-metric">
                    <div className="stat-label">跳过 / 失败</div>
                    <div className="mini-num" style={{ color: '#8792a2' }}>{autoSkipCount}</div>
                  </div>
                  <Tag color={auto.paused ? 'red' : auto.enabled ? 'green' : 'default'} style={{ marginLeft: 'auto' }}>
                    {auto.paused ? '已暂停' : auto.enabled ? '运行中' : '未开启'}
                  </Tag>
                </div>
              </Card>
            </Col>
            <Col span={24}>
              <Card size="small">
                <div className="mini-metrics">
                  <div className="mini-metric">
                    <div className="stat-label">今日队列待确认</div>
                    <div className="mini-num">{queuePending}</div>
                  </div>
                  <div className="mini-metric">
                    <div className="stat-label">今日已确认</div>
                    <div className="mini-num" style={{ color: '#2e9e6b' }}>{queueConfirmed}</div>
                  </div>
                  <div className="mini-metric">
                    <div className="stat-label">今日已忽略</div>
                    <div className="mini-num" style={{ color: '#8792a2' }}>{queueDismissed}</div>
                  </div>
                </div>
              </Card>
            </Col>
          </Row>
        </Col>
      </Row>

      <Card size="small" title="最近操作日志" extra={<Tag>{audit.length} 条</Tag>}>
        {audit.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无操作记录" /> : (
          <List
            size="small"
            dataSource={audit.slice(0, 8)}
            renderItem={(a) => (
              <List.Item style={{ overflow: 'hidden' }}>
                <Flex align="flex-start" gap={8} style={{ width: '100%', minWidth: 0 }}>
                  <Typography.Text type="secondary" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', flex: 'none' }}>
                    {new Date(a.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  </Typography.Text>
                  <Tag style={{ flex: 'none', marginInlineEnd: 0 }}>{a.event}</Tag>
                  <Typography.Text style={{ fontSize: 12, flex: 1, minWidth: 0 }} ellipsis>{a.detail}</Typography.Text>
                </Flex>
              </List.Item>
            )}
          />
        )}
      </Card>
    </Space>
  )

  const inspirationView = (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <Row gutter={[12, 12]}>
        <Col xs={24} sm={8}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">今日新增</div><div className="stat-value stat-sm-value">{inspToday.length}<span className="stat-suffix">条</span></div></div></Card></Col>
        <Col xs={24} sm={8}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">今日已用</div><div className="stat-value stat-sm-value" style={{ color: '#2e9e6b' }}>{inspUsedToday}<span className="stat-suffix">条</span></div></div></Card></Col>
        <Col xs={24} sm={8}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">库内未用</div><div className="stat-value stat-sm-value" style={{ color: '#4a9bf5' }}>{inspUnused}<span className="stat-suffix">/ {insp.length}</span></div></div></Card></Col>
      </Row>
      <Card size="small" title="使用进度" extra={<Tag>累计 {inspUsed} / {insp.length}</Tag>}>
        <div className="quota-track" style={{ marginTop: 2 }}>
          <i style={{ width: `${insp.length ? Math.round((inspUsed / insp.length) * 100) : 0}%`, background: '#4a9bf5' }} />
        </div>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          在 x.com 帖子详情页点赞主帖即可自动收藏；生成帖文时使用后自动标记。
        </Typography.Text>
      </Card>
      <Card size="small" title="最近收藏">
        {insp.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="灵感库为空" /> : (
          <List
            size="small"
            dataSource={insp.slice(0, 6)}
            renderItem={(x) => (
              <List.Item style={{ overflow: 'hidden' }}>
                <Flex align="flex-start" gap={8} style={{ width: '100%', minWidth: 0 }}>
                  <Tag color={x.used ? 'green' : 'blue'} style={{ flex: 'none', marginInlineEnd: 0 }}>{x.used ? '已使用' : '未使用'}</Tag>
                  <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                    <Typography.Text ellipsis style={{ display: 'block', fontSize: 12.5 }}>{x.text}</Typography.Text>
                    <Typography.Text type="secondary" ellipsis style={{ display: 'block', fontSize: 11 }}>@{x.author} · {new Date(x.time).toLocaleString('zh-CN')}</Typography.Text>
                  </div>
                </Flex>
              </List.Item>
            )}
          />
        )}
      </Card>
    </Space>
  )

  // ---------- 评论留底 ----------
  const logCutoff = logRange === 0 ? 0 : Date.now() - logRange * 86_400_000
  const logQueryLower = logQuery.trim().toLowerCase()
  const filteredLog = replyLog.filter((x) => {
    if (logKind !== 'all' && x.kind !== logKind) return false
    if (logCutoff && x.at < logCutoff) return false
    if (logQueryLower) {
      const hay = `${x.author || ''} ${x.postText || ''} ${x.replyText || ''}`.toLowerCase()
      if (!hay.includes(logQueryLower)) return false
    }
    return true
  })
  const logToday = replyLog.filter((x) => isToday(x.at)).length
  const logAuto = replyLog.filter((x) => x.kind === 'auto').length
  const logManual = replyLog.filter((x) => x.kind === 'manual').length

  const historyView = (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <Row gutter={[12, 12]}>
        <Col xs={12} lg={6}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">留底总条数</div><div className="stat-value stat-sm-value">{replyLog.length}</div></div></Card></Col>
        <Col xs={12} lg={6}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">今日发出</div><div className="stat-value stat-sm-value" style={{ color: '#2e9e6b' }}>{logToday}</div></div></Card></Col>
        <Col xs={12} lg={6}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">自动发送</div><div className="stat-value stat-sm-value" style={{ color: '#4a9bf5' }}>{logAuto}</div></div></Card></Col>
        <Col xs={12} lg={6}><Card size="small" className="xenv-card"><div className="stat-sm"><div className="stat-label">手动发送</div><div className="stat-value stat-sm-value" style={{ color: '#d98324' }}>{logManual}</div></div></Card></Col>
      </Row>

      <Card
        size="small"
        title="评论留底"
        extra={<Tag>{filteredLog.length} 条</Tag>}
      >
        <div className="actions" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          {([['all', '全部'], ['auto', '自动发送'], ['manual', '手动发送']] as const).map(([k, label]) => (
            <button
              key={k}
              className={`btn btn-small${logKind === k ? ' btn-primary' : ''}`}
              onClick={() => setLogKind(k)}
            >
              {label}
            </button>
          ))}
          <select className="select-input" value={logRange} onChange={(e) => setLogRange(Number(e.target.value) as any)}>
            <option value={0}>全部时间</option>
            <option value={1}>今日</option>
            <option value={7}>近 7 天</option>
            <option value={30}>近 30 天</option>
          </select>
          <Input
            allowClear
            style={{ maxWidth: 260 }}
            placeholder="搜索作者 / 原帖 / 评论内容"
            value={logQuery}
            onChange={(e) => setLogQuery(e.target.value)}
          />
          <button
            className="btn btn-small btn-danger"
            disabled={!replyLog.length}
            onClick={async () => {
              if (!confirm('确定清空全部评论留底？不可恢复。')) return
              await clearReplyLog()
              setReplyLog([])
            }}
          >清空留底</button>
        </div>

        {filteredLog.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={replyLog.length ? '当前筛选无记录' : '暂无留底：成功发出评论/回复后会自动记录'} />
        ) : (
          <List
            size="small"
            pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
            dataSource={filteredLog}
            renderItem={(x) => (
              <List.Item style={{ alignItems: 'flex-start' }}>
                <Flex vertical gap={4} style={{ width: '100%', minWidth: 0 }}>
                  <Flex align="center" gap={6} wrap>
                    <Tag color={x.kind === 'auto' ? 'blue' : 'gold'} style={{ marginInlineEnd: 0 }}>
                      {x.kind === 'auto' ? '自动发送' : '手动发送'}
                    </Tag>
                    <Typography.Text strong style={{ fontSize: 13 }}>@{x.author || '未知作者'}</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                      {new Date(x.at).toLocaleString('zh-CN')}
                    </Typography.Text>
                    {x.views ? <Tag style={{ marginInlineEnd: 0 }}>{x.views >= 10000 ? `${(x.views / 10000).toFixed(1)}万` : x.views} 浏览</Tag> : null}
                    {x.tone ? <Tag style={{ marginInlineEnd: 0 }}>语气 {x.tone}</Tag> : null}
                    {x.voiceName ? <Tag style={{ marginInlineEnd: 0 }}>{x.voiceName}</Tag> : null}
                    {x.lang ? <Tag style={{ marginInlineEnd: 0 }}>{x.lang}</Tag> : null}
                  </Flex>
                  {x.postText ? (
                    <Typography.Text type="secondary" style={{ fontSize: 12, display: 'block' }} ellipsis>
                      原帖：{x.postText}
                    </Typography.Text>
                  ) : null}
                  <Typography.Text style={{ fontSize: 12.5, display: 'block' }} ellipsis>
                    评论：{x.replyText}
                  </Typography.Text>
                  <Flex gap={10} style={{ fontSize: 11.5 }}>
                    {x.url ? <a href={x.url} target="_blank" rel="noreferrer">打开原帖</a> : null}
                    <a onClick={() => navigator.clipboard.writeText(x.replyText).catch(() => {})}>复制评论</a>
                  </Flex>
                </Flex>
              </List.Item>
            )}
          />
        )}
      </Card>
    </Space>
  )

  return (
    <Card size="small" styles={{ body: { padding: '4px 18px 18px' } }}>
      <Tabs
        defaultActiveKey="overview"
        tabBarExtraContent={(
          <Space size={8}>
            <Badge status={enabled ? 'processing' : 'default'} text={enabled ? '监控中' : '未启动'} />
            <Tag>{new Date().toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })}</Tag>
          </Space>
        )}
        items={[
          { key: 'overview', label: '总览', children: overview },
          { key: 'content', label: '内容分析', children: content },
          { key: 'efficiency', label: '效率与自动化', children: efficiency },
          { key: 'inspiration', label: '灵感库', children: inspirationView },
          { key: 'history', label: `评论留底${replyLog.length ? ` ${replyLog.length}` : ''}`, children: historyView },
        ]}
      />
    </Card>
  )
}

/* ---------- 01 模型配置 ---------- */
function ModelPage({ s, update, persist }: any) {
  const meta = PROVIDER_META[s.provider as Provider]
  const isCustom = s.provider === 'custom'
  const [models, setModels] = useState<string[]>(meta.models)
  const [loading, setLoading] = useState(false)
  const [fetched, setFetched] = useState(false)
  const [messageApi, contextHolder] = message.useMessage()

  useEffect(() => {
    setModels(PROVIDER_META[s.provider as Provider].models)
    setFetched(false)
  }, [s.provider])

  const changeProvider = (p: Provider) => update({ provider: p, model: PROVIDER_META[p].models[0] ?? '' })

  const pullModels = async () => {
    setLoading(true)
    try {
      const list = await fetchProviderModels(s.provider, s.apiKey, s.baseUrl)
      setModels(list)
      setFetched(true)
      if (!list.includes(s.model)) update({ model: list[0] })
      messageApi.success(`已获取 ${list.length} 个最新模型`)
    } catch (e: any) {
      messageApi.error(e?.message || '获取最新模型失败')
    } finally {
      setLoading(false)
    }
  }

  const save = async () => {
    // 自定义端点：按域名申请跨域访问权限（用户点击保存视为授权手势）
    if (isCustom && s.baseUrl) {
      try {
        const origin = new URL(s.baseUrl).origin
        await chrome.permissions.request({ origins: [`${origin}/*`] })
      } catch { /* 地址非法时跳过，保存后由调用时报错提示 */ }
    }
    persist()
  }

  const endpoint = isCustom
    ? (s.baseUrl || '')
    : (meta.kind === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta' : (meta.url || ''))

  return (
    <>
      {contextHolder}
      <Card
        title="模型服务"
        extra={<Tag color={fetched ? 'blue' : 'default'}>{fetched ? '模型列表已更新' : '内置常用模型'}</Tag>}
        style={{ marginBottom: 14 }}
      >
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <div>
            <Typography.Text strong>平台</Typography.Text>
            <Select
              style={{ width: '100%', marginTop: 6 }}
              value={s.provider}
              onChange={(v) => changeProvider(v as Provider)}
              options={PROVIDER_GROUPS.map((g) => ({
                label: g.label,
                options: g.keys.map((k) => ({ value: k, label: PROVIDER_META[k].label })),
              }))}
            />
            {meta.note && (
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '6px 0 0' }}>{meta.note}</Typography.Paragraph>
            )}
          </div>

          {isCustom && (
            <div>
              <Typography.Text strong>API 地址</Typography.Text>
              <Input
                style={{ marginTop: 6 }}
                value={s.baseUrl ?? ''}
                onChange={(e) => update({ baseUrl: e.target.value })}
                placeholder="https://api.example.com/v1/chat/completions"
              />
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '6px 0 0' }}>
                填写完整的 /chat/completions 地址，且服务端需允许浏览器跨域。
              </Typography.Paragraph>
            </div>
          )}

          <div>
            <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
              <Typography.Text strong>API Key</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>仅保存在浏览器本地</Typography.Text>
            </Flex>
            <Input.Password
              style={{ marginTop: 6 }}
              value={s.apiKey}
              onChange={(e) => update({ apiKey: e.target.value })}
              placeholder={meta.keyHint ?? 'sk-...'}
            />
          </div>

          {!isCustom && (
            <div>
              <Typography.Text strong>接口地址</Typography.Text>
              <Input readOnly style={{ marginTop: 6 }} value={endpoint} />
            </div>
          )}

          <div>
            <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
              <Typography.Text strong>模型</Typography.Text>
              <Button size="small" onClick={pullModels} loading={loading}>用我的 Key 拉取最新模型</Button>
            </Flex>
            <AutoComplete
              style={{ width: '100%', marginTop: 6 }}
              value={s.model}
              options={models.map((m) => ({ value: m, label: m }))}
              onChange={(v) => update({ model: v })}
              placeholder={isCustom ? '填写服务商提供的模型名称' : (models[0] ?? '模型名称')}
              filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
              backfill
            />
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '6px 0 0' }}>
              可直接选择或输入模型名。点击「拉取最新模型」会用你的 Key 调用平台 /models 接口刷新列表。
            </Typography.Paragraph>
          </div>

          <div>
            <Flex justify="space-between">
              <Typography.Text strong>温度</Typography.Text>
              <Typography.Text type="secondary">{s.temperature}</Typography.Text>
            </Flex>
            <Slider min={0} max={1.5} step={0.1} value={s.temperature} onChange={(v) => update({ temperature: v })} style={{ margin: '6px 0 0' }} />
          </div>

          <div>
            <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
              <Typography.Text strong>每日调用上限</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>0 = 不限</Typography.Text>
            </Flex>
            <InputNumber
              min={0}
              style={{ width: 160, marginTop: 6 }}
              value={s.dailyLimit}
              onChange={(v) => update({ dailyLimit: Math.max(0, Number(v) || 0) })}
            />
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '6px 0 0' }}>
              达到上限后当日停止生成，次日 0 点重置。
            </Typography.Paragraph>
          </div>

          <div>
            <Button type="primary" onClick={save}>保存模型配置</Button>
          </div>
        </Space>
      </Card>
      <UsageCard />
    </>
  )
}

function UsageCard() {
  const [usage, setUsage] = useState<{ date: string; count: number } | null>(null)
  useEffect(() => {
    chrome.storage.local.get('usage').then((r) => setUsage(r.usage ?? null))
  }, [])
  const today = new Date().toDateString()
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3>今日用量</h3>
          <p className="card-desc">本机计数，跨天自动重置。</p>
        </div>
        <span className="count-chip">{usage?.date === today ? usage.count : 0} 次</span>
      </div>
    </div>
  )
}

/* ---------- 02 回复偏好 ---------- */
function RepliesPage({ s, persist }: any) {
  return (
    <div className="card">
      <div className="setting-row">
        <div className="switch-copy">
          <strong>默认语气</strong>
          <span>生成回复时采用这一语气，每次只生成一条。</span>
        </div>
        <select className="select-input" value={s.defaultTone}
          onChange={(e) => persist({ defaultTone: e.target.value as Tone })}>
          {Object.entries(TONE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <div className="setting-row">
        <div className="switch-copy">
          <strong>回复长度</strong>
          <span>短回复更像聊天，自适应按帖子内容决定。</span>
        </div>
        <select className="select-input" value={s.replyLength}
          onChange={(e) => persist({ replyLength: e.target.value as Settings['replyLength'] })}>
          <option value="short">短</option>
          <option value="medium">中</option>
          <option value="adaptive">自适应</option>
        </select>
      </div>
      <div className="setting-row">
        <div className="switch-copy">
          <strong>回复语言</strong>
          <span>跟随原帖时按帖子语言自动选择。</span>
        </div>
        <select className="select-input" value={s.replyLanguage}
          onChange={(e) => persist({ replyLanguage: e.target.value as Settings['replyLanguage'] })}>
          <option value="auto">跟随原帖</option>
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </div>
    </div>
  )
}

/* ---------- 03 我的风格（多套声音档案） ---------- */
function VoicePage({ s, persist }: any) {
  const idx = Math.min(s.activeVoiceIndex, s.voices.length - 1)
  const [v, setV] = useState(s.voices[idx])
  const [sampleInput, setSampleInput] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => setV(s.voices[Math.min(s.activeVoiceIndex, s.voices.length - 1)]), [s.voices, s.activeVoiceIndex])

  // 写入当前档案
  const saveVoice = (voice: typeof v, patch?: Partial<Settings>) =>
    persist({
      voices: s.voices.map((x: any, i: number) => (i === idx ? voice : x)),
      ...patch,
    })

  const addProfile = () => {
    if (s.voices.length >= 5) { setErr('最多 5 套档案'); return }
    persist({
      voices: [...s.voices, { name: `档案 ${s.voices.length + 1}`, toneTag: '轻松', interests: '', samples: [], constraints: '' }],
      activeVoiceIndex: s.voices.length,
    })
  }
  const removeProfile = () => {
    if (s.voices.length <= 1) return
    if (!confirm(`确定删除「${v.name || '此档案'}」？`)) return
    persist({
      voices: s.voices.filter((_: any, i: number) => i !== idx),
      activeVoiceIndex: Math.max(0, idx - 1),
    })
  }

  const addSample = () => {
    const text = sampleInput.trim()
    if (text.length < 10) { setErr('样本太短，至少 10 个字'); return }
    if (v.samples.length >= 10) { setErr('样本最多 10 条，请先删除部分'); return }
    setErr('')
    setSampleInput('')
    saveVoice({ ...v, samples: [...v.samples, text] })
  }
  const removeSample = (i: number) => saveVoice({ ...v, samples: v.samples.filter((_t: string, x: number) => x !== i) })

  return (
    <>
      {/* 档案切换栏 */}
      <div className="card">
        <div className="card-head">
          <div>
            <h3>声音档案</h3>
            <p className="card-desc">为不同账号创建多套风格，点击切换；生成回复时使用当前选中的档案。</p>
          </div>
          <span className="count-chip">{s.voices.length} / 5</span>
        </div>
        <div className="card-actions" style={{ flexWrap: 'wrap' }}>
          {s.voices.map((x: any, i: number) => (
            <button key={i} className={`btn btn-small${i === idx ? ' btn-primary' : ''}`}
              onClick={() => persist({ activeVoiceIndex: i })}>
              {x.name || `档案 ${i + 1}`}
            </button>
          ))}
          <button className="btn btn-small" onClick={addProfile}>+ 新建</button>
        </div>
      </div>

      <div className="card">
        <div className="field">
          <label className="field-label">档案名称</label>
          <input className="input" value={v.name ?? ''} maxLength={60}
            onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="例如：个人号 / 企业号 / 晚间闲聊" />
          <p className="field-hint">只用于你自己区分档案。</p>
        </div>
        <div className="field">
          <label className="field-label">语气基调</label>
          <input className="input" value={v.toneTag}
            onChange={(e) => setV({ ...v, toneTag: e.target.value })} placeholder="轻松 / 正式 / 犀利 / 温和 / 自定义" />
        </div>
        <div className="field">
          <label className="field-label">兴趣领域<span className="field-count">{v.interests.length}/400</span></label>
          <textarea className="text-area" rows={3} maxLength={400} value={v.interests}
            onChange={(e) => setV({ ...v, interests: e.target.value })}
            placeholder="例如：独立开发、产品、骑行、科幻电影" />
          <p className="field-hint">影响话题切入角度，不会硬塞进每条回复。</p>
        </div>
        <div className="field">
          <label className="field-label">额外约束<span className="field-count">{v.constraints.length}/1000</span></label>
          <textarea className="text-area" rows={4} maxLength={1000} value={v.constraints}
            onChange={(e) => setV({ ...v, constraints: e.target.value })}
            placeholder="例如：少用感叹号、不用「确实」开头、句子短一点、禁用「家人们」" />
        </div>
        <div className="field">
          <label className="field-label">写作样本<span className="field-count">{v.samples.length}/10</span></label>
          <p className="field-hint" style={{ marginBottom: 8 }}>粘贴你写过的回复或推文，每条一条，最多 10 条。样本只用于学习语气，不会原样发送。</p>
          {v.samples.length === 0 && <p className="muted empty">还没有样本，先加一条。</p>}
          {v.samples.map((t: string, i: number) => (
            <div className="list-item" key={i}>
              <div className="item-text">{t}</div>
              <div className="item-ops">
                <button onClick={() => navigator.clipboard.writeText(t)}>复制</button>
                <button className="danger" onClick={() => removeSample(i)}>删除</button>
              </div>
            </div>
          ))}
          <div style={{ marginTop: 10 }}>
            <textarea className="text-area" rows={3} maxLength={1000} value={sampleInput}
              onChange={(e) => setSampleInput(e.target.value)} placeholder="粘贴一条你写过的回复……" />
            {err && <p className="field-hint" style={{ color: 'var(--danger)' }}>{err}</p>}
            <div className="actions">
              <button className="btn" onClick={addSample}>添加样本</button>
            </div>
          </div>
        </div>
        <div className="actions">
          <button className="btn btn-primary" onClick={() => saveVoice(v)}>保存风格</button>
          <button className="btn" onClick={() => setV({ ...DEFAULT_VOICE })}>恢复默认</button>
          {s.voices.length > 1 && <button className="btn btn-danger" onClick={removeProfile}>删除此档案</button>}
        </div>
      </div>
    </>
  )
}

/* ---------- 04 插件行为 ---------- */
function BehaviorPage({ s, persist }: any) {
  const row = (checked: boolean, onChange: () => void, title: string, desc: React.ReactNode) => (
    <Flex justify="space-between" align="center" gap={16} style={{ padding: '10px 0', borderBottom: '1px solid #eaf2fd' }}>
      <div style={{ minWidth: 0 }}>
        <Typography.Text strong style={{ fontSize: 13.5 }}>{title}</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '2px 0 0', fontSize: 12, lineHeight: 1.55 }}>{desc}</Typography.Paragraph>
      </div>
      <Switch checked={checked} onChange={onChange} />
    </Flex>
  )
  return (
    <Card>
      {row(s.autoFillTyping, () => persist({ autoFillTyping: !s.autoFillTyping }),
        '拟人逐字填入',
        '以随机速度逐字写入回复框并加入随机停顿，降低自动化检测风险。')}
      <Flex justify="space-between" align="center" gap={16} style={{ padding: '10px 0', borderBottom: '1px solid #eaf2fd' }}>
        <div style={{ minWidth: 0 }}>
          <Typography.Text strong style={{ fontSize: 13.5 }}>频率限制</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ margin: '2px 0 0', fontSize: 12, lineHeight: 1.55 }}>
            两次生成最小间隔 10 秒，每分钟最多 3 次，每小时最多 15 次。硬限制，不可关闭，保护你的账号。
          </Typography.Paragraph>
        </div>
        <Tag>内置</Tag>
      </Flex>
      <Flex justify="space-between" align="center" gap={16} style={{ paddingTop: 10 }}>
        <div style={{ minWidth: 0 }}>
          <Typography.Text strong style={{ fontSize: 13.5 }}>历史保留条数</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ margin: '2px 0 0', fontSize: 12, lineHeight: 1.55 }}>
            生成历史在本机保留的条数。
          </Typography.Paragraph>
        </div>
        <Select
          value={s.historyLimit}
          style={{ width: 140 }}
          onChange={(n) => persist({ historyLimit: n })}
          options={[20, 50, 100].map((n) => ({ value: n, label: `${n} 条` }))}
        />
      </Flex>
    </Card>
  )
}

/* ---------- 05 自动化规则 ---------- */
function AutoRulesPage({ notify }: any) {
  const [rules, setRules] = useState<ReplyRule[]>([])
  const [pub, setPub] = useState<PublishRule | null>(null)
  const [state, setState] = useState<AutoState>(DEFAULT_AUTO_STATE)
  const [draftContent, setDraftContent] = useState('')

  const refresh = () => {
    getReplyRules().then(setRules)
    getPublishRules().then((r) => setPub(r[0] ?? { id: 'default', enabled: false, contents: [], maxPerDay: 5 }))
    getAutoState().then((s) => setState({ ...DEFAULT_AUTO_STATE, ...s }))
  }
  useEffect(() => { refresh() }, [])

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)

  const addRule = () => {
    saveReplyRules([...rules, { id: uid(), enabled: true, channel: 'post', keywords: [], template: '', maxPerDay: 3 }]).then(refresh)
  }
  const updateRule = (i: number, patch: Partial<ReplyRule>) => {
    const next = rules.map((r, x) => (x === i ? { ...r, ...patch } : r))
    setRules(next)
    saveReplyRules(next)
  }
  const delRule = (i: number) => saveReplyRules(rules.filter((_r, x) => x !== i)).then(refresh)

  const saveLimits = (patch: Partial<AutoState>) => {
    const next = { ...state, ...patch }
    setState(next)
    saveAutoState(next)
    notify('已保存')
  }

  const savePublish = (next: PublishRule) => {
    setPub(next)
    savePublishRules([next]).then(() => notify('已保存'))
  }

  const addContents = () => {
    if (!pub) return
    const lines = draftContent.split('\n').map((l) => l.trim()).filter(Boolean)
    if (!lines.length) return
    if (pub.contents.length + lines.length > 50) { notify('内容池上限 50 条'); return }
    savePublish({ ...pub, contents: [...pub.contents, ...lines.map((t) => ({ id: uid(), text: t, used: false }))] })
    setDraftContent('')
  }

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>全局风控</h3>
            <p className="card-desc">硬性限制，保护你的账号符合 X 平台规则。自动化只入队草稿，发送必须人工逐条确认。</p>
          </div>
        </div>
        <div className="limit-grid">
          <div className="limit-tile">
            <label className="field-label">每日回复上限</label>
            <input className="input" type="number" min={1} max={50} value={state.maxRepliesPerDay}
              onChange={(e) => saveLimits({ maxRepliesPerDay: Math.max(1, Number(e.target.value) || 1) })} />
            <p className="field-hint">建议 ≤ 20。达到上限当日停止入队与确认。</p>
          </div>
          <div className="limit-tile">
            <label className="field-label">每日发布上限</label>
            <input className="input" type="number" min={1} max={20} value={state.maxPostsPerDay}
              onChange={(e) => saveLimits({ maxPostsPerDay: Math.max(1, Number(e.target.value) || 1) })} />
            <p className="field-hint">建议 ≤ 5。</p>
          </div>
          <div className="limit-tile">
            <label className="field-label">每日私信回复上限</label>
            <input className="input" type="number" min={1} max={30} value={state.maxDmsPerDay}
              onChange={(e) => saveLimits({ maxDmsPerDay: Math.max(1, Number(e.target.value) || 1) })} />
            <p className="field-hint">仅回复已打开的既有会话，绝不主动发起新私信。</p>
          </div>
          <div className="limit-tile">
            <label className="field-label">最小操作间隔（分钟）</label>
            <input className="input" type="number" min={5} max={240} value={state.minIntervalMin}
              onChange={(e) => saveLimits({ minIntervalMin: Math.max(5, Number(e.target.value) || 5) })} />
            <p className="field-hint">两次人工确认之间的最小间隔，静默时段按控制台配置生效。</p>
          </div>
        </div>
        <label className="field-label">告警记录</label>
        {state.alerts.length === 0 && <p className="muted empty">暂无告警。</p>}
        {state.alerts.slice(0, 10).map((a, i) => (
          <div className="list-item" key={i}><div className="item-text">⚠ {a.msg}<div className="item-meta">{new Date(a.time).toLocaleString('zh-CN')}</div></div></div>
        ))}
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>回复规则</h3>
            <p className="card-desc">检测到时间线推文命中关键词后，自动把回复模板入队待人工确认。支持 {'{author}'} {'{keyword}'} 占位符。</p>
          </div>
          <button className="btn btn-small btn-primary" onClick={addRule}>+ 新建规则</button>
        </div>
        {rules.length === 0 && <p className="muted empty">还没有规则。注意：关键词留空的规则不会触发。</p>}
        {rules.map((r, i) => (
          <div className={`rule-row${r.enabled ? '' : ' is-off'}`} key={r.id}>
            <div className="rule-toolbar">
              <span className={`status-chip${r.enabled ? ' on' : ' off'}`}>{r.enabled ? '启用中' : '已停用'}</span>
              <label className="switch">
                <input type="checkbox" checked={r.enabled} onChange={(e) => updateRule(i, { enabled: e.target.checked })} />
                <span className="switch-track"><i className="switch-knob" /></span>
              </label>
              <select className="select-input" value={r.channel ?? 'post'}
                onChange={(e) => updateRule(i, { channel: e.target.value as ReplyRule['channel'] })}>
                <option value="post">帖子回复</option>
                <option value="dm">私信回复</option>
              </select>
              <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder="触发关键词，逗号分隔"
                value={r.keywords.join(',')}
                onChange={(e) => updateRule(i, { keywords: e.target.value.split(/[,，]/).map((k) => k.trim()).filter(Boolean) })} />
              <input className="input" style={{ width: 74 }} type="number" min={1} max={20} value={r.maxPerDay}
                onChange={(e) => updateRule(i, { maxPerDay: Math.max(1, Number(e.target.value) || 1) })} />
              <span className="item-meta">条/天</span>
              <button className="link-btn danger" style={{ marginLeft: 'auto' }} onClick={() => delRule(i)}>删除</button>
            </div>
            <textarea className="text-area" rows={2} maxLength={280} placeholder="回复模板，例如：说得好！我也在关注 {keyword}，@{author} 有什么推荐吗？"
              value={r.template} onChange={(e) => updateRule(i, { template: e.target.value })} />
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>发布规则</h3>
            <p className="card-desc">预写并通过审核的原创内容池，按频率规则依次入队，人工确认后通过 X 官方发布框发出。发送后自动标记已用，禁止重复发布。</p>
          </div>
          {pub && (
            <label className="switch">
              <input type="checkbox" checked={pub.enabled} onChange={(e) => savePublish({ ...pub, enabled: e.target.checked })} />
              <span className="switch-track"><i className="switch-knob" /></span>
            </label>
          )}
        </div>
        {pub && (
          <>
            <div className="field">
              <label className="field-label">每日发布上限</label>
              <input className="input" type="number" min={1} max={10} value={pub.maxPerDay}
                onChange={(e) => savePublish({ ...pub, maxPerDay: Math.max(1, Number(e.target.value) || 1) })} />
            </div>
            <div className="field">
              <label className="field-label">内容池 <span className="field-count">{pub.contents.length}/50 · 已用 {pub.contents.filter((c) => c.used).length}</span></label>
              <textarea className="text-area" rows={4} value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                placeholder="每行一条原创帖文（≤280 字符），粘贴后点下方按钮加入内容池" />
              <div className="actions">
                <button className="btn" onClick={addContents}>加入内容池</button>
              </div>
            </div>
            {pub.contents.map((c) => (
              <div className="list-item" key={c.id}>
                <div className="item-text">
                  {c.used && <span className="tag">已发送</span>}
                  {c.text}
                </div>
                <div className="item-ops">
                  <button onClick={() => navigator.clipboard.writeText(c.text)}>复制</button>
                  <button className="danger" onClick={() => savePublish({ ...pub, contents: pub.contents.filter((x) => x.id !== c.id) })}>删除</button>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      <div className="card">
        <div className="card-head"><div><h3>合规说明</h3></div></div>
        <ul className="flow-list">
          <li className="flow-item"><span className="flow-mark" /><span>本插件不做无人值守自动发送：所有回复与发布均需人工逐条确认，符合 X 自动化规则。</span></li>
          <li className="flow-item"><span className="flow-mark" /><span>24 小时内相同内容禁止重复发送；内容池条目发送后即标记，不再入队。</span></li>
          <li className="flow-item"><span className="flow-mark" /><span>请确保发布内容为原创或已获授权，引用需注明来源，尊重他人知识产权。</span></li>
        </ul>
      </div>
    </>
  )
}

/* ---------- 智能体配置（三类独立智能体） ---------- */
function AgentsPage({ notify }: any) {
  const [a, setA] = useState<AgentPrompts>(DEFAULT_AGENTS)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [saveAt, setSaveAt] = useState(0)
  const saveTimer = useRef<number | undefined>(undefined)
  const saveStateTimer = useRef<number | undefined>(undefined)

  useEffect(() => { getAgents().then(setA) }, [])

  const persist = (patch?: Partial<AgentPrompts>, tip?: string) => {
    const next = patch ? { ...a, ...patch } : a
    setA(next)
    setSaveState('saving')
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveAgents(next).then(() => {
        setSaveState('saved')
        setSaveAt(Date.now())
        if (saveStateTimer.current) window.clearTimeout(saveStateTimer.current)
        saveStateTimer.current = window.setTimeout(() => setSaveState('idle'), 2500)
        if (tip) notify(tip)
      }).catch(() => {})
    }, 300)
  }

  const sections: { key: keyof AgentPrompts; title: string; desc: string; hint: string }[] = [
    {
      key: 'reply',
      title: '评论智能体 · 我去评论别人',
      desc: '在别人推文下回复时使用。控制接话方式、态度和边界，避免客套与 AI 腔。',
      hint: '建议写清：回应什么、说几句、禁止哪些套话（如“说得好”“学到了”）。',
    },
    {
      key: 'comment',
      title: '评论回复智能体 · 有人回复我的帖子',
      desc: '用户在你已发布的帖子下评论时使用。控制你怎么回他，像本人聊天。',
      hint: '建议写清：先接住对方观点、可追问、不敷衍、不用模板感谢。',
    },
    {
      key: 'write',
      title: '写文智能体 · 原创帖文',
      desc: 'AI 写作工作台生成原创帖文时使用。控制选题表达、语气与结构。',
      hint: '建议写清：人称、口语程度、必须带的具体细节、禁止的 AI 套话。',
    },
  ]

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>三类独立智能体</h3>
            <p className="card-desc">
              评论别人、回复我的评论、写原创帖文，各自使用独立的提示词；模型统一沿用「模型配置」。
              修改实时保存并立即生效。
            </p>
          </div>
        </div>
      </div>

      {sections.map((sec) => (
        <div className="card" key={sec.key}>
          <div className="card-head">
            <div>
              <h3>{sec.title}</h3>
              <p className="card-desc">{sec.desc}</p>
            </div>
            <div className="card-actions">
              <span className="count-chip">{a[sec.key].length} 字</span>
              <button className="btn btn-small" onClick={() => persist({ [sec.key]: DEFAULT_AGENTS[sec.key] } as Partial<AgentPrompts>, '已恢复默认提示词')}>恢复默认</button>
              <button className="btn btn-small btn-primary" onClick={() => persist({}, '已保存')}>保存</button>
            </div>
          </div>
          <textarea
            className="text-area"
            rows={9}
            maxLength={4000}
            value={a[sec.key]}
            onChange={(e) => persist({ [sec.key]: e.target.value } as Partial<AgentPrompts>)}
            placeholder={sec.hint}
          />
          <p className="field-hint">{sec.hint}</p>
        </div>
      ))}
    </>
  )
}

/* ---------- 07 内容过滤 ---------- */

// 关键词输入区：解决受控 textarea 回车被 split 吃掉的问题
// 方案：受控 value 保留换行（join('\n')），onChange **不做 split**，只把用户输入直接转成 keywords 数组
//       具体做法：split 时用的分隔符 **不包含 \n**，保留 \n → trim 时再把 \n 两端的词收出来
function KeywordTextarea({ rule, onUpdate }: {
  rule: { id: string; keywords: string[] }
  onUpdate: (patch: { keywords: string[] }, tip?: string) => void
}) {
  const [draft, setDraft] = useState<string>(rule.keywords.join('\n'))
  // rule.keywords 从 storage 变化时同步到 draft（避免 draft 陈旧）
  useEffect(() => {
    setDraft(rule.keywords.join('\n'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule.id, rule.keywords.length])

  // 把任意输入文本 → 干净的关键词数组
  const normalize = (text: string): string[] =>
    Array.from(new Set(
      text
        .split(/[\n,，、;；]+/)  // 只在换行/逗号/分号处拆，保留单个空格
        .map((k) => k.trim())
        .filter(Boolean)
    ))

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const text = e.target.value
    setDraft(text)                              // 先保留完整输入 → 受控 value 立即显示 → 回车能立刻看到换行
    const next = normalize(text)
    // 如果 normalize 出来的数组和当前 rule.keywords 不同 → 触发 persist
    const same = next.length === rule.keywords.length
      && next.every((w, i) => w === rule.keywords[i])
    if (!same) onUpdate({ keywords: next })
  }

  const handleBlur = () => {
    // 失焦时把残留的孤立换行/空格统一收束一次，保证最终落库干净
    const clean = normalize(draft)
    const cleanText = clean.join('\n')
    if (cleanText !== draft) setDraft(cleanText)
    const same = clean.length === rule.keywords.length
      && clean.every((w, i) => w === rule.keywords[i])
    if (!same) onUpdate({ keywords: clean }, '关键词已保存并生效')
  }

  return (
    <>
      <textarea
        className="text-area"
        rows={3}
        style={{ width: '100%', fontFamily: 'inherit' }}
        value={draft}
        placeholder={'例如：比特币\nUSDT\nWeb3'}
        onChange={handleChange}
        onBlur={handleBlur}
      />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
        {rule.keywords.map((kw, i) => (
          <Tag
            key={i}
            closable
            color="blue"
            onClose={() => {
              const next = rule.keywords.filter((_, idx) => idx !== i)
              onUpdate({ keywords: next }, next.length ? undefined : '所有关键词已移除')
            }}
          >
            {kw}
          </Tag>
        ))}
        {rule.keywords.length === 0 && <span className="muted" style={{ fontSize: 12 }}>暂无关键词，在上方 textarea 里每行输入一个词即可</span>}
      </div>
    </>
  )
}

function ContentFilterPage({ notify }: any) {
  const [cfg, setCfg] = useState<ModerationRules>(DEFAULT_CONTENT_FILTER)
  const [langCfg, setLangCfg] = useState<ReplyLangPrefs>(DEFAULT_REPLY_LANG_PREFS)
  const [acc, setAcc] = useState<AccountRules>(DEFAULT_ACCOUNT_RULES)
  const [testText, setTestText] = useState('')
  const [testHit, setTestHit] = useState<{ id: string; label: string } | null>(null)
  // 今日各语言已发送条数：用于直观看到占比是否在生效
  const [langToday, setLangToday] = useState<Record<string, number>>({})
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [saveAt, setSaveAt] = useState(0)
  const saveTimer = useRef<number | undefined>(undefined)
  const saveStateTimer = useRef<number | undefined>(undefined)

  const refreshLangToday = () => {
    getReplyLog().then((log) => {
      const start = new Date().setHours(0, 0, 0, 0)
      const c: Record<string, number> = {}
      for (const e of log) {
        if (Number(e.at) < start) continue
        const lg = String(e.lang || detectLang(String(e.postText || e.replyText || '')))
        c[lg] = (c[lg] || 0) + 1
      }
      setLangToday(c)
    }).catch(() => {})
  }

  useEffect(() => {
    getContentFilter().then(setCfg)
    getReplyLangPrefs().then(setLangCfg)
    getAccountRules().then(setAcc)
    refreshLangToday()
  }, [])

  const saveAcc = (next: AccountRules, tip?: string) => {
    setAcc(next)
    saveAccountRules(next).then(() => { if (tip) notify(tip) }).catch(() => {})
  }

  const saveLang = (next: ReplyLangPrefs, tip?: string) => {
    setLangCfg(next)
    saveReplyLangPrefs(next).then(() => { if (tip) notify(tip) }).catch(() => {})
  }
  const setLangWeight = (k: keyof ReplyLangPrefs['weights'], v: number | null) => {
    const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)))
    saveLang({ ...langCfg, weights: { ...langCfg.weights, [k]: n } })
  }

  // 实时保存：改动后 300ms 落库，后台与内容脚本监听 storage 立即生效
  const persist = (next: ModerationRules, tip?: string) => {
    setCfg(next)
    setSaveState('saving')
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveContentFilter(next).then(() => {
        setSaveState('saved')
        setSaveAt(Date.now())
        if (saveStateTimer.current) window.clearTimeout(saveStateTimer.current)
        saveStateTimer.current = window.setTimeout(() => setSaveState('idle'), 2500)
        if (tip) notify(tip)
      }).catch(() => {})
    }, 300)
  }

  // 测试匹配（依赖已保存的缓存，保存延迟 300ms，因此这里稍等再判定）
  useEffect(() => {
    const t = window.setTimeout(() => setTestHit(testText.trim() ? matchContentFilter(testText) : null), 450)
    return () => window.clearTimeout(t)
  }, [testText, cfg])

  const updateRule = (id: string, patch: Partial<FilterRule>, tip?: string) => {
    persist({ ...cfg, rules: cfg.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) }, tip)
  }
  const removeRule = (id: string) => {
    persist({ ...cfg, rules: cfg.rules.filter((r) => r.id !== id) }, '已删除规则')
  }
  const addRule = () => {
    const rule: FilterRule = { id: `rule_${Date.now()}`, label: '新分类', enabled: true, keywords: [] }
    persist({ ...cfg, rules: [...cfg.rules, rule] }, '已新增规则')
  }
  const resetRules = () => {
    persist({ ...DEFAULT_CONTENT_FILTER }, '已恢复默认过滤规则')
  }

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>账号类型规则</h3>
            <p className="card-desc">
              按账号类型直接跳过，永不评论：平台标记的垃圾/可疑/受限账号，以及你手动拉黑的账号。
              修改后实时保存并立即生效。
            </p>
          </div>
        </div>
        <div className="switch-row">
          <div className="switch-copy">
            <strong>不评论平台标记的垃圾/受限账号</strong>
            <span>识别「垃圾账号 / 可疑账号 / 账号已被限制 / 已暂停 / 敏感内容」等页面提示</span>
          </div>
          <label className="switch">
            <input type="checkbox" checked={acc.skipSpam} onChange={(e) => saveAcc({ ...acc, skipSpam: e.target.checked }, e.target.checked ? '已开启：垃圾/受限账号不评论' : '已关闭该规则')} />
            <span className="switch-track"><i className="switch-knob" /></span>
          </label>
        </div>
        <div className="switch-row">
          <div className="switch-copy">
            <strong>不评论已认证（蓝V）账号</strong>
            <span>开启后，带认证标识的账号一律不评论</span>
          </div>
          <label className="switch">
            <input type="checkbox" checked={acc.skipVerified} onChange={(e) => saveAcc({ ...acc, skipVerified: e.target.checked }, e.target.checked ? '已开启：蓝V账号不评论' : '已关闭该规则')} />
            <span className="switch-track"><i className="switch-knob" /></span>
          </label>
        </div>
        <label className="field-label" style={{ marginTop: 14 }}>账号黑名单（每行一个 @handle）</label>
        <textarea
          className="text-area"
          rows={3}
          style={{ width: '100%', fontFamily: 'inherit' }}
          value={acc.blockedHandles.join('\n')}
          onChange={(e) => setAcc({
            ...acc,
            blockedHandles: e.target.value.split(/[\n,，、;；\s]+/).map(normalizeHandle).filter(Boolean),
          })}
          onBlur={() => saveAcc(acc, '账号黑名单已保存')}
          placeholder={'例如：spamaccount\nbaduser'}
        />
        <p className="field-hint">共 {acc.blockedHandles.length} 个黑名单账号；也可以在侧边栏某条帖子点「不评论该账号」快速加入。</p>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>内容过滤总开关</h3>
            <p className="card-desc">
              命中任一启用分类的推文会被直接跳过：不进入待处理、不生成、不填入、不发送回复。
              修改后实时保存并立即生效，无需重启扩展。
            </p>
          </div>
          <span className={`status-chip${cfg.enabled ? ' on' : ' off'}`}>{cfg.enabled ? '已开启' : '已关闭'}</span>
          <label className="switch">
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => persist({ ...cfg, enabled: e.target.checked }, e.target.checked ? '内容过滤已开启' : '内容过滤已关闭')} />
            <span className="switch-track"><i className="switch-knob" /></span>
          </label>
        </div>
        <div className="actions" style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn btn-small btn-primary" onClick={addRule}>+ 新增分类规则</button>
          <button className="btn btn-small" onClick={resetRules}>恢复默认规则</button>
          <span className="item-meta">共 {cfg.rules.length} 条规则 · 启用 {cfg.rules.filter((r) => r.enabled).length} 条</span>
          {saveState !== 'idle' && (
            <span className="item-meta" style={{ color: saveState === 'saved' ? '#52c41a' : '#faad14' }}>
              {saveState === 'saved' ? `✓ 已保存 · ${new Date(saveAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '保存中…'}
            </span>
          )}
        </div>
      </div>

      {cfg.rules.map((rule) => (
        <div className={`rule-row${rule.enabled ? '' : ' is-off'}`} key={rule.id} style={{ padding: '16px 18px', background: 'var(--surface)', marginBottom: 12 }}>
          <div className="rule-toolbar">
            <input
              className="input"
              style={{ maxWidth: 220 }}
              value={rule.label}
              onChange={(e) => updateRule(rule.id, { label: e.target.value })}
              title="分类名称"
            />
            <span className={`status-chip${rule.enabled ? ' on' : ' off'}`}>{rule.enabled ? '启用中' : '已禁用'}</span>
            <label className="switch">
              <input type="checkbox" checked={rule.enabled} onChange={(e) => updateRule(rule.id, { enabled: e.target.checked })} />
              <span className="switch-track"><i className="switch-knob" /></span>
            </label>
            <span className="count-chip">{rule.keywords.length} 词</span>
            <button className="link-btn danger" style={{ marginLeft: 'auto' }} onClick={() => removeRule(rule.id)}>删除</button>
          </div>
          <label className="field-label">关键词（每行一个，或用逗号/分号分隔；英文按整词匹配）<span className="field-count">{rule.keywords.length} / 500</span></label>
          <KeywordTextarea rule={rule} onUpdate={(patch, tip) => updateRule(rule.id, patch, tip)} />
        </div>
      ))}

      <div className="card">
        <div className="card-head">
          <div>
            <h3>回复语言占比</h3>
            <p className="card-desc">
              决定评论哪些语言的帖子，以及各语言的条数比例。占比为 0 的语言完全不评论；
              某语言今日发够对应比例后会自动跳过该语言的帖子，直到整体比例回到配置值。
            </p>
          </div>
          <Flex align="center" gap={8}>
            <Tag color={langCfg.enabled ? 'green' : 'default'}>{langCfg.enabled ? '已开启' : '未启用（全部语言）'}</Tag>
            <Switch
              checked={langCfg.enabled}
              onChange={(v) => saveLang({ ...langCfg, enabled: v }, v ? '已开启回复语言占比' : '已关闭，所有语言都可评论')}
            />
          </Flex>
        </div>
        <div className="stats-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          {LANG_ORDER.map((k) => (
            <div className="stat" key={k}>
              <span className="stat-label">{LANG_LABEL[k]}</span>
              <Flex align="center" gap={6} style={{ marginTop: 6 }}>
                <InputNumber
                  size="small"
                  min={0}
                  max={100}
                  disabled={!langCfg.enabled}
                  value={langCfg.weights[k]}
                  onChange={(v) => setLangWeight(k, v)}
                  style={{ width: 86 }}
                />
                <span style={{ fontSize: 12, color: '#475569' }}>
                  %{langCfg.enabled && langTotalWeight(langCfg) > 0
                    ? ` · 实际 ${Math.round((langCfg.weights[k] / langTotalWeight(langCfg)) * 100)}%`
                    : ''}
                </span>
              </Flex>
              <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 4 }}>
                今日已发 {langToday[k] || 0} 条
              </div>
            </div>
          ))}
        </div>
        <p className="field-hint" style={{ marginTop: 10 }}>
          示例：中文 100% → 只评论中文帖；中文 90% + 英文 10% → 按条数严格维持比例，中文发够 90% 后会自动跳过中文帖，等英文帖补上比例再继续；
          某项为 0（如日文 0）→ 日文帖完全不评论、不生成、不发送。
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>规则测试</h3>
            <p className="card-desc">输入一段推文内容，实时查看是否会命中过滤规则、识别成什么语言，用来校准关键词、减少误判。</p>
          </div>
        </div>
        <textarea
          className="text-area"
          rows={3}
          style={{ width: '100%', fontFamily: 'inherit' }}
          placeholder="粘贴一条推文内容测试…"
          value={testText}
          onChange={(e) => setTestText(e.target.value)}
        />
        <div style={{ marginTop: 8, fontSize: 12.5, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {!cfg.enabled
            ? <Tag color="default">过滤总开关已关闭，当前不会拦截任何内容</Tag>
            : !testText.trim()
              ? <span className="muted">等待输入…</span>
              : testHit
                ? <Tag color="red">命中「{testHit.label}」，该推文会被跳过</Tag>
                : <Tag color="green">未命中，正常处理</Tag>}
          {testText.trim() && (
            <Tag color={isLangAllowed(detectLang(testText), langCfg) ? 'blue' : 'default'}>
              语言：{LANG_LABEL[detectLang(testText)]}
              {langCfg.enabled
                ? (isLangAllowed(detectLang(testText), langCfg) ? ' · 允许评论' : ' · 不评论该语言')
                : ''}
            </Tag>
          )}
        </div>
      </div>
    </>
  )
}

/* ---------- 06 历史与数据 ---------- */
function TodayUsage() {
  const [n, setN] = useState(0)
  useEffect(() => {
    chrome.storage.local.get('usage').then((r) => {
      if (r.usage?.date === new Date().toDateString()) setN(r.usage.count)
    })
  }, [])
  return <>{n}</>
}

function DataPage({ s, persist, notify }: any) {
  const av = getActiveVoice(s)
  const addToSamples = (text: string) => {
    if (av.samples.length >= 10) { notify('样本已满 10 条'); return }
    persist({
      voices: s.voices.map((x: any, i: number) => (i === s.activeVoiceIndex ? { ...x, samples: [...x.samples, text] } : x)),
    })
    notify('已加入当前档案的写作样本')
  }
  const clearHistory = async () => {
    if (!confirm('确定清空全部生成历史？不可恢复。')) return
    await persist({ history: [] })
    notify('已清空')
  }
  const clearAll = async () => {
    if (!confirm('确定清空所有本地数据（设置、样本、历史）？不可恢复。')) return
    await chrome.storage.local.clear()
    location.reload()
  }

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>生成历史</h3>
            <p className="card-desc">最近生成的候选记录，只保存在本机。</p>
          </div>
          <div className="card-actions">
            <button className="btn btn-small btn-danger" onClick={clearHistory}>清空历史</button>
          </div>
        </div>
        {s.history.length === 0 && <p className="muted empty">还没有生成记录。</p>}
        {s.history.map((h: HistoryEntry) => (
          <div className="list-item" key={h.id}>
            <div className="item-text">
              {h.replies.map((r: GeneratedReply) => (
                <div key={r.tone} style={{ marginBottom: 8 }}>
                  <span className="tag">{TONE_NAMES[r.tone]}</span>
                  {r.text}
                  <div className="item-ops" style={{ marginTop: 4 }}>
                    <button onClick={() => addToSamples(r.text)}>♡ 加入样本</button>
                    <button onClick={() => navigator.clipboard.writeText(r.text)}>复制</button>
                  </div>
                </div>
              ))}
              <div className="item-meta">
                {new Date(h.time).toLocaleString('zh-CN')} · {h.source || '原帖'}：{h.text.slice(0, 50)}
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>喜欢的回复 → 训练样本</h3>
            <p className="card-desc">把满意的生成结果加入写作样本，越用越像你。</p>
          </div>
          <span className="count-chip">{av.samples.length} / 10</span>
        </div>
        <div className="stats-grid">
          <div className="stat"><span className="stat-label">写作样本</span><strong className="stat-value">{av.samples.length}</strong></div>
          <div className="stat"><span className="stat-label">历史记录</span><strong className="stat-value">{s.history.length}</strong></div>
          <div className="stat"><span className="stat-label">今日已用</span><strong className="stat-value"><TodayUsage /></strong></div>
        </div>
        <p className="field-hint" style={{ marginTop: 8 }}>在历史记录中点「喜欢」的内容可加入样本；上限 10 条。</p>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>数据管理</h3>
            <p className="card-desc">全部数据保存在浏览器本地，可随时导出或清空。</p>
          </div>
          <div className="card-actions">
            <button className="btn btn-small" onClick={() => {
              const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' })
              const a = document.createElement('a')
              a.href = URL.createObjectURL(blob)
              a.download = `xai-backup-${Date.now()}.json`
              a.click()
            }}>导出全部数据</button>
            <button className="btn btn-small btn-danger" onClick={clearAll}>清空所有数据</button>
          </div>
        </div>
      </div>
    </>
  )
}

/* ---------- 06 灵感库 ---------- */
interface CollectSourceStat { name: string; label: string; count: number; error?: string }
interface CollectResult {
  ok: boolean
  total?: number
  added?: number
  skipped?: number
  stats?: CollectSourceStat[]
  error?: string
  log?: string[]
  at: number
}

function InspirationPage({ notify, bump }: any) {
  const [list, setList] = useState<Inspiration[]>([])
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'all' | 'unused' | 'used'>('all')
  const [domain, setDomain] = useState<string>('all')
  const [heat, setHeat] = useState<'all' | HeatLevel>('all')
  const [source, setSource] = useState<string>('all')
  const [collecting, setCollecting] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState('60')
  const [collectResult, setCollectResult] = useState<CollectResult | null>(null)
  // 采集进度：后台逐个平台推进时写入，这里实时显示当前阶段
  const [hotStage, setHotStage] = useState('')

  useEffect(() => { getInspirations().then(setList) }, [])
  useEffect(() => {
    const read = () => chrome.storage.local.get('hotCollectProgress')
      .then((r) => setHotStage(String((r as any)?.hotCollectProgress?.label || '')))
      .catch(() => {})
    read()
    const onChanged = (changes: any) => {
      if (changes.hotCollectProgress) setHotStage(String(changes.hotCollectProgress.newValue?.label || ''))
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  const refresh = () => getInspirations().then(setList)

  const visible = list.filter((x) => {
    if (filter === 'unused' && x.used) return false
    if (filter === 'used' && !x.used) return false
    if (domain !== 'all' && x.domain !== domain) return false
    if (heat !== 'all' && x.heatLevel !== heat) return false
    if (source !== 'all' && (x.source || 'x') !== source) return false
    if (q) {
      const hay = [x.text, x.title, x.author, x.url, x.domain, ...(x.topics || []), ...(x.tags || [])]
        .filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q.toLowerCase())) return false
    }
    return true
  })

  const toggleUsed = async (x: Inspiration) => {
    await updateInspiration(x.id, { used: !x.used })
    refresh(); bump()
  }
  const del = async (x: Inspiration) => {
    await removeInspirationByUrl(x.url)
    refresh(); bump()
    notify('已删除')
  }
  const clear = async () => {
    if (!confirm('确定清空灵感库？不可恢复。')) return
    await clearInspirations()
    refresh(); bump()
    notify('已清空')
  }
  const editTags = async (x: Inspiration) => {
    const input = prompt('标签（逗号分隔）', (x.tags ?? x.topics ?? []).join(','))
    if (input === null) return
    await updateInspiration(x.id, { tags: normalizeTags(input) })
    refresh(); bump()
    notify('标签已保存')
  }
  const collectHot = async () => {
    setCollecting(true)
    setCollectResult(null)
    try {
      const r: any = await chrome.runtime.sendMessage({
        type: 'XBD_COLLECT_START',
        limit: Number(limit) || 60,
        query: query.trim(),
      })
      if (r?.ok) {
        setCollectResult({ ok: true, total: r.total, added: r.added, skipped: r.skipped, stats: r.stats, log: r.log, at: Date.now() })
        notify(`采集完成：读取 ${r.total} 条，新增 ${r.added} 条`)
        refresh(); bump()
      } else {
        setCollectResult({ ok: false, error: r?.error || '采集失败', stats: r?.stats, log: r?.log, at: Date.now() })
        notify(r?.error || '采集失败')
      }
    } catch (e: any) {
      setCollectResult({ ok: false, error: e?.message || '采集失败', at: Date.now() })
      notify(e?.message || '采集失败')
    } finally {
      setCollecting(false)
    }
  }

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h3>灵感库</h3>
          <p className="card-desc">三种来源：X 帖子详情页点赞；X榜单推文榜（xbangdan.com/posts）；全网（模拟人工打开 Google / Bing / Yahoo 搜索 + 知乎/微博/百度/掘金/36氪热榜）。数据只保存在本机。</p>
        </div>
        <span className="count-chip">{list.length} / 600</span>
      </div>

      <div className="card-actions" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <button className="btn btn-primary btn-small" onClick={collectHot} disabled={collecting}>
          {collecting ? `采集中…${hotStage ? ` ${hotStage}` : ''}` : '采集热点（X榜单 + 全网）'}
        </button>
        <input className="input" style={{ width: 170 }} value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="关键词（可选，如 AI 视频）" />
        <select className="select-input" value={limit} onChange={(e) => setLimit(e.target.value)}>
          <option value="60">60 条</option>
          <option value="100">100 条</option>
          <option value="150">150 条</option>
        </select>
        <input className="input" style={{ flex: 1, minWidth: 160 }} type="search" placeholder="搜索正文、标题、作者、标签或链接"
          value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select-input" value={filter} onChange={(e) => setFilter(e.target.value as any)}>
          <option value="all">全部</option>
          <option value="unused">未使用</option>
          <option value="used">已使用</option>
        </select>
        <select className="select-input" value={domain} onChange={(e) => setDomain(e.target.value)}>
          <option value="all">全部领域</option>
          {DOMAIN_OPTIONS.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select className="select-input" value={heat} onChange={(e) => setHeat(e.target.value as any)}>
          <option value="all">全部热度</option>
          {(Object.keys(HEAT_LEVEL_LABEL) as HeatLevel[]).map((k) => <option key={k} value={k}>{HEAT_LEVEL_LABEL[k]}</option>)}
        </select>
        <select className="select-input" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="all">全部来源</option>
          {SOURCE_OPTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <button className="btn btn-small" onClick={() => {
          const blob = new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' })
          const a = document.createElement('a')
          a.href = URL.createObjectURL(blob)
          a.download = `inspirations-${Date.now()}.json`
          a.click()
        }}>导出</button>
        <button className="btn btn-small btn-danger" onClick={clear}>清空</button>
      </div>

      {collecting && (
        <p className="field-hint" style={{ marginBottom: 10 }}>
          正在模拟人工打开 Google / Bing / Yahoo 搜索并读取结果，同时抓取知乎/微博/百度/掘金/36氪热榜，约 20–60 秒，请稍候…
        </p>
      )}
      {collectResult && (
        <Alert
          style={{ marginBottom: 12 }}
          type={collectResult.ok ? 'success' : 'error'}
          showIcon
          closable
          onClose={() => setCollectResult(null)}
          message={collectResult.ok
            ? `采集完成：读取 ${collectResult.total ?? 0} 条，新增 ${collectResult.added ?? 0} 条，跳过 ${collectResult.skipped ?? 0} 条`
            : `采集失败：${collectResult.error || '未知错误'}`}
          description={
            <>
              {collectResult.stats && collectResult.stats.length > 0
                ? collectResult.stats.map((s) => `${s.label} ${s.count}${s.error ? '（失败）' : ''}`).join(' · ')
                : null}
              {collectResult.log && collectResult.log.length > 0 && (
                <details style={{ marginTop: 6 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 12 }}>查看采集日志（{collectResult.log.length} 步）</summary>
                  <pre style={{
                    margin: '6px 0 0', maxHeight: 240, overflow: 'auto', fontSize: 11.5, lineHeight: 1.55,
                    background: 'rgba(15,23,42,.04)', padding: 8, borderRadius: 6, whiteSpace: 'pre-wrap',
                  }}>{collectResult.log.join('\n')}</pre>
                </details>
              )}
            </>
          }
        />
      )}

      {visible.length === 0 && <p className="muted empty">还没有灵感。可以点上方「采集热点（X榜单 + 全网）」，或打开一条帖子详情页点赞收藏。</p>}
      {visible.map((x) => (
        <div className="list-item" key={x.id}>
          <div className="item-text">
            <span className="tag">{x.used ? '已使用' : '未使用'}</span>
            {x.source && x.source !== 'x' && (
              <span className="tag" style={{ marginLeft: 4 }}>{SOURCE_LABEL[x.source] || x.source}</span>
            )}
            {x.domain && <span className="tag" style={{ marginLeft: 4 }}>{x.domain}</span>}
            {x.heatLevel && <span className="tag" style={{ marginLeft: 4 }}>{HEAT_LEVEL_LABEL[x.heatLevel]}</span>}
            {x.freshness && <span className="tag" style={{ marginLeft: 4 }}>{FRESHNESS_LABEL[x.freshness]}</span>}
            {(x.tags || []).map((t) => <span className="tag" key={t} style={{ marginLeft: 4 }}>#{t}</span>)}
            {x.author && <span className="item-meta" style={{ display: 'inline' }}>@{x.author} · </span>}
            {x.title || x.text}
            <div className="item-meta">
              {x.heatLabel ? `${x.heatLabel}${x.heatUnit ? ' ' + x.heatUnit : ''} · ` : ''}
              {x.section ? `${x.section} · ` : ''}
              {new Date(x.time).toLocaleString('zh-CN')}
            </div>
            {x.heat != null && (
              <div className="item-meta">热度值 {x.heat.toLocaleString()}{x.topics?.length ? ` · 话题 ${x.topics.join(' / ')}` : ''}</div>
            )}
          </div>
          <div className="item-ops">
            <button onClick={() => navigator.clipboard.writeText(x.text)}>复制</button>
            <button onClick={() => editTags(x)}>标签</button>
            <button onClick={() => toggleUsed(x)}>{x.used ? '取消使用' : '标记已用'}</button>
            <button className="danger" onClick={() => del(x)}>删除</button>
          </div>
        </div>
      ))}
    </div>
  )
}

/* ---------- 07 AI 帖文创作 ---------- */
const PRESETS: Record<string, string> = {
  ai: 'AI 博主：分享 AI 工具实测、工作流、行业观察，语气专业但接地气，常用具体案例和数据',
  tech: '科技创业者：关注创业方法论、产品迭代、融资与团队管理，观点鲜明，敢于下判断',
  product: '产品经理：拆解产品设计决策、用户体验细节、需求取舍，善用对比和场景描述',
  funny: '搞笑博主：日常观察式幽默，自嘲与吐槽结合，短句节奏感强，有网感',
  finance: '财经博主：市场解读、投资逻辑、宏观经济，用词严谨，给数据来源，提示风险',
  general: '通用型：观点平衡，话题不限，务实表达，偶尔分享个人观察',
}

const HUMANIZE_LABEL: Record<'light' | 'standard' | 'strong', string> = {
  light: '轻度',
  standard: '标准',
  strong: '拉满',
}
const HUMANIZE_DESC: Record<'light' | 'standard' | 'strong', string> = {
  light: '少一点套话，整体仍偏工整',
  standard: '像真人发推，去套话、加细节',
  strong: '完全口语化，允许不完美，绝不喊口号',
}

// 生成过程阶段提示
const GEN_STEPS = [
  '正在读取素材与账号定位…',
  '正在调用写文智能体生成…',
  '正在换角度写 3 条…',
  '正在去 AI 味润色…',
  '正在保存到生成历史…',
]
// 长文一次只写一条
const GEN_STEPS_ARTICLE = [
  '正在读取素材与账号定位…',
  '正在调用写文智能体生成…',
  '正在写长文正文与标题…',
  '正在按全文总结封面画面…',
  '正在整理可发布稿件…',
]

// ---------- 长文封面 ----------
const ARTICLE_COVER_KEY = 'articleCoverDraft'

// 压缩为 dataURL，避免把大图塞进本地存储
async function fileToCoverDataUrl(file: Blob, maxW = 1280): Promise<string> {
  const raw: string = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = reject
      i.src = raw
    })
    const scale = Math.min(1, maxW / img.width)
    const w = Math.max(1, Math.round(img.width * scale))
    const h = Math.max(1, Math.round(img.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return raw
    ctx.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', 0.85)
  } catch {
    return raw
  }
}

function toLocalDateTimeInput(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

function fromLocalDateTimeInput(v: string): number {
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : 0
}

function SchedulePage({ notify }: any) {
  const [schedule, setSchedule] = useState<PublishSchedule>(DEFAULT_PUBLISH_SCHEDULE)
  const [input, setInput] = useState('')
  const [tab, setTab] = useState<'all' | 'waiting' | 'scheduled' | 'failed'>('all')
  const [intervalDraft, setIntervalDraft] = useState(DEFAULT_PUBLISH_SCHEDULE.intervalSec)
  const [publishGapDraft, setPublishGapDraft] = useState(DEFAULT_PUBLISH_SCHEDULE.publishGapSec)
  const [startModeDraft, setStartModeDraft] = useState<'now' | 'custom'>(DEFAULT_PUBLISH_SCHEDULE.startMode)
  const [startAtDraft, setStartAtDraft] = useState('')
  const [nowTick, setNowTick] = useState(Date.now())

  useEffect(() => {
    getPublishSchedule().then(setSchedule)
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[PUBLISH_SCHEDULE_KEY]) return
      const next = changes[PUBLISH_SCHEDULE_KEY].newValue as PublishSchedule | undefined
      setSchedule({ ...DEFAULT_PUBLISH_SCHEDULE, ...(next || {}) })
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  useEffect(() => {
    setIntervalDraft(schedule.intervalSec)
    setPublishGapDraft(schedule.publishGapSec)
    setStartModeDraft(schedule.startMode)
    setStartAtDraft(schedule.startAt ? toLocalDateTimeInput(schedule.startAt) : '')
  }, [schedule.intervalSec, schedule.publishGapSec, schedule.startMode, schedule.startAt])

  useEffect(() => {
    if (!schedule.nextRunAt) return
    setNowTick(Date.now())
    const t = window.setInterval(() => setNowTick(Date.now()), 250)
    return () => window.clearInterval(t)
  }, [schedule.nextRunAt])

  const countdown = schedule.nextRunAt ? Math.max(0, Math.ceil((schedule.nextRunAt - nowTick) / 1000)) : 0

  const pendingCount = schedule.items.filter((x) => x.status === 'pending').length
  const scheduledCount = schedule.items.filter((x) => x.status === 'scheduled').length
  const failedCount = schedule.items.filter((x) => x.status === 'failed').length
  const waitingCount = schedule.items.filter((x) => x.status === 'pending' || x.status === 'scheduling').length
  const tabItems = [...schedule.items]
    .filter((x) => {
      if (tab === 'waiting') return x.status === 'pending' || x.status === 'scheduling'
      if (tab === 'scheduled') return x.status === 'scheduled'
      if (tab === 'failed') return x.status === 'failed'
      return true
    })
    .sort((a, b) => a.scheduledAt - b.scheduledAt)

  const persist = async (next: PublishSchedule) => {
    const withTime = { ...next, updatedAt: Date.now() }
    await savePublishSchedule(withTime)
    setSchedule(withTime)
  }

  const importItems = async (start: boolean) => {
    const items = applyScheduleTimes(parseScheduledPosts(input), schedule)
    if (!items.length) {
      notify('没有识别到稿件，请使用「## 01 · 22:45 · 问答」这样的标题格式')
      return
    }
    await persist({ ...schedule, enabled: start, items, nextRunAt: 0 })
    if (start) {
      chrome.runtime.sendMessage({ type: 'XENV_RUN_PUBLISH_SCHEDULE' }).catch(() => {})
      setInput('')
    }
    notify(start ? `已导入 ${items.length} 条，正在逐条创建 X 原生排期` : `已导入 ${items.length} 条，确认后点「开始排期」`)
  }

  const saveSettings = async () => {
    const intervalSec = Math.max(5, Number(intervalDraft) || 20)
    const publishGapSec = Math.max(5, Number(publishGapDraft) || 90)
    const startMode = startModeDraft
    const startAt = startMode === 'custom'
      ? Math.max(fromLocalDateTimeInput(startAtDraft), Date.now() + 60_000)
      : 0
    const next = { ...schedule, intervalSec, publishGapSec, startMode, startAt }
    const items = applyScheduleTimes(next.items, next)
    await persist({ ...next, items })
    if (startMode === 'custom') setStartAtDraft(toLocalDateTimeInput(startAt))
    notify('间隔与发布时间设置已保存')
  }

  const settingsDirty = Number(intervalDraft) !== schedule.intervalSec
    || Number(publishGapDraft) !== schedule.publishGapSec
    || startModeDraft !== schedule.startMode
    || (startModeDraft === 'custom' && fromLocalDateTimeInput(startAtDraft) !== schedule.startAt)

  const start = async () => {
    const items = applyScheduleTimes(schedule.items, schedule)
    await persist({ ...schedule, items, enabled: true, nextRunAt: 0 })
    chrome.runtime.sendMessage({ type: 'XENV_RUN_PUBLISH_SCHEDULE' }).catch(() => {})
    notify('开始逐条创建 X 原生预排期帖子')
  }

  const pause = async () => {
    // 暂停时把“排期中”还原为待排期，避免队列停了但开始按钮仍是禁用状态
    const items = schedule.items.map((x) =>
      x.status === 'scheduling' ? { ...x, status: 'pending' as const } : x)
    await persist({ ...schedule, enabled: false, items, nextRunAt: 0 })
    notify('已暂停，剩余稿件保留在待排期队列')
  }

  const retryFailed = async () => {
    const items = schedule.items.map((x) => (x.status === 'failed' ? { ...x, status: 'pending' as const, error: undefined } : x))
    await persist({ ...schedule, items })
    notify('失败项已移入等待队列，点「开始排期」后统一处理')
  }

  const retryOne = async (id: string) => {
    const items = schedule.items.map((x) =>
      x.id === id ? { ...x, status: 'pending' as const, error: undefined } : x)
    await persist({ ...schedule, items })
    notify('已移入等待队列，点「开始排期」后统一处理')
  }

  const removeItem = async (id: string) => {
    await persist({ ...schedule, items: schedule.items.filter((x) => x.id !== id) })
  }

  const clearScheduled = async () => {
    await persist({ ...schedule, items: schedule.items.filter((x) => x.status !== 'scheduled') })
    notify('已清理已排期记录')
  }

  const running = schedule.enabled || schedule.items.some((x) => x.status === 'scheduling')
  const statusText = running ? '正在排期' : pendingCount ? '队列已暂停' : schedule.items.length ? '队列已完成' : '等待导入'
  const recognizedCount = input.trim() ? parseScheduledPosts(input).length : 0
  const statusMeta = (status: string) => {
    if (status === 'scheduled') return { cls: 'is-ok', label: '已排期' }
    if (status === 'scheduling') return { cls: 'is-run', label: '排期中' }
    if (status === 'failed') return { cls: 'is-fail', label: '排期失败' }
    return { cls: 'is-wait', label: '待排期' }
  }

  return (
    <div className="sched-page">
      <header className="sched-head">
        <div>
          <span className="sched-eyebrow">X NATIVE SCHEDULE</span>
          <h2 className="sched-title">批量定时发布</h2>
          <p className="sched-sub">粘贴多条稿件，逐条创建 X 原生「预排期帖子」。插件只负责排期，真正的发布时间由 X 执行。</p>
        </div>
        <div className="sched-head-right">
          <div className={`sched-status${running ? ' is-running' : ''}`}>
            <span className="sched-status-dot" />
            {statusText}
          </div>
          <div className="sched-metrics">
            <span><b>{schedule.items.length}</b>总条数</span>
            <span><b>{scheduledCount}</b>成功</span>
            <span><b>{failedCount}</b>失败</span>
          </div>
        </div>
      </header>

      <div className="sched-grid">
        <aside className="sched-left">
          <div className="sched-pad">
            <div className="sched-label-row">
              <span className="sched-label">稿件粘贴区</span>
              <span className="sched-count">{recognizedCount ? `已识别 ${recognizedCount} 条` : '等待粘贴'}</span>
            </div>
            <textarea
              className="sched-textarea"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={'## 12 · 01:30 · 问答\n正文内容……\n\n### 002 · AI 工具\n正文内容……'}
            />
            <details className="sched-details">
              <summary>查看格式示例</summary>
              <div className="sched-format">{'## 12 · 01:30 · 问答\n正文内容……\n\n### 002 · AI 工具\n正文内容……\n\n## 003｜22:45｜效率'}</div>
            </details>
            <div className="sched-actions">
              <button className="sched-primary" disabled={!input.trim()} onClick={() => importItems(false)}>
                导入即可
              </button>
              <button className="sched-ghost" disabled={!input.trim()} onClick={() => setInput('')}>清空</button>
            </div>
          </div>

          <div className="sched-params">
            <div className="sched-param-stack">
              <div className="sched-param-label">开始发布时间</div>
              <div className="sched-param-desc">默认按当前时间开始；也可以单独指定第一天的发布时间</div>
              <div className="sched-start-mode">
                <button
                  className={`sched-start-btn${startModeDraft === 'now' ? ' is-active' : ''}`}
                  onClick={() => setStartModeDraft('now')}
                >
                  从现在开始
                </button>
                <button
                  className={`sched-start-btn${startModeDraft === 'custom' ? ' is-active' : ''}`}
                  onClick={() => {
                    setStartModeDraft('custom')
                    if (!startAtDraft) setStartAtDraft(toLocalDateTimeInput(Date.now() + 5 * 60_000))
                  }}
                >
                  指定时间
                </button>
              </div>
              {startModeDraft === 'custom' && (
                <input
                  type="datetime-local"
                  className="sched-datetime"
                  value={startAtDraft}
                  onChange={(e) => setStartAtDraft(e.target.value)}
                />
              )}
            </div>

            <div className="sched-param">
              <div>
                <div className="sched-param-label">排期操作间隔</div>
                <div className="sched-param-desc">上一条点击「安排表」成功后，等待这么久再处理下一条</div>
              </div>
              <div className="sched-param-input">
                <InputNumber
                  min={5}
                  max={600}
                  step={5}
                  value={intervalDraft}
                  onChange={(v) => setIntervalDraft(Math.max(5, Number(v) || 5))}
                />
                <span className="sched-unit">秒</span>
              </div>
            </div>

            <div className="sched-param">
              <div>
                <div className="sched-param-label">发布间隔</div>
                <div className="sched-param-desc">每条计划发布时间之间的间隔</div>
              </div>
              <div className="sched-param-input">
                <InputNumber
                  min={5}
                  max={86400}
                  step={30}
                  value={publishGapDraft}
                  onChange={(v) => setPublishGapDraft(Math.max(5, Number(v) || 90))}
                />
                <span className="sched-unit">秒</span>
              </div>
            </div>

            <div className="sched-controls">
              <button
                className="sched-ghost"
                style={{ flex: 1, minHeight: 38 }}
                disabled={!settingsDirty}
                onClick={saveSettings}
              >
                {settingsDirty ? '保存设置' : '设置已保存'}
              </button>
              <button
                className="sched-primary"
                style={{ flex: 1.35, minHeight: 38 }}
                disabled={schedule.enabled || !pendingCount}
                onClick={start}
              >
                {schedule.enabled ? '排期进行中' : scheduledCount > 0 ? '继续排期' : '开始排期'}
              </button>
              <button className="sched-ghost" style={{ minHeight: 38 }} disabled={!running} onClick={pause}>
                暂停
              </button>
            </div>
            {schedule.enabled && countdown > 0 && (
              <div className="sched-countdown">
                下一条将在 <b>{countdown}</b> 秒后开始
              </div>
            )}
            <p className="sched-note">
              间隔设置修改后需点「保存间隔设置」。每条都会在 X 发帖框里点两次「安排表」；按暂停后可点「继续排期」。
            </p>
          </div>
        </aside>

        <section className="sched-right">
          <div className="sched-queue-head">
            <div className="sched-queue-title">
              <h3>排期队列</h3>
              <p>按计划时间从早到晚提交，可随时暂停或重试失败项。</p>
            </div>
            <div className="sched-queue-actions">
              {failedCount > 0 && (
                <button className="sched-op is-primary" onClick={retryFailed}>重试失败 {failedCount}</button>
              )}
              {scheduledCount > 0 && (
                <button className="sched-op" onClick={clearScheduled}>清理已排期</button>
              )}
            </div>
          </div>

          <div className="sched-tabs">
            {([
              ['all', '全部', schedule.items.length],
              ['waiting', '等待', waitingCount],
              ['scheduled', '成功', scheduledCount],
              ['failed', '失败', failedCount],
            ] as const).map(([key, label, count]) => (
              <button
                key={key}
                className={`sched-tab${tab === key ? ' is-active' : ''}`}
                onClick={() => setTab(key)}
              >
                {label}<span className="sched-tab-count">{count}</span>
              </button>
            ))}
          </div>

          {tabItems.length === 0 ? (
            <div className="sched-empty">
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M8 2v4M16 2v4M3 9h18M8 13h8M8 17h5" />
              </svg>
              <b>{schedule.items.length === 0 ? '还没有排期稿件' : '当前分类没有稿件'}</b>
              {schedule.items.length === 0 ? '左侧粘贴稿件后，点「导入并创建 X 排期」' : '切换上方 Tab 查看其他状态'}
            </div>
          ) : (
            <div className="sched-list">
              {tabItems.map((x) => {
                const meta = statusMeta(x.status)
                return (
                  <div className={`sched-row${x.status === 'scheduling' ? ' is-running' : ''}`} key={x.id}>
                    <div className="sched-seq">{x.seq}</div>
                    <div className="sched-content">
                      <div className="sched-meta">
                        <span className={`sched-badge ${meta.cls}`}>{meta.label}</span>
                        {x.time && <span className="sched-time">{x.time}</span>}
                        {x.type && <span className="sched-type">{x.type}</span>}
                      </div>
                      <div className="sched-text">{x.text}</div>
                      <div className="sched-plan">
                        计划发布 {new Date(x.scheduledAt).toLocaleString('zh-CN', {
                          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
                        })}
                        {' · '}{x.text.length} 字
                      </div>
                      {x.error && <div className="sched-error">{x.error}</div>}
                    </div>
                    <div className="sched-row-ops">
                      {x.status === 'failed' && (
                        <button className="sched-op is-primary" onClick={() => retryOne(x.id)}>重新排期</button>
                      )}
                      {x.status !== 'scheduling' && (
                        <button className="sched-op is-danger" onClick={() => removeItem(x.id)}>删除</button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function WorkbenchPage({ s, notify, inspVersion }: any) {
  const [list, setList] = useState<Inspiration[]>([])
  const [selected, setSelected] = useState<Inspiration[]>([])
  // 自定义素材：不受灵感库限制，直接手填/粘贴
  const [customs, setCustoms] = useState<{ key: string; text: string }[]>([])
  const [customText, setCustomText] = useState('')
  const [preset, setPreset] = useState('')
  const [profile, setProfile] = useState('')
  const [mode, setMode] = useState<'post' | 'article'>('post')
  const [articleWords, setArticleWords] = useState(1000)
  const [article, setArticle] = useState<GeneratedArticle | null>(null)
  const [cover, setCover] = useState<{ dataUrl: string; prompt: string }>({ dataUrl: '', prompt: '' })
  const [coverBusy, setCoverBusy] = useState(false)
  const [coverAiBusy, setCoverAiBusy] = useState(false)
  const coverRef = useRef(cover)
  const coverInputRef = useRef<HTMLInputElement | null>(null)
  const [length, setLength] = useState<'short' | 'medium' | 'long'>('medium')
  const [language, setLanguage] = useState<'auto' | 'zh' | 'en'>('auto')
  // 写作提示词统一在「设置中心 → 智能体配置 → 写文智能体」维护
  const [humanize, setHumanize] = useState<'light' | 'standard' | 'strong'>('strong')
  const [edits, setEdits] = useState<Record<number, string>>({})
  const [editingIdx, setEditingIdx] = useState(-1)
  const [results, setResults] = useState<GeneratedPost[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [genStep, setGenStep] = useState(0)
  const [genElapsed, setGenElapsed] = useState(0)
  const [err, setErr] = useState('')
  // 评分 / 发布 / 监控 / 历史
  const [scores, setScores] = useState<PostScore[] | null>(null)
  const [bestIndex, setBestIndex] = useState(-1)
  const [scoring, setScoring] = useState(false)
  const [publishing, setPublishing] = useState<string | null>(null)
  const [tasks, setTasks] = useState<PublishTask[]>([])
  const [commentSet, setCommentSet] = useState<CommentReplySettings>(DEFAULT_COMMENT_SETTINGS)
  const [batches, setBatches] = useState<DraftBatch[]>([])
  const [currentBatchId, setCurrentBatchId] = useState('')
  const [publishModal, setPublishModal] = useState<null | {
    batchId: string; index: number; angle: string; text: string; inspirationIds?: number[]
  }>(null)
  const [articleModal, setArticleModal] = useState<null | { title: string; body: string; coverDataUrl?: string }>(null)
  const [articlePublishing, setArticlePublishing] = useState(false)
  const [articleStatus, setArticleStatus] = useState<{ ok: boolean; msg: string } | null>(null)

  useEffect(() => { getInspirations().then(setList) }, [inspVersion])

  const refreshBatches = () => getDraftBatches().then(setBatches)

  // 生成进度：按耗时推进阶段提示（模型单次调用，无可细分事件）
  useEffect(() => {
    if (!loading) { setGenStep(0); setGenElapsed(0); return }
    const steps = mode === 'article' ? GEN_STEPS_ARTICLE : GEN_STEPS
    const t0 = Date.now()
    const tick = setInterval(() => {
      const sec = Math.floor((Date.now() - t0) / 1000)
      setGenElapsed(sec)
      setGenStep(Math.min(steps.length - 1, Math.floor(sec / 4)))
    }, 500)
    return () => clearInterval(tick)
  }, [loading, mode])

  useEffect(() => {
    getPublishTasks().then(setTasks)
    getCommentReplySettings().then(setCommentSet)
    getDraftBatches().then(setBatches)
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return
      if (changes[PUBLISH_TASKS_KEY]) setTasks((changes[PUBLISH_TASKS_KEY].newValue as PublishTask[]) ?? [])
      if (changes[COMMENT_SETTINGS_KEY]) {
        setCommentSet({ ...DEFAULT_COMMENT_SETTINGS, ...(changes[COMMENT_SETTINGS_KEY].newValue || {}) })
      }
      if (changes[DRAFT_HISTORY_KEY]) setBatches((changes[DRAFT_HISTORY_KEY].newValue as DraftBatch[]) ?? [])
      // 跳转发帖页后完成的发布结果
      const pr = changes.lastPublishResult?.newValue as any
      if (pr?.at && Date.now() - Number(pr.at) < 180_000) {
        getPublishTasks().then(setTasks)
        if (pr.batchId) {
          recordDraftPublish(String(pr.batchId), {
            index: Number(pr.postIndex) || 0,
            at: Date.now(),
            ok: !!pr.ok,
            postId: pr.postId,
            url: pr.url,
            error: pr.error,
          }).then(refreshBatches).catch(() => {})
        }
        notify(pr.ok
          ? (pr.kind === 'article'
            ? (pr.warning ? `长文已发布：${pr.warning}` : '长文发布成功')
            : pr.postId ? '发布成功，已建立监控任务' : '发布成功（未解析到帖子链接）')
          : (pr.error || '发布失败'))
        if (pr.kind === 'article') {
          setArticlePublishing(false)
          setArticleStatus({
            ok: !!pr.ok,
            msg: pr.ok ? (pr.warning || '长文发布成功') : (pr.error || '发布失败'),
          })
        }
      }
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  const togglePick = (x: Inspiration) => {
    setSelected((cur) => cur.some((y) => y.id === x.id) ? cur.filter((y) => y.id !== x.id) : [...cur, x])
  }

  const addCustom = () => {
    const text = customText.trim()
    if (!text) return
    setCustoms((cur) => [...cur, { key: `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text }])
    setCustomText('')
  }

  const removeCustom = (key: string) => setCustoms((cur) => cur.filter((c) => c.key !== key))

  // 切换短文/长文：清空上一模式的结果，避免混淆
  const switchMode = (m: 'post' | 'article') => {
    if (m === mode) return
    setMode(m)
    setResults(null)
    setArticle(null)
    setScores(null)
    setBestIndex(-1)
    setEdits({})
    setEditingIdx(-1)
    setErr('')
  }

  const persistCover = async (next: { dataUrl: string; prompt: string }) => {
    coverRef.current = next
    setCover(next)
    await chrome.storage.local.set({ [ARTICLE_COVER_KEY]: { ...next, at: Date.now() } }).catch(() => {})
  }

  const onPickCover = async (file?: File | null) => {
    if (!file) return
    try {
      const dataUrl = await fileToCoverDataUrl(file)
      await persistCover({ ...coverRef.current, dataUrl })
      notify('封面已更新')
    } catch {
      notify('图片读取失败，请重试')
    }
  }

  // 从剪贴板读取封面：豆包里复制图片后切回本页自动填入
  const fillCoverFromClipboard = async (manual = false): Promise<boolean> => {
    if (!navigator.clipboard?.read) {
      if (manual) notify('当前浏览器不支持读取剪贴板，请点击封面上传图片')
      return false
    }
    try {
      const items = await navigator.clipboard.read()
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'))
        if (!type) continue
        const blob = await item.getType(type)
        const dataUrl = await fileToCoverDataUrl(blob)
        await persistCover({ ...coverRef.current, dataUrl })
        notify('已从剪贴板填入封面')
        return true
      }
      if (manual) notify('剪贴板里没有图片，请先在豆包复制生成的图')
    } catch {
      if (manual) notify('无法读取剪贴板，请点击封面上传图片')
    }
    return false
  }

  // AI 自动写封面提示词（遵循 X 封面风格模板）
  const aiWriteCoverPrompt = async (): Promise<string> => {
    const src = article
    if (!src || (!src.title.trim() && !src.body.trim())) {
      notify('请先生成长文，再让 AI 写封面提示词')
      return ''
    }
    setCoverAiBusy(true)
    try {
      const text = await generateCoverPrompt({
        title: src.title,
        body: src.body,
        profile: profile.trim() || PRESETS[preset] || '',
      }, s)
      await persistCover({ dataUrl: coverRef.current.dataUrl, prompt: text })
      notify('AI 已写好封面提示词')
      return text
    } catch (e: any) {
      notify(e?.message || 'AI 写提示词失败')
      return ''
    } finally {
      setCoverAiBusy(false)
    }
  }

  const generateCover = async () => {
    let prompt = cover.prompt.trim()
    if (!prompt) {
      // 没填就让 AI 按长文内容 + X 封面模板自动写
      prompt = await aiWriteCoverPrompt()
      if (!prompt) return
    }
    setCoverBusy(true)
    try {
      // 备份到剪贴板：豆包表单结构变化时用户可直接粘贴
      try { await navigator.clipboard.writeText(prompt) } catch { /* noop */ }
      const full = `生成一张 X 文章封面图，横版 16:9：${prompt}`
      const r: any = await chrome.runtime.sendMessage({ type: 'XENV_DOUBAO_IMAGE', prompt: full })
      if (r?.ok) notify('已打开豆包并自动填入提示词；生成后复制图片，回到本页会自动填入封面')
      else notify(r?.error || '打开豆包失败，提示词已复制到剪贴板')
    } catch (e: any) {
      notify(e?.message || '打开豆包失败')
    } finally {
      setCoverBusy(false)
    }
  }

  // 载入封面草稿
  useEffect(() => {
    chrome.storage.local.get(ARTICLE_COVER_KEY).then((r) => {
      const v = (r as any)?.[ARTICLE_COVER_KEY]
      if (!v) return
      const next = { dataUrl: String(v.dataUrl || ''), prompt: String(v.prompt || '') }
      coverRef.current = next
      setCover(next)
    }).catch(() => {})
  }, [])

  // 从豆包切回本页：若还没有封面，尝试自动读取剪贴板图片
  useEffect(() => {
    if (mode !== 'article') return
    const onFocus = () => {
      if (document.visibilityState !== 'visible') return
      if (coverRef.current.dataUrl) return
      fillCoverFromClipboard(false)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [mode])

  // Ctrl+V 图片直接填入封面
  useEffect(() => {
    if (mode !== 'article') return
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items || []).find((i) => i.type.startsWith('image/'))
      if (!item) return
      const file = item.getAsFile()
      if (file) {
        e.preventDefault()
        onPickCover(file)
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [mode])


  const gen = async () => {
    if (!s.apiKey) { setErr('请先在「模型配置」填写 API Key'); return }
    const profileText = profile.trim() || PRESETS[preset]
    if (!profileText) { setErr('请选择账号定位预设或填写自定义创作风格'); return }
    const picked = selected
    const customsText = customs.map((c) => c.text.trim()).filter(Boolean)
    const useFallback = picked.length === 0 && customsText.length === 0
    const fallbackList = useFallback ? list.filter((x) => !x.used).slice(0, 10) : []
    const materials = [
      ...picked.map((m) => ({ id: m.id as number, author: m.author, text: m.text })),
      ...customsText.map((text) => ({ id: undefined as number | undefined, author: '自定义', text })),
      ...fallbackList.map((m) => ({ id: m.id as number, author: m.author, text: m.text })),
    ]
    if (materials.length === 0) { setErr('请先在灵感库收藏素材，或手动填写/选择素材'); return }
    setErr(''); setLoading(true); setResults(null); setEdits({}); setEditingIdx(-1)
    try {
      if (mode === 'article') {
        setArticle(null); setScores(null); setBestIndex(-1)
        const a = await generateArticle(
          {
            materials: materials.map((m) => ({ author: m.author, text: m.text })),
            profile: profileText,
            length: 'long',
            language,
            humanize,
            words: articleWords,
          },
          s
        )
        setArticle(a)
        // 封面提示词由 AI 随长文一并生成（可再手动改或 AI 重写）
        if (a.coverPrompt) await persistCover({ dataUrl: coverRef.current.dataUrl, prompt: a.coverPrompt })
        for (const m of picked) await updateInspiration(m.id, { used: true, usedAt: Date.now() })
        getInspirations().then(setList)
        notify('长文已生成，可改稿后发布到 X 长文')
        return
      }
      const posts = await generatePosts(
        {
          materials: materials.map((m) => ({ author: m.author, text: m.text })),
          profile: profileText,
          length,
          language,
          humanize,
        },
        s
      )
      setResults(posts)
      setScores(null)
      setBestIndex(-1)
      // 生成成功 → 灵感库素材标记已使用 + 落历史，可随时回看/重新发布
      for (const m of picked) await updateInspiration(m.id, { used: true, usedAt: Date.now() })
      getInspirations().then(setList)
      const batch = await addDraftBatch({
        id: `b_${Date.now()}`,
        createdAt: Date.now(),
        profile: profileText,
        angles: posts.map((p) => p.angle),
        posts,
        inspirationIds: picked.map((m) => m.id),
      })
      setCurrentBatchId(batch.id)
      refreshBatches()
      notify('生成成功，已保存到「生成历史」，可随时重新发布')
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setLoading(false)
    }
  }

  // AI 综合评分：开头吸引力 / 信息密度 / 互动潜力 / 合规风险
  const scoreAll = async () => {
    if (!results?.length) return
    setErr(''); setScoring(true)
    try {
      const r = await scorePosts(results, s)
      setScores(r.scores)
      setBestIndex(r.bestIndex)
      if (currentBatchId) {
        await patchDraftBatch(currentBatchId, { scores: r.scores, bestIndex: r.bestIndex })
        refreshBatches()
      }
      notify(r.pickedBy === 'ai' ? 'AI 评分完成，已选出最优一条' : 'AI 暂不可用，已用本地规则评分')
    } catch (e: any) {
      setErr(e?.message || '评分失败')
    } finally {
      setScoring(false)
    }
  }

  // 打开自定义发布弹窗（替代浏览器 confirm）
  const openPublish = (batchId: string, index: number, angle: string, text: string, inspirationIds?: number[]) => {
    if (!batchId) { setErr('请先生成内容并保存到历史'); return }
    if (text.length > 280) { setErr('该条超过 280 字，免费账号无法发布，请改选短/中稿'); return }
    setErr('')
    setPublishModal({ batchId, index, angle, text, inspirationIds })
  }

  // 确认发布：后台聚焦 x.com → 自动打开发帖窗口 → 自动粘贴 → 自动点击发布
  const doPublish = async () => {
    const m = publishModal
    if (!m) return
    setPublishModal(null)
    const key = `${m.batchId}:${m.index}`
    setPublishing(key)
    setErr('')
    try {
      const r: any = await chrome.runtime.sendMessage({
        type: 'XENV_PUBLISH_POST',
        text: m.text,
        typing: true,
        angle: m.angle,
        inspirationIds: m.inspirationIds,
        batchId: m.batchId,
        postIndex: m.index,
      })
      if (r?.ok) {
        await recordDraftPublish(m.batchId, { index: m.index, at: Date.now(), ok: true, postId: r.postId, url: r.url })
        refreshBatches()
        notify(r.postId ? '发布成功，已建立数据监控任务' : '发布成功（未解析到帖子链接，监控待确认）')
        getPublishTasks().then(setTasks)
      } else if (r?.code === 'NAVIGATING') {
        notify('已打开发帖窗口，正在自动粘贴并点击发布…')
      } else {
        await recordDraftPublish(m.batchId, { index: m.index, at: Date.now(), ok: false, error: r?.error || '发布失败' })
        refreshBatches()
        setErr(r?.error || '发布失败')
      }
    } catch (e: any) {
      await recordDraftPublish(m.batchId, { index: m.index, at: Date.now(), ok: false, error: e?.message || '发布失败' })
      refreshBatches()
      setErr(e?.message || '发布失败')
    } finally {
      setPublishing(null)
    }
  }

  // 确认发布长文：打开 /compose/articles → 自动填写标题正文 → 点击发布
  const doPublishArticle = async () => {
    const m = articleModal
    if (!m) return
    if (!m.title.trim() || !m.body.trim()) { setErr('标题和正文不能为空'); setArticleModal(null); return }
    setArticleModal(null)
    setArticlePublishing(true)
    setErr('')
    let navigating = false
    try {
      const r: any = await chrome.runtime.sendMessage({
        type: 'XENV_PUBLISH_ARTICLE',
        title: m.title.trim(),
        body: m.body.trim(),
        coverDataUrl: m.coverDataUrl || '',
        typing: true,
      })
      if (r?.ok) {
        notify('长文发布成功')
      } else if (r?.code === 'NAVIGATING') {
        navigating = true
        notify('已打开发布长文页，正在自动填写并发布…')
      } else {
        setErr(r?.error || '发布长文失败')
        setArticleStatus({ ok: false, msg: r?.error || '发布长文失败' })
      }
    } catch (e: any) {
      setErr(e?.message || '发布长文失败')
      setArticleStatus({ ok: false, msg: e?.message || '发布长文失败' })
    } finally {
      if (!navigating) setArticlePublishing(false)
    }
  }

  const refreshMetrics = async () => {
    try {
      const r: any = await chrome.runtime.sendMessage({ type: 'XENV_REFRESH_METRICS' })
      if (r?.ok) notify(`已刷新（扫描 ${r.scanned ?? 0} 条）`)
      else notify(r?.error || '刷新失败，请先打开 x.com 页面')
    } catch (e: any) {
      notify(e?.message || '刷新失败')
    }
  }

  const patchComment = async (patch: Partial<CommentReplySettings>) => {
    const next = { ...commentSet, ...patch }
    setCommentSet(next)
    await saveCommentReplySettings(next)
    notify('已保存')
  }

  const publishOf = (b: DraftBatch, index: number) => (b.publishes || []).find((x) => x.index === index)

  const summary: PublishSummary = summarizeTasks(tasks)
  // 取最终稿（用户可能在结果区改过）
  const finalTextOf = (i: number) => edits[i] ?? results?.[i]?.text ?? ''

  return (
    <>
      <div className="studio-hero">
        <div className="studio-hero-text">
          <span className="studio-kicker">AI WRITING STUDIO</span>
          <h2 className="studio-title">写作智能体</h2>
          <p className="studio-sub">给素材、定语气，写短文或长文：去套话、说人话、有细节。</p>
        </div>
        <div className="studio-hero-tags">
          <span className="studio-pill">{mode === 'article' ? '长文 · X Articles' : '短文 · 推文'}</span>
          <span className="studio-pill">去 AI 味 · {HUMANIZE_LABEL[humanize]}</span>
          <span className="studio-pill">写文智能体 · 设置中心配置</span>
          <span className="studio-pill">素材 {selected.length + customs.length} 条</span>
        </div>
      </div>

      <div className="studio-grid">
        <aside className="studio-panel">
          <div className="studio-section">
            <div className="studio-section-head">
              <span>发布形式</span>
            </div>
            <div className="studio-seg">
              <button className={`studio-seg-btn${mode === 'post' ? ' is-active' : ''}`} onClick={() => switchMode('post')}>短文</button>
              <button className={`studio-seg-btn${mode === 'article' ? ' is-active' : ''}`} onClick={() => switchMode('article')}>长文</button>
            </div>
          </div>

          <div className="studio-section">
            <div className="studio-section-head"><span>账号定位</span></div>
            <div className="studio-chips">
              {Object.keys(PRESETS).map((k) => (
                <button
                  key={k}
                  className={`studio-chip${preset === k ? ' is-active' : ''}`}
                  onClick={() => { setPreset(k); setProfile('') }}
                >
                  {PRESETS[k].split('：')[0]}
                </button>
              ))}
            </div>
            {preset && <p className="field-hint">{PRESETS[preset]}</p>}
            <textarea
              className="text-area"
              rows={3}
              maxLength={2500}
              value={profile}
              onChange={(e) => { setProfile(e.target.value); setPreset('') }}
              placeholder="选预设可不填；填了以自定义为准。例如：做 AI 工具测评，语气像朋友安利，不吹不黑"
            />
          </div>

          <div className="studio-section">
            <div className="studio-section-head"><span>去 AI 味</span><span className="muted">{HUMANIZE_DESC[humanize]}</span></div>
            <div className="studio-seg">
              {(['light', 'standard', 'strong'] as const).map((h) => (
                <button
                  key={h}
                  className={`studio-seg-btn${humanize === h ? ' is-active' : ''}`}
                  onClick={() => setHumanize(h)}
                >
                  {HUMANIZE_LABEL[h]}
                </button>
              ))}
            </div>
            <div className="studio-row">
              {mode === 'post' ? (
                <select className="select-input" value={length} onChange={(e) => setLength(e.target.value as any)}>
                  <option value="short">短帖（≤140字）</option>
                  <option value="medium">中帖（140-280字）</option>
                  <option value="long">长帖/线程</option>
                </select>
              ) : (
                <select className="select-input" value={articleWords} onChange={(e) => setArticleWords(Number(e.target.value))}>
                  <option value={600}>约 600 字</option>
                  <option value={1000}>约 1000 字</option>
                  <option value={1500}>约 1500 字</option>
                  <option value={2500}>约 2500 字</option>
                </select>
              )}
              <select className="select-input" value={language} onChange={(e) => setLanguage(e.target.value as any)}>
                <option value="auto">语言自适应</option>
                <option value="zh">中文</option>
                <option value="en">英文</option>
              </select>
            </div>
          </div>

          <div className="studio-section">
            <div className="studio-section-head"><span>灵感素材</span><span className="muted">已选 {selected.length}</span></div>
            <div className="studio-materials">
              {list.length === 0 && <p className="muted empty">灵感库为空。可直接在下方填写自定义素材，或去 X 帖子详情页收藏。</p>}
              {list.map((x) => {
                const active = selected.some((y) => y.id === x.id)
                return (
                  <label className={`studio-material${active ? ' is-active' : ''}`} key={x.id}>
                    <input type="checkbox" checked={active} onChange={() => togglePick(x)} />
                    <span>{x.used ? '已用 · ' : ''}{x.text.slice(0, 90)}</span>
                  </label>
                )
              })}
            </div>

            <div className="studio-section-head" style={{ marginTop: 12 }}>
              <span>自定义素材</span><span className="muted">已填 {customs.length}</span>
            </div>
            <textarea
              className="text-area"
              rows={3}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="直接粘贴或输入素材：新闻片段、别人的观点、你的一段经历、几个数据…"
            />
            <div className="studio-row">
              <button className="btn btn-small" onClick={addCustom} disabled={!customText.trim()}>添加素材</button>
            </div>
            {customs.length > 0 && (
              <div className="studio-materials" style={{ marginTop: 8 }}>
                {customs.map((c) => (
                  <label className="studio-material is-active" key={c.key}>
                    <span>{c.text.slice(0, 90)}</span>
                    <button
                      className="btn btn-small"
                      style={{ marginLeft: 'auto' }}
                      onClick={(e) => { e.preventDefault(); removeCustom(c.key) }}
                    >
                      移除
                    </button>
                  </label>
                ))}
              </div>
            )}

            <div className="studio-row">
              <button className="btn btn-small" onClick={() => setSelected(list.filter((x) => !x.used).slice(0, 10))}>随机 10 条未使用</button>
              <button className="btn btn-small" onClick={() => { setSelected([]); setCustoms([]) }}>清空</button>
            </div>
          </div>

          {err && <div className="studio-error">{err}</div>}
          <button className="studio-generate" onClick={gen} disabled={loading}>
            {loading ? `正在写作… ${genElapsed}s` : mode === 'article' ? '生成长文' : '生成 3 条帖文'}
          </button>
          <p className="field-hint">发布需二次确认；由扩展模拟人工输入与点击。</p>
        </aside>

        <section className="studio-main">
          <div className="studio-main-head">
            <div>
              <h3>{mode === 'article' ? '本次长文' : '本次生成'}</h3>
              <p className="card-desc">
                {mode === 'article' ? '一篇完整长文：一次只写 1 篇，标题 + 正文，可直接改稿后发布到 X 长文。' : '三条不同角度。可直接改稿，改完再发布。'}
              </p>
            </div>
            {mode === 'post' && (
              <div className="card-actions">
                <button className="btn btn-small" onClick={scoreAll} disabled={scoring || !results?.length}>
                  {scoring ? '评分中…' : 'AI 评分选优'}
                </button>
                <button
                  className="btn btn-primary btn-small"
                  disabled={publishing !== null || bestIndex < 0 || !results?.[bestIndex]}
                  onClick={() => {
                    const p = results?.[bestIndex]
                    if (p) openPublish(currentBatchId, bestIndex, p.angle, finalTextOf(bestIndex), selected.map((x) => x.id))
                  }}
                >
                  {publishing === `${currentBatchId}:${bestIndex}` ? '发布中…' : '发布最优一条'}
                </button>
              </div>
            )}
          </div>

          {mode === 'article' && (
            <div className="studio-cover">
              <div className="studio-cover-head">
                <span>封面图</span>
                <span className="muted">16:9 横图 · 发布时自动随长文上传</span>
              </div>
              <div className="studio-cover-body">
                <div
                  className={`studio-cover-thumb${cover.dataUrl ? ' has-image' : ''}`}
                  onClick={() => { if (!cover.dataUrl) coverInputRef.current?.click() }}
                >
                  {cover.dataUrl
                    ? <img src={cover.dataUrl} alt="文章封面" />
                    : <span>粘贴封面<br />或点击上传</span>}
                  {cover.dataUrl && (
                    <button
                      className="studio-cover-del"
                      onClick={(e) => { e.stopPropagation(); persistCover({ ...coverRef.current, dataUrl: '' }) }}
                    >
                      移除
                    </button>
                  )}
                </div>
                <div className="studio-cover-side">
                  <textarea
                    className="text-area"
                    rows={2}
                    value={cover.prompt}
                    onChange={(e) => setCover({ ...cover, prompt: e.target.value })}
                    onBlur={(e) => persistCover({ ...coverRef.current, prompt: e.target.value })}
                    placeholder="留空则生成长文时由 AI 按 X 封面模板自动写；也可手动修改"
                  />
                  <div className="studio-row">
                    <button className="btn btn-small btn-primary" onClick={generateCover} disabled={coverBusy || coverAiBusy}>
                      {coverBusy ? '正在打开豆包…' : '生成封面（豆包）'}
                    </button>
                    <button className="btn btn-small" onClick={() => aiWriteCoverPrompt()} disabled={coverAiBusy || !article}>
                      {coverAiBusy ? 'AI 正在写…' : 'AI 写提示词'}
                    </button>
                    <button className="btn btn-small" onClick={() => coverInputRef.current?.click()}>上传图片</button>
                    <button className="btn btn-small" onClick={() => fillCoverFromClipboard(true)}>从剪贴板粘贴</button>
                  </div>
                  <p className="field-hint" style={{ margin: 0 }}>
                    提示词会随长文由 AI 按 X 封面模板自动生成；生成后可改，或点「AI 写提示词」重写。豆包里复制图片后切回本页会自动填入。
                  </p>
                </div>
              </div>
              <input
                ref={coverInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => { onPickCover(e.target.files?.[0]); e.currentTarget.value = '' }}
              />
              {articleStatus && (
                <div className={`studio-cover-status${articleStatus.ok ? ' is-ok' : ' is-err'}`}>
                  {articleStatus.msg}
                </div>
              )}
            </div>
          )}

          {loading ? (
            <div className="studio-progress">
              <div className="studio-progress-head">
                <span className="studio-progress-dot" />
                <strong>正在生成</strong>
                <span className="muted">{genElapsed}s</span>
              </div>
              <div className="studio-progress-bar"><span /></div>
              <ul className="studio-progress-steps">
                {(mode === 'article' ? GEN_STEPS_ARTICLE : GEN_STEPS).map((t, i) => (
                  <li key={t} className={i < genStep ? 'is-done' : i === genStep ? 'is-active' : ''}>
                    <i>{i < genStep ? '✓' : i + 1}</i>
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
              <p className="field-hint">耗时取决于模型与素材长度，通常 5-30 秒，请勿关闭页面。</p>
            </div>
          ) : mode === 'article' ? (
            article ? (
              <div className="studio-result is-best">
                <div className="studio-result-head">
                  <span className="studio-angle">长文</span>
                  <span className="studio-count">{article.body.length} 字</span>
                </div>
                <input
                  className="input"
                  style={{ marginBottom: 10, fontWeight: 600 }}
                  value={article.title}
                  maxLength={100}
                  onChange={(e) => setArticle({ ...article, title: e.target.value })}
                  placeholder="长文标题"
                />
                <textarea
                  className="text-area"
                  rows={18}
                  value={article.body}
                  onChange={(e) => setArticle({ ...article, body: e.target.value })}
                  placeholder="长文正文"
                />
                <div className="studio-result-ops">
                  <button onClick={() => navigator.clipboard.writeText(`${article.title}\n\n${article.body}`)}>复制全文</button>
                  <button
                    className="primary"
                    disabled={articlePublishing || !article.title.trim() || !article.body.trim()}
                    onClick={() => setArticleModal({ title: article.title, body: article.body, coverDataUrl: cover.dataUrl })}
                  >
                    {articlePublishing ? '发布中…' : '发布到 X 长文'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="studio-empty">
                <div className="studio-empty-mark">“</div>
                <p>选好素材和语气，点左侧「生成长文」</p>
                <span>生成后可改标题与正文，一键发布到 X 长文（compose/articles）</span>
              </div>
            )
          ) : !results ? (
            <div className="studio-empty">
              <div className="studio-empty-mark">“</div>
              <p>选好素材和语气，点左侧「生成 3 条帖文」</p>
              <span>生成后可以逐条改稿、评分选优再发布</span>
            </div>
          ) : results.map((p, i) => {
            const sc = scores?.[i]
            const text = finalTextOf(i)
            return (
              <div className={`studio-result${bestIndex === i ? ' is-best' : ''}`} key={i}>
                <div className="studio-result-head">
                  <span className="studio-angle">{p.angle}</span>
                  {bestIndex === i && <span className="studio-badge">最优</span>}
                  {sc && <span className="studio-badge soft">评分 {sc.score}</span>}
                  <span className={`studio-count${text.length > 280 ? ' over' : ''}`}>{text.length} / 280</span>
                </div>
                {editingIdx === i ? (
                  <textarea
                    className="text-area studio-edit"
                    rows={5}
                    value={text}
                    onChange={(e) => setEdits((cur) => ({ ...cur, [i]: e.target.value }))}
                  />
                ) : (
                  <div className="studio-result-text">{text}</div>
                )}
                {sc && (sc.strengths.length > 0 || sc.risks.length > 0) && (
                  <div className="studio-notes">
                    {sc.strengths.length > 0 && <span>优点：{sc.strengths.join('；')}</span>}
                    {sc.risks.length > 0 && <span className="risk">风险：{sc.risks.join('；')}</span>}
                  </div>
                )}
                <div className="studio-result-ops">
                  <button onClick={() => setEditingIdx(editingIdx === i ? -1 : i)}>{editingIdx === i ? '完成改稿' : '改稿'}</button>
                  <button onClick={() => navigator.clipboard.writeText(text)}>复制</button>
                  <button onClick={() => navigator.clipboard.writeText(text.split(/\n(?=\d+[\/\.、])/).join('\n---\n'))}>拆线程复制</button>
                  <button
                    className="primary"
                    disabled={publishing !== null || text.length > 280}
                    onClick={() => openPublish(currentBatchId, i, p.angle, text, selected.map((x) => x.id))}
                  >
                    {publishing === `${currentBatchId}:${i}` ? '发布中…' : '发布这条'}
                  </button>
                </div>
              </div>
            )
          })}
        </section>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>已发布与数据监控</h3>
            <p className="card-desc">发布成功后自动建立监控任务：浏览量、点赞、转发、评论与互动率。指标来自页面已返回的数据，只保存在本机。</p>
          </div>
          <div className="card-actions">
            <button className="btn btn-small" onClick={refreshMetrics}>刷新数据</button>
          </div>
        </div>
        <div className="stats-grid" style={{ marginBottom: 12 }}>
          <div className="stat"><span className="stat-label">已发布</span><strong className="stat-value">{summary.total}</strong></div>
          <div className="stat"><span className="stat-label">总浏览</span><strong className="stat-value">{summary.views.toLocaleString()}</strong></div>
          <div className="stat"><span className="stat-label">总点赞</span><strong className="stat-value">{summary.likes.toLocaleString()}</strong></div>
          <div className="stat"><span className="stat-label">总转发</span><strong className="stat-value">{summary.retweets.toLocaleString()}</strong></div>
          <div className="stat"><span className="stat-label">总评论</span><strong className="stat-value">{summary.replies.toLocaleString()}</strong></div>
          <div className="stat"><span className="stat-label">互动率</span><strong className="stat-value">{(summary.engagementRate * 100).toFixed(1)}%</strong></div>
        </div>

        <div className="field" style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="field-label" style={{ margin: 0 }}>评论自动回复</label>
          <Switch checked={commentSet.enabled} onChange={(v) => patchComment({ enabled: v })} />
          <span className="field-hint" style={{ margin: 0 }}>
            开启后，已发布帖子下的新评论、以及通知页（x.com/notifications）里别人对你的回复/提及，都会进入「实时流」待处理队列；生成时会打开详情页，结合原帖、你之前的回复和对方最新回复来答。是否自动发送取决于「自动化」里的自动发送开关。
          </span>
        </div>

        {tasks.length === 0 && <p className="muted empty">还没有发布记录。生成帖文后点「发布最优一条」即可开始监控。</p>}
        {tasks.map((t) => {
          const snap = latestSnapshot(t)
          return (
            <div className="list-item" key={t.id}>
              <div className="item-text">
                <span className="tag">{t.status === 'unlinked' ? '未关联链接' : '监控中'}</span>
                {t.angle && <span className="tag" style={{ marginLeft: 4 }}>{t.angle}</span>}
                <div style={{ marginTop: 4 }}>{t.text.slice(0, 120)}{t.text.length > 120 ? '…' : ''}</div>
                <div className="item-meta">
                  {new Date(t.publishedAt).toLocaleString('zh-CN')}
                  {snap
                    ? ` · 浏览 ${snap.views.toLocaleString()} · 赞 ${snap.likes.toLocaleString()} · 转 ${snap.retweets.toLocaleString()} · 评 ${snap.replies.toLocaleString()}`
                    : ' · 待采集'}
                </div>
              </div>
              <div className="item-ops">
                {t.url && <button onClick={() => chrome.tabs.create({ url: t.url })}>打开</button>}
              </div>
            </div>
          )
        })}
      </div>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>生成历史</h3>
            <p className="card-desc">每次生成的 3 条帖文都会保存，可查看发布状态、重新发布或回看帖子链接。</p>
          </div>
          <div className="card-actions">
            <span className="count-chip">{batches.length} 条记录</span>
            <button className="btn btn-small btn-danger" onClick={async () => {
              if (!confirm('确定清空生成历史？已发布的帖子不受影响。')) return
              await clearDraftBatches()
              refreshBatches()
              notify('已清空生成历史')
            }}>清空历史</button>
          </div>
        </div>
        {batches.length === 0 && <p className="muted empty">还没有生成记录。上方生成 3 条帖文后会自动保存到这里。</p>}
        {batches.slice(0, 20).map((b) => (
          <div className="list-item" key={b.id}>
            <div className="item-text" style={{ flex: 1 }}>
              <div>
                <span className="tag">{new Date(b.createdAt).toLocaleString('zh-CN')}</span>
                <span className="tag" style={{ marginLeft: 4 }}>{b.posts.length} 条</span>
                {b.profile && <span className="item-meta" style={{ marginLeft: 6 }}>{b.profile.slice(0, 40)}</span>}
              </div>
              {b.posts.map((p, i) => {
                const rec = publishOf(b, i)
                const sc = b.scores?.[i]
                return (
                  <div key={i} style={{ marginTop: 8, padding: '9px 11px', background: '#f8fbff', borderRadius: 8, border: '1px solid #eaf2fd' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="tag">{p.angle}</span>
                      {sc && <span className="tag">评分 {sc.score}</span>}
                      {rec?.ok
                        ? <span className="tag" style={{ background: '#e8f7ee', color: '#1a7f4b' }}>已发布</span>
                        : rec
                          ? <span className="tag" style={{ background: '#fdeceb', color: '#b42318' }} title={rec.error}>发布失败</span>
                          : <span className="tag">未发布</span>}
                      {b.bestIndex === i && <span className="tag" style={{ background: '#4a9bf5', color: '#fff' }}>最优</span>}
                    </div>
                    <div style={{ marginTop: 5, fontSize: 13, lineHeight: 1.55 }}>{p.text}</div>
                    {rec && !rec.ok && rec.error && (
                      <div className="item-meta" style={{ color: 'var(--danger)' }}>{rec.error}</div>
                    )}
                    <div className="item-ops" style={{ marginTop: 5 }}>
                      <button onClick={() => navigator.clipboard.writeText(p.text)}>复制</button>
                      <button className="primary" disabled={publishing !== null}
                        onClick={() => openPublish(b.id, i, p.angle, p.text, b.inspirationIds)}>
                        {publishing === `${b.id}:${i}` ? '发布中…' : rec ? '重新发布' : '发布到 X'}
                      </button>
                      {rec?.url && <button onClick={() => chrome.tabs.create({ url: rec.url as string })}>查看帖子</button>}
                      <button className="danger" onClick={async () => {
                        await removeDraftBatch(b.id)
                        refreshBatches()
                        notify('已删除该条记录')
                      }}>删除记录</button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={!!publishModal}
        onCancel={() => setPublishModal(null)}
        footer={null}
        width={560}
        centered
        maskClosable
      >
        {publishModal && (
          <div style={{ padding: '4px 2px 0' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12, gap: 10 }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: '-.01em' }}>发布到 X</div>
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>
                  确认后自动打开发帖窗口 → 自动粘贴内容 → 自动点击发布按钮
                </div>
              </div>
              <span style={{ flex: 'none', fontSize: 11.5, fontWeight: 600, color: '#1f6fd0', background: '#e8f3ff', padding: '3px 10px', borderRadius: 999 }}>
                {publishModal.angle}
              </span>
            </div>
            <div style={{
              border: '1px solid #dce8f7', borderRadius: 10, background: '#f8fbff',
              padding: '12px 14px', fontSize: 13.5, lineHeight: 1.65,
              whiteSpace: 'pre-wrap', maxHeight: 260, overflowY: 'auto',
            }}>
              {publishModal.text}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, fontSize: 12, color: '#64748b' }}>
              <span>{publishModal.text.length} / 280 字</span>
              <span>{publishModal.text.length > 280 ? '超长，免费账号无法发布' : '拟人节奏：随机停顿后自动点击'}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
              <button className="btn" onClick={() => setPublishModal(null)}>取消</button>
              <button className="btn btn-primary" disabled={publishModal.text.length > 280} onClick={doPublish}>
                确认发布
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!articleModal}
        onCancel={() => setArticleModal(null)}
        footer={null}
        width={680}
        centered
        maskClosable
      >
        {articleModal && (
          <div style={{ padding: '4px 2px 0' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 12, gap: 10 }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: '-.01em' }}>发布到 X 长文</div>
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>
                  确认后打开 x.com/compose/articles → 自动填写标题与正文 → 自动点击发布
                </div>
              </div>
              <span style={{ flex: 'none', fontSize: 11.5, fontWeight: 600, color: '#1f6fd0', background: '#e8f3ff', padding: '3px 10px', borderRadius: 999 }}>
                {articleModal.body.length} 字
              </span>
            </div>
            {articleModal.coverDataUrl && (
              <img
                src={articleModal.coverDataUrl}
                alt="封面"
                style={{ width: '100%', borderRadius: 10, marginBottom: 10, border: '1px solid #dce8f7', display: 'block' }}
              />
            )}
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>{articleModal.title}</div>
            <div style={{
              border: '1px solid #dce8f7', borderRadius: 10, background: '#f8fbff',
              padding: '12px 14px', fontSize: 13.5, lineHeight: 1.7,
              whiteSpace: 'pre-wrap', maxHeight: 320, overflowY: 'auto',
            }}>
              {articleModal.body}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
              <button className="btn" onClick={() => setArticleModal(null)}>取消</button>
              <button className="btn btn-primary" onClick={doPublishArticle}>确认发布</button>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}
/* ---------- 09 爆款监测 ---------- */
function ViralPage() {
  return <ViralSettingsPanel />
}

/* ---------- 10 关于 ---------- */
function AboutPage() {
  return (
    <>
      <div className="card">
        <div className="card-head"><div><h3>隐私说明</h3></div></div>
        <ul className="flow-list">
          <li className="flow-item"><span className="flow-mark" /><span><strong>只在本机</strong>：API Key、回复偏好、我的风格、写作样本、生成历史。</span></li>
          <li className="flow-item"><span className="flow-mark" /><span><strong>生成时上传</strong>：原帖文本、线程上下文与你的风格配置，仅发送给你选择的 AI 服务商。</span></li>
          <li className="flow-item"><span className="flow-mark" /><span><strong>不会读取</strong>：X 密码、私信、Cookie、关注列表；绝不自动发送任何回复。</span></li>
        </ul>
        <p className="privacy-note">
          扩展不会读取你的 X 账号密码。只有当你主动点击「AI」生成回复时，当前帖子文本才会发送至 AI 服务商。
          所有内容仅填充到回复框，发送按钮必须由你手动点击。
        </p>
      </div>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>账号安全须知</h3>
            <p className="card-desc">请合理使用，避免触发平台风控。</p>
          </div>
        </div>
        <ul className="flow-list">
          <li className="flow-item"><span className="flow-mark" /><span>插件已内置频率限制与拟人填入，但仍请避免短时间大量互动。</span></li>
          <li className="flow-item"><span className="flow-mark" /><span>建议每天回复不超过 30 条，穿插发布原创内容。</span></li>
          <li className="flow-item"><span className="flow-mark" /><span>凌晨 2-6 点大量互动会增加账号异常风险。</span></li>
        </ul>
      </div>
    </>
  )
}

/* ---------- 13 违规内容管理 ---------- */
function ViolationPage({ notify }: any) {
  const [entries, setEntries] = useState<ViolationEntry[]>([])
  const [blocked, setBlocked] = useState<string[]>([])
  const [q, setQ] = useState('')

  useEffect(() => {
    getViolationLog().then(setEntries)
    getAccountRules().then((r) => setBlocked(r.blockedHandles))
    const onChanged = (changes: any) => {
      if (changes[VIOLATION_LOG_KEY]) setEntries(changes[VIOLATION_LOG_KEY].newValue ?? [])
      if (changes.accountRules) setBlocked(changes.accountRules.newValue?.blockedHandles ?? [])
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [])

  // 账号维度统计：违规帖子数、最近时间、命中的类型
  const byAuthor = new Map<string, { count: number; lastAt: number; labels: Set<string> }>()
  for (const e of entries) {
    const a = normalizeHandle(e.author || '')
    if (!a) continue
    const cur = byAuthor.get(a) || { count: 0, lastAt: 0, labels: new Set<string>() }
    cur.count += 1
    cur.lastAt = Math.max(cur.lastAt, e.at)
    cur.labels.add(e.label)
    byAuthor.set(a, cur)
  }
  const authorRank = [...byAuthor.entries()]
    .sort((x, y) => y[1].count - x[1].count || y[1].lastAt - x[1].lastAt)

  // 类型维度统计
  const byLabel = new Map<string, number>()
  for (const e of entries) byLabel.set(e.label, (byLabel.get(e.label) || 0) + 1)
  const labelRank = [...byLabel.entries()].sort((a, b) => b[1] - a[1])

  // 来源维度统计：所有拦截入口（实时流/入队/详情/配图/侧边栏…）的命中分布
  const SRC_LABEL: Record<string, string> = {
    timeline: '实时流', enqueue: '入队拦截', 'auto-generate': '自动生成',
    'background-generate': '后台生成', text: '详情正文', image: '配图',
    'timeline-popup': '列表按钮', 'timeline-cmd': '快捷键', 'modal-btn': '弹窗按钮',
    'detail-like': '详情采集', 'detail-auto': '详情自动', 'sidepanel-manual': '侧边栏',
  }
  const bySrc = new Map<string, number>()
  for (const e of entries) {
    const k = e.src && SRC_LABEL[e.src] ? SRC_LABEL[e.src] : '其他'
    bySrc.set(k, (bySrc.get(k) || 0) + 1)
  }
  const srcRank = [...bySrc.entries()].sort((a, b) => b[1] - a[1])

  const todayStart = new Date().setHours(0, 0, 0, 0)
  const todayCount = entries.filter((e) => e.at >= todayStart).length
  const filtered = q
    ? entries.filter((e) => `${e.author} ${e.text || ''} ${e.label}`.toLowerCase().includes(q.toLowerCase()))
    : entries

  const unblock = async (handle: string) => {
    const rules = await getAccountRules()
    await saveAccountRules({
      ...rules,
      blockedHandles: rules.blockedHandles.filter((h) => h !== normalizeHandle(handle)),
    })
    notify(`已解除拉黑 @${handle}`)
  }

  const clearAll = () => {
    Modal.confirm({
      title: '清空违规记录？',
      content: '只清除统计记录，账号黑名单不受影响。',
      okText: '清空',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => { await clearViolationLog(); notify('违规记录已清空') },
    })
  }

  return (
    <>
      {/* 总览条：一张卡内的四格指标，分隔线切分 */}
      <div className="card viol-hero">
        <div className="viol-hero-grid">
          <div className="viol-hero-cell">
            <div className="stat-label">违规帖子</div>
            <div className="stat-value">{entries.length}<span className="stat-suffix">条</span></div>
          </div>
          <div className="viol-hero-cell">
            <div className="stat-label">涉及账号</div>
            <div className="stat-value">{authorRank.length}<span className="stat-suffix">个</span></div>
          </div>
          <div className="viol-hero-cell">
            <div className="stat-label">违规类型</div>
            <div className="stat-value">{labelRank.length}<span className="stat-suffix">类</span></div>
          </div>
          <div className="viol-hero-cell">
            <div className="stat-label">今日新增</div>
            <div className="stat-value">{todayCount}<span className="stat-suffix">条</span></div>
            {todayCount > 0 && <span className="viol-today-dot" />}
          </div>
        </div>
      </div>

      {/* 账号排名：带相对占比条的行 */}
      <div className="card">
        <div className="card-head">
          <div>
            <h3>账号违规量排名</h3>
            <p className="card-desc">条形长度 = 该账号违规帖占最高者的比例，前 3 名标红。</p>
          </div>
          <span className="count-chip">{authorRank.length} 个账号</span>
        </div>
        {authorRank.length === 0
          ? <p className="muted empty">暂无违规账号。</p>
          : (
            <div>
              {authorRank.slice(0, 12).map(([a, s], i) => {
                const max = authorRank[0][1].count
                const pct = Math.round((s.count / max) * 100)
                return (
                  <div key={a} className="viol-row">
                    <b className="viol-rank" style={i < 3 ? { color: '#e11d48' } : undefined}>{String(i + 1).padStart(2, '0')}</b>
                    <div className="viol-row-main">
                      <div className="viol-row-top">
                        <a href={`https://x.com/${a}`} target="_blank" rel="noreferrer" className="viol-handle">@{a}</a>
                        <span className="viol-count">{s.count} 条</span>
                        {blocked.includes(a)
                          ? <button className="link-btn" onClick={() => unblock(a)}>解除拉黑</button>
                          : <span className="item-meta">未拉黑</span>}
                      </div>
                      <div className="viol-row-bar"><i style={{ width: `${pct}%`, background: i < 3 ? '#e11d48' : '#4a9bf5' }} /></div>
                      <div className="viol-row-labels">{[...s.labels].map((l) => <span key={l} className="tag gray">{l}</span>)}</div>
                    </div>
                  </div>
                )
              })}
              {authorRank.length > 12 && <p className="item-meta" style={{ textAlign: 'center', padding: '8px 0' }}>其余 {authorRank.length - 12} 个账号略，详见下方明细</p>}
            </div>
          )}
      </div>

      {/* 类型 + 来源 */}
      <div className="acct-2col">
        <div className="card">
          <div className="card-head">
            <div>
              <h3>违规类型排名</h3>
              <p className="card-desc">命中分类的帖子数量分布。</p>
            </div>
            <span className="count-chip">{labelRank.length} 类</span>
          </div>
          {labelRank.length === 0 ? <p className="muted empty">暂无类型数据。</p>
            : <HBarList items={labelRank.map(([label, n]) => ({ label, value: n }))} color="#f59e0b" />}
        </div>
        <div className="card">
          <div className="card-head">
            <div>
              <h3>命中来源分布</h3>
              <p className="card-desc">各拦截入口的命中次数：实时流、入队、详情页等。</p>
            </div>
            <span className="count-chip">{srcRank.length} 个入口</span>
          </div>
          {srcRank.length === 0 ? <p className="muted empty">暂无来源数据。</p>
            : <HBarList items={srcRank.map(([label, n]) => ({ label, value: n }))} color="#4a9bf5" />}
        </div>
      </div>

      {/* 明细 */}
      <div className="card">
        <div className="card-head">
          <div>
            <h3>违规帖子明细</h3>
            <p className="card-desc">最近 300 条记录，支持按账号 / 内容 / 类型搜索。</p>
          </div>
          <div className="card-actions">
            <input className="input" style={{ width: 220 }} placeholder="搜索账号 / 内容 / 类型" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn btn-small btn-danger" onClick={clearAll} disabled={!entries.length}>清空记录</button>
          </div>
        </div>
        <div className="viol-table">
          <Table
            size="small"
            rowKey="id"
            dataSource={filtered.slice(0, 300)}
            pagination={{ pageSize: 10, showSizeChanger: false }}
            columns={[
              { title: '时间', dataIndex: 'at', width: 150, render: (v: number) => <span className="viol-time">{new Date(v).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span> },
              {
                title: '账号', dataIndex: 'author', width: 140,
                render: (v: string) => v ? <a href={`https://x.com/${v}`} target="_blank" rel="noreferrer" className="viol-handle">@{v}</a> : '-',
              },
              { title: '类型', dataIndex: 'label', width: 120, render: (v: string) => <span className="viol-type">{v}</span> },
              {
                title: '命中位置', dataIndex: 'src', width: 100,
                render: (v?: string) => {
                  const map: Record<string, string> = {
                    timeline: '实时流', enqueue: '入队拦截', 'auto-generate': '自动生成',
                    'background-generate': '后台生成', text: '详情正文', image: '配图',
                    'timeline-popup': '列表按钮', 'timeline-cmd': '快捷键', 'modal-btn': '弹窗按钮',
                    'detail-like': '详情采集', 'detail-auto': '详情自动', 'sidepanel-manual': '侧边栏',
                  }
                  return v ? (map[v] || v) : '正文'
                },
              },
              { title: '内容摘要', dataIndex: 'text', ellipsis: true },
              {
                title: '帖子', dataIndex: 'url', width: 70,
                render: (v?: string) => v ? <a href={v} target="_blank" rel="noreferrer" className="viol-open">查看 ↗</a> : '-',
              },
            ]}
          />
        </div>
      </div>
    </>
  )
}
