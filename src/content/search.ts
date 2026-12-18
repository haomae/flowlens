// 搜索引擎模拟人工访问内容脚本（Google / Bing / Yahoo）
// 行为：聚焦搜索框 → 逐字输入 → 回车/点搜索按钮 → 等待结果 → 分段滚动读取。
// 只读取结果页已渲染内容；遇到人机验证立即停止并回报，不做任何绕过。
import type { HotItemRaw } from '../shared/hot'
import { overlayShow, overlayClose } from './overlay'

const BUILD = '2026-12-06a'

type Engine = 'google' | 'bing' | 'yahoo'

function sleep(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)) }
function rand(min: number, max: number) { return min + Math.random() * (max - min) }

function detectEngine(): Engine | null {
  const h = location.hostname
  if (/(^|\.)google\./.test(h) || h === 'google.com') return 'google'
  if (/(^|\.)bing\.com$/.test(h)) return 'bing'
  if (/(^|\.)yahoo\.com$/.test(h)) return 'yahoo'
  return null
}

const SEARCH_INPUT: Record<Engine, string[]> = {
  google: ['textarea[name="q"]', 'input[name="q"]', '#APjFqb'],
  bing: ['#sb_form_q', 'input[name="q"]', 'textarea[name="q"]'],
  yahoo: ['input[name="p"]', 'input[name="q"]'],
}

const RESULT_ROOT: Record<Engine, string[]> = {
  google: ['#search', '#rso', '#center_col'],
  bing: ['#b_results', '#b_content'],
  yahoo: ['#web', '#main', '.searchCenterMiddle'],
}

const ENGINE_LABEL: Record<Engine, string> = {
  google: 'Google 搜索',
  bing: 'Bing 搜索',
  yahoo: 'Yahoo 搜索',
}

function findInput(engine: Engine): HTMLInputElement | HTMLTextAreaElement | null {
  for (const sel of SEARCH_INPUT[engine]) {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)
    if (el) return el
  }
  return null
}

function isCaptcha(): boolean {
  if (/\/sorry\/|captcha|unusual.?traffic/i.test(location.pathname + location.search)) return true
  return !!document.querySelector('iframe[src*="recaptcha"], #captcha-form, form[action*="captcha"]')
}

// 模拟真人打字：逐字符派发输入/键盘事件，每 3–5 个字符停顿一次
// （后台标签页定时器会被浏览器节流，按「块」停顿比逐字 sleep 更稳）
async function typeHuman(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  el.focus()
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set
  const chars = [...text]
  let acc = ''
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    acc += ch
    if (setter) setter.call(el, acc)
    else el.value = acc
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }))
    el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }))
    if ((i + 1) % (3 + Math.floor(Math.random() * 3)) === 0 || i === chars.length - 1) {
      await sleep(rand(120, 420))
    }
  }
  await sleep(rand(200, 500))
}

async function submitSearch(engine: Engine, el: HTMLElement) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
  el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
  el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
  await sleep(rand(200, 480))
  const btn = document.querySelector<HTMLElement>(
    engine === 'google'
      ? 'button[type="submit"], button[aria-label="搜索"], button[aria-label="Search"]'
      : 'button[type="submit"], input[type="submit"], #search_icon',
  )
  if (btn) {
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    btn.click()
  }
}

function extractResults(engine: Engine): HotItemRaw[] {
  const root = (RESULT_ROOT[engine].map((s) => document.querySelector(s)).find(Boolean) ?? document.body) as Element
  const out: HotItemRaw[] = []
  const seen = new Set<string>()
  root.querySelectorAll('h3').forEach((h) => {
    const title = (h.textContent || '').replace(/\s+/g, ' ').trim()
    if (!title || title.length < 6) return
    const anchor = (h.closest('a') ?? h.querySelector('a') ?? h.parentElement?.querySelector('a[href]')) as HTMLAnchorElement | null
    let href = anchor?.getAttribute('href') || ''
    if (!href) return
    if (href.startsWith('/url?q=')) {
      try {
        const q = new URLSearchParams(href.slice(href.indexOf('?') + 1)).get('q')
        if (q) href = q
      } catch { /* noop */ }
    }
    if (href.startsWith('/')) href = location.origin + href
    if (!/^https?:\/\//.test(href)) return
    if (/(^|\.)google\.|(^|\.)bing\.com|(^|\.)yahoo\.com/.test(new URL(href).hostname)) return
    if (seen.has(href)) return
    seen.add(href)
    out.push({ url: href, title, section: ENGINE_LABEL[engine], source: `${engine}_search` as HotItemRaw['source'] })
  })
  return out
}

async function waitResults(engine: Engine, timeout = 18_000): Promise<{ items: HotItemRaw[]; captcha: boolean }> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (isCaptcha()) return { items: [], captcha: true }
    const items = extractResults(engine)
    if (items.length >= 3) return { items, captcha: false }
    await sleep(450)
  }
  return { items: extractResults(engine), captcha: isCaptcha() }
}

async function humanScroll() {
  for (let i = 1; i <= 2; i++) {
    window.scrollBy({ top: Math.round(window.innerHeight * (0.75 + Math.random() * 0.25)), behavior: 'smooth' })
    await sleep(rand(380, 900))
  }
}

async function runSearch(
  engine: Engine,
  query: string,
  limit: number,
  opts: { page?: number; totalPages?: number; readOnly?: boolean } = {},
): Promise<{ ok: boolean; items?: HotItemRaw[]; error?: string }> {
  const page = Math.max(1, Number(opts.page) || 1)
  const totalPages = Math.max(1, Number(opts.totalPages) || 1)
  const tag = `${ENGINE_LABEL[engine]}${totalPages > 1 ? ` · 第 ${page}/${totalPages} 页` : ''}`
  overlayShow({ title: tag, sub: '正在检查页面状态…', pct: 6 })

  await sleep(rand(400, 1100))
  if (isCaptcha()) {
    overlayShow({ title: tag, sub: '需要人机验证，已停止', pct: 100 })
    overlayClose(3000)
    return { ok: false, error: '搜索页要求人机验证，已停止（请人工完成验证后重试）' }
  }

  if (opts.readOnly) {
    // 第 2/3 页：直接读取已渲染的结果页
    overlayShow({ title: tag, sub: '正在读取本页结果…', pct: 35 })
  } else {
    const el = findInput(engine)
    if (el) {
      overlayShow({ title: tag, sub: '正在输入搜索关键词…', pct: 15 })
      await typeHuman(el, query)
      await sleep(rand(250, 600))
      overlayShow({ title: tag, sub: '正在提交搜索…', pct: 30 })
      await submitSearch(engine, el)
    } else {
      // 已在结果页但没有搜索框：直接读结果
      const r0 = await waitResults(engine, 6000)
      if (r0.captcha) {
        overlayShow({ title: tag, sub: '需要人机验证，已停止', pct: 100 })
        overlayClose(3000)
        return { ok: false, error: '搜索页要求人机验证，已停止' }
      }
      overlayShow({ title: tag, sub: `已读取 ${r0.items.length} 条`, pct: 100, done: true })
      overlayClose(1600)
      return { ok: true, items: r0.items.slice(0, limit) }
    }
  }

  let r = await waitResults(engine)
  // 回车未触发时，用表单提交兜底一次
  if (!r.items.length && !r.captcha && !opts.readOnly) {
    try { (findInput(engine) as HTMLInputElement | null)?.form?.requestSubmit() } catch { /* noop */ }
    await sleep(rand(600, 1100))
    r = await waitResults(engine, 12_000)
  }
  if (r.captcha) {
    overlayShow({ title: tag, sub: '需要人机验证，已停止', pct: 100 })
    overlayClose(3000)
    return { ok: false, error: '搜索页要求人机验证，已停止（请人工完成验证后重试）' }
  }
  if (!r.items.length) {
    overlayShow({ title: tag, sub: '未读取到结果（页面结构可能变化）', pct: 100 })
    overlayClose(2200)
    return { ok: false, error: '未读取到搜索结果（页面结构可能变化）' }
  }

  overlayShow({ title: tag, sub: `解析结果中（已 ${r.items.length} 条）…`, pct: 75 })
  await humanScroll()
  const items = extractResults(engine)
  const finalItems = (items.length ? items : r.items).slice(0, limit)
  overlayShow({ title: tag, sub: `本页完成：获取 ${finalItems.length} 条`, pct: 100, done: true })
  overlayClose(1400)
  return { ok: true, items: finalItems }
}

const rt = chrome.runtime as any
if (rt.__xenvSearchBuild !== BUILD) {
  rt.__xenvSearchBuild = BUILD
  chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
    if (msg?.type === 'SEARCH_PING') { sendResponse({ ok: true, engine: detectEngine() }); return }
    // 只输入关键词、不提交：由后台控制跳转到结果页，避免页面跳转打断消息通道
    if (msg?.type === 'SEARCH_TYPE') {
      const engine = detectEngine()
      if (!engine) { sendResponse({ ok: false, error: '当前页不是支持的搜索引擎' }); return }
      ;(async () => {
        try {
          const query = String(msg.query || '').trim()
          const el = findInput(engine)
          if (!el) { sendResponse({ ok: false, error: '未找到搜索框' }); return }
          overlayShow({ title: ENGINE_LABEL[engine], sub: '正在输入搜索关键词…', pct: 15 })
          await typeHuman(el, query)
          sendResponse({ ok: true })
        } catch (e: any) {
          sendResponse({ ok: false, error: e?.message || '输入失败' })
        }
      })()
      return true
    }
    if (msg?.type !== 'SEARCH_COLLECT') return
    const engine = detectEngine()
    if (!engine) { sendResponse({ ok: false, error: '当前页不是支持的搜索引擎' }); return }
    ;(async () => {
      try {
        const query = String(msg.query || '').trim() || '今日热点'
        const limit = Math.max(1, Math.min(30, Number(msg.limit) || 12))
        const page = Math.max(1, Number(msg.page) || 1)
        const totalPages = Math.max(1, Number(msg.totalPages) || 1)
        sendResponse(await runSearch(engine, query, limit, { page, totalPages, readOnly: !!msg.readOnly }))
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || '搜索失败' })
      }
    })()
    return true
  })
}
