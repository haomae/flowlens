// CDP 鼠标模拟：chrome.debugger 派发 Input.dispatchMouseEvent
// 关键点：这条链路走 Chrome 原生输入管线，派发的 mousePressed/mouseReleased
// 会被目标页的 JS 视为 isTrusted=true 的"真实鼠标事件"，完全绕过 X 的 React 合成事件过滤。
// 风控层面上和用户自己点一模一样。

const DEBUGGER_VERSION = '1.3'

// 每个 tab 只 attach 一次，避免重复 attach 报 "already attached"
const attachedTabs = new Set<number>()

// 顺序化同一 tab 的调试命令：CDP 对同一 target 的 sendCommand 没明确串行保证，
// 我们自己维护队列避免 hover/press/release 乱序
const tabQueues = new Map<number, Promise<unknown>>()

function enqueue<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const chain = (tabQueues.get(tabId) ?? Promise.resolve()) as Promise<T>
  const next = chain.then(fn, () => fn())
  tabQueues.set(tabId, next.catch(() => { /* 吞掉，避免 unhandled */ }))
  return next
}

export async function cdpAttach(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) return
  await new Promise<void>((resolve, reject) => {
    chrome.debugger.attach({ tabId }, DEBUGGER_VERSION, () => {
      const err = chrome.runtime.lastError
      if (!err) { attachedTabs.add(tabId); resolve(); return }
      const msg = err.message || 'debugger attach 失败'
      // 常见失败的两种原因，给出可操作提示
      if (/different extension/i.test(msg)) {
        reject(new Error(`${msg}｜提示：当前标签页可能不是 x.com 页面，或页面上跑的是旧版扩展残留脚本，请刷新/重开页面后重试`))
      } else if (/Another debugger is already attached/i.test(msg)) {
        reject(new Error(`${msg}｜提示：已有其他扩展或 DevTools 占用了调试通道，请关闭 DevTools 面板及其他自动化扩展后重试`))
      } else {
        reject(new Error(msg))
      }
    })
  })
}

export async function cdpDetach(tabId: number): Promise<void> {
  if (!attachedTabs.has(tabId)) return
  await new Promise<void>((resolve) => {
    chrome.debugger.detach({ tabId }, () => {
      attachedTabs.delete(tabId)
      tabQueues.delete(tabId)
      resolve()
    })
  })
}

function sendCommand<T = unknown>(tabId: number, method: string, params: Record<string, unknown> = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (r) => {
      const err = chrome.runtime.lastError
      if (err) reject(new Error(err.message || `CDP ${method} 失败`))
      else resolve(r as T)
    })
  })
}

export interface MousePoint { x: number; y: number }

// 派发一次完整的 hover → press → release 点击
// x, y 是"屏幕绝对坐标"（window 左上为原点，CDP 以窗口坐标为基准）
export async function cdpClick(tabId: number, pt: MousePoint): Promise<void> {
  await enqueue(tabId, async () => {
    await cdpAttach(tabId)
    // hover：先让鼠标移过去，目标元素触发 :hover，跟真实人一样
    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', button: 'left', clickCount: 0, x: pt.x, y: pt.y,
    })
    await sleep(120 + Math.random() * 180)

    // 微抖动（±2px），比绝对坐标 100% 静止更像人
    const jitterX = pt.x + Math.round((Math.random() - 0.5) * 4)
    const jitterY = pt.y + Math.round((Math.random() - 0.5) * 4)

    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed', button: 'left', clickCount: 1, x: jitterX, y: jitterY,
    })
    await sleep(60 + Math.random() * 50)
    await sendCommand(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased', button: 'left', clickCount: 1, x: jitterX, y: jitterY,
    })
    // 抬起后多 hover 一会儿，某些框架会在 released 之后再走一轮逻辑
    await sleep(80 + Math.random() * 120)
  })
}

// 监听 debugger 事件：忽略所有 Debugger.{enable,disconnect}、Runtime.{enable,disconnect}，
// 只做一件事：tab 被关闭或 reload 时，我们主动 detach 并清理队列。
export function setupDebugger() {
  chrome.debugger.onEvent.addListener((_source, method, _params) => {
    // 目前 CDP 里我们只用 Input 域，这里留着钩子以后扩展
    void _source; void _params; void method
  })
  // 标签页关闭/崩溃时自动清理 attach 状态
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (attachedTabs.has(tabId)) {
      attachedTabs.delete(tabId)
      tabQueues.delete(tabId)
      chrome.debugger.detach({ tabId }).catch(() => {})
    }
  })
  // 注意：不要在这里遍历 getTargets 对所有 page 目标 detach。
  // 那样会碰到其他扩展的 chrome-extension:// 页面，Chrome 会抛
  // "Cannot access a chrome-extension:// URL of different extension"，反而打断我们自己的流程。
  // service worker 重启后 attachedTabs 本来就是空的，无需清理。
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
