// 最小化小胶囊停靠区：固定在右上角，可整体拖动，多个胶囊自动左右/上下排成一列。
// 各悬浮组件最小化时把自己的胶囊挂进来，展开时移除。位置记忆在本地。

const DOCK_ID = 'xair-dock'
const POS_KEY = 'xairDockPos'

let dock: HTMLDivElement | null = null

function ensureDock(): HTMLDivElement {
  if (dock && dock.isConnected) return dock
  const el = document.createElement('div')
  el.id = DOCK_ID
  el.style.cssText = [
    'position:fixed', 'top:16px', 'right:20px', 'z-index:2147483600',
    'display:flex', 'flex-direction:row', 'align-items:center', 'gap:8px',
    'pointer-events:auto', 'user-select:none',
  ].join(';')
  document.documentElement.appendChild(el)
  chrome.storage.local.get(POS_KEY).then((r) => {
    const p = r?.[POS_KEY]
    if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) {
      el.style.left = `${p.left}px`
      el.style.top = `${p.top}px`
      el.style.right = 'auto'
    }
  }).catch(() => {})
  setupDrag(el)
  dock = el
  return el
}

function setupDrag(el: HTMLDivElement): void {
  let dragging = false
  let moved = false
  let sx = 0, sy = 0, ox = 0, oy = 0
  const onMove = (ev: PointerEvent) => {
    if (!dragging) return
    const dx = ev.clientX - sx
    const dy = ev.clientY - sy
    if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return
    moved = true
    const w = el.offsetWidth, h = el.offsetHeight
    const left = Math.max(6, Math.min(window.innerWidth - w - 6, ox + dx))
    const top = Math.max(6, Math.min(window.innerHeight - h - 6, oy + dy))
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.right = 'auto'
  }
  const onUp = () => {
    if (!dragging) return
    dragging = false
    document.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerup', onUp)
    if (!moved) return
    chrome.storage.local.set({ [POS_KEY]: { left: el.offsetLeft, top: el.offsetTop } }).catch(() => {})
    // 拖动后拦截这一次点击，避免误触开展开
    const blocker = (e: Event) => { e.stopPropagation(); e.preventDefault() }
    document.addEventListener('click', blocker, { capture: true, once: true })
    window.setTimeout(() => document.removeEventListener('click', blocker, { capture: true }), 0)
  }
  el.addEventListener('pointerdown', (ev) => {
    const e = ev as PointerEvent
    const target = e.target as HTMLElement
    if (!target.closest('[data-dock-pill]') && target !== el) return
    dragging = true
    moved = false
    sx = e.clientX; sy = e.clientY
    const rect = el.getBoundingClientRect()
    ox = rect.left; oy = rect.top
    // 不用 setPointerCapture：否则 click 会被重定向到容器，胶囊点不开
    document.addEventListener('pointermove', onMove)
    document.addEventListener('pointerup', onUp)
  })
}

/** 挂一个最小化胶囊到右上角停靠区（多个自动左右排成一排，按 order 从左到右） */
export function addDockPill(pill: HTMLElement, order = 99): void {
  pill.dataset.dockPill = '1'
  pill.dataset.dockOrder = String(order)
  const el = ensureDock()
  el.style.display = 'flex'
  if (pill.parentElement !== el) {
    // 按 order 插入，保证两个胶囊位置稳定（关注关系在左、流速榜在右）
    const next = [...el.children].find((c) => Number((c as HTMLElement).dataset.dockOrder || 99) > order)
    el.insertBefore(pill, next || null)
  }
}

/** 移除胶囊；全部移除后隐藏停靠区（位置仍保留） */
export function removeDockPill(pill: HTMLElement): void {
  pill.remove()
  if (dock && dock.childElementCount === 0) dock.style.display = 'none'
}

/** 生成一个统一样式的最小化胶囊按钮 */
export function createDockPill(opts: {
  dot?: string
  label: string
  onClick: () => void
}): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.style.cssText = [
    'display:inline-flex', 'align-items:center', 'gap:7px',
    'padding:9px 14px', 'border-radius:999px',
    'background:#fff', 'border:1px solid #e6ebf3',
    'box-shadow:0 8px 24px rgba(15,23,42,.14)',
    'font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
    'color:#0f172a', 'cursor:pointer', 'white-space:nowrap',
    'transition:transform .18s ease,box-shadow .18s ease',
  ].join(';')
  if (opts.dot) {
    const dot = document.createElement('span')
    dot.style.cssText = `width:7px;height:7px;border-radius:50%;background:${opts.dot};flex:none;box-shadow:0 0 0 3px ${opts.dot}22`
    btn.appendChild(dot)
  }
  const text = document.createElement('span')
  text.textContent = opts.label
  btn.appendChild(text)
  btn.addEventListener('mouseenter', () => { btn.style.transform = 'translateY(-1px)'; btn.style.boxShadow = '0 12px 28px rgba(15,23,42,.18)' })
  btn.addEventListener('mouseleave', () => { btn.style.transform = ''; btn.style.boxShadow = '0 8px 24px rgba(15,23,42,.14)' })
  btn.addEventListener('click', () => opts.onClick())
  return btn
}
