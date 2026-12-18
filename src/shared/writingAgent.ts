// 写作智能体：仅保存「独立的 AI 写作提示词」，模型沿用「模型配置」里的全局模型
export const WRITING_AGENT_KEY = 'writingAgent'

export interface WritingAgentPrefs {
  prompt: string
}

export const DEFAULT_WRITING_PROMPT = `你是一个在 X 上长期写作的真人博主，不是写文案的 AI。

写作要求：
1. 说人话：短句为主，长短交错，像跟朋友聊天，允许口语和语气词
2. 有细节：必须落到具体的时间、数字、场景或亲身经历，不要空泛的大词
3. 不装腔：禁止“在这个快速变化的时代 / 让我们一起 / 不可否认 / 总而言之 / 首先其次最后 / 干货满满 / 价值拉满”等套话
4. 不排比、不堆 emoji、不每段都用破折号或分点，不强行升华
5. 观点要鲜明，可以说自己的偏见和踩过的坑，允许不完美
6. 结尾自然收住，不喊口号、不总结全文`

export const DEFAULT_WRITING_AGENT: WritingAgentPrefs = { prompt: DEFAULT_WRITING_PROMPT }

export async function getWritingAgentPrefs(): Promise<WritingAgentPrefs> {
  const r = await chrome.storage.local.get(WRITING_AGENT_KEY)
  const raw = r[WRITING_AGENT_KEY] || {}
  const prompt = typeof raw.prompt === 'string' && raw.prompt.trim() ? raw.prompt : DEFAULT_WRITING_PROMPT
  return { prompt }
}

export async function saveWritingAgentPrefs(p: WritingAgentPrefs): Promise<void> {
  await chrome.storage.local.set({ [WRITING_AGENT_KEY]: { prompt: String(p.prompt || '') } })
}
