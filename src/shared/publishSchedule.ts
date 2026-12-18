// 批量定时发布：导入带序号/时间/分类的稿件，逐条在 X 原生「预排期帖子」里排期
export type ScheduledPostStatus = 'pending' | 'scheduling' | 'scheduled' | 'failed'

export interface ScheduledPost {
  id: string
  seq: string
  time: string          // HH:MM
  type: string          // 分类，例如「问答」「AI 工具」
  text: string
  scheduledAt: number   // X 原生排期的目标时间
  baseAt?: number       // 稿件原始时间（用于按发布间隔重新计算）
  createdAt: number
  status: ScheduledPostStatus
  startedAt?: number
  error?: string
}

export type ScheduleStartMode = 'now' | 'custom'

export interface PublishSchedule {
  enabled: boolean
  items: ScheduledPost[]
  intervalSec: number       // 每条排期操作之间的间隔（秒）
  publishGapSec: number     // X 上相邻帖子发布时间的间隔（秒）
  startMode: ScheduleStartMode
  startAt: number           // 指定开始发布时间；0=从现在开始
  nextRunAt: number         // 下一条排期操作开始时间（用于倒计时）；0=无倒计时
  updatedAt: number
}

export const PUBLISH_SCHEDULE_KEY = 'publishSchedule'
export const PUBLISH_SCHEDULE_ALARM = 'publishScheduleTick'

export const DEFAULT_PUBLISH_SCHEDULE: PublishSchedule = {
  enabled: false,
  items: [],
  intervalSec: 20,
  publishGapSec: 90,
  startMode: 'now',
  startAt: 0,
  nextRunAt: 0,
  updatedAt: 0,
}

export async function getPublishSchedule(): Promise<PublishSchedule> {
  const r = await chrome.storage.local.get(PUBLISH_SCHEDULE_KEY)
  const raw = r[PUBLISH_SCHEDULE_KEY]
  const items = Array.isArray(raw?.items) ? raw.items : []
  const merged = {
    ...DEFAULT_PUBLISH_SCHEDULE,
    ...(raw && typeof raw === 'object' ? raw : {}),
    items: items.map((x: any) => ({
      ...x,
      status: x?.status === 'done' ? 'scheduled' : x?.status === 'publishing' ? 'scheduling' : x?.status,
    })),
  }
  return {
    ...merged,
    // 旧版本 0 表示按稿件时间；现在统一按“开始时间 + 间隔”生成
    publishGapSec: Math.max(5, Number(merged.publishGapSec) || DEFAULT_PUBLISH_SCHEDULE.publishGapSec),
    startMode: merged.startMode === 'custom' && Number(merged.startAt) > 0 ? 'custom' : 'now',
    startAt: Number(merged.startAt) || 0,
    nextRunAt: Number(merged.nextRunAt) || 0,
  }
}

export async function savePublishSchedule(s: PublishSchedule): Promise<void> {
  await chrome.storage.local.set({ [PUBLISH_SCHEDULE_KEY]: { ...s, updatedAt: Date.now() } })
}

export async function patchPublishScheduleItem(
  id: string,
  patch: Partial<ScheduledPost>,
): Promise<void> {
  const s = await getPublishSchedule()
  const items = s.items.map((x) => (x.id === id ? { ...x, ...patch } : x))
  await savePublishSchedule({ ...s, items })
}

export async function removePublishScheduleItem(id: string): Promise<void> {
  const s = await getPublishSchedule()
  await savePublishSchedule({ ...s, items: s.items.filter((x) => x.id !== id) })
}

function nextTimeAt(time: string, now: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!m) return now
  const h = Math.min(23, Math.max(0, Number(m[1])))
  const min = Math.min(59, Math.max(0, Number(m[2])))
  const d = new Date(now)
  d.setHours(h, min, 0, 0)
  // 今天这个时间已过（留 3 秒容错），排到明天同一时间
  if (d.getTime() <= now + 3000) d.setDate(d.getDate() + 1)
  return d.getTime()
}

// 兼容多种稿头格式：
// ## 12 · 01:30 · 问答
// ### 001 · AI 工具
// ### 001 · 22:45 · AI 工具
// ## 001｜22:45｜问答
function parseHeaderLine(line: string): { seq: string; time: string; type: string } | null {
  const m = /^\s*#{1,6}\s*(\d{1,4})(.*)$/.exec(line)
  if (!m) return null
  const rest = (m[2] || '').trim()
  if (!rest) return { seq: m[1], time: '', type: '' }
  const parts = rest
    .split(/\s*[·•・|｜\/、]\s*/)
    .map((x) => x.trim())
    .filter(Boolean)
  const timeIdx = parts.findIndex((x) => /^\d{1,2}[:：]\d{2}$/.test(x))
  const time = timeIdx >= 0 ? parts[timeIdx].replace('：', ':') : ''
  const type = parts.filter((_, i) => i !== timeIdx).join(' · ')
  return { seq: m[1], time, type }
}

// 解析示例：
// ## 01 · 22:45 · 问答
// 正文……
// ### 002 · AI 工具
// 正文……
export function parseScheduledPosts(input: string, now = Date.now()): ScheduledPost[] {
  const lines = String(input || '').replace(/\r\n?/g, '\n').split('\n')
  const items: ScheduledPost[] = []
  let cur: { seq: string; time: string; type: string; body: string[] } | null = null

  const flush = () => {
    if (!cur) return
    const text = cur.body.join('\n').replace(/^\n+|\n+$/g, '').trim()
    if (text) {
      const at = nextTimeAt(cur.time, now)
      items.push({
        id: `s_${now.toString(36)}_${items.length}_${Math.random().toString(36).slice(2, 6)}`,
        seq: cur.seq,
        time: cur.time,
        type: cur.type,
        text,
        scheduledAt: at,
        baseAt: at,
        createdAt: now,
        status: 'pending',
      })
    }
    cur = null
  }

  for (const line of lines) {
    const h = parseHeaderLine(line)
    if (h) {
      flush()
      cur = { seq: h.seq, time: h.time, type: h.type, body: [] }
    } else if (cur) {
      cur.body.push(line)
    }
  }
  flush()
  return items
}

// 按“开始发布时间 + 发布间隔”重排 X 上的实际发布时间；不再使用稿件里的固定时间
export function applyScheduleTimes(items: ScheduledPost[], s: PublishSchedule): ScheduledPost[] {
  const gap = Math.max(5, Number(s.publishGapSec) || 90) * 1000
  const nowBase = Date.now() + 60_000
  const base = s.startMode === 'custom' && Number(s.startAt) > 0
    ? Math.max(Number(s.startAt), nowBase)
    : nowBase
  return items.map((x, i) => {
    // 已经提交到 X 的条目不再改时间
    if (x.status === 'scheduled' || x.status === 'scheduling') return x
    return { ...x, scheduledAt: base + i * gap }
  })
}
