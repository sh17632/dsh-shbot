/**
 * 空白时间对齐器（归纳器的 B 部分）。
 *
 * 场景：上次聊天是 19:30，现在 22:19，中间一句话都没有。
 * 它要回答的是「这几个小时可能发生了什么」，而不是「编一段剧情」。
 *
 * 三种结论，按危险程度从低到高：
 *   none  —— 推不出来，只告诉她隔了多久
 *   low   —— 有多个可能，注入「无法确定」，让她问一句
 *   high  —— 唯一必然（店关门、电影散场、夜深了），才允许改场景
 *
 * 设计约束（为了能测）：
 *   1. 时间一律从参数进，函数内部不读 Date.now()
 *   2. 解析和决策都是纯函数，可以喂字符串单测
 *   3. 只有 confidence === 'high' 才会产出 advance
 */

const MAX_TEXT = 20
const MAX_ITEMS = 3

const SYSTEM = '你是时间对齐器。只输出 JSON，不要解释。'

export const RECONCILE_SYSTEM = SYSTEM

const RULES = [
  '- 你的任务是判断：从「上次说话」到「现在」这段时间里，他和她的状态可能变成了什么。',
  '- 不要说「大概」「也许」这种修饰，用 confidence 字段表达把握。',
  '- confidence=high 只用在**唯一可能**的情况：店明确的打烊时间过了、电影必然散场、跨夜到第二天早上。',
  '- confidence=low 用在有 2~3 个说得通的可能时：可能还在原地，也可能已经回家。',
  '- confidence=none 用在完全没有线索时。',
  '- 不要编剧情：只推「必然发生的」，不推「可能发生的选择」，比如不要推测去吃了夜宵。',
  '- clearNext 只填**已经确定做完**的计划（比如电影散了，「看电影」就算做完）。',
  '- 拿不准就宁可 low 或 none，不要 high。',
]

/**
 * 构建对齐器提示词。
 * @param {{
 *   nowMs: number, lastTurnAtMs: number|null,
 *   scene: object|null, chatTail?: string[],
 *   mode?: 'real'|'narrative',
 * }} input
 */
export function buildGapPrompt({ nowMs, lastTurnAtMs = null, scene = null, chatTail = [], mode = 'real' } = {}) {
  const gapMs = lastTurnAtMs ? Math.max(0, nowMs - lastTurnAtMs) : null
  const current = scene?.activity ? `在${scene.place || '某处'}，${scene.activity}` : (scene?.place ? `在${scene.place}` : '不知道')
  const nextList = Array.isArray(scene?.next) ? scene.next.filter(Boolean) : []

  const lines = [
    `[现在] ${formatClock(nowMs)}`,
    `[上次说话] ${lastTurnAtMs ? formatClock(lastTurnAtMs) : '没有记录'}（距现在 ${formatGap(gapMs)}）`,
    `[上次状态] ${current}`,
    nextList.length ? `[未完成计划] ${nextList.join('；')}` : '[未完成计划] 无',
    mode === 'narrative'
      ? '[时间模式] 叙事模式：只要不是必然发生的，就不要推进，留给对话决定'
      : '[时间模式] 真实时钟：到点必然发生的事必须推出来',
    chatTail.length ? `[中间之前的对话片段]\n${chatTail.join('\n')}` : '',
    '',
    '输出 JSON：',
    '{"confidence":"high|low|none","place":"","activity":"","clearNext":[],"options":["可能之一","可能之二"],"note":"一句话"}',
    '',
    '规则：',
    ...RULES,
  ].filter((line) => line !== '')

  return lines.join('\n')
}

/** 数字化的时长 → 人话（和判断器里的口径保持一致）。 */
export function formatGap(gapMs) {
  if (gapMs === null || gapMs === undefined) return '刚聊过'
  const value = Math.max(0, Number(gapMs) || 0)
  if (value < 60_000) return '刚刚'
  if (value < 3_600_000) return `${Math.round(value / 60_000)} 分钟前`
  if (value < 86_400_000) return `${Math.round(value / 3_600_000)} 小时前`
  return `${Math.round(value / 86_400_000)} 天前`
}

function formatClock(ms) {
  const date = new Date(Number(ms) || 0)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function asText(value, max = MAX_TEXT) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function asList(value, max = MAX_ITEMS) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .slice(0, max)
}

function parseJson(raw) {
  let text = String(raw ?? '').trim()
  if (!text) return null
  // 模型常带 ```json 围栏
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) text = fenced[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * 解析对齐器输出。任何字段缺失都退化成安全值（confidence 默认 none）。
 */
export function parseGapResult(raw) {
  const data = parseJson(raw)
  if (!data || typeof data !== 'object') return null
  const confidence = data.confidence === 'high' || data.confidence === 'low' || data.confidence === 'none'
    ? data.confidence
    : 'none'
  return {
    confidence,
    place: asText(data.place),
    activity: asText(data.activity),
    clearNext: asList(data.clearNext),
    options: asList(data.options),
    note: asText(data.note, 80),
  }
}

/**
 * 决策：把解析结果翻译成「要不要动场景、要不要注入不确定性」。
 * 这是纯函数，也是单测的重点——模型判断得对不对另说，这里的行为必须稳定。
 */
export function decideReconcile({ parsed } = {}) {
  if (!parsed) {
    return { advance: null, inject: 'none', reason: 'parse-failed' }
  }
  if (parsed.confidence === 'high') {
    const advance = {}
    if (parsed.place) advance.place = parsed.place
    if (parsed.activity) advance.activity = parsed.activity
    if (parsed.clearNext.length) advance.clearNext = parsed.clearNext
    if (Object.keys(advance).length === 0) {
      // 说 high 却没给任何落地字段，等于没结论
      return { advance: null, inject: 'gap-only', reason: 'high-without-patch' }
    }
    return { advance, inject: null, reason: 'confident' }
  }
  if (parsed.confidence === 'low') {
    return { advance: null, inject: 'uncertain', reason: parsed.options.length ? 'ambiguous' : 'ambiguous-no-options' }
  }
  return { advance: null, inject: 'gap-only', reason: 'unknown' }
}

/**
 * 渲染注入里的 [时间] 块。advance 为 null 时只描述间隔，不描述地点。
 * @param {{ gapMs: number|null, scene: object|null, parsed: object, decision: object }} input
 */
export function renderGapBlock({ gapMs = null, scene = null, parsed = null, decision = null } = {}) {
  const lines = [`- 距上一条：${formatGap(gapMs)}`]
  const place = scene?.place ? `在${scene.place}` : ''
  const activity = scene?.activity ?? ''
  if (place || activity) lines.push(`- 上次：${[place, activity].filter(Boolean).join('，')}`)
  const nextList = Array.isArray(scene?.next) ? scene.next.filter(Boolean) : []
  if (nextList.length) lines.push(`- 原计划：${nextList.join('；')}`)

  if (decision?.inject === 'uncertain') {
    const options = parsed?.options?.length ? parsed.options.join('，或者') : '可能还在原地，也可能已经走了'
    lines.push(`- 中间没有对话，无法确定现在在哪儿：${options}`)
    lines.push('- 拿不准就问一句，不要替他决定')
  } else if (decision?.inject === 'gap-only') {
    lines.push('- 中间没有对话，只知道隔了这么久')
  }
  return lines.join('\n')
}
