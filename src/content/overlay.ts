// 采集过程中的悬浮监控窗：在目标页面右下角显示当前平台/阶段/进度/条目数。
// 只用内联样式 + 最高层级，避免被目标站点 CSS 影响；pointer-events:none 不挡操作。

let panel: HTMLDivElement | null = null
let closeTimer: number | undefined

function ensurePanel(): HTMLDivElement {
  if (panel && panel.isConnected) return panel
  const el = document.createElement('div')
  el.id = 'xair-collect-overlay'
  el.style.cssText = [
    'position:fixed',
    'right:16px',
    'bottom:16px',
    'z-index:2147483000',
    'width:280px',
    'box-sizing:border-box',
    'padding:12px 14px',
    'background:#ffffff',
    'border:1px solid #dbe7f6',
    'border-radius:14px',
    'box-shadow:0 12px 32px rgba(15,23,42,.18)',
    'font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif',
    'color:#0f172a',
    'pointer-events:none',
  ].join(';')
  document.documentElement.appendChild(el)
  panel = el
  return el
}

export interface OverlayState {
  title: string      // 主标题：平台 · 第 x/y 页
  sub: string        // 副标题：当前动作 / 累计条数
  pct?: number       // 0-100
  done?: boolean     // 完成态：绿色 + 稍后自动消失
}

export function overlayShow(state: OverlayState): void {
  if (closeTimer) { window.clearTimeout(closeTimer); closeTimer = undefined }
  const el = ensurePanel()
  const color = state.done ? '#16a34a' : '#2563eb'
  const pct = Math.max(0, Math.min(100, Number(state.pct ?? 8)))
  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
      <span style="width:8px;height:8px;border-radius:50%;background:${color};box-shadow:0 0 0 3px ${state.done ? 'rgba(22,163,74,.15)' : 'rgba(37,99,235,.15)'};flex:none"></span>
      <b style="font-size:12px;letter-spacing:.01em">FlowLens · 灵感采集</b>
    </div>
    <div style="font-weight:600;margin-bottom:2px">${state.title}</div>
    <div style="color:#64748b;margin-bottom:8px">${state.sub}</div>
    <div style="height:5px;border-radius:999px;background:#eef2f8;overflow:hidden">
      <div style="height:100%;width:${pct}%;background:${color};border-radius:999px;transition:width .3s ease"></div>
    </div>`
}

export function overlayClose(delayMs = 2000): void {
  if (closeTimer) window.clearTimeout(closeTimer)
  closeTimer = window.setTimeout(() => {
    panel?.remove()
    panel = null
    closeTimer = undefined
  }, delayMs)
}
