import { MsgGenerate, MsgReplies } from '../shared/types'
import { generateReplies, generateCommentReply } from '../shared/ai'
import { getSettings, saveSettings } from '../shared/storage'
import { updateDetected } from '../shared/monitor'
import { addHotInspirations, type HotItemRaw } from '../shared/hot'
import { collectExternalHot, fetchSearchFallback } from './hot-sources'
import { addPublishTask } from '../shared/publish'
import { setupAutomation, setAutoStatus } from './automation'
import { setupFollowBack } from './followback'
import { scanRelations, setupRelationsMonitor } from './relations'
import { setupDebugger, cdpClick } from './debugger'
import { getAutoRunSettings } from '../shared/automation'
import {
  PUBLISH_SCHEDULE_ALARM, PUBLISH_SCHEDULE_KEY, getPublishSchedule, savePublishSchedule, patchPublishScheduleItem,
} from '../shared/publishSchedule'

setupAutomation()
setupFollowBack()
setupRelationsMonitor()
setupDebugger()

// 爆款监测：在页面主世界注入网络钩子（绕过页面 CSP，比 <script> 注入更稳）
const captureWindows = new Set<number>()
// 原创帖发布串行队列：保证上一条发布完成 + 发布间隔后，才处理下一条
let publishChain: Promise<unknown> = Promise.resolve()
// 由本扩展打开的静默采集标签，采集结束后只允许关闭这些标签，绝不误关用户自己的标签
const captureTabs = new Set<number>()

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// 采集分步日志：定位「搜索页打开又秒关」这类问题；同时写入 storage 供设置页查看
let collectLog: string[] = []
function logStep(msg: string) {
  const line = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} ${msg}`
  collectLog.push(line)
  console.info('[灵感采集]', msg)
}
function flushCollectLog() {
  return chrome.storage.local.set({ hotCollectLog: collectLog.slice(-300) }).catch(() => {})
}

function sendTabMessage<T>(tabId: number, msg: unknown, timeoutMs = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('页面响应超时')), timeoutMs)
    chrome.tabs.sendMessage(tabId, msg, (r: T) => {
      clearTimeout(timer)
      const err = chrome.runtime.lastError
      if (err) reject(new Error(err.message || '无法访问页面'))
      else resolve(r)
    })
  })
}

async function waitForContentReady(tabId: number, ping: Record<string, unknown>, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await sendTabMessage<{ ok?: boolean }>(tabId, ping, 3000)
      if (r?.ok) return true
    } catch { /* 页面加载中，继续等 */ }
    await sleep(350)
  }
  return false
}

async function waitForTabUrl(tabId: number, re: RegExp, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const t = await chrome.tabs.get(tabId).catch(() => null)
    if (t?.url && re.test(t.url)) return true
    await sleep(300)
  }
  return false
}

// X榜单采集：推文榜固定在 /posts/；有搜索词时带 ?q= 直达筛选结果
const XBD_POSTS_URL = 'https://xbangdan.com/posts/'
async function findOrOpenXbdTab(keyword = ''): Promise<chrome.tabs.Tab | null> {
  const target = keyword ? `${XBD_POSTS_URL}?q=${encodeURIComponent(keyword)}` : XBD_POSTS_URL
  const norm = (u: string) => u.split('#')[0].replace(/\/$/, '')
  const [existing] = await chrome.tabs.query({ url: ['https://xbangdan.com/*'] })
  if (existing?.id != null) {
    if (norm(existing.url || '') !== norm(target)) {
      await chrome.tabs.update(existing.id, { url: target, active: true }).catch(() => {})
    } else {
      await chrome.tabs.update(existing.id, { active: true }).catch(() => {})
    }
    return existing
  }
  return chrome.tabs.create({ url: target, active: true }).catch(() => null)
}

async function findXTab(): Promise<chrome.tabs.Tab | null> {
  const patterns = ['https://x.com/*', 'https://twitter.com/*']
  const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true, windowType: 'normal', url: patterns })
  if (active[0]) return active[0]
  const any = await chrome.tabs.query({ windowType: 'normal', url: patterns })
  return any.find((t) => t.active) ?? any[0] ?? null
}

// 搜索引擎：打开真实页面，由内容脚本模拟输入并读取结果，用完即关
const SEARCH_HOME: Record<'google' | 'bing' | 'yahoo', string> = {
  google: 'https://www.google.com/',
  bing: 'https://www.bing.com/',
  yahoo: 'https://search.yahoo.com/',
}
const SEARCH_LABEL: Record<'google' | 'bing' | 'yahoo', string> = {
  google: 'Google 搜索',
  bing: 'Bing 搜索',
  yahoo: 'Yahoo 搜索',
}

// 第 2/3 页直接带分页参数打开结果页（第 1 页由内容脚本模拟输入搜索产生）
function buildSearchPageUrl(engine: 'google' | 'bing' | 'yahoo', query: string, page: number): string {
  const p = Math.max(1, Math.floor(page))
  const q = encodeURIComponent(query)
  if (engine === 'google') return `https://www.google.com/search?q=${q}&start=${(p - 1) * 10}`
  if (engine === 'bing') return `https://www.bing.com/search?q=${q}&first=${(p - 1) * 10 + 1}`
  return `https://search.yahoo.com/search?p=${q}&b=${(p - 1) * 10 + 1}`
}

// 单个搜索引擎：打开 → 真实搜索 → 依次采集前 3 页 → 停留 → 关闭
const SEARCH_PAGES = 3
async function collectSearchTab(
  engine: 'google' | 'bing' | 'yahoo',
  query: string,
  limit: number,
): Promise<{ items: HotItemRaw[]; error?: string }> {
  let tab: chrome.tabs.Tab | null = null
  const all: HotItemRaw[] = []
  const seen = new Set<string>()
  const addItems = (items: HotItemRaw[] | undefined) => {
    for (const it of items || []) {
      if (!it?.url || seen.has(it.url)) continue
      seen.add(it.url)
      all.push(it)
    }
  }
  try {
    // 前台标签页：真实展示搜索过程；后台标签会被浏览器节流，逐字输入几乎不动
    tab = await chrome.tabs.create({ url: SEARCH_HOME[engine], active: true }).catch(() => null)
    if (tab?.id == null) throw new Error('无法打开搜索页')
    const tabId = tab.id
    logStep(`${SEARCH_LABEL[engine]} 已打开标签页 (tab ${tabId})`)
    const ready = await waitForContentReady(tabId, { type: 'SEARCH_PING' }, 25_000)
    if (!ready) throw new Error('搜索页未就绪（可能被网络或验证页拦截）')

    // 第 0 步：只模拟输入关键词（不回车）。回车/表单提交会让页面跳转，直接打断消息通道，
    // 导致后台收不到结果、看起来像"搜到了就马上关掉"。改为由后台统一控制跳转。
    const typed = await sendTabMessage<{ ok: boolean; error?: string }>(
      tabId, { type: 'SEARCH_TYPE', query }, 25_000,
    ).catch(() => null)
    logStep(`${SEARCH_LABEL[engine]} 输入关键词${typed?.ok ? '完成' : `失败（${typed?.error || '无响应'}）`}`)
    await sleep(700)

    // 第 1~3 页：统一由后台跳转到带分页参数的结果页，再只读取已渲染内容
    for (let page = 1; page <= SEARCH_PAGES; page++) {
      const url = buildSearchPageUrl(engine, query, page)
      logStep(`${SEARCH_LABEL[engine]} 正在打开第 ${page} 页`)
      await chrome.tabs.update(tabId, { url }).catch(() => {})
      const ok = await waitForContentReady(tabId, { type: 'SEARCH_PING' }, 20_000)
      if (!ok) { logStep(`${SEARCH_LABEL[engine]} 第 ${page} 页内容脚本未就绪，跳过`); break }
      const r = await sendTabMessage<{ ok: boolean; items?: HotItemRaw[]; error?: string }>(
        tabId,
        { type: 'SEARCH_COLLECT', query, limit, page, totalPages: SEARCH_PAGES, readOnly: true },
        60_000,
      ).catch(() => null)
      logStep(`${SEARCH_LABEL[engine]} 第 ${page} 页完成：${r?.items?.length || 0} 条${r?.ok ? '' : `（${r?.error || '无响应'}）`}`)
      if (!r?.ok) {
        if (r?.error && /人机验证/.test(r.error)) break
        continue
      }
      addItems(r.items)
      // 每页之间停留 1.2~2 秒，让结果真正"看得见"
      if (page < SEARCH_PAGES) await sleep(1200 + Math.random() * 800)
    }

    if (!all.length) throw new Error('未读取到搜索结果（页面结构可能变化）')
    logStep(`${SEARCH_LABEL[engine]} 三页采集结束，共 ${all.length} 条`)
    return { items: all.slice(0, Math.max(limit, 12) * SEARCH_PAGES) }
  } catch (e: any) {
    logStep(`${SEARCH_LABEL[engine]} 采集异常：${e?.message || e}`)
    return { items: all, error: e?.message || '搜索失败' }
  } finally {
    if (tab?.id != null) {
      // 搜索完成后停留 2 秒再关闭；并且等真正关闭后才返回，保证下一个平台不会和当前标签重叠
      await sleep(2000)
      await chrome.tabs.remove(tab.id).catch(() => {})
      logStep(`${SEARCH_LABEL[engine]} 已停留 2 秒并关闭标签页`)
    }
  }
}

// 发布成功 → 登记监控任务（跳转发布的结果也会经由 storage.lastPublishResult 走到这里）
async function recordPublishTask(result: any): Promise<void> {
  if (!result?.ok) return
  const text = String(result.text || '').trim()
  if (!text) return
  const postId = String(result.postId || '')
  await addPublishTask({
    id: postId || String(result.at || Date.now()),
    postId,
    url: String(result.url || ''),
    text,
    angle: result.angle,
    publishedAt: Number(result.at) || Date.now(),
    inspirationIds: Array.isArray(result.inspirationIds) ? result.inspirationIds : undefined,
    status: postId ? 'active' : 'unlinked',
  })
}

type PublishPostResult = { ok: boolean; code?: string; postId?: string; url?: string; error?: string; clickedAt?: number }

// 原创帖发布：找到 x.com 标签页 → 自动打开发帖框 → 粘贴 → 点击发布
async function performPublishPost(msg: any): Promise<PublishPostResult> {
  const startedAt = Date.now()
  const text = String(msg.text || '').trim()
  const meta = {
    text,
    angle: msg.angle,
    inspirationIds: msg.inspirationIds,
    batchId: msg.batchId,
    postIndex: msg.postIndex,
    scheduleId: msg.scheduleId,
  }
  const finish = async (result: Record<string, unknown>) => {
    await chrome.storage.local.set({ lastPublishResult: { ...result, ...meta, at: Date.now() } }).catch(() => {})
  }
  try {
    if (!text) {
      await finish({ ok: false, error: '内容为空' })
      return { ok: false, error: '内容为空' }
    }
    let tab = await findXTab()
    if (!tab?.id) {
      // 没有 x.com 标签页：直接开一个并等内容脚本就绪
      const created = await chrome.tabs.create({ url: 'https://x.com/home', active: true }).catch(() => null)
      if (!created?.id) {
        await finish({ ok: false, error: '无法打开 x.com 页面' })
        return { ok: false, error: '无法打开 x.com 页面' }
      }
      tab = created
      await waitForContentReady(created.id, { type: 'XENV_PING' }, 25_000)
    }
    if (tab?.id == null) {
      await finish({ ok: false, error: '未找到 x.com 标签页' })
      return { ok: false, error: '未找到 x.com 标签页' }
    }
    // 让发帖过程可见：聚焦窗口并切到该标签页
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {})
    const payload = {
      type: 'XENV_PUBLISH_POST',
      typing: msg.typing !== false,
      ...meta,
    }
    const r = await sendTabMessage<any>(tab.id, payload, 90_000)
    let out: PublishPostResult
    if (r?.ok) {
      await finish({ ok: true, postId: r.postId, url: r.url })
      out = { ok: true, postId: r.postId, url: r.url }
    } else if (r?.code === 'NAVIGATING') {
      // 页面已跳转发帖页继续发布：等 lastPublishResult 回传（或超时）
      out = { ok: false, code: 'NAVIGATING', error: '正在打开发帖页' }
      const deadline = Date.now() + 120_000
      while (Date.now() < deadline) {
        await sleep(1000)
        const lr = (await chrome.storage.local.get('lastPublishResult')).lastPublishResult as any
        if (lr?.at && lr.at >= startedAt) {
          out = { ok: !!lr.ok, postId: lr.postId, url: lr.url, error: lr.error }
          break
        }
      }
    } else {
      const error = r?.error || '发布失败'
      await finish({ ok: false, error })
      out = { ok: false, error }
    }
    // 上一条彻底结束后再等「发布间隔」，避免下一条抢跑
    const run = await getAutoRunSettings().catch(() => null)
    await sleep(Math.max(1, run?.publishGapSec ?? 5) * 1000)
    return out
  } catch (e: any) {
    const error = e?.message || '发布失败'
    await finish({ ok: false, error })
    return { ok: false, error }
  }
}

// 在 X 原生「预排期帖子」里逐条创建排期，不在插件内定时发送
async function performSchedulePost(msg: any): Promise<PublishPostResult> {
  const text = String(msg.text || '').trim()
  try {
    if (!text) return { ok: false, error: '内容为空' }
    let tab = await findXTab()
    if (!tab?.id) {
      const created = await chrome.tabs.create({ url: 'https://x.com/home', active: true }).catch(() => null)
      if (!created?.id) return { ok: false, error: '无法打开 x.com 页面' }
      tab = created
      await waitForContentReady(created.id, { type: 'XENV_PING' }, 25_000)
    }
    if (tab?.id == null) return { ok: false, error: '未找到 x.com 标签页' }
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {})
    const r = await sendTabMessage<any>(tab.id, {
      type: 'XENV_SCHEDULE_POST',
      text,
      scheduledAt: Number(msg.scheduledAt) || 0,
      typing: msg.typing !== false,
    }, 120_000)
    if (!r?.ok) return { ok: false, error: r?.error || '排期失败' }
    return { ok: true, clickedAt: Number(r.clickedAt) || undefined }
  } catch (e: any) {
    return { ok: false, error: e?.message || '排期失败' }
  }
}

// 批量排期队列：逐条调用 X 原生预排期；失败即暂停，避免连续失败
let scheduleTicking = false
// MV3 Service Worker 空闲会被回收，队列运行期间定期调用轻量扩展 API 保持唤醒
let scheduleKeepAlive: ReturnType<typeof setInterval> | undefined
function startScheduleKeepAlive() {
  if (scheduleKeepAlive) return
  scheduleKeepAlive = setInterval(() => {
    chrome.runtime.getPlatformInfo().catch(() => {})
  }, 20_000)
}
function stopScheduleKeepAlive() {
  if (scheduleKeepAlive) clearInterval(scheduleKeepAlive)
  scheduleKeepAlive = undefined
}
async function runPublishSchedule(): Promise<void> {
  if (scheduleTicking) return
  scheduleTicking = true
  startScheduleKeepAlive()
  let failStreak = 0
  try {
    while (true) {
      const s = await getPublishSchedule()
      if (!s.enabled) return
      const next = s.items
        .filter((x) => x.status === 'pending')
        .sort((a, b) => a.scheduledAt - b.scheduledAt)[0]
      if (!next) {
        const cur = await getPublishSchedule()
        await chrome.storage.local.set({ [PUBLISH_SCHEDULE_KEY]: { ...cur, enabled: false, nextRunAt: 0, updatedAt: Date.now() } })
        return
      }
      const opStartedAt = Date.now()
      await patchPublishScheduleItem(next.id, { status: 'scheduling', startedAt: opStartedAt })
      const task = publishChain.then(() => performSchedulePost({
        text: next.text,
        scheduledAt: next.scheduledAt,
      }))
      publishChain = task.catch(() => {})
      const r = await task
      await patchPublishScheduleItem(next.id, {
        status: r.ok ? 'scheduled' : 'failed',
        error: r.ok ? undefined : (r.error || '排期失败'),
      })
      failStreak = r.ok ? 0 : failStreak + 1
      // 单条失败不打断队列；连续 3 条失败才暂停，避免账号/页面异常时无限刷失败
      if (failStreak >= 3) {
        const cur = await getPublishSchedule()
        await chrome.storage.local.set({ [PUBLISH_SCHEDULE_KEY]: { ...cur, enabled: false, nextRunAt: 0, updatedAt: Date.now() } })
        return
      }
      const cur = await getPublishSchedule()
      if (!cur.enabled || !cur.items.some((x) => x.status === 'pending')) {
        await savePublishSchedule({ ...cur, enabled: false, nextRunAt: 0 })
        return
      }
      // 上一条点击「安排表」成功后开始倒计时，倒计时结束再处理下一条
      const gapMs = Math.max(5, Number(cur.intervalSec) || 20) * 1000
      const baseAt = Number(r.clickedAt) || Date.now()
      const dueAt = Math.max(Date.now(), baseAt + gapMs)
      await savePublishSchedule({ ...cur, nextRunAt: dueAt })
      await sleep(Math.max(0, dueAt - Date.now()))
      const after = await getPublishSchedule()
      await savePublishSchedule({ ...after, nextRunAt: 0 })
      if (!after.enabled) return
    }
  } finally {
    scheduleTicking = false
    stopScheduleKeepAlive()
  }
}

async function ensureScheduleAlarm() {
  const existing = await chrome.alarms.get(PUBLISH_SCHEDULE_ALARM).catch(() => null)
  if (!existing) chrome.alarms.create(PUBLISH_SCHEDULE_ALARM, { periodInMinutes: 1 })
}
ensureScheduleAlarm().catch(() => {})
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === PUBLISH_SCHEDULE_ALARM) runPublishSchedule().catch(() => {})
})

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // 关注关系悬浮窗：扫描关注列表统计互关 / 单向 / 被取关
  if (msg?.type === 'RELATIONS_SCAN') {
    scanRelations(msg.force === true)
      .then(() => sendResponse({ ok: true }))
      .catch((e: any) => sendResponse({ ok: false, error: e?.message || '扫描失败' }))
    return true
  }
  // 内容脚本汇报自动运行阶段（如「正在点赞」），统一走 background 的状态去重逻辑
  if (msg?.type === 'XENV_SET_AUTO_STATUS' && msg.status && typeof msg.status.phase === 'string') {
    setAutoStatus(msg.status)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }))
    return true
  }
  // 内容脚本发起 CDP 鼠标点击：走 Chrome 原生输入管线，派发 isTrusted=true 的事件
  // 风控层面和用户自己点一模一样。背景 worker 负责真正的 debugger attach + click 序列。
  if (msg?.type === 'XENV_CDP_CLICK' && typeof msg.x === 'number' && typeof msg.y === 'number') {
    ;(async () => {
      const tabId = sender.tab?.id
      if (tabId == null) { sendResponse({ ok: false, error: '无法确定 tabId' }); return }
      try {
        // 关键校验：CDP attach 只能作用于 http(s) 页面；若标签页是扩展页/chrome:// 页，
        // Chrome 会报 "Cannot access a chrome-extension:// URL of different extension"
        const tab = await chrome.tabs.get(tabId).catch(() => null)
        if (!tab?.url || !/^https?:\/\/(x|twitter)\.com\//.test(tab.url)) {
          sendResponse({ ok: false, error: `当前标签页不是 x.com 推文页（${String(tab?.url || '未知').slice(0, 80)}）` })
          return
        }
        await cdpClick(tabId, { x: msg.x, y: msg.y })
        sendResponse({ ok: true })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || 'CDP 点击失败' })
      }
    })()
    return true
  }

  // 内容脚本询问自身 tabId：静默采集只有目标标签才响应，避免多标签同路径误触发/误关
  if (msg?.type === 'XENV_WHOAMI') {
    sendResponse({ tabId: sender.tab?.id ?? null })
    return true
  }
  if (msg?.type === 'XENV_START_CAPTURE' && typeof msg.url === 'string') {
    const url = msg.url as string
    // 用存储标记驱动采集，避免 X 路由重写 URL 丢掉 query 参数
    let path = ''
    try { path = new URL(url).pathname } catch { /* noop */ }
    const writeRequest = (tabId?: number) => chrome.storage.local.set({
      accountCaptureRequest: { at: Date.now(), url, path, ...(tabId != null ? { tabId } : {}) },
    }).catch(() => {})
    chrome.windows.create({
      url, type: 'popup', focused: false,
      width: 960, height: 720, left: 60, top: 60,
    }).then((win) => {
      if (win?.id != null) captureWindows.add(win.id)
      const tabId = win?.tabs?.[0]?.id
      if (tabId != null) {
        captureTabs.add(tabId)
        writeRequest(tabId)
        chrome.tabs.update(tabId, { muted: true }).catch(() => {})
      } else {
        writeRequest()
      }
      if (win?.id != null) {
        const winId = win.id
        const startedAt = Date.now()
        // 若窗口被遮挡导致页面不渲染，12 秒无数据时短暂置前，确保采集成功
        setTimeout(async () => {
          if (!captureWindows.has(winId)) return
          const r = await chrome.storage.local.get('accountData').catch(() => null)
          const updated = Number((r as any)?.accountData?.updatedAt || 0)
          if (updated < startedAt) chrome.windows.update(winId, { focused: true, drawAttention: true }).catch(() => {})
        }, 12000)
        setTimeout(() => {
          if (captureWindows.has(winId)) {
            captureWindows.delete(winId)
            if (tabId != null) captureTabs.delete(tabId)
            chrome.windows.remove(winId).catch(() => {})
          }
        }, 60000)
      }
    }).catch(() => {
      chrome.tabs.create({ url, active: false }).then((tab) => {
        if (tab?.id != null) {
          const fallbackTabId = tab.id
          captureTabs.add(fallbackTabId)
          writeRequest(fallbackTabId)
          // 与弹窗路径一致的 60 秒兜底：采集未完成时也能关闭本扩展创建的标签
          setTimeout(() => {
            if (!captureTabs.has(fallbackTabId)) return
            captureTabs.delete(fallbackTabId)
            chrome.tabs.remove(fallbackTabId).catch(() => {})
          }, 60000)
        } else {
          writeRequest()
        }
      }).catch(() => { writeRequest() })
    })
    return
  }
  if (msg?.type === 'XENV_CAPTURE_DONE') {
    const winId = sender.tab?.windowId
    if (winId != null && captureWindows.has(winId)) {
      captureWindows.delete(winId)
      if (sender.tab?.id != null) captureTabs.delete(sender.tab.id)
      setTimeout(() => chrome.windows.remove(winId).catch(() => {}), 800)
      return
    }
    const tabId = sender.tab?.id
    // 只关闭本扩展创建的采集标签；用户自己的 x.com 标签即使误发完成信号也不处理
    if (tabId != null && captureTabs.has(tabId)) {
      captureTabs.delete(tabId)
      setTimeout(() => { chrome.tabs.remove(tabId).catch(() => {}) }, 800)
      return
    }
    return
  }
  // 详情页上下文就绪后：按真实对话上下文重生成回复（自动模式用）
  if (msg?.type === 'XENV_REGENERATE' && msg.context) {
    ;(async () => {
      try {
        const s = await getSettings()
        const replies = (msg as any).kind === 'comment'
          ? await (async () => {
              const thread = msg.context.thread || []
              const text = await generateCommentReply({
                commentAuthor: String(msg.context.authorHandle || '').replace(/^@/, ''),
                commentText: msg.context.text,
                postText: thread[0] || '',
                thread,
                myPreviousReply: thread.length > 1 ? thread[thread.length - 1] : '',
                comments: msg.context.comments,
              }, s)
              return text ? [{ tone: 'adaptive' as const, text }] : []
            })()
          : await generateReplies(msg.context, s)
        const text = replies?.[0]?.text?.trim() || ''
        if (text && msg.postId) await updateDetected(String(msg.postId), { drafts: replies }).catch(() => {})
        sendResponse({ text, replies })
      } catch (e: any) {
        sendResponse({ text: '', error: e?.message || '重新生成失败' })
      }
    })()
    return true
  }
  // ---------- 热点采集（X榜单 + 全网多源） ----------
  if (msg?.type === 'XBD_COLLECT_START') {
    ;(async () => {
      const limit = Math.max(10, Math.min(150, Number(msg.limit) || 60))
      const keyword = String(msg.query || '').trim().slice(0, 40)
      const stats: { name: string; label: string; count: number; error?: string }[] = []
      collectLog = []
      logStep(`开始采集：关键词「${keyword || '今日热点'}」，目标 ${limit} 条`)

      // ---------- 逐个平台采集（严格顺序：X榜单 → 热榜 → Google → Bing → Yahoo） ----------
      const engines = ['google', 'bing', 'yahoo'] as const
      const groups: HotItemRaw[][] = []
      const setStage = (label: string) => {
        if (label) logStep(label)
        return chrome.storage.local.set({ hotCollectProgress: { label, at: Date.now() } }).catch(() => {})
      }

      // 1) X榜单推文榜（拟人浏览，必要时新开/切换标签页）
      await setStage('正在采集 X榜单')
      try {
        const tab = await findOrOpenXbdTab(keyword)
        if (!tab?.id) throw new Error('无法打开 X榜单推文榜页面')
        const urlRe = /^https:\/\/xbangdan\.com\/posts\b/
        if (!(await waitForTabUrl(tab.id, urlRe, 20_000))) throw new Error('X榜单推文榜页面打开超时')
        if (!(await waitForContentReady(tab.id, { type: 'XBD_PING' }, 20_000))) throw new Error('X榜单页面未就绪，请刷新后重试')
        const r = await sendTabMessage<{ ok: boolean; items?: any[]; error?: string }>(
          tab.id,
          { type: 'XBD_COLLECT', limit: Math.max(10, Math.round(limit * 0.4)), typing: true },
          60_000,
        )
        if (!r?.ok || !Array.isArray(r.items)) throw new Error(r?.error || '采集失败')
        if (r.items.length) {
          groups.push(r.items as HotItemRaw[])
          stats.push({ name: 'xbangdan', label: 'X榜单', count: r.items.length })
        } else {
          stats.push({ name: 'xbangdan', label: 'X榜单', count: 0, error: '未读取到内容' })
        }
      } catch (e: any) {
        stats.push({ name: 'xbangdan', label: 'X榜单', count: 0, error: String(e?.message || e) })
        logStep(`X榜单失败：${e?.message || e}`)
      }
      logStep(`X榜单完成：${stats.find((s) => s.name === 'xbangdan')?.count ?? 0} 条`)

      // 2) 国内外热榜（接口采集，无需打开页面）
      await setStage('正在采集全网热榜')
      try {
        const ext = await collectExternalHot(keyword, 25, limit)
        stats.push(...ext.stats)
        if (ext.items.length) groups.push(ext.items)
        logStep(`全网热榜完成：${ext.items.length} 条`)
      } catch (e: any) {
        stats.push({ name: 'external', label: '热榜来源', count: 0, error: String(e?.message || e) })
        logStep(`全网热榜失败：${e?.message || e}`)
      }

      // 3) 搜索引擎：一个平台搜完再下一个（真实输入 → 等结果 → 停留 → 关闭 → 下一个）
      for (const engine of engines) {
        const q = keyword || '今日热点'
        await setStage(`正在 ${SEARCH_LABEL[engine]} 搜索`)
        const direct = await collectSearchTab(engine, q, 10)
        let pushed = false
        if (direct.items.length) {
          stats.push({ name: `${engine}_search`, label: SEARCH_LABEL[engine], count: direct.items.length })
          groups.push(direct.items)
          pushed = true
        } else if (engine !== 'yahoo') {
          // 直接搜索失败：Google / Bing 走 RSS 兜底（Yahoo 无兜底）
          try {
            const fb = await fetchSearchFallback(engine, q, 10)
            if (fb.length) {
              stats.push({ name: `${engine}_search`, label: SEARCH_LABEL[engine] + '（RSS 兜底）', count: fb.length })
              groups.push(fb)
              pushed = true
            }
          } catch { /* 忽略兜底失败 */ }
        }
        if (!pushed) {
          stats.push({ name: `${engine}_search`, label: SEARCH_LABEL[engine], count: 0, error: direct.error || '未读取到结果' })
        }
        // 上一个平台的标签已确认关闭，再留 600ms 间隔后进入下一个
        await sleep(600)
      }
      await setStage('')

      // 轮转合并各来源（每个来源都有代表条目），再去重截断
      const seen = new Set<string>()
      const finalItems: HotItemRaw[] = []
      let round = 0
      while (finalItems.length < limit && groups.some((g) => g.length) && round < 5000) {
        const g = groups[round % groups.length]
        round++
        const it = g.shift()
        if (!it?.url || seen.has(it.url)) continue
        seen.add(it.url)
        finalItems.push(it)
      }

      if (!finalItems.length) {
        logStep('结束：所有来源都没有数据')
        await flushCollectLog()
        sendResponse({ ok: false, error: '所有来源都没有采集到数据，请检查网络后重试', stats, query: keyword, log: collectLog })
        return
      }
      const res = await addHotInspirations(finalItems)
      logStep(`结束：读取 ${finalItems.length} 条，新增 ${(res as any)?.added ?? 0} 条`)
      await flushCollectLog()
      sendResponse({ ok: true, ...res, total: finalItems.length, stats, query: keyword, log: collectLog })
    })().catch(async (e: any) => {
      logStep(`采集异常：${e?.message || e}`)
      await flushCollectLog()
      sendResponse({ ok: false, error: e?.message || '采集失败', log: collectLog })
    })
    return true
  }

  // ---------- 原创帖发布（转给 x.com 内容脚本执行） ----------
  if (msg?.type === 'XENV_PUBLISH_POST') {
    // 关键：立即回应，避免排队等待期间消息通道被关闭
    // （否则页面侧会报 "message channel closed before a response was received"）
    // 实际发布进度通过 storage.lastPublishResult 回传，设置页已有监听
    sendResponse({ ok: false, code: 'NAVIGATING', error: '已加入发布队列，将按发布间隔自动发送' })
    const task = publishChain.then(() => performPublishPost(msg))
    publishChain = task.catch(() => {})
    return true
  }

  // ---------- 批量定时发布：立即检查一次到期任务 ----------
  if (msg?.type === 'XENV_RUN_PUBLISH_SCHEDULE') {
    runPublishSchedule().catch(() => {})
    sendResponse({ ok: true })
    return true
  }

  // ---------- 封面生成：打开豆包并自动填入提示词 ----------
  if (msg?.type === 'XENV_DOUBAO_IMAGE') {
    ;(async () => {
      const prompt = String(msg.prompt || '').trim()
      if (!prompt) { sendResponse({ ok: false, error: '封面提示词为空' }); return }
      try {
        const tab = await chrome.tabs.create({ url: 'https://www.doubao.com/chat/', active: true }).catch(() => null)
        if (!tab?.id) { sendResponse({ ok: false, error: '无法打开豆包页面' }); return }
        await waitForContentReady(tab.id, { type: 'XENV_PING' }, 30_000)
        const r = await sendTabMessage<any>(tab.id, { type: 'XENV_DOUBAO_IMAGE', prompt }, 40_000)
        sendResponse(r ?? { ok: false, error: '豆包页面未响应' })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || '打开豆包失败' })
      }
    })()
    return true
  }

  // ---------- 长文发布（X Articles，转给 /compose/articles 内容脚本） ----------
  if (msg?.type === 'XENV_PUBLISH_ARTICLE') {
    sendResponse({ ok: false, code: 'NAVIGATING', error: '正在打开发布长文页…' })
    const title = String(msg.title || '').trim()
    const body = String(msg.body || '').trim()
    const coverDataUrl = String(msg.coverDataUrl || '').trim()
    const finish = async (result: Record<string, unknown>) => {
      await chrome.storage.local.set({
        lastPublishResult: { ...result, kind: 'article', title, body, at: Date.now() },
      }).catch(() => {})
    }
    const task = publishChain.then(async () => {
      try {
        if (!title || !body) { await finish({ ok: false, error: '标题或正文为空' }); return }
        const tab = await chrome.tabs.create({ url: 'https://x.com/compose/articles', active: true }).catch(() => null)
        if (!tab?.id) { await finish({ ok: false, error: '无法打开长文编辑页' }); return }
        await waitForContentReady(tab.id, { type: 'XENV_PING' }, 30_000)
        let r: any = null
        // 页面可能在点「创建」后刷新 / 加载较慢：NO_EDITOR 或通道中断时重试
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            r = await sendTabMessage<any>(tab.id, {
              type: 'XENV_PUBLISH_ARTICLE',
              title,
              body,
              coverDataUrl,
              typing: msg.typing !== false,
            }, 120_000)
          } catch {
            r = { ok: false, code: 'NO_EDITOR', error: '页面正在加载' }
          }
          if (r?.ok) break
          if (r?.code === 'NO_EDITOR' || r?.code === 'NAVIGATING') {
            await sleep(6000)
            continue
          }
          break
        }
        if (r?.ok) await finish({ ok: true, url: r.url, articleUrl: r.url, warning: r.warning })
        else await finish({ ok: false, code: r?.code, error: r?.error || '发布长文失败' })
      } catch (e: any) {
        await finish({ ok: false, error: e?.message || '发布长文失败' })
      }
    })
    publishChain = task.catch(() => {})
    return true
  }

  // ---------- 手动刷新已发布内容指标 ----------
  if (msg?.type === 'XENV_REFRESH_METRICS') {
    ;(async () => {
      const tab = await findXTab()
      if (!tab?.id) { sendResponse({ ok: false, error: '未找到 x.com 标签页' }); return }
      try {
        const r = await sendTabMessage<any>(tab.id, { type: 'XENV_SCAN_PUBLISH_METRICS' }, 20_000)
        sendResponse(r ?? { ok: false })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || '刷新失败' })
      }
    })()
    return true
  }

  if (msg?.type !== 'XENV_INJECT_HOOK') return
  const tabId = sender.tab?.id
  if (tabId == null) return
  chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    files: ['xenv-net-hook.js'],
  }).catch(() => {})
})

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})

// 发布结果回传（内容脚本打开 /compose/post 后完成发布）：登记监控任务
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.lastPublishResult) return
  recordPublishTask(changes.lastPublishResult.newValue).catch(() => {})
})

// 已发布内容指标：每 10 分钟让 x.com 内容脚本扫一遍当前可见推文（被动旁路，不主动抓接口）
setInterval(() => {
  findXTab()
    .then((tab) => {
      if (tab?.id == null) return
      return sendTabMessage(tab.id, { type: 'XENV_SCAN_PUBLISH_METRICS' }, 20_000)
    })
    .catch(() => {})
}, 10 * 60_000)

// 重载/更新扩展后：优先补注入内容脚本，不强制刷新标签页
// （x.com 里有草稿时，强制 reload 会触发 Chrome「重新加载此网站？」确认框）
async function reloadOpenXTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] })
    const file = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0]
    if (!file) return
    for (const tab of tabs) {
      if (tab.id == null) continue
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] }).catch(() => {})
    }
  } catch { /* noop */ }
}
chrome.runtime.onInstalled.addListener(() => { reloadOpenXTabs() })
chrome.runtime.onStartup.addListener(() => { reloadOpenXTabs() })

// 记住用户侧边栏位置偏好（Chrome 会沿用上次手动拖动的位置；首次引导用户拖到左侧）
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get('sidePanelSide').then(({ sidePanelSide }) => {
    if (!sidePanelSide) chrome.storage.local.set({ sidePanelSide: 'left' })
  })
})

// 每日用量（本地计数，跨天重置）
async function dailyCount(): Promise<number> {
  const { usage } = await chrome.storage.local.get('usage')
  const today = new Date().toDateString()
  return usage?.date === today ? usage.count : 0
}

async function bumpDaily(): Promise<void> {
  const today = new Date().toDateString()
  const count = (await dailyCount()) + 1
  await chrome.storage.local.set({ usage: { date: today, count } })
}

// 分级频率风控：两次生成 ≥10s，每分钟 ≤3 次，每小时 ≤15 次
const minuteStamps: number[] = []
const hourStamps: number[] = []
let lastGenTime = 0

function checkRate(): number {
  // 返回 0 表示放行，否则为需冷却秒数
  const now = Date.now()
  const sinceLast = (now - lastGenTime) / 1000
  if (lastGenTime && sinceLast < 10) return Math.ceil(10 - sinceLast)
  while (minuteStamps.length && now - minuteStamps[0] > 60_000) minuteStamps.shift()
  if (minuteStamps.length >= 3) return Math.ceil((60_000 - (now - minuteStamps[0])) / 1000)
  while (hourStamps.length && now - hourStamps[0] > 3_600_000) hourStamps.shift()
  if (hourStamps.length >= 15) return Math.ceil((3_600_000 - (now - hourStamps[0])) / 1000)
  return 0
}

function recordGen() {
  const now = Date.now()
  lastGenTime = now
  minuteStamps.push(now)
  hourStamps.push(now)
}

chrome.runtime.onMessage.addListener((msg: MsgGenerate, _s, sendResponse) => {
  if (msg.type !== 'GENERATE_REPLIES') return
  ;(async () => {
    try {
      const cooldown = checkRate()
      if (cooldown > 0) throw new Error(`操作过于频繁，请 ${cooldown} 秒后再试`)
      const settings = await getSettings()
      if (!settings.apiKey) throw new Error('请先在插件设置中配置 API Key')
      if (settings.dailyLimit > 0) {
        const used = await dailyCount()
        if (used >= settings.dailyLimit) throw new Error(`已达今日调用上限（${settings.dailyLimit} 次），明日 0 点重置`)
      }
      recordGen()
      const replies = msg.kind === 'comment'
        ? await (async () => {
            // 手动生成「自动回复」草稿：走评论回复智能体，并带上完整对话上下文
            const thread = msg.context.thread || []
            const text = await generateCommentReply({
              commentAuthor: String(msg.context.authorHandle || '').replace(/^@/, ''),
              commentText: msg.context.text,
              postText: thread[0] || '',
              thread,
              myPreviousReply: thread.length > 1 ? thread[thread.length - 1] : '',
              comments: msg.context.comments,
            }, settings)
            return text ? [{ tone: 'adaptive' as const, text }] : []
          })()
        : await generateReplies(msg.context, settings)
      await bumpDaily()
      // 写入生成历史
      const entry = {
        id: Date.now(),
        time: Date.now(),
        source: msg.context.authorHandle,
        text: msg.context.text.slice(0, 120),
        replies,
      }
      const history = [entry, ...settings.history].slice(0, settings.historyLimit)
      await saveSettings({ ...settings, history })
      sendResponse({ type: 'REPLIES_RESULT', replies } satisfies MsgReplies)
    } catch (e: any) {
      sendResponse({ type: 'REPLIES_RESULT', replies: null, error: e.message } satisfies MsgReplies)
    }
  })()
  return true // 异步响应
})
