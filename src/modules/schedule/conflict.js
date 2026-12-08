/**
 * 交互冲突：用户来了，但角色手上有事。
 *
 * 优先级不是固定的：看这件事多重要、她当时心情、之前发生过什么。
 * 模型判不出来就用权重兜底（resolveByWeight）。
 */
import { DEFAULT_WINDOWS, resolveByWeight } from './model.js'

export const CONFLICT_SYSTEM = '只输出 JSON，不解释。'

export function buildConflictPrompt({
  item = null,
  userText = '',
  emotion = {},
  memories = [],
  windows = DEFAULT_WINDOWS,
} = {}) {
  const mood = [
    `affection ${Number(emotion.affection ?? 0).toFixed(0)}`,
    `trust ${Number(emotion.trust ?? 0).toFixed(2)}`,
    `valence ${Number(emotion.valence ?? 0).toFixed(2)}`,
    `arousal ${Number(emotion.arousal ?? 0).toFixed(2)}`,
    `dominance ${Number(emotion.dominance ?? 0).toFixed(2)}`,
  ].join(' / ')
  const notes = (Array.isArray(memories) ? memories : []).filter(Boolean).slice(0, 4)

  return [
    '角色手上有事，用户这个时候来找。判断角色会怎么选。',
    `角色原来的安排：${String(item?.what ?? '').slice(0, 30)}（${item?.kind ?? 'own'}，重要度 ${Number(item?.weight ?? 0.5).toFixed(1)}）`,
    `用户说：${String(userText ?? '').slice(0, 120)}`,
    `角色现在的状态：${mood}`,
    notes.length > 0 ? '最近相关的事：' : '',
    ...notes.map((line) => `- ${line}`),
    '选项：',
    '- interrupt：放下自己的事，先陪用户',
    '- postpone：自己的事改到后面的时段',
    '- invite：不放下，但拉着用户一起',
    '- keep：不打断，让用户等一会儿',
    '规则：',
    '- 答应过的事（commitment）不能因为用户一句话就放下；',
    '- 心情差、信任低时，更可能坚持自己的安排；',
    '- 心情好、关系近时，更可能 invite；',
    `- 改时段只能从这些里选：${windows.join('、')}；`,
    '只输出 JSON：{"action":"interrupt|postpone|invite|keep","to":"新时段或空","reason":"一句话"}',
  ].filter(Boolean).join('\n')
}

export function parseConflict(raw) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    const action = String(data?.action ?? '').trim()
    if (!['interrupt', 'postpone', 'invite', 'keep'].includes(action)) return null
    return {
      action,
      to: String(data?.to ?? '').trim(),
      reason: String(data?.reason ?? '').trim().slice(0, 60),
    }
  } catch {
    return null
  }
}

/** 兜底：模型没给或给了看不懂的东西 */
export function fallbackConflict(item, { urgent = false } = {}) {
  const action = resolveByWeight(item, { urgent })
  return { action, to: '', reason: '按权重兜底', fallback: true }
}

/** 把决定落到条目上 */
export function applyConflict(item, decision, { windows = DEFAULT_WINDOWS } = {}) {
  if (!item || !decision) return item
  if (decision.action === 'interrupt') {
    return { ...item, status: 'cancelled', reason: '被用户打断' }
  }
  if (decision.action === 'postpone') {
    const to = windows.includes(decision.to) ? decision.to : null
    if (to) return { ...item, window: [to, to], status: 'planned', reason: '推迟' }
    return { ...item, status: 'cancelled', reason: '被打断后没排上' }
  }
  if (decision.action === 'invite') {
    const withList = Array.isArray(item.with) ? [...item.with] : []
    if (!withList.includes('him')) withList.push('him')
    return { ...item, with: withList, reason: '拉上用户一起' }
  }
  return item
}
