/**
 * 回合分析器（analyzer）：一轮对话的旁路分析。
 *
 * 一次调用同时产出三块互相独立的结果：
 *   - emotion：情绪增量（不是绝对值）
 *   - scene.changes：场景变化事件（只报变化，不复述当前场景）
 *   - 路由信号：together（在不在一起）、run.canon（要不要去挖她的设定）
 *
 * 设计约束：
 *   - 只报「变化」，避免模型照抄上一轮而看不出变化；
 *   - 每条变化都能被 validateChanges 校验，过不了就丢弃，不污染状态；
 *   - 解析失败返回 null，由调用方决定回退，绝不抛到对话链路。
 *
 * 影子模式下本模块只负责「判断」，应用与否由宿主决定。
 */
import { applySceneChanges } from './scene.js'

export const CHANGE_TYPES = ['join', 'leave', 'move', 'activity', 'intent']
export const EMOTION_FIELDS = ['affection', 'trust', 'valence', 'arousal', 'dominance']


function asString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function parseJson(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1] : text
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(candidate.slice(start, end + 1))
  } catch {
    return null
  }
}

/** 提示词模板来自配置，占位符：{user} {assistant} {emotion} {scene}。 */
export function buildAnalyzerPrompt({ template, userText, assistantText, emotion, scene, gapText = '' }) {
  return String(template ?? '')
    .replaceAll('{user}', String(userText ?? ''))
    .replaceAll('{assistant}', String(assistantText ?? ''))
    .replaceAll('{emotion}', JSON.stringify(emotion ?? {}))
    .replaceAll('{scene}', JSON.stringify(scene ?? {}))
    .replaceAll('{gap}', String(gapText ?? ''))
}

/** 情绪增量：只保留有限且非零的字段。 */
function normalizeEmotion(input) {
  if (!input || typeof input !== 'object') return null
  const source = input.delta && typeof input.delta === 'object' ? input.delta : input
  const delta = {}
  for (const field of EMOTION_FIELDS) {
    const value = Number(source?.[field])
    if (Number.isFinite(value) && value !== 0) delta[field] = value
  }
  if (Object.keys(delta).length === 0) return null
  return { delta, reason: asString(input.reason).slice(0, 200) }
}

/** 谁：归一成 her / him / both / 名字。代词和别名都映射到角色键。 */
function normalizeWho(value) {
  const list = Array.isArray(value) ? value : (value ? [value] : [])
  const mapped = []
  for (const item of list) {
    const name = asString(item)
    if (!name) continue
    if (name === 'her' || name === '她' || name === '我' || name === '自己' || name === '本小姐') mapped.push('her')
    else if (name === 'him' || name === '他' || name === '你' || name === '用户') mapped.push('him')
    else if (name === 'both' || name === 'all' || name === '我们' || name === '两人' || name === '大家') mapped.push('both')
    else mapped.push(name.slice(0, 12))
  }
  const unique = [...new Set(mapped)]
  if (unique.length === 0) return 'both'
  if (unique.includes('both')) return 'both'
  // 「她和他」= 两人一起
  if (unique.includes('her') && unique.includes('him')) return 'both'
  return unique[0]
}

/** 把模型给的 changes 规整成固定形状；形状不对的直接丢掉。 */
export function normalizeChanges(input, { maxChanges = 6, maxChars = 30, intentsMaxChars = 80, activityMaxChars = 12 } = {}) {
  const list = Array.isArray(input) ? input : []
  const out = []
  const dropped = []
  for (const item of list) {
    if (out.length >= maxChanges) {
      dropped.push({ change: item, reason: 'over-limit' })
      continue
    }
    const type = asString(item?.type)
    if (!CHANGE_TYPES.includes(type)) {
      dropped.push({ change: item, reason: 'unknown-type' })
      continue
    }
    const change = { type, who: normalizeWho(item?.who) }
    if (type === 'move') {
      change.to = asString(item?.to).slice(0, maxChars)
      if (!change.to) {
        dropped.push({ change: item, reason: 'no-target' })
        continue
      }
      // 可选：这一处挂在哪个已知地点下面（「客厅」属于「某某家」）
      const parent = asString(item?.parent).slice(0, 30)
      if (parent) change.parent = parent
    }
    if (type === 'activity') {
      // 只写动作，别写旁白：实测出现过「正往书房走，嘴上说着这就过去」
      change.text = asString(item?.text).slice(0, Math.min(activityMaxChars, maxChars))
      if (!change.text) {
        dropped.push({ change: item, reason: 'no-text' })
        continue
      }
    }
    if (type === 'intent') {
      // 空字符串是合法输入：表示计划全部作废
      if (typeof item?.text !== 'string') {
        dropped.push({ change: item, reason: 'no-text' })
        continue
      }
      // 完整路线可能比单个事件长
      change.text = item.text.trim().slice(0, intentsMaxChars)
    }
    if (type === 'join' || type === 'leave') {
      // 进出场必须点名是谁；「两人一起加入/离开」没有意义
      if (!change.who || change.who === 'both') {
        dropped.push({ change: item, reason: 'no-who' })
        continue
      }
    }
    out.push(change)
  }
  return { changes: out, dropped }
}

/**
 * 用当前场景状态校验变化事件。
 * v2 起场景按人分状态，校验逻辑统一在 scene.applySceneChanges 里，
 * 这里只做一层转发，保持对外的返回形状。
 */
export function validateChanges(state, changes) {
  const result = applySceneChanges(state ?? {}, changes, Date.now())
  return {
    applied: result.applied,
    dropped: result.dropped,
    scene: result.scene,
  }
}

/**
 * 解析模型输出。
 * 任何一块缺失都不影响其他块；完全不是 JSON 时返回 null。
 */
export function parseAnalysis(raw, { maxChanges = 6, maxChars = 30, intentsMaxChars = 80 } = {}) {
  const data = parseJson(raw)
  if (!data || typeof data !== 'object') return null

  const sceneInput = data.scene
  const rawChanges = Array.isArray(sceneInput)
    ? sceneInput
    : (Array.isArray(sceneInput?.changes) ? sceneInput.changes : [])
  const normalized = normalizeChanges(rawChanges, { maxChanges, maxChars, intentsMaxChars })

  const together = data.together === true ? true : (data.together === false ? false : null)

  // 她描述/想象出来的空间细节：只收长期存在的物件，最多 3 条
  const placeDetails = (Array.isArray(data.placeDetails) ? data.placeDetails : [])
    .map((item) => asString(item).slice(0, 24))
    .filter(Boolean)
    .slice(0, 3)

  let canon = null
  const run = data.run
  if (run && typeof run === 'object' && typeof run.canon === 'boolean') canon = run.canon
  else if (typeof data.canon === 'boolean') canon = data.canon

  return {
    emotion: normalizeEmotion(data.emotion),
    changes: normalized.changes,
    dropped: normalized.dropped,
    together,
    placeDetails,
    canon,
  }
}

/** 诊断用的一句话描述。 */
export function describeChange(change) {
  if (!change) return ''
  const raw = change.who
  const who = Array.isArray(raw)
    ? raw.join('、')
    : (typeof raw === 'string' && raw && raw !== 'both' ? raw : '')
  if (change.type === 'move') return `move ${who}→${change.to ?? ''}`.trim()
  if (change.type === 'activity') return `activity ${who}:${change.text ?? ''}`.trim()
  if (change.type === 'intent') return `intent ${change.text ? change.text : '(clear)'}`
  return `${change.type} ${who}`.trim()
}
