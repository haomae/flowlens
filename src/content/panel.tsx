// AI 回复浮层：原生 DOM + Shadow DOM（稳定、无组件库依赖）
import { MsgReplies, Settings, Tone, TweetContext, getActiveVoice } from '../shared/types'

export interface PanelDeps {
  generate: (ctx: TweetContext) => Promise<MsgReplies>
  fillReply: (text: string, typing: boolean) => Promise<void>
}

const TONE_META: Record<Tone, { name: string; desc: string }> = {
  adaptive: { name: '自适应', desc: '贴合原帖语气' },
  humor: { name: '幽默', desc: '轻松有互动感' },
  opinion: { name: '观点', desc: '有深度的看法' },
}

const CSS = `
:host { all: initial }
*, *::before, *::after { box-sizing: border-box }
.panel {
  background: #fff; border: 1px solid #dce8f7; border-radius: 14px; overflow: hidden;
  box-shadow: 0 4px 12px rgba(15,23,42,.08), 0 20px 40px rgba(15,23,42,.12);
  color: #0f172a; font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  animation: pop .18s cubic-bezier(.2,.8,.2,1);
}
@keyframes pop { from { opacity: 0; transform: translateY(6px) scale(.98) } to { opacity: 1; transform: none } }
.head { padding: 12px 14px 10px; background: #f6faff; border-bottom: 1px solid #eaf2fd }
.head-row { display: flex; align-items: center; gap: 8px }
.title { font-family: Georgia, "Songti SC", serif; font-size: 14px; font-weight: 600; flex: 1 }
.close { cursor: pointer; border: none; background: none; font-size: 15px; color: #64748b; width: 26px; height: 26px; border-radius: 7px }
.close:hover { background: rgba(15,23,42,.06); color: #0f172a }
.voice { margin-top: 5px; font-size: 11.5px; color: #64748b }
.voice b { color: #1f6fd0; font-weight: 600 }
.body { max-height: 420px; overflow-y: auto }
.draft { position: relative; padding: 12px 14px 10px 44px; cursor: pointer; transition: background .15s }
.draft:hover { background: #f6faff }
.draft + .draft { border-top: 1px solid #eaf2fd }
.gutter { position: absolute; left: 0; top: 12px; bottom: 10px; width: 36px; display: flex; flex-direction: column; align-items: center; gap: 6px }
.glyph { font-family: Georgia, "Songti SC", serif; font-size: 16px; font-weight: 600; line-height: 1; color: #4a9bf5 }
.bar { position: absolute; right: 0; top: 2px; bottom: 2px; width: 2px; border-radius: 1px; background: #dce8f7 }
.draft:hover .bar { background: #4a9bf5 }
.tone { display: flex; align-items: baseline; gap: 6px; margin-bottom: 4px }
.tone-name { font-size: 11.5px; font-weight: 700; color: #1f6fd0 }
.tone-desc { font-size: 10.5px; color: #94a3b8 }
.text { font-size: 13.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word }
.ops { display: flex; gap: 2px; margin-top: 7px; margin-left: -4px; opacity: 0; height: 0; overflow: hidden; transition: opacity .15s }
.draft:hover .ops { opacity: 1; height: auto }
.op { font-size: 11.5px; color: #64748b; border: none; background: none; cursor: pointer; padding: 3px 7px; border-radius: 6px; font-family: inherit }
.op:hover { background: #e8f3ff; color: #1f6fd0 }
.op.primary { color: #1f6fd0; font-weight: 600 }
.chars { margin-left: auto; font-size: 10.5px; color: #94a3b8; align-self: center; font-variant-numeric: tabular-nums }
.loading { padding: 32px 0 28px; text-align: center }
.dots { display: inline-flex; gap: 6px }
.dots i { width: 6px; height: 6px; border-radius: 50%; background: #4a9bf5; opacity: .3; animation: blink 1.1s infinite }
.dots i:nth-child(2) { animation-delay: .18s }
.dots i:nth-child(3) { animation-delay: .36s }
@keyframes blink { 0%,100% { opacity: .25 } 45% { opacity: 1 } }
.loading-text { font-size: 12px; color: #94a3b8; margin-top: 10px }
.error { padding: 20px 14px; text-align: center }
.error-msg { font-size: 12.5px; color: #e5484d; line-height: 1.5; margin-bottom: 10px }
.error-tip { font-size: 11.5px; color: #94a3b8; margin-bottom: 10px }
.retry { font-size: 12px; border: 1px solid #dce8f7; background: #fff; color: #1f6fd0; border-radius: 6px; padding: 5px 12px; cursor: pointer; font-family: inherit }
.retry:hover { background: #e8f3ff }
.foot { padding: 10px 14px 12px; border-top: 1px solid #eaf2fd; background: #f8fbff }
.regen { width: 100%; background: #4a9bf5; color: #fff; border: none; border-radius: 8px; padding: 8px 0; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit }
.regen:hover { background: #1f6fd0 }
.regen:disabled { opacity: .5; cursor: not-allowed }
.note { font-size: 10.5px; color: #94a3b8; text-align: center; margin-top: 7px }
`

export function mountReplyPanel(anchor: HTMLElement, ctx: TweetContext, deps: PanelDeps) {
  document.getElementById('xai-panel-root')?.remove()

  const host = document.createElement('div')
  host.id = 'xai-panel-root'
  host.style.cssText = 'position:fixed;z-index:2147483600;width:380px;font-family:-apple-system,"Segoe UI",system-ui,sans-serif'
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CSS
  shadow.appendChild(style)

  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.innerHTML = `
    <div class="head">
      <div class="head-row">
        <span class="title">回复草稿</span>
        <button class="close" type="button">✕</button>
      </div>
      <div class="voice">生成风格 · <b id="voice-name">默认档案</b><span id="voice-tone"></span></div>
    </div>
    <div class="body" id="body"></div>
    <div class="foot">
      <button class="regen" id="regen" type="button">↻ 换一批</button>
      <div class="note">点击草稿任意处填入回复框 · 发送仍需手动确认</div>
    </div>`
  shadow.appendChild(panel)

  const body = shadow.getElementById('body') as HTMLElement
  const regen = shadow.getElementById('regen') as HTMLButtonElement
  let closed = false
  let loading = false

  let removePosListeners = () => {}
  let holdOpenUntil = 0
  const close = () => {
    if (closed) return
    closed = true
    removePosListeners()
    host.remove()
    document.removeEventListener('click', onDoc, true)
    document.removeEventListener('keydown', onKey, true)
  }
  const onDoc = (e: MouseEvent) => {
    // 自动点「回复」会触发页面点击，期间不要因外部点击关闭面板
    if (Date.now() < holdOpenUntil) return
    if (!host.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }

  const setLoading = () => {
    loading = true
    regen.disabled = true
    body.innerHTML = `<div class="loading"><div class="dots"><i></i><i></i><i></i></div><div class="loading-text">正在按你的风格生成回复…</div></div>`
  }

  const renderReplies = (replies: { tone: Tone; text: string }[]) => {
    loading = false
    regen.disabled = false
    body.innerHTML = ''
    for (const r of replies) {
      const meta = TONE_META[r.tone] ?? TONE_META.adaptive
      const div = document.createElement('div')
      div.className = 'draft'
      div.innerHTML = `
        <div class="gutter"><span class="glyph">✦</span><span class="bar"></span></div>
        <div class="tone"><span class="tone-name">${meta.name}</span><span class="tone-desc">${meta.desc}</span></div>
        <div class="text"></div>
        <div class="ops">
          <button class="op primary" data-op="fill" type="button">↵ 填入</button>
          <button class="op" data-op="copy" type="button">⧉ 复制</button>
          <button class="op" data-op="regen" type="button">↻ 重写</button>
          <span class="chars">${r.text.length} 字</span>
        </div>`
      ;(div.querySelector('.text') as HTMLElement).textContent = r.text
      const fill = async () => {
        holdOpenUntil = Date.now() + 5000
        const s = await chrome.storage.local.get('settings')
        try {
          await deps.fillReply(r.text, (s.settings as Settings | undefined)?.autoFillTyping ?? false)
          close()
        } catch (e: any) {
          body.innerHTML = `<div class="error"><div class="error-msg">${escapeHtml(e?.message ?? '填入失败')}</div></div>`
        }
      }
      div.addEventListener('click', fill)
      div.querySelector('[data-op="fill"]')!.addEventListener('click', (e) => { e.stopPropagation(); fill() })
      div.querySelector('[data-op="copy"]')!.addEventListener('click', (e) => {
        e.stopPropagation()
        navigator.clipboard.writeText(r.text)
        const btn = e.currentTarget as HTMLElement
        btn.textContent = '✓ 已复制'
        setTimeout(() => { btn.textContent = '⧉ 复制' }, 1200)
      })
      div.querySelector('[data-op="regen"]')!.addEventListener('click', (e) => { e.stopPropagation(); run() })
      body.appendChild(div)
    }
  }

  const renderError = (msg: string) => {
    loading = false
    regen.disabled = false
    body.innerHTML = `<div class="error"><div class="error-msg">⚠️ ${escapeHtml(msg)}</div><div class="error-tip">请检查设置中心的 API Key 与模型配置</div><button class="retry" type="button">↻ 重试</button></div>`
    body.querySelector('.retry')!.addEventListener('click', run)
  }

  async function run() {
    if (loading) return
    setLoading()
    try {
      const res = await deps.generate(ctx)
      if (!res.replies || !res.replies.length) renderError(res.error ?? '生成失败')
      else renderReplies(res.replies)
    } catch (e: any) {
      renderError(e?.message ?? '生成失败')
    }
  }

  regen.addEventListener('click', run)
  shadow.querySelector('.close')!.addEventListener('click', close)
  document.addEventListener('click', onDoc, true)
  document.addEventListener('keydown', onKey, true)

  chrome.storage.local.get('settings').then((r) => {
    const s = r.settings as Settings | undefined
    if (!s) return
    const v = getActiveVoice(s)
    ;(shadow.getElementById('voice-name') as HTMLElement).textContent = v.name || '默认档案'
    ;(shadow.getElementById('voice-tone') as HTMLElement).textContent = v.toneTag ? ` · ${v.toneTag}` : ''
  }).catch(() => {})

  const place = () => {
    if (!host.isConnected) return
    const r = anchor.getBoundingClientRect()
    const h = host.offsetHeight || 380
    let top = r.bottom + 8
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8)
    const left = Math.min(window.innerWidth - 388, Math.max(8, r.left - 40))
    host.style.left = `${left}px`
    host.style.top = `${top}px`
  }
  // 挂到 body，避免被后续推文卡片或滚动容器裁剪/遮挡
  document.body.appendChild(host)
  place()
  requestAnimationFrame(place)
  window.addEventListener('scroll', place, true)
  window.addEventListener('resize', place)
  removePosListeners = () => {
    window.removeEventListener('scroll', place, true)
    window.removeEventListener('resize', place)
  }
  run()
  return { close }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}
