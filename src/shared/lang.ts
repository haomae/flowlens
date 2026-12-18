// 回复语言偏好：决定「评论哪些语言的帖子」及不同语言的占比权重
// 例：中文 100% → 只评论中文帖；中文 90% + 英文 10% → 以中文为主，英文只挑高流量帖
import { getReplyLog } from './replylog'

export type ReplyLang = 'zh' | 'en' | 'ja' | 'ko' | 'other'

export const REPLY_LANG_KEY = 'replyLangPrefs'

export const LANG_LABEL: Record<ReplyLang, string> = {
  zh: '中文',
  en: '英文',
  ja: '日文',
  ko: '韩文',
  other: '其他语言',
}

export const LANG_ORDER: ReplyLang[] = ['zh', 'en', 'ja', 'ko', 'other']

export interface ReplyLangPrefs {
  enabled: boolean
  weights: Record<ReplyLang, number>
}

export const DEFAULT_REPLY_LANG_PREFS: ReplyLangPrefs = {
  enabled: false,
  weights: { zh: 100, en: 0, ja: 0, ko: 0, other: 0 },
}

export function normalizeReplyLangPrefs(raw: any): ReplyLangPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_REPLY_LANG_PREFS, weights: { ...DEFAULT_REPLY_LANG_PREFS.weights } }
  const w = raw.weights || {}
  const weights = {} as Record<ReplyLang, number>
  for (const k of LANG_ORDER) {
    const v = Number(w[k])
    weights[k] = Number.isFinite(v) && v > 0 ? Math.min(100, Math.round(v)) : 0
  }
  return { enabled: raw.enabled === true, weights }
}

// ---------- 运行时缓存（同步判定 + 实时生效） ----------
let cached: ReplyLangPrefs = normalizeReplyLangPrefs(DEFAULT_REPLY_LANG_PREFS)
let cacheSig = ''

function applyCache(raw: any) {
  const next = normalizeReplyLangPrefs(raw)
  const sig = JSON.stringify(next)
  if (sig === cacheSig) return
  cacheSig = sig
  cached = next
}

;(function initReplyLangSync() {
  try {
    chrome.storage.local.get(REPLY_LANG_KEY).then((r) => applyCache(r[REPLY_LANG_KEY])).catch(() => {})
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[REPLY_LANG_KEY]) return
      applyCache(changes[REPLY_LANG_KEY].newValue)
    })
  } catch { /* 非扩展环境忽略 */ }
})()

export async function getReplyLangPrefs(): Promise<ReplyLangPrefs> {
  try {
    const r = await chrome.storage.local.get(REPLY_LANG_KEY)
    return normalizeReplyLangPrefs(r[REPLY_LANG_KEY])
  } catch {
    return normalizeReplyLangPrefs(DEFAULT_REPLY_LANG_PREFS)
  }
}

export async function saveReplyLangPrefs(p: ReplyLangPrefs): Promise<void> {
  const next = normalizeReplyLangPrefs(p)
  applyCache(next)
  await chrome.storage.local.set({ [REPLY_LANG_KEY]: next })
}

// 轻量本地语种识别：优先假名/谚文，其次汉字与拉丁字母占比
export function detectLang(text: string): ReplyLang {
  const s = String(text || '')
  if (!s.trim()) return 'other'
  const count = (re: RegExp) => (s.match(re) || []).length
  const han = count(/[\u4e00-\u9fff]/g)
  const kana = count(/[\u3040-\u30ff]/g)
  const hangul = count(/[\uac00-\ud7af]/g)
  const latin = count(/[A-Za-z]/g)
  if (hangul > 0 && hangul >= han) return 'ko'
  if (kana > 0) return 'ja'
  if (han > 0) return latin > han * 3 ? 'en' : 'zh'
  if (latin > 0) return 'en'
  return 'other'
}

export function langTotalWeight(p: ReplyLangPrefs): number {
  return LANG_ORDER.reduce((sum, k) => sum + (p.weights[k] || 0), 0)
}

// 该语言是否有资格被评论：未启用语言偏好 → 全部允许；某语言占比 0 → 完全不评论
export function isLangAllowed(lang: ReplyLang, p: ReplyLangPrefs = cached): boolean {
  if (!p.enabled) return true
  if (langTotalWeight(p) <= 0) return true
  return (p.weights[lang] || 0) > 0
}

// 语言权重占比（0~1）；用于「占比低的语言只挑高流量帖」
export function langFraction(lang: ReplyLang, p: ReplyLangPrefs = cached): number {
  if (!p.enabled) return 1
  const total = langTotalWeight(p)
  if (total <= 0) return 1
  return (p.weights[lang] || 0) / total
}

// 今日各语言已发送条数（按评论留底统计）
export type LangCounts = Partial<Record<ReplyLang, number>>

export async function getTodayLangCounts(now = Date.now()): Promise<LangCounts> {
  const start = new Date(now).setHours(0, 0, 0, 0)
  const counts: LangCounts = {}
  for (const e of await getReplyLog()) {
    if (Number(e.at) < start) continue
    const lang = String(e.lang || detectLang(String(e.postText || e.replyText || ''))) as ReplyLang
    counts[lang] = (counts[lang] || 0) + 1
  }
  return counts
}

// 该语言是否已超出配置占比：超了就该自动跳过这个语言的帖子。
// 规则：下一共要发 N+1 条时，该语言最多可占 (N+1)×占比 条；已发条数达到该值即视为超出。
// 例：中文 90% + 英文 10%，已发 9 条中文后，中文再发就会超过 90%，自动跳过中文，直到有英文帖补上比例。
export function langQuotaReached(
  lang: ReplyLang,
  counts: LangCounts,
  p: ReplyLangPrefs = cached,
): boolean {
  if (!p.enabled) return false
  const total = langTotalWeight(p)
  if (total <= 0) return false
  const ratio = (p.weights[lang] || 0) / total
  if (ratio <= 0) return true
  const sentTotal = LANG_ORDER.reduce((n, k) => n + (Number(counts[k]) || 0), 0)
  const used = Number(counts[lang]) || 0
  return used + 1e-9 >= (sentTotal + 1) * ratio
}

// 统一判定「现在能不能评论这个语言的帖子」：占比为 0 或今日已达占比 → 不允许
export async function canReplyToLang(lang: ReplyLang): Promise<{ ok: boolean; reason?: string }> {
  const prefs = await getReplyLangPrefs()
  if (!isLangAllowed(lang, prefs)) return { ok: false, reason: `「${LANG_LABEL[lang]}」不在回复语言占比配置中` }
  const counts = await getTodayLangCounts()
  if (langQuotaReached(lang, counts, prefs)) return { ok: false, reason: `今日「${LANG_LABEL[lang]}」已超出占比` }
  return { ok: true }
}

// 回复优先级得分：浏览量 × 语言占比。占比低 → 需要更高流量才排到前面
export function replyPriorityScore(views: number, lang: ReplyLang, p: ReplyLangPrefs = cached): number {
  return (Number(views) || 0) * langFraction(lang, p)
}
