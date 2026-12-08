/**
 * [她今天] 渲染：三段（已做 / 正在 / 还没），控字数。
 */
import { isTerminal, nowWindowIndex, windowEndIndex, windowIndex } from './model.js'

const SECTION_LIMIT = 2
const ITEM_CHARS = 20

function short(text, limit = ITEM_CHARS) {
  const value = String(text ?? '').trim()
  return value.length > limit ? value.slice(0, limit) : value
}

export function renderScheduleBlock(schedule, {
  nowMs = Date.now(),
  nowIndex = null,
  maxChars = 80,
  maxPerSection = SECTION_LIMIT,
} = {}) {
  const items = Array.isArray(schedule?.items) ? schedule.items : []
  if (items.length === 0) return ''

  const now = nowIndex === null ? nowWindowIndex(nowMs) : nowIndex
  const done = items.filter((item) => item.status === 'done').slice(-maxPerSection)
  const doing = items.filter((item) => item.status === 'doing').slice(0, maxPerSection)
  const upcoming = items
    .filter((item) => !isTerminal(item) && item.status !== 'doing')
    .filter((item) => {
      const start = windowIndex(item.window)
      const end = windowEndIndex(item.window)
      return start === null || end === null || now <= end
    })
    .slice(0, maxPerSection)

  const lines = ['[她今天]']
  if (done.length > 0) lines.push(`- 已做：${done.map((item) => short(item.what)).join('、')}`)
  if (doing.length > 0) lines.push(`- 正在：${doing.map((item) => short(item.what)).join('、')}`)
  if (upcoming.length > 0) lines.push(`- 还没：${upcoming.map((item) => short(item.what)).join('、')}`)
  if (lines.length === 1) return ''

  // 预算超了就砍段：先砍「已做」，再砍「还没」
  let text = lines.join('\n')
  const shrink = () => {
    if (text.length <= maxChars) return
    const drop = lines.findIndex((line) => line.startsWith('- 已做'))
    if (drop >= 0) lines.splice(drop, 1)
    else if (lines.length > 2) lines.pop()
    text = lines.join('\n')
  }
  while (text.length > maxChars && lines.length > 1) shrink()
  return text
}
