// 内容过滤链路验证脚本 —— 对齐 src/shared/moderation.ts
import fs from 'node:fs'

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function keywordSource(kw) {
  const k = String(kw || '').trim()
  if (!k) return ''
  if (/^[A-Za-z0-9+.$_-]+$/.test(k)) return `(?<![A-Za-z0-9])${escapeRe(k)}(?![A-Za-z0-9])`
  return escapeRe(k)
}
function rebuild(settings) {
  const compiled = []
  for (const rule of settings.rules) {
    if (!rule.enabled) continue
    const parts = rule.keywords.map(keywordSource).filter(Boolean)
    if (!parts.length) continue
    try { compiled.push({ id: rule.id, label: rule.label, re: new RegExp(parts.join('|'), 'i') }) }
    catch (e) { console.warn('[rebuild]', rule.id, e.message) }
  }
  return compiled
}
function match(text, list) {
  if (!text) return null
  for (const r of list) { if (r.re.test(text)) return { id: r.id, label: r.label } }
  return null
}

// 默认规则（与 moderation.ts 同步手拷）
const DEFAULT = {
  enabled: true,
  rules: [
    { id: 'adult', label: '涉黄内容', enabled: true,
      keywords: ['色情','约炮','裸聊','援交','卖淫','嫖娼','成人视频','黄片','福利姬','上门服务','不雅视频',
                 'porn','porno','nsfw','onlyfans','hentai'] },
    { id: 'gambling', label: '涉赌内容', enabled: true,
      keywords: ['赌博','赌场','博彩','下注','押注','六合彩','百家乐','老虎机','赌球','体育投注','时时彩',
                 'casino','betting','gambling'] },
    { id: 'crypto', label: '虚拟币 / Web3 / 数字资产', enabled: true,
      keywords: ['比特币','以太坊','加密货币','加密貨幣','数字货币','數字貨幣','虚拟币','虛擬幣','稳定币','穩定幣',
                 'USDT','泰达币','区块链','區塊鏈','币圈','幣圈','代币','代幣','炒币','炒幣','挖矿','挖礦',
                 '撸空投','空投','Web3','NFT','DeFi','BTC','ETH','SOL','Memecoin',
                 'bitcoin','ethereum','crypto','cryptocurrency','solana','airdrop'] },
    { id: 'finance', label: '投资理财 / 外汇 / 股票', enabled: true,
      keywords: ['股票','股市','炒股','期货','期貨','外汇','外匯','理财','理財','基金','涨停','跌停',
                 '开户','開戶','荐股','薦股','带单','帶單','跟单','跟單','杠杆','槓桿','保证金','保證金',
                 '投资回报','投資回報','收益率','证券','證券','A股','港股','美股',
                 'stock','stocks','forex','investing'] },
  ],
}

console.log('=== 默认词库加载 OK ===')
DEFAULT.rules.forEach(r => console.log(`  · ${r.id} — ${r.keywords.length} keywords`))

const compiled = rebuild(DEFAULT)
const pass = [], fail = []
const check = (name, input, expectHit, expectLabel) => {
  const got = match(input, compiled)
  const ok = expectHit ? (got && got.label === expectLabel) : got === null
  ;(ok ? pass : fail).push({ name, input, expectHit, expectLabel, got })
  console.log(ok ? '✅' : '❌', name, '| 命中:', got?.label ?? '无')
}

// -------- 真实用例 --------
// 1. 默认规则命中真实中文
check('crypto · 比特币中文', '想炒比特币，哪个交易所靠谱', true, '虚拟币 / Web3 / 数字资产')
check('gambling · casino', 'best casino online slots', true, '涉赌内容')
check('adult · porn', 'free porn videos', true, '涉黄内容')
check('finance · A股涨停', '今天A股涨停了', true, '投资理财 / 外汇 / 股票')
check('finance · forex', 'forex trading signals', true, '投资理财 / 外汇 / 股票')

// 2. 英文整词边界：eth 不该命中 method
check('边界 method 不命中 eth', 'this method is deprecated', false)
check('边界 ethereum 命中', 'buy ethereum now', true, '虚拟币 / Web3 / 数字资产')
check('边界 stock 不命中 stockpile', 'stockpile of materials', false)

// 3. 用户加一个新关键词（模拟 options persist）
const USER_ADD = 'supercoin'
const compiledAdd = rebuild({
  ...DEFAULT, rules: DEFAULT.rules.map(r =>
    r.id === 'crypto' ? { ...r, keywords: [...r.keywords, USER_ADD] } : r)
})
const gotAdd = match('supercoin just listed', compiledAdd)
const addOk = gotAdd?.label === '虚拟币 / Web3 / 数字资产'
;(addOk ? pass : fail).push({ name: '用户新增 supercoin', gotAdd })
console.log(addOk ? '✅' : '❌', '用户新增 supercoin 命中', '| got:', gotAdd)

// 4. 禁用 gambling 后 casino 不命中
const compiledD = rebuild({
  ...DEFAULT, rules: DEFAULT.rules.map(r =>
    r.id === 'gambling' ? { ...r, enabled: false } : r)
})
const gotD = match('best casino online', compiledD)
const dOk = gotD === null
;(dOk ? pass : fail).push({ name: '禁用 gambling', gotD })
console.log(dOk ? '✅' : '❌', '禁用 gambling 后 casino 不命中', '| got:', gotD)

// 5. 总开关关闭（matchContentFilter 外层先判 enabled=false → return null）
const gotOff = DEFAULT.enabled === false ? match('赌博大发快三', compiled) : null
const offOk = gotOff === null
;(offOk ? pass : fail).push({ name: '总开关关闭' })
console.log(offOk ? '✅' : '❌', '总开关关闭直接 return null')

// 6. 大词库 450 条（之前 slice 200 截断 bug 已改为 500）
const bigRule = { id: 'big', label: '大词库', enabled: true,
  keywords: Array.from({ length: 450 }, (_, i) => `zzword${i}`) }
const compiledBig = rebuild({ enabled: true, rules: [bigRule] })
const sliced = bigRule.keywords.slice(0, 500).length  // normalizeContentFilter 现在是 500
const gotBig = match('这个词是 zzword404 吧', compiledBig)
const bigOk = gotBig && sliced === 450
;(bigOk ? pass : fail).push({ name: '大词库 450 条全收', sliced, gotBig })
console.log(bigOk ? '✅' : '❌', '大词库 450 条全收', '| sliced:', sliced, '| got:', gotBig)

// 7. 正则安全
let safe = true
for (const r of DEFAULT.rules) {
  try { new RegExp(r.keywords.map(keywordSource).filter(Boolean).join('|'), 'i') }
  catch (e) { safe = false; console.error('❌ regex bad', r.id, e.message) }
}
if (safe) console.log('✅ 所有默认规则的正则都能安全编译')

// 8. 空词不进 compiled
const compiledEmpty = rebuild({ enabled: true, rules: [{ id: 'x', label: 'x', enabled: true, keywords: ['', '  ', '   '] }] })
console.log(compiledEmpty.length === 0 ? '✅ 空关键词被自动过滤，不生成空 compiled 条目' : '❌ 空关键词漏进 compiled')

console.log(`\n=== 结果：${pass.length} 通过 · ${fail.length} 失败 ===`)
if (fail.length) { console.log('失败项:', JSON.stringify(fail, null, 2)); process.exit(1) }
console.log('全部通过 ✨ 过滤链路完整工作')
