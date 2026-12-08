/**
 * 日计划生成：拼提示词 + 容错解析。
 *
 * 提示词按通用规则写：只说「角色 / 用户」，不写死性别、世界观、营业时间。
 * 具体设定从 canon 和地点库读。
 */
import { DEFAULT_WINDOWS, normalizeItem } from './model.js'

export const SCHEDULE_SYSTEM = '只输出 JSON，不解释。'

export function buildSchedulePrompt({
  date = '',
  weekday = '',
  canonLines = [],
  commitments = [],
  knownPlaces = [],
  windows = DEFAULT_WINDOWS,
  maxItems = 4,
} = {}) {
  const canon = (Array.isArray(canonLines) ? canonLines : []).filter(Boolean).slice(0, 8)
  const places = (Array.isArray(knownPlaces) ? knownPlaces : []).filter(Boolean).slice(0, 15)
  const fixed = (Array.isArray(commitments) ? commitments : []).filter(Boolean).slice(0, 4)

  return [
    '给「角色」安排今天的生活轨迹。角色是活人，有自己的事要做，不是随时待命。',
    `日期：${date} ${weekday}`.trim(),
    canon.length > 0 ? '角色的设定：' : '',
    ...canon.map((line) => `- ${line}`),
    places.length > 0 ? `已知地点（place 只能用这些，或者留空）：${places.join('、')}` : '已知地点：无',
    fixed.length > 0 ? '今天已经有这些约定，必须原样放进 items：' : '',
    ...fixed.map((line) => `- ${line}`),
    '规则：',
    `- 一共 3~${maxItems} 条，分布在不同时段（${windows.join('/')}）；`,
    '- what 写具体在做什么，不超过 20 字。禁止「休息一下」「随便逛逛」这种空话；',
    '- 约定只作为「今天要完成的一件事」来写，不要照抄约定的原句，也不要把对话原话当活动；',
    '- 每条都要是今天能做完的具体动作，不要写「把话说清」这类抽象目标；',
    '- kind 三选一：commitment（答应过的事）/ own（角色自己的事）/ routine（日常琐事）；',
    '- with 写参与者：["her"] 角色自己，["both"] 和别的人一起，["him"] 和用户一起；',
    '- weight 0~1：约定 0.8，角色期待的事 0.6~0.7，日常 0.3~0.4；',
    '- 不要每条都围着用户转，至少一条完全属于角色自己；',
    '- 不要写具体钟点，只写时段；',
    '- 没有就输出空数组。',
    '只输出 JSON：',
    `{"items":[{"what":"在做什么","place":"地点或空","window":["${windows[2] ?? '下午'}"],"with":["her"],"kind":"own","weight":0.6}]}`,
  ].filter(Boolean).join('\n')
}

/** 容错解析：从任意文本里抠出第一个 JSON 对象 */
export function parseSchedule(raw, { maxItems = 4 } = {}) {
  const text = String(raw ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    const list = Array.isArray(data?.items) ? data.items : []
    return list
      .map((item, index) => normalizeItem(item, index))
      .filter(Boolean)
      .slice(0, maxItems)
  } catch {
    return []
  }
}
