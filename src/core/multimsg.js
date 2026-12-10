/**
 * 多条消息与主动开口：纯判定。
 *
 * 只做"该不该发、发几条、拿什么当由头"，不碰网络、不碰会话。
 */
import { jaccard } from './tokenize.js'

export const FOLLOW_UP_DEFAULTS = {
  enabled: true,
  chance: 0.35,
  secondChance: 0.15,
  max: 2,
  gapMinMs: 1500,
  gapMaxMs: 4000,
  maxChars: 20,
}

export const PROACTIVE_DEFAULTS = {
  enabled: false,
  idleMinutes: 25,
  cooldownMinutes: 90,
  dailyLimit: 3,
  quietStart: 0,
  quietEnd: 7,
  maxParts: 2,
  gapMinMs: 2000,
  gapMaxMs: 5000,
  maxChars: 24,
}

const clampNum = (value, lo, hi, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
}

export function normalizeFollowUpConfig(raw = {}) {
  const base = { ...FOLLOW_UP_DEFAULTS, ...(raw ?? {}) }
  return {
    enabled: base.enabled !== false,
    chance: clampNum(base.chance, 0, 1, FOLLOW_UP_DEFAULTS.chance),
    secondChance: clampNum(base.secondChance, 0, 1, FOLLOW_UP_DEFAULTS.secondChance),
    max: Math.round(clampNum(base.max, 1, 3, FOLLOW_UP_DEFAULTS.max)),
    gapMinMs: Math.round(clampNum(base.gapMinMs, 300, 30000, FOLLOW_UP_DEFAULTS.gapMinMs)),
    gapMaxMs: Math.round(clampNum(base.gapMaxMs, 300, 60000, FOLLOW_UP_DEFAULTS.gapMaxMs)),
    maxChars: Math.round(clampNum(base.maxChars, 4, 60, FOLLOW_UP_DEFAULTS.maxChars)),
  }
}

export function normalizeProactiveConfig(raw = {}) {
  const base = { ...PROACTIVE_DEFAULTS, ...(raw ?? {}) }
  return {
    enabled: base.enabled === true,
    idleMinutes: Math.round(clampNum(base.idleMinutes, 5, 720, PROACTIVE_DEFAULTS.idleMinutes)),
    cooldownMinutes: Math.round(clampNum(base.cooldownMinutes, 10, 1440, PROACTIVE_DEFAULTS.cooldownMinutes)),
    dailyLimit: Math.round(clampNum(base.dailyLimit, 1, 10, PROACTIVE_DEFAULTS.dailyLimit)),
    quietStart: Math.round(clampNum(base.quietStart, 0, 23, PROACTIVE_DEFAULTS.quietStart)),
    quietEnd: Math.round(clampNum(base.quietEnd, 1, 24, PROACTIVE_DEFAULTS.quietEnd)),
    maxParts: Math.round(clampNum(base.maxParts, 1, 3, PROACTIVE_DEFAULTS.maxParts)),
    gapMinMs: Math.round(clampNum(base.gapMinMs, 300, 30000, PROACTIVE_DEFAULTS.gapMinMs)),
    gapMaxMs: Math.round(clampNum(base.gapMaxMs, 300, 60000, PROACTIVE_DEFAULTS.gapMaxMs)),
    maxChars: Math.round(clampNum(base.maxChars, 4, 80, PROACTIVE_DEFAULTS.maxChars)),
  }
}

/** 现在是不是安静时段（支持跨零点） */
export function isQuietHour(hour, start, end) {
  const h = Number(hour)
  const s = Number(start)
  const e = Number(end)
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(e) || s === e) return false
  return s < e ? (h >= s && h < e) : (h >= s || h < e)
}

/**
 * 主回复之后要不要补一句。
 * @returns {{ send: boolean, reason: string }}
 */
export function decideFollowUp({ decision = null, emotion = null, config = {}, random = Math.random } = {}) {
  const cfg = normalizeFollowUpConfig(config)
  if (!cfg.enabled) return { send: false, reason: 'disabled' }
  if (decision?.closing) return { send: false, reason: 'closing' }
  if (Number(emotion?.valence ?? 0) < 0) return { send: false, reason: 'low-mood' }
  if (decision?.mode === 'deflect') return { send: false, reason: 'deflect' }
  if (random() >= cfg.chance) return { send: false, reason: 'chance' }
  return { send: true, reason: 'chance-hit' }
}

/** 第二条补话的概率（比第一条低） */
export function decideSecondFollowUp({ config = {}, random = Math.random } = {}) {
  const cfg = normalizeFollowUpConfig(config)
  if (!cfg.enabled || cfg.max < 2) return { send: false, reason: 'disabled' }
  if (random() >= cfg.secondChance) return { send: false, reason: 'chance' }
  return { send: true, reason: 'chance-hit' }
}

/** 返回两次发送之间的随机间隔 */
export function gapFor(config = {}, random = Math.random) {
  const cfg = normalizeFollowUpConfig(config)
  const lo = Math.min(cfg.gapMinMs, cfg.gapMaxMs)
  const hi = Math.max(cfg.gapMinMs, cfg.gapMaxMs)
  return Math.round(lo + (hi - lo) * random())
}

/**
 * 现在该不该主动开口。
 * @returns {{ send: boolean, reason: string }}
 */
export function shouldProactive({
  now = Date.now(),
  lastUserAt = null,
  lastProactiveAt = null,
  todayCount = 0,
  schedule = null,
  emotion = null,
  config = {},
  hour = null,
} = {}) {
  const cfg = normalizeProactiveConfig(config)
  if (!cfg.enabled) return { send: false, reason: 'disabled' }
  const h = Number.isFinite(Number(hour)) ? Number(hour) : new Date(now).getHours()
  if (isQuietHour(h, cfg.quietStart, cfg.quietEnd)) return { send: false, reason: 'quiet-hours' }
  if (Number(emotion?.valence ?? 0) < 0) return { send: false, reason: 'low-mood' }
  if (!Number.isFinite(Number(lastUserAt))) return { send: false, reason: 'no-user-history' }
  if (now - Number(lastUserAt) < cfg.idleMinutes * 60_000) return { send: false, reason: 'too-soon' }
  if (Number.isFinite(Number(lastProactiveAt)) && now - Number(lastProactiveAt) < cfg.cooldownMinutes * 60_000) {
    return { send: false, reason: 'cooldown' }
  }
  if (Number(todayCount) >= cfg.dailyLimit) return { send: false, reason: 'daily-limit' }
  // 她手上有事就不打扰自己
  const busy = Array.isArray(schedule?.items)
    && schedule.items.some((item) => item.status === 'doing')
  if (busy) return { send: false, reason: 'busy' }
  return { send: true, reason: 'ok' }
}

/**
 * 挑一个"由头"。
 * 优先级：日程里刚做完的事 > 当前地点 > 最近的事件记忆。
 */
export function pickTopic({ schedule = null, scene = null, places = [], memories = [], now = Date.now() } = {}) {
  const items = Array.isArray(schedule?.items) ? schedule.items : []
  const done = items.filter((item) => item.status === 'done' && String(item.what ?? '').trim())
  if (done.length > 0) {
    const item = done[done.length - 1]
    return { kind: 'schedule', text: String(item.what).trim(), place: item.place ?? null }
  }
  const doing = items.filter((item) => item.status === 'doing' && String(item.what ?? '').trim())
  if (doing.length > 0) {
    return { kind: 'schedule-doing', text: String(doing[0].what).trim(), place: doing[0].place ?? null }
  }
  const placeName = String(scene?.place ?? '').trim()
  if (placeName) {
    return { kind: 'place', text: placeName, place: placeName }
  }
  const episodes = (Array.isArray(memories) ? memories : [])
    .filter((record) => record?.kind === 'episode' && String(record.text ?? '').trim())
  if (episodes.length > 0) {
    const latest = episodes[episodes.length - 1]
    return { kind: 'memory', text: String(latest.text).trim().slice(0, 30), place: null }
  }
  return null
}

/** 两句话太像就不发 */
export function tooSimilar(a, b, threshold = 0.6) {
  const left = String(a ?? '').trim()
  const right = String(b ?? '').trim()
  if (!left || !right) return false
  return jaccard(left, right) >= threshold
}

/** 校验一条待发消息：长度、空、相似度 */
export function acceptOutgoing(text, { previous = [], maxChars = 20 } = {}) {
  const value = String(text ?? '').trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '')
  if (!value) return { ok: false, reason: 'empty' }
  if (value.length > maxChars) return { ok: false, reason: 'too-long' }
  for (const item of previous) {
    if (tooSimilar(value, item)) return { ok: false, reason: 'too-similar' }
  }
  return { ok: true, text: value }
}

/** 补话的生成提示词（通用写法，不写死性别/世界观） */
export function buildFollowUpPrompt({ lastLine = '', userText = '', scene = '', topic = null, maxChars = 20 } = {}) {
  return [
    '接着刚才那句话，再补一句很短的话。',
    `上一句：${String(lastLine ?? '').slice(0, 80)}`,
    userText ? `对方刚才说：${String(userText ?? '').slice(0, 80)}` : '',
    scene ? `场景：${String(scene ?? '').slice(0, 80)}` : '',
    topic ? `可以提到的由头：${String(topic).slice(0, 30)}` : '',
    '规则：',
    `- 不超过 ${maxChars} 个字，一句话；`,
    '- 用角色自己的口吻直接说出口的话，像发消息；',
    '- 不要旁白、不要动作描写、不要第三人称叙述；',
    '- 像想到什么就说什么，不要总结、不要重复上一句；',
    '- 不要提问，不要解释设定；',
    '- 只输出这句话本身。',
  ].filter(Boolean).join('\n')
}

/** 主动开口的生成提示词 */
export function buildProactivePrompt({ topic = null, scene = '', timeText = '', maxChars = 24 } = {}) {
  return [
    '对方有一阵没说话了。主动发一条消息。',
    topic?.text ? `由头：${topic.text}` : '',
    scene ? `你现在：${String(scene).slice(0, 60)}` : '',
    timeText ? `时间：${timeText}` : '',
    '规则：',
    `- 不超过 ${maxChars} 个字；`,
    '- 用角色自己的口吻直接说出口的话，像发消息；',
    '- 不要旁白、不要动作描写、不要第三人称叙述；',
    '- 像顺手分享一件事，不要"在吗"、不要追问对方为什么不回；',
    '- 可以提上面那个由头，但别写得像汇报；',
    '- 只输出这句话本身。',
  ].filter(Boolean).join('\n')
}
