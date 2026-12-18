// 豆包：自动填入封面提示词并触发生成
// 由设置页「生成封面」触发（后台打开 doubao.com 后转发消息）
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function visible(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected) return false
  const r = el.getBoundingClientRect()
  return r.width > 1 && r.height > 1
}

function findChatInput(): HTMLElement | null {
  const sels = [
    'textarea[placeholder*="输入"]', 'textarea[placeholder*="发消息"]', 'textarea[placeholder*="提问"]', 'textarea[placeholder*="描述"]',
    'textarea[placeholder*="message" i]', 'textarea[placeholder*="ask" i]',
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"][data-placeholder]',
    'textarea',
    '[contenteditable="true"]',
  ]
  const all: HTMLElement[] = []
  for (const sel of sels) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      if (!visible(el)) continue
      if (!all.includes(el)) all.push(el)
    }
  }
  if (!all.length) return null
  const semantic = all.find((el) => /输入|发消息|提问|描述|message|ask|prompt/i
    .test(`${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`))
  if (semantic) return semantic
  all.sort((a, b) => {
    const ra = a.getBoundingClientRect()
    const rb = b.getBoundingClientRect()
    return rb.width * rb.height - ra.width * ra.height
  })
  return all[0]
}

function fillInput(el: HTMLElement, text: string) {
  el.focus()
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    const input = el as HTMLTextAreaElement
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
    if (desc?.set) desc.set.call(input, text)
    else input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return
  }
  const selection = window.getSelection()
  if (selection) {
    const range = document.createRange()
    range.selectNodeContents(el)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  try { document.execCommand('insertText', false, text) } catch { /* noop */ }
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
}

function hasText(el: HTMLElement): boolean {
  const v = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT'
    ? (el as HTMLTextAreaElement).value
    : (el.innerText || el.textContent || '')
  return String(v || '').trim().length > 0
}

function findSendButton(): HTMLElement | null {
  const re = /^(发送|發送|send)$/i
  return Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))
    .filter((el) => visible(el) && !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true')
    .find((el) => {
      const label = `${(el.textContent || '').trim()} ${el.getAttribute('aria-label') || ''}`
      return re.test((el.textContent || '').trim()) || re.test(el.getAttribute('aria-label') || '') || /send/i.test(label)
    }) ?? null
}

function pressEnter(el: HTMLElement) {
  const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true } as KeyboardEventInit
  el.dispatchEvent(new KeyboardEvent('keydown', opts))
  el.dispatchEvent(new KeyboardEvent('keypress', opts))
  el.dispatchEvent(new KeyboardEvent('keyup', opts))
}

async function waitForInput(timeout = 20000): Promise<HTMLElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const el = findChatInput()
    if (el) return el
    await sleep(400)
  }
  return null
}

chrome.runtime.onMessage.addListener((msg: any, _sender, sendResponse) => {
  if (msg?.type === 'XENV_PING') { sendResponse({ ok: true }); return }
  if (msg?.type !== 'XENV_DOUBAO_IMAGE') return
  ;(async () => {
    try {
      const prompt = String(msg.prompt || '').trim()
      if (!prompt) { sendResponse({ ok: false, error: '封面提示词为空' }); return }
      const input = await waitForInput(20000)
      if (!input) { sendResponse({ ok: false, error: '未找到豆包输入框，请确认已登录豆包' }); return }
      fillInput(input, prompt)
      await sleep(700)
      if (!hasText(input)) {
        // 部分构建需要再触发一次输入事件
        fillInput(input, prompt)
        await sleep(500)
      }
      if (!hasText(input)) { sendResponse({ ok: false, error: '豆包输入框写入失败' }); return }
      const btn = findSendButton()
      if (btn) {
        btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
        btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
        btn.click()
      } else {
        pressEnter(input)
      }
      sendResponse({ ok: true })
    } catch (e: any) {
      sendResponse({ ok: false, error: e?.message || '豆包操作失败' })
    }
  })()
  return true
})
