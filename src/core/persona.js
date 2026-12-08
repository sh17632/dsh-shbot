/**
 * 人设：基础信息 + 人设基调 + 小目条池。
 *
 * 渲染规则：
 * - 名字 / 人设原文 / 基调始终出现在系统提示词里；
 * - 小目条按关键词命中注入（关键词或首字母命中），没有命中时退回前 N 条；
 * - 全量原文可预览，方便核对最终注入的样子。
 */
import { PINYIN } from '../dsh/pinyin.js'

export const GENDERS = ['female', 'male', 'neutral']

export function defaultProfile(name = '香雪') {
  return {
    name,
    gender: 'female',
    playerName: '',
    persona: '',
    brief: '',
    voice: { self: '', catchphrases: [], examples: [] },
    facts: [],
  }
}

function normalizeVoice(raw) {
  const voice = raw && typeof raw === 'object' ? raw : {}
  const examples = Array.isArray(voice.examples)
    ? voice.examples
        .map((item) => ({
          user: String(item?.user ?? '').trim().slice(0, 200),
          her: String(item?.her ?? '').trim().slice(0, 400),
        }))
        .filter((item) => item.user && item.her)
        .slice(0, 8)
    : []
  return {
    self: String(voice.self ?? '').trim().slice(0, 20),
    catchphrases: Array.isArray(voice.catchphrases)
      ? voice.catchphrases.map((item) => String(item).trim()).filter(Boolean).slice(0, 8)
      : [],
    examples,
  }
}

export function normalizeProfile(raw, fallbackName = '香雪') {
  const base = defaultProfile(fallbackName)
  if (!raw || typeof raw !== 'object') return base
  const profile = {
    ...base,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : base.name,
    gender: GENDERS.includes(raw.gender) ? raw.gender : base.gender,
    playerName: typeof raw.playerName === 'string' ? raw.playerName : '',
    persona: typeof raw.persona === 'string' ? raw.persona : '',
    brief: typeof raw.brief === 'string' ? raw.brief : '',
    voice: normalizeVoice(raw.voice),
    facts: [],
  }
  if (Array.isArray(raw.facts)) {
    profile.facts = raw.facts
      .filter((fact) => fact && typeof fact.text === 'string' && fact.text.trim())
      .map((fact) => ({
        id: String(fact.id ?? `f_${Math.random().toString(36).slice(2, 8)}`),
        text: String(fact.text).trim().slice(0, 300),
        keys: Array.isArray(fact.keys) ? fact.keys.map(String).filter(Boolean).slice(0, 12) : [],
        who: fact.who === 'you' ? 'you' : 'her',
        enabled: fact.enabled !== false,
        createdAt: fact.createdAt ?? new Date().toISOString(),
      }))
  }
  return profile
}

/** 拼音首字母：汉字取表，拉丁字母原样，其余忽略。 */
export function initialsOf(text) {
  const out = []
  for (const char of String(text ?? '').toLowerCase()) {
    if (/[a-z0-9]/.test(char)) out.push(char)
    else if (PINYIN[char]) out.push(PINYIN[char])
  }
  return out.join('')
}

function factKeys(fact) {
  return [fact.text, ...(fact.keys ?? [])]
}

/** 关键词或首字母命中：搜索词短则包含匹配，整句则判断句子是否含关键词。 */
export function factMatches(fact, query) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return false
  for (const key of factKeys(fact)) {
    const text = String(key).toLowerCase()
    if (text.includes(q) || q.includes(text)) return true
    const keyInitials = initialsOf(key)
    if (keyInitials && (q.includes(keyInitials) || keyInitials.includes(q))) return true
  }
  return false
}

export function matchFacts(profile, query) {
  return (profile.facts ?? []).filter((fact) => fact.enabled !== false && factMatches(fact, query))
}

export function pronounFor(profile) {
  if (profile.gender === 'male') return '他'
  if (profile.gender === 'neutral') return 'TA'
  return '她'
}

/**
 * 渲染最终注入的人设文本。
 * @param {object} profile
 * @param {{ matched?: object[], fallbackFacts?: number }} [options]
 */
export function renderPersona(profile, options = {}) {
  const pronoun = pronounFor(profile)
  const lines = []
  const name = profile.name || '她'

  const persona = profile.persona?.trim()
  lines.push(persona ? `你是${name}。${persona}` : `你是${name}，一个有自己的性格和说话方式的角色。`)

  if (profile.brief?.trim()) {
    lines.push('')
    lines.push('[性格与说话方式]')
    lines.push(profile.brief.trim())
  }

  const voice = profile.voice ?? { self: '', catchphrases: [], examples: [] }
  const voiceLines = []
  if (voice.self) voiceLines.push(`自称「${voice.self}」`)
  if (voice.catchphrases.length > 0) voiceLines.push(`口头禅：${voice.catchphrases.map((item) => `「${item}」`).join('、')}`)
  voiceLines.push('保持这个人设的语气；不要客服腔，不要解释设定，不要提自己是 AI 或模型。')
  lines.push('')
  lines.push('[口吻]')
  lines.push(voiceLines.join('；'))
  if (voice.examples.length > 0) {
    lines.push('')
    lines.push('[示例]')
    for (const example of voice.examples) {
      lines.push(`用户：${example.user}`)
      lines.push(`角色：${example.her}`)
    }
  }

  const enabled = (profile.facts ?? []).filter((fact) => fact.enabled !== false)
  let facts = options.matched
  if (!Array.isArray(facts)) {
    const limit = Math.max(0, options.fallbackFacts ?? 8)
    facts = enabled.slice(0, limit)
  }

  const her = facts.filter((fact) => fact.who !== 'you')
  const you = facts.filter((fact) => fact.who === 'you')
  if (her.length > 0) {
    lines.push('')
    lines.push(`[关于${name}]`)
    for (const fact of her) lines.push(`- ${fact.text}`)
  }
  if (you.length > 0) {
    lines.push('')
    lines.push(`[关于${profile.playerName || '你'}]`)
    for (const fact of you) lines.push(`- ${fact.text}`)
  }

  return lines.join('\n')
}

/**
 * 从一轮用户输入里检测“设定换了”的候选（待确认）。
 * 只做保守的规则命中：同一关键词 + 换新措辞。
 */
export function detectPending(profile, userText) {
  const text = String(userText ?? '').trim()
  if (!text) return []

  // 1) 明确的主语 + 更换措辞：「我手机换成安卓了」「你的手机改成 iPhone 了」
  const swap = text.match(/(我|我的|你|你的)([^，。！？,.!?\s]{1,10}?)(?:换成|改成|变成|现在是|已经是?)([^，。！？,.!?\s]{1,16})/)
  if (swap) {
    const owner = swap[1].startsWith('你') ? 'her' : 'you'
    const field = swap[2].replace(/^的/, '')
    const value = swap[3].replace(/[了呀啊]$/, '')
    if (field && value && !['什么', '啥', '哪', '谁'].includes(value)) {
      const keys = [field]
      const existing = (profile.facts ?? []).find((fact) =>
        fact.enabled !== false
        && (fact.who === 'you' ? 'you' : 'her') === owner
        && ((fact.keys ?? []).some((key) => key.includes(field) || field.includes(key))
          || String(fact.text ?? '').includes(field)),
      )
      return [{
        text: `${field}：${value}`,
        keys,
        who: owner,
        replaces: existing?.id ?? null,
        reason: `检测到${owner === 'you' ? '你' : '她'}的「${field}」变成「${value}」`,
      }]
    }
  }

  // 2) 兜底：同关键词 + 换新措辞，沿用原条目的归属
  const cue = /(换|改成|变成|现在是|新买|买了|升级|不用了)/
  if (!cue.test(text)) return []
  const results = []
  for (const fact of profile.facts ?? []) {
    if (fact.enabled === false) continue
    const candidates = (fact.keys ?? []).length > 0
      ? fact.keys
      : [String(fact.text ?? '').split(/[：:，,\s]/)[0]]
    const hit = candidates.find((key) => key && text.includes(key))
    if (!hit) continue
    results.push({
      text: text.slice(0, 200),
      keys: [hit],
      who: fact.who,
      replaces: fact.id,
      reason: `提到「${hit}」且像是换了新的`,
    })
  }
  return results
}

/** 合并一条事实：同关键词的旧条会停用，新条追加。 */
export function applyFactChange(profile, fact) {
  const next = { ...profile, facts: [...(profile.facts ?? [])] }
  if (fact.replaces) {
    next.facts = next.facts.map((item) => (item.id === fact.replaces ? { ...item, enabled: false } : item))
  }
  next.facts.push({
    id: `f_${Math.random().toString(36).slice(2, 10)}`,
    text: fact.text,
    keys: fact.keys ?? [],
    who: fact.who === 'you' ? 'you' : 'her',
    enabled: true,
    createdAt: new Date().toISOString(),
  })
  return next
}
