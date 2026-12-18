// 内容过滤：本地敏感词库 + 可在设置页动态配置的分类规则
// 用途：前置原帖校验（不生成/不发送回复）+ 后置生成内容校验
const BASE_RE = new RegExp(
  [
    '法轮', '六四事件', '台独', '藏独', '疆独',
    '毒品', '摇头丸', '枪支买卖',
    '代开发票', '刷单', '洗钱', '诈骗', '勒索病毒',
    '恐怖袭击', '自制炸弹', '自杀方法',
  ].join('|'),
  'i',
)

// 广告引流类（后置过滤命中即隐藏草稿）
const SPAM_RE = /(加我|私信我|点击链接|免费领取|限时优惠|代刷|粉丝购买|http[s]?:\/\/(bit\.ly|t\.co\/[^\s]{20,}))/i

export const CONTENT_FILTER_KEY = 'contentFilter'

export interface FilterRule {
  id: string
  label: string
  enabled: boolean
  keywords: string[]
}

export interface ContentFilterSettings {
  enabled: boolean
  rules: FilterRule[]
}

export const DEFAULT_CONTENT_FILTER: ContentFilterSettings = {
  enabled: true,
  rules: [
    {
      id: 'adult',
      label: '涉黄内容',
      enabled: true,
      keywords: [
        '色情', '约炮', '裸聊', '援交', '卖淫', '嫖娼', '成人视频', '黄片', '福利姬', '上门服务', '不雅视频',
        'porn', 'porno', 'nsfw', 'onlyfans', 'hentai',
      ],
    },
    {
      id: 'gambling',
      label: '涉赌内容',
      enabled: true,
      keywords: [
        '赌博', '赌场', '博彩', '下注', '押注', '六合彩', '百家乐', '老虎机', '赌球', '体育投注', '时时彩',
        'casino', 'betting', 'gambling',
      ],
    },
    {
      id: 'crypto',
      label: '虚拟币 / Web3 / 数字资产',
      enabled: true,
      keywords: [
        '比特币', '以太坊', '加密货币', '加密貨幣', '数字货币', '數字貨幣', '虚拟币', '虛擬幣', '稳定币', '穩定幣',
        'USDT', '泰达币', '区块链', '區塊鏈', '币圈', '幣圈', '代币', '代幣', '炒币', '炒幣', '挖矿', '挖礦',
        '撸空投', '空投', 'Web3', 'NFT', 'DeFi', 'BTC', 'ETH', 'SOL', 'Memecoin',
        'bitcoin', 'ethereum', 'crypto', 'cryptocurrency', 'solana', 'airdrop',
      ],
    },
    {
      id: 'finance',
      label: '投资理财 / 外汇 / 股票',
      enabled: true,
      keywords: [
        '股票', '股市', '炒股', '期货', '期貨', '外汇', '外匯', '理财', '理財', '基金', '涨停', '跌停',
        '开户', '開戶', '荐股', '薦股', '带单', '帶單', '跟单', '跟單', '杠杆', '槓桿', '保证金', '保證金',
        '投资回报', '投資回報', '收益率', '证券', '證券', 'A股', '港股', '美股',
        'stock', 'stocks', 'forex', 'investing',
      ],
    },
  ],
}

// ---------- 运行时缓存（同步判定 + 实时生效） ----------
let cached: ContentFilterSettings = cloneDefaults()
let compiled: { id: string; label: string; re: RegExp }[] = []
let cacheSource = ''

function cloneDefaults(): ContentFilterSettings {
  return {
    enabled: DEFAULT_CONTENT_FILTER.enabled,
    rules: DEFAULT_CONTENT_FILTER.rules.map((r) => ({ ...r, keywords: [...r.keywords] })),
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 英文/数字类关键词加词边界，避免 "eth" 命中 "method"、"stock" 命中 "stockpile" 这类误判
function keywordSource(kw: string): string {
  const k = String(kw || '').trim()
  if (!k) return ''
  if (/^[A-Za-z0-9+.$_-]+$/.test(k)) {
    return `(?<![A-Za-z0-9])${escapeRe(k)}(?![A-Za-z0-9])`
  }
  return escapeRe(k)
}

function rebuild(settings: ContentFilterSettings) {
  cached = settings
  compiled = []
  for (const rule of settings.rules) {
    if (!rule.enabled) continue
    const parts = rule.keywords.map(keywordSource).filter(Boolean)
    if (!parts.length) continue
    try {
      compiled.push({ id: rule.id, label: rule.label, re: new RegExp(parts.join('|'), 'i') })
    } catch { /* 单条规则非法不影响其他 */ }
  }
}

export function normalizeContentFilter(raw: any): ContentFilterSettings {
  if (!raw || typeof raw !== 'object') return cloneDefaults()
  const rules: FilterRule[] = Array.isArray(raw.rules) && raw.rules.length
    ? raw.rules.map((r: any, i: number) => ({
        id: String(r?.id || `rule_${i}`),
        label: String(r?.label || '未命名规则'),
        enabled: r?.enabled !== false,
        keywords: Array.isArray(r?.keywords)
          ? r.keywords.map((k: any) => String(k || '').trim()).filter(Boolean).slice(0, 500)
          : [],
      }))
    : cloneDefaults().rules
  return { enabled: raw.enabled !== false, rules }
}

export async function getContentFilter(): Promise<ContentFilterSettings> {
  try {
    const r = await chrome.storage.local.get(CONTENT_FILTER_KEY)
    return normalizeContentFilter(r[CONTENT_FILTER_KEY])
  } catch {
    return cloneDefaults()
  }
}

export async function saveContentFilter(s: ContentFilterSettings): Promise<void> {
  const next = normalizeContentFilter(s)
  rebuild(next)
  cacheSource = JSON.stringify(next)
  await chrome.storage.local.set({ [CONTENT_FILTER_KEY]: next })
}

// 初始加载 + 存储变更实时同步（设置页保存后无需重启扩展）
;(function initContentFilterSync() {
  try {
    chrome.storage.local.get(CONTENT_FILTER_KEY).then((r) => {
      const s = normalizeContentFilter(r[CONTENT_FILTER_KEY])
      cacheSource = JSON.stringify(s)
      rebuild(s)
    }).catch(() => {})
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[CONTENT_FILTER_KEY]) return
      const s = normalizeContentFilter(changes[CONTENT_FILTER_KEY].newValue)
      const sig = JSON.stringify(s)
      if (sig === cacheSource) return
      cacheSource = sig
      rebuild(s)
    })
  } catch { /* 非扩展环境忽略 */ }
})()

// 命中哪条分类规则（用于提示原因）；未命中返回 null
export function matchContentFilter(text: string): { id: string; label: string } | null {
  if (!cached.enabled || !text) return null
  for (const r of compiled) {
    if (r.re.test(text)) return { id: r.id, label: r.label }
  }
  return null
}

export function isSensitive(text: string): boolean {
  const s = String(text || '')
  if (BASE_RE.test(s)) return true
  return !!matchContentFilter(s)
}

export function isSpam(text: string): boolean {
  return SPAM_RE.test(text)
}
