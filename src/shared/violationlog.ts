// 违规内容留底：命中内容过滤（黄赌毒/违规类型）的帖子永久记录，供管理端全量统计与排名
export interface ViolationEntry {
  id: string
  at: number
  postId: string
  url?: string
  author: string
  text?: string         // 内容摘要
  label: string         // 命中类型：涉黄内容 / 涉赌内容 / 自定义分类…
  ruleId?: string
  src?: 'timeline' | 'enqueue' | 'auto-generate' | 'text' | 'image'
      | 'timeline-popup' | 'timeline-cmd' | 'modal-btn' | 'detail-like'
      | 'detail-auto' | 'sidepanel-manual' | 'background-generate'
  // 兼容旧数据：也接受任意字符串，便于后续扩展
  [k: string]: any
}

export const VIOLATION_LOG_KEY = 'violationLog'
// 与同一推文 10 分钟内的重复记录合并，避免采集/巡检/详情页多次命中重复计数
const DEDUPE_MS = 10 * 60_000

export async function getViolationLog(): Promise<ViolationEntry[]> {
  const r = await chrome.storage.local.get(VIOLATION_LOG_KEY)
  return Array.isArray(r[VIOLATION_LOG_KEY]) ? r[VIOLATION_LOG_KEY] as ViolationEntry[] : []
}

export async function addViolationLog(
  entry: Omit<ViolationEntry, 'id' | 'at'> & { at?: number },
): Promise<void> {
  const author = String(entry.author || '').replace(/^@/, '').trim()
  const postId = String(entry.postId || '')
  const at = Number(entry.at) || Date.now()
  const list = await getViolationLog()
  const dup = list.some((x) => x.postId === postId && x.label === entry.label && Math.abs(x.at - at) < DEDUPE_MS)
  if (dup) return
  const record: ViolationEntry = {
    id: `${postId || 'v'}_${at}_${Math.random().toString(36).slice(2, 6)}`,
    at,
    postId,
    url: entry.url,
    author,
    text: String(entry.text || '').slice(0, 300),
    label: String(entry.label || '违规内容'),
    ruleId: entry.ruleId,
    src: entry.src,
  }
  await chrome.storage.local.set({ [VIOLATION_LOG_KEY]: [record, ...list] })
}

export async function clearViolationLog(): Promise<void> {
  await chrome.storage.local.set({ [VIOLATION_LOG_KEY]: [] })
}
