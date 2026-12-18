// 账号类型规则：决定「哪些账号坚决不评论」
export const ACCOUNT_RULES_KEY = 'accountRules'

export interface AccountRules {
  skipVerified: boolean       // 不评论已认证（蓝V）账号
  skipSpam: boolean           // 不评论平台标记为垃圾/可疑/受限的账号（默认开启）
  blockedHandles: string[]    // 手动拉黑、永不评论的账号
}

export const DEFAULT_ACCOUNT_RULES: AccountRules = {
  skipVerified: false,
  skipSpam: true,
  blockedHandles: [],
}

export function normalizeHandle(h: string): string {
  return String(h || '').trim().replace(/^@/, '').toLowerCase()
}

export async function getAccountRules(): Promise<AccountRules> {
  try {
    const r = await chrome.storage.local.get(ACCOUNT_RULES_KEY)
    const raw = r?.[ACCOUNT_RULES_KEY] as Partial<AccountRules> | undefined
    if (!raw) return { ...DEFAULT_ACCOUNT_RULES, blockedHandles: [] }
    return {
      skipVerified: !!raw.skipVerified,
      skipSpam: raw.skipSpam !== false,
      blockedHandles: Array.isArray(raw.blockedHandles)
        ? Array.from(new Set(raw.blockedHandles.map(normalizeHandle).filter(Boolean)))
        : [],
    }
  } catch {
    return { ...DEFAULT_ACCOUNT_RULES, blockedHandles: [] }
  }
}

export async function saveAccountRules(rules: AccountRules): Promise<void> {
  const next: AccountRules = {
    skipVerified: !!rules.skipVerified,
    skipSpam: !!rules.skipSpam,
    blockedHandles: Array.from(new Set((rules.blockedHandles || []).map(normalizeHandle).filter(Boolean))).slice(0, 2000),
  }
  await chrome.storage.local.set({ [ACCOUNT_RULES_KEY]: next })
}

// 把账号加入黑名单（命中违规内容时自动调用）；已存在返回 false
export async function blockHandle(handle: string): Promise<boolean> {
  const h = normalizeHandle(handle)
  if (!h) return false
  const rules = await getAccountRules()
  if (rules.blockedHandles.includes(h)) return false
  await saveAccountRules({ ...rules, blockedHandles: [...rules.blockedHandles, h] })
  return true
}

// 命中返回跳过原因；未命中返回 null
export function matchAccountRule(
  post: { author?: string; authorVerified?: boolean; spamFlag?: boolean; accountLabel?: string },
  rules: AccountRules,
): string | null {
  const handle = normalizeHandle(post.author || '')
  if (handle && rules.blockedHandles.includes(handle)) return '账号黑名单'
  if (rules.skipSpam && post.spamFlag) return post.accountLabel ? `平台标记：${post.accountLabel}` : '平台标记垃圾/受限账号'
  if (rules.skipVerified && post.authorVerified) return '已认证账号（蓝V，规则跳过）'
  return null
}
