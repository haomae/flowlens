// 共享类型定义
export type Tone = 'adaptive' | 'humor' | 'opinion'

export interface VoiceProfile {
  name?: string           // 档案名，如「个人号」「企业号」
  toneTag: string          // 轻松/正式/犀利/温和 + 自定义
  interests: string        // 兴趣领域，影响切入角度
  samples: string[]        // 写作样本（用户过往推文/回复）
  constraints: string      // 额外约束：短句优先、禁用词等
}

export interface HistoryEntry {
  id: number
  time: number
  source: string            // 原帖作者/摘要
  text: string              // 原帖内容摘要
  replies: GeneratedReply[]
}

export type Provider =
  | 'openai' | 'anthropic' | 'gemini'
  | 'deepseek' | 'moonshot' | 'zhipu' | 'qwen' | 'doubao'
  | 'siliconflow' | 'ernie' | 'hunyuan' | 'yi' | 'stepfun' | 'spark'
  | 'custom'

export interface ProviderMeta {
  label: string
  kind: 'openai' | 'anthropic' | 'gemini' | 'custom'  // 接口协议类型
  url?: string          // OpenAI 兼容端点；custom 由用户填写
  models: string[]
  keyHint?: string      // API Key 输入提示
  note?: string         // 额外说明
}

export const PROVIDER_META: Record<Provider, ProviderMeta> = {
  // 国内平台（均为 OpenAI 兼容协议）
  deepseek: {
    label: 'DeepSeek 深度求索', kind: 'openai',
    url: 'https://api.deepseek.com/v1/chat/completions',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyHint: 'sk-...', note: 'deepseek-chat 通用对话，deepseek-reasoner 推理更强。',
  },
  moonshot: {
    label: 'Moonshot 月之暗面 / Kimi', kind: 'openai',
    url: 'https://api.moonshot.cn/v1/chat/completions',
    models: ['kimi-latest', 'moonshot-v1-128k', 'moonshot-v1-32k', 'moonshot-v1-8k'],
    keyHint: 'sk-...',
  },
  zhipu: {
    label: '智谱 GLM', kind: 'openai',
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4-air', 'glm-z1-air'],
    keyHint: 'API Key',
  },
  qwen: {
    label: '阿里通义千问 Qwen', kind: 'openai',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    models: ['qwen3-max', 'qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-long'],
    keyHint: 'sk-...', note: '使用 DashScope 的 OpenAI 兼容模式。',
  },
  doubao: {
    label: '字节豆包 / 火山方舟', kind: 'openai',
    url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    models: ['doubao-seed-1-6-250615', 'doubao-1-5-pro-32k-250115', 'doubao-lite-32k-240828'],
    keyHint: 'ARK API Key',
    note: '建议填写火山方舟的推理接入点 ID（ep-xxxxxxxx），可在控制台获取。',
  },
  siliconflow: {
    label: '硅基流动 SiliconFlow', kind: 'openai',
    url: 'https://api.siliconflow.cn/v1/chat/completions',
    models: ['deepseek-ai/DeepSeek-V3.1', 'deepseek-ai/DeepSeek-R1', 'Qwen/Qwen3-235B-A22B'],
    keyHint: 'sk-...',
  },
  ernie: {
    label: '百度文心 ERNIE（千帆）', kind: 'openai',
    url: 'https://qianfan.baidubce.com/v2/chat/completions',
    models: ['ernie-4.5-8k-preview', 'ernie-4.0-8k', 'ernie-speed-128k'],
    keyHint: '千帆 API Key',
  },
  hunyuan: {
    label: '腾讯混元 Hunyuan', kind: 'openai',
    url: 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions',
    models: ['hunyuan-turbos-latest', 'hunyuan-turbo', 'hunyuan-pro'],
    keyHint: 'API Key',
  },
  yi: {
    label: '零一万物 Yi', kind: 'openai',
    url: 'https://api.lingyiwanwu.com/v1/chat/completions',
    models: ['yi-lightning', 'yi-large', 'yi-medium'],
    keyHint: 'API Key',
  },
  stepfun: {
    label: '阶跃星辰 StepFun', kind: 'openai',
    url: 'https://api.stepfun.com/v1/chat/completions',
    models: ['step-2-16k', 'step-1-32k', 'step-1-8k'],
    keyHint: 'API Key',
  },
  spark: {
    label: '讯飞星火 Spark', kind: 'openai',
    url: 'https://spark-api-open.xf-yun.com/v1/chat/completions',
    models: ['lite', 'generalv3.5', '4.0Ultra'],
    keyHint: 'APIKey:APISecret 或控制台生成的 Key',
    note: '使用星火 OpenAI 兼容接口，Key 需在讯飞控制台获取。',
  },
  // 海外平台
  openai: {
    label: 'OpenAI', kind: 'openai',
    url: 'https://api.openai.com/v1/chat/completions',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o3', 'o4-mini'],
    keyHint: 'sk-...',
  },
  anthropic: {
    label: 'Anthropic Claude', kind: 'anthropic',
    url: 'https://api.anthropic.com/v1/messages',
    models: ['claude-sonnet-4-20250514', 'claude-opus-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022'],
    keyHint: 'sk-ant-...',
  },
  gemini: {
    label: 'Google Gemini', kind: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    keyHint: 'API Key',
  },
  // 自定义
  custom: {
    label: '自定义（OpenAI 兼容）', kind: 'custom',
    models: [],
    keyHint: 'API Key',
    note: '填写完整的 /chat/completions 地址，需支持浏览器跨域（CORS）。',
  },
}

export const PROVIDER_GROUPS: { label: string; keys: Provider[] }[] = [
  { label: '国内平台', keys: ['deepseek', 'moonshot', 'zhipu', 'qwen', 'doubao', 'siliconflow', 'ernie', 'hunyuan', 'yi', 'stepfun', 'spark'] },
  { label: '海外平台', keys: ['openai', 'anthropic', 'gemini'] },
  { label: '自定义', keys: ['custom'] },
]

export interface Settings {
  provider: Provider
  apiKey: string
  model: string
  baseUrl?: string          // 仅自定义平台使用

  temperature: number
  dailyLimit: number        // 每日调用上限（0 = 不限）
  autoFillTyping: boolean
  defaultTone: Tone
  replyLength: 'short' | 'medium' | 'adaptive'
  replyLanguage: 'auto' | 'zh' | 'en'
  historyLimit: number
  history: HistoryEntry[]
  voices: VoiceProfile[]        // 多套声音档案（个人号/企业号等）
  activeVoiceIndex: number      // 当前启用的档案
}

export function getActiveVoice(s: Settings): VoiceProfile {
  return s.voices?.[s.activeVoiceIndex] ?? s.voices?.[0] ?? DEFAULT_VOICE
}

export interface TweetContext {
  authorHandle: string
  text: string
  thread: string[]         // 线程上下文（楼主帖 + 回复）
  isReply?: boolean        // 目标推文本身是否是对他人的回复
  inReplyTo?: string       // 目标推文回复的对象（handle）
  quoted?: string          // 目标推文引用的另一条推文内容
  comments?: string[]      // 详情页目标推文下方的评论/回复（主贴过短、语义不明时用于理解原帖）
  publishedAt?: number     // 原贴发布时间戳（可选，用于时段视角）
}

export interface GeneratedReply {
  tone: Tone
  text: string
}

// 消息协议
export interface MsgGenerate {
  type: 'GENERATE_REPLIES'
  context: TweetContext
  kind?: 'comment'   // 'comment'：回复别人的评论/提及，走「评论回复智能体」
}
export interface MsgReplies {
  type: 'REPLIES_RESULT'
  replies: GeneratedReply[] | null
  error?: string
}
export type Message = MsgGenerate | MsgReplies

// 默认声音档案：提炼自杨斯铭本人 skills（摄影/商业影像 + 独立开发 + 平台运营）
export const DEFAULT_VOICE: VoiceProfile = {
  name: '杨斯铭 · 个人IP',
  toneTag: '口语直白、清醒克制、替普通人说话（同行聊天感，不像讲师上课）',
  interests: '商业影像/摄影摄像（展会·会务·宣传片·直播·快剪）、接单与报价、后期剪辑、媒体传媒观察、个人网站与 SEO/GEO、公众号自然流量、独立开发与 AI 工具、创业复盘。',
  samples: [
    '前阵子跟一个老同行聊天，他在公司做了快八年后期，上个月部门优化被裁了……',
    '平时做网站、调 UI 的时候，找灵感、磨细节往往是最耗时间的环节……',
    '最近好几波朋友问我：用不了墙外的模型，国内现在选什么大模型靠谱？',
    '只会埋头干活的人，失业了真的得从零开始。',
    '影像这行，交付力和靠谱比拍得好不好看更值钱。说白了，客户要的是省心。',
    'GEO 不是玄学，是把内容改成 AI 愿意引用和转述的样子。',
    '新人入行最大的坑，不是技术，是低价接单和不懂报价。账得这么算。',
    '我踩过这个坑：当年只会埋头干活，不会表达也不会经营，差点被时代优化掉。',
  ],
  constraints: '第一视角写作，多用「我拍过/我做过/我踩过」。短句为主，口语词可用「说白了/其实/你会发现」，关键结论单独成句。拒绝鸡汤、成功学、暴富叙事、贩卖焦虑；不用「家人们」带货腔、不喊口号。观点可以鲜明，但对事不对人：不抬杠、不嘲讽、不阴阳怪气，不用「说白了不就…」这类拆台口气；事实必须真：时间/金额/客户名/数据只引用已确认口径，不确定就写「大概/未公开」，不编造。不主动硬广，产品只在结尾自然提一次。禁止婚礼摄影、玄学命理、理财荐股、私人联系方式。结尾给实在建议，不做宏大升华。',
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'openai',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.8,
  dailyLimit: 0,
  autoFillTyping: false,
  defaultTone: 'adaptive',
  replyLength: 'adaptive',
  replyLanguage: 'auto',
  historyLimit: 50,
  history: [],
  voices: [{ ...DEFAULT_VOICE }],
  activeVoiceIndex: 0,
}

// 判断是否为「空白档案」（用于把历史空档案迁移为默认人设，不覆盖用户已自定义内容）
export function isEmptyVoice(v: VoiceProfile | undefined | null): boolean {
  if (!v) return true
  return !v.name?.trim() && !v.interests?.trim() && !v.constraints?.trim() && (!v.samples || v.samples.length === 0)
}

// X 的 280 字限制按“权重”计算：中日韩字符与全角符号算 2，英文/数字算 1。
// 中文评论超过 140 字就会超限，发送按钮保持禁用，因此发送前统一按权重截断。
const CJK_RE = /[\u1100-\u11FF\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u3000-\u303F]/u

export function xTextWeight(text: string): number {
  let w = 0
  for (const ch of Array.from(String(text || ''))) w += CJK_RE.test(ch) ? 2 : 1
  return w
}

export function truncateXText(text: string, limit = 280): string {
  let w = 0
  let out = ''
  for (const ch of Array.from(String(text || ''))) {
    const cw = CJK_RE.test(ch) ? 2 : 1
    if (w + cw > limit) break
    w += cw
    out += ch
  }
  return out.trim()
}

// 退化文本检测：模型偶发进入复读循环（如「这天气这出门这天气这拍东…」反复堆叠），必须拦截
export function looksDegenerate(raw: string): boolean {
  const s = String(raw || '').replace(/\s+/g, '')
  if (s.length < 40) return false
  // 1) 唯一字符占比过低
  const uniq = new Set(Array.from(s)).size
  if (uniq / s.length < 0.12) return true
  // 2) 开头短循环节重复超过一半
  for (let len = 2; len <= 12; len++) {
    const unit = s.slice(0, len)
    let i = len
    while (i + len <= s.length && s.slice(i, i + len) === unit) i += len
    if (i / s.length > 0.5) return true
  }
  // 3) 4-gram 最高频次占比过高
  const grams = new Map<string, number>()
  for (let i = 0; i + 4 <= s.length; i++) {
    const g = s.slice(i, i + 4)
    grams.set(g, (grams.get(g) || 0) + 1)
  }
  let max = 0
  for (const v of grams.values()) if (v > max) max = v
  if (max >= 4 && (max * 4) / s.length > 0.25) return true
  return false
}
