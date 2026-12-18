// 评论留底：每次成功评论/回复后永久记录（不设上限），供管理端分类查看
export type ReplyLogKind = 'auto' | 'manual'

export interface ReplyLogEntry {
  id: string
  at: number
  postId: string
  url?: string
  author?: string
  postText?: string
  replyText: string
  kind: ReplyLogKind
  tone?: string
  voiceName?: string
  lang?: string
  views?: number
}

export const REPLY_LOG_KEY = 'replyLog'

export async function getReplyLog(): Promise<ReplyLogEntry[]> {
  const r = await chrome.storage.local.get(REPLY_LOG_KEY)
  return Array.isArray(r[REPLY_LOG_KEY]) ? r[REPLY_LOG_KEY] as ReplyLogEntry[] : []
}

export async function addReplyLog(entry: Omit<ReplyLogEntry, 'id' | 'at'> & { at?: number }): Promise<void> {
  const replyText = String(entry.replyText || '').trim()
  if (!replyText) return
  const at = Number(entry.at) || Date.now()
  const postId = String(entry.postId || '')
  const list = await getReplyLog()
  // 防重复：同一推文 + 同一内容在 2 分钟内只记一次（跳转续跑与直接发送可能同源）
  const dup = list.some((x) => x.postId === postId && x.replyText === replyText && Math.abs(x.at - at) < 120_000)
  if (dup) return
  const record: ReplyLogEntry = {
    id: `${postId || 'p'}_${at}_${Math.random().toString(36).slice(2, 6)}`,
    at,
    postId,
    url: entry.url,
    author: entry.author,
    postText: entry.postText?.slice(0, 300),
    replyText: replyText.slice(0, 300),
    kind: entry.kind === 'manual' ? 'manual' : 'auto',
    tone: entry.tone,
    voiceName: entry.voiceName,
    lang: entry.lang,
    views: entry.views,
  }
  // 不限制条数：新记录在前，完整保留历史
  await chrome.storage.local.set({ [REPLY_LOG_KEY]: [record, ...list] })
}

export async function clearReplyLog(): Promise<void> {
  await chrome.storage.local.set({ [REPLY_LOG_KEY]: [] })
}
