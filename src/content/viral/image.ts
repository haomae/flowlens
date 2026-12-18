// 图片增强：照片查看器缩放/平移 + 长图阅读浮层
import { ViralSettings } from '../../shared/viral'

interface ViewState { scale: number; tx: number; ty: number; dragging: boolean; startX: number; startY: number; originTx: number; originTy: number }

export function setupImageTools(getSettings: () => ViralSettings) {
  const states = new WeakMap<HTMLElement, ViewState>()

  // 新版 X 图片查看器：[role="dialog"] 内放大的 <img>（pbs.twimg.com/media）；
  // 旧版是 div[data-testid="swipe-to-dismiss"] 内的背景图 div。两种都兼容。
  const findVisual = (target: EventTarget | null): HTMLElement | null => {
    const t = target as HTMLElement | null
    const scope = t?.closest?.('[role="dialog"]') ?? t?.closest?.('div[data-testid="swipe-to-dismiss"]')
    if (!scope) return null
    const bg = scope.querySelector<HTMLElement>('div[style*="background-image"]')
    if (bg) return bg
    const imgs = Array.from(scope.querySelectorAll<HTMLImageElement>('img[src*="pbs.twimg.com/media"]'))
    if (!imgs.length) return null
    return imgs.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0]
  }

  const apply = (visual: HTMLElement) => {
    const st = states.get(visual)
    if (!st) return
    visual.style.transform = `translate(${st.tx}px, ${st.ty}px) scale(${st.scale})`
    visual.style.transformOrigin = 'center center'
    visual.style.transition = 'none'
    visual.style.cursor = st.scale > 1 ? (st.dragging ? 'grabbing' : 'grab') : 'zoom-in'
  }

  const getState = (visual: HTMLElement): ViewState => {
    let st = states.get(visual)
    if (!st) {
      st = { scale: 1, tx: 0, ty: 0, dragging: false, startX: 0, startY: 0, originTx: 0, originTy: 0 }
      states.set(visual, st)
    }
    return st
  }

  document.addEventListener('wheel', (e) => {
    if (!getSettings().imageViewer) return
    const visual = findVisual(e.target)
    if (!visual) return
    if (!(e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0)) return
    e.preventDefault()
    const st = getState(visual)
    const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14
    st.scale = Math.max(1, Math.min(8, st.scale * factor))
    if (st.scale === 1) { st.tx = 0; st.ty = 0 }
    apply(visual)
  }, { passive: false, capture: true })

  document.addEventListener('dblclick', (e) => {
    if (!getSettings().imageViewer) return
    const visual = findVisual(e.target)
    if (!visual) return
    e.preventDefault()
    const st = getState(visual)
    if (st.scale > 1) { st.scale = 1; st.tx = 0; st.ty = 0 } else { st.scale = 2.5 }
    apply(visual)
  }, { capture: true })

  document.addEventListener('pointerdown', (e) => {
    if (!getSettings().imageViewer) return
    const visual = findVisual(e.target)
    if (!visual) return
    const st = getState(visual)
    if (st.scale <= 1) return
    st.dragging = true
    st.startX = e.clientX
    st.startY = e.clientY
    st.originTx = st.tx
    st.originTy = st.ty
    apply(visual)
  }, { capture: true })

  document.addEventListener('pointermove', (e) => {
    const visual = findVisual(e.target)
    if (!visual) return
    const st = states.get(visual)
    if (!st || !st.dragging) return
    st.tx = st.originTx + (e.clientX - st.startX)
    st.ty = st.originTy + (e.clientY - st.startY)
    apply(visual)
  }, { capture: true })

  document.addEventListener('pointerup', () => {
    const selector = '[role="dialog"] img[src*="pbs.twimg.com/media"], div[data-testid="swipe-to-dismiss"] div[style*="background-image"]'
    document.querySelectorAll<HTMLElement>(selector).forEach((visual) => {
      const st = states.get(visual)
      if (st?.dragging) { st.dragging = false; apply(visual) }
    })
  }, { capture: true })

  // 长图检测：时间线照片按自然比例标记，点击时用浮层纵向阅读
  document.addEventListener('click', (e) => {
    if (!getSettings().longImageViewer) return
    const t = e.target as HTMLElement | null
    // 新版 X：照片是 article 内 a[href*="/photo/"] 包裹的 img[src*="pbs.twimg.com/media"]
    const anchor = t?.closest?.('a[href*="/photo/"], [data-testid="tweetPhoto"]') as HTMLElement | null
    const img = (anchor?.querySelector<HTMLImageElement>('img[src*="pbs.twimg.com/media"]')
      ?? (t?.closest?.('img[src*="pbs.twimg.com/media"]') as HTMLImageElement | null))
    if (!img || !img.dataset.xenvLong) return
    e.preventDefault()
    e.stopPropagation()
    openLongImage(img.src)
  }, true)
}

export function scanLongImages() {
  document.querySelectorAll<HTMLImageElement>('article img[src*="pbs.twimg.com/media"], [data-testid="tweetPhoto"] img').forEach((img) => {
    if (img.dataset.xenvLongScan || !img.src) return
    img.dataset.xenvLongScan = '1'
    const probe = new Image()
    probe.onload = () => {
      if (probe.naturalWidth > 0 && probe.naturalHeight / probe.naturalWidth > 3) {
        img.dataset.xenvLong = '1'
      }
    }
    probe.src = img.src
  })
}

function openLongImage(src: string) {
  const big = src.replace(/([?&]name=)\w+/, '$1large').replace(/&name=\w+/, '')
  const root = document.createElement('div')
  root.className = 'xenv-liv'
  root.innerHTML = `
    <div class="xenv-liv-hint">长图阅读 · 滚动查看 · Esc 关闭</div>
    <button class="xenv-liv-close" aria-label="关闭">✕</button>
    <img src="${escapeAttr(big)}" alt="">
  `
  const close = () => {
    root.remove()
    document.removeEventListener('keydown', onKey)
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
  root.querySelector('.xenv-liv-close')!.addEventListener('click', close)
  root.addEventListener('click', (e) => { if (e.target === root) close() })
  document.addEventListener('keydown', onKey)
  document.body.appendChild(root)
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}
