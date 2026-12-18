let toastEl: HTMLElement | null = null
let toastTimer: number | undefined

export function showToast(text: string) {
  if (!toastEl) {
    toastEl = document.createElement('div')
    toastEl.className = 'xenv-toast'
    document.body.appendChild(toastEl)
  }
  toastEl.textContent = text
  requestAnimationFrame(() => toastEl?.classList.add('is-show'))
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => toastEl?.classList.remove('is-show'), 1800)
}
