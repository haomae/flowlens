import { DEFAULT_SETTINGS, DEFAULT_VOICE, isEmptyVoice, Settings } from './types'

const KEY = 'settings'

export async function getSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(KEY)
  const s: Settings = { ...DEFAULT_SETTINGS, ...(r[KEY] || {}) }
  // 迁移：历史遗留的空白档案自动填充默认人设；用户已自定义的档案保持不动
  if (!Array.isArray(s.voices) || s.voices.length === 0) {
    s.voices = [{ ...DEFAULT_VOICE }]
    s.activeVoiceIndex = 0
  } else {
    s.voices = s.voices.map((v, i) => (i === 0 && isEmptyVoice(v) ? { ...DEFAULT_VOICE } : v))
  }
  return s
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set({ [KEY]: s })
}
