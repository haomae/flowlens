// 时段视角：为 AI 评论提供可选的「发布时点 × 内容」关联提示。
// 目的：只在原贴内容和发布时间"天然搭"的时候才让 AI 切入时间视角，不硬套。

export interface TimeScene {
  hour: number                  // 0-23（按发布时间所在时区的本地小时；默认用主机时区）
  minute: number
  label: string                 // 时段标签：深夜 / 清晨 / 上午 / 午间 / 下午 / 傍晚 / 晚上
  hhmm: string                  // 形如 "00:41"
  // "strong"=内容明显只可能在此时段发生；"weak"=有轻微关联；""=无关联，评论不需要提时间
  relevance: '' | 'weak' | 'strong'
  hint?: string                 // 命中的关键词片段，如「深夜 + 如厕/拉屎」
}

const LABEL_RANGES: Array<[string, number, number]> = [
  ['深夜', 0, 4],
  ['清晨', 5, 7],
  ['上午', 8, 11],
  ['午间', 12, 13],
  ['下午', 14, 17],
  ['傍晚', 18, 19],
  ['晚上', 20, 23],
]

export function timeScene(publishedAt: number | undefined): TimeScene | null {
  if (!publishedAt || !Number.isFinite(publishedAt)) return null
  const d = new Date(publishedAt)
  if (Number.isNaN(d.getTime()) || d.getTime() <= 0) return null
  const hour = d.getHours()
  const minute = d.getMinutes()
  const [label] = LABEL_RANGES.find(([, lo, hi]) => hour >= lo && hour <= hi) ?? ['白天']
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  return { hour, minute, label, hhmm, relevance: '' }
}

// 各时段「强关联」关键词
const STRONG: Record<string, RegExp> = {
  深夜: /(失眠|睡不着|蹲坑|拉屎|如厕|夜猫|熬夜|凌晨|深夜|深夜emo|深夜 e?m?o|深夜话|emo|摸鱼|失眠了|失眠的)/i,
  清晨: /(起不来|起床困难|早起|早安|早高峰|地铁|通勤|赶|赶车|赶地铁|堵车|咖啡上瘾|咖啡续命|第一杯咖啡|早起困难)/i,
  午间: /(午饭|午餐|午休|打盹|午觉|外卖|摸鱼|健身前|午后小憩|午间emo|午睡|午后)/i,
  傍晚: /(下班|下班啦|收工|黄昏|夕阳|吃晚饭|晚餐|吃晚饭了|通勤中|下班路上|挤地铁)/i,
  晚上: /(晚饭|晚餐|夜生活|追剧|打游戏|睡前|复盘|晚饭吃什么|健身完|夜跑|饭后|加班|加班中|加班到现在)/i,
}
// 弱关联：深夜/晚上 常用但非强约束的词（emo、摸鱼 等已在 strong 里）
const WEAK: Record<string, RegExp> = {
  深夜: /(刷|聊天|聊到|突然想|睡不着)/i,
  晚上: /(刷|瘫|躺|瘫沙发|躺平|刷手机)/i,
}

/**
 * 判定"时段 × 内容"的关联强度。
 * 返回的 relevance 是给 AI 的信号——strong/weak 才进 prompt，空串则让 AI 完全不提时间。
 */
export function judgeRelevance(scene: TimeScene, text: string): TimeScene {
  const t = String(text || '')
  let hint = ''
  let relevance: TimeScene['relevance'] = ''
  const strongRe = STRONG[scene.label]
  if (strongRe) {
    const m = t.match(strongRe)
    if (m) { hint = m[0]; relevance = 'strong' }
  }
  if (!relevance) {
    const weakRe = WEAK[scene.label]
    if (weakRe) {
      const m = t.match(weakRe)
      if (m) { hint = m[0]; relevance = 'weak' }
    }
  }
  return { ...scene, relevance, hint: hint ? `${scene.label} + ${hint}` : undefined }
}

/**
 * 组合给 AI 的时间视角文案；只有在 strong/weak 时才非空。
 * strong 让 AI 自然切入，weak 只给背景参考不要硬提。
 */
export function timeScenePrompt(scene: TimeScene | null): string {
  if (!scene || !scene.relevance) return ''
  const force = scene.relevance === 'strong'
    ? `该帖发布于${scene.label} ${scene.hhmm}，且内容与这个时点有天然关联（${scene.hint}）——回复时请**自然地顺着这个时点的场景切入**，比如把"凌晨刷 X 的状态 / 深夜脑回路 / 清晨赶地铁"这类细节揉进去，但不要硬套时间词；只在你觉得顺的时候提，不要为了提而提。`
    : `该帖发布于${scene.label} ${scene.hhmm}，仅做背景参考——如果你的回复能自然带出这个时点的感觉可以提；如果觉得跟时间没关系，就完全不要提时间。`
  return `# 原帖发布时点\n${force}`
}
