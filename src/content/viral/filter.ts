// 内容屏蔽（评论区）+ 时间线广告清理，全部本地规则运行
import { ContentFilterSettings, ViralSettings } from '../../shared/viral'
import { getTweetArticles, getTweetText, getTweetAuthorHandle, getTweetUserNameBlock, hasPromotedMarker, setRowHidden } from './dom'

interface Rule { id: string; level: 'light' | 'standard' | 'strict'; re: RegExp }

const HARD_FUNNEL = /(t\.me|telegram|电报|飞机)[\s\S]{0,32}(福利(资源|视频|社群|社区|导航|群|频道)|成人(资源|视频)|私信(加入|加群|进群|领取|获取)|加(群|频道)|进群|群里[\s\S]{0,8}(福利|资源|视频|约|广告)|频道[\s\S]{0,8}(福利|资源|视频|广告)|同城[\s\S]{0,8}(线下|上门|可约)|线下[\s\S]{0,8}(约|上门|见面)|上门|约P|约炮|曰泡)/i
const ADULT = /(约炮|裸聊|外围|包养|上门服务|援交|同城可约|成人视频|福利姬)/i
const GAMBLING = /(博彩|赌场|娱乐城|投注平台|澳门线上娱乐|百家乐|体育投注|六合彩|时时彩)/i
const PHISHING = /(空投|领取奖励|钱包授权|助记词|私钥|钓鱼链接|claim now|点击领取|免费领)/i
const FUNNEL_STRICT = /((加|私信|联系)[\s\S]{0,4}(微信|wechat|vx|wx|qq|telegram|飞机|tg))|(点击链接[\s\S]{0,6}(领取|购买|加入))|((粉丝|点赞|转发)[\s\S]{0,4}(购买|代刷|提升))/i

const RULES: Rule[] = [
  { id: 'hard-funnel', level: 'light', re: HARD_FUNNEL },
  { id: 'adult', level: 'standard', re: ADULT },
  { id: 'gambling', level: 'standard', re: GAMBLING },
  { id: 'phishing', level: 'standard', re: PHISHING },
  { id: 'funnel-strict', level: 'strict', re: FUNNEL_STRICT },
]

const LEVEL_WEIGHT = { light: 1, standard: 2, strict: 3 } as const

function activeRules(level: ContentFilterSettings['level']): Rule[] {
  return RULES.filter((r) => LEVEL_WEIGHT[r.level] <= LEVEL_WEIGHT[level])
}

function parseCustomRule(raw: string): RegExp | null {
  const text = raw.trim()
  if (!text) return null
  const m = text.match(/^\/(.+)\/([gimsuy]*)$/)
  if (m) {
    try { return new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i') } catch { return null }
  }
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
}

function articleText(article: Element): string {
  return getTweetText(article)
}

function articleHandle(article: Element): string {
  return getTweetAuthorHandle(article)
}

function isFollowed(article: Element): boolean {
  const name = getTweetUserNameBlock(article)
  if (!name) return false
  if (name.querySelector('[data-testid="userFollowIndicator"]')) return true
  return /正在关注|Following/i.test(name.textContent || '')
}

function isFocalArticle(article: Element): boolean {
  // 推文详情页：主推文是第一个 article（新版 X 已无 tweetTextarea_0/reply testid）
  if (!/\/status\/\d+/.test(location.pathname)) return false
  return article === getTweetArticles()[0]
}

export function applyContentFilter(settings: ViralSettings) {
  const cf = settings.contentFilter
  if (!cf.enabled) {
    document.querySelectorAll('.xenv-cf-hidden').forEach((el) => el.classList.remove('xenv-cf-hidden'))
    return
  }
  if (!/\/status\/\d+/.test(location.pathname)) {
    document.querySelectorAll('.xenv-cf-hidden').forEach((el) => el.classList.remove('xenv-cf-hidden'))
    return
  }

  const rules = activeRules(cf.level)
  const custom = cf.customRules.map(parseCustomRule).filter(Boolean) as RegExp[]
  const whitelist = new Set(cf.whitelistHandles.map((h) => h.replace(/^@/, '').trim().toLowerCase()).filter(Boolean))
  const domains = cf.whitelistDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)

  getTweetArticles().forEach((article) => {
    if (!articleText(article)) return
    if (isFocalArticle(article)) return

    const handle = articleHandle(article).toLowerCase()
    if (handle && whitelist.has(handle)) return
    if (cf.whitelistFollowing && isFollowed(article)) return

    const text = articleText(article)
    const links = Array.from(article.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')).map((a) => a.href).join(' ')
    if (domains.length && domains.some((d) => (text + ' ' + links).toLowerCase().includes(d))) return

    const hit = rules.some((r) => r.re.test(text)) || custom.some((r) => r.test(text))
    // 隐藏整行单元格，避免只隐藏 article 导致时间线塌陷/留白
    setRowHidden(article, 'xenv-cf-hidden', hit)
  })
}

export function isPromotedArticle(article: Element): boolean {
  return hasPromotedMarker(article)
}

export function applyAdPrune(settings: ViralSettings) {
  const articles = getTweetArticles(true)
  if (!settings.adPrune) {
    articles.forEach((article) => setRowHidden(article, 'xenv-ad-hidden', false))
    return
  }
  const ads = articles.filter((article) => isPromotedArticle(article))
  // 保护：若判定结果覆盖了整页（很可能误判），一律不隐藏，避免首页全白
  const hideAll = articles.length > 0 && ads.length === articles.length
  // 广告隐藏必须隐藏整行单元格，不能只隐藏 article
  articles.forEach((article) => setRowHidden(article, 'xenv-ad-hidden', !hideAll && ads.includes(article)))
}
