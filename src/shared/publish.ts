// 已发布内容监控：发布任务、指标快照、汇总统计、评论自动回复配置

// 与 content/viral/dom.ts 的 TweetMetricCounts 结构一致；这里单独声明，
// 避免后台/设置页打包时引入 x.com 页面专用的 DOM 模块。
export interface PublishMetrics {
  views: number
  likes: number
  retweets: number
  replies: number
  bookmarks: number
}

export interface PublishSnapshot {
  at: number
  views: number
  likes: number
  retweets: number
  replies: number
  bookmarks: number
}

export interface PublishTask {
  id: string                // 一般等于 postId；未解析到帖子时为时间戳
  postId: string            // 推文状态 id（解析不到则空）
  url: string
  text: string
  angle?: string
  publishedAt: number
  inspirationIds?: number[]
  snapshots: PublishSnapshot[]   // 最近 60 条
  lastCheckAt?: number
  status: 'active' | 'unlinked'  // unlinked：发布成功但没解析到帖子链接
}

export interface PublishSummary {
  total: number
  views: number
  likes: number
  retweets: number
  replies: number
  bookmarks: number
  engagementRate: number     // (赞+转+评) / 浏览
}

export const PUBLISH_TASKS_KEY = 'publishTasks'
const CAP = 200
const SNAPSHOT_CAP = 60

export async function getPublishTasks(): Promise<PublishTask[]> {
  const r = await chrome.storage.local.get(PUBLISH_TASKS_KEY)
  return Array.isArray(r[PUBLISH_TASKS_KEY]) ? r[PUBLISH_TASKS_KEY] as PublishTask[] : []
}

async function savePublishTasks(tasks: PublishTask[]): Promise<void> {
  await chrome.storage.local.set({ [PUBLISH_TASKS_KEY]: tasks.slice(0, CAP) })
}

export async function addPublishTask(task: Omit<PublishTask, 'snapshots'> & { snapshots?: PublishSnapshot[] }): Promise<void> {
  const tasks = await getPublishTasks()
  const id = task.postId || String(task.publishedAt)
  if (tasks.some((t) => t.id === id)) return
  // 同一条内容 10 分钟内重复登记（例如跳转发布 + 结果回传各记一次）只保留一条
  const dup = tasks.some((t) => t.text.trim() === task.text.trim() && Math.abs(t.publishedAt - task.publishedAt) < 10 * 60_000)
  if (dup) return
  await savePublishTasks([{ ...task, id, snapshots: task.snapshots ?? [] }, ...tasks])
}

export async function removePublishTask(id: string): Promise<void> {
  await savePublishTasks((await getPublishTasks()).filter((t) => t.id !== id))
}

export function latestSnapshot(task: PublishTask): PublishSnapshot | null {
  return task.snapshots.length ? task.snapshots[task.snapshots.length - 1] : null
}

// 写入一次指标：只在数值变化或距上次记录超过 5 分钟时追加，避免存储抖动
export async function recordTaskMetrics(postId: string, metrics: PublishMetrics, now = Date.now()): Promise<boolean> {
  if (!postId) return false
  const tasks = await getPublishTasks()
  const idx = tasks.findIndex((t) => t.postId === postId || t.id === postId)
  if (idx < 0) return false
  const task = tasks[idx]
  const snap: PublishSnapshot = {
    at: now,
    views: Math.max(0, Math.round(metrics.views || 0)),
    likes: Math.max(0, Math.round(metrics.likes || 0)),
    retweets: Math.max(0, Math.round(metrics.retweets || 0)),
    replies: Math.max(0, Math.round(metrics.replies || 0)),
    bookmarks: Math.max(0, Math.round(metrics.bookmarks || 0)),
  }
  const prev = latestSnapshot(task)
  if (!prev) {
    task.snapshots = [snap]
  } else {
    const changed = prev.views !== snap.views || prev.likes !== snap.likes || prev.retweets !== snap.retweets
      || prev.replies !== snap.replies || prev.bookmarks !== snap.bookmarks
    // 指标只增不减：取历史最大值，避免 X 缓存回退导致曲线抖动
    snap.views = Math.max(prev.views, snap.views)
    snap.likes = Math.max(prev.likes, snap.likes)
    snap.retweets = Math.max(prev.retweets, snap.retweets)
    snap.replies = Math.max(prev.replies, snap.replies)
    snap.bookmarks = Math.max(prev.bookmarks, snap.bookmarks)
    if (!changed && now - prev.at < 5 * 60_000) {
      tasks[idx] = { ...task, lastCheckAt: now }
      await savePublishTasks(tasks)
      return false
    }
    task.snapshots = [...task.snapshots, snap].slice(-SNAPSHOT_CAP)
  }
  task.lastCheckAt = now
  tasks[idx] = task
  await savePublishTasks(tasks)
  return true
}

export function summarizeTasks(tasks: PublishTask[]): PublishSummary {
  let views = 0, likes = 0, retweets = 0, replies = 0, bookmarks = 0
  for (const t of tasks) {
    const s = latestSnapshot(t)
    if (!s) continue
    views += s.views
    likes += s.likes
    retweets += s.retweets
    replies += s.replies
    bookmarks += s.bookmarks
  }
  const eng = likes + retweets + replies
  return {
    total: tasks.length,
    views, likes, retweets, replies, bookmarks,
    engagementRate: views > 0 ? eng / views : 0,
  }
}

// ---------- 评论自动回复配置 ----------
export interface CommentReplySettings {
  enabled: boolean       // 监听已发布帖子的新评论并加入待回复队列
  maxPerScan: number     // 单次扫描最多入队条数
  minCommentLength: number
}

export const COMMENT_SETTINGS_KEY = 'commentReplySettings'

export const DEFAULT_COMMENT_SETTINGS: CommentReplySettings = {
  enabled: false,
  maxPerScan: 3,
  minCommentLength: 4,
}

export async function getCommentReplySettings(): Promise<CommentReplySettings> {
  const r = await chrome.storage.local.get(COMMENT_SETTINGS_KEY)
  return { ...DEFAULT_COMMENT_SETTINGS, ...(r[COMMENT_SETTINGS_KEY] || {}) }
}

export async function saveCommentReplySettings(s: CommentReplySettings): Promise<void> {
  await chrome.storage.local.set({ [COMMENT_SETTINGS_KEY]: s })
}
