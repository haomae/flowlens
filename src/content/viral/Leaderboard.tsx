// 流速榜：原生 DOM 渲染（避免 Shadow DOM + 组件库在 x.com 上的兼容问题）
import { ViralSettings, VIRAL_POS_KEY, VIRAL_SIZE_KEY, formatCompact, TIER_ICON, COLUMN_LABEL, ViralColumnId } from '../../shared/viral'
import { addDockPill, removeDockPill, createDockPill } from '../dock'

export interface LbRow {
  id: string
  velocity: number
  views: number
  handle: string
  text: string
  tier: 'green' | 'orange' | 'red'
  score: number
  lang?: string
}

export interface LbProps {
  settings: ViralSettings
  rows: LbRow[]
  diag?: { articles: number; candidates: number; errors: number; firstError?: string; storeSize?: number }
  onJump: (id: string) => void
  onClose: () => void
  onToggleHot: (on: boolean) => void
  onChange: (patch: Partial<ViralSettings>) => void
  onOpenSettings: () => void
  onRefresh: () => void
}

export interface LeaderboardMount {
  render: (props: LbProps) => void
  unmount: () => void
}

const PLUGIN_NAME = (() => {
  try { return chrome.runtime.getManifest().name || 'FlowLens' } catch { return 'FlowLens' }
})()
const TIER_NAME: Record<LbRow['tier'], string> = { green: '平稳', orange: '起量', red: '爆款' }

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

export function createLeaderboardMount(): LeaderboardMount {
  // 清理旧脚本实例残留的榜单，避免重复悬浮窗
  document.querySelectorAll('.xenv-lb').forEach((n) => n.remove())
  const el = document.createElement('div')
  el.className = 'xenv-lb'
  el.id = 'xenv-lb-root'
  el.innerHTML = `
    <div class="xenv-lb-head">
      <span class="xenv-lb-grip" aria-hidden="true">⠿</span>
      <div class="xenv-lb-headtext">
        <span class="xenv-lb-title">🔥 爆款流速榜</span>
        <span class="xenv-lb-sub">${esc(PLUGIN_NAME)} · 浏览量/小时</span>
      </div>
      <button class="xenv-lb-hot-btn" type="button">仅看热帖</button>
      <button class="xenv-lb-head-btn" data-act="settings" type="button" title="榜单设置">⚙</button>
      <button class="xenv-lb-head-btn" data-act="min" type="button" title="最小化">–</button>
      <button class="xenv-lb-head-btn" data-act="close" type="button" title="关闭">✕</button>
    </div>
    <ul class="xenv-lb-list"></ul>
    <div class="xenv-lb-settings" hidden></div>
    <div class="xenv-lb-foot">
      <span class="xenv-lb-count"></span>
      <span class="xenv-lb-foot-hint">拖动标题可移动 · 双击复位</span>
    </div>
    <div class="xenv-lb-resize" title="拖动调整高度 · 双击复位"></div>
  `
  document.querySelectorAll('#xenv-lb-root').forEach((n) => n.remove())
  document.body.appendChild(el)

  const head = el.querySelector('.xenv-lb-head') as HTMLElement
  const list = el.querySelector('.xenv-lb-list') as HTMLElement
  const settingsEl = el.querySelector('.xenv-lb-settings') as HTMLElement
  const hotBtn = el.querySelector('.xenv-lb-hot-btn') as HTMLButtonElement
  const countEl = el.querySelector('.xenv-lb-count') as HTMLElement
  let current: LbProps | null = null
  let lastSig = ''

  // ---------- 位置与拖拽 ----------
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
  const defaultPos = () => {
    el.style.left = 'auto'
    el.style.top = 'auto'
    el.style.right = '20px'
    el.style.bottom = '96px'
  }
  const savePos = () => {
    chrome.storage.local.set({ [VIRAL_POS_KEY]: { left: el.offsetLeft, top: el.offsetTop } }).catch(() => {})
  }
  const applyPos = (left?: number, top?: number) => {
    if (Number.isFinite(left) && Number.isFinite(top)) {
      el.style.left = `${left}px`
      el.style.top = `${top}px`
      el.style.right = 'auto'
      el.style.bottom = 'auto'
    } else {
      defaultPos()
    }
  }
  // 视口变化（开侧边栏、缩放窗口）后，把保存的位置拉回可视区域，避免面板“消失”
  const keepInView = () => {
    if (el.style.left === 'auto') return
    const viewportW = window.innerWidth
    const viewportH = window.innerHeight
    const rect = el.getBoundingClientRect()
    const offscreen = rect.right < 40 || rect.left > viewportW - 40 || rect.bottom < 40 || rect.top > viewportH - 40
    if (offscreen) { defaultPos(); return }
    const left = clamp(rect.left, 8, Math.max(8, viewportW - el.offsetWidth - 8))
    const top = clamp(rect.top, 8, Math.max(8, viewportH - 56))
    if (left !== rect.left || top !== rect.top) {
      el.style.left = `${left}px`
      el.style.top = `${top}px`
      el.style.right = 'auto'
      el.style.bottom = 'auto'
    }
  }
  applyPos()
  chrome.storage.local.get(VIRAL_POS_KEY).then((r) => {
    const p = r[VIRAL_POS_KEY]
    if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) {
      applyPos(p.left, p.top)
      requestAnimationFrame(keepInView)
    }
  }).catch(() => {})
  window.addEventListener('resize', keepInView)

  // 高度：默认更高，右下角可拖拽，双击复位（最小可缩到 160px）
  const DEFAULT_H = Math.min(Math.round(window.innerHeight * 0.72), 680)
  const MIN_H = 160
  const applyHeight = (h: number) => {
    const v = clamp(Math.round(h), MIN_H, Math.round(window.innerHeight * 0.9))
    el.style.height = `${v}px`
    el.style.maxHeight = '90vh'
  }
  applyHeight(DEFAULT_H)
  chrome.storage.local.get(VIRAL_SIZE_KEY).then((r) => {
    const h = Number(r[VIRAL_SIZE_KEY])
    if (Number.isFinite(h) && h > 0) applyHeight(h)
  }).catch(() => {})
  const resizeEl = el.querySelector('.xenv-lb-resize') as HTMLElement
  let resizing: { y: number; h: number } | null = null
  const onResizeDown = (e: PointerEvent) => {
    resizing = { y: e.clientY, h: el.offsetHeight }
    try { resizeEl.setPointerCapture(e.pointerId) } catch { /* noop */ }
    e.preventDefault()
    e.stopPropagation()
  }
  const onResizeMove = (e: PointerEvent) => {
    if (!resizing) return
    applyHeight(resizing.h + (e.clientY - resizing.y))
  }
  const onResizeUp = () => {
    if (!resizing) return
    resizing = null
    chrome.storage.local.set({ [VIRAL_SIZE_KEY]: el.offsetHeight }).catch(() => {})
  }
  resizeEl.addEventListener('pointerdown', onResizeDown)
  resizeEl.addEventListener('pointermove', onResizeMove)
  // 兜底：指针捕获失败时也能跟随拖动
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeUp)
  resizeEl.addEventListener('pointercancel', onResizeUp)
  resizeEl.addEventListener('dblclick', () => {
    applyHeight(DEFAULT_H)
    chrome.storage.local.remove(VIRAL_SIZE_KEY).catch(() => {})
  })

  let dragging = false
  let startX = 0, startY = 0, startLeft = 0, startTop = 0
  const onPointerDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    const rect = el.getBoundingClientRect()
    el.style.left = `${rect.left}px`
    el.style.top = `${rect.top}px`
    el.style.right = 'auto'
    el.style.bottom = 'auto'
    dragging = true
    startX = e.clientX
    startY = e.clientY
    startLeft = rect.left
    startTop = rect.top
    el.classList.add('is-dragging')
    e.preventDefault()
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return
    const left = clamp(startLeft + (e.clientX - startX), 4, window.innerWidth - el.offsetWidth - 4)
    const top = clamp(startTop + (e.clientY - startY), 4, window.innerHeight - 48)
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }
  const onPointerUp = () => {
    if (!dragging) return
    dragging = false
    el.classList.remove('is-dragging')
    savePos()
  }
  head.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('pointermove', onPointerMove, { passive: false })
  document.addEventListener('pointerup', onPointerUp)
  head.addEventListener('dblclick', () => { defaultPos(); chrome.storage.local.remove(VIRAL_POS_KEY).catch(() => {}) })

  hotBtn.addEventListener('click', () => {
    if (!current) return
    current.onToggleHot(!current.settings.hotOnly)
  })
  // 最小化：隐藏面板，胶囊停靠到右上角（与关注关系胶囊排成一排，可整体拖动）
  let dockPill: HTMLElement | null = null
  const restoreFromDock = () => {
    el.style.display = ''
    if (dockPill) removeDockPill(dockPill)
    current?.onChange({ leaderboardVisible: true })
  }
  const minimize = () => {
    el.style.display = 'none'
    if (!dockPill) {
      dockPill = createDockPill({ dot: '#ef4444', label: '流速榜', onClick: restoreFromDock })
    }
    addDockPill(dockPill, 2)
    current?.onChange({ leaderboardVisible: false })
  }
  el.querySelector('[data-act="min"]')!.addEventListener('click', minimize)
  // ✕ 也收成小胶囊（不再直接关闭功能）
  el.querySelector('[data-act="close"]')!.addEventListener('click', minimize)
  el.querySelector('[data-act="settings"]')!.addEventListener('click', () => {
    settingsEl.hidden = !settingsEl.hidden
    if (!settingsEl.hidden && current) renderSettings(settingsEl, current)
  })

  list.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.closest('.xenv-lb-refresh')) { current?.onRefresh(); return }
    const row = target.closest('.xenv-lb-item') as HTMLElement | null
    if (row?.dataset.id && current) current.onJump(row.dataset.id)
  })

  const renderSettings = (box: HTMLElement, props: LbProps) => {
    const s = props.settings
    box.innerHTML = `
      <div class="xenv-lb-set-title">显示条数</div>
      <div class="xenv-lb-set-row">
        <span>榜单显示</span>
        <select data-act="count">
          ${[5, 10, 15, 20].map((n) => `<option value="${n}" ${n === s.leaderboardCount ? 'selected' : ''}>前 ${n} 条</option>`).join('')}
        </select>
      </div>
      <div class="xenv-lb-set-title">显示列</div>
      <div class="xenv-lb-set-cols">
        ${s.leaderboardColumns.map((c) => `
          <label class="xenv-lb-set-col">
            <input type="checkbox" data-col="${c.id}" ${c.visible ? 'checked' : ''}>
            <span>${COLUMN_LABEL[c.id as ViralColumnId]}</span>
          </label>`).join('')}
      </div>
      <div class="xenv-lb-set-hint">设置自动保存。</div>
      <button class="xenv-lb-open-btn" type="button" data-act="open">打开完整设置</button>
      <button class="xenv-lb-open-btn" type="button" data-act="reset-pos" style="margin-top:6px">重置排行榜位置</button>
    `
    box.querySelector('[data-act="count"]')!.addEventListener('change', (e) => {
      if (!current) return
      current.onChange({ leaderboardCount: Number((e.target as HTMLSelectElement).value) })
    })
    box.querySelectorAll<HTMLInputElement>('[data-col]').forEach((input) => {
      input.addEventListener('change', () => {
        if (!current) return
        const cols = current.settings.leaderboardColumns.map((c) => c.id === input.dataset.col ? { ...c, visible: input.checked } : c)
        current.onChange({ leaderboardColumns: cols })
      })
    })
    box.querySelector('[data-act="open"]')!.addEventListener('click', () => current?.onOpenSettings())
    box.querySelector('[data-act="reset-pos"]')!.addEventListener('click', () => {
      defaultPos()
      chrome.storage.local.remove(VIRAL_POS_KEY).catch(() => {})
    })
  }

  return {
    render(props: LbProps) {
      try {
      current = props
      // 上次关闭/最小化过：保持收起为小胶囊，不自动展开
      if (props.settings.leaderboardVisible === false && (el.style.display !== 'none' || !dockPill)) {
        minimize()
      }
      // 自愈：被其它脚本/页面操作移出 DOM 时自动挂回
      if (!el.isConnected) {
        document.querySelectorAll('#xenv-lb-root').forEach((n) => { if (n !== el) n.remove() })
        document.body.appendChild(el)
      }
      keepInView()
      const s = props.settings
      hotBtn.classList.toggle('is-on', s.hotOnly)
      hotBtn.textContent = s.hotOnly ? '🔥 仅看热帖' : '仅看热帖'
      countEl.textContent = props.rows.length ? `共 ${props.rows.length} 条` : '等待数据'

      const show = (id: ViralColumnId) => (Array.isArray(s.leaderboardColumns) ? s.leaderboardColumns : []).some((c) => c.id === id && c.visible)

      // 不再按语区区分：直接按设置显示前 N 条
      const limit = Math.max(1, Number(s.leaderboardCount) || 10)
      const visibleRows = props.rows.slice(0, limit)

      if (!props.rows.length) {
        const d = props.diag
        const detail = d
          ? `当前页 ${d.articles} 条 · 可计算 ${d.candidates} 条${d.errors ? ` · 解析异常 ${d.errors}` : ''}${d.storeSize != null ? ` · 网络数据 ${d.storeSize} 条` : ''}`
          : ''
        const errLine = d?.firstError ? `原因：${d.firstError}` : ''
        const emptyKey = 'empty:' + detail + errLine
        if (lastSig !== emptyKey) {
          lastSig = emptyKey
          list.innerHTML = `
            <li class="xenv-lb-empty">
              <div class="xenv-lb-empty__icon">📈</div>
              <div class="xenv-lb-empty__title">正在采集当前页推文浏览量…</div>
              <div class="xenv-lb-empty__hint">滚动页面后会自动更新</div>
              ${detail ? `<div class="xenv-lb-empty__hint" style="opacity:.7;margin-top:6px">${esc(detail)}</div>` : ''}
              ${errLine ? `<div class="xenv-lb-empty__hint" style="opacity:.6;margin-top:4px;color:#c0363a">${esc(errLine)}</div>` : ''}
              <button class="xenv-lb-refresh" type="button">立即刷新</button>
            </li>`
        }
        return
      }

      const sig = visibleRows.map((r) => `${r.id}:${Math.round(r.velocity)}:${r.views}:${r.tier}`).join('|')
      if (sig === lastSig) return
      lastSig = sig

      list.innerHTML = visibleRows.map((r, i) => {
        const rank = show('rank') ? `<span class="xenv-lb-rank">${i + 1}</span>` : ''
        const icon = show('icon') ? `<span class="xenv-lb-icon">${TIER_ICON[r.tier]}</span>` : ''
        const handle = show('handle') && r.handle ? `<div class="xenv-lb-handle">@${esc(r.handle)}</div>` : ''
        const preview = show('preview')
          ? `<span class="xenv-lb-preview">${esc(r.text.replace(/\s+/g, ' ').trim() || r.handle || '推文')}</span>` : ''
        const views = show('views') ? `<span class="xenv-lb-chip">👁 ${formatCompact(r.views)}</span>` : ''
        const vel = show('velocity') ? `<span class="xenv-lb-vel">${formatCompact(r.velocity)}/h</span>` : ''
        return `<li class="xenv-lb-item tier-${r.tier}${i === 0 ? ' is-top' : ''}" data-id="${esc(r.id)}" data-lang="${r.lang}">
          ${rank}
          <div class="xenv-lb-main">
            <div class="xenv-lb-preview-row">${icon}${preview}</div>
            ${handle}
            <div class="xenv-lb-meta">${vel}${views}<span class="xenv-lb-tier-tag">${TIER_NAME[r.tier]}</span></div>
          </div>
        </li>`
      }).join('')

      if (!settingsEl.hidden) renderSettings(settingsEl, props)
      } catch (e) {
        console.warn('[FlowLens] 流速榜渲染异常：', e)
        try {
          list.innerHTML = '<li class="xenv-lb-empty"><div class="xenv-lb-empty__title">榜单渲染异常，请重新打开或刷新页面</div></li>'
        } catch { /* noop */ }
      }
    },
    unmount() {
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointermove', onResizeMove)
      window.removeEventListener('pointerup', onResizeUp)
      window.removeEventListener('resize', keepInView)
      if (dockPill) removeDockPill(dockPill)
      el.remove()
      current = null
    },
  }
}
