import { GeneratedReply, PROVIDER_META, Settings, Tone, TweetContext, getActiveVoice, truncateXText, looksDegenerate } from './types'
import { judgeRelevance, timeScene, timeScenePrompt } from './timeScene'
import { isSensitive, isSpam } from './moderation'
import { getAgents } from './agents'

const TONE_NAME: Record<Tone, string> = {
  adaptive: '自适应：贴合原帖语气，稳妥自然',
  humor: '幽默：轻松调侃，有互动感，但不冒犯',
  opinion: '观点：输出有深度的看法，展现专业度',
}

// 全局语气兜底：即使智能体人设/用户档案写得再「犀利」，也不允许呛人
const TONE_GUARD = '无论上面的智能体要求、人设或语言样本怎么写，都必须遵守：语气友善、就事论事；禁止抬杠、反驳、纠正、嘲讽、阴阳怪气、贬低或居高临下地说教对方。'

// 全局人话兜底（system 层下发，优先级高于任何人设/样本）：逼模型像真人一样短、糙、接地气
const HUMAN_GUARD = `无论上面的智能体要求、人设或语言样本怎么写，都必须遵守以下输出铁律（最高优先级，与人设冲突时以这里为准）：
1. 长度：中文不超过 15 个字（硬上限）。但长度必须随机、不能每次都差不多——有时只回 3-5 个字的极短反应，有时 8-15 个字稍微具体一点，随帖子内容自然波动，绝不能每条都卡在 5-6 个字。英文不超过 12 个单词
2. 禁止逻辑性：不要讲道理、不要解释原因、不要推论、不要总结、不要「因为…所以…」、不要评价分析原帖内容。只从自己的立场出发，像刷到这条帖子时脑子里冒出的第一反应
3. 口水词式回应：像真人随手打的那种条件反射——「我也想知道」「笑死」「真的假的」「没毛病」「这咋整」「懂了」「牛」「我服了」「学不来」。就这种级别的，没有信息量也完全没问题
4. 做人事：禁止客套（说得好/学到了/感谢分享）、禁止先夸后评、禁止总结复述对方观点、禁止排比分点堆 emoji、禁止书面语`

export function buildReplyPrompt(ctx: TweetContext, s: Settings): string {
  const v = getActiveVoice(s)
  const tone: Tone = s.defaultTone || 'adaptive'
  // 本次目标长度随机：35% 概率极短(3-5字)，其余 6-15 字；让评论长度有真实波动，不再每次都 5-6 字
  const randLen = Math.random() < 0.35
    ? 3 + Math.floor(Math.random() * 3)
    : 6 + Math.floor(Math.random() * 10)
  return `你是 X（Twitter）用户，正在别人的推文下写一条评论（只用于「我评论别人」，不用于回复我帖子下的留言）。

# 系统合规要求（必须遵守）
1. 严格遵守 X 社区规则，禁止生成平台禁止的内容
2. 禁止冒充官方、发布虚假信息、恶意引战、造谣诽谤
3. 禁止生成广告引流、垃圾营销、无意义灌水内容
4. 评论必须紧扣原帖主题，禁止答非所问、强行引流

# 语气底线（最高优先级，任何风格/人设/样本都不得违反）
- 默认是友善的接话，不是评委打分：先理解对方在说什么，再顺着聊，不做评判
- 严禁抬杠、反驳、纠正、嘲讽、阴阳怪气、贬低、居高临下地说教
- 禁止「说白了不就…」「不就是…吗」「也是够…的」「这也能…」这类轻视、拆台、看笑话的表达
- 有不同看法时用「我觉得/我的经验是…」补充自己的视角，而不是否定对方，更不要下结论式地评价
- 可以幽默，但玩笑要落在事情上，不能落在人身上；宁可平淡，也不要冒犯

# 你的风格（只影响语气和用词，不改变上面的场景与底线）
- 语气：${v.toneTag}
- 关注领域：${v.interests || '通用'}
${v.samples.length ? `- 语言样本（只借鉴语气和用词，不要照搬句式，也不要写成帖子/小作文）：\n${v.samples.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}` : ''}

# 原帖
作者：${ctx.authorHandle}
内容：${ctx.text}
${ctx.comments?.length ? `# 评论区（原帖下方的回复，用于理解主贴真实意思）\n${ctx.comments.join('\n')}` : ''}
${ctx.thread.length ? `# 线程上下文\n${ctx.thread.join('\n---\n')}` : ''}
${ctx.publishedAt ? timeScenePrompt((() => { const s = timeScene(ctx.publishedAt); return s ? judgeRelevance(s, ctx.text) : null })()) : ''}

# 对话关系（先判断再写，禁止臆测）
- 目标推文作者：${ctx.authorHandle}
- 目标推文性质：${ctx.isReply ? `这是对 @${ctx.inReplyTo || '某人'} 的回复` : '这是一条独立/原贴'}
${ctx.quoted ? `- 目标推文引用了另一条内容：\n「${ctx.quoted}」` : ''}
${ctx.thread.length ? `- 可见上文（按时间先后）：\n${ctx.thread.join('\n---\n')}` : '- 未提供原贴上文：禁止编造原帖内容，只依据目标推文本身来回应'}

# 要求
1. 只生成 1 条回复，语气：${TONE_NAME[tone]}
2. 长度：中文不超过 15 个字，但本次请按约 ${randLen} 个字来写（每次随机，不许每次都一样长）。禁止逻辑性：不讲道理、不解释、不推论、不总结、不评价原帖内容。只站在「我」的立场，像刷到这条帖子时脑子里冒出的第一反应——口水词级别：「我也想知道」「笑死」「真的假的」「没毛病」。没有信息量完全没问题
3. ${s.replyLanguage === 'zh' ? '必须全部使用中文回复（即使原帖/评论区是其他语言，也用中文）' : s.replyLanguage === 'en' ? '必须全部使用英文回复（即使原帖是其他语言）' : '使用与原帖相同的语言回复；无法确定原帖语言时用中文'}
5. 先准确理解目标推文在说什么：如果它是对别人的回复，要理解它这条的具体立场/情绪/问题，然后友善地顺着接话，不反驳、不纠正、不抬杠；如果它引用了别的推文，要照顾引用内容；拿不到原贴时不要假装知道。
6. 严格以 JSON 输出：[{"tone":"${tone}","text":"..."}]，只包含这一条，不要输出其他内容
7. 「评论区」是理解原帖和把握讨论方向的重要参考，回复前先看大家在聊什么，让回复贴合当前讨论
8. 正文过短或含义不明（比如只有三五个字、一个词、纯表情）时，必须先看评论区里大家的理解，弄懂原帖真实意思后再回应
9. 原帖意思清晰时以原帖为准，评论区只作背景；无论哪种情况都禁止照搬或重复别人的评论
10. 去 AI 味（必须遵守）：像真人随手打字，禁止「说得好/学到了/感谢分享/受益匪浅/深有同感」等客套；禁止「这个观点很棒」式先夸后评；禁止热词堆砌（干货/赋能/闭环/格局/狠狠）；禁止排比、分点、破折号、堆 emoji；禁止总结复述对方观点再点评；允许口语和不工整的句子，一句话说完就停

# 长度与感觉示例（严格照这个感觉来，全部是我自己的第一反应）
原帖讲装修踩坑 → 回：「我也想知道」（5 字）
原帖讲搞笑视频 → 回：「笑死」（2 字）
原帖讲离谱经历 → 回：「真的假的」（4 字）
原帖讲难事吐槽 → 回：「这咋整」（3 字）
原帖讲手艺活 → 回：「学不来」（3 字）
原帖讲某段经历 → 回：「这段换我早慌了，真扛得住」（11 字）
原帖讲观点争议 → 回：「我这边不太一样，得看情况」（12 字）
长度在 3-15 字之间随机，不要每条都差不多长；禁止讲道理、禁止有逻辑、禁止分析`
}

// ---------- 内容清洗与截断 ----------
const AD_RE = /(关注|私信|加群|点击|购买|优惠|折扣|链接|DM|follow me|dm me|subscribe|promo|http[s]?:\/\/\S{6,})/i
const EMOJI_RE = /^[\s\p{Extended_Pictographic}\p{P}\p{S}]+$/u

export function cleanText(t: string): string {
  const cleaned = t.replace(/(@\s*\w+\s*){2,}/g, (m) => m.trim().split(/\s+/).slice(0, 1).join(' ')) // 剔除冗余 @，保留首个
    .trim()
  if (!cleaned || cleaned.length < 3 || EMOJI_RE.test(cleaned)) return ''  // 纯表情/水帖
  if (AD_RE.test(cleaned) && cleaned.length < 60) return ''               // 短广告帖
  return cleaned
}

// 线程截断：总字数超 2000 时保留首尾关键回复
export function truncateThread(thread: string[], max = 2000): string[] {
  const arr = thread.map(cleanText).filter(Boolean)
  if (arr.join('').length <= max) return arr
  if (arr.length <= 2) return arr
  const head = arr.slice(0, Math.ceil(arr.length / 2))
  const tail = arr.slice(-Math.floor(arr.length / 4))
  return [...head, '…（中间部分已省略）…', ...tail]
}



interface ProviderConfig { url: string; headers: (k: string) => Record<string, string>; body: (p: string, m: string, sys?: string) => unknown; extract: (d: any) => string }

// 按平台协议解析请求配置；除 Anthropic / Gemini 外均为 OpenAI 兼容协议
// sys：智能体系统提示词，作为 system 角色下发（比拼在用户消息里更不容易被忽略）
function resolveProvider(s: Settings): ProviderConfig {
  const meta = PROVIDER_META[s.provider]

  if (meta.kind === 'anthropic') {
    return {
      url: meta.url!,
      headers: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }),
      body: (p, m, sys) => ({
        model: m, max_tokens: 1024,
        ...(sys ? { system: sys } : {}),
        messages: [{ role: 'user', content: p }],
      }),
      extract: (d) => d.content?.[0]?.text ?? '',
    }
  }

  if (meta.kind === 'gemini') {
    return {
      url: meta.url!.replace('{model}', s.model).replace('{key}', s.apiKey),
      headers: () => ({}),
      body: (p, _m, sys) => ({
        contents: [{ parts: [{ text: p }] }],
        ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
      }),
      extract: (d) => d.candidates?.[0]?.content?.parts?.[0]?.text ?? '',
    }
  }

  const url = meta.kind === 'custom' ? (s.baseUrl ?? '').trim() : meta.url!
  if (!url) throw new Error('请先在「模型配置」填写自定义 API 地址')
  return {
    url,
    headers: (k) => ({ Authorization: `Bearer ${k}` }),
    body: (p, m, sys) => ({
      model: m,
      messages: [
        ...(sys ? [{ role: 'system', content: sys }] : []),
        { role: 'user', content: p },
      ],
      temperature: s.temperature,
    }),
    extract: (d) => d?.choices?.[0]?.message?.content ?? '',
  }
}

async function chatComplete(prompt: string, s: Settings, system?: string): Promise<string> {
  if (!s.apiKey) throw new Error('请先在「模型配置」填写 API Key')
  if (!s.model) throw new Error('请先在「模型配置」选择或填写模型名称')
  const cfg = resolveProvider(s)
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cfg.headers(s.apiKey) },
    body: JSON.stringify(cfg.body(prompt, s.model, system)),
  })
  if (!res.ok) throw new Error(`${PROVIDER_META[s.provider].label} API ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return cfg.extract(await res.json())
}

// ---------- 图片内容识别（图文帖）----------
// 用当前配置的多模态模型描述推文配图；无法识别/不支持/失败时返回空字符串，由调用方决定跳过
export async function describeTweetImages(urls: string[], s: Settings): Promise<string> {
  const list = (urls || []).filter(Boolean).slice(0, 2)
  if (!list.length) return ''
  if (!s.apiKey || !s.model) {
    console.warn('[FlowLens][图片识别] 未配置 API Key 或模型名称，无法识别配图')
    return ''
  }
  const prompt = '请客观描述这张 X 推文配图的主要内容，用中文一到两句话，覆盖：主体/人物/场景、画面里的关键信息（如截图中的文字要点）、整体在表达什么。只输出描述本身，不要评论、不要客套；如果图片无法辨认或没有有效信息，只输出：无法识别'
  const clean = (raw: string) => {
    const t = stripFences(String(raw || '')).replace(/\s+/g, ' ').trim()
    if (!t || /无法识别|无法辨认|看不清|识别不出/.test(t)) return ''
    return t.slice(0, 300)
  }
  try {
    const cfg = resolveProvider(s)
    const meta = PROVIDER_META[s.provider]
    if (meta.kind === 'gemini') {
      const parts: any[] = [{ text: prompt }]
      for (const url of list) {
        try {
          const res = await fetch(url)
          if (!res.ok) continue
          const buf = await res.arrayBuffer()
          const bytes = new Uint8Array(buf)
          let bin = ''
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
          parts.push({ inline_data: { mime_type: res.headers.get('content-type') || 'image/jpeg', data: btoa(bin) } })
        } catch { /* 单张失败忽略 */ }
      }
      if (parts.length === 1) {
        console.warn('[FlowLens][图片识别] 配图下载失败，无法识别')
        return ''
      }
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts }] }),
      })
      if (!res.ok) {
        console.warn(`[FlowLens][图片识别] Gemini 接口 ${res.status}`, (await res.text().catch(() => '')).slice(0, 200))
        return ''
      }
      const d = await res.json()
      return clean(d.candidates?.[0]?.content?.parts?.[0]?.text ?? '')
    }
    const content = meta.kind === 'anthropic'
      ? [
        { type: 'text', text: prompt },
        ...list.map((url) => ({ type: 'image', source: { type: 'url', url } })),
      ]
      : [
        { type: 'text', text: prompt },
        ...list.map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    const body = meta.kind === 'anthropic'
      ? { model: s.model, max_tokens: 300, messages: [{ role: 'user', content }] }
      : { model: s.model, messages: [{ role: 'user', content }], temperature: 0.2 }
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...cfg.headers(s.apiKey) },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200)
      console.warn(`[FlowLens][图片识别] ${PROVIDER_META[s.provider].label} 接口 ${res.status}（当前模型：${s.model}）`, detail,
        '｜若模型不支持图片输入，请改用多模态模型（如 gpt-4o / gemini-2.0-flash / qwen-vl-max / glm-4v）')
      return ''
    }
    return clean(cfg.extract(await res.json()))
  } catch (e) {
    console.warn('[FlowLens][图片识别] 调用异常：', e)
    return ''
  }
}

function stripFences(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^```[a-zA-Z0-9_-]*\s*/g, '')
    .replace(/```\s*$/g, '')
    .trim()
}

// 从字符串中截取第一个配对完整的 [ ... ]（考虑字符串与转义），比贪婪正则可靠
function sliceBalanced(s: string, open: string, close: string): string | null {
  const start = s.indexOf(open)
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let quote = ''
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) inStr = false
      continue
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return s.slice(start, i + 1)
    }
  }
  return null
}

// 宽松解析 JSON 数组：兼容 markdown 代码块、外层对象包裹（{replies:[...]}）、首尾多余文本、尾随逗号、字符串内裸换行
function tryParse(t: string): any | undefined {
  try { return JSON.parse(t) } catch { /* 继续修复 */ }
  // 字符串里出现未转义的换行/制表符会导致 parse 失败：先把控制字符替换为空格
  const flat = t.replace(/[\u0000-\u001F]+/g, ' ')
  try { return JSON.parse(flat) } catch { /* 继续修复尾随逗号 */ }
  try { return JSON.parse(flat.replace(/,\s*([\]}])/g, '$1')) } catch { return undefined }
}

function parseArrayLoose(raw: string): any[] | null {
  const s = stripFences(raw)
  // 1) 整体就是 JSON
  const whole = tryParse(s)
  if (Array.isArray(whole)) return whole
  if (whole && typeof whole === 'object') {
    const wrapped = whole.replies ?? whole.posts ?? whole.data ?? whole.result ?? whole.items
    if (Array.isArray(wrapped)) return wrapped
  }
  // 2) 截取第一个完整数组
  const arrStr = sliceBalanced(s, '[', ']')
  if (arrStr) {
    const v = tryParse(arrStr)
    if (Array.isArray(v)) return v
  }
  // 3) 截取第一个完整对象，再取其数组字段
  const objStr = sliceBalanced(s, '{', '}')
  if (objStr) {
    const v = tryParse(objStr)
    if (Array.isArray(v)) return v
    if (v && typeof v === 'object') {
      const wrapped = v.replies ?? v.posts ?? v.data ?? v.result ?? v.items
      if (Array.isArray(wrapped)) return wrapped
    }
  }
  return null
}

// 解析失败兜底：尽量从模型输出里抽出一条可用的回复文本，避免直接判「格式异常」
function extractReplyLoose(raw: string): string {
  const s = stripFences(raw)
  const m = s.match(/"(?:text|content)"\s*:\s*"((?:\\.|[^"\\])*)"/)
  if (m) {
    try { return JSON.parse(`"${m[1]}"`) } catch { return m[1] }
  }
  const trimmed = s.trim()
  // 明显不是 JSON 的纯文本：取第一段
  if (trimmed && !/^[\[{]/.test(trimmed)) {
    return trimmed.split('\n').map((x) => x.trim()).filter(Boolean)[0] || ''
  }
  return ''
}

function parseReplies(raw: string): GeneratedReply[] | null {
  const arr = parseArrayLoose(raw)
  if (!arr) {
    const t = extractReplyLoose(raw).trim()
    return t ? [{ tone: 'adaptive', text: t.slice(0, 500) }] : null
  }
  const TONES: Tone[] = ['adaptive', 'humor', 'opinion']
  const out: GeneratedReply[] = []
  arr.forEach((x, i) => {
    const text = typeof x === 'string'
      ? x
      : (typeof x?.text === 'string' ? x.text : typeof x?.content === 'string' ? x.content : '')
    const t = String(text || '').trim()
    if (!t) return
    let tone = typeof x?.tone === 'string' ? x.tone.toLowerCase() : ''
    if (tone !== 'adaptive' && tone !== 'humor' && tone !== 'opinion') tone = TONES[i] ?? 'adaptive'
    out.push({ tone: tone as Tone, text: t })
  })
  return out.length ? out.slice(0, 1) : null
}

// 语言校验：回复语言设为中文/英文时，输出明显不符合语种（如写成土耳其语）就丢弃
function replyLangMismatch(text: string, s: Settings): boolean {
  const hasCJK = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text)
  if (s.replyLanguage === 'zh') return !hasCJK
  if (s.replyLanguage === 'en') return hasCJK
  return false
}

export async function generateReplies(ctx: TweetContext, s: Settings): Promise<GeneratedReply[]> {
  const agents = await getAgents()
  const agent = agents.reply.trim()
  // 智能体作为 system 角色下发：大部分模型对 system 的遵从度明显高于拼在用户消息里
  console.info('[FlowLens][智能体] 「评论智能体」' + (agent ? `已生效（${agent.length} 字）` : '为空，使用内置默认规则'))
  const base = buildReplyPrompt({ ...ctx, text: cleanText(ctx.text) || ctx.text, thread: truncateThread(ctx.thread) }, s)
  // 智能体规则 + 格式约束一起放入 system：保证模型既遵守人设，也不会破坏 JSON 输出格式
  const system = agent
    ? `${agent}\n\n${TONE_GUARD}\n\n${HUMAN_GUARD}\n注意：无论上面有什么要求，输出格式必须严格遵循用户消息里的规定（仅输出 JSON 数组，不要输出解释）。`
    : `${TONE_GUARD}\n\n${HUMAN_GUARD}`
  const replies = parseReplies(await chatComplete(base, s, system))
  if (!replies) throw new Error('AI 返回格式异常，请重试')
  // 超长兜底：中文超 15 个汉字硬截；英文超 12 词截断
  const capText = (t: string) => {
    const cjk = t.match(/[\u4e00-\u9fff]/g)?.length ?? 0
    if (cjk >= 3) {
      if (cjk <= 15) return t
      let n = 0
      const out: string[] = []
      for (const ch of t) {
        if (/[\u4e00-\u9fff]/.test(ch)) n++
        if (n > 15) break
        out.push(ch)
      }
      return out.join('').trim()
    }
    const words = t.trim().split(/\s+/)
    return words.length <= 12 ? t : words.slice(0, 12).join(' ')
  }
  // 后置合规校验：命中违规的草稿隐藏
  return replies
    .map((r) => ({ ...r, text: capText(r.text) }))
    .filter((r) => r.text && !isSensitive(r.text) && !isSpam(r.text) && !looksDegenerate(r.text) && !replyLangMismatch(r.text, s))
}

// ---------- AI 原创帖 ----------
export interface PostContext {
  materials: { author: string; text: string }[]   // 灵感素材
  profile: string                                  // 账号定位/创作风格描述
  length: 'short' | 'medium' | 'long'
  language: 'auto' | 'zh' | 'en'
  humanize?: 'light' | 'standard' | 'strong'      // 去 AI 味 / 接地气强度
  systemPrompt?: string                            // 写作智能体：独立配置的写作提示词
}

export interface GeneratedPost { angle: '观点输出' | '经验分享' | '互动提问'; text: string }

// 去 AI 味的写作约束：按强度递进
const HUMANIZE_RULES: Record<'light' | 'standard' | 'strong', string> = {
  light: `- 避免明显的 AI 腔：不要“在这个快速变化的时代 / 让我们一起 / 总而言之”这类套话
- 少用排比和强行升华，结尾不要喊口号`,
  standard: `- 像真人发推，不要 AI 腔：禁止“在这个快速变化的时代 / 让我们一起 / 不可否认 / 总而言之 / 首先其次最后”等套话
- 不用三段式排比、不堆 emoji、不滥用破折号；句子长短交错，允许口语和不完美
- 写具体的细节、数字、真实场景，别空喊“干货满满”“价值拉满”
- 结尾不强行升华、不硬凹金句，自然收住`,
  strong: `- 完全按真人口吻写：像朋友聊天/朋友圈吐槽，别像公众号
- 严禁 AI 套话与范文腔（“在这个快速变化的时代 / 让我们一起 / 不可否认 / 总而言之 / 首先其次最后 / 干货满满 / 价值拉满 / 深度好文”）
- 禁止排比堆砌、禁止 emoji 轰炸、禁止每句都带破折号或分点
- 必须落到具体细节：时间、地点、数字、某个真实经历或小场景
- 允许口头语、语气词、省略和自嘲；宁可粗糙也别工整得像模板
- 不总结、不升华、不喊口号，说完就停`,
}

export async function generatePosts(ctx: PostContext, s: Settings): Promise<GeneratedPost[]> {
  const lenRule = ctx.length === 'short'
    ? '每条不超过 140 字，一句话观点'
    : ctx.length === 'medium'
      ? '每条 140-280 字，完整段落表达'
      : '每条可超过 280 字，或拆成线程（用 1/ 2/ 3/ 编号）'
  const lang = ctx.language === 'zh' ? '使用中文' : ctx.language === 'en' ? '使用英文' : '使用中文（素材为英文可用英文）'
  const humanize = HUMANIZE_RULES[ctx.humanize || 'standard']
  const agentPrompt = String(ctx.systemPrompt ?? (await getAgents()).write).trim()

  const prompt = `你是一位在 X（Twitter）上写的真人创作者，请基于灵感素材创作 3 条原创帖文。

${agentPrompt ? `# 写作智能体指令（最高优先级，必须严格遵守）\n${agentPrompt}\n` : ''}
# 系统合规要求
1. 严格遵守 X 社区规则，禁止虚假信息、恶意引战、造谣诽谤
2. 禁止广告引流、垃圾营销；禁止原文照搬素材，必须提炼转化为原创观点

# 账号定位与创作风格
${ctx.profile}

# 灵感素材（仅供提炼观点，禁止照抄）
${ctx.materials.map((m, i) => `${i + 1}. @${m.author}: ${m.text.slice(0, 300)}`).join('\n')}

# 写作人味规则（最高优先级）
${humanize}

# 要求
1. 生成 3 条不同角度的原创帖文（同主题、异角度，禁止同义改写）：
   - 观点输出：抛出核心观点+简短论证
   - 经验分享：结合经历/案例，输出可落地的方法
   - 互动提问：抛出问题+个人看法，引导讨论
2. ${lenRule}
3. ${lang}
4. 严格以 JSON 输出：[{"angle":"观点输出","text":"..."},{"angle":"经验分享","text":"..."},{"angle":"互动提问","text":"..."}]，不要输出其他内容`

  const raw = await chatComplete(prompt, s)
  const arr = parseArrayLoose(raw)
  if (!arr) throw new Error('AI 返回格式异常，请重试')
  const ANGLES: GeneratedPost['angle'][] = ['观点输出', '经验分享', '互动提问']
  const posts: GeneratedPost[] = []
  arr.forEach((x, i) => {
    const text = typeof x === 'string' ? x : (typeof x?.text === 'string' ? x.text : typeof x?.content === 'string' ? x.content : '')
    const t = String(text || '').trim()
    if (!t) return
    let angle = typeof x?.angle === 'string' ? x.angle : ''
    if (!ANGLES.includes(angle as any)) angle = ANGLES[i] ?? '观点输出'
    posts.push({ angle: angle as GeneratedPost['angle'], text: t })
  })
  return posts.filter((p) => !isSensitive(p.text) && !isSpam(p.text))
}

// ---------- AI 长文（X Articles） ----------
export interface GeneratedArticle { title: string; body: string; coverPrompt?: string }

// X 长文封面风格模板：AI 绘图提示词必须遵循
export const X_COVER_STYLE_TEMPLATE = `X（Twitter）长文封面风格：16:9 横版，编辑级极简构图，单一主体突出、留白充足、高对比；干净背景（深色渐变或低饱和纯色），光线柔和有质感，带一点科技/杂志感；画面中不要出现任何文字、字母、数字、Logo、水印、边框；视觉焦点居中偏左或居中，整体适合作为文章头图。`

function stripQuotes(t: string): string {
  return String(t || '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
}

// 为长文单独生成封面提示词（也可在编辑页一键 AI 重写）
export async function generateCoverPrompt(ctx: { title: string; body: string; profile?: string }, s: Settings): Promise<string> {
  const fullBody = String(ctx.body || '').trim()
  const prompt = `你是视觉创意总监。下面这篇 X 长文已经写完，请先通读全文并总结它的核心观点，再据此写一条用于生成文章封面的 AI 绘图提示词。

# 封面风格模板（必须严格遵循）
${X_COVER_STYLE_TEMPLATE}

# 文章标题
${ctx.title || '（未命名）'}

# 文章全文
${fullBody}

${ctx.profile ? `# 账号定位\n${ctx.profile}` : ''}

# 要求
1. 封面必须是对「全文」的视觉化总结：先提炼全文的核心论点/主线，再把它转成一个相关、具体、可画的视觉隐喻
2. 提示词里的主体和意象必须来自文章内容（例如文章反复出现的概念、场景、冲突或结论），不能脱离文章另写无关画面
3. 用中文写一条 60-140 字的绘图提示词，依次描述：主体与场景、构图、色调、光线、氛围
4. 只聚焦一个核心视觉隐喻，不要罗列多个不相关的元素
5. 不得出现文字、Logo、水印、真人正面肖像
6. 只输出提示词本身：不要解释、不要分点、不要引号、不要“提示词：”前缀`

  const raw = await chatComplete(prompt, s)
  const text = stripQuotes(
    String(raw || '')
      .split('\n')
      .map((l) => l.replace(/^[-*\d.、\s]+/, '').trim())
      .filter(Boolean)
      .join(' '),
  )
  if (!text) throw new Error('AI 未返回封面提示词')
  return text.slice(0, 300)
}

export async function generateArticle(ctx: PostContext & { words?: number }, s: Settings): Promise<GeneratedArticle> {
  const lang = ctx.language === 'zh' ? '使用中文' : ctx.language === 'en' ? '使用英文' : '使用中文（素材为英文可用英文）'
  const humanize = HUMANIZE_RULES[ctx.humanize || 'standard']
  const agentPrompt = String(ctx.systemPrompt ?? (await getAgents()).write).trim()
  const words = Math.max(400, Math.min(3000, ctx.words ?? 1000))

  const prompt = `你是一位在 X（Twitter）上写长文的真人创作者，请基于灵感素材写一篇可直接发布的长文。

${agentPrompt ? `# 写作智能体指令（最高优先级，必须严格遵守）\n${agentPrompt}\n` : ''}
# 系统合规要求
1. 严格遵守 X 社区规则，禁止虚假信息、恶意引战、造谣诽谤
2. 禁止广告引流、垃圾营销；禁止原文照搬素材，必须提炼转化为原创观点

# 账号定位与创作风格
${ctx.profile}

# 灵感素材（仅供提炼观点，禁止照抄）
${ctx.materials.map((m, i) => `${i + 1}. @${m.author}: ${m.text.slice(0, 300)}`).join('\n')}

# 写作人味规则（最高优先级）
${humanize}

# 长文要求
1. 写一篇约 ${words} 字的长文（±25%），围绕素材提炼出的一个核心主题展开，有观点、有论据、有具体细节或案例
2. 标题 ≤ 30 字：具体、有信息量、有钩子，但不做标题党、不用感叹号堆叠
3. 正文用 3-6 个自然段推进，可用小标题分段（小标题单独一行），段落之间空一行
4. 纯文本输出：不要使用 Markdown 标记（#、**、-、> 等），不要写“引言/总结”这种结构化标签
5. ${lang}
6. 严格以 JSON 输出：[{"title":"...","body":"..."}]，不要输出其他内容`

  const raw = await chatComplete(prompt, s)
  const arr = parseArrayLoose(raw)
  const first = arr?.[0]
  if (!first) throw new Error('AI 返回格式异常，请重试')
  const obj = typeof first === 'string' ? { title: '', body: first } : first
  const title = String(obj?.title ?? obj?.name ?? '').trim()
  const body = String(obj?.body ?? obj?.text ?? obj?.content ?? '').trim()
  if (!body) throw new Error('AI 返回正文为空，请重试')
  if (isSensitive(body)) throw new Error('AI 返回内容命中敏感规则，请调整素材后重试')
  const finalTitle = title || body.split(/\n/)[0].slice(0, 30)
  // 封面提示词基于「已完成的全文」二次总结生成，避免和正文各写各的
  let coverPrompt = stripQuotes(String(obj?.coverPrompt ?? '').trim()).slice(0, 300)
  try {
    coverPrompt = await generateCoverPrompt({ title: finalTitle, body, profile: ctx.profile }, s)
  } catch { /* 二次生成失败时保留模型首轮给出的或留空 */ }
  return { title: finalTitle, body, coverPrompt: coverPrompt || undefined }
}

// ---------- AI 综合评分与自动选优 ----------
export interface PostScore {
  index: number
  score: number          // 0-100
  strengths: string[]
  risks: string[]
}

export interface ScoreResult {
  scores: PostScore[]
  bestIndex: number
  pickedBy: 'ai' | 'heuristic'
}

const RISK_RE = /(稳赚|暴富|内幕消息|包过|代刷|加微信|私信我|点击链接(领取|购买)|免费领|guaranteed|DM me|click the link)/i

// 启发式兜底：AI 不可用 / 返回异常时也能给出稳定排序
export function heuristicScore(text: string): number {
  const s = String(text || '')
  let score = 55
  const len = s.length
  if (len >= 80 && len <= 260) score += 12
  else if (len < 40) score -= 15
  else if (len > 280) score -= 25
  if (/[?？]/.test(s)) score += 6
  if (/\d/.test(s)) score += 5
  if (/\n/.test(s)) score += 3
  if (/#[^\s#]{1,20}/.test(s)) score += 2
  if (RISK_RE.test(s)) score -= 30
  if (/^(家人们|宝子们|兄弟们冲)/.test(s)) score -= 8
  return Math.max(0, Math.min(100, Math.round(score)))
}

function heuristicScores(posts: GeneratedPost[]): ScoreResult {
  const scores: PostScore[] = posts.map((p, i) => ({
    index: i,
    score: heuristicScore(p.text),
    strengths: [p.angle],
    risks: RISK_RE.test(p.text) ? ['含营销/夸大措辞'] : [],
  }))
  let bestIndex = 0
  scores.forEach((x) => { if (x.score > scores[bestIndex].score) bestIndex = x.index })
  return { scores, bestIndex, pickedBy: 'heuristic' }
}

export async function scorePosts(posts: GeneratedPost[], s: Settings): Promise<ScoreResult> {
  if (!posts.length) return { scores: [], bestIndex: -1, pickedBy: 'heuristic' }
  const prompt = `你是 X（Twitter）内容运营评审，请对下面 ${posts.length} 条原创帖文做综合评分，并选出最值得发布的一条。

# 评分维度（各 25 分，合计 100）
1. 开头吸引力：前 20 字是否能让人停下来
2. 信息密度：是否有具体观点/数据/案例，而不是空泛表态
3. 互动潜力：是否让人想回复、转发
4. 合规与风险：是否有夸大、营销、引战、广告引流等风险（有则大幅扣分）

# 待评审帖文
${posts.map((p, i) => `【${i}】角度：${p.angle}\n${p.text}`).join('\n\n')}

# 输出要求
严格输出 JSON 数组，每项字段：index（从 0 开始）、score（0-100 整数）、strengths（最多 2 条短语）、risks（最多 2 条短语，无则空数组）。
不要输出任何其他文字。`

  try {
    const arr = parseArrayLoose(await chatComplete(prompt, s))
    if (!arr || !arr.length) return heuristicScores(posts)
    const byIndex = new Map<number, PostScore>()
    arr.forEach((x: any, i: number) => {
      const idx = Number.isInteger(x?.index) ? Number(x.index) : i
      if (idx < 0 || idx >= posts.length) return
      const raw = Number(x?.score)
      const score = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : heuristicScore(posts[idx].text)
      const list = (v: any): string[] => Array.isArray(v) ? v.filter((t: any) => typeof t === 'string').slice(0, 2) : []
      byIndex.set(idx, { index: idx, score, strengths: list(x?.strengths), risks: list(x?.risks) })
    })
    const scores: PostScore[] = posts.map((p, i) => byIndex.get(i) ?? {
      index: i, score: heuristicScore(p.text), strengths: [], risks: [],
    })
    let bestIndex = 0
    scores.forEach((x) => { if (x.score > scores[bestIndex].score) bestIndex = x.index })
    return { scores, bestIndex, pickedBy: 'ai' }
  } catch {
    return heuristicScores(posts)
  }
}

// ---------- 评论回复（贴合原帖语境） ----------
export async function generateCommentReply(
  input: { commentAuthor: string; commentText: string; postText: string; thread?: string[]; myPreviousReply?: string; comments?: string[] },
  s: Settings,
): Promise<string> {
  const v = getActiveVoice(s)
  const agents = await getAgents()
  const agent = agents.comment.trim()
  console.info('[FlowLens][智能体] 「评论回复智能体」' + (agent ? `已生效（${agent.length} 字）` : '为空，使用内置默认规则'))
  const thread = (input.thread || []).filter(Boolean).slice(-6)
  const comments = (input.comments || []).filter(Boolean).slice(0, 12)
  const prompt = `你是 X（Twitter）博主，有人在你的帖子下留言/回复你，请以博主本人身份回他一条（只用于「回复我帖子下的留言」，不用于去别人帖子下评论）。

# 合规要求
1. 禁止答非所问、禁止模板化套话（如「感谢分享」「说得好」）、禁止广告引流
2. 不能编造原帖或我方没说过的事实；不了解就坦诚说不知道
3. 回复要具体回应对方最新回复里的观点或问题，必要时补充你自己的经验

# 语气要求（最高优先级）
- 用主人身份自然地接话，友善、松弛，把对方当成在自家帖子下聊天的客人
- 先接住对方说的内容，再顺着聊；不反驳、不纠正、不嘲讽、不阴阳怪气、不居高临下地说教
- 禁止「说白了不就…」「不就是…吗」「也是够…的」「这也能…」这类轻视、拆台、看笑话的表达
- 观点不同时用「我觉得/我这边的情况是…」补充，而不是否定或评价对方
- 宁可简短、平淡，也不要用冒犯性的玩笑

# 你的风格（只影响语气和用词，不改变上面的场景与底线）
- 语气：${v.toneTag}
- 关注领域：${v.interests || '通用'}
- 语言：自动回复不受语言设置限制，始终用对方最新回复所使用的语言自然回复（对方英文就用英文、日文就用日文、中文就中文），不要强行切换成别的语言

# 原帖（被回复的那条）
${(input.postText || '（未知）').slice(0, 600)}
${thread.length ? `\n# 对话上文（按时间先后，最后一条通常是我之前的回复）\n${thread.map((t) => t.slice(0, 300)).join('\n---\n')}` : ''}
${input.myPreviousReply ? `\n# 我之前在这条对话里的回复\n${input.myPreviousReply.slice(0, 400)}` : ''}
${comments.length ? `\n# 评论区 / 完整回复时间线（帖子下的讨论）\n${comments.map((c) => c.slice(0, 200)).join('\n')}` : ''}

# 对方最新回复（要回应的这条）
@${input.commentAuthor}：${input.commentText.slice(0, 400)}

# 回复要求
1. **先看整个评论区/回复时间线**，弄清这段对话在聊什么、大家的态度和上下文，不要只盯住上一条
2. 结合原帖、我之前的回复、整段时间线，判断对方最新回复在回应哪句话、真实意图是什么
3. 只针对对方最新回复的具体内容回应，不要重复我已说过的话，不要泛泛表态；不要照搬评论区别人说过的话
4. 上下文不足时禁止臆测，宁可简短回应对方这条本身
5. 去 AI 味（必须遵守）：像跟熟人打字，禁止「感谢支持/谢谢关注/哈哈谢谢」式开场，禁止先总结复述对方观点再点评，禁止「很高兴…」「这个话题很有意思」，禁止排比、分点、堆 emoji；一句话说完就停，别凑字数
6. 长度最高优先级：中文必须在 15 个字以内。禁止逻辑性：不讲道理、不解释、不推论、不总结对方的话；只站在「我」的立场给出第一反应，口水词级别（例：「我也想知道」「笑死」「真的假的」「没毛病」）

# 输出要求
只输出一条回复正文（中文不超过 15 个字、英文不超过 12 个单词，一个短语，说完就停），不要加引号、不要加解释、不要输出 JSON。`

  const raw = stripFences(await chatComplete(prompt, s, agent ? `${agent}\n\n${TONE_GUARD}\n\n${HUMAN_GUARD}` : `${TONE_GUARD}\n\n${HUMAN_GUARD}`))
  const text = truncateXText(raw.split('\n').map((x) => x.trim()).filter(Boolean)[0] ?? '')
  // 超长兜底：中文超 15 个汉字硬截；英文超 12 词截断
  const capped = (() => {
    const cjk = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0
    if (cjk >= 3) {
      if (cjk <= 15) return text
      let n = 0
      const out: string[] = []
      for (const ch of text) {
        if (/[\u4e00-\u9fff]/.test(ch)) n++
        if (n > 15) break
        out.push(ch)
      }
      return out.join('').trim()
    }
    const words = text.trim().split(/\s+/)
    return words.length <= 12 ? text : words.slice(0, 12).join(' ')
  })()
  // 自动回复不受语言设置限制：不校验语种，跟随对方语言自然回复
  if (!capped || isSensitive(capped) || isSpam(capped) || looksDegenerate(capped)) return ''
  return capped
}
