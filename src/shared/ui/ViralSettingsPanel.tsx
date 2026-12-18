import { useEffect, useState } from 'react'
import { message } from 'antd'
import {
  ViralSettings, ContentFilterSettings, HotScope, SCOPE_LABEL, COLUMN_LABEL, ViralColumnId,
  getViralSettings, saveViralSettings,
} from '../viral'

// 统一开关行：标题加粗 + 说明灰字 + 右侧标准开关
function SwitchRow({ checked, onChange, title, desc }: {
  checked: boolean; onChange: () => void; title: string; desc: string
}) {
  return (
    <div className="switch-row xenv-set-row">
      <div className="switch-copy xenv-set-copy">
        <strong>{title}</strong>
        <span>{desc}</span>
      </div>
      <label className="switch xenv-set-switch">
        <input type="checkbox" checked={checked} onChange={onChange} />
        <span className="switch-track"><i className="switch-knob" /></span>
      </label>
    </div>
  )
}

export function ViralSettingsPanel() {
  const [v, setV] = useState<ViralSettings | null>(null)
  const [rulesText, setRulesText] = useState('')
  const [handlesText, setHandlesText] = useState('')
  const [domainsText, setDomainsText] = useState('')
  const [messageApi, contextHolder] = message.useMessage()

  useEffect(() => { getViralSettings().then(setV) }, [])
  useEffect(() => {
    if (!v) return
    setRulesText(v.contentFilter.customRules.join('\n'))
    setHandlesText(v.contentFilter.whitelistHandles.join('\n'))
    setDomainsText(v.contentFilter.whitelistDomains.join('\n'))
  }, [v])

  if (!v) return null

  const persist = async (patch: Partial<ViralSettings>) => {
    const next = { ...v, ...patch }
    setV(next)
    await saveViralSettings(next)
    messageApi.success('已保存')
  }
  const cf = v.contentFilter
  const persistCf = (patch: Partial<ContentFilterSettings>) =>
    persist({ contentFilter: { ...cf, ...patch } })

  const numTile = (title: string, desc: string, value: number, onChange: (n: number) => void) => (
    <div className="limit-tile xenv-set-tile">
      <label className="field-label xenv-set-label">{title}</label>
      <input className="input" type="number" min={1} value={value}
        onChange={(e) => onChange(Math.max(1, Number(e.target.value) || 1))} />
      <p className="field-hint">{desc}</p>
    </div>
  )

  return (
    <>
      {contextHolder}
      {/* 总开关 */}
      <div className="card xenv-set-card">
        <div className="card-head">
          <div>
            <h3>爆款流速榜总开关</h3>
            <p className="card-desc xenv-set-desc">
              关闭后 x.com 右下角的流速榜浮窗与最小化小胶囊立即消失；流速徽章、内容屏蔽等其他功能不受影响。
            </p>
          </div>
          <label className="switch xenv-set-switch">
            <input type="checkbox" checked={v.leaderboard} onChange={(e) => persist({ leaderboard: e.target.checked })} />
            <span className="switch-track"><i className="switch-knob" /></span>
          </label>
        </div>
      </div>

      {/* 监测显示 */}
      <div className="card xenv-set-card">
        <div className="card-head">
          <div>
            <h3>监测显示</h3>
            <p className="card-desc xenv-set-desc">全部在浏览器本地计算与渲染，不上传推文内容。修改后刷新 x.com 生效。</p>
          </div>
          <span className="count-chip xenv-set-chip">本地处理</span>
        </div>
        <SwitchRow checked={v.badges} onChange={() => persist({ badges: !v.badges })} title="流速徽章"
          desc="在每条推文的作者信息旁显示浏览量/小时，颜色区分 🌱 平稳、🚀 起量、🔥 爆款。" />
        <SwitchRow checked={v.copyMarkdown} onChange={() => persist({ copyMarkdown: !v.copyMarkdown })} title="复制为 Markdown"
          desc="在推文「更多」菜单中增加「复制为 Markdown / 复制推文与评论」。" />
        <SwitchRow checked={v.bookmarkCount} onChange={() => persist({ bookmarkCount: !v.bookmarkCount })} title="显示书签收藏数"
          desc="在推文书签按钮旁显示被收藏的数量（数据可得时）。" />
        <SwitchRow checked={v.adPrune} onChange={() => persist({ adPrune: !v.adPrune })} title="清理时间线广告"
          desc="隐藏时间线中的推广/广告推文，避免买量数据污染流速榜。" />
        <SwitchRow checked={v.imageViewer} onChange={() => persist({ imageViewer: !v.imageViewer })} title="图片查看增强"
          desc="照片查看器支持滚轮缩放、拖动平移、双击还原。" />
        <SwitchRow checked={v.longImageViewer} onChange={() => persist({ longImageViewer: !v.longImageViewer })} title="长图阅读"
          desc="点击超长图片时以纵向滚动方式完整阅读。" />
      </div>

      {/* 流速阈值 */}
      <div className="card xenv-set-card">
        <div className="card-head">
          <div>
            <h3>流速阈值与徽章</h3>
            <p className="card-desc xenv-set-desc">两个阈值决定徽章颜色分级与「仅看热帖」的过滤线。</p>
          </div>
        </div>
        <div className="limit-grid xenv-set-num">
          {numTile('起量阈值（浏览/小时）', '低于该流速不进入「起量」等级。', v.trendingThreshold,
            (n) => persist({ trendingThreshold: n }))}
          {numTile('爆款阈值（浏览/小时）', '达到该流速标记为 🔥 爆款传播。', v.viralThreshold,
            (n) => persist({ viralThreshold: n }))}
        </div>
        <div className="switch-row xenv-set-row">
          <div className="switch-copy xenv-set-copy">
            <strong>徽章样式</strong>
            <span>胶囊实底更醒目，经典行内更克制。</span>
          </div>
          <select className="select-input xenv-set-select" value={v.badgeStyle} onChange={(e) => persist({ badgeStyle: e.target.value as any })}>
            <option value="pill">胶囊实底</option>
            <option value="inline">经典行内</option>
          </select>
        </div>
      </div>

      {/* 仅看热帖 */}
      <div className="card xenv-set-card">
        <div className="card-head">
          <div>
            <h3>仅看热帖</h3>
            <p className="card-desc xenv-set-desc">开启后隐藏低于「起量阈值」的推文，只保留正在传播的内容。也可在页面流速榜顶部快速开关。</p>
          </div>
        </div>
        <SwitchRow checked={v.hotOnly} onChange={() => persist({ hotOnly: !v.hotOnly })} title="启用仅看热帖"
          desc="隐藏时间线上低于起量阈值的推文。" />
        <label className="field-label xenv-set-label" style={{ marginTop: 14 }}>生效范围</label>
        <div className="studio-chip xenv-set-chips xenv-set-chips" style={{ marginBottom: 0 }}>
          {(['home', 'list', 'profile', 'status'] as HotScope[]).map((sc) => (
            <button key={sc}
              className={`studio-chip${v.hotScopes.includes(sc) ? ' is-active' : ''}`}
              onClick={() => {
                const next = v.hotScopes.includes(sc) ? v.hotScopes.filter((x) => x !== sc) : [...v.hotScopes, sc]
                persist({ hotScopes: next })
              }}
            >
              {SCOPE_LABEL[sc]}
            </button>
          ))}
        </div>
      </div>

      {/* 流速榜面板 */}
      <div className="card xenv-set-card">
        <div className="card-head">
          <div>
            <h3>流速榜面板</h3>
            <p className="card-desc xenv-set-desc">控制右下角榜单的展示条数与字段。</p>
          </div>
        </div>
        <div className="switch-row xenv-set-row">
          <div className="switch-copy xenv-set-copy">
            <strong>显示条数</strong>
            <span>流速榜默认展示的前 N 条推文。</span>
          </div>
          <select className="select-input xenv-set-select" value={v.leaderboardCount} onChange={(e) => persist({ leaderboardCount: Number(e.target.value) })}>
            {[5, 10, 15, 20].map((n) => <option key={n} value={n}>前 {n} 条</option>)}
          </select>
        </div>
        <label className="field-label xenv-set-label" style={{ marginTop: 6 }}>显示列</label>
        <div className="studio-chip xenv-set-chips xenv-set-chips" style={{ marginBottom: 0 }}>
          {v.leaderboardColumns.map((c) => (
            <button key={c.id}
              className={`studio-chip${c.visible ? ' is-active' : ''}`}
              onClick={() => {
                const cols = v.leaderboardColumns.map((x) => x.id === c.id ? { ...x, visible: !x.visible } : x)
                persist({ leaderboardColumns: cols })
              }}
            >
              {COLUMN_LABEL[c.id as ViralColumnId]}
            </button>
          ))}
        </div>
      </div>

      {/* 评论区内容屏蔽 */}
      <div className="card xenv-set-card">
        <div className="card-head">
          <div>
            <h3>评论区内容屏蔽</h3>
            <p className="card-desc xenv-set-desc">仅作用于推文详情页的评论区，本地规则匹配，不读取、不上传内容。</p>
          </div>
          <span className={`status-chip${cf.enabled ? ' on' : ' off'}`}>{cf.enabled ? '已开启' : '已关闭'}</span>
        </div>
        <SwitchRow checked={cf.enabled} onChange={() => persistCf({ enabled: !cf.enabled })} title="启用内容屏蔽"
          desc="隐藏黄推、赌博、钓鱼与 Telegram/微信引流的回复。" />
        <div className="switch-row xenv-set-row">
          <div className="switch-copy xenv-set-copy">
            <strong>屏蔽强度</strong>
            <span>严格会额外过滤加微信/代刷粉等引流特征。</span>
          </div>
          <select className="select-input xenv-set-select" value={cf.level} onChange={(e) => persistCf({ level: e.target.value as any })}>
            <option value="light">宽松</option>
            <option value="standard">标准</option>
            <option value="strict">严格</option>
          </select>
        </div>
        <SwitchRow checked={cf.whitelistFollowing} onChange={() => persistCf({ whitelistFollowing: !cf.whitelistFollowing })} title="始终放行已关注账号"
          desc="已关注的账号在评论区不会被屏蔽。" />

        <label className="field-label xenv-set-label" style={{ marginTop: 14 }}>自定义规则 <span className="field-count">每行一条，支持关键词或 /正则/ · 失焦自动保存</span></label>
        <textarea className="text-area xenv-set-text" rows={3} value={rulesText}
          placeholder={'例如：\n加我vx\n/免费领取\\s*空投/'}
          onChange={(e) => setRulesText(e.target.value)}
          onBlur={() => persistCf({ customRules: rulesText.split('\n').map((x) => x.trim()).filter(Boolean) })} />

        <label className="field-label xenv-set-label" style={{ marginTop: 12 }}>白名单账号 <span className="field-count">每行一个 @handle</span></label>
        <textarea className="text-area xenv-set-text" rows={2} value={handlesText} placeholder="@somebody"
          onChange={(e) => setHandlesText(e.target.value)}
          onBlur={() => persistCf({ whitelistHandles: handlesText.split('\n').map((x) => x.trim()).filter(Boolean) })} />

        <label className="field-label xenv-set-label" style={{ marginTop: 12 }}>白名单域名 <span className="field-count">包含该域名的回复不屏蔽</span></label>
        <textarea className="text-area xenv-set-text" rows={2} value={domainsText} placeholder="github.com"
          onChange={(e) => setDomainsText(e.target.value)}
          onBlur={() => persistCf({ whitelistDomains: domainsText.split('\n').map((x) => x.trim()).filter(Boolean) })} />
      </div>
    </>
  )
}
