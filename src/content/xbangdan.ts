// X榜单（xbangdan.com）热点采集内容脚本
// 主目标页：https://xbangdan.com/posts/ （推文榜：现在最热 / 曝光最高）
// 只做「像人一样浏览 + 读取页面已渲染内容」：滚动、切换赛道筛选、翻页、随机停顿；
// 不登录、不抓接口、不点外链，采集结果交给后台清洗入库。
import type { HotItemRaw } from '../shared/hot'
import { overlayShow, overlayClose } from './overlay'

const BUILD = '2026-12-06a'
const POSTS_PATH = /^\/posts\b/

function sleep(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)) }
function rand(min: number, max: number) { return min + Math.random() * (max - min) }
async function humanPause(min = 260, max = 780) { await sleep(rand(min, max)) }

function textOf(el: Element | null | undefined): string {
  return (el?.textContent || '').replace(/\s+/g, ' ').trim()
}

function handleFromHref(href: string): string {
  return href.match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]+)\/status\/\d+/)?.[1] || ''
}

const CAT_TOPIC: Record<string, string> = { ai_coding: 'AI', finance: '财经', growth: '自媒体' }

// ---------- /posts/ 推文榜 ----------
// <a class="prow" data-id data-age data-cat href="/status/...">
//   <span class="n tw2">正文</span>
//   <span class="s">作者 · N 赞</span>
//   <span class="v"><b>17.7万</b><i>曝光/时</i></span>
function collectPostRows(root: ParentNode = document): HotItemRaw[] {
  const out: HotItemRaw[] = []
  const now = Date.now()
  root.querySelectorAll<HTMLAnchorElement>('a.prow[href*="/status/"]').forEach((row) => {
    // 被赛事/时间筛选或分页隐藏的行不采
    if ((row as HTMLElement).hidden) return
    const href = row.getAttribute('href') || ''
    const title = textOf(row.querySelector('.n.tw2')) || textOf(row.querySelector('.n'))
    if (!href || !title) return

    const ageHours = Number(row.getAttribute('data-age'))
    const cats = String(row.getAttribute('data-cat') || '').split(/\s+/).filter((c) => c && c !== 'none')
    const topics = cats.map((c) => CAT_TOPIC[c]).filter(Boolean)

    // 作者展示文案「Jay · 7567 赞」：只保留展示名，handle 从链接取
    const authorText = textOf(row.querySelector('.s'))
      .replace(textOf(row.querySelector('.prow-seen')), '')
      .replace(/·.*$/, '')
      .trim()

    const sectionBox = row.closest('.pcol')
    const sectionTitle = textOf(sectionBox?.querySelector('.pc-h .pc-t'))
    const hotMode = row.closest('.pc-b')?.getAttribute('data-hot')
    const section = sectionTitle || (hotMode === 'v' ? '曝光最高' : hotMode === 'r' ? '增速最快' : '推文榜')

    out.push({
      url: href,
      id: row.getAttribute('data-id') || href.match(/\/status\/(\d+)/)?.[1] || undefined,
      title,
      author: handleFromHref(href) || authorText,
      heatLabel: textOf(row.querySelector('.v b')) || undefined,
      heatUnit: textOf(row.querySelector('.v i')) || undefined,
      section,
      topics,
      publishedAt: Number.isFinite(ageHours) && ageHours >= 0 ? now - ageHours * 3_600_000 : undefined,
      source: 'xbangdan',
    })
  })
  return out
}

// ---------- 首页兜底（用户手动打开首页时也能采） ----------
function collectHotRows(root: ParentNode = document): HotItemRaw[] {
  const out: HotItemRaw[] = []
  root.querySelectorAll<HTMLAnchorElement>('a.hr-row[href*="/status/"]').forEach((row) => {
    const href = row.getAttribute('href') || ''
    const title = textOf(row.querySelector('.hr-t'))
    if (!href || !title) return
    const authorBox = row.querySelector('.hr-s')
    const seen = authorBox?.querySelector('.hr-seen')
    const authorRaw = seen ? textOf(authorBox).replace(textOf(seen), '').trim() : textOf(authorBox)
    out.push({
      url: href,
      id: row.getAttribute('data-id') || href.match(/\/status\/(\d+)/)?.[1] || undefined,
      title,
      author: authorRaw.replace(/^@/, '').trim(),
      heatLabel: textOf(row.querySelector('.hr-v b')) || undefined,
      heatUnit: textOf(row.querySelector('.hr-v i')) || undefined,
      section: '24 小时最火推文',
      source: 'xbangdan',
    })
  })
  return out
}

function collectGlobalCards(root: ParentNode = document): HotItemRaw[] {
  const out: HotItemRaw[] = []
  root.querySelectorAll<HTMLAnchorElement>('a.mr[href*="/status/"]').forEach((card) => {
    const href = card.getAttribute('href') || ''
    const title = textOf(card.querySelector('.mr-m b')) || textOf(card.querySelector('.mr-m'))
    if (!href || !title) return
    const metric = card.querySelector('.mr-v')
    const unitEl = metric?.querySelector('i')
    out.push({
      url: href,
      id: href.match(/\/status\/(\d+)/)?.[1] || undefined,
      title,
      heatLabel: metric ? textOf(metric).replace(textOf(unitEl), '').trim() : undefined,
      heatUnit: textOf(unitEl) || undefined,
      section: '海外热帖',
      source: 'xbangdan',
    })
  })
  return out
}

// ---------- 拟人浏览 ----------
async function clickEl(el: Element | null) {
  if (!el) return false
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    ;(el as HTMLElement).click()
    return true
  } catch { return false }
}

async function scrollBrowse(collect: () => void, steps = 3) {
  const total = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)
  for (let i = 1; i <= steps; i++) {
    window.scrollTo({ top: Math.round((total * i) / steps * rand(0.82, 0.98)), behavior: 'smooth' })
    await humanPause(320, 900)
    collect()
  }
  window.scrollTo({ top: 0, behavior: 'smooth' })
  await humanPause(300, 700)
  collect()
}

// 依次切「AI / 财经 / 自媒体」赛道再切回「全部」，像用户挑赛道看榜
async function browseCategories(collect: () => void) {
  for (const cat of ['ai_coding', 'finance', 'growth']) {
    const btn = document.querySelector<HTMLElement>(`.pcf-r[data-fk="cat"] .fc[data-v="${cat}"]`)
    if (!btn) continue
    await clickEl(btn)
    await humanPause(500, 1100)
    collect()
  }
  await clickEl(document.querySelector('.pcf-r[data-fk="cat"] .fc[data-v="all"]'))
  await humanPause(400, 900)
  collect()
}

// 翻到第 2 页再采一轮（页面自带分页按钮）
async function browseNextPage(collect: () => void) {
  const pg2 = document.querySelector<HTMLElement>('.pc-pager .pg[data-pg="2"]')
  if (!pg2) return
  await clickEl(pg2)
  await humanPause(450, 1000)
  collect()
  const pg1 = document.querySelector<HTMLElement>('.pc-pager .pg[data-pg="1"]')
  if (pg1) { await clickEl(pg1); await humanPause(300, 700) }
}

function dedupe(items: HotItemRaw[], limit: number): HotItemRaw[] {
  const seen = new Set<string>()
  const out: HotItemRaw[] = []
  for (const it of items) {
    if (!it.url || seen.has(it.url)) continue
    seen.add(it.url)
    out.push(it)
    if (out.length >= limit) break
  }
  return out
}

async function collectHot(opts: { limit?: number; typing?: boolean } = {}): Promise<HotItemRaw[]> {
  const limit = Math.max(1, Math.min(80, Number(opts.limit) || 30))
  const isPostsPage = POSTS_PATH.test(location.pathname) || !!document.querySelector('a.prow')
  const items: HotItemRaw[] = []
  const grab = () => {
    if (isPostsPage) items.push(...collectPostRows())
    else items.push(...collectHotRows(), ...collectGlobalCards())
  }

  overlayShow({ title: 'X榜单 · 推文榜', sub: '正在读取首屏…', pct: 8 })
  // 1) 首屏读一轮
  await humanPause(500, 1200)
  grab()
  overlayShow({ title: 'X榜单 · 推文榜', sub: `首屏已读取 ${items.length} 条`, pct: 25 })

  if (opts.typing === false) {
    grab()
    overlayShow({ title: 'X榜单 · 推文榜', sub: `完成：${items.length} 条`, pct: 100, done: true })
    overlayClose(1500)
    return dedupe(items, limit)
  }

  // 2) 滚动浏览，边滚边读
  overlayShow({ title: 'X榜单 · 推文榜', sub: '正在滚动浏览…', pct: 40 })
  await scrollBrowse(grab, 3)
  overlayShow({ title: 'X榜单 · 推文榜', sub: `滚动后累计 ${items.length} 条`, pct: 55 })

  // 3) 推文榜：切换赛道 + 翻页，覆盖更多条目
  if (isPostsPage) {
    overlayShow({ title: 'X榜单 · 推文榜', sub: '正在切换赛道…', pct: 65 })
    await browseCategories(grab)
    overlayShow({ title: 'X榜单 · 推文榜', sub: '正在翻到第 2 页…', pct: 80 })
    await browseNextPage(grab)
  }

  const out = dedupe(items, limit)
  overlayShow({ title: 'X榜单 · 推文榜', sub: `完成：共 ${out.length} 条`, pct: 100, done: true })
  overlayClose(1500)
  return out
}

// ---------- 消息桥 ----------
const rt = chrome.runtime as any
if (rt.__xbdCollectBuild !== BUILD) {
  rt.__xbdCollectBuild = BUILD
  chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
    if (msg?.type === 'XBD_PING') { sendResponse({ ok: true, build: BUILD, page: location.pathname }); return }
    if (msg?.type !== 'XBD_COLLECT') return
    ;(async () => {
      try {
        const items = await collectHot({ limit: msg.limit, typing: msg.typing !== false })
        sendResponse({ ok: true, items })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || '采集失败' })
      }
    })()
    return true
  })
}
