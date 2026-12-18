// 创作历史：保存工作台每次生成的 3 条帖文，并记录各自的发布结果（可重新发布）
export interface DraftPublishRecord {
  index: number
  at: number
  ok: boolean
  postId?: string
  url?: string
  error?: string
}

export interface DraftBatch {
  id: string
  createdAt: number
  profile: string
  angles: string[]
  posts: { angle: string; text: string }[]
  scores?: { index: number; score: number; strengths: string[]; risks: string[] }[]
  bestIndex?: number
  inspirationIds?: number[]
  publishes: DraftPublishRecord[]
}

export const DRAFT_HISTORY_KEY = 'draftHistory'
const CAP = 100

export async function getDraftBatches(): Promise<DraftBatch[]> {
  const r = await chrome.storage.local.get(DRAFT_HISTORY_KEY)
  return Array.isArray(r[DRAFT_HISTORY_KEY]) ? r[DRAFT_HISTORY_KEY] as DraftBatch[] : []
}

async function saveDraftBatches(list: DraftBatch[]): Promise<void> {
  await chrome.storage.local.set({ [DRAFT_HISTORY_KEY]: list.slice(0, CAP) })
}

export async function addDraftBatch(batch: Omit<DraftBatch, 'publishes'> & { publishes?: DraftPublishRecord[] }): Promise<DraftBatch> {
  const list = await getDraftBatches()
  const full: DraftBatch = { ...batch, publishes: batch.publishes ?? [] }
  await saveDraftBatches([full, ...list.filter((b) => b.id !== full.id)])
  return full
}

export async function patchDraftBatch(id: string, patch: Partial<DraftBatch>): Promise<void> {
  const list = await getDraftBatches()
  await saveDraftBatches(list.map((b) => (b.id === id ? { ...b, ...patch } : b)))
}

// 记录某一条的发布结果（同一条重复发布时以最后一次为准）
export async function recordDraftPublish(batchId: string, rec: DraftPublishRecord): Promise<void> {
  const list = await getDraftBatches()
  await saveDraftBatches(list.map((b) => {
    if (b.id !== batchId) return b
    const publishes = (b.publishes || []).filter((x) => x.index !== rec.index)
    return { ...b, publishes: [...publishes, rec] }
  }))
}

export async function removeDraftBatch(id: string): Promise<void> {
  await saveDraftBatches((await getDraftBatches()).filter((b) => b.id !== id))
}

export async function clearDraftBatches(): Promise<void> {
  await chrome.storage.local.set({ [DRAFT_HISTORY_KEY]: [] })
}
