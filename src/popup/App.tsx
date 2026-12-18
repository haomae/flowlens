import { useEffect, useState } from 'react'
import { Alert, Button, Card, Space, Statistic, Tag, Typography } from 'antd'
import { SettingOutlined, FireOutlined, UserOutlined } from '@ant-design/icons'
import { DEFAULT_SETTINGS, Settings, getActiveVoice } from '../shared/types'
import { getSettings } from '../shared/storage'
import './popup.css'

const TONE: Record<string, string> = { adaptive: '自适应', humor: '幽默', opinion: '观点' }

export default function App() {
  const [s, setS] = useState<Settings>(DEFAULT_SETTINGS)
  const [used, setUsed] = useState(0)

  useEffect(() => {
    getSettings().then(setS)
    chrome.storage.local.get('usage').then((r) => {
      if (r.usage?.date === new Date().toDateString()) setUsed(r.usage.count)
    })
  }, [])

  const openOptions = () => chrome.runtime.openOptionsPage()
  const openViral = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (tab?.id && /^https:\/\/(x|twitter)\.com\//.test(tab.url ?? '')) {
        // 已有内容脚本时不要重复注入，避免两个榜单实例打架
        let alive = false
        try { await chrome.tabs.sendMessage(tab.id, { type: 'XENV_PING' }); alive = true } catch { alive = false }
        if (!alive) {
          const file = chrome.runtime.getManifest().content_scripts?.[0]?.js?.[0]
          if (file) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] }).catch(() => {})
        }
        // 注入是异步动态加载，短暂重试发送消息
        for (let i = 0; i < 5; i++) {
          try {
            await chrome.tabs.sendMessage(tab.id, { type: 'XENV_OPEN_SETTINGS' })
            window.close()
            return
          } catch {
            await new Promise((r) => setTimeout(r, 250))
          }
        }
      }
    } catch { /* 页面没有内容脚本时回退到设置页 */ }
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/index.html#viral') })
  }
  const voice = getActiveVoice(s)

  return (
    <div className="wrap">
      <div className="head-row">
        <Typography.Title level={4} style={{ margin: 0, fontFamily: 'Georgia, "Songti SC", serif' }}>
          FlowLens
        </Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 11 }}>v0.1.0</Typography.Text>
      </div>

      <Space size={10} style={{ width: '100%', marginBottom: 12 }}>
        <Card size="small" style={{ flex: 1 }}>
          <Statistic title="今日已用" value={used} valueStyle={{ fontSize: 24 }} />
        </Card>
        <Card size="small" style={{ flex: 1 }}>
          <Statistic title="每日上限" value={s.dailyLimit || '∞'} valueStyle={{ fontSize: 24 }} />
        </Card>
      </Space>

      <Card size="small" style={{ marginBottom: 12 }}>
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          <Space size={6} wrap>
            <UserOutlined style={{ color: '#4a9bf5' }} />
            <Typography.Text strong>{voice.name || '默认档案'}</Typography.Text>
            <Tag color="gold">{voice.toneTag || '未设置'}</Tag>
            <Tag>{TONE[s.defaultTone]}</Tag>
          </Space>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            写作样本 {voice.samples.length}/10 · 生成后仍需手动发送
          </Typography.Text>
        </Space>
      </Card>

      <Alert
        style={{ marginBottom: 12 }}
        type={s.apiKey ? 'success' : 'error'}
        showIcon
        message={s.apiKey ? 'API Key 已配置' : '未配置 API Key'}
        description={s.apiKey ? undefined : '请先在设置中心填写模型 API Key'}
      />

      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        <Button type="primary" block icon={<SettingOutlined />} onClick={openOptions}>打开设置中心</Button>
        <Button block icon={<FireOutlined />} onClick={openViral}>爆款监测设置（页面悬浮）</Button>
      </Space>

      <Typography.Text type="secondary" style={{ display: 'block', fontSize: 10.5, textAlign: 'center', marginTop: 10 }}>
        本插件：FlowLens · 爆款监测由本插件提供
      </Typography.Text>

      <Typography.Paragraph type="secondary" className="note">
        在 x.com 推文操作栏点击「AI」生成回复<br />所有内容需手动确认后发送
      </Typography.Paragraph>
    </div>
  )
}
