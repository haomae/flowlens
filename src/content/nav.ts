// 区分「扩展自己触发的跳转」与「用户手动刷新/导航」。
// 扩展在 location.assign 前打一次性标记；新页面读取到标记就静默开启实时流，不弹刷新确认。
const KEY = '__xenv_self_nav'
const TTL = 60_000

export function markSelfNavigation(): void {
  try { sessionStorage.setItem(KEY, String(Date.now())) } catch { /* noop */ }
}

// 读取并消费标记：返回 true 表示本次页面加载是扩展自己触发的
export function consumeSelfNavigation(): boolean {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return false
    sessionStorage.removeItem(KEY)
    const at = Number(raw)
    return Number.isFinite(at) && Date.now() - at < TTL
  } catch {
    return false
  }
}
