import { createRoot } from 'react-dom/client'
import { ConfigProvider } from 'antd'
import { UiProvider } from '../../shared/ui/theme'
import { ViralSettingsPanel } from '../../shared/ui/ViralSettingsPanel'

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

const STYLE_ID = 'xenv-settings-style'

const CSS = `
.xenv-set-backdrop {
  position: fixed; inset: 0; padding: 24px; background: rgba(15, 23, 42, .48);
  display: flex; align-items: center; justify-content: center;
  font-family: -apple-system, "SF Pro Text", "PingFang SC", "Segoe UI", system-ui, sans-serif;
  animation: xenvSetFade .16s ease-out;
}
@keyframes xenvSetFade { from { opacity: 0 } to { opacity: 1 } }
.xenv-set-dialog {
  width: min(1000px, 96vw); height: min(84vh, 840px);
  display: flex; flex-direction: column; overflow: hidden;
  background: #ffffff; border: 1px solid #dce8f7; border-radius: 14px;
  box-shadow: 0 24px 80px rgba(15, 23, 42, .45), 0 4px 14px rgba(15, 23, 42, .2);
}
.xenv-set-head {
  display: flex; align-items: center; gap: 12px; flex: none;
  padding: 14px 18px; background: #f6faff; border-bottom: 1px solid #eaf2fd;
}
.xenv-set-badge {
  width: 36px; height: 36px; border-radius: 9px; flex: none; background: #4a9bf5; color: #fff;
  display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 14px;
}
.xenv-set-title { font-family: Georgia, "Songti SC", serif; font-size: 16px; font-weight: 600; color: #0f172a; line-height: 1.25 }
.xenv-set-sub { font-size: 11.5px; color: #64748b; margin-top: 3px; line-height: 1.4 }
.xenv-set-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex: none }
.xenv-set-open { font-size: 12px; color: #1f6fd0; text-decoration: none; padding: 5px 10px; border-radius: 6px; white-space: nowrap }
.xenv-set-open:hover { background: #e8f3ff }
.xenv-set-close {
  width: 32px; height: 32px; border-radius: 8px; cursor: pointer;
  border: 1px solid #dce8f7; background: #fff; color: #64748b; font-size: 15px;
}
.xenv-set-close:hover { background: #e8f3ff; color: #0f172a }
.xenv-set-body { flex: 1; min-height: 0; overflow-y: auto; background: #f4f8fe; padding: 18px 20px 28px }
.xenv-set-foot {
  display: flex; align-items: center; justify-content: space-between; flex: none;
  padding: 8px 18px; background: #f8fbff; border-top: 1px solid #eaf2fd;
  font-size: 11px; color: #94a3b8;
}
`

// 在 x.com 页面内以悬浮窗形式打开「爆款监测设置」（light DOM + Ant Design，避免 Shadow DOM 兼容问题）
export function mountViralSettingsOverlay(onClosed: () => void) {
  const manifest = chrome.runtime.getManifest()
  const name = escapeHtml(manifest.name || 'FlowLens')
  const version = escapeHtml(manifest.version || '')
  const optionsUrl = chrome.runtime.getURL('src/options/index.html#viral')

  document.getElementById(STYLE_ID)?.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)

  const host = document.createElement('div')
  host.id = 'xenv-settings-overlay'
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483602'
  host.innerHTML = `
    <div class="xenv-set-backdrop">
      <div class="xenv-set-dialog" role="dialog" aria-modal="true" aria-label="${name} 爆款监测设置">
        <div class="xenv-set-head">
          <div class="xenv-set-badge">AI</div>
          <div>
            <div class="xenv-set-title">${name} · 爆款监测设置</div>
            <div class="xenv-set-sub">由 ${name} 提供 · 所有设置仅保存在本机，不会上传任何推文内容</div>
          </div>
          <div class="xenv-set-actions">
            <a class="xenv-set-open" href="${optionsUrl}" target="_blank" rel="noreferrer">在新窗口打开</a>
            <button class="xenv-set-close" type="button" aria-label="关闭">✕</button>
          </div>
        </div>
        <div class="xenv-set-body"><div class="xenv-set-panel"></div></div>
        <div class="xenv-set-foot">
          <span>设置面板由 ${name}${version ? ` v${version}` : ''} 提供</span>
          <span>Esc 关闭 · 修改即时生效</span>
        </div>
      </div>
    </div>`
  // 先挂载到页面，再渲染 React，确保样式与弹层正常计算
  document.body.appendChild(host)

  const panelEl = host.querySelector('.xenv-set-panel') as HTMLElement
  const root = createRoot(panelEl)
  let closed = false

  const close = () => {
    if (closed) return
    closed = true
    try { root.unmount() } catch { /* noop */ }
    document.removeEventListener('keydown', onKey, true)
    host.remove()
    document.getElementById(STYLE_ID)?.remove()
    onClosed()
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }

  root.render(
    <UiProvider>
      <ConfigProvider getPopupContainer={() => panelEl}>
        <ViralSettingsPanel />
      </ConfigProvider>
    </UiProvider>
  )

  host.querySelector('.xenv-set-close')!.addEventListener('click', close)
  host.querySelector('.xenv-set-backdrop')!.addEventListener('click', (e) => {
    if (e.target === host.querySelector('.xenv-set-backdrop')) close()
  })
  document.addEventListener('keydown', onKey, true)
}
