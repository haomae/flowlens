// 私信检测：仅监听「已打开的会话」中新到达的来信，命中规则后交由后台入队。
// 合规边界：只在既有会话内回复，绝不主动发起新私信；最终发送由人工确认。
import { matchRule, getReplyRules } from '../shared/automation'
import { isSensitive } from '../shared/moderation'

function currentConversationId(): string | null {
  const m = location.pathname.match(/\/messages\/(\d+)/)
  return m ? m[1] : null
}

// 提取最近一条「来信」（非自己发送）的消息文本
function extractLastIncoming(): { author: string; text: string } | null {
  // X 私信 DOM：每条消息包裹在 data-testid="messageRows" 行内；来信气泡无回字结构，按方向 class 区分
  const rows = document.querySelectorAll('[data-testid="messageRows"] [data-testid="messageIn"]')
  const last = rows[rows.length - 1]
  if (!last) return null
  const text = last.textContent?.trim() ?? ''
  if (!text) return null
  // 会话头部取对方 handle
  const header = document.querySelector('a[href^="/"][data-testid="UserAvatar-Contents"]')
    ?? document.querySelector('[data-testid="conversationHeader"] a[href^="/"]')
  const author = header?.getAttribute('href')?.slice(1) ?? ''
  return { author, text }
}

export function setupDmScanner() {
  if (!location.pathname.startsWith('/messages')) return
  let lastText = ''
  let running = false

  const scan = async () => {
    if (running) return
    running = true
    try {
      const convId = currentConversationId()
      if (!convId) return
      const msg = extractLastIncoming()
      if (!msg || msg.text === lastText || msg.text.length < 2) return
      lastText = msg.text
      if (isSensitive(msg.text)) return
      // 前置过滤：本地无启用的私信规则则不打扰后台
      const rules = await getReplyRules()
      if (!rules.some((r) => r.enabled && r.channel === 'dm' && matchRule(r, msg.text))) return
      chrome.runtime.sendMessage({ type: 'DM_DETECTED', conversationId: convId, author: msg.author, text: msg.text.slice(0, 300) })
    } finally {
      running = false
    }
  }

  let timer: number | undefined
  const observer = new MutationObserver(() => {
    clearTimeout(timer)
    timer = window.setTimeout(scan, 1000)
  })
  const startObserve = () => {
    const root = document.body || document.documentElement
    if (root) observer.observe(root, { childList: true, subtree: true })
  }
  if (document.body) startObserve()
  else document.addEventListener('DOMContentLoaded', startObserve, { once: true })
  scan()
}
