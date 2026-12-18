// Content Script：DOM 注入 + React/Ant Design 面板 + 内容提取
import { GeneratedReply, MsgGenerate, MsgReplies, Settings, TweetContext, truncateXText, xTextWeight, looksDegenerate } from '../shared/types'
import { isSensitive, matchContentFilter } from '../shared/moderation'
import { addInspiration, removeInspirationByUrl } from '../shared/inspiration'
import { getAutoRunSettings, getAutoState, inQuietRange } from '../shared/automation'
import { COMMENT_PACE_KEY, getDetected, postKey } from '../shared/monitor'
import { detectLang, canReplyToLang } from '../shared/lang'
import { addViolationLog } from '../shared/violationlog'
import { blockHandle } from '../shared/accountRules'
import { setupTimelineScanner } from './monitor'
import { setupDmScanner } from './dm'
import { initViralMonitor } from './viral'
import { initAccountCapture } from './account'
import { initPublishWatch } from './publishWatch'
import { initRelationsPanel } from './relationsPanel'
import { PUBLISH_SCHEDULE_KEY, DEFAULT_PUBLISH_SCHEDULE, getPublishSchedule, PublishSchedule } from '../shared/publishSchedule'
import { markSelfNavigation } from './nav'
import { mountReplyPanel } from './panel'
import { getTweetArticles, getTweetActionGroup, getTweetReplyButton, getTweetIdFromArticle, getTweetText, getTweetAuthorHandle, getTweetContextInfo, matchActionLabel } from './viral/dom'
import './viral/viral.css'

// 注入探针：content script 成功加载时打一条日志，方便在页面控制台确认扩展是否生效
try {
  console.info('[FlowLens] content script 已注入 v' + chrome.runtime.getManifest().version)
} catch { /* 扩展上下文失效时忽略 */ }

// 扩展重载后，旧页面脚本会失去扩展上下文（Extension context invalidated）。
// 静默这一类错误，避免控制台被刷屏；其他错误照常抛出。
;(() => {
  const isInvalid = (v: any) => /Extension context invalidated/i.test(String(v?.message ?? v ?? ''))
  window.addEventListener('unhandledrejection', (e) => {
    if (isInvalid((e as PromiseRejectionEvent)?.reason)) e.preventDefault()
  })
  window.addEventListener('error', (e) => {
    const ev = e as ErrorEvent
    if (isInvalid(ev?.error) || /Extension context invalidated/i.test(String(ev?.message || ''))) e.preventDefault()
  })
})()

// ---------- 自动运行期间保持屏幕不休眠 ----------
// 用 Screen Wake Lock：只要 x.com 标签页可见，就阻止屏幕休眠/息屏。
// 说明：浏览器扩展无法直接控制系统屏保，这是浏览器允许的方式；x.com 标签页需保持在前台可见。
let wakeLock: any = null
async function refreshWakeLock(active: boolean): Promise<void> {
  try {
    if (!active || document.visibilityState !== 'visible') {
      if (wakeLock) {
        await wakeLock.release?.().catch?.(() => {})
        wakeLock = null
      }
      return
    }
    if (wakeLock && !wakeLock.released) return
    const nav = navigator as any
    if (!nav.wakeLock?.request) return
    wakeLock = await nav.wakeLock.request('screen')
    wakeLock?.addEventListener?.('release', () => { wakeLock = null })
  } catch { /* 不支持时静默降级 */ }
}

function setupKeepAwake() {
  let active = false
  const sync = async () => {
    try {
      const [run, st] = await Promise.all([getAutoRunSettings(), getAutoState()])
      active = !!(run as any).keepAwake && !!run.enabled && !st.paused
    } catch {
      active = false
    }
    await refreshWakeLock(active)
  }
  sync().catch(() => {})
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.autoRunSettings || changes.autoState) sync().catch(() => {})
  })
  document.addEventListener('visibilitychange', () => { refreshWakeLock(active).catch(() => {}) })
  window.setInterval(() => { refreshWakeLock(active).catch(() => {}) }, 30_000)
}

// 扩展重载/更新后，旧页面里的内容脚本会失去扩展上下文：
// 此时任何 chrome.* 调用都会抛 "Extension context invalidated"，属于正常现象，应静默退出。
function isContextInvalidated(e?: any): boolean {
  try {
    if (!chrome?.runtime?.id) return true
  } catch {
    return true
  }
  return /Extension context invalidated|The message port closed|message port closed before a response/i
    .test(String(e?.message ?? e ?? ''))
}

// X 在输入框有草稿时会注册 beforeunload 保护，导致扩展在自动填入后跳转/重载时
// 弹出 Chrome「重新加载此网站？」确认框。这里记录页面的 beforeunload 处理器，
// 在扩展主动跳转前临时解除，避免打断自动流程（不做任何其他拦截）。
const pageUnloadHandlers: Array<EventListenerOrEventListenerObject> = []
let pageUnloadPropHandler: any = null
;(() => {
  const origAdd = window.addEventListener.bind(window)
  const origRemove = window.removeEventListener.bind(window)
  window.addEventListener = function (type: string, listener: any, options?: any) {
    try {
      if (type === 'beforeunload' && listener) pageUnloadHandlers.push(listener)
    } catch { /* noop */ }
    return origAdd(type, listener, options)
  } as typeof window.addEventListener
  window.removeEventListener = function (type: string, listener: any, options?: any) {
    try {
      if (type === 'beforeunload' && listener) {
        const i = pageUnloadHandlers.indexOf(listener)
        if (i >= 0) pageUnloadHandlers.splice(i, 1)
      }
    } catch { /* noop */ }
    return origRemove(type, listener, options)
  } as typeof window.removeEventListener
  // 兼容 window.onbeforeunload = fn 的写法
  try {
    Object.defineProperty(window, 'onbeforeunload', {
      configurable: true,
      get() { return pageUnloadPropHandler },
      set(v) { pageUnloadPropHandler = v },
    })
  } catch { /* noop */ }
})()
// 扩展主动跳转前调用：临时解除页面 beforeunload，避免 Chrome 弹出「重新加载此网站？」
// 页面（MAIN world）的 beforeunload 由 xenv-net-hook.js 统一拦截并解除
function suppressPageUnloadGuard() {
  for (const h of [...pageUnloadHandlers]) {
    try {
      window.removeEventListener('beforeunload', h as any)
    } catch { /* noop */ }
  }
  pageUnloadHandlers.length = 0
  pageUnloadPropHandler = null
  try { window.postMessage({ __xenv: true, type: 'XENV_SUPPRESS_UNLOAD' }, '*') } catch { /* noop */ }
}

// 防重复注入：优先用 chrome.runtime 上的标记（扩展重载后会失效重置）。
// chrome 命名空间对象若不可扩展，则退化为“总是初始化”，保证功能可用而不是脚本报错。
const CONTENT_BUILD = '2026-12-06n'
const rt = chrome.runtime as any
function claimCtxFlag(key: string, value: string): boolean {
  try {
    if (rt[key] === value) return false
    rt[key] = value
    return true
  } catch {
    return true
  }
}
const IS_NEW_BUILD = claimCtxFlag('__xenvContentVersion', CONTENT_BUILD)

// 先注册消息桥，确保即使后续初始化异常，侧边栏/后台也能连上
setupReplyBridge()

if (IS_NEW_BUILD) {
  // 自动运行期间保持屏幕不休眠（Screen Wake Lock）
  try { setupKeepAwake() } catch { /* noop */ }
  // 爆款监测在 document_start 立即启动；即使它初始化失败，也不影响下面的 AI 回复功能
  try {
    initViralMonitor()
  } catch (e) {
    console.warn('[FlowLens] 爆款监测初始化失败：', e)
  }
  // 个人账号数据舱：被动采集当前账号推文与公开指标
  try {
    initAccountCapture()
  } catch (e) {
    console.warn('[FlowLens] 账号数据采集初始化失败：', e)
  }
  // 已发布内容监控 + 评论监听
  try {
    initPublishWatch()
  } catch (e) {
    console.warn('[FlowLens] 发布监控初始化失败：', e)
  }
  // 批量排期进度：在 X 右侧悬浮显示当前队列进度
  try {
    initScheduleProgressOverlay()
  } catch (e) {
    console.warn('[FlowLens] 排期进度悬浮层初始化失败：', e)
  }
  // 关注关系悬浮窗：互关 / 单向 / 被取关统计
  try {
    initRelationsPanel()
  } catch (e) {
    console.warn('[FlowLens] 关注关系悬浮窗初始化失败：', e)
  }
  // 若上次因推文不在虚拟列表而跳转详情页，这里继续完成填入/发送
  window.setTimeout(() => { resumePendingReply() }, 1200)
  // 页面加载较慢时补两次兜底（resumePendingReply 自身有并发锁，重复调用安全）
  window.setTimeout(() => { resumePendingReply() }, 4000)
  window.setTimeout(() => { resumePendingReply() }, 9000)
  // 若上次因打开发帖页而中断，这里继续完成原创帖发布
  window.setTimeout(() => { resumePendingPublish() }, 1500)
  // 长文：若点「创建」后整页刷新，继续完成发布
  window.setTimeout(() => { resumePendingArticle() }, 2000)
  window.setTimeout(() => { resumePendingArticle() }, 7000)
  window.setTimeout(() => { resumePendingArticle() }, 15000)
  // bfcache / 后退恢复时不会重跑模块初始化，补一次 pending 恢复
  window.addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) {
      window.setTimeout(() => { resumePendingReply() }, 300)
      window.setTimeout(() => { resumePendingPublish() }, 500)
    }
  })
}

// ---------- 内容提取 ----------
function extractTweet(article: Element): TweetContext {
  const handle = getTweetAuthorHandle(article)
  const ctx: TweetContext = {
    authorHandle: handle ? `/${handle}` : '',
    text: getTweetText(article),
    thread: extractThread(),
  }
  // 详情页：带上评论区，主贴过短时供 AI 理解原帖
  if (/\/status\/\d+/.test(location.pathname)) {
    try { ctx.comments = getTweetContextInfo(article).comments } catch { /* noop */ }
  }
  return ctx
}

function extractThread(): string[] {
  const articles = getTweetArticles()
    .map((a) => getTweetText(a))
    .filter(Boolean)
  return articles.slice(-8)
}

// ---------- 回复框定位与填入 ----------
// 新版 X 回复框是原生 textarea（aria-label「發佈你的回覆 / 发布你的回复」）；旧版是 Draft.js/富文本。
const REPLY_BOX_SELECTORS = [
  'textarea[aria-label*="回覆"]',
  'textarea[aria-label*="回复"]',
  'textarea[aria-label*="reply" i]',
  'textarea[placeholder*="回覆"]',
  'textarea[placeholder*="回复"]',
  '[data-testid="tweetTextarea_0"]',
  '[data-testid^="tweetTextarea_"]',
  '[role="dialog"] [contenteditable="true"][role="textbox"]',
  '[contenteditable="true"][role="textbox"]',
  'div[contenteditable="true"][data-contents="true"]',
]

// 发帖框（「有什麼新鮮事？ / 有什么新鲜事？」）绝不能被当作回复框，否则会误填首页发帖区
const COMPOSE_LABEL_RE = /新鮮事|新鲜事|what'?s happening|whats happening|有什么新鲜事|有什麼新鮮事/i
function isComposeBox(el: Element): boolean {
  const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`
  return COMPOSE_LABEL_RE.test(label)
}

function queryReplyBox(scope: ParentNode | null): HTMLElement | null {
  if (!scope) return null
  for (const sel of REPLY_BOX_SELECTORS) {
    const el = Array.from(scope.querySelectorAll<HTMLElement>(sel)).find((n) => !isComposeBox(n))
    if (el) return el
  }
  return null
}

function findReplyBox(): HTMLElement | null {
  const direct = document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')
    ?? document.querySelector<HTMLElement>('[data-testid^="tweetTextarea_"]')
  if (direct) return direct
  // 优先明确带「回覆/回复/reply」语义的 textarea
  for (const sel of ['textarea[aria-label*="回覆"]', 'textarea[aria-label*="回复"]', 'textarea[aria-label*="reply" i]', 'textarea[placeholder*="回覆"]', 'textarea[placeholder*="回复"]']) {
    const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find((n) => !isComposeBox(n))
    if (el) return el
  }
  return document.querySelector<HTMLElement>('[role="dialog"] [contenteditable="true"][role="textbox"]')
    ?? document.querySelector<HTMLElement>('[role="dialog"] div[contenteditable="true"]')
    ?? document.querySelector<HTMLElement>('.DraftEditor-editorContainer [contenteditable="true"]')
    ?? document.querySelector<HTMLElement>('form [contenteditable="true"][role="textbox"]')
    // 通用 textarea 兜底：排除发帖框
    ?? Array.from(document.querySelectorAll<HTMLElement>('textarea[aria-multiline="true"], textarea[placeholder], textarea[aria-label]'))
      .find((n) => !isComposeBox(n))
    ?? document.querySelector<HTMLElement>('div[contenteditable="true"]')
    ?? null
}

// X 的回复编辑器可能是这几种结构（新版是 textarea 或 contenteditable）
const COMPOSER_SEL = [
  'textarea[aria-label*="回覆"]',
  'textarea[aria-label*="回复"]',
  'textarea[aria-label*="reply" i]',
  'textarea[placeholder*="回覆"]',
  'textarea[placeholder*="回复"]',
  '[data-testid="tweetTextarea_0"]',
  'div[role="textbox"][contenteditable="true"]',
  '[data-testid="tweetTextarea_0RichTextInputContainer"] [contenteditable="true"]',
  '.DraftEditor-editorContainer [contenteditable="true"]',
  'div[contenteditable="true"]',
  'textarea[aria-multiline="true"]',
  'textarea[placeholder]',
  'textarea[aria-label]',
].join(', ')

function composerIn(root: Element | null): HTMLElement | null {
  if (!root) return null
  const list = Array.from(root.querySelectorAll<HTMLElement>(COMPOSER_SEL))
  return list.find((el) => !isComposeBox(el)) ?? null
}

// 严格按目标推文打开回复框：优先本推文内联编辑器，其次新弹出的回复弹窗
async function openReplyComposerForArticle(article: HTMLElement | null): Promise<HTMLElement | null> {
  if (!article) return null
  const local = composerIn(article)
  if (local) return local
  const inline = composerIn(article.parentElement)
  if (inline) return inline

  const targetId = getTweetIdFromArticle(article)
  for (const dialog of Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))) {
    if (targetId && dialog.querySelector(`a[href*="/status/${targetId}"]`)) {
      const b = composerIn(dialog)
      if (b) return b
    }
  }

  const replyBtn = getTweetReplyButton(article)
  if (!replyBtn) return null

  const before = new Set(Array.from(document.querySelectorAll('[role="dialog"]')))
  replyBtn.click()
  const start = Date.now()
  while (Date.now() - start < 8000) {
    const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
    const fresh = dialogs.find((d) => !before.has(d))
    for (const d of [fresh, ...dialogs]) {
      if (!d) continue
      const b = composerIn(d)
      if (b) return b
    }
    const again = composerIn(article) ?? composerIn(article.parentElement)
    if (again) return again
    await sleep(250)
  }
  return null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// 拟人输入：按码点 1~2 个字一组写入（避免拆坏 emoji），带随机停顿
async function typeIn(box: HTMLElement, text: string) {
  const chars = Array.from(text)
  let i = 0
  while (i < chars.length) {
    const step = 1 + Math.floor(Math.random() * 2)
    const chunk = chars.slice(i, i + step).join('')
    document.execCommand('insertText', false, chunk)
    i += step
    await sleep(35 + Math.random() * 70)
    if (Math.random() < 0.12) await sleep(250 + Math.random() * 400)
    if (/[，。！？,.!?\n]/.test(chunk)) await sleep(150 + Math.random() * 250)
  }
}

function editableOf(box: HTMLElement): HTMLElement {
  if (box.isContentEditable) return box
  return box.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"], [contenteditable="true"]') ?? box
}

function isTextarea(el: HTMLElement | null): el is HTMLTextAreaElement {
  return !!el && el.tagName === 'TEXTAREA'
}

// 新版 X 用原生 textarea + React 受控值：用原生 setter 写入再派发 input，才能被 React 接收
function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  try {
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')
    if (desc?.set) desc.set.call(el, value)
    else el.value = value
  } catch {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

// 参考 XReply Pro：编辑器的初始内容是一个换行 + 单个 <br>，应视为空
function readEditorText(editor: HTMLElement): string {
  if (isTextarea(editor)) return editor.value.replace(/\u00a0/g, ' ').trim()
  return String((editor as any).innerText ?? editor.textContent ?? '').replace(/\u00a0/g, ' ').trim()
}
function editorHasContent(editor: HTMLElement): boolean {
  if (isTextarea(editor)) return Boolean(editor.value.trim())
  if (editor.querySelector?.('img, video, [data-testid="attachments"]')) return true
  const raw = String((editor as any).innerText ?? editor.textContent ?? '')
  if (raw === '\n' && editor.textContent === '' && editor.querySelectorAll?.('br').length === 1) return false
  return Boolean(raw.replace(/\u00a0/g, ' '))
}

// 聚焦并把光标放到编辑器末尾（Draft.js 需要编辑器内部存在选区）
function focusEditor(editor: HTMLElement): boolean {
  if (!editor?.isConnected) return false
  editor.focus()
  if (isTextarea(editor)) {
    try { editor.setSelectionRange(editor.value.length, editor.value.length) } catch { /* noop */ }
    return document.activeElement === editor
  }
  if (document.activeElement !== editor) return false
  const selection = window.getSelection()
  if (!selection) return false
  if (!editor.contains(selection.anchorNode)) {
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  return editor.contains(selection.anchorNode)
}

function selectEditorAll(editor: HTMLElement) {
  if (isTextarea(editor)) { editor.focus(); editor.select(); return }
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(editor)
  selection.removeAllRanges()
  selection.addRange(range)
}

// XReply Pro 的核心做法：派发带 DataTransfer 的 paste 事件，让 X 自己的粘贴处理器写入
function insertViaPaste(editor: HTMLElement, text: string): boolean {
  try {
    const dt = new DataTransfer()
    dt.setData('text/plain', text)
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: dt })
    const notPrevented = editor.dispatchEvent(ev)
    // X 的粘贴处理器通常会 preventDefault；也可能不拦截但内容已写入
    return !notPrevented || editorHasContent(editor)
  } catch { return false }
}

async function fillReply(text: string, typing: boolean, opts: { box?: HTMLElement; silent?: boolean } = {}) {
  // 兜底：任何入口填入前都按 X 权重截断，并拦截模型复读乱码
  text = truncateXText(String(text || ''))
  if (looksDegenerate(text)) throw new Error('生成内容为重复乱码，已拦截')
  const box = opts.box ?? findReplyBox()
  if (!box) throw new Error('请先点开回复框再选择草稿')
  const editor = editableOf(box)

  // 新版 X：原生 textarea 回复框
  if (isTextarea(editor)) {
    const current = editor.value
    let final = text
    if (current.trim()) {
      if (opts.silent) {
        final = text
      } else {
        const mode = prompt(`输入框已有内容：\n「${current.slice(0, 80)}${current.length > 80 ? '…' : ''}」\n\n输入「覆盖」替换，或「追加」保留在末尾：`)
        if (mode === null) return
        final = mode === '追加' ? `${current}\n${text}` : text
      }
    }
    focusEditor(editor)
    // 拟人输入：逐字写入（不是一次性粘贴），输入后再校验一次
    if (typing) {
      if (current.trim()) setTextareaValue(editor, '')
      await typeIn(editor, final)
      if (editor.value.trim()) return
    }
    setTextareaValue(editor, final)
    return
  }

  const existing = readEditorText(editor)
  if (existing) {
    if (opts.silent) {
      selectEditorAll(editor)
      document.execCommand('delete', false)
    } else {
      const mode = prompt(`输入框已有内容：\n「${existing.slice(0, 80)}${existing.length > 80 ? '…' : ''}」\n\n输入「覆盖」替换，或「追加」保留在末尾：`)
      if (mode === null) return
      if (mode !== '追加') {
        selectEditorAll(editor)
        document.execCommand('delete', false)
      } else {
        document.execCommand('insertText', false, '\n')
      }
    }
  }

  if (!focusEditor(editor)) {
    // 焦点竞争时重试一次
    await sleep(120)
    focusEditor(editor)
  }

  // 1) 逐字输入（可选的拟人模式）
  if (typing) {
    await typeIn(editor, text)
    if (editorHasContent(editor)) return
  }
  // 2) 粘贴事件（最稳定）
  if (insertViaPaste(editor, text) && editorHasContent(editor)) return
  await sleep(150)
  if (editorHasContent(editor)) return
  // 3) execCommand 兜底
  try { document.execCommand('insertText', false, text) } catch { /* noop */ }
  await sleep(120)
  if (editorHasContent(editor)) return
  // 4) 最末兜底：写入文本并派发 input
  try {
    editor.textContent = text
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
  } catch { /* noop */ }
}

// ---------- 按 postId 定位推文 / 自动填入 / 自动发送 ----------
function findArticleByPostId(postId?: string): HTMLElement | null {
  if (!postId) {
    const active = document.activeElement?.closest('article') as HTMLElement | null
    return active ?? getTweetArticles()[0] ?? null
  }
  // 兼容旧数据里 /用户名/status/123 形式的 id，统一提取数字部分
  const numericId = String(postId).match(/\/status\/(\d+)/)?.[1] ?? String(postId)
  // 用精确 id 比较，避免 /status/123 命中 /status/123456
  const links = document.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')
  let fallback: HTMLElement | null = null
  for (const link of links) {
    const href = link.getAttribute('href') || ''
    const id = href.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1]
    if (id !== numericId) continue
    const article = link.closest('article') as HTMLElement | null
    if (!article) continue
    // 优先匹配「推文自身」的 status 链接，避免命中引用/回复里的链接
    const own = Array.from(article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]'))
      .find((a) => a.closest('article') === article)
    const ownId = own?.getAttribute('href')?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1]
    if (ownId === numericId) return article
    if (!fallback) fallback = article
  }
  return fallback
}

async function waitForReplyBox(article: HTMLElement | null, allowAnyDialog = false, timeout = 8000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const box = findReplyBoxForArticle(article, !allowAnyDialog)
      ?? (allowAnyDialog ? findReplyBox() : null)
    if (box) return box
    await sleep(250)
  }
  return null
}

// 自动执行专用：只接受目标推文附近或回复弹窗里的输入框，避免误填首页发帖框
function findReplyBoxForArticle(article: HTMLElement | null, verifyDialog = true): HTMLElement | null {
  const local = queryReplyBox(article)
  if (local) return local
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  const dialogBox = queryReplyBox(dialog)
  if (dialogBox && dialog) {
    if (!article || !verifyDialog) return dialogBox
    // 已存在其他推文的回复弹窗时，必须确认弹窗内包含目标推文，避免填错帖子
    const targetId = getTweetIdFromArticle(article)
    if (!targetId || dialog.querySelector(`a[href*="/status/${targetId}"]`)) return dialogBox
    return null
  }
  return null
}

async function openReplyBox(article: HTMLElement | null, onTargetPost = false): Promise<HTMLElement | null> {
  // 先按目标推文严格作用域打开回复框，避免误用首页发帖框
  const scoped = await openReplyComposerForArticle(article)
  if (scoped) return scoped
  // 已在目标推文详情页：页面内联回复框是唯一且明确的，直接使用，无需点击回复按钮
  if (onTargetPost) {
    const inline = findReplyBox()
    if (inline) return inline
    const waited = await waitForReplyBoxBySelector(8000)
    if (waited) return waited
  }
  const existing = findReplyBoxForArticle(article)
  if (existing) return existing
  if (article) {
    // 点击两次兜底：首次点击可能早于页面完成水合
    for (let attempt = 0; attempt < 2; attempt++) {
      const replyBtn = getTweetReplyButton(article)
      if (replyBtn) {
        // 同时触发指针与点击事件，兼容把按钮包裹在 role=button 里的结构
        replyBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
        replyBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
        replyBtn.click()
      }
      const box = await waitForReplyBox(article, onTargetPost, attempt === 0 ? 7000 : 8000)
      if (box) return box
      await sleep(500)
    }
  }
  return onTargetPost ? waitForReplyBoxBySelector(4000) : null
}

async function waitForReplyBoxBySelector(timeout = 8000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const box = findReplyBox()
    if (box) return box
    await sleep(300)
  }
  return null
}

function usableSendButton(btn: HTMLElement): boolean {
  return btn.getAttribute('aria-disabled') !== 'true' && !(btn as HTMLButtonElement).disabled
}

async function waitForSendButton(box: HTMLElement, timeout = 15000): Promise<HTMLElement | null> {
  const start = Date.now()
  const textButton = (scope: Element) => Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]'))
    .filter(usableSendButton)
    .filter((el) => {
      const t = (el.textContent || '').trim()
      const a = (el.getAttribute('aria-label') || '').trim()
      return /^(post|reply|回复|发布|发帖|回覆|貼文|發佈|评论|comment|send|发送|發送|答复|答覆)$/i.test(t)
        || /^(post|reply|回覆|回复|发布|發佈|貼文|comment|send|发送|發送)/i.test(a)
    })
  while (Date.now() - start < timeout) {
    const scopes = [
      box.closest('[role="dialog"]'),
      box.closest('form'),
      box.closest('article'),
    ].filter(Boolean) as HTMLElement[]
    for (const scope of scopes) {
      const inline = Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="tweetButtonInline"]')).filter(usableSendButton)
      if (inline.length) return inline[inline.length - 1]
      const btn = Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="tweetButton"]')).filter(usableSendButton)
      if (btn.length) return btn[btn.length - 1]
      const byText = textButton(scope)
      if (byText.length) return byText[byText.length - 1]
    }
    // 兜底：只在输入框附近 8 层容器内找发送按钮，避免误点首页发帖按钮
    let el: HTMLElement | null = box.parentElement
    for (let i = 0; el && i < 8; i++, el = el.parentElement) {
      const found = Array.from(el.querySelectorAll<HTMLElement>('[data-testid="tweetButtonInline"], [data-testid="tweetButton"]'))
        .filter(usableSendButton)
      if (found.length) return found[found.length - 1]
      const byText = textButton(el)
      if (byText.length) return byText[byText.length - 1]
    }
    // 详情页兜底：页面上唯一可用的回复按钮（新版无 data-testid 的构建）
    const global = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="tweetButtonInline"], [data-testid="tweetButton"]'))
      .filter(usableSendButton)
    if (global.length) return global[global.length - 1]
    const globalText = textButton(document.body || document.documentElement)
    if (globalText.length) return globalText[globalText.length - 1]
    await sleep(300)
  }
  return null
}

async function waitForSent(box: HTMLElement, timeout = 12000): Promise<boolean> {
  const start = Date.now()
  // textarea 的正文在 value 属性里，textContent 恒为空；必须按 textarea 读取，否则会立刻误判“已发送”
  const valueOf = (el: HTMLElement) => {
    if (isTextarea(el)) return el.value
    const ta = el.querySelector?.('textarea')
    return ta ? ta.value : (el.textContent || '')
  }
  while (Date.now() - start < timeout) {
    await sleep(400)
    if (!document.contains(box)) return true
    if (!valueOf(box).trim()) return true
  }
  return false
}

interface ReplyActionMessage {
  type: 'XENV_FILL_REPLY' | 'XENV_SEND_REPLY'
  postId?: string
  postUrl?: string
  postAuthor?: string
  text?: string
  auto?: boolean            // 由后台自动引擎发起；恢复时需再次校验暂停/静默
  kind?: 'comment'          // 自动回复（评论回复智能体）；否则主动评论（评论智能体）
  returnTo?: string         // 自动模式跳转详情页前所在的列表地址，回复完成后自动返回
}

const PENDING_REPLY_KEY = 'pendingReplyAction'

async function waitForArticle(postId: string, timeout = 10000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const a = findArticleByPostId(postId)
    if (a) return a
    await sleep(350)
  }
  return null
}

// 详情页评论区是懒加载：等目标推文下方的回复渲染出来再抓上下文，避免拿到空评论区
async function waitForReplies(target: HTMLElement, timeout = 5000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const list = getTweetArticles()
    const idx = list.indexOf(target)
    if (idx >= 0 && list.length > idx + 1) return
    await sleep(400)
  }
}
function detectSpamAccountBanner(): string {
  const text = String(document.body?.innerText || '').slice(0, 3000)
  const pats: [RegExp, string][] = [
    [/账号已被限制|帳號已被限制|temporarily restricted/i, '账号已被平台限制'],
    [/账号已被暂停|帳號已被暫停|account suspended|account withheld/i, '账号已被平台暂停'],
    [/垃圾账号|垃圾帳號|垃圾訊息|spam account/i, '平台标记垃圾账号'],
    [/可疑账号|可疑帳號|suspicious account/i, '平台标记可疑账号'],
  ]
  for (const [re, label] of pats) if (re.test(text)) return label
  return ''
}

// 作者把我拉黑了：页面会出现「这个作者屏蔽了你，因此你无法执行此操作」等提示，回复框不可用
function detectBlockedBanner(): string {
  const text = String(document.body?.innerText || '').slice(0, 3000)
  const pats: [RegExp, string][] = [
    [/这个作者屏蔽了你|此作者屏蔽了你|作者屏蔽了你|已屏蔽你|封鎖了你|封锁了你|你已被屏蔽/i, '作者已屏蔽你'],
    [/has blocked you|blocked you from|you are blocked|you're blocked/i, 'author blocked you'],
  ]
  for (const [re, label] of pats) if (re.test(text)) return label
  return ''
}

// 向 background 汇报自动运行阶段，供侧边栏「当前状态」实时显示
function reportAutoPhase(phase: 'liking' | 'sending', reason: string, author?: string): void {
  try {
    chrome.runtime.sendMessage(
      { type: 'XENV_SET_AUTO_STATUS', status: { phase, reason, ...(author ? { postAuthor: author } : {}) } },
      () => { void chrome.runtime.lastError },
    )
  } catch { /* 扩展上下文失效时忽略 */ }
}

// 读取当前登录账号 handle（小写，不含 @），用于识别「我的回复」/「自己的帖子」
async function readSelfHandle(): Promise<string> {
  try {
    const r = await chrome.storage.local.get(['accountData', 'accountPing'])
    const h = (r as any)?.accountData?.handle || (r as any)?.accountPing?.handle || ''
    return String(h).replace(/^@/, '').toLowerCase()
  } catch { return '' }
}

// 详情页中「目标推文下方」是否已有我的回复。
// 用 DOM 顺序判断：只算排在目标推文之后的条目，避免把上方的原帖/父级回复误判成"已回复"。
function findMyReplyBelow(target: HTMLElement, self: string): HTMLElement | null {
  if (!self) return null
  for (const a of getTweetArticles()) {
    if (a === target || target.contains(a)) continue
    if (!(target.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    const author = getTweetAuthorHandle(a)
    if (author && author.toLowerCase() === self) return a
  }
  return null
}

// 元素是否真实可见：排除 display:none / 尺寸为 0 的隐藏副本（X 详情页常有隐藏的点赞按钮副本）
function isVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  const rc = el.getBoundingClientRect()
  return rc.width > 0 && rc.height > 0
}

// 顺手点赞：自动评论时给目标推文点个赞（已赞则跳过；失败返回 false 让上层决定是否继续）
// 策略：定位按钮 → 滚到可视区 → 算屏幕绝对坐标 → 发消息让 background 用 CDP 派发原生鼠标点击。
// CDP 的 Input.dispatchMouseEvent 走 Chrome 原生输入管线，派发的事件 isTrusted=true，
// 完全绕过 X 的 React 合成事件过滤层——风控层面等同于用户自己点。
// 成功判定：轮询 DOM 3s，看 data-testid 变成 unlike / aria-pressed=true / 图标换 filled。
async function likeTargetTweet(article: HTMLElement | null): Promise<boolean> {
  try {
    if (!article) return false
    const onDetail = !!article.querySelector('[data-testid="tweetText"]')
      && location.pathname.includes('/status/')
    const scope: ParentNode = onDetail ? document.body || document : article
    const matchSelf = (el: Element) => !onDetail ? el.closest('article') === article : true

    // 0) X 最新版：data-engagement-action 稳定信号
    const pick = (list: HTMLElement[]): HTMLElement | null => {
      const matched = list.filter(matchSelf)
      // 优先选「真实可见」的按钮：详情页/弹层里存在隐藏副本，尺寸为 0，绝不能点它
      return matched.find(isVisible) ?? null
    }
    let target: HTMLElement | null = pick(Array.from(
      (scope as ParentNode).querySelectorAll<HTMLElement>(
        '[data-engagement-action="like"] button, [data-engagement-action="unlike"] button',
      ),
    ))
    // 1) 标准 data-testid
    if (!target) {
      target = pick(Array.from((scope as ParentNode).querySelectorAll<HTMLElement>('[data-testid="like"], [data-testid="unlike"]')))
    }
    // 2) .x-engagement-pill + 图标关键词
    if (!target) {
      const pills = Array.from((scope as ParentNode).querySelectorAll<HTMLElement>('.x-engagement-pill')).filter((el) => matchSelf(el)
        && (el.querySelector('svg[aria-hidden="true"] use[href*="icon-heart"]')
          || /heart|喜歡|点赞|讚|like|いいね|좋아요/i.test(el.getAttribute('aria-label') || '')))
      target = pills.map((p) => (p.closest('button, [role="button"]') as HTMLElement) ?? p).find(isVisible) ?? null
    }
    // 3) 兜底：按 aria-label 关键词
    if (!target) {
      target = pick(Array.from((scope as ParentNode).querySelectorAll<HTMLElement>('button, [role="button"]'))
        .filter((el) => matchActionLabel(el.getAttribute('aria-label') || '') === 'like'))
    }

    if (!target) {
      console.warn('[FlowLens][点赞] 未找到可见的点赞按钮（可能被弹层遮挡或尚未渲染）')
      return false
    }
    console.log('[FlowLens][点赞] 命中按钮：', {
      testid: target.getAttribute('data-testid'),
      aria: target.getAttribute('aria-label'),
      pressed: target.getAttribute('aria-pressed'),
      selector: (target as any).tagName + (target.className ? '.' + String(target.className).split(/\s+/).slice(0, 3).join('.') : ''),
    })

    const isPressed = () => target!.getAttribute('data-testid') === 'unlike'
      || target!.getAttribute('aria-pressed') === 'true'
      || /icon-heart-filled|icon-liked|liked/i.test(target!.innerHTML)
    if (isPressed()) { console.log('[FlowLens][点赞] 已是点赞状态，跳过'); return true }

    // 滚动到屏幕中间 + 轻微停一下，确保不在视口外 / 懒加载里
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch { /* noop */ }
    await sleep(450)

    // CDP Input.dispatchMouseEvent 的 x/y 是「相对于可视区域左上角」的视口坐标（等同 clientX/clientY），
    // 不是页面坐标，所以这里不能加 window.scrollX/Y。
    const rect = target.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      console.warn('[FlowLens][点赞] 按钮尺寸为 0，判定为隐藏副本，放弃点击')
      return false
    }
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height / 2)
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
      console.warn('[FlowLens][点赞] 按钮不在可视区域内，放弃点击', { x, y, w: window.innerWidth, h: window.innerHeight })
      return false
    }

    console.info('[FlowLens][点赞] 发起 CDP 点击：', { x, y, rect: { left: rect.left, top: rect.top, w: rect.width, h: rect.height } })

    // 发给 background worker，让它用 chrome.debugger 跑原生鼠标点击序列
    // （CDP 只能在 extension 上下文里用，content script 没有权限直接调）
    let r: { ok: boolean; error?: string } = { ok: false }
    try {
      r = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        chrome.runtime.sendMessage({ type: 'XENV_CDP_CLICK', x, y }, (res) => {
          const err = chrome.runtime.lastError
          if (err) resolve({ ok: false, error: err.message || 'background 未响应' })
          else resolve(res ?? { ok: false, error: '无响应' })
        })
      })
    } catch (e: any) {
      r = { ok: false, error: e?.message || 'sendMessage 异常' }
    }

    if (!r.ok) {
      console.warn('[FlowLens][点赞] CDP 点击失败：', r.error)
      return false
    }
    console.info('[FlowLens][点赞] CDP 点击成功派发，等待 3s 看 DOM 变化…')

    // 轮询 3s 等 GraphQL 回包 → DOM 状态变化
    for (let i = 0; i < 30; i++) {
      await sleep(100)
      if (isPressed()) return true
    }
    console.warn('[FlowLens][点赞] 点击后 3s 内状态未变化（可能网络慢/按钮不在可视区/页面刷新）')
    return false
  } catch (e) {
    console.warn('[FlowLens][点赞] 异常：', e)
    return false
  }
}

async function performReplyAction(msg: ReplyActionMessage, article: HTMLElement | null): Promise<{ ok: boolean; code?: string; error?: string }> {
  let text = String(msg.text || '').trim()
  if (!text) return { ok: false, error: '回复内容为空' }
  // 复读/退化文本（模型跑飞）绝不填入
  if (looksDegenerate(text)) {
    return { ok: false, code: 'DEGENERATE', error: '生成内容为重复乱码，已拦截' }
  }
  // X 按权重计算（中日韩字符算 2）：一律按 280 权重截断，避免超长文本灌进回复框
  text = truncateXText(text)
  const onTarget = isOnPostPage(msg.postId)
  const targetId = numericStatusId(msg.postId)
  // 严格校验目标推文：详情页上方可能有原贴/父级回复，绝不能把回复填到别的推文下
  let targetArticle: HTMLElement | null = article
  if (onTarget && targetId) {
    let aid = targetArticle ? getTweetIdFromArticle(targetArticle) : null
    if (!targetArticle || (aid && aid !== targetId)) targetArticle = findArticleByPostId(msg.postId)
    aid = targetArticle ? getTweetIdFromArticle(targetArticle) : null
    if (!targetArticle || (aid && aid !== targetId)) {
      return { ok: false, code: 'WRONG_TARGET', error: '当前页面不是目标推文，已取消填入，避免回复错位置' }
    }
  }
  // 对方已拉黑我：回复框不可用，直接返回专用错误码，后台会拉黑并跳过
  const blockedBanner = onTarget ? detectBlockedBanner() : ''
  if (blockedBanner) {
    return { ok: false, code: 'ACCOUNT_BLOCKED', error: `${blockedBanner}，已拉黑并跳过` }
  }
  // 自动评论：进入帖子页后先“阅读”再评论（短内容 5-8 秒，长内容约 20 秒）
  if (msg.auto) {
    const platformFlag = onTarget ? detectSpamAccountBanner() : ''
    if (platformFlag) {
      return { ok: false, code: 'ACCOUNT_SKIP', error: `平台已标记该账号（${platformFlag}），已跳过评论` }
    }
    // 已回复过就跳过：详情页目标推文下方已存在我的回复时不再重复评论。
    // 自动回复（回复别人对我帖子的评论）不做此判断：其下方常出现我自己的推文，会被误判，只靠后台 repliedIds 去重。
    const self = await readSelfHandle()
    if (msg.kind !== 'comment' && self && targetArticle && findMyReplyBelow(targetArticle, self)) {
      console.info('[FlowLens][自动回复] 检测到该推文下已有我的回复，跳过')
      return { ok: false, code: 'ALREADY_REPLIED', error: '该推文已回复过（页面检测）' }
    }
    let postText = ''
    try { postText = targetArticle ? getTweetText(targetArticle) : '' } catch { /* noop */ }
    const hasMedia = !!targetArticle?.querySelector('img, video')
    const long = postText.length > 180 || hasMedia
    const ms = long ? 20000 : 5000 + Math.floor(Math.random() * 3000)
    const startedAt = Date.now()
    await chrome.storage.local.set({
      [COMMENT_PACE_KEY]: {
        postId: msg.postId,
        author: msg.postAuthor,
        kind: long ? 'long' : 'short',
        ms,
        startedAt,
        endsAt: startedAt + ms,
      },
    }).catch(() => {})
    try {
      while (Date.now() < startedAt + ms) {
        const gate = await autoActionAllowed()
        if (!gate.ok) return { ok: false, code: 'PAUSED', error: gate.reason || '自动评论已暂停' }
        await sleep(Math.min(600, startedAt + ms - Date.now()))
      }
    } finally {
      await chrome.storage.local.remove(COMMENT_PACE_KEY).catch(() => {})
    }
    // 顺序固定：阅读停留 → 自动点赞 → 点赞成功后再等 3s（settle + 风控窗口）→ 评论
    // autoLike 开关关掉时跳过点赞，直接进评论。点赞失败也不中断评论流程。
    const author = targetArticle ? getTweetAuthorHandle(targetArticle) : ''
    try {
      const { autoLike } = await getAutoRunSettings()
      if (autoLike) {
        reportAutoPhase('liking', '正在点赞，成功后 3 秒开始评论', author)
        const liked = await likeTargetTweet(targetArticle)
        if (liked) {
          console.info('[FlowLens][点赞] 成功，等待 3s 后开始评论…')
          await sleep(3_000)
        } else {
          console.warn('[FlowLens][点赞] 未成功，不阻塞评论继续进行')
        }
      }
    } catch (e) {
      console.warn('[FlowLens][点赞] 配置读取/执行异常，继续评论：', e)
    } finally {
      // 点赞阶段结束（成功/失败）后，状态切回「发送评论」
      reportAutoPhase('sending', '正在填写并发送评论', author)
    }
  }
  const box = await openReplyBox(targetArticle, onTarget)
  if (!box) {
    // 打不了字：再确认一次是不是被作者拉黑，返回专用错误码让后台拉黑跳过
    const blocked = detectBlockedBanner()
    if (blocked) return { ok: false, code: 'ACCOUNT_BLOCKED', error: `${blocked}，已拉黑并跳过` }
    return { ok: false, code: 'REPLY_NOT_READY', error: onTarget ? '未找到回复框，请确认该推文可回复' : '未找到回复框' }
  }
  await sleep(400 + Math.random() * 600)
  // 拟人打字效果逐字写入
  await fillReply(text, true, { box, silent: true })
  const editor = editableOf(box)
  if (!editorHasContent(editor)) {
    return { ok: false, code: 'REPLY_NOT_READY', error: '回复框未写入内容，请手动点击回复框后重试' }
  }
  if (msg.type === 'XENV_FILL_REPLY') return { ok: true }

  let sendBtn = await waitForSendButton(box)
  if (!sendBtn) {
    // 首次写入可能未被 React 接收（按钮保持禁用）：重新聚焦并补写一次
    const ed = editableOf(box)
    if (ed) {
      try {
        focusEditor(ed)
        await sleep(300)
        if (isTextarea(ed)) {
          setTextareaValue(ed as HTMLTextAreaElement, text)
        } else {
          selectEditorAll(ed)
          document.execCommand('insertText', false, text)
          ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
        }
        await sleep(300)
      } catch { /* noop */ }
    }
    sendBtn = await waitForSendButton(box, 10000)
  }
  if (!sendBtn) return { ok: false, code: 'REPLY_NOT_READY', error: `发送按钮不可用（内容权重 ${xTextWeight(text)}/280 或页面未就绪）` }
  // 用户要求：打完字后默认停顿 5 秒再点击发布
  await sleep(5000)
  // 自动发送在真正点击前再校验一次，确保暂停 / 关闭 / 静默后不再发出（kill switch 立即生效）
  if (msg.auto) {
    const gate = await autoActionAllowed()
    if (!gate.ok) return { ok: false, code: 'PAUSED', error: gate.reason || '自动发送已被取消' }
  }
  sendBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
  sendBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
  sendBtn.click()
  const sent = await waitForSent(box)
  return sent ? { ok: true } : { ok: false, error: '发送后未检测到完成状态，请手动确认' }
}

function postPermalink(postId?: string): string | null {
  if (!postId) return null
  const path = String(postId).match(/^\/[^/]+\/status\/\d+/)?.[0]
  if (path) return `https://x.com${path}`
  const numeric = String(postId).match(/\/status\/(\d+)/)?.[1] ?? (/^\d+$/.test(String(postId)) ? String(postId) : '')
  if (numeric && /\/status\/\d+/.test(location.pathname)) return `https://x.com${location.pathname.match(/^\/[^/]+\/status\/\d+/)?.[0] ?? ''}`
  return null
}

function numericStatusId(postId?: string): string {
  return String(postId || '').match(/\/status\/(\d+)/)?.[1] ?? (/^\d+$/.test(String(postId)) ? String(postId) : '')
}

function isOnPostPage(postId?: string): boolean {
  const id = numericStatusId(postId)
  if (!id) return false
  // 用路径段精确匹配，避免 /status/123 误命中 /status/123456
  return new RegExp(`/status/${id}(?:$|[/?#])`).test(location.pathname)
}

// 记住动作并返回要跳转的详情页 URL；实际跳转由调用方在回完消息后再执行（避免响应丢失）
async function rememberPendingNavigate(msg: ReplyActionMessage): Promise<string | null> {
  const rawUrl = String(msg.postUrl || '')
  let permalink = /\/status\/\d+/.test(rawUrl) ? rawUrl : postPermalink(msg.postId)
  if (!permalink) {
    const id = numericStatusId(msg.postId)
    const author = String(msg.postAuthor || '').replace(/^@/, '')
    if (id && author) permalink = `https://x.com/${author}/status/${id}`
  }
  if (!permalink) return null
  permalink = permalink.replace(/^https?:\/\/(?:www\.)?(?:twitter|x)\.com/i, 'https://x.com')
  // 记录进入详情页前的列表地址，自动模式回复完成后回到这里，避免卡在详情页
  const returnTo = /^https:\/\/(?:www\.)?(?:twitter|x)\.com\//i.test(location.href) ? location.href.split('#')[0] : ''
  await chrome.storage.local.set({ [PENDING_REPLY_KEY]: { ...msg, returnTo, at: Date.now() } }).catch(() => {})
  return permalink
}

// 页面跳转到推文详情后，继续执行未完成的填入/发送
let resumingPending = false

// 自动引擎发起的待执行动作，恢复前再次确认仍然允许执行（防止暂停/关闭后残留任务继续发送）
async function autoActionAllowed(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const [run, state] = await Promise.all([getAutoRunSettings(), getAutoState()])
    if (!run.enabled) return { ok: false, reason: '自动运行已关闭，已取消待执行动作' }
    if (state.paused) return { ok: false, reason: '自动化已暂停，已取消待执行动作' }
    if (inQuietRange(new Date(), run.quietStart, run.quietEnd)) return { ok: false, reason: '处于静默时段，已取消待执行动作' }
    return { ok: true }
  } catch {
    // 读取失败时不阻断人工流程，交由后续执行结果兜底
    return { ok: true }
  }
}

async function resumePendingReply() {
  if (isContextInvalidated()) return
  if (resumingPending) return
  resumingPending = true
  try {
    let pending: any
    try {
      pending = (await chrome.storage.local.get(PENDING_REPLY_KEY))[PENDING_REPLY_KEY]
    } catch { return }
    if (!pending || Date.now() - Number(pending.at) > 120_000) {
      chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
      return
    }
    // 只有当前页面确实是目标推文详情页才续跑：避免在首页/个人页把回复写到别的推文下
    if (!isOnPostPage(pending.postId)) {
      chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
      return
    }
    console.log('[FlowLens][自动回复] 详情页续跑开始', pending.postId, 'auto=', !!pending.auto)
    if (pending.auto) {
      const gate = await autoActionAllowed()
      if (!gate.ok) {
        console.warn('[FlowLens][自动回复] 已取消：', gate.reason)
        await chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
        chrome.storage.local.set({
          lastReplyResult: { ok: false, error: gate.reason, type: pending.type, postId: pending.postId, at: Date.now() },
        }).catch(() => {})
        return
      }
      // 语言占比复核：页面跳转/加载可能有延迟，真正执行前再按当前占比拦一次，
      // 防止「后台判定时还没超、执行时已超」的英文帖等继续被评论
      if (pending.kind !== 'comment') {
        const posts = await getDetected().catch(() => [])
        const target = posts.find((x) => postKey(String(x.id)) === postKey(String(pending.postId)))
        const text = String(target?.text || '')
        const lang = text.trim() ? detectLang(text) : ((target?.lang as any) || 'other')
        const quota = await canReplyToLang(lang)
        if (!quota.ok) {
          console.warn('[FlowLens][自动回复] 语言占比已超出，取消执行：', quota.reason)
          await chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
          chrome.storage.local.set({
            lastReplyResult: { ok: false, code: 'LANG_QUOTA', error: quota.reason, type: pending.type, postId: pending.postId, at: Date.now() },
          }).catch(() => {})
          return
        }
      }
    }
    const article = await waitForArticle(String(pending.postId), 20000)
    console.log('[FlowLens][自动回复] 目标推文', article ? '已找到' : '未找到')
    // 不先删 pending：等动作真正有结果再清理，避免中途异常后无法重试
    const target = article ?? findArticleByPostId(String(pending.postId)) ?? null
    if (!target) {
      await chrome.storage.local.set({
        lastReplyResult: { ok: false, error: '详情页未找到目标推文', type: pending.type, postId: pending.postId, at: Date.now() },
      }).catch(() => {})
      await chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
      return
    }
    let action = pending
    // 自动模式：若目标是对他人的回复，且详情页已能看到上文，则按真实上下文重生成后再填
    if (pending.auto) {
      const ctx = getTweetContextInfo(target)
      if (ctx.thread.length) {
        console.log('[FlowLens][自动回复] 按详情页上下文重新生成…')
        const newText = await requestRegenerate(pending, ctx)
        if (newText) action = { ...pending, text: newText }
      }
    }
    console.log('[FlowLens][自动回复] 开始填入并发送')
    let res = await performReplyAction(action, target)
    // 页面刚加载时偶尔回复框未就绪：等待后重试一次
    if (!res.ok && res.code === 'REPLY_NOT_READY') {
      console.warn('[FlowLens][自动回复] 回复框未就绪，3 秒后重试：', res.error)
      await sleep(3000)
      res = await performReplyAction(action, target)
    }
    console.log('[FlowLens][自动回复] 执行结果', res)
    await chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
    await chrome.storage.local.set({ lastReplyResult: { ...res, type: pending.type, postId: pending.postId, text: action.text, at: Date.now() } }).catch(() => {})
    // 全自动模式：回复完成后停留 3 秒再返回列表，避免刚发完就跳走
    if (action.auto) {
      const backTo = String(action.returnTo || 'https://x.com/home')
      window.setTimeout(() => {
        suppressPageUnloadGuard()
        markSelfNavigation()
        try { location.assign(backTo) } catch { /* noop */ }
      }, 3000)
    }
  } catch (e: any) {
    if (isContextInvalidated(e)) return
    console.debug('[FlowLens][自动回复] 续跑异常：', e)
    chrome.storage.local.set({
      lastReplyResult: { ok: false, error: '详情页续跑失败：' + (e?.message || e), at: Date.now() },
    }).catch(() => {})
    chrome.storage.local.remove(PENDING_REPLY_KEY).catch(() => {})
  } finally {
    resumingPending = false
  }
}

// 在详情页拿到上下文后，请后台按上下文重新生成一条更贴合的原贴回复
function requestRegenerate(pending: ReplyActionMessage & { postAuthor?: string }, ctx: ReturnType<typeof getTweetContextInfo>): Promise<string> {
  return new Promise((resolve) => {
    let settled = false
    const done = (v: string) => { if (!settled) { settled = true; resolve(v) } }
    // 兜底超时：后台未响应（服务重启/网络卡住）时不能死等，直接用原文继续
    window.setTimeout(() => done(''), 30_000)
    try {
      chrome.runtime.sendMessage({
        type: 'XENV_REGENERATE',
        postId: pending.postId,
        kind: pending.kind,
        context: {
          authorHandle: '@' + String(pending.postAuthor || '').replace(/^@/, ''),
          text: ctx.text || pending.text,
          thread: ctx.thread,
          comments: ctx.comments,
          isReply: ctx.isReply,
          inReplyTo: ctx.inReplyTo,
          quoted: ctx.quoted,
        },
      }, (r: { text?: string } | undefined) => {
        if (chrome.runtime.lastError) { done(''); return }
        done(String(r?.text || ''))
      })
    } catch { done('') }
  })
}

// ---------- 原创帖发布（模拟人工输入 + 点击） ----------
const PENDING_PUBLISH_KEY = 'pendingPublish'
const PENDING_ARTICLE_KEY = 'pendingArticle'

interface PublishResult { ok: boolean; code?: string; error?: string; postId?: string; url?: string; warning?: string; clickedAt?: number }

// 只认「发帖弹层/发帖页」的编辑器：回复框（tweetButtonInline）与首页inline发帖不算
function findPostComposeBox(): HTMLElement | null {
  // 1) 旧版构建：data-testid 编辑器，且同容器内有 tweetButton
  const boxes = Array.from(document.querySelectorAll<HTMLElement>(
    '[data-testid="tweetTextarea_0"], [data-testid^="tweetTextarea_"]',
  ))
  for (const box of boxes) {
    if (box.closest('article')) continue
    // 排除「回复弹窗」：回复弹窗里通常带被回复的推文或「回覆給/Replying to」提示
    const dialog = box.closest<HTMLElement>('[role="dialog"]')
    if (dialog && (dialog.querySelector('article') || /(回覆給|回复给|Replying to)/.test(dialog.textContent || ''))) continue
    // 向上找最近的、同时包含「发布」按钮（tweetButton，非 Inline）的容器
    let el: HTMLElement | null = box
    for (let i = 0; el && i < 15; i++, el = el.parentElement) {
      if (el.querySelector('[data-testid="tweetButton"]')) return box
    }
  }

  // 2) 新版构建：编辑器是无 data-testid 的 textarea / contenteditable，
  //    只有「有什麼新鮮事？/ 有什么新鲜事？」这类 aria-label，优先发帖弹层里的
  const isComposeEditor = (el: Element): boolean => {
    if (el.closest('article')) return false
    if (el.tagName === 'TEXTAREA') return isComposeBox(el)
    if ((el as HTMLElement).isContentEditable) {
      const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`
      return COMPOSE_LABEL_RE.test(label)
    }
    return false
  }
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).reverse()
  for (const d of dialogs) {
    if (d.querySelector('article') || /(回覆給|回复给|Replying to)/.test(d.textContent || '')) continue
    const ed = Array.from(d.querySelectorAll<HTMLElement>('textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]'))
      .find(isComposeEditor)
    if (ed) return ed
  }
  // 3) 兜底：页面上任何「新鲜事」编辑器（如首页内联发帖框）
  return Array.from(document.querySelectorAll<HTMLElement>('textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]'))
    .find(isComposeEditor) ?? null
}

// 首页/任意页左侧导航的发帖入口（点击后原地弹出发帖弹层，不跳页）
function findComposeEntry(): HTMLElement | null {
  const direct = document.querySelector<HTMLElement>(
    '[data-testid="SideNav_NewTweet_Button"], [data-testid="FloatingActionButtons_Tweet_Button"]',
  )
  if (direct) return direct
  const links = Array.from(document.querySelectorAll<HTMLElement>('a[href="/compose/post"], a[href="/compose/post/"]'))
  return links.find((a) => !a.closest('article')) ?? null
}

async function clickHuman(el: HTMLElement) {
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
  el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
  el.click()
}

// 确保发帖弹层就绪：已有则直接用，否则点左侧「发帖」入口原地打开
async function ensurePostComposeBox(timeout = 15000): Promise<HTMLElement | null> {
  const existing = findPostComposeBox()
  if (existing) return existing
  const entry = findComposeEntry()
  if (entry) { try { await clickHuman(entry) } catch { /* noop */ } }
  return waitForPostComposeBox(timeout)
}

async function waitForPostComposeBox(timeout = 20000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const box = findPostComposeBox()
    if (box) return box
    await sleep(300)
  }
  return null
}

// 新版 X 的发布按钮没有 data-testid，只有「貼文/发布/Post」等文字
const POST_BTN_LABEL_RE = /^(貼文|发布|發佈|发帖|發文|post|tweet|ポスト|게시|게시하기|投稿)$/i

function isPostButtonLabel(el: HTMLElement): boolean {
  if (el.closest('article')) return false
  if (!usableSendButton(el)) return false
  const text = (el.textContent || '').trim()
  const aria = (el.getAttribute('aria-label') || '').trim()
  if (/草稿|draft/i.test(`${text} ${aria}`)) return false
  if (POST_BTN_LABEL_RE.test(text)) return true
  return /^(post|tweet|发布|發佈|貼文|发帖)/i.test(aria)
}

function findPostButton(box: HTMLElement): HTMLElement | null {
  const scopes = [box.closest<HTMLElement>('[role="dialog"]'), box.closest<HTMLElement>('form')]
    .filter(Boolean) as HTMLElement[]
  for (const scope of scopes) {
    const legacy = Array.from(scope.querySelectorAll<HTMLElement>('[data-testid="tweetButton"]'))
      .filter(usableSendButton)
      .pop()
    if (legacy) return legacy
    const byText = Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]'))
      .filter(isPostButtonLabel)
      .pop()
    if (byText) return byText
  }
  const legacy = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="tweetButton"]'))
    .filter(usableSendButton)
    .pop()
  if (legacy) return legacy
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))
    .filter(isPostButtonLabel)
    .pop() ?? null
}

// 发帖弹层打开动画期间 React 会重建节点：每次都以最新、仍在文档中的编辑器为准
async function waitForPostEditor(box: HTMLElement, timeout = 8000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const host = box.isConnected ? box : findPostComposeBox()
    if (host) {
      const ed = editableOf(host)
      if (ed?.isConnected) {
        await sleep(150)
        if (ed.isConnected) return ed
      }
    }
    await sleep(200)
  }
  return null
}

// 以最新弹层检查内容是否真的写进去了（旧节点可能已被替换）
async function postEditorHasContent(fallback: HTMLElement): Promise<boolean> {
  await sleep(150)
  const host = findPostComposeBox()
  const ed = host ? editableOf(host) : fallback
  return !!(ed && ed.isConnected && editorHasContent(ed))
}

async function fillPostCompose(box: HTMLElement, text: string, typing: boolean) {
  const editor = await waitForPostEditor(box)
  if (!editor) throw new Error('未找到发帖编辑器，请确认发帖弹层已完全打开')
  focusEditor(editor)
  await sleep(180 + Math.random() * 220)

  // 拟人逐字输入（textarea 与 contenteditable 都走 execCommand，产生真实 input 事件）
  if (typing) {
    await typeIn(editor, text)
    if (await postEditorHasContent(editor)) return
    // 个别构建会吞掉逐字输入：补一次聚焦后重试
    const again = await waitForPostEditor(box, 3000)
    if (again) {
      focusEditor(again)
      await sleep(120)
      await typeIn(again, text)
      if (await postEditorHasContent(again)) return
    }
  }

  if (isTextarea(editor)) {
    setTextareaValue(editor, text)
    return
  }
  // 兜底：粘贴事件（X 自己的粘贴处理器写入）
  const fresh = (() => {
    const host = findPostComposeBox()
    return host ? editableOf(host) : editor
  })()
  if (insertViaPaste(fresh, text) && editorHasContent(fresh)) return
  await sleep(150)
  if (!editorHasContent(fresh)) {
    focusEditor(fresh)
    try { document.execCommand('insertText', false, text) } catch { /* noop */ }
  }
}

// 通过页面网络钩子拿 CreateTweet 返回的新推文 id（最可靠）
function waitForCreatedId(timeout = 15000): Promise<string> {
  return new Promise((resolve) => {
    let done = false
    const onMsg = (e: MessageEvent) => {
      const d: any = e.data
      if (e.source !== window || !d?.__xenv || d.type !== 'XENV_CREATED' || done) return
      done = true
      window.removeEventListener('message', onMsg)
      resolve(String(d.id || ''))
    }
    window.addEventListener('message', onMsg)
    window.setTimeout(() => {
      if (done) return
      done = true
      window.removeEventListener('message', onMsg)
      resolve('')
    }, timeout)
  })
}

// DOM 兜底：发布后在新渲染的时间线里按正文前 24 字找自己的新帖
async function resolvePostByText(text: string, timeout = 10000): Promise<string> {
  const head = text.replace(/\s+/g, '').slice(0, 24)
  if (!head) return ''
  const start = Date.now()
  while (Date.now() - start < timeout) {
    for (const article of getTweetArticles()) {
      const t = getTweetText(article).replace(/\s+/g, '')
      if (t.includes(head)) {
        const id = getTweetIdFromArticle(article)
        if (id) return id
      }
    }
    await sleep(600)
  }
  return ''
}

async function publishOriginalPost(text: string, opts: { typing?: boolean } = {}): Promise<PublishResult> {
  const content = String(text || '').trim()
  if (!content) return { ok: false, error: '内容为空' }
  if (content.length > 280) return { ok: false, error: '内容超过 280 字，免费账号无法发布，请改用短/中稿' }
  const box = await ensurePostComposeBox(15000)
  if (!box) return { ok: false, code: 'NO_COMPOSE', error: '未能打开发帖框，请确认 x.com 页面已完全加载后重试' }

  // 拟人节奏：填写前停顿 → 逐字输入 → 填完停顿 3 秒 → 自动点击发布
  await sleep(500 + Math.random() * 700)
  await fillPostCompose(box, content, opts.typing !== false)
  if (!await postEditorHasContent(editableOf(box))) {
    return { ok: false, error: '发帖框未写入内容（页面可能刷新了发帖层），请重试' }
  }
  await sleep(3000)

  const target = findPostComposeBox() ?? box
  const btn = findPostButton(target)
  if (!btn) return { ok: false, error: '发布按钮不可用（内容可能超长）' }
  const createdPromise = waitForCreatedId(15000)
  btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
  btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
  btn.click()

  const created = await createdPromise
  // 等待弹层关闭 / 编辑器清空
  let sent = false
  const start = Date.now()
  while (Date.now() - start < 15000) {
    await sleep(400)
    const nowBox = findPostComposeBox()
    if (!nowBox || !editorHasContent(editableOf(nowBox))) { sent = true; break }
  }
  if (!sent && !created) return { ok: false, error: '发布后未检测到完成状态，请手动确认' }

  const postId = created || await resolvePostByText(content, 8000)
  let url = ''
  if (postId) {
    const r = await chrome.storage.local.get('accountData').catch(() => null)
    const self = String((r as any)?.accountData?.handle || '').replace(/^@/, '')
    if (self) url = `https://x.com/${self}/status/${postId}`
  }
  return { ok: true, postId, url }
}

// ---------- X 原生预排期帖子 ----------
const SCHEDULE_TRIGGER_RE = /(预排期|排程|定时发帖|schedule)/i

function findScheduleTrigger(box: HTMLElement): HTMLElement | null {
  const scope = box.closest<HTMLElement>('[role="dialog"]') ?? box.closest<HTMLElement>('form') ?? document.body
  return Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) => {
    if (el.closest('article')) return false
    const s = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`
    return SCHEDULE_TRIGGER_RE.test(s) && !/查看预排期|scheduled posts/i.test(s)
  }) ?? null
}

function findSchedulePopover(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).reverse()
  return dialogs.find((d) => {
    const hasTime = !!d.querySelector('input[type="time"]')
    const hasConfirm = Array.from(d.querySelectorAll<HTMLElement>('button')).some((b) =>
      /^(安排表|排程|schedule)$/i.test((b.textContent || '').trim()))
    return hasTime && hasConfirm
  }) ?? null
}

async function waitForSchedulePopover(timeout = 8000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const pop = findSchedulePopover()
    if (pop) return pop
    await sleep(250)
  }
  return null
}

const EN_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

function findScheduleDateButton(pop: HTMLElement, date: Date): HTMLElement | null {
  const y = date.getFullYear()
  const m = date.getMonth() + 1
  const d = date.getDate()
  return Array.from(pop.querySelectorAll<HTMLElement>('button')).find((b) => {
    if ((b.textContent || '').trim() !== String(d)) return false
    const label = (b.getAttribute('aria-label') || '').toLowerCase()
    const hasMonth = label.includes(`${m}月`) || label.includes(EN_MONTHS[m - 1])
    return label.includes(String(y)) && hasMonth
  }) ?? null
}

function findScheduleNextMonth(pop: HTMLElement): HTMLElement | null {
  return Array.from(pop.querySelectorAll<HTMLElement>('button')).find((b) =>
    /下个月|next month/i.test(b.getAttribute('aria-label') || '')) ?? null
}

// 预排期面板确认后，发帖框右下角的主按钮会从「发帖」变成「安排表」，必须再点它才真正保存到 X
function findScheduleSaveButton(box: HTMLElement): HTMLElement | null {
  const scope = box.closest<HTMLElement>('[role="dialog"]') ?? box.closest<HTMLElement>('form') ?? document.body
  return Array.from(scope.querySelectorAll<HTMLElement>('button, [role="button"]')).find((el) =>
    /^(安排表|排程|schedule)$/i.test((el.textContent || '').trim())) ?? null
}

async function waitUntil(fn: () => boolean, timeout = 8000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (fn()) return true
    await sleep(250)
  }
  return false
}

function setNativeInputValue(el: HTMLInputElement, value: string) {
  try {
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
    if (desc?.set) desc.set.call(el, value)
    else el.value = value
  } catch {
    el.value = value
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

// 排期失败后清掉本次写入的内容，避免下一条又被「发帖框已有内容」卡住
function resetScheduleCompose(box: HTMLElement) {
  try {
    if (findSchedulePopover()) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    }
  } catch { /* noop */ }
  const host = findPostComposeBox() ?? box
  const editor = editableOf(host)
  if (!editor || !editorHasContent(editor)) return
  if (isTextarea(editor)) {
    setTextareaValue(editor, '')
    return
  }
  focusEditor(editor)
  selectEditorAll(editor)
  try { document.execCommand('delete') } catch { /* noop */ }
}

async function scheduleOriginalPost(text: string, scheduledAt: number, opts: { typing?: boolean } = {}): Promise<PublishResult> {
  const content = String(text || '').trim()
  const at = Number(scheduledAt) || 0
  if (!content) return { ok: false, error: '内容为空' }
  if (!at) return { ok: false, error: '排期时间为空' }
  if (content.length > 280) return { ok: false, error: '内容超过 280 字，免费账号无法排期' }
  const box = await ensurePostComposeBox(15000)
  if (!box) return { ok: false, error: '未能打开发帖框，请确认 x.com 页面已完全加载后重试' }
  if (editorHasContent(editableOf(box))) {
    return { ok: false, error: '发帖框已有内容，请先清空或保存草稿后再批量排期' }
  }

  await sleep(400 + Math.random() * 500)
  await fillPostCompose(box, content, opts.typing !== false)
  if (!await postEditorHasContent(editableOf(box))) {
    return { ok: false, error: '发帖框未写入内容，请重试' }
  }
  await sleep(600)

  let done = false
  try {
  const freshBox = findPostComposeBox() ?? box
  const trigger = findScheduleTrigger(freshBox)
  if (!trigger) return { ok: false, error: '未找到「预排期帖子」按钮' }
  await clickHuman(trigger)
  let pop = await waitForSchedulePopover(10000)
  if (!pop) return { ok: false, error: '未打开预排期时间选择面板' }

  const target = new Date(at)
  let dateBtn = findScheduleDateButton(pop, target)
  for (let i = 0; !dateBtn && i < 3; i++) {
    const next = findScheduleNextMonth(pop)
    if (!next) break
    await clickHuman(next)
    await sleep(400)
    pop = findSchedulePopover() ?? pop
    dateBtn = findScheduleDateButton(pop, target)
  }
  if (!dateBtn) return { ok: false, error: `未找到排期日期 ${target.toLocaleDateString('zh-CN')}` }
  await clickHuman(dateBtn)
  await sleep(250)

  const hh = String(target.getHours()).padStart(2, '0')
  const mm = String(target.getMinutes()).padStart(2, '0')
  const timeInput = pop.querySelector<HTMLInputElement>('input[type="time"]')
  if (!timeInput) return { ok: false, error: '未找到排期时间输入框' }
  setNativeInputValue(timeInput, `${hh}:${mm}`)
  await sleep(300)
  if (timeInput.value !== `${hh}:${mm}`) return { ok: false, error: '排期时间写入失败' }

  // 第一步：预排期面板里的「安排表」只应用日期/时间，随后面板关闭、主按钮变为「安排表」
  const confirm = Array.from(pop.querySelectorAll<HTMLElement>('button')).find((b) =>
    /^(安排表|排程|schedule)$/i.test((b.textContent || '').trim()))
  if (!confirm) return { ok: false, error: '未找到排期面板的「安排表」按钮' }
  await clickHuman(confirm)
  if (!await waitUntil(() => !findSchedulePopover(), 8000)) {
    return { ok: false, error: '排期面板未关闭，请重试' }
  }

  // 第二步：点发帖框右下角变成「安排表」的主按钮，才真正保存到 X 预排期
  const composeDialog = box.closest<HTMLElement>('[role="dialog"]')
  await sleep(300)
  let saveBtn: HTMLElement | null = null
  await waitUntil(() => {
    const host = findPostComposeBox() ?? box
    const btn = findScheduleSaveButton(host)
    const disabled = !btn || (btn as HTMLButtonElement).disabled || btn.getAttribute('aria-disabled') === 'true'
    saveBtn = disabled ? null : btn
    return !!saveBtn
  }, 6000)
  if (!saveBtn) return { ok: false, error: '发帖框的「安排表」保存按钮未就绪' }

  // 成功后 X 会关闭当前发帖弹层；不能用「页面上还有没有发帖框」判断，
  // 因为首页本身可能一直有内联发帖框，会把成功误判成失败。
  const dialogClosed = () => composeDialog ? !document.contains(composeDialog) : !box.isConnected
  let scheduledEvent = false
  const onScheduledEvent = (e: MessageEvent) => {
    const d: any = e.data
    if (e.source === window && d?.__xenv && d.type === 'XENV_SCHEDULED') scheduledEvent = true
  }
  window.addEventListener('message', onScheduledEvent)
  try {
    await clickHuman(saveBtn)
    const clickedAt = Date.now()
    const start = Date.now()
    // 正常 1-2 秒内会收到排期 mutation 或弹层关闭；最多等 8 秒，避免成功后长时间卡在“排期中”
    while (Date.now() - start < 8000) {
      await sleep(300)
      // 网络层排期 mutation 成功：先等弹层关闭，再立刻回报成功
      if (scheduledEvent) {
        await waitUntil(dialogClosed, 6000)
        done = true
        return { ok: true, clickedAt }
      }
      const toast = Array.from(document.querySelectorAll<HTMLElement>('[role="alert"], [role="status"], [data-testid="toast"]'))
        .map((el) => el.textContent || '').join(' ')
      if (/已安排|已排期|排期成功|已成功安排|scheduled/i.test(toast)) { done = true; return { ok: true, clickedAt } }
      if (dialogClosed()) { done = true; return { ok: true, clickedAt } }
      // 兜底：发帖框内容已被 X 清空，或主按钮不再是「安排表」，说明已提交
      const host = findPostComposeBox()
      const editor = host ? editableOf(host) : null
      if (!editor || !editorHasContent(editor)) {
        done = true
        return { ok: true, clickedAt }
      }
    }
    return { ok: false, error: 'X 未完成排期，可能该时间不可用，请到 X 预排期列表检查' }
  } finally {
    window.removeEventListener('message', onScheduledEvent)
  }
  } finally {
    if (!done) resetScheduleCompose(box)
  }
}

// ---------- 长文发布（X Articles） ----------
const ARTICLE_PATH_RE = /(\/compose\/articles|\/i\/articles|\/articles\/)/i

function visibleEl(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect()
  return r.width > 1 && r.height > 1
}

function findArticleTitle(): HTMLElement | null {
  const sels = [
    'input[placeholder*="标题" i]', 'input[placeholder*="標題" i]', 'input[placeholder*="title" i]',
    'textarea[placeholder*="标题" i]', 'textarea[placeholder*="標題" i]', 'textarea[placeholder*="title" i]',
    '[aria-label*="标题" i]', '[aria-label*="標題" i]', '[aria-label*="title" i]',
    '[data-testid*="title" i]', 'input[name="title"]',
  ]
  for (const sel of sels) {
    const el = Array.from(document.querySelectorAll<HTMLElement>(sel))
      .find((e) => !e.closest('article') && visibleEl(e)
        && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.isContentEditable))
    if (el) return el
  }
  // 兜底：位于 Draft.js 正文编辑器上方、且可编辑的元素视为标题
  const draft = document.querySelector<HTMLElement>('.DraftEditor-root, [class*="DraftEditor"]')
  if (draft) {
    const above = Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"], textarea, input'))
      .filter((e) => {
        if (e.closest('article') || draft.contains(e) || !visibleEl(e)) return false
        if (e.tagName === 'INPUT' && (e as HTMLInputElement).type && (e as HTMLInputElement).type !== 'text') return false
        return e.getBoundingClientRect().top < draft.getBoundingClientRect().top
      })
      .pop()
    if (above) return above
  }
  return null
}

function isArticleBodyCandidate(el: HTMLElement, title: HTMLElement | null): boolean {
  if (el === title || (title && title.contains(el))) return false
  if (el.closest('article')) return false
  if (!visibleEl(el)) return false
  const label = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`
  if (/标题|標題|title/i.test(label)) return false
  return el.isContentEditable || el.tagName === 'TEXTAREA'
}

// 长文正文编辑器：取可见面积最大的 contenteditable / textarea（Draft.js 编辑器）
function findArticleBody(title: HTMLElement | null): HTMLElement | null {
  const eds = Array.from(document.querySelectorAll<HTMLElement>('[contenteditable="true"], textarea'))
    .filter((e) => isArticleBodyCandidate(e, title))
  eds.sort((a, b) => {
    const ra = a.getBoundingClientRect()
    const rb = b.getBoundingClientRect()
    return rb.width * rb.height - ra.width * ra.height
  })
  return eds[0] ?? null
}

function findArticleCreateButton(): HTMLElement | null {
  const re = /(create|建立|創建|创建|新增|新增文章|撰写|撰寫|write|start writing|新文章|開始|开始)/i
  const bad = /(草稿|draft|删除|delete|取消|cancel|返回|back)/i
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a'))
    .find((e) => {
      if (e.closest('article') || !visibleEl(e)) return false
      const label = `${(e.textContent || '').trim()} ${e.getAttribute('aria-label') || ''}`
      if (bad.test(label)) return false
      return re.test(label)
    })
    ?? null
}

// /compose/articles 首屏是草稿列表，需要点「Create / 建立」进入编辑器
async function ensureArticleEditor(timeout = 45000): Promise<{ title: HTMLElement | null; body: HTMLElement | null }> {
  const start = Date.now()
  let lastClick = 0
  while (Date.now() - start < timeout) {
    const title = findArticleTitle()
    const body = findArticleBody(title)
    if (title && body) return { title, body }
    // 每 3 秒尝试一次「创建/开始写作」，兼容慢加载与 DOM 重建
    if (Date.now() - lastClick > 3000) {
      const create = findArticleCreateButton()
      if (create) {
        lastClick = Date.now()
        try { await clickHuman(create) } catch { /* noop */ }
      }
    }
    await sleep(400)
  }
  const title = findArticleTitle()
  return { title, body: findArticleBody(title) }
}

// 长文正文很长：分段粘贴比逐字输入稳定（Draft.js 对多行粘贴处理更可靠）
async function fillArticleBody(editor: HTMLElement, text: string): Promise<boolean> {
  focusEditor(editor)
  await sleep(200)
  if (insertViaPaste(editor, text) && editorHasContent(editor)) return true
  // 兜底：逐段 input 写入
  if (isTextarea(editor)) {
    setTextareaValue(editor, text)
    return editorHasContent(editor)
  }
  const chunks = text.split(/\n{2,}/).map((c) => c.trim()).filter(Boolean)
  for (const [i, chunk] of chunks.entries()) {
    focusEditor(editor)
    try { document.execCommand('insertText', false, chunk) } catch { /* noop */ }
    if (i < chunks.length - 1) {
      try { document.execCommand('insertParagraph', false) } catch { /* noop */ }
    }
    await sleep(120)
  }
  return editorHasContent(editor)
}

function findArticlePublishButton(): HTMLElement | null {
  const re = /^(发布|發布|發佈|publish)$/i
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], [role="menuitem"]'))
    .filter((e) => !e.closest('article') && visibleEl(e)
      && !/草稿|draft|排程|schedule|定时|preview|预览/i.test(`${e.textContent || ''} ${e.getAttribute('aria-label') || ''}`))
    .find((e) => re.test((e.textContent || '').trim()) || re.test((e.getAttribute('aria-label') || '').trim())
      || /publish/i.test(e.getAttribute('aria-label') || ''))
    ?? null
}

async function copyArticleToClipboard(title: string, body: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(`${title}\n\n${body}`)
  } catch { /* noop */ }
}

// ---------- 长文封面 ----------
function dataUrlToFile(dataUrl: string, name: string): File | null {
  try {
    const m = /^data:([^;,]+)[^,]*,(.*)$/.exec(dataUrl)
    if (!m) return null
    const mime = m[1]
    const bin = atob(m[2])
    const arr = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
    return new File([arr], name, { type: mime })
  } catch { return null }
}

function findImageFileInput(): HTMLInputElement | null {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .find((el) => !el.closest('article') && (!el.accept || /image/i.test(el.accept))) ?? null
}

function findCoverEntry(): HTMLElement | null {
  const re = /(封面|封圖|cover|header image|add a cover|添加封面|新增封面)/i
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], label, [role="menuitem"]'))
    .filter((el) => visibleEl(el) && !el.closest('article'))
    .find((el) => re.test(`${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`)
      || (el.tagName === 'LABEL' && /image/i.test(el.getAttribute('accept') || '')))
    ?? null
}

async function uploadArticleCover(dataUrl: string): Promise<boolean> {
  if (!dataUrl.startsWith('data:image/')) return false
  const ext = /^data:image\/(\w+)/.exec(dataUrl)?.[1] || 'jpg'
  const file = dataUrlToFile(dataUrl, `article-cover.${ext}`)
  if (!file) return false
  let input = findImageFileInput()
  if (!input) {
    const entry = findCoverEntry()
    if (entry) {
      try { await clickHuman(entry) } catch { /* noop */ }
      await sleep(1200)
    }
    input = findImageFileInput()
  }
  if (!input) return false
  try {
    const dt = new DataTransfer()
    dt.items.add(file)
    input.files = dt.files
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await sleep(2500)
    return true
  } catch { return false }
}

function findArticleNextButton(): HTMLElement | null {
  const re = /^(next|continue|下一步|繼續|继续|预览|預覽|preview|完成)$/i
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))
    .filter((e) => !e.closest('article') && visibleEl(e) && !e.hasAttribute('disabled'))
    .find((e) => re.test((e.textContent || '').trim()) || re.test((e.getAttribute('aria-label') || '').trim()))
    ?? null
}

async function publishArticle(title: string, body: string, opts: { typing?: boolean; coverDataUrl?: string; fromResume?: boolean } = {}): Promise<PublishResult> {
  if (!title.trim() || !body.trim()) return { ok: false, error: '标题或正文为空' }
  if (!ARTICLE_PATH_RE.test(location.pathname)) {
    return { ok: false, code: 'NAVIGATING', error: '正在打开长文编辑页' }
  }

  // 记录待发布长文：若点「创建」后页面整页刷新，新页面可继续完成
  if (!opts.fromResume) {
    await chrome.storage.local.set({
      [PENDING_ARTICLE_KEY]: {
        title,
        body,
        coverDataUrl: opts.coverDataUrl || '',
        typing: opts.typing !== false,
        at: Date.now(),
      },
    }).catch(() => {})
  }

  const { title: titleEl, body: bodyEl } = await ensureArticleEditor()
  if (!titleEl || !bodyEl) {
    await copyArticleToClipboard(title, body)
    return {
      ok: false,
      code: 'NO_EDITOR',
      error: `未找到长文编辑器（页面 ${location.pathname}；标题框 ${titleEl ? '有' : '无'}、正文框 ${bodyEl ? '有' : '无'}），标题与正文已复制到剪贴板`,
    }
  }

  // 标题
  focusEditor(titleEl)
  await sleep(200 + Math.random() * 300)
  if (titleEl.isContentEditable) {
    try {
      document.execCommand('selectAll', false)
      document.execCommand('insertText', false, title)
    } catch { /* noop */ }
  } else if (titleEl.tagName === 'TEXTAREA') {
    setTextareaValue(titleEl as HTMLTextAreaElement, title)
  } else {
    const input = titleEl as HTMLInputElement
    try {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
      if (desc?.set) desc.set.call(input, title)
      else input.value = title
    } catch { input.value = title }
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  // 正文
  await sleep(400)
  const wrote = await fillArticleBody(bodyEl, body)
  if (!wrote) {
    await copyArticleToClipboard(title, body)
    return { ok: false, code: 'MANUAL', error: '长文正文写入失败，内容已复制到剪贴板，请在页面粘贴后手动发布' }
  }
  await sleep(1500)

  // 封面图：尝试通过文件 input 上传；失败不阻断发布，返回 warning 提示手动补充
  let coverWarning = ''
  if (opts.coverDataUrl) {
    const uploaded = await uploadArticleCover(opts.coverDataUrl)
    if (!uploaded) coverWarning = '封面图未自动上传，请在编辑页手动添加'
    await sleep(1200)
  }

  // 发布：编辑页 →（预览/确认）可能需要点击两次
  let clicked = false
  for (let i = 0; i < 4; i++) {
    const btn = findArticlePublishButton() ?? findArticleNextButton()
    if (!btn) break
    clicked = true
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    btn.click()
    await sleep(2400)
    if (!ARTICLE_PATH_RE.test(location.pathname)) break
    if (!findArticleTitle()) break
  }
  if (!clicked) {
    await copyArticleToClipboard(title, body)
    await chrome.storage.local.remove(PENDING_ARTICLE_KEY).catch(() => {})
    return { ok: false, code: 'MANUAL', error: '未找到长文发布按钮，内容已复制到剪贴板，请手动发布' }
  }

  // 等待完成：URL 离开编辑页 / 编辑器消失
  const start = Date.now()
  while (Date.now() - start < 25000) {
    if (!ARTICLE_PATH_RE.test(location.pathname)) break
    if (!findArticleTitle()) break
    await sleep(800)
  }
  await chrome.storage.local.remove(PENDING_ARTICLE_KEY).catch(() => {})
  return { ok: true, url: location.href, warning: coverWarning || undefined }
}

// 若点「创建」等操作导致整页刷新，新页面继续完成长文发布
let resumingArticle = false
async function resumePendingArticle() {
  if (isContextInvalidated()) return
  if (resumingArticle) return
  if (!ARTICLE_PATH_RE.test(location.pathname)) return
  let pending: any
  try { pending = (await chrome.storage.local.get(PENDING_ARTICLE_KEY))[PENDING_ARTICLE_KEY] } catch { return }
  if (!pending) return
  if (Date.now() - Number(pending.at) > 10 * 60_000) {
    chrome.storage.local.remove(PENDING_ARTICLE_KEY).catch(() => {})
    return
  }
  // 编辑器没就绪时先不动，等后续定时器再试，避免和正常流程抢跑
  const titleEl = findArticleTitle()
  const bodyEl = findArticleBody(titleEl)
  if (!titleEl || !bodyEl) return
  resumingArticle = true
  try {
    const res = await publishArticle(String(pending.title || ''), String(pending.body || ''), {
      typing: pending.typing !== false,
      coverDataUrl: String(pending.coverDataUrl || '') || undefined,
      fromResume: true,
    })
    await chrome.storage.local.remove(PENDING_ARTICLE_KEY).catch(() => {})
    await chrome.storage.local.set({
      lastPublishResult: {
        ...res,
        kind: 'article',
        title: pending.title,
        body: pending.body,
        at: Date.now(),
      },
    }).catch(() => {})
  } finally {
    resumingArticle = false
  }
}

let resumingPublish = false
async function resumePendingPublish() {
  if (isContextInvalidated()) return
  if (resumingPublish) return
  resumingPublish = true
  try {
    let pending: any
    try { pending = (await chrome.storage.local.get(PENDING_PUBLISH_KEY))[PENDING_PUBLISH_KEY] } catch { return }
    if (!pending || Date.now() - Number(pending.at) > 120_000) {
      chrome.storage.local.remove(PENDING_PUBLISH_KEY).catch(() => {})
      return
    }
    const box = await ensurePostComposeBox(20000)
    const res: PublishResult = box
      ? await publishOriginalPost(String(pending.text || ''), { typing: pending.typing !== false })
      : { ok: false, error: '发帖框未就绪，请手动重试' }
    await chrome.storage.local.remove(PENDING_PUBLISH_KEY).catch(() => {})
    await chrome.storage.local.set({
      lastPublishResult: {
        ...res,
        text: pending.text,
        angle: pending.angle,
        inspirationIds: pending.inspirationIds,
        batchId: pending.batchId,
        postIndex: pending.postIndex,
        at: Date.now(),
      },
    }).catch(() => {})
  } finally {
    resumingPublish = false
  }
}

function setupReplyBridge() {
  if (!claimCtxFlag('__xenvReplyBridge', CONTENT_BUILD)) return
  chrome.runtime.onMessage.addListener((msg: ReplyActionMessage | { type?: string }, _s, sendResponse) => {
    // 轻量探活：供侧边栏/后台确认内容脚本已就绪
    if ((msg as any)?.type === 'XENV_PING') { sendResponse({ ok: true }); return }
    // 详情页上下文：后台打开帖子页后先取真实上下文，再生成评论（避免用列表页截断文本提前生成）
    if ((msg as any)?.type === 'XENV_GET_CONTEXT') {
      ;(async () => {
        const postId = String((msg as any)?.postId || '')
        try {
          const article = await waitForArticle(postId, 15000).catch(() => null)
          const target = article ?? findArticleByPostId(postId) ?? null
          if (!target) { sendResponse({ ok: false, error: '详情页未找到目标推文' }); return }
          // 等评论区渲染，保证把完整讨论带给 AI
          await waitForReplies(target as HTMLElement, 5000)
          const ctx = getTweetContextInfo(target)
          // 已回复检测：目标推文下方若已有我的回复，标记跳过，避免重复回复
          const self = await readSelfHandle()
          const alreadyReplied = !!(self && findMyReplyBelow(target as HTMLElement, self))
          sendResponse({
            ok: true,
            context: {
              text: ctx.text,
              thread: ctx.thread,
              comments: ctx.comments,
              isReply: ctx.isReply,
              inReplyTo: ctx.inReplyTo,
              quoted: ctx.quoted,
              alreadyReplied,
              blocked: detectBlockedBanner(),
            },
          })
        } catch (e: any) {
          sendResponse({ ok: false, error: e?.message || '读取上下文失败' })
        }
      })()
      return true
    }
    if ((msg as any)?.type === 'XENV_PUBLISH_POST') {
      ;(async () => {
        try {
          const m = msg as any
          const text = String(m.text || '').trim()
          if (!text) { sendResponse({ ok: false, error: '内容为空' }); return }
          // 1) 已有发帖弹层 → 直接发布
          let box = findPostComposeBox()
          // 2) 没有 → 先点左侧「发帖」入口，原地弹出发帖层（不跳页，用户能直接看到）
          if (!box) {
            const entry = findComposeEntry()
            if (entry) {
              try { await clickHuman(entry) } catch { /* noop */ }
              box = await waitForPostComposeBox(12_000)
            }
          }
          // 3) 仍打不开 → 记录待发布内容并跳转发帖页兜底
          if (!box) {
            await chrome.storage.local.set({
              [PENDING_PUBLISH_KEY]: {
                text,
                typing: m.typing !== false,
                angle: m.angle,
                inspirationIds: m.inspirationIds,
                batchId: m.batchId,
                postIndex: m.postIndex,
                at: Date.now(),
              },
            }).catch(() => {})
            sendResponse({ ok: false, code: 'NAVIGATING', error: '正在打开发帖页并继续发布' })
            window.setTimeout(() => {
              suppressPageUnloadGuard()
              markSelfNavigation()
              location.assign('https://x.com/compose/post')
            }, 80)
            return
          }
          sendResponse(await publishOriginalPost(text, { typing: m.typing !== false }))
        } catch (e: any) {
          sendResponse({ ok: false, error: e?.message || '发布失败' })
        }
      })()
      return true
    }
    // X 原生预排期：填好正文后打开「预排期帖子」，自动选日期/时间并点「安排表」
    if ((msg as any)?.type === 'XENV_SCHEDULE_POST') {
      ;(async () => {
        try {
          const m = msg as any
          const res = await scheduleOriginalPost(
            String(m.text || '').trim(),
            Number(m.scheduledAt) || 0,
            { typing: m.typing !== false },
          )
          sendResponse(res)
        } catch (e: any) {
          sendResponse({ ok: false, error: e?.message || '排期失败' })
        }
      })()
      return true
    }
    // 长文发布：在 /compose/articles 上填写标题与正文并点击发布
    if ((msg as any)?.type === 'XENV_PUBLISH_ARTICLE') {
      ;(async () => {
        try {
          const m = msg as any
          const res = await publishArticle(String(m.title || '').trim(), String(m.body || '').trim(), {
            typing: m.typing !== false,
            coverDataUrl: String(m.coverDataUrl || '').trim() || undefined,
          })
          sendResponse(res)
        } catch (e: any) {
          sendResponse({ ok: false, error: e?.message || '发布长文失败' })
        }
      })()
      return true
    }
    // 定时自动刷新页面：先解除 beforeunload 保护，再真正 reload（不弹确认框）
    if ((msg as any)?.type === 'XENV_RELOAD') {
      suppressPageUnloadGuard()
      markSelfNavigation()
      sendResponse({ ok: true })
      window.setTimeout(() => {
        try { location.reload() } catch { /* noop */ }
      }, 120)
      return
    }
    // 扩展主动跳转：先解除页面 beforeunload 保护，避免 Chrome 弹「重新加载此网站？」
    if ((msg as any)?.type === 'XENV_NAVIGATE') {
      const url = String((msg as any).url || '')
      if (!url) { sendResponse({ ok: false }); return }
      suppressPageUnloadGuard()
      sendResponse({ ok: true })
      window.setTimeout(() => { markSelfNavigation(); try { location.assign(url) } catch { /* noop */ } }, 60)
      return
    }
    if (msg?.type !== 'XENV_FILL_REPLY' && msg?.type !== 'XENV_SEND_REPLY') return
    ;(async () => {
      try {
        const m = msg as ReplyActionMessage
        const text = String(m.text || '').trim()
        if (!text) { sendResponse({ ok: false, error: '回复内容为空' }); return }

        // 关键策略：不在目标推文详情页时，先回消息，再跳转到详情页，由新页面 resumePendingReply 继续
        // （先回消息后跳转，避免页面卸载导致响应丢失、后台误判“脚本未就绪”并反复重载）
        if (m.postId && !isOnPostPage(m.postId)) {
          const permalink = await rememberPendingNavigate(m)
          if (permalink) {
            sendResponse({ ok: true, code: 'NAVIGATING', error: '正在打开推文详情页并继续执行' })
            window.setTimeout(() => {
              suppressPageUnloadGuard()
              markSelfNavigation()
              location.assign(permalink)
            }, 500)
            return
          }
        }

        const article = await waitForArticle(String(m.postId || ''), 12000)
        // 自动执行：立刻回 ack，动作在后台继续，结果写入 storage —— 页面跳转/进 bfcache 也不会丢结果
        if (m.auto) {
          sendResponse({ ok: true, code: 'STARTED' })
          performReplyAction(m, article)
            .then((res) => chrome.storage.local.set({
              replyActionResult: { ...res, postId: m.postId, type: m.type, text: m.text, at: Date.now() },
            }).catch(() => {}))
            .catch((e) => chrome.storage.local.set({
              replyActionResult: { ok: false, error: e?.message || '执行失败', postId: m.postId, type: m.type, at: Date.now() },
            }).catch(() => {}))
          return
        }
        const res = await performReplyAction(m, article)
        sendResponse(res)
      } catch (e: any) {
        const m = msg as ReplyActionMessage
        if ((m as any)?.auto) {
          sendResponse({ ok: true, code: 'STARTED' })
          chrome.storage.local.set({
            replyActionResult: { ok: false, error: e?.message || '执行失败', postId: m?.postId, type: m?.type, at: Date.now() },
          }).catch(() => {})
        } else {
          sendResponse({ ok: false, error: e?.message || '执行失败' })
        }
      }
    })()
    return true
  })
}

// ---------- AI 调用 ----------
function generate(ctx: TweetContext): Promise<MsgReplies> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'GENERATE_REPLIES', context: ctx } satisfies MsgGenerate, (r: MsgReplies) => resolve(r))
  })
}

// ---------- React + Ant Design 浮层 ----------
async function fillReplyFromAnchor(anchor: HTMLElement, text: string, typing: boolean) {
  const article = anchor.closest?.('article') as HTMLElement | null
  const box = await openReplyComposerForArticle(article)
  if (!box) throw new Error('未找到回复框，请先点击推文下方的「回复」按钮')
  await fillReply(text, typing, { box, silent: false })
}

function mountPanel(anchor: HTMLElement, ctx: TweetContext) {
  setTimeout(() => {
    mountReplyPanel(anchor, ctx, {
      generate,
      fillReply: (text: string, typing: boolean) => fillReplyFromAnchor(anchor, text, typing),
    })
  }, 400 + Math.random() * 600)
}

// ---------- AI 按钮注入 ----------
// 样式：AI 按钮默认隐藏，悬停该推文操作栏时才显示，避免评论区/时间线被一堆「AI」刷屏
function ensureAiStyle() {
  if (document.getElementById('xai-style')) return
  const style = document.createElement('style')
  style.id = 'xai-style'
  style.textContent = `
    .xai-btn{opacity:0;transition:opacity .15s ease;pointer-events:auto}
    [role="group"]:hover .xai-btn,.xai-btn:focus-visible{opacity:1}
  `
  ;(document.head || document.documentElement).appendChild(style)
}

function injectButtons() {
  ensureAiStyle()
  for (const article of getTweetArticles()) {
    const bar = getTweetActionGroup(article)
    // 严格去重：本推文内只保留主操作栏里的第一个 AI 按钮，删除其余重复项
    const existing = Array.from(article.querySelectorAll<HTMLElement>('.xai-btn'))
    let keep: HTMLElement | null = null
    for (const n of existing) {
      if (!keep && bar && bar.contains(n)) keep = n
      else n.remove()
    }
    if (!bar || keep) continue
    const btn = document.createElement('button')
    btn.className = 'xai-btn'
    btn.textContent = 'AI'
    btn.title = 'AI 生成回复'
    btn.style.cssText = 'cursor:pointer;border:none;background:none;color:#1a8cd8;font-size:13px;font-weight:700;padding:0 8px;border-radius:8px'
    btn.onmouseenter = () => { btn.style.background = '#eef6fc' }
    btn.onmouseleave = () => { btn.style.background = 'none' }
    btn.onclick = (e) => {
      e.stopPropagation()
      const ctx = extractTweet(article)
      if (isSensitive(ctx.text)) {
        const hit = matchContentFilter(ctx.text)
        const handle = getTweetAuthorHandle(article)
        const pid = getTweetIdFromArticle(article) || ''
        addViolationLog({
          postId: pid,
          url: pid ? `https://x.com/${handle}/status/${pid}` : undefined,
          author: handle || '',
          text: ctx.text,
          label: hit?.label || '违规内容', ruleId: hit?.id, src: 'timeline-popup',
        }).catch(() => {})
        if (handle) blockHandle(handle).catch(() => {})
        alert('该内容不符合合规要求，已记录违规并拉黑账号')
        return
      }
      mountPanel(btn, ctx)
    }
    bar.appendChild(btn)
  }
}

if (IS_NEW_BUILD) setTimeout(() => {
  let timer: number | undefined
  const observer = new MutationObserver(() => {
    clearTimeout(timer)
    timer = window.setTimeout(injectButtons, 300)
  })
  if (document.body) observer.observe(document.body, { childList: true, subtree: true })
  // 对齐原版：首屏 10 次快速重试 + 2s 低频保活，防止 X 重建操作栏后按钮丢失
  injectButtons()
  let tries = 0
  const retry = window.setInterval(() => {
    injectButtons()
    if (++tries >= 10) clearInterval(retry)
  }, 400)
  window.setInterval(() => {
    if (getTweetArticles().some((a) => getTweetActionGroup(a)) && !document.querySelector('.xai-btn')) injectButtons()
  }, 2000)
  setupHotkey()
  setupComposerEntry()
  setupLikeCollector()
  setupTimelineScanner()
  setupDmScanner()
}, 1500)

// 批量排期进度：Shadow DOM 悬浮在 X 右侧，不注入全局样式；支持继续/暂停/失败重排
let scheduleOverlayHost: HTMLElement | null = null
function initScheduleProgressOverlay() {
  if (!document.body) {
    window.setTimeout(initScheduleProgressOverlay, 500)
    return
  }
  document.getElementById('xenv-schedule-progress')?.remove()
  const host = document.createElement('div')
  host.id = 'xenv-schedule-progress'
  host.style.cssText = 'position:fixed;right:18px;top:110px;z-index:2147483000;pointer-events:auto;display:none;'
  document.body.appendChild(host)
  scheduleOverlayHost = host
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `
    <style>
      *{box-sizing:border-box}
      .wrap{width:320px;background:rgba(255,255,255,.98);border:1px solid #dce8f7;border-radius:15px;
        box-shadow:0 12px 34px rgba(15,23,42,.18);padding:16px 16px 14px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#0f172a}
      .head{display:flex;align-items:center;gap:7px;font-size:13.5px;font-weight:700;letter-spacing:-.01em}
      .dot{width:7px;height:7px;border-radius:50%;background:#1f6fd0;box-shadow:0 0 0 4px rgba(31,111,208,.12);flex:none}
      .dot.paused{background:#94a3b8;box-shadow:0 0 0 4px rgba(148,163,184,.12)}
      .sub{margin-top:4px;font-size:11.5px;color:#64748b;line-height:1.5}
      .bar{height:6px;background:#eaf2fd;border-radius:999px;overflow:hidden;margin-top:11px}
      .bar > span{display:block;height:100%;background:linear-gradient(90deg,#4a9bf5,#1f6fd0);border-radius:999px;transition:width .35s ease}
      .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:11px}
      .stat{background:#f8fbff;border:1px solid #eaf2fd;border-radius:8px;padding:7px 8px;text-align:center}
      .stat b{display:block;font-size:15px;line-height:1.2;font-variant-numeric:tabular-nums;color:#0f172a}
      .stat span{display:block;margin-top:2px;font-size:10px;color:#64748b}
      .stat.is-ok b{color:#1a7f4b}
      .stat.is-fail b{color:#b42318}
      .now{margin-top:10px;padding:8px 9px;border-radius:9px;background:#f5f9ff;border:1px solid #e4eefc;font-size:12px;line-height:1.5;color:#1e3a5f}
      .now .tag{display:inline-block;margin-right:4px;padding:1px 6px;border-radius:999px;background:#e8f3ff;color:#1f6fd0;font-size:10.5px;font-weight:600}
      .countdown{margin-top:7px;padding:8px 9px;border-radius:8px;background:#fffaf2;border:1px solid #ead4b3;
        color:#8a5a16;font-size:11.5px;text-align:center;font-variant-numeric:tabular-nums}
      .countdown b{font-size:16px;color:#a8691d;margin:0 3px}
      .lastfail{margin-top:7px;padding:7px 9px;border-radius:8px;background:#fff7f6;border:1px solid #f5d9d5;
        font-size:10.5px;line-height:1.5;color:#a33a2c;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .notice{margin-top:7px;padding:6px 8px;border-radius:7px;background:#fffaf1;border:1px solid #f0ddc2;
        font-size:10.5px;line-height:1.45;color:#8a5a16;display:none}
      .ops{display:flex;gap:6px;margin-top:11px}
      .ops button{flex:1;min-height:32px;border-radius:8px;font-family:inherit;font-size:11.5px;font-weight:600;cursor:pointer;
        border:1px solid #dce8f7;background:#fff;color:#475569;transition:background .15s ease,color .15s ease,border-color .15s ease}
      .ops button:hover:not(:disabled){background:#f3f8ff;border-color:#c6d9f0;color:#1f6fd0}
      .ops button.primary{background:#1f6fd0;border-color:#1f6fd0;color:#fff}
      .ops button.primary:hover:not(:disabled){background:#1a5fb4;border-color:#1a5fb4;color:#fff}
      .ops button.warn{color:#a8691d;border-color:#ecd5b4;background:#fffdf8}
      .ops button.warn:hover:not(:disabled){background:#fbf0dc;border-color:#e3c79e;color:#8a5a16}
      .ops button:disabled{opacity:.42;cursor:not-allowed}
      .foot{margin-top:9px;font-size:10px;color:#94a3b8;font-variant-numeric:tabular-nums}
    </style>
    <div class="wrap">
      <div class="head"><span class="dot" id="dot"></span><span>批量排期进度</span></div>
      <div class="sub" id="sub">X 原生预排期 · 正在逐条创建</div>
      <div class="bar"><span id="bar" style="width:0%"></span></div>
      <div class="stats">
        <div class="stat is-ok"><b id="ok">0</b><span>成功</span></div>
        <div class="stat is-fail"><b id="fail">0</b><span>失败</span></div>
        <div class="stat"><b id="wait">0</b><span>等待</span></div>
      </div>
      <div class="now" id="now">等待队列…</div>
      <div class="countdown" id="countdown" style="display:none">下一条将在 <b id="countdown-num">0</b> 秒后开始</div>
      <div class="lastfail" id="lastfail" style="display:none"></div>
      <div class="notice" id="notice"></div>
      <div class="ops">
        <button id="btn-continue" class="primary">继续排期</button>
        <button id="btn-pause">暂停</button>
        <button id="btn-retry" class="warn">失败重排</button>
      </div>
      <div class="foot" id="foot">排期操作间隔 20 秒 · 按稿件时间发布</div>
    </div>`

  const notice = (msg: string) => {
    const el = shadow.getElementById('notice')
    if (!el) return
    el.textContent = msg
    el.style.display = 'block'
    window.setTimeout(() => { el.style.display = 'none' }, 3200)
  }
  const save = async (next: PublishSchedule) => {
    const withTime = { ...next, updatedAt: Date.now() }
    await chrome.storage.local.set({ [PUBLISH_SCHEDULE_KEY]: withTime })
  }

  const pause = async () => {
    const s = await getPublishSchedule()
    const items = s.items.map((x) => (x.status === 'scheduling' ? { ...x, status: 'pending' as const } : x))
    await save({ ...s, enabled: false, items, nextRunAt: 0 })
    notice('已暂停，剩余稿件保留在等待队列')
  }
  const resume = async () => {
    const s = await getPublishSchedule()
    const items = s.items.map((x) => (x.status === 'scheduling' ? { ...x, status: 'pending' as const } : x))
    await save({ ...s, enabled: true, items, nextRunAt: 0 })
    chrome.runtime.sendMessage({ type: 'XENV_RUN_PUBLISH_SCHEDULE' }).catch(() => {})
  }
  const retryFailed = async () => {
    const s = await getPublishSchedule()
    const items = s.items.map((x) => (x.status === 'failed' ? { ...x, status: 'pending' as const, error: undefined } : x))
    await save({ ...s, items, nextRunAt: 0 })
    notice('失败项已移入等待队列，点「继续排期」统一处理')
  }
  shadow.getElementById('btn-pause')?.addEventListener('click', () => { pause().catch(() => {}) })
  shadow.getElementById('btn-continue')?.addEventListener('click', () => { resume().catch(() => {}) })
  shadow.getElementById('btn-retry')?.addEventListener('click', () => { retryFailed().catch(() => {}) })

  let latest: PublishSchedule | null = null
  const updateCountdown = () => {
    const el = shadow.getElementById('countdown') as HTMLElement | null
    const num = shadow.getElementById('countdown-num')
    if (!el) return
    if (!latest || !latest.enabled || !latest.nextRunAt) {
      el.style.display = 'none'
      return
    }
    const left = Math.max(0, Math.ceil((latest.nextRunAt - Date.now()) / 1000))
    if (left <= 0) {
      el.style.display = 'none'
      return
    }
    el.style.display = 'block'
    if (num) num.textContent = String(left)
  }

  const render = (s: PublishSchedule) => {
    if (!host) return
    latest = s
    const items = s.items || []
    const scheduling = items.find((x) => x.status === 'scheduling')
    const pending = items.filter((x) => x.status === 'pending').sort((a, b) => a.scheduledAt - b.scheduledAt)
    const failedItems = items.filter((x) => x.status === 'failed').sort((a, b) => a.scheduledAt - b.scheduledAt)
    const scheduled = items.filter((x) => x.status === 'scheduled').length
    const failed = failedItems.length
    const total = items.length
    const active = s.enabled || !!scheduling || pending.length > 0 || failed > 0
    if (!active || !total) { host.style.display = 'none'; return }
    host.style.display = 'block'
    const pct = total ? Math.round(((scheduled + failed) / total) * 100) : 0
    const esc = (v: string) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
    const set = (id: string, text: string) => {
      const el = shadow.getElementById(id)
      if (el) el.textContent = text
    }
    set('ok', String(scheduled))
    set('fail', String(failed))
    set('wait', String(pending.length + (scheduling ? 1 : 0)))
    const barEl = shadow.getElementById('bar') as HTMLElement | null
    if (barEl) barEl.style.width = `${pct}%`
    const dot = shadow.getElementById('dot')
    if (dot) dot.className = `dot${s.enabled ? '' : ' paused'}`
    set('sub', s.enabled
      ? 'X 原生预排期 · 正在逐条创建'
      : pending.length
        ? '已暂停 · 可点「继续排期」处理等待队列'
        : failed
          ? '队列已结束 · 有失败项可重排'
          : '队列已完成')
    const cur = scheduling || pending[0]
    const nowEl = shadow.getElementById('now')
    if (nowEl) {
      nowEl.innerHTML = cur
        ? `<span class="tag">#${esc(cur.seq)}</span>${cur.time ? `${esc(cur.time)} · ` : ''}${cur.type ? esc(cur.type) : ''}${scheduling ? ' · 正在创建排期' : ' · 等待排期'}`
        : '没有待处理稿件'
    }
    const failEl = shadow.getElementById('lastfail')
    if (failEl) {
      const last = failedItems[failedItems.length - 1]
      if (last) {
        failEl.style.display = 'block'
        failEl.textContent = `失败 #${last.seq}${last.time ? ` ${last.time}` : ''}${last.type ? ` · ${last.type}` : ''}${last.error ? ` · ${last.error}` : ''}`
      } else {
        failEl.style.display = 'none'
      }
    }
    const gapSec = Math.max(5, Number(s.publishGapSec) || 90)
    set('foot', `排期操作间隔 ${Math.max(5, Number(s.intervalSec) || 20)} 秒 · 发布间隔 ${gapSec} 秒`)
    const continueBtn = shadow.getElementById('btn-continue') as HTMLButtonElement | null
    const pauseBtn = shadow.getElementById('btn-pause') as HTMLButtonElement | null
    const retryBtn = shadow.getElementById('btn-retry') as HTMLButtonElement | null
    if (continueBtn) {
      continueBtn.disabled = s.enabled || (!pending.length && !scheduling)
      continueBtn.textContent = s.enabled ? '排期进行中' : '继续排期'
    }
    if (pauseBtn) pauseBtn.disabled = !s.enabled
    if (retryBtn) retryBtn.disabled = failed === 0
    updateCountdown()
  }
  getPublishSchedule().then(render).catch(() => {})
  window.setInterval(updateCountdown, 250)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[PUBLISH_SCHEDULE_KEY]) return
    const next = changes[PUBLISH_SCHEDULE_KEY].newValue as PublishSchedule | undefined
    render({ ...DEFAULT_PUBLISH_SCHEDULE, ...(next || {}) })
  })
}

function setupHotkey() {
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'r') {
      const box = findReplyBox()
      if (!box) return
      e.preventDefault()
      const article = box.closest('article')
      if (!article) return
      const bar = getTweetActionGroup(article)
      const ctx = extractTweet(article)
      if (isSensitive(ctx.text)) {
        const hit = matchContentFilter(ctx.text)
        const handle = getTweetAuthorHandle(article)
        const pid = getTweetIdFromArticle(article) || ''
        addViolationLog({
          postId: pid,
          url: pid ? `https://x.com/${handle}/status/${pid}` : undefined,
          author: handle || '', text: ctx.text,
          label: hit?.label || '违规内容', ruleId: hit?.id, src: 'timeline-cmd',
        }).catch(() => {})
        if (handle) blockHandle(handle).catch(() => {})
        alert('该内容不符合合规要求，已记录违规并拉黑账号')
        return
      }
      mountPanel(bar ?? box, ctx)
    }
  })
}

// 新版 X 编辑器是原生 textarea，且没有 data-testid="toolBar"；
// 工具栏即「表单内第一个带 aria-label 的图标按钮」所在的容器（加入媒體 / 加入 GIF …）。
function setupComposerEntry() {
  document.addEventListener('focusin', (e) => {
    const box = e.target as HTMLElement
    if (!box || box.tagName !== 'TEXTAREA') return
    const form = box.closest('form')
    if (!form || form.querySelector('.xai-composer-btn')) return
    const firstIcon = Array.from(form.querySelectorAll<HTMLElement>('button'))
      .find((b) => b.getAttribute('aria-label'))
    const toolbar = firstIcon?.parentElement ?? form
    const btn = document.createElement('button')
    btn.className = 'xai-composer-btn'
    btn.textContent = 'AI'
    btn.title = 'AI 生成回复（Ctrl+Shift+R）'
    btn.style.cssText = 'cursor:pointer;border:none;background:none;color:#1a8cd8;font-size:13px;font-weight:700;padding:0 8px;border-radius:8px'
    btn.onclick = (ev) => {
      ev.stopPropagation()
      const article = box.closest('article') ?? box.closest('[role="dialog"]')?.querySelector('article')
      if (!article) return
      const ctx = extractTweet(article)
      if (isSensitive(ctx.text)) {
        const hit = matchContentFilter(ctx.text)
        const handle = getTweetAuthorHandle(article)
        const pid = getTweetIdFromArticle(article) || ''
        addViolationLog({
          postId: pid,
          url: pid ? `https://x.com/${handle}/status/${pid}` : undefined,
          author: handle || '', text: ctx.text,
          label: hit?.label || '违规内容', ruleId: hit?.id, src: 'modal-btn',
        }).catch(() => {})
        if (handle) blockHandle(handle).catch(() => {})
        alert('该内容不符合合规要求，已记录违规并拉黑账号')
        return
      }
      mountPanel(btn, ctx)
    }
    toolbar.insertBefore(btn, toolbar.firstChild)
  }, true)
}

function setupLikeCollector() {
  document.addEventListener('click', (e) => {
    const el = e.target as Element
    const btn = el.closest?.('button') as HTMLElement | null
    if (!btn) return
    // 新版 X 无 data-testid，按 aria-label 归类；aria-pressed 表示当前是否已点赞
    if (matchActionLabel(btn.getAttribute('aria-label') || '') !== 'like') return
    if (!/\/status\/\d+/.test(location.pathname)) return
    const article = btn.closest('article')
    if (!article) return
    const ctx = extractTweet(article)
    if (!ctx.text) return
    const url = `https://x.com${location.pathname}`.split('/photo')[0].split('/video')[0]
    const alreadyLiked = btn.getAttribute('aria-pressed') === 'true'
    if (!alreadyLiked) {
      if (isSensitive(ctx.text)) {
        const hit = matchContentFilter(ctx.text)
        const handle = getTweetAuthorHandle(article)
        const pid = getTweetIdFromArticle(article) || ''
        addViolationLog({
          postId: pid, url, author: handle || '', text: ctx.text,
          label: hit?.label || '违规内容', ruleId: hit?.id, src: 'detail-like',
        }).catch(() => {})
        if (handle) blockHandle(handle).catch(() => {})
        return
      }
      addInspiration({ author: getTweetAuthorHandle(article), text: ctx.text, url }).catch(() => {})
    } else {
      removeInspirationByUrl(url).catch(() => {})
    }
  }, true)
}
