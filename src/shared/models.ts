import { PROVIDER_META, Provider } from './types'

function baseFromChatUrl(url: string): string {
  return (url || '').trim().replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '')
}

function unique(list: string[]): string[] {
  return [...new Set(list.map((x) => x.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))
}

// 用用户自己的 Key 拉取各平台最新模型列表（各平台 /models 接口）
export async function fetchProviderModels(provider: Provider, apiKey: string, baseUrl?: string): Promise<string[]> {
  const meta = PROVIDER_META[provider]
  const key = (apiKey || '').trim()
  if (!key) throw new Error('请先填写 API Key，再用它拉取最新模型')

  if (meta.kind === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=1000`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Gemini 返回 ${res.status}：${(await res.text()).slice(0, 160)}`)
    const data: any = await res.json()
    const ids = (data.models || [])
      .filter((m: any) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => String(m.name || '').replace(/^models\//, ''))
    const list = unique(ids)
    if (!list.length) throw new Error('Gemini 未返回可用模型')
    return list
  }

  if (meta.kind === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=1000', {
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    })
    if (!res.ok) throw new Error(`Anthropic 返回 ${res.status}：${(await res.text()).slice(0, 160)}`)
    const data: any = await res.json()
    const list = unique((data.data || []).map((m: any) => String(m.id || '')))
    if (!list.length) throw new Error('Anthropic 未返回可用模型')
    return list
  }

  const base = meta.kind === 'custom'
    ? baseFromChatUrl(baseUrl || '')
    : baseFromChatUrl(meta.url || '')
  if (!base) throw new Error('请先在下方填写完整的 API 地址')

  const res = await fetch(`${base}/models`, {
    headers: { Authorization: `Bearer ${key}` },
  })
  if (!res.ok) throw new Error(`${meta.label} 返回 ${res.status}：${(await res.text()).slice(0, 160)}`)
  const data: any = await res.json()
  const raw = data?.data ?? data?.models ?? []
  const list = unique(raw.map((m: any) => typeof m === 'string' ? m : String(m?.id || m?.name || '')))
  if (!list.length) throw new Error(`${meta.label} 未返回可用模型（部分平台不开放 /models）`)
  return list
}
