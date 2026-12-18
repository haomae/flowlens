// 关注关系悬浮窗（x.com 页面右下角）
// 独立 Shadow DOM 面板，展示互关 / 单向关注 / 被取关 / 待回关蓝V，并提供重新扫描与回关开关。
// 数据全部来自本地存储；扫描由后台直连 GraphQL 完成。

import {
  RELATIONS_KEY, RELATIONS_UI_KEY, SCAN_STALE_MS, RelationsState, DEFAULT_RELATIONS,
  getRelationsState, saveRelationsState,
} from '../shared/relations'
import {
  FOLLOWBACK_KEY, FollowBackSettings, DEFAULT_FOLLOWBACK, getFollowBackSettings, saveFollowBackSettings,
} from '../shared/followback'
import { addDockPill, removeDockPill, createDockPill } from './dock'

const HOST_ID = 'xair-relations-root'

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
.root{position:fixed;right:350px;bottom:96px;z-index:2147483000;
  font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  color:#0f172a;-webkit-font-smoothing:antialiased}
button{font:inherit;color:inherit;background:none;border:none;cursor:pointer}
.pill{display:flex;align-items:center;gap:8px;padding:9px 14px;border-radius:999px;
  background:#fff;border:1px solid #e6ebf3;box-shadow:0 8px 28px rgba(15,23,42,.14);
  transition:transform .18s ease,box-shadow .18s ease}
.pill:hover{transform:translateY(-1px);box-shadow:0 12px 32px rgba(15,23,42,.18)}
.pill .dot{width:7px;height:7px;border-radius:50%;background:#10a37f;box-shadow:0 0 0 3px rgba(16,163,127,.14)}
.pill .num{font-weight:650;font-variant-numeric:tabular-nums}
.pill .lbl{font-size:12px;color:#64748b}

.card{width:300px;background:#fff;border:1px solid #e6ebf3;border-radius:18px;overflow:hidden;
  box-shadow:0 18px 48px rgba(15,23,42,.18),0 2px 6px rgba(15,23,42,.04)}
.hd{display:flex;align-items:center;gap:8px;padding:14px 14px 10px;cursor:grab;user-select:none}
.hd:active{cursor:grabbing}
.hd .dot{width:7px;height:7px;border-radius:50%;background:#10a37f;box-shadow:0 0 0 3px rgba(16,163,127,.14);flex:none}
.hd .dot.off{background:#cbd5e1;box-shadow:0 0 0 3px rgba(148,163,184,.16)}
.hd .dot.busy{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.16);animation:pulse 1.1s ease-in-out infinite}
@keyframes pulse{50%{opacity:.35}}
.hd .t{font-weight:650;font-size:13.5px;letter-spacing:.01em}
.hd .s{font-size:11px;color:#94a3b8}
.hd .acts{margin-left:auto;display:flex;gap:2px}
.ibtn{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;color:#64748b;
  transition:background .15s,color .15s}
.ibtn:hover{background:#f1f5f9;color:#0f172a}
.ibtn svg{width:15px;height:15px}
.spin{animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}

.hero{padding:6px 14px 0}
.hero .row{display:grid;grid-template-columns:1fr auto 1fr;align-items:end;gap:6px}
.hero .side{text-align:center;padding-bottom:3px}
.hero .side .v{font-size:19px;font-weight:660;line-height:1.1;font-variant-numeric:tabular-nums;color:#0f172a}
.hero .side .k{font-size:10.5px;color:#94a3b8;margin-top:3px}
.hero .mid{text-align:center;padding:0 10px}
.hero .mid .numline{display:flex;align-items:center;justify-content:center;gap:6px}
.hero .mid .big{font-size:36px;font-weight:680;line-height:1.05;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.hero .mid .k{font-size:10.5px;color:#94a3b8;margin-top:3px}
.hero .delta{font-size:11px;font-weight:600;padding:2px 6px;border-radius:999px}
.delta.up{color:#0b7a5f;background:#e6f7f1}
.delta.down{color:#b91c1c;background:#feecec}
.delta.flat{color:#64748b;background:#f1f5f9}
.hero .note{text-align:center;font-size:10.5px;color:#b6bfcc;margin-top:6px;font-variant-numeric:tabular-nums}

.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:12px 14px 0}
.tile{background:#f8fafc;border:1px solid #eef2f7;border-radius:12px;padding:9px 10px;text-align:left;
  transition:background .15s,border-color .15s,transform .15s}
.tile:hover{background:#f1f5f9;border-color:#e2e8f0;transform:translateY(-1px)}
.tile .v{font-size:16px;font-weight:660;font-variant-numeric:tabular-nums;line-height:1.2}
.tile .k{font-size:10.5px;color:#8a94a6;margin-top:2px;white-space:nowrap;display:flex;align-items:center;gap:3px}
.tile .k::after{content:"›";color:#c3ccda;font-size:11px}
.tile.amber .v{color:#b45309}
.tile.rose .v{color:#e11d48}
.tile.green .v{color:#0b7a5f}

.sect{padding:12px 14px 0}.sect .st{display:flex;align-items:center;gap:6px;font-size:11px;color:#8a94a6;margin-bottom:6px}
.sect .st b{color:#475569;font-size:11.5px;font-weight:600}
.sect .more{margin-left:auto;color:#2563eb;font-size:11px}
.ulist{border:1px solid #eef2f7;border-radius:12px;overflow:hidden;background:#fff}
.u{display:flex;align-items:center;gap:8px;padding:7px 9px;border-bottom:1px solid #f4f7fb;text-decoration:none;color:inherit}
.u:last-child{border-bottom:none}
.u:hover{background:#f8fafc}
.u .av{width:20px;height:20px;border-radius:50%;background:#eef2f7;flex:none;object-fit:cover}
.u .n{flex:1;min-width:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.u .n em{font-style:normal;color:#94a3b8;font-size:11px}
.u .ago{font-size:10.5px;color:#b6bfcc;flex:none}

.monitor{display:flex;align-items:center;gap:6px;margin:10px 14px 0;padding:7px 10px;
  background:#f8fafc;border:1px solid #eef2f7;border-radius:10px;font-size:10.5px;color:#8a94a6}
.monitor .mdot{width:6px;height:6px;border-radius:50%;background:#cbd5e1;flex:none}
.monitor .mdot.on{background:#10a37f;box-shadow:0 0 0 3px rgba(16,163,127,.14)}
.monitor .mtxt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.monitor .sw{width:28px;height:16px}
.monitor .sw::after{width:12px;height:12px}
.monitor .sw.on::after{transform:translateX(12px)}

.ft{display:flex;align-items:center;gap:8px;padding:11px 14px 13px;margin-top:12px;
  border-top:1px solid #f1f5f9;background:#fcfdff}
.ft .when{font-size:10.5px;color:#94a3b8;font-variant-numeric:tabular-nums}
.ft .right{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:11px;color:#64748b}
.btn{padding:5px 10px;border-radius:8px;background:#0f172a;color:#fff;font-size:11.5px;font-weight:600}
.btn:hover{background:#1e293b}
.btn[disabled]{opacity:.5;cursor:default}
.sw{position:relative;width:32px;height:18px;border-radius:999px;background:#dbe3ee;transition:background .18s;flex:none}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;
  box-shadow:0 1px 3px rgba(15,23,42,.2);transition:transform .18s}
.sw.on{background:#10a37f}
.sw.on::after{transform:translateX(14px)}
.err{font-size:11px;color:#e11d48;padding:8px 14px 0;line-height:1.5}
.empty{padding:16px 14px;font-size:11.5px;color:#94a3b8;line-height:1.6}
`

let host: HTMLDivElement | null = null
let root: ShadowRoot | null = null
let mountEl: HTMLElement | null = null
let dockPill: HTMLElement | null = null
let state: RelationsState = { ...DEFAULT_RELATIONS }
let fb: FollowBackSettings = { ...DEFAULT_FOLLOWBACK }
let collapsed = true
let showAllUnfollowed = false
/** 拖拽后的固定坐标（为空则用默认右下位置） */
let pos: { left?: number; top?: number } = {}

const rootStyle = () => Number.isFinite(pos.left) && Number.isFinite(pos.top)
  ? `left:${pos.left}px;top:${pos.top}px;right:auto;bottom:auto`
  : ''

// 实时监控状态文案（含下次对比倒计时），每秒刷新
function monitorText(): string {
  const base = `实时监控 · 每 ${state.intervalMin} 分钟自动对比`
  const nextAt = state.lastScanAt ? state.lastScanAt + Math.max(1, state.intervalMin) * 60_000 : 0
  const left = nextAt - Date.now()
  const cd = left > 0
    ? `，下次 ${new Date(nextAt).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)}（剩 ${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}）`
    : '，等待对比'
  const chg = state.lastChangeAt ? ` · 上次变化 ${ago(state.lastChangeAt)}` : ''
  return base + cd + chg
}

// 最小化胶囊：统一停靠到右上角，和流速榜小胶囊排成一列
function syncDockPill(): void {
  if (!collapsed) {
    if (dockPill) removeDockPill(dockPill)
    return
  }
  if (!dockPill) {
    dockPill = createDockPill({
      dot: '#10a37f',
      label: '互关 —',
      onClick: () => { collapsed = false; persistUi(); render() },
    })
  }
  const label = dockPill.lastElementChild as HTMLElement | null
  if (label) label.textContent = `互关 ${state.stats ? fmt(state.stats.mutual) : '—'}`
  addDockPill(dockPill, 1)
}

const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
const fmt = (n: number) => n >= 10000 ? `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万` : String(n)

function ago(ts: number): string {
  if (!ts) return '—'
  const d = Date.now() - ts
  if (d < 60_000) return '刚刚'
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`
  return `${Math.floor(d / 86400_000)} 天前`
}

function when(ts: number): string {
  if (!ts) return '尚未扫描'
  const d = new Date(ts)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const ICON_REFRESH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`
const ICON_MINUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>`

function rowHtml(u: { screenName: string; name: string; at: number }): string {
  return `<a class="u" href="https://x.com/${esc(u.screenName)}" target="_blank" rel="noreferrer">
    <span class="av"></span>
    <span class="n">@${esc(u.screenName)}${u.name ? ` <em>${esc(u.name)}</em>` : ''}</span>
    <span class="ago">${ago(u.at)}</span>
  </a>`
}

function render(): void {
  if (!root || !mountEl) return
  const s = state.stats
  const scanning = state.scanning
  const unfollowed = state.unfollowed
  const list = showAllUnfollowed ? unfollowed.slice(0, 20) : unfollowed.slice(0, 3)

  if (collapsed) {
    mountEl.innerHTML = ''
    syncDockPill()
    return
  }
  syncDockPill()

  const delta = s?.mutualDelta ?? 0
  const deltaCls = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'
  const deltaTxt = delta > 0 ? `+${delta}` : delta < 0 ? String(delta) : '持平'
  const base = s ? ((s.scanned && s.scanned < s.following) ? s.scanned : s.following) : 0
  const rate = s && base ? Math.round((s.mutual / base) * 100) : 0

  mountEl.innerHTML = `<div class="root" style="${rootStyle()}"><div class="card">
    <div class="hd">
      <span class="dot ${scanning ? 'busy' : (s ? '' : 'off')}"></span>
      <div>
        <div class="t">关注关系</div>
        <div class="s">${scanning ? `正在扫描关注列表${state.scanProgress ? ` · 已扫 ${fmt(state.scanProgress)} 人` : ''}…` : (s ? `互关率 ${rate}%` : '点右下角刷新开始扫描')}</div>
      </div>
      <div class="acts">
        <button class="ibtn ${scanning ? 'spin' : ''}" data-act="scan" title="重新扫描">${ICON_REFRESH}</button>
        <button class="ibtn" data-act="collapse" title="收起">${ICON_MINUS}</button>
      </div>
    </div>

    ${s ? `
    <div class="hero">
      <div class="row">
        <div class="side"><div class="v">${fmt(s.followers || 0)}</div><div class="k">粉丝</div></div>
        <div class="mid">
          <div class="numline"><span class="big">${fmt(s.mutual)}</span><span class="delta ${deltaCls}">${deltaTxt}</span></div>
          <div class="k">互关</div>
        </div>
        <div class="side"><div class="v">${fmt(s.following)}</div><div class="k">我的关注</div></div>
      </div>
      ${s.scanned && s.scanned < s.following ? `<div class="note">已扫描 ${fmt(s.scanned)} / ${fmt(s.following)}</div>` : ''}
    </div>
    <div class="grid">
      <button class="tile amber" data-act="open" data-focus="oneway" title="在选项页查看单向关注"><div class="v">${fmt(s.oneWay)}</div><div class="k">单向关注</div></button>
      <button class="tile rose" data-act="open" data-focus="unfollowed" title="在选项页查看被取关"><div class="v">${fmt(unfollowed.length)}</div><div class="k">被取关</div></button>
      <button class="tile green" data-act="open" data-focus="blue" title="在选项页查看待回关蓝V"><div class="v">${fmt(fb.lastFound || 0)}</div><div class="k">待回关蓝V</div></button>
    </div>` : `<div class="empty">还没有扫描记录。点击下方「立即扫描」，读取你的关注列表并统计互关 / 单向 / 被取关。</div>`}

    <div class="monitor">
      <span class="mdot on"></span>
      <span class="mtxt">${monitorText()}</span>
    </div>

    ${list.length ? `<div class="sect">
      <div class="st"><b>最近被取关</b>${unfollowed.length > 3 ? `<button class="more" data-act="more">${showAllUnfollowed ? '收起' : '全部 ' + unfollowed.length}</button>` : ''}</div>
      <div class="ulist">${list.map(rowHtml).join('')}</div>
    </div>` : ''}

    ${state.error ? `<div class="err">${esc(state.error)}</div>` : ''}

    <div class="ft">
      <span class="when">${when(state.lastScanAt)}</span>
      <div class="right">
        <button class="sw ${fb.enabled ? 'on' : ''}" data-act="fb" title="自动回关蓝V"></button>
        <span>回关蓝V</span>
        <button class="btn" data-act="scan" ${scanning ? 'disabled' : ''}>${scanning ? '扫描中' : '立即扫描'}</button>
      </div>
    </div>
  </div></div>`
}

async function refresh(): Promise<void> {
  try {
    state = await getRelationsState()
    fb = await getFollowBackSettings()
  } catch { /* 读取失败时保留旧数据，面板仍然渲染 */ }
  render()
}

async function doScan(force = true): Promise<void> {
  if (state.scanning) return
  state = { ...state, scanning: true }
  render()
  try {
    await Promise.race([
      chrome.runtime.sendMessage({ type: 'RELATIONS_SCAN', force }),
      new Promise((r) => window.setTimeout(r, 60_000)),
    ])
  } catch { /* 后台可能正在重启，忽略 */ }
  await refresh()
  // 扫描结果通过 storage 变更回来，这里补一次延时刷新兜底
  window.setTimeout(() => { refresh() }, 1500)
}

async function toggleFollowBack(): Promise<void> {
  const next = !fb.enabled
  fb = await saveFollowBackSettings({ enabled: next })
  render()
  if (next) {
    try { await chrome.runtime.sendMessage({ type: 'FOLLOWBACK_RUN_NOW', manual: true }) } catch { /* noop */ }
  }
}

function onClick(e: Event): void {
  const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null
  if (!el) return
  const act = el.dataset.act
  if (act === 'expand') { collapsed = false; persistUi(); render() }
  else if (act === 'collapse') { collapsed = true; persistUi(); render() }
  else if (act === 'scan') { doScan() }
  else if (act === 'more') { showAllUnfollowed = !showAllUnfollowed; render() }
  else if (act === 'fb') { toggleFollowBack() }
  else if (act === 'open') {
    // 跳到选项页对应模块查看明细
    const focus = el.dataset.focus || ''
    try { window.open(chrome.runtime.getURL(`src/options/index.html?focus=${focus}#account`), '_blank') } catch { /* noop */ }
  }
}

function persistUi(): void {
  chrome.storage.local.set({ [RELATIONS_UI_KEY]: { collapsed, left: pos.left, top: pos.top } }).catch(() => {})
}

// 拖动标题移动面板；位置记忆在本地
function setupDrag(): void {
  if (!root) return
  let dragging = false
  let startX = 0, startY = 0, originLeft = 0, originTop = 0
  root.addEventListener('pointerdown', (ev) => {
    const e = ev as PointerEvent
    const target = e.target as HTMLElement
    if (!target.closest('.hd') || target.closest('.ibtn')) return
    const el = root?.querySelector('.root') as HTMLElement | null
    if (!el) return
    const rect = el.getBoundingClientRect()
    dragging = true
    startX = e.clientX
    startY = e.clientY
    originLeft = rect.left
    originTop = rect.top
    el.setPointerCapture?.(e.pointerId)
    e.preventDefault()
  })
  root.addEventListener('pointermove', (ev) => {
    if (!dragging) return
    const e = ev as PointerEvent
    const el = root?.querySelector('.root') as HTMLElement | null
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, originLeft + e.clientX - startX))
    const top = Math.max(8, Math.min(window.innerHeight - h - 8, originTop + e.clientY - startY))
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.right = 'auto'
    el.style.bottom = 'auto'
    pos = { left, top }
  })
  const end = () => {
    if (!dragging) return
    dragging = false
    persistUi()
  }
  root.addEventListener('pointerup', end)
  root.addEventListener('pointercancel', end)
}

export function initRelationsPanel(): void {
  if (document.getElementById(HOST_ID)) return
  host = document.createElement('div')
  host.id = HOST_ID
  document.documentElement.appendChild(host)
  root = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CSS
  root.appendChild(style)
  // 独立挂载点：render 只替换这里的内容，样式节点不会被冲掉
  const mount = document.createElement('div')
  root.appendChild(mount)
  mountEl = mount
  root.addEventListener('click', onClick)
  setupDrag()
  render()

  refresh()
    .then(() => {
      // 首次使用或数据过期（>10 分钟）时自动静默扫描一次
      if (!state.lastScanAt || Date.now() - state.lastScanAt > 10 * 60_000) doScan(false)
    })
    .catch(() => {})

  chrome.storage.local.get(RELATIONS_UI_KEY).then((r) => {
    const ui = r?.[RELATIONS_UI_KEY] || {}
    collapsed = ui.collapsed !== false
    if (Number.isFinite(ui.left) && Number.isFinite(ui.top)) pos = { left: ui.left, top: ui.top }
    render()
  }).catch(() => render())

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes[RELATIONS_KEY]) { state = { ...DEFAULT_RELATIONS, ...(changes[RELATIONS_KEY].newValue || {}) }; render() }
    if (changes[FOLLOWBACK_KEY]) { fb = { ...DEFAULT_FOLLOWBACK, ...(changes[FOLLOWBACK_KEY].newValue || {}) }; render() }
  })

  // 每秒巡检：刷新实时监控倒计时，并复位卡死的扫描状态
  window.setInterval(() => {
    if (state.scanning && state.scanStartedAt && Date.now() - state.scanStartedAt > SCAN_STALE_MS) {
      saveRelationsState({ scanning: false, scanStartedAt: 0, error: '扫描超时已复位，请重新扫描' })
        .then((next) => { state = next; render() })
        .catch(() => {})
      return
    }
    if (collapsed) return
    const txt = mountEl?.querySelector('.mtxt')
    if (txt) txt.textContent = monitorText()
  }, 1000)
}
