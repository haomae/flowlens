// 推文 Markdown 复制：注入 X 原生分享菜单
import { ViralSettings } from '../../shared/viral'
import { showToast } from './toast'

const SVG_COPY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>'
const SVG_THREAD = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>'

let lastCaretArticle: Element | null = null

export function setupCopyMarkdown(getSettings: () => ViralSettings) {
  document.addEventListener('click', (e) => {
    const caret = (e.target as HTMLElement | null)?.closest?.('[data-testid="caret"]')
    if (!caret) return
    lastCaretArticle = caret.closest('article')
    window.setTimeout(() => {
      const menu = findOpenMenu()
      if (menu && lastCaretArticle) injectMenu(menu, lastCaretArticle, getSettings())
    }, 60)
  }, true)

  // 键盘/右键等途径打开菜单时兜底
  let scheduled = false
  const mo = new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      const menu = findOpenMenu()
      if (!menu || menu.querySelector('.xenv-menu-item')) return
      const article = lastCaretArticle?.isConnected ? lastCaretArticle : null
      if (article) injectMenu(menu, article, getSettings())
    })
  })
  mo.observe(document.body || document.documentElement, { childList: true, subtree: true })
}

function findOpenMenu(): HTMLElement | null {
  const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]'))
  return menus.find((m) => m.offsetParent !== null && !m.querySelector('.xenv-menu-item')) ?? null
}

function injectMenu(menu: HTMLElement, article: Element, settings: ViralSettings) {
  if (!settings.copyMarkdown) return
  if (menu.querySelector('.xenv-menu-item')) return

  const copyItem = document.createElement('div')
  copyItem.className = 'xenv-menu-item'
  copyItem.setAttribute('role', 'menuitem')
  copyItem.tabIndex = 0
  copyItem.innerHTML = `${SVG_COPY}<span>复制为 Markdown</span>`
  copyItem.addEventListener('click', async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const md = buildTweetMarkdown(article, false)
    await copyText(md)
    closeMenu()
    showToast('已复制推文 Markdown')
  })

  const threadItem = document.createElement('div')
  threadItem.className = 'xenv-menu-item'
  threadItem.setAttribute('role', 'menuitem')
  threadItem.tabIndex = 0
  threadItem.innerHTML = `${SVG_THREAD}<span>复制推文与评论</span>`
  threadItem.addEventListener('click', async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const md = buildTweetMarkdown(article, true)
    await copyText(md)
    closeMenu()
    showToast('已复制推文与评论')
  })

  menu.appendChild(copyItem)
  menu.appendChild(threadItem)
}

function closeMenu() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

function own<T extends Element>(article: Element, selector: string): T | null {
  return (Array.from(article.querySelectorAll(selector)).find((n) => n.closest('article') === article) as T) ?? null
}

function buildTweetMarkdown(article: Element, withComments: boolean): string {
  const nameBlock = own<HTMLElement>(article, 'div[data-testid="User-Name"]')
  const displayName = nameBlock?.querySelector('span')?.textContent?.trim() ?? ''
  const statusLink = own<HTMLAnchorElement>(article, 'a[href*="/status/"]')
  const href = statusLink?.getAttribute('href') ?? ''
  const m = href.match(/^\/([^/]+)\/status\/(\d+)/)
  const handle = m?.[1] ?? ''
  const url = m ? `https://x.com/${m[1]}/status/${m[2]}` : ''
  const time = own<HTMLTimeElement>(article, 'time[datetime]') ?? (article.querySelector('time[datetime]') as HTMLTimeElement | null)
  const date = time?.getAttribute('datetime') ? new Date(time.getAttribute('datetime')!).toLocaleString('zh-CN') : ''
  const text = own<HTMLElement>(article, '[data-testid="tweetText"]')?.innerText?.trim() ?? ''

  const media: string[] = []
  article.querySelectorAll<HTMLImageElement>('[data-testid="tweetPhoto"] img').forEach((img) => {
    if (img.closest('article') !== article) return
    if (!img.src) return
    media.push(`![](${img.src.replace(/([?&]name=)\w+/, '$1large')})`)
  })

  const lines: string[] = []
  const who = displayName ? `**${displayName}**${handle ? ` (@${handle})` : ''}` : handle ? `@${handle}` : ''
  lines.push([who, date].filter(Boolean).join(' · '))
  if (text) lines.push('', text)
  if (media.length) lines.push('', media.join('\n'))
  if (url) lines.push('', `[原推文](${url})`)

  if (withComments) {
    const comments = collectComments(article)
    if (comments.length) {
      lines.push('', '---', '', '**评论**', '')
      for (const c of comments) lines.push(`- @${c.handle}: ${c.text}`)
    }
  }
  return lines.join('\n').trim()
}

function collectComments(focal: Element): { handle: string; text: string }[] {
  if (!/\/status\/\d+/.test(location.pathname)) return []
  const out: { handle: string; text: string }[] = []
  const seen = new Set<string>()
  document.querySelectorAll('article[data-testid="tweet"]').forEach((article) => {
    if (article === focal) return
    const text = own<HTMLElement>(article, '[data-testid="tweetText"]')?.innerText?.trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    const anchor = own<HTMLAnchorElement>(article, 'div[data-testid="User-Name"] a[href^="/"]')
    const handle = anchor?.getAttribute('href')?.replace(/^\//, '').split('/')[0] ?? ''
    out.push({ handle, text })
  })
  return out.slice(0, 30)
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;left:-9999px;top:0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
}
